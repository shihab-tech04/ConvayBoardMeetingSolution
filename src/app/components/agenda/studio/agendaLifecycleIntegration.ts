import type {
  AgendaDocumentLink,
  AgendaSubmission,
} from "../../../data/boardMeetingData";
import type { AccessSnapshot } from "../../../services/supabase/convayAccess";
import {
  compareRevisionDecimalStrings,
  createStudioRequestId,
  isValidRevisionDecimalString,
  toRevisionDecimalString,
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

export interface HistoricalSnapshotIntegrityOptions {
  expectedTenantId?: string | null;
  requireHash?: boolean;
}

export interface HistoricalSnapshotIntegrityResult {
  valid: boolean;
  error?: string;
}

const ISO_DATE_PREFIX_REGEX = /^\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i;

function isValidIsoTimestamp(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || !ISO_DATE_PREFIX_REGEX.test(trimmed)) return false;
  return Number.isFinite(Date.parse(trimmed));
}

function resolveSnapshotHashToken(snapshot: AgendaVersionSnapshot): string {
  const ext = snapshot as AgendaVersionSnapshot & {
    content_sha256?: unknown;
    artifact_sha256?: unknown;
  };
  if (typeof ext.content_sha256 === "string" && ext.content_sha256.trim()) {
    return ext.content_sha256.trim();
  }
  if (typeof ext.artifact_sha256 === "string" && ext.artifact_sha256.trim()) {
    return ext.artifact_sha256.trim();
  }
  return "";
}

/**
 * Validates that a historical version snapshot is structurally complete and matches the
 * requested business version. Missing or corrupt historical artifacts MUST fail closed
 * and NEVER fall back to the latest mutable working draft or mutable template hash.
 */
export function validateHistoricalSnapshotIntegrity(
  snapshot: AgendaVersionSnapshot | null | undefined,
  expectedVersionNo: number,
  expectedRootId?: string,
  options?: HistoricalSnapshotIntegrityOptions,
): HistoricalSnapshotIntegrityResult {
  if (!snapshot || typeof snapshot !== "object") {
    return {
      valid: false,
      error: `Historical snapshot for v${expectedVersionNo} is missing. Mutable working draft data will not be substituted.`,
    };
  }
  if (
    !Number.isInteger(expectedVersionNo) ||
    expectedVersionNo < 1 ||
    snapshot.version_number !== expectedVersionNo
  ) {
    return {
      valid: false,
      error: `Snapshot version mismatch: expected v${expectedVersionNo}, received v${String(snapshot.version_number)}.`,
    };
  }
  if (!isValidIsoTimestamp(snapshot.frozen_at)) {
    return {
      valid: false,
      error: `Historical snapshot for v${expectedVersionNo} has a missing or malformed frozen timestamp.`,
    };
  }
  if (typeof snapshot.frozen_by !== "string" || !snapshot.frozen_by.trim()) {
    return {
      valid: false,
      error: `Historical snapshot for v${expectedVersionNo} is missing frozen_by actor attribution.`,
    };
  }
  if (typeof snapshot.approval_status !== "string" || !snapshot.approval_status.trim()) {
    return {
      valid: false,
      error: `Historical snapshot for v${expectedVersionNo} is missing frozen approval_status.`,
    };
  }
  if (typeof snapshot.template_key !== "string" || !snapshot.template_key.trim()) {
    return {
      valid: false,
      error: `Historical snapshot for v${expectedVersionNo} is missing frozen template_key.`,
    };
  }
  if (!Number.isInteger(snapshot.template_revision) || snapshot.template_revision < 1) {
    return {
      valid: false,
      error: `Historical snapshot for v${expectedVersionNo} has an invalid template_revision.`,
    };
  }
  if (
    !Array.isArray(snapshot.recipients_to) ||
    !Array.isArray(snapshot.recipients_cc) ||
    !Array.isArray(snapshot.decisions)
  ) {
    return {
      valid: false,
      error: `Historical snapshot for v${expectedVersionNo} is corrupt (missing frozen recipients or decision matrix).`,
    };
  }
  if (
    !snapshot.root ||
    typeof snapshot.root !== "object" ||
    typeof snapshot.root.id !== "string" ||
    !snapshot.root.id.trim()
  ) {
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

  const snapExt = snapshot as AgendaVersionSnapshot & {
    tenant_id?: unknown;
    content_sha256?: unknown;
    artifact_sha256?: unknown;
  };
  const snapTenant = typeof snapExt.tenant_id === "string" ? snapExt.tenant_id.trim() : null;
  const rootTenant =
    typeof (snapshot.root as { tenant_id?: unknown }).tenant_id === "string"
      ? String((snapshot.root as { tenant_id?: unknown }).tenant_id).trim()
      : null;
  if (snapTenant && rootTenant && snapTenant !== rootTenant) {
    return {
      valid: false,
      error: `Historical snapshot v${expectedVersionNo} has conflicting tenant identifiers.`,
    };
  }
  const expectedTenant = options?.expectedTenantId?.trim() || null;
  if (expectedTenant) {
    if ((snapTenant && snapTenant !== expectedTenant) || (rootTenant && rootTenant !== expectedTenant)) {
      return {
        valid: false,
        error: `Historical snapshot v${expectedVersionNo} belongs to a different tenant.`,
      };
    }
  }

  if (!Array.isArray(snapshot.items) || !Array.isArray(snapshot.attachment_links)) {
    return {
      valid: false,
      error: `Historical snapshot for v${expectedVersionNo} is corrupt (missing frozen item or attachment lists).`,
    };
  }

  const seenItemIds = new Set<string>([snapshot.root.id]);
  const itemRecords: Array<{ id: string; parentId: string | null }> = [];
  for (const rawItem of snapshot.items) {
    if (!rawItem || typeof rawItem !== "object") {
      return {
        valid: false,
        error: `Historical snapshot for v${expectedVersionNo} contains a corrupt item entry.`,
      };
    }
    const itemRec = rawItem as Record<string, unknown>;
    const itemId = typeof itemRec.id === "string" ? itemRec.id.trim() : "";
    if (!itemId || seenItemIds.has(itemId)) {
      return {
        valid: false,
        error: `Historical snapshot for v${expectedVersionNo} contains a duplicate or missing item identifier.`,
      };
    }
    const itemTenant = typeof itemRec.tenant_id === "string" ? itemRec.tenant_id.trim() : null;
    if (expectedTenant && itemTenant && itemTenant !== expectedTenant) {
      return {
        valid: false,
        error: `Historical snapshot item (${itemId}) belongs to a different tenant.`,
      };
    }
    seenItemIds.add(itemId);
    const parentId =
      typeof itemRec.parent_agenda_id === "string" && itemRec.parent_agenda_id.trim()
        ? itemRec.parent_agenda_id.trim()
        : null;
    itemRecords.push({ id: itemId, parentId });
  }

  // Verify hierarchy inside snapshot is acyclic and references known nodes
  const parentMap = new Map(itemRecords.map((it) => [it.id, it.parentId]));
  for (const item of itemRecords) {
    const visited = new Set<string>([item.id]);
    let cursor = item.parentId;
    while (cursor && cursor !== snapshot.root.id) {
      if (visited.has(cursor) || !parentMap.has(cursor)) {
        return {
          valid: false,
          error: `Historical snapshot for v${expectedVersionNo} contains an orphaned or cyclic item reference.`,
        };
      }
      visited.add(cursor);
      cursor = parentMap.get(cursor) ?? null;
    }
  }

  for (const rawLink of snapshot.attachment_links) {
    if (!rawLink || typeof rawLink !== "object") {
      return {
        valid: false,
        error: `Historical snapshot for v${expectedVersionNo} contains a corrupt attachment link.`,
      };
    }
    const linkRec = rawLink as Record<string, unknown>;
    const agendaId = typeof linkRec.agenda_id === "string" ? linkRec.agenda_id.trim() : "";
    if (!agendaId || !seenItemIds.has(agendaId)) {
      return {
        valid: false,
        error: `Historical snapshot attachment pin references unknown agenda item.`,
      };
    }
    if (linkRec.origin === "staged") {
      const uploadId = typeof linkRec.upload_id === "string" ? linkRec.upload_id.trim() : "";
      const sha = typeof linkRec.sha256 === "string" ? linkRec.sha256.trim() : "";
      if (!uploadId || !sha) {
        return {
          valid: false,
          error: `Historical snapshot staged attachment pin is missing upload_id or sha256.`,
        };
      }
    } else {
      const docId = typeof linkRec.document_id === "string" ? linkRec.document_id.trim() : "";
      if (!docId) {
        return {
          valid: false,
          error: `Historical snapshot library attachment pin is missing document_id.`,
        };
      }
      if (
        "document_version_id" in linkRec &&
        linkRec.document_version_id !== undefined &&
        linkRec.document_version_id !== null &&
        (typeof linkRec.document_version_id !== "string" || !linkRec.document_version_id.trim())
      ) {
        return {
          valid: false,
          error: `Historical snapshot library attachment pin has an invalid document_version_id.`,
        };
      }
    }
  }

  const hasExplicitHashField =
    "content_sha256" in snapExt || "artifact_sha256" in snapExt;
  const resolvedHash = resolveSnapshotHashToken(snapshot);
  if ((hasExplicitHashField || options?.requireHash) && resolvedHash.length < 6) {
    return {
      valid: false,
      error: `Historical snapshot for v${expectedVersionNo} has a missing or invalid content/artifact hash.`,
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
  if (!rootId.trim() || !Number.isInteger(versionNo) || versionNo < 1) {
    return {
      ok: false,
      code: "VALIDATION",
      error: "Valid root ID and positive integer version number are required for historical read.",
    };
  }
  const normalizedTenant = tenantId?.trim() || null;
  const res = await rpcClient.invoke<{ snapshot?: AgendaVersionSnapshot }>(
    "version_read_exact",
    {
      request_id: createStudioRequestId(),
      root_id: rootId,
      version_no: versionNo,
      ...(normalizedTenant ? { tenant_id: normalizedTenant } : {}),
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
  if (
    (res.root_id && res.root_id !== rootId) ||
    (res.version_no !== null && res.version_no !== undefined && res.version_no !== versionNo) ||
    (normalizedTenant && res.tenant_id && res.tenant_id !== normalizedTenant)
  ) {
    return {
      ok: false,
      code: "INVALID_SNAPSHOT",
      error: `Server historical response envelope did not match requested v${versionNo} / ${rootId}.`,
    };
  }
  const integrity = validateHistoricalSnapshotIntegrity(res.data?.snapshot, versionNo, rootId, {
    expectedTenantId: normalizedTenant,
  });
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

function getExpectedRoundForSnapshot(
  snap: AgendaVersionSnapshot,
  studioMeta: AgendaStudioMetadata,
): number {
  const snapWithRound = snap as AgendaVersionSnapshot & { round_version?: unknown };
  if (typeof snapWithRound.round_version === "number" && Number.isInteger(snapWithRound.round_version) && snapWithRound.round_version >= 1) {
    return snapWithRound.round_version;
  }
  const decisionRound = snap.decisions.find(
    (d) => Number.isInteger(d.round_version) && d.round_version >= 1,
  )?.round_version;
  if (decisionRound) {
    return decisionRound;
  }
  if (snap.version_number === studioMeta.business_version && Number.isInteger(studioMeta.round_version) && studioMeta.round_version >= 1) {
    return studioMeta.round_version;
  }
  return snap.version_number;
}

/**
 * Resolves an agenda notification deep link strictly against exact `(rootId, versionNo, roundNo, itemId)`
 * and active loaded actor/tenant authorization. Fails closed for unloaded/errored access, anonymous,
 * cross-tenant, revoked, wrong-round, or non-maker access to unsent drafts, and never substitutes another version/round.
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
  if (!access.loaded || access.error) {
    return {
      allowed: false,
      error: access.error || "Workspace authorization has not been verified yet.",
    };
  }
  if (!link.rootId || !link.rootId.trim() || !Number.isInteger(link.versionNo) || link.versionNo < 1) {
    return { allowed: false, error: "Invalid agenda notification target version or identifier." };
  }
  if (link.roundNo !== undefined && link.roundNo !== null && (!Number.isInteger(link.roundNo) || link.roundNo < 1)) {
    return { allowed: false, error: "Notification approval round reference is invalid." };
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

  const snapForVersion = projection.permittedSnapshots.find((s) => s.version_number === link.versionNo);
  const targetVersionExists =
    link.versionNo === projection.displayedVersionNumber || Boolean(snapForVersion);

  if (!targetVersionExists) {
    return {
      allowed: false,
      error: `Version v${link.versionNo} is not accessible for your account on this agenda.`,
    };
  }

  // Exact round validation — never silently substitute current studioMeta.round_version for a historical/mismatched round
  let resolvedRoundNo: number;
  if (snapForVersion) {
    const snapIntegrity = validateHistoricalSnapshotIntegrity(snapForVersion, link.versionNo, root.id, {
      expectedTenantId: activeTenantId ?? rootTenant,
    });
    if (!snapIntegrity.valid) {
      return {
        allowed: false,
        error: snapIntegrity.error ?? `Snapshot for v${link.versionNo} failed integrity verification.`,
      };
    }
    const snapRound = getExpectedRoundForSnapshot(snapForVersion, studioMeta);
    if (link.roundNo !== undefined && link.roundNo !== null && link.roundNo !== snapRound) {
      return {
        allowed: false,
        error: `Notification round (r${link.roundNo}) does not match frozen v${link.versionNo} round (r${snapRound}).`,
      };
    }
    resolvedRoundNo = snapRound;
  } else {
    // Current working version with no frozen snapshot yet (maker unsent draft)
    const activeRound =
      Number.isInteger(studioMeta.round_version) && studioMeta.round_version >= 1
        ? studioMeta.round_version
        : link.versionNo;
    if (link.roundNo !== undefined && link.roundNo !== null && link.roundNo !== activeRound) {
      return {
        allowed: false,
        error: `Notification round (r${link.roundNo}) does not match current version round (r${activeRound}).`,
      };
    }
    resolvedRoundNo = activeRound;
  }

  if (link.itemId) {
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
    roundNo: resolvedRoundNo,
    itemId: link.itemId ?? root.id,
    isHistoricalOnly: projection.isHistoricalOnly || link.versionNo < studioMeta.business_version,
  };
}

/**
 * Authoritative C14 deep-link resolution via backend `notifications_resolve` RPC when enabled,
 * cross-checked locally against active actor/version/round invariants.
 */
export async function resolveAgendaNotificationDeepLinkWithServer(params: {
  rpcClient: AgendaStudioRpcTransport;
  capabilities: AgendaStudioBackendCapabilities;
  link: AgendaNotificationDeepLinkInput;
  context: Parameters<typeof resolveAgendaNotificationDeepLink>[1];
  signal?: AbortSignal;
}): Promise<ResolvedAgendaNotificationTarget> {
  const { rpcClient, capabilities, link, context, signal } = params;
  const localCheck = resolveAgendaNotificationDeepLink(link, context);
  if (!localCheck.allowed) {
    return localCheck;
  }
  if (!capabilities.rpcAvailable || !capabilities.c14NotificationsAvailable) {
    return {
      allowed: false,
      error: "Server-verified notification deep-link resolution (C14) is not enabled on this backend.",
    };
  }
  const normalizedTenant = link.tenantId?.trim() || context.activeTenantId?.trim() || undefined;
  const res = await rpcClient.invoke<{
    allowed?: boolean;
    root_id?: string;
    version_no?: number;
    round_no?: number;
    item_id?: string | null;
    stage?: "review" | "builder";
    is_historical_only?: boolean;
  }>(
    "notifications_resolve",
    {
      request_id: createStudioRequestId(),
      root_id: link.rootId,
      version_no: link.versionNo,
      ...(normalizedTenant ? { tenant_id: normalizedTenant } : {}),
      expected_revision: null,
      args: {
        root_id: link.rootId,
        version_no: link.versionNo,
        round_no: link.roundNo ?? localCheck.roundNo ?? null,
        item_id: link.itemId ?? null,
      },
    },
    signal,
  );
  if (!res.ok) {
    return {
      allowed: false,
      error: res.message || "Notification target is no longer accessible for your account.",
    };
  }
  if (
    res.data?.allowed !== true ||
    res.data?.root_id !== link.rootId ||
    res.data?.version_no !== link.versionNo ||
    (link.roundNo !== undefined &&
      link.roundNo !== null &&
      res.data?.round_no !== link.roundNo) ||
    (link.itemId && res.data?.item_id !== link.itemId)
  ) {
    return {
      allowed: false,
      error: "Server notification target resolution did not match requested version/round.",
    };
  }
  return {
    ...localCheck,
    roundNo: res.data.round_no ?? localCheck.roundNo,
    stage: res.data.stage ?? localCheck.stage,
    isHistoricalOnly: res.data.is_historical_only ?? localCheck.isHistoricalOnly,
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

const DISALLOWED_BIND_ROOT_STATUSES = new Set([
  "Archived",
  "Rejected",
  "Revision Requested",
  "Pending Approval",
  "Partially Approved",
  "Cancelled",
]);

/**
 * Selects ONLY an immutable, approved agenda version snapshot eligible for meeting binding.
 * Never selects working drafts, rejected/revision-requested snapshots or roots, or archived agendas.
 */
export function selectBindableApprovedAgendaVersion(
  root: AgendaSubmission | null | undefined,
  studioMeta?: AgendaStudioMetadata | null,
): { eligible: true; candidate: ApprovedMeetingBindCandidate } | { eligible: false; reason: string } {
  if (!root) {
    return { eligible: false, reason: "Select an agenda to bind to a meeting." };
  }
  if (root.is_temporary) {
    return { eligible: false, reason: "Temporary live agendas cannot be scheduled as formal approved agendas." };
  }
  if (root.archived_at || root.approval_status === "Archived") {
    return { eligible: false, reason: "Archived agendas cannot be bound to a meeting." };
  }
  const meta = studioMeta ?? readAgendaStudioMetadata(root);
  if (!meta.approved_version || !Number.isInteger(meta.approved_version) || meta.approved_version < 1) {
    return {
      eligible: false,
      reason: "Only an approved agenda version can be bound to a meeting. Unapproved drafts are blocked.",
    };
  }
  const approvedSnap = meta.snapshots.find((s) => s.version_number === meta.approved_version);
  const rootTenant = (root as { tenant_id?: string | null }).tenant_id ?? null;
  const integrity = validateHistoricalSnapshotIntegrity(approvedSnap, meta.approved_version, root.id, {
    expectedTenantId: rootTenant,
  });
  if (!integrity.valid || !approvedSnap) {
    return {
      eligible: false,
      reason: integrity.error ?? `Approved snapshot v${meta.approved_version} is missing or corrupt.`,
    };
  }
  if (approvedSnap.approval_status !== "Approved") {
    return {
      eligible: false,
      reason: `Snapshot v${meta.approved_version} has status "${approvedSnap.approval_status}" and cannot be bound as Approved.`,
    };
  }
  const snapRootStatus =
    typeof approvedSnap.root?.approval_status === "string"
      ? approvedSnap.root.approval_status.trim()
      : "";
  const snapRootArchivedAt = (approvedSnap.root as { archived_at?: unknown })?.archived_at;
  if (snapRootArchivedAt || DISALLOWED_BIND_ROOT_STATUSES.has(snapRootStatus)) {
    return {
      eligible: false,
      reason: `Snapshot v${meta.approved_version} root state (${snapRootStatus || "Archived"}) is not eligible for meeting binding.`,
    };
  }

  const snapHash = resolveSnapshotHashToken(approvedSnap);
  const sha =
    snapHash ||
    (meta.business_version === meta.approved_version || meta.approved_version >= 1
      ? (meta.template_confirmed_sha256?.trim() ?? "")
      : "");
  if (!sha) {
    return {
      eligible: false,
      reason: `Approved snapshot v${meta.approved_version} lacks an immutable content hash.`,
    };
  }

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
 * Rejects wrong/absent bound_content_sha256, non-advancing or absent meeting_revision, and identity mismatches.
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
  const normalizedMeetingId = meetingId.trim();
  const normalizedExpectedRev = expectedMeetingRevision.trim();
  if (!normalizedMeetingId || !isValidRevisionDecimalString(normalizedExpectedRev)) {
    return {
      ok: false,
      error: "Valid meeting ID and expected meeting revision are required to bind an approved agenda.",
    };
  }
  const selection = selectBindableApprovedAgendaVersion(root, studioMeta);
  if (!selection.eligible) {
    return { ok: false, error: selection.reason };
  }

  const effectiveRequestId = requestId ?? createStudioRequestId();
  const normalizedTenant = tenantId?.trim() || null;
  const res = await rpcClient.invoke<{
    meeting_id?: string;
    agenda_root_id?: string;
    bound_version_no?: number;
    bound_content_sha256?: string;
    meeting_revision?: string | number;
  }>(
    "meeting_bind_approved",
    {
      request_id: effectiveRequestId,
      root_id: root.id,
      version_no: selection.candidate.approvedVersionNo,
      ...(normalizedTenant ? { tenant_id: normalizedTenant } : {}),
      expected_revision: normalizedExpectedRev,
      args: {
        meeting_id: normalizedMeetingId,
        expected_meeting_revision: normalizedExpectedRev,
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
    res.request_id !== effectiveRequestId ||
    res.data?.meeting_id !== normalizedMeetingId ||
    res.data?.agenda_root_id !== root.id ||
    res.data?.bound_version_no !== selection.candidate.approvedVersionNo
  ) {
    return {
      ok: false,
      error: "Server meeting binding readback did not match the requested approved version or meeting.",
    };
  }

  const returnedHash =
    typeof res.data?.bound_content_sha256 === "string" ? res.data.bound_content_sha256.trim() : "";
  if (!returnedHash || returnedHash !== selection.candidate.approvedContentSha256) {
    return {
      ok: false,
      error: "Server meeting binding ACK returned a missing or mismatched bound_content_sha256.",
    };
  }

  const nextMeetingRev = toRevisionDecimalString(res.data?.meeting_revision);
  if (
    !nextMeetingRev ||
    compareRevisionDecimalStrings(nextMeetingRev, normalizedExpectedRev) <= 0
  ) {
    return {
      ok: false,
      error: "Server meeting binding ACK omitted or failed to advance authoritative meeting_revision.",
    };
  }

  return {
    ok: true,
    binding: {
      meetingId: res.data.meeting_id,
      agendaRootId: res.data.agenda_root_id,
      boundVersionNo: res.data.bound_version_no,
      boundContentSha256: returnedHash,
      meetingRevision: nextMeetingRev,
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
): { valid: true; sourceMeetingId: string } | { valid: false; reason: string } {
  if (!tempAgenda) {
    return { valid: false, reason: "Select a temporary live agenda item to promote." };
  }
  if (!tempAgenda.is_temporary) {
    return { valid: false, reason: "Only temporary live meeting agenda items can be promoted." };
  }
  if (tempAgenda.archived_at || tempAgenda.approval_status === "Archived") {
    return { valid: false, reason: "Archived temporary agenda items cannot be promoted." };
  }
  if ((tempAgenda as { permanent_approved_bypass?: boolean }).permanent_approved_bypass) {
    return { valid: false, reason: "Temporary agenda promotion cannot bypass permanent approval workflow." };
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
  const sourceMeetingId = (tempAgenda.source_meeting_id ?? tempAgenda.meeting_id ?? "").trim();
  if (!sourceMeetingId) {
    return {
      valid: false,
      reason: "Temporary agenda item lacks authoritative source meeting provenance and cannot be promoted.",
    };
  }
  if (!tempAgenda.agenda_title?.trim()) {
    return { valid: false, reason: "Temporary agenda title is required before promotion." };
  }
  return {
    valid: true,
    sourceMeetingId,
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
      sourceMeetingId: string;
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

  const normalizedExpectedRev = expectedRevision.trim();
  if (!isValidRevisionDecimalString(normalizedExpectedRev)) {
    return {
      ok: false,
      error: "A valid expected revision is required before promoting a temporary agenda item.",
    };
  }

  const check = validateTemporaryAgendaForPromotion(tempAgenda, allAgendas);
  if (!check.valid) {
    return { ok: false, error: check.reason };
  }

  const effectiveRequestId = requestId ?? createStudioRequestId();
  const normalizedTenant = tenantId?.trim() || null;
  const res = await rpcClient.invoke<{
    promoted_agenda_id?: string;
    source_temp_agenda_id?: string;
    source_meeting_id?: string | null;
    approval_status?: string;
  }>(
    "temp_agenda_promote",
    {
      request_id: effectiveRequestId,
      root_id: tempAgenda.id,
      version_no: 1,
      ...(normalizedTenant ? { tenant_id: normalizedTenant } : {}),
      expected_revision: normalizedExpectedRev,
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
  const promotedId =
    typeof res.data?.promoted_agenda_id === "string" ? res.data.promoted_agenda_id.trim() : "";
  const returnedSourceMeetingId =
    typeof res.data?.source_meeting_id === "string" ? res.data.source_meeting_id.trim() : "";
  if (
    res.request_id !== effectiveRequestId ||
    !promotedId ||
    promotedId === tempAgenda.id ||
    res.data?.source_temp_agenda_id !== tempAgenda.id ||
    returnedSourceMeetingId !== check.sourceMeetingId
  ) {
    return {
      ok: false,
      error: "Server promotion response omitted or mismatched promoted agenda ID or source meeting provenance.",
    };
  }

  if (res.data?.approval_status && res.data.approval_status === "Approved") {
    return {
      ok: false,
      error: "Promoted temporary agenda must enter formal Studio workflow without bypassing permanent approval.",
    };
  }

  const nextRev = toRevisionDecimalString(res.revision);
  if (!nextRev || compareRevisionDecimalStrings(nextRev, normalizedExpectedRev) <= 0) {
    return {
      ok: false,
      error: "Server promotion response omitted or failed to advance authoritative revision.",
    };
  }

  return {
    ok: true,
    promotedAgendaId: promotedId,
    sourceTempAgendaId: res.data.source_temp_agenda_id,
    sourceMeetingId: returnedSourceMeetingId,
    revision: nextRev,
  };
}
