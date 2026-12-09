import type {
  AgendaDocumentLink,
  AgendaSubmission,
} from "../../../data/boardMeetingData";
import type { AccessSnapshot } from "../../../services/supabase/convayAccess";
import {
  createStudioRequestId,
  type AgendaStudioBackendCapabilities,
  type AgendaStudioRpcTransport,
} from "./agendaStudioApi";
import {
  deriveActorScopeForAgenda,
  resolveAuthorizedAgendaProjection,
} from "./agendaPermissionsAndApproval";
import {
  readAgendaStudioMetadata,
  type AgendaStudioMetadata,
  type AgendaVersionSnapshot,
} from "./agendaStudioTypes";
import { diffAgendaSnapshots, type VersionDiffEntry } from "./agendaVersionDiff";

// ── Batch 3 / C11-C12: Exact Historical Version Read, Integrity & Stable-ID Diff ──

export interface HistoricalSnapshotIntegrityResult {
  valid: boolean;
  error?: string;
}

/**
 * Validates that a historical version snapshot is structurally complete and matches the
 * requested business version. Missing or corrupt historical artifacts MUST fail closed
 * and NEVER fall back to the latest mutable working draft.
 */
export function validateHistoricalSnapshotIntegrity(
  snapshot: AgendaVersionSnapshot | null | undefined,
  expectedVersionNo: number,
  expectedRootId?: string,
): HistoricalSnapshotIntegrityResult {
  if (!snapshot || typeof snapshot !== "object") {
    return {
      valid: false,
      error: `Historical snapshot for v${expectedVersionNo} is missing. Mutable working draft data will not be substituted.`,
    };
  }
  if (snapshot.version_number !== expectedVersionNo) {
    return {
      valid: false,
      error: `Snapshot version mismatch: expected v${expectedVersionNo}, received v${String(snapshot.version_number)}.`,
    };
  }
  if (!snapshot.root || typeof snapshot.root !== "object" || typeof snapshot.root.id !== "string" || !snapshot.root.id.trim()) {
    return {
      valid: false,
      error: `Historical snapshot for v${expectedVersionNo} is corrupt (missing frozen root record).`,
    };
  }
  if (expectedRootId && snapshot.root.id !== expectedRootId) {
    return {
      valid: false,
      error: `Historical snapshot root_id (${snapshot.root.id}) does not match requested agenda (${expectedRootId}).`,
    };
  }
  if (!Array.isArray(snapshot.items)) {
    return {
      valid: false,
      error: `Historical snapshot for v${expectedVersionNo} is corrupt (missing frozen item list).`,
    };
  }
  if (!snapshot.frozen_at || typeof snapshot.frozen_at !== "string") {
    return {
      valid: false,
      error: `Historical snapshot for v${expectedVersionNo} is missing its authoritative frozen timestamp.`,
    };
  }
  return { valid: true };
}

export async function fetchExactHistoricalVersionSnapshot(params: {
  rpcClient: AgendaStudioRpcTransport;
  capabilities: AgendaStudioBackendCapabilities;
  rootId: string;
  versionNo: number;
  tenantId?: string | null;
  signal?: AbortSignal;
}): Promise<
  | { ok: true; snapshot: AgendaVersionSnapshot; readOnly: true }
  | { ok: false; error: string; code: string }
> {
  const { rpcClient, capabilities, rootId, versionNo, tenantId, signal } = params;
  if (!capabilities.rpcAvailable || !capabilities.c11HistoryAvailable) {
    return {
      ok: false,
      code: "UNAVAILABLE",
      error: "Exact historical version read (C11) is not enabled on this backend environment.",
    };
  }
  const res = await rpcClient.invoke<{ snapshot?: AgendaVersionSnapshot }>(
    "version_read_exact",
    {
      request_id: createStudioRequestId(),
      root_id: rootId,
      version_no: versionNo,
      ...(tenantId ? { tenant_id: tenantId } : {}),
      expected_revision: null,
      args: { version_no: versionNo },
    },
    signal,
  );
  if (!res.ok) {
    return {
      ok: false,
      code: res.code,
      error: res.message || `Unable to read historical version v${versionNo}.`,
    };
  }
  const integrity = validateHistoricalSnapshotIntegrity(res.data?.snapshot, versionNo, rootId);
  if (!integrity.valid || !res.data?.snapshot) {
    return {
      ok: false,
      code: "INVALID_SNAPSHOT",
      error: integrity.error ?? `Historical snapshot for v${versionNo} failed integrity validation.`,
    };
  }
  return {
    ok: true,
    snapshot: res.data.snapshot,
    readOnly: true,
  };
}

/**
 * Compares two historical/version snapshots strictly by stable item IDs (never positional indices),
 * preserving move/reorder, field, attachment, template, and recipient deltas.
 */
export function diffAgendaVersionsByStableId(
  olderSnap: AgendaVersionSnapshot,
  newerSnap: AgendaVersionSnapshot,
  resolveUserName: (id: string) => string,
): VersionDiffEntry[] {
  return diffAgendaSnapshots(olderSnap, newerSnap, resolveUserName);
}

// ── Batch 3 / C14: Exact-Version Notification Deep-Link Resolver ─────────────

export interface AgendaNotificationDeepLinkInput {
  rootId: string;
  versionNo: number;
  roundNo?: number | null;
  itemId?: string | null;
  tenantId?: string | null;
}

export interface ResolvedAgendaNotificationTarget {
  allowed: boolean;
  error?: string;
  stage?: "review" | "builder";
  rootId?: string;
  versionNo?: number;
  roundNo?: number | null;
  itemId?: string | null;
  isHistoricalOnly?: boolean;
}

/**
 * Resolves an agenda notification deep link strictly against exact `(rootId, versionNo, roundNo, itemId)`
 * and active actor/tenant authorization. Fails closed for anonymous, cross-tenant, revoked, or
 * non-maker access to unsent drafts, and never silently substitutes another version.
 */
export function resolveAgendaNotificationDeepLink(
  link: AgendaNotificationDeepLinkInput,
  context: {
    activeTenantId?: string | null;
    currentUserId: string;
    currentUserName: string;
    access: AccessSnapshot;
    root: AgendaSubmission | null | undefined;
    childItems: readonly AgendaSubmission[];
    docLinks: readonly AgendaDocumentLink[];
  },
): ResolvedAgendaNotificationTarget {
  const { activeTenantId, currentUserId, currentUserName, access, root, childItems, docLinks } = context;

  if (!currentUserId || !currentUserId.trim()) {
    return { allowed: false, error: "Sign in to open this agenda notification." };
  }
  if (!root || root.id !== link.rootId) {
    return { allowed: false, error: "The referenced agenda could not be found in your authorized workspace." };
  }
  const rootTenant = (root as { tenant_id?: string | null }).tenant_id ?? null;
  if (link.tenantId && activeTenantId && link.tenantId !== activeTenantId) {
    return { allowed: false, error: "Cross-tenant agenda notification link blocked." };
  }
  if (rootTenant && activeTenantId && rootTenant !== activeTenantId) {
    return { allowed: false, error: "This agenda belongs to a different tenant." };
  }

  const studioMeta = readAgendaStudioMetadata(root);
  const scope = deriveActorScopeForAgenda(root, currentUserId, currentUserName, access, studioMeta);

  // Unsent drafts are restricted strictly to the authorized maker
  const isUnsentDraft =
    ["Draft", "Incomplete"].includes(root.approval_status || "Draft") &&
    studioMeta.snapshots.length === 0;
  if (isUnsentDraft && !scope.isMaker) {
    return {
      allowed: false,
      error: "Unsent agenda drafts are private to their maker.",
    };
  }

  const projection = resolveAuthorizedAgendaProjection({
    root,
    liveChildItems: childItems,
    liveDocLinks: docLinks,
    studioMeta,
    scope,
  });

  if (!projection.authorized || projection.snapshotIntegrityError) {
    return {
      allowed: false,
      error: projection.snapshotIntegrityError || "You do not have permission to view this agenda version.",
    };
  }

  const targetVersionExists =
    link.versionNo === projection.displayedVersionNumber ||
    projection.permittedSnapshots.some((s) => s.version_number === link.versionNo);

  if (!targetVersionExists) {
    return {
      allowed: false,
      error: `Version v${link.versionNo} is not accessible for your account on this agenda.`,
    };
  }

  if (link.itemId) {
    const snapForVersion = projection.permittedSnapshots.find((s) => s.version_number === link.versionNo);
    const validIds = new Set<string>(
      snapForVersion
        ? [
            String(snapForVersion.root?.id ?? ""),
            ...snapForVersion.items.map((it) => String(it.id ?? "")),
          ]
        : [projection.displayedRoot.id, ...projection.displayedItems.map((it) => it.id)],
    );
    if (!validIds.has(link.itemId)) {
      return {
        allowed: false,
        error: `Referenced agenda item (${link.itemId}) does not exist in v${link.versionNo}.`,
      };
    }
  }

  return {
    allowed: true,
    stage: isUnsentDraft && scope.canEditDraft ? "builder" : "review",
    rootId: root.id,
    versionNo: link.versionNo,
    roundNo: link.roundNo ?? studioMeta.round_version,
    itemId: link.itemId ?? root.id,
    isHistoricalOnly: projection.isHistoricalOnly || link.versionNo < studioMeta.business_version,
  };
}

// ── Batch 3 / C15: Approved-Version Meeting Binding Consumer ─────────────────

export interface ApprovedMeetingBindCandidate {
  rootId: string;
  approvedVersionNo: number;
  approvedContentSha256: string;
  approvedSnapshot: AgendaVersionSnapshot;
  title: string;
}

/**
 * Selects ONLY an immutable, approved agenda version snapshot eligible for meeting binding.
 * Never selects working drafts, rejected/revision-requested versions, or archived agendas.
 */
export function selectBindableApprovedAgendaVersion(
  root: AgendaSubmission | null | undefined,
  studioMeta?: AgendaStudioMetadata | null,
): { eligible: true; candidate: ApprovedMeetingBindCandidate } | { eligible: false; reason: string } {
  if (!root) {
    return { eligible: false, reason: "Select an agenda to bind to a meeting." };
  }
  if (root.archived_at || root.approval_status === "Archived") {
    return { eligible: false, reason: "Archived agendas cannot be bound to a meeting." };
  }
  const meta = studioMeta ?? readAgendaStudioMetadata(root);
  if (!meta.approved_version || meta.approved_version < 1) {
    return {
      eligible: false,
      reason: "Only an approved agenda version can be bound to a meeting. Unapproved drafts are blocked.",
    };
  }
  const approvedSnap = meta.snapshots.find((s) => s.version_number === meta.approved_version);
  const integrity = validateHistoricalSnapshotIntegrity(approvedSnap, meta.approved_version, root.id);
  if (!integrity.valid || !approvedSnap) {
    return {
      eligible: false,
      reason: integrity.error ?? `Approved snapshot v${meta.approved_version} is missing or corrupt.`,
    };
  }
  const sha =
    (approvedSnap as AgendaVersionSnapshot & { content_sha256?: string }).content_sha256 ??
    meta.template_confirmed_sha256 ??
    "";
  return {
    eligible: true,
    candidate: {
      rootId: root.id,
      approvedVersionNo: meta.approved_version,
      approvedContentSha256: sha,
      approvedSnapshot: approvedSnap,
      title: String(approvedSnap.root?.agenda_title ?? root.agenda_title ?? ""),
    },
  };
}

export interface MeetingAgendaBindingResult {
  ok: boolean;
  error?: string;
  binding?: {
    meetingId: string;
    agendaRootId: string;
    boundVersionNo: number;
    boundContentSha256: string;
    meetingRevision: string;
  };
}

/**
 * C15 consumer: Binds an exact immutable approved agenda version to a meeting using expected
 * meeting revision. Starting a newer working draft (vN+1) NEVER auto-rebinds the meeting.
 */
export async function bindApprovedAgendaVersionToMeeting(params: {
  rpcClient: AgendaStudioRpcTransport;
  capabilities: AgendaStudioBackendCapabilities;
  root: AgendaSubmission;
  studioMeta?: AgendaStudioMetadata | null;
  meetingId: string;
  expectedMeetingRevision: string;
  tenantId?: string | null;
  requestId?: string;
  signal?: AbortSignal;
}): Promise<MeetingAgendaBindingResult> {
  const {
    rpcClient,
    capabilities,
    root,
    studioMeta,
    meetingId,
    expectedMeetingRevision,
    tenantId,
    requestId,
    signal,
  } = params;

  if (!capabilities.rpcAvailable || !capabilities.c15MeetingBindAvailable) {
    return {
      ok: false,
      error: "Approved-version meeting binding (C15) is not enabled on this backend environment.",
    };
  }
  if (!meetingId.trim() || !/^[1-9]\d*$/.test(expectedMeetingRevision.trim())) {
    return {
      ok: false,
      error: "Valid meeting ID and expected meeting revision are required to bind an approved agenda.",
    };
  }
  const selection = selectBindableApprovedAgendaVersion(root, studioMeta);
  if (!selection.eligible) {
    return { ok: false, error: selection.reason };
  }

  const res = await rpcClient.invoke<{
    meeting_id?: string;
    agenda_root_id?: string;
    bound_version_no?: number;
    bound_content_sha256?: string;
    meeting_revision?: string;
  }>(
    "meeting_bind_approved",
    {
      request_id: requestId ?? createStudioRequestId(),
      root_id: root.id,
      version_no: selection.candidate.approvedVersionNo,
      ...(tenantId ? { tenant_id: tenantId } : {}),
      expected_revision: expectedMeetingRevision.trim(),
      args: {
        meeting_id: meetingId.trim(),
        expected_meeting_revision: expectedMeetingRevision.trim(),
        agenda_root_id: selection.candidate.rootId,
        approved_version_no: selection.candidate.approvedVersionNo,
        approved_content_sha256: selection.candidate.approvedContentSha256,
      },
    },
    signal,
  );

  if (!res.ok) {
    return { ok: false, error: res.message || "Failed to bind approved agenda version to meeting." };
  }

  if (
    res.data?.meeting_id !== meetingId.trim() ||
    res.data?.agenda_root_id !== root.id ||
    res.data?.bound_version_no !== selection.candidate.approvedVersionNo
  ) {
    return {
      ok: false,
      error: "Server meeting binding readback did not match the requested approved version.",
    };
  }

  return {
    ok: true,
    binding: {
      meetingId: res.data.meeting_id,
      agendaRootId: res.data.agenda_root_id,
      boundVersionNo: res.data.bound_version_no,
      boundContentSha256: res.data.bound_content_sha256 ?? selection.candidate.approvedContentSha256,
      meetingRevision: res.data.meeting_revision ?? res.revision ?? expectedMeetingRevision.trim(),
    },
  };
}

// ── Batch 3 / C16: Temporary Live Agenda Review & Promotion Consumer ─────────

export type TemporaryAgendaWithProvenance = AgendaSubmission & {
  source_meeting_id?: string | null;
  promoted_agenda_id?: string | null;
  promoted_at?: string | null;
};

export function validateTemporaryAgendaForPromotion(
  tempAgenda: TemporaryAgendaWithProvenance | null | undefined,
  allAgendas: readonly TemporaryAgendaWithProvenance[],
): { valid: true; sourceMeetingId: string | null } | { valid: false; reason: string } {
  if (!tempAgenda) {
    return { valid: false, reason: "Select a temporary live agenda item to promote." };
  }
  if (!tempAgenda.is_temporary) {
    return { valid: false, reason: "Only temporary live meeting agenda items can be promoted." };
  }
  if (tempAgenda.archived_at || tempAgenda.approval_status === "Archived") {
    return { valid: false, reason: "Archived temporary agenda items cannot be promoted." };
  }
  if (tempAgenda.promoted_agenda_id) {
    return {
      valid: false,
      reason: `This temporary agenda item has already been promoted to ${tempAgenda.promoted_agenda_id}. Duplicate promotion is blocked.`,
    };
  }
  const existingDuplicate = allAgendas.find(
    (a) =>
      a.id !== tempAgenda.id &&
      (a as { promoted_from_temp_id?: string }).promoted_from_temp_id === tempAgenda.id,
  );
  if (existingDuplicate) {
    return {
      valid: false,
      reason: `A promoted formal agenda (${existingDuplicate.id}) already exists for this temporary item.`,
    };
  }
  if (!tempAgenda.agenda_title?.trim()) {
    return { valid: false, reason: "Temporary agenda title is required before promotion." };
  }
  return {
    valid: true,
    sourceMeetingId: tempAgenda.source_meeting_id ?? tempAgenda.meeting_id ?? null,
  };
}

export async function promoteTemporaryAgendaToStudio(params: {
  rpcClient: AgendaStudioRpcTransport;
  capabilities: AgendaStudioBackendCapabilities;
  tempAgenda: TemporaryAgendaWithProvenance;
  allAgendas: readonly TemporaryAgendaWithProvenance[];
  expectedRevision: string;
  tenantId?: string | null;
  requestId?: string;
  signal?: AbortSignal;
}): Promise<
  | {
      ok: true;
      promotedAgendaId: string;
      sourceTempAgendaId: string;
      sourceMeetingId: string | null;
      revision: string;
    }
  | { ok: false; error: string }
> {
  const { rpcClient, capabilities, tempAgenda, allAgendas, expectedRevision, tenantId, requestId, signal } = params;

  if (!capabilities.rpcAvailable || !capabilities.c16TempPromoteAvailable) {
    return {
      ok: false,
      error: "Temporary live agenda promotion (C16) is not enabled on this backend environment.",
    };
  }

  const check = validateTemporaryAgendaForPromotion(tempAgenda, allAgendas);
  if (!check.valid) {
    return { ok: false, error: check.reason };
  }

  const res = await rpcClient.invoke<{
    promoted_agenda_id?: string;
    source_temp_agenda_id?: string;
    source_meeting_id?: string | null;
  }>(
    "temp_agenda_promote",
    {
      request_id: requestId ?? createStudioRequestId(),
      root_id: tempAgenda.id,
      version_no: 1,
      ...(tenantId ? { tenant_id: tenantId } : {}),
      expected_revision: expectedRevision,
      args: {
        temp_agenda_id: tempAgenda.id,
        source_meeting_id: check.sourceMeetingId,
      },
    },
    signal,
  );

  if (!res.ok) {
    return { ok: false, error: res.message || "Failed to promote temporary live agenda item." };
  }
  if (!res.data?.promoted_agenda_id || res.data.source_temp_agenda_id !== tempAgenda.id) {
    return {
      ok: false,
      error: "Server promotion response omitted promoted agenda ID or source provenance.",
    };
  }

  return {
    ok: true,
    promotedAgendaId: res.data.promoted_agenda_id,
    sourceTempAgendaId: res.data.source_temp_agenda_id,
    sourceMeetingId: res.data.source_meeting_id ?? check.sourceMeetingId,
    revision: res.revision ?? expectedRevision,
  };
}
