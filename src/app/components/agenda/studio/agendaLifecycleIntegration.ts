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

const ISO_TIMESTAMP_PARTS_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|([+-])(\d{2}):?(\d{2}))?)?$/i;

const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 1:
    case 3:
    case 5:
    case 7:
    case 8:
    case 10:
    case 12:
      return 31;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    case 2:
      return isLeapYear(year) ? 29 : 28;
    default:
      return 0;
  }
}

export function isValidIsoTimestamp(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  const match = ISO_TIMESTAMP_PARTS_REGEX.exec(trimmed);
  if (!match) return false;
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  if (year < 1970 || year > 9999) return false;
  if (month < 1 || month > 12) return false;
  const maxDay = daysInMonth(year, month);
  if (day < 1 || day > maxDay) return false;
  if (match[4] !== undefined) {
    const hour = Number.parseInt(match[4], 10);
    const minute = Number.parseInt(match[5], 10);
    const second = match[6] !== undefined ? Number.parseInt(match[6], 10) : 0;
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
      return false;
    }
  }
  if (match[7] && match[7].toUpperCase() !== "Z") {
    const tzHour = Number.parseInt(match[9], 10);
    const tzMin = Number.parseInt(match[10], 10);
    if (tzHour < 0 || tzHour > 23 || tzMin < 0 || tzMin > 59) {
      return false;
    }
  }
  return Number.isFinite(Date.parse(trimmed));
}

export function isValidSha256Hex(value: unknown): value is string {
  return typeof value === "string" && SHA256_HEX_REGEX.test(value.trim());
}

export function resolveSnapshotContentSha256(
  snapshot: AgendaVersionSnapshot | null | undefined,
): string {
  if (!snapshot || typeof snapshot !== "object") return "";
  const ext = snapshot as AgendaVersionSnapshot & {
    content_sha256?: unknown;
  };
  if (typeof ext.content_sha256 === "string" && isValidSha256Hex(ext.content_sha256)) {
    return ext.content_sha256.trim();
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
  if (
    typeof (snapshot.root as { agenda_title?: unknown }).agenda_title !== "string" ||
    !String((snapshot.root as { agenda_title?: unknown }).agenda_title).trim()
  ) {
    return {
      valid: false,
      error: `Historical snapshot for v${expectedVersionNo} is missing a frozen root agenda_title.`,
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
    round_version?: unknown;
    round_no?: unknown;
  };
  const snapTenant =
    typeof snapExt.tenant_id === "string" && snapExt.tenant_id.trim()
      ? snapExt.tenant_id.trim()
      : null;
  const rootTenant =
    typeof (snapshot.root as { tenant_id?: unknown }).tenant_id === "string" &&
    String((snapshot.root as { tenant_id?: unknown }).tenant_id).trim()
      ? String((snapshot.root as { tenant_id?: unknown }).tenant_id).trim()
      : null;
  if (snapTenant && rootTenant && snapTenant !== rootTenant) {
    return {
      valid: false,
      error: `Historical snapshot v${expectedVersionNo} has conflicting tenant identifiers.`,
    };
  }
  const effectiveSnapTenant = snapTenant ?? rootTenant;
  const expectedTenant = options?.expectedTenantId?.trim() || null;
  if (expectedTenant) {
    if (!effectiveSnapTenant) {
      return {
        valid: false,
        error: `Historical snapshot v${expectedVersionNo} is missing tenant attribution while tenant "${expectedTenant}" is required.`,
      };
    }
    if (
      (snapTenant && snapTenant !== expectedTenant) ||
      (rootTenant && rootTenant !== expectedTenant)
    ) {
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

  // Validate recipients and decisions
  const toIds = new Set<string>();
  for (const r of snapshot.recipients_to) {
    if (!r || typeof r !== "object" || typeof r.user_id !== "string" || !r.user_id.trim()) {
      return {
        valid: false,
        error: `Historical snapshot for v${expectedVersionNo} contains a malformed To recipient.`,
      };
    }
    if (toIds.has(r.user_id)) {
      return {
        valid: false,
        error: `Historical snapshot for v${expectedVersionNo} contains duplicate To recipient (${r.user_id}).`,
      };
    }
    toIds.add(r.user_id);
  }
  if (toIds.size === 0) {
    return {
      valid: false,
      error: `Historical snapshot for v${expectedVersionNo} must include at least one To approver recipient.`,
    };
  }
  const ccIds = new Set<string>();
  for (const r of snapshot.recipients_cc) {
    if (!r || typeof r !== "object" || typeof r.user_id !== "string" || !r.user_id.trim()) {
      return {
        valid: false,
        error: `Historical snapshot for v${expectedVersionNo} contains a malformed CC recipient.`,
      };
    }
    if (toIds.has(r.user_id) || ccIds.has(r.user_id)) {
      return {
        valid: false,
        error: `Historical snapshot for v${expectedVersionNo} contains duplicate or overlapping CC recipient (${r.user_id}).`,
      };
    }
    ccIds.add(r.user_id);
  }

  if (
    snapExt.round_version !== undefined &&
    snapExt.round_version !== null &&
    (typeof snapExt.round_version !== "number" ||
      !Number.isInteger(snapExt.round_version) ||
      snapExt.round_version < 1)
  ) {
    return {
      valid: false,
      error: `Historical snapshot for v${expectedVersionNo} has an invalid round_version.`,
    };
  }
  if (
    snapExt.round_no !== undefined &&
    snapExt.round_no !== null &&
    (typeof snapExt.round_no !== "number" ||
      !Number.isInteger(snapExt.round_no) ||
      snapExt.round_no < 1)
  ) {
    return {
      valid: false,
      error: `Historical snapshot for v${expectedVersionNo} has an invalid round_no.`,
    };
  }
  if (
    typeof snapExt.round_version === "number" &&
    typeof snapExt.round_no === "number" &&
    snapExt.round_version !== snapExt.round_no
  ) {
    return {
      valid: false,
      error: `Historical snapshot for v${expectedVersionNo} has conflicting round_version and round_no.`,
    };
  }
  const explicitSnapRound =
    typeof snapExt.round_version === "number"
      ? snapExt.round_version
      : typeof snapExt.round_no === "number"
        ? snapExt.round_no
        : null;

  const validDecisionValues = new Set([
    "pending",
    "approved",
    "rejected",
    "revision_requested",
    "closed_unvoted",
  ]);
  const seenDecisionUsers = new Set<string>();
  const decisionRounds = new Set<number>();
  let approvedCount = 0;
  let pendingCount = 0;
  let rejectedCount = 0;
  let revisionRequestedCount = 0;
  let closedUnvotedCount = 0;

  for (const rawDec of snapshot.decisions) {
    if (!rawDec || typeof rawDec !== "object") {
      return {
        valid: false,
        error: `Historical snapshot for v${expectedVersionNo} contains a malformed decision record.`,
      };
    }
    const decUid = typeof rawDec.user_id === "string" ? rawDec.user_id.trim() : "";
    if (!decUid || !toIds.has(decUid) || ccIds.has(decUid)) {
      return {
        valid: false,
        error: `Historical snapshot for v${expectedVersionNo} contains a decision from a non-To recipient (${decUid || "unknown"}).`,
      };
    }
    if (seenDecisionUsers.has(decUid)) {
      return {
        valid: false,
        error: `Historical snapshot for v${expectedVersionNo} contains duplicate decision entries for To recipient (${decUid}).`,
      };
    }
    seenDecisionUsers.add(decUid);

    if (
      typeof rawDec.round_version !== "number" ||
      !Number.isInteger(rawDec.round_version) ||
      rawDec.round_version < 1
    ) {
      return {
        valid: false,
        error: `Historical snapshot for v${expectedVersionNo} contains a decision with an invalid round_version.`,
      };
    }
    if (explicitSnapRound !== null && rawDec.round_version !== explicitSnapRound) {
      return {
        valid: false,
        error: `Historical snapshot for v${expectedVersionNo} contains a decision from round r${rawDec.round_version} that does not match snapshot round r${explicitSnapRound}.`,
      };
    }
    decisionRounds.add(rawDec.round_version);

    const decVal = typeof rawDec.decision === "string" ? rawDec.decision.trim() : "";
    if (!validDecisionValues.has(decVal)) {
      return {
        valid: false,
        error: `Historical snapshot for v${expectedVersionNo} contains an unrecognized decision value ("${decVal}").`,
      };
    }
    if (decVal === "rejected" || decVal === "revision_requested") {
      const trimmedReason = typeof rawDec.reason === "string" ? rawDec.reason.trim() : "";
      const reasonCodePoints = [...trimmedReason].length;
      if (!trimmedReason || reasonCodePoints > 4000) {
        return {
          valid: false,
          error: `Historical snapshot for v${expectedVersionNo} has a ${decVal} decision from (${decUid}) without a valid trimmed reason (1..4000 characters).`,
        };
      }
    }
    if (decVal === "approved") approvedCount += 1;
    else if (decVal === "pending") pendingCount += 1;
    else if (decVal === "rejected") rejectedCount += 1;
    else if (decVal === "revision_requested") revisionRequestedCount += 1;
    else if (decVal === "closed_unvoted") closedUnvotedCount += 1;
  }

  if (decisionRounds.size > 1) {
    return {
      valid: false,
      error: `Historical snapshot for v${expectedVersionNo} contains decisions from mixed approval rounds.`,
    };
  }

  const normalizedSnapStatus = snapshot.approval_status.trim();
  if (normalizedSnapStatus === "Approved") {
    if (
      snapshot.decisions.length !== toIds.size ||
      seenDecisionUsers.size !== toIds.size ||
      approvedCount !== toIds.size ||
      pendingCount > 0 ||
      rejectedCount > 0 ||
      revisionRequestedCount > 0 ||
      closedUnvotedCount > 0
    ) {
      return {
        valid: false,
        error: `Historical snapshot for v${expectedVersionNo} is marked Approved but lacks unanimous approved decisions from all To recipients.`,
      };
    }
  } else if (normalizedSnapStatus === "Partially Approved") {
    if (
      toIds.size < 2 ||
      snapshot.decisions.length !== toIds.size ||
      seenDecisionUsers.size !== toIds.size ||
      approvedCount < 1 ||
      pendingCount < 1 ||
      rejectedCount > 0 ||
      revisionRequestedCount > 0 ||
      closedUnvotedCount > 0
    ) {
      return {
        valid: false,
        error: `Historical snapshot for v${expectedVersionNo} is marked Partially Approved without a valid partial decision matrix.`,
      };
    }
  } else if (normalizedSnapStatus === "Pending Approval") {
    if (
      snapshot.decisions.length !== toIds.size ||
      seenDecisionUsers.size !== toIds.size ||
      pendingCount !== toIds.size ||
      approvedCount > 0 ||
      rejectedCount > 0 ||
      revisionRequestedCount > 0 ||
      closedUnvotedCount > 0
    ) {
      return {
        valid: false,
        error: `Historical snapshot for v${expectedVersionNo} is marked Pending Approval but contains non-pending decisions or an incomplete decision matrix.`,
      };
    }
  } else if (normalizedSnapStatus === "Rejected") {
    if (
      snapshot.decisions.length !== toIds.size ||
      seenDecisionUsers.size !== toIds.size ||
      rejectedCount !== 1 ||
      pendingCount > 0 ||
      revisionRequestedCount > 0 ||
      rejectedCount + approvedCount + closedUnvotedCount !== toIds.size
    ) {
      return {
        valid: false,
        error: `Historical snapshot for v${expectedVersionNo} is marked Rejected without a coherent single terminal rejection decision matrix.`,
      };
    }
  } else if (normalizedSnapStatus === "Revision Requested") {
    if (
      snapshot.decisions.length !== toIds.size ||
      seenDecisionUsers.size !== toIds.size ||
      revisionRequestedCount !== 1 ||
      pendingCount > 0 ||
      rejectedCount > 0 ||
      revisionRequestedCount + approvedCount + closedUnvotedCount !== toIds.size
    ) {
      return {
        valid: false,
        error: `Historical snapshot for v${expectedVersionNo} is marked Revision Requested without a coherent single terminal revision-request decision matrix.`,
      };
    }
  } else {
    return {
      valid: false,
      error: `Historical snapshot for v${expectedVersionNo} has unrecognized approval_status ("${normalizedSnapStatus}").`,
    };
  }

  const seenItemIds = new Set<string>([snapshot.root.id]);
  const itemRecords: Array<{ id: string; parentId: string }> = [];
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
    if (
      itemRec.approval_status === "Archived" ||
      (typeof itemRec.archived_at === "string" && itemRec.archived_at.trim())
    ) {
      return {
        valid: false,
        error: `Historical snapshot item (${itemId}) cannot be archived inside an active frozen version snapshot.`,
      };
    }
    const itemTenant =
      typeof itemRec.tenant_id === "string" && itemRec.tenant_id.trim()
        ? itemRec.tenant_id.trim()
        : null;
    const requiredItemTenant = expectedTenant ?? effectiveSnapTenant;
    if (requiredItemTenant && itemTenant && itemTenant !== requiredItemTenant) {
      return {
        valid: false,
        error: `Historical snapshot item (${itemId}) belongs to a different tenant.`,
      };
    }
    const parentId =
      typeof itemRec.parent_agenda_id === "string" && itemRec.parent_agenda_id.trim()
        ? itemRec.parent_agenda_id.trim()
        : "";
    if (!parentId) {
      return {
        valid: false,
        error: `Historical snapshot item (${itemId}) is missing parent_agenda_id.`,
      };
    }
    seenItemIds.add(itemId);
    itemRecords.push({ id: itemId, parentId });
  }

  // Verify hierarchy inside snapshot is acyclic, connects to snapshot.root.id, and respects max depth <= 3
  const parentMap = new Map(itemRecords.map((it) => [it.id, it.parentId]));
  for (const item of itemRecords) {
    const visited = new Set<string>([item.id]);
    let cursor: string = item.parentId;
    let hops = 1;
    while (cursor !== snapshot.root.id) {
      if (visited.has(cursor) || !parentMap.has(cursor)) {
        return {
          valid: false,
          error: `Historical snapshot for v${expectedVersionNo} contains an orphaned or cyclic item reference.`,
        };
      }
      visited.add(cursor);
      cursor = parentMap.get(cursor)!;
      hops += 1;
      if (hops > 2) {
        return {
          valid: false,
          error: `Historical snapshot item (${item.id}) exceeds maximum 3-level agenda hierarchy depth.`,
        };
      }
    }
  }

  const seenAttachmentKeys = new Set<string>();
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
      if (!uploadId || !isValidSha256Hex(sha)) {
        return {
          valid: false,
          error: `Historical snapshot staged attachment pin is missing upload_id or valid 64-character hex sha256.`,
        };
      }
      const key = `staged:${agendaId}:${uploadId}`;
      if (seenAttachmentKeys.has(key)) {
        return {
          valid: false,
          error: `Historical snapshot contains duplicate staged attachment pin (${uploadId}).`,
        };
      }
      seenAttachmentKeys.add(key);
    } else {
      const docId = typeof linkRec.document_id === "string" ? linkRec.document_id.trim() : "";
      const verId =
        typeof linkRec.document_version_id === "string" && linkRec.document_version_id.trim()
          ? linkRec.document_version_id.trim()
          : typeof linkRec.version_id === "string" && linkRec.version_id.trim()
            ? linkRec.version_id.trim()
            : "";
      if (!docId || !verId) {
        return {
          valid: false,
          error: `Historical snapshot library attachment pin must include both document_id and document_version_id.`,
        };
      }
      const key = `library:${agendaId}:${docId}:${verId}`;
      if (seenAttachmentKeys.has(key)) {
        return {
          valid: false,
          error: `Historical snapshot contains duplicate library attachment pin (${docId}@${verId}).`,
        };
      }
      seenAttachmentKeys.add(key);
    }
  }

  const hasContentShaField =
    "content_sha256" in snapExt &&
    snapExt.content_sha256 !== undefined &&
    snapExt.content_sha256 !== null;
  if (hasContentShaField && !isValidSha256Hex(snapExt.content_sha256)) {
    return {
      valid: false,
      error: `Historical snapshot for v${expectedVersionNo} has a malformed content_sha256 (64-character hex SHA-256 required).`,
    };
  }

  const hasArtifactShaField =
    "artifact_sha256" in snapExt &&
    snapExt.artifact_sha256 !== undefined &&
    snapExt.artifact_sha256 !== null;
  if (hasArtifactShaField && !isValidSha256Hex(snapExt.artifact_sha256)) {
    return {
      valid: false,
      error: `Historical snapshot for v${expectedVersionNo} has a malformed artifact_sha256 (64-character hex SHA-256 required).`,
    };
  }

  if (options?.requireHash) {
    const resolvedContentHash = resolveSnapshotContentSha256(snapshot);
    if (!resolvedContentHash) {
      return {
        valid: false,
        error: `Historical snapshot for v${expectedVersionNo} has a missing or invalid 64-character hex content_sha256.`,
      };
    }
  }

  return { valid: true };
}

function canonicalizeFrozenAttachmentPin(rawLink: unknown): string {
  if (!rawLink || typeof rawLink !== "object") return "corrupt";
  const rec = rawLink as Record<string, unknown>;
  const agendaId = typeof rec.agenda_id === "string" ? rec.agenda_id.trim() : "";
  const order = typeof rec.display_order === "number" ? String(rec.display_order) : "";
  const primary = rec.is_primary === true ? "1" : "0";
  if (rec.origin === "staged") {
    const uploadId = typeof rec.upload_id === "string" ? rec.upload_id.trim() : "";
    const sha = typeof rec.sha256 === "string" ? rec.sha256.trim().toLowerCase() : "";
    return `staged|${agendaId}|${uploadId}|${sha}|${order}|${primary}`;
  }
  const docId = typeof rec.document_id === "string" ? rec.document_id.trim() : "";
  const verId =
    typeof rec.document_version_id === "string" && rec.document_version_id.trim()
      ? rec.document_version_id.trim()
      : typeof rec.version_id === "string" && rec.version_id.trim()
        ? rec.version_id.trim()
        : "";
  return `library|${agendaId}|${docId}|${verId}|${order}|${primary}`;
}

function normStr(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function normRawStr(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function normNumStr(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value)
    ? String(value)
    : typeof value === "string"
      ? value.trim()
      : "";
}

function canonicalizeFrozenItemProjection(rawItem: unknown): string {
  if (!rawItem || typeof rawItem !== "object") return "corrupt";
  const rec = rawItem as Record<string, unknown>;
  return JSON.stringify([
    normStr(rec.id),
    normStr(rec.agenda_id),
    normStr(rec.parent_agenda_id),
    normRawStr(rec.agenda_title),
    normRawStr(rec.description),
    normStr(rec.purpose),
    normNumStr(rec.display_order),
    normNumStr(rec.estimated_duration),
    normStr(rec.presenter_user_id),
    normStr(rec.owner_user_id),
    normStr(rec.priority),
    normStr(rec.confidentiality),
    normRawStr(rec.proposed_decision),
    normRawStr(rec.financial_impact),
    normStr(rec.tenant_id),
  ]);
}

function canonicalizeFrozenRootProjection(rawRoot: unknown): string {
  if (!rawRoot || typeof rawRoot !== "object") return "corrupt";
  const rec = rawRoot as Record<string, unknown>;
  return JSON.stringify([
    normStr(rec.id),
    normStr(rec.agenda_id),
    normRawStr(rec.agenda_title),
    normRawStr(rec.description),
    normStr(rec.purpose),
    normStr(rec.governance_body),
    normStr(rec.confidentiality),
    normStr(rec.agenda_reference),
    normStr(rec.owner_user_id),
    normStr(rec.tenant_id),
  ]);
}

function sortedStringSetEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  for (let i = 0; i < sa.length; i += 1) {
    if (sa[i] !== sb[i]) return false;
  }
  return true;
}

function resolveSnapshotRoundValue(snap: AgendaVersionSnapshot): number | null {
  const ext = snap as AgendaVersionSnapshot & { round_version?: unknown; round_no?: unknown };
  if (typeof ext.round_version === "number" && Number.isInteger(ext.round_version)) {
    return ext.round_version;
  }
  if (typeof ext.round_no === "number" && Number.isInteger(ext.round_no)) {
    return ext.round_no;
  }
  return null;
}

/**
 * Verifies exact frozen snapshot identity preservation across decision and version-create ACK readbacks.
 * Compares the FULL canonical immutable projection — root identity/tenant/title/description/metadata,
 * version_number, round_version, full immutable item content/hierarchy/order, exact To/CC recipient sets,
 * subject/message, template_key/template_revision/artifact_sha256, exact attachment pin tuples, AND
 * content_sha256 — never relying on repeated asserted hash or array length alone.
 * Legitimately mutable decision state (`decisions`, `approval_status`) is preserved.
 */
export function verifyFrozenSnapshotIdentityPreserved(
  beforeSnap: AgendaVersionSnapshot | null | undefined,
  afterSnap: AgendaVersionSnapshot | null | undefined,
): { preserved: boolean; reason?: string } {
  if (!beforeSnap || !afterSnap) {
    return { preserved: false, reason: "Missing before or after frozen snapshot for identity verification." };
  }
  if (beforeSnap.version_number !== afterSnap.version_number) {
    return { preserved: false, reason: "Frozen snapshot version_number drifted." };
  }
  const beforeRound = resolveSnapshotRoundValue(beforeSnap);
  const afterRound = resolveSnapshotRoundValue(afterSnap);
  if (beforeRound !== afterRound) {
    return { preserved: false, reason: "Frozen snapshot round_version drifted." };
  }
  const beforeExt = beforeSnap as unknown as Record<string, unknown>;
  const afterExt = afterSnap as unknown as Record<string, unknown>;
  if (normStr(beforeExt.tenant_id) !== normStr(afterExt.tenant_id)) {
    return { preserved: false, reason: "Frozen snapshot tenant_id drifted." };
  }

  const beforeHash = resolveSnapshotContentSha256(beforeSnap);
  const afterHash = resolveSnapshotContentSha256(afterSnap);
  if (!beforeHash || !afterHash || beforeHash !== afterHash) {
    return { preserved: false, reason: "Frozen snapshot content_sha256 drifted or is missing." };
  }

  if (canonicalizeFrozenRootProjection(beforeSnap.root) !== canonicalizeFrozenRootProjection(afterSnap.root)) {
    return { preserved: false, reason: "Frozen snapshot root identity or immutable content drifted." };
  }

  const beforeTo = beforeSnap.recipients_to.map((r) =>
    JSON.stringify([normStr(r.user_id), normStr(r.email)]),
  );
  const afterTo = afterSnap.recipients_to.map((r) =>
    JSON.stringify([normStr(r.user_id), normStr(r.email)]),
  );
  if (!sortedStringSetEqual(beforeTo, afterTo)) {
    return { preserved: false, reason: "Frozen snapshot To recipient identities drifted." };
  }

  const beforeCc = (beforeSnap.recipients_cc ?? []).map((r) =>
    JSON.stringify([normStr(r.user_id), normStr(r.email)]),
  );
  const afterCc = (afterSnap.recipients_cc ?? []).map((r) =>
    JSON.stringify([normStr(r.user_id), normStr(r.email)]),
  );
  if (!sortedStringSetEqual(beforeCc, afterCc)) {
    return { preserved: false, reason: "Frozen snapshot CC recipient identities drifted." };
  }

  if (normRawStr(beforeExt.subject) !== normRawStr(afterExt.subject)) {
    return { preserved: false, reason: "Frozen snapshot cover subject drifted." };
  }
  if (normRawStr(beforeExt.message) !== normRawStr(afterExt.message)) {
    return { preserved: false, reason: "Frozen snapshot cover message drifted." };
  }

  const beforeItems = beforeSnap.items.map(canonicalizeFrozenItemProjection);
  const afterItems = afterSnap.items.map(canonicalizeFrozenItemProjection);
  if (!sortedStringSetEqual(beforeItems, afterItems)) {
    return { preserved: false, reason: "Frozen snapshot item hierarchy, order, or immutable text drifted." };
  }

  const beforePins = beforeSnap.attachment_links.map(canonicalizeFrozenAttachmentPin);
  const afterPins = afterSnap.attachment_links.map(canonicalizeFrozenAttachmentPin);
  if (!sortedStringSetEqual(beforePins, afterPins)) {
    return { preserved: false, reason: "Frozen snapshot attachment pin identities drifted." };
  }

  const beforeTplKey = normStr(beforeExt.template_key);
  const afterTplKey = normStr(afterExt.template_key);
  if ((beforeTplKey || afterTplKey) && beforeTplKey !== afterTplKey) {
    return { preserved: false, reason: "Frozen snapshot template_key drifted." };
  }
  const beforeTplRev = normNumStr(beforeExt.template_revision);
  const afterTplRev = normNumStr(afterExt.template_revision);
  if ((beforeTplRev || afterTplRev) && beforeTplRev !== afterTplRev) {
    return { preserved: false, reason: "Frozen snapshot template_revision drifted." };
  }
  const beforeArtifact = normStr(beforeExt.artifact_sha256).toLowerCase();
  const afterArtifact = normStr(afterExt.artifact_sha256).toLowerCase();
  if ((beforeArtifact || afterArtifact) && beforeArtifact !== afterArtifact) {
    return { preserved: false, reason: "Frozen snapshot artifact_sha256 drifted." };
  }

  return { preserved: true };
}

// ── C01 Authoritative Maker-Scoped Draft List Consumer (`draft_list`) ────────

export interface AuthoritativeDraftListRow {
  root_id: string;
  version_no: number;
  revision: string;
  title: string;
  reference: string;
  updated_at: string;
  status: "Draft";
  child_count: number | null;
}

export type AuthoritativeDraftListResult =
  | {
      ok: true;
      total: number;
      limit: number;
      offset: number;
      rows: AuthoritativeDraftListRow[];
    }
  | {
      ok: false;
      kind: "unavailable" | "forbidden" | "error";
      error: string;
    };

export const DRAFT_LIST_DEFAULT_LIMIT = 20;
export const DRAFT_LIST_MAX_LIMIT = 100;
export const DRAFT_LIST_MAX_QUERY_CHARS = 180;

/**
 * C01 scoped read consumer for `public.convay_agenda_studio(p_operation='draft_list', p_request=...)`.
 * Maker-owned active unarchived root drafts only; distinguishes empty list from unavailable/forbidden/error.
 */
export async function fetchAuthoritativeDraftList(params: {
  rpcClient: AgendaStudioRpcTransport;
  capabilities: AgendaStudioBackendCapabilities;
  tenantId?: string | null;
  query?: string;
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
}): Promise<AuthoritativeDraftListResult> {
  const {
    rpcClient,
    capabilities,
    tenantId,
    query = "",
    limit = DRAFT_LIST_DEFAULT_LIMIT,
    offset = 0,
    signal,
  } = params;

  if (!capabilities.rpcAvailable || !capabilities.draftListAvailable) {
    return {
      ok: false,
      kind: "unavailable",
      error: "Authoritative Studio draft listing (draft_list) is not enabled on this backend environment.",
    };
  }

  const trimmedQuery = typeof query === "string" ? query.trim() : "";
  if (Array.from(trimmedQuery).length > DRAFT_LIST_MAX_QUERY_CHARS) {
    return {
      ok: false,
      kind: "error",
      error: `Draft search query exceeds the ${DRAFT_LIST_MAX_QUERY_CHARS}-character limit.`,
    };
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > DRAFT_LIST_MAX_LIMIT) {
    return {
      ok: false,
      kind: "error",
      error: `Draft list limit must be an integer between 1 and ${DRAFT_LIST_MAX_LIMIT}.`,
    };
  }
  if (!Number.isInteger(offset) || offset < 0) {
    return {
      ok: false,
      kind: "error",
      error: "Draft list offset must be a nonnegative integer.",
    };
  }

  const normalizedTenant = tenantId?.trim() || null;
  const reqId = createStudioRequestId();
  const res = await rpcClient.invoke<{
    total?: unknown;
    limit?: unknown;
    offset?: unknown;
    rows?: unknown;
  }>(
    "draft_list",
    {
      request_id: reqId,
      ...(normalizedTenant ? { tenant_id: normalizedTenant } : {}),
      expected_revision: null,
      args: {
        query: trimmedQuery,
        limit,
        offset,
      },
    },
    signal,
  );

  if (!res.ok) {
    if (res.code === "FORBIDDEN") {
      return { ok: false, kind: "forbidden", error: res.message || "Access denied to Studio drafts." };
    }
    if (res.code === "UNAVAILABLE" || res.code === "DEPENDENCY_UNAVAILABLE") {
      return { ok: false, kind: "unavailable", error: res.message || "Studio draft list is unavailable." };
    }
    return { ok: false, kind: "error", error: res.message || "Failed to load authoritative Studio drafts." };
  }

  if (
    res.request_id !== reqId ||
    (normalizedTenant && res.tenant_id !== undefined && res.tenant_id !== null && res.tenant_id !== normalizedTenant)
  ) {
    return {
      ok: false,
      kind: "error",
      error: "Server draft_list response identity did not match the requested scope.",
    };
  }

  const total = res.data?.total;
  const respLimit = res.data?.limit;
  const respOffset = res.data?.offset;
  const rawRows = res.data?.rows;
  if (
    typeof total !== "number" ||
    !Number.isInteger(total) ||
    total < 0 ||
    typeof respLimit !== "number" ||
    !Number.isInteger(respLimit) ||
    respLimit < 1 ||
    typeof respOffset !== "number" ||
    !Number.isInteger(respOffset) ||
    respOffset < 0 ||
    !Array.isArray(rawRows)
  ) {
    return {
      ok: false,
      kind: "error",
      error: "Server draft_list response returned malformed pagination or rows metadata.",
    };
  }

  const parsedRows: AuthoritativeDraftListRow[] = [];
  const seenKeys = new Set<string>();
  for (const item of rawRows) {
    if (!item || typeof item !== "object") {
      return { ok: false, kind: "error", error: "Server draft_list returned a malformed draft row." };
    }
    const rec = item as Record<string, unknown>;
    const rootId = typeof rec.root_id === "string" ? rec.root_id.trim() : "";
    const verNo = rec.version_no;
    const revStr = toRevisionDecimalString(rec.revision as string | number | null | undefined);
    const title = typeof rec.title === "string" ? rec.title : "";
    const reference = typeof rec.reference === "string" ? rec.reference : "";
    const updatedAt = typeof rec.updated_at === "string" ? rec.updated_at.trim() : "";
    const status = typeof rec.status === "string" ? rec.status.trim() : "";
    const childCount = rec.child_count == null ? null : rec.child_count;
    if (
      !rootId ||
      typeof verNo !== "number" ||
      !Number.isInteger(verNo) ||
      verNo < 1 ||
      !revStr ||
      !updatedAt ||
      status !== "Draft" ||
      (childCount !== null && (typeof childCount !== "number" || !Number.isSafeInteger(childCount) || childCount < 0))
    ) {
      return {
        ok: false,
        kind: "error",
        error: "Server draft_list row failed strict draft identity/revision validation.",
      };
    }
    const dedupeKey = `${rootId}::v${verNo}`;
    if (seenKeys.has(dedupeKey)) {
      return {
        ok: false,
        kind: "error",
        error: `Server draft_list returned duplicate canonical root/version entry (${dedupeKey}).`,
      };
    }
    seenKeys.add(dedupeKey);
    parsedRows.push({
      root_id: rootId,
      version_no: verNo,
      revision: revStr,
      title,
      reference,
      updated_at: updatedAt,
      status: "Draft",
      child_count: childCount as number | null,
    });
  }

  return {
    ok: true,
    total,
    limit: respLimit,
    offset: respOffset,
    rows: parsedRows,
  };
}

export async function fetchExactHistoricalVersionSnapshot(params: {
  rpcClient: AgendaStudioRpcTransport;
  capabilities: AgendaStudioBackendCapabilities;
  rootId: string;
  versionNo: number;
  tenantId?: string | null;
  expectedTenantId?: string | null;
  signal?: AbortSignal;
}): Promise<
  | { ok: true; snapshot: AgendaVersionSnapshot; readOnly: true }
  | { ok: false; error: string; code: string }
> {
  const { rpcClient, capabilities, rootId, versionNo, tenantId, expectedTenantId, signal } = params;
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
  const normalizedTenant = (tenantId ?? expectedTenantId)?.trim() || null;
  const reqId = createStudioRequestId();
  const res = await rpcClient.invoke<{ snapshot?: AgendaVersionSnapshot; read_only?: boolean }>(
    "version_read_exact",
    {
      request_id: reqId,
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
    res.request_id !== reqId ||
    res.root_id !== rootId ||
    res.version_no !== versionNo ||
    (normalizedTenant && res.tenant_id !== undefined && res.tenant_id !== null && res.tenant_id !== normalizedTenant) ||
    res.data?.read_only !== true
  ) {
    return {
      ok: false,
      code: "INVALID_SNAPSHOT",
      error: `Server historical response envelope did not match requested v${versionNo} / ${rootId}.`,
    };
  }
  const integrity = validateHistoricalSnapshotIntegrity(res.data?.snapshot, versionNo, rootId, {
    expectedTenantId: normalizedTenant,
    requireHash: true,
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
): { valid: true; roundNo: number | null } | { valid: false; error: string } {
  const snapWithRound = snap as AgendaVersionSnapshot & {
    round_version?: unknown;
    round_no?: unknown;
  };
  const explicitSnapRound =
    typeof snapWithRound.round_version === "number" &&
    Number.isInteger(snapWithRound.round_version) &&
    snapWithRound.round_version >= 1
      ? snapWithRound.round_version
      : typeof snapWithRound.round_no === "number" &&
          Number.isInteger(snapWithRound.round_no) &&
          snapWithRound.round_no >= 1
        ? snapWithRound.round_no
        : null;

  const decisionRounds = new Set<number>();
  for (const d of snap.decisions) {
    if (typeof d.round_version === "number" && Number.isInteger(d.round_version) && d.round_version >= 1) {
      decisionRounds.add(d.round_version);
    }
  }
  if (decisionRounds.size > 1) {
    return {
      valid: false,
      error: `Frozen snapshot for v${snap.version_number} contains conflicting decision round numbers.`,
    };
  }
  const decisionRound = decisionRounds.size === 1 ? [...decisionRounds][0] : null;
  if (explicitSnapRound !== null && decisionRound !== null && explicitSnapRound !== decisionRound) {
    return {
      valid: false,
      error: `Frozen snapshot for v${snap.version_number} round metadata (r${explicitSnapRound}) conflicts with decision round (r${decisionRound}).`,
    };
  }
  return {
    valid: true,
    roundNo: explicitSnapRound ?? decisionRound,
  };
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
    requestedVersionNumber: link.versionNo,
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

  if (!targetVersionExists || projection.displayedVersionNumber !== link.versionNo) {
    return {
      allowed: false,
      error: `Version v${link.versionNo} is not accessible for your account on this agenda.`,
    };
  }

  // Exact round validation — never silently substitute current studioMeta.round_version for a historical/mismatched round
  let resolvedRoundNo: number | null;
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
    const roundEval = getExpectedRoundForSnapshot(snapForVersion);
    if (!roundEval.valid) {
      return {
        allowed: false,
        error: roundEval.error,
      };
    }
    if (link.roundNo !== undefined && link.roundNo !== null) {
      if (roundEval.roundNo === null || link.roundNo !== roundEval.roundNo) {
        return {
          allowed: false,
          error: `Notification round (r${link.roundNo}) does not match frozen v${link.versionNo} round (${roundEval.roundNo ? `r${roundEval.roundNo}` : "unverified"}).`,
        };
      }
    }
    resolvedRoundNo = roundEval.roundNo ?? snapForVersion.version_number;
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

  const isCurrentEditableDraft =
    !snapForVersion &&
    isUnsentDraft &&
    link.versionNo === studioMeta.business_version &&
    scope.canEditDraft;

  return {
    allowed: true,
    stage: isCurrentEditableDraft ? "builder" : "review",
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
  const reqId = createStudioRequestId();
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
      request_id: reqId,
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
    res.request_id !== reqId ||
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
    stage: res.data.stage === "builder" && localCheck.stage === "builder" ? "builder" : "review",
    isHistoricalOnly: Boolean(res.data.is_historical_only || localCheck.isHistoricalOnly),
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
 * Never selects working drafts, rejected/revision-requested snapshots or roots, or archived agendas,
 * and NEVER substitutes mutable working draft `template_confirmed_sha256` when the frozen snapshot hash is absent.
 */
export interface ApprovedVersionPinSelectionOptions {
  pinnedVersionNo?: number | null;
  pinnedContentSha256?: string | null;
  pinnedSnapshotSha256?: string | null;
  requireBoundPin?: boolean;
}

/**
 * Selects ONLY an immutable, approved agenda version snapshot eligible for meeting binding.
 * Never selects working drafts, rejected/revision-requested snapshots or roots, or archived agendas,
 * and NEVER substitutes mutable working draft `template_confirmed_sha256` when the frozen snapshot hash is absent.
 * When `pinOptions` is provided (bound meeting context), requires BOTH a valid positive integer
 * `pinnedVersionNo` AND a valid 64-hex content hash (rejecting version-only, hash-only, null/empty,
 * or conflicting `pinnedContentSha256`/`pinnedSnapshotSha256` aliases), and resolves that exact
 * historical approved snapshot even if a newer business version (vN+1) has since been drafted or approved.
 */
export function selectBindableApprovedAgendaVersion(
  root: AgendaSubmission | null | undefined,
  studioMeta?: AgendaStudioMetadata | null,
  pinOptions?: ApprovedVersionPinSelectionOptions,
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

  const isBoundContext = pinOptions !== undefined;
  let normalizedBoundHash: string | null = null;
  let targetVersionNo = meta.approved_version;

  if (isBoundContext) {
    const rawVer = pinOptions.pinnedVersionNo;
    if (
      typeof rawVer !== "number" ||
      !Number.isInteger(rawVer) ||
      rawVer < 1 ||
      rawVer > meta.approved_version
    ) {
      return {
        eligible: false,
        reason: `Bound agenda ${root.id} requires a valid approved_version_no (got ${String(rawVer)}).`,
      };
    }

    const contentSha =
      typeof pinOptions.pinnedContentSha256 === "string"
        ? pinOptions.pinnedContentSha256.trim()
        : "";
    const snapSha =
      typeof pinOptions.pinnedSnapshotSha256 === "string"
        ? pinOptions.pinnedSnapshotSha256.trim()
        : "";
    if (contentSha && snapSha && contentSha.toLowerCase() !== snapSha.toLowerCase()) {
      return {
        eligible: false,
        reason: `Bound agenda ${root.id} has conflicting approved_content_sha256 and snapshot_sha256 hashes.`,
      };
    }
    const resolvedPinHash = (contentSha || snapSha).toLowerCase();
    if (!isValidSha256Hex(resolvedPinHash)) {
      return {
        eligible: false,
        reason: `Bound agenda ${root.id} requires a valid 64-character hex approved_content_sha256 alongside approved_version_no v${rawVer}.`,
      };
    }

    targetVersionNo = rawVer;
    normalizedBoundHash = resolvedPinHash;
  }

  const approvedSnap = meta.snapshots.find((s) => s.version_number === targetVersionNo);
  const rootTenant = (root as { tenant_id?: string | null }).tenant_id ?? null;
  const integrity = validateHistoricalSnapshotIntegrity(approvedSnap, targetVersionNo, root.id, {
    expectedTenantId: rootTenant,
    requireHash: true,
  });
  if (!integrity.valid || !approvedSnap) {
    return {
      eligible: false,
      reason: integrity.error ?? `Approved snapshot v${targetVersionNo} is missing or corrupt.`,
    };
  }
  if (approvedSnap.approval_status !== "Approved") {
    return {
      eligible: false,
      reason: `Snapshot v${targetVersionNo} has status "${approvedSnap.approval_status}" and cannot be bound as Approved.`,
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
      reason: `Snapshot v${targetVersionNo} root state (${snapRootStatus || "Archived"}) is not eligible for meeting binding.`,
    };
  }

  const sha = resolveSnapshotContentSha256(approvedSnap);
  if (!sha) {
    return {
      eligible: false,
      reason: `Approved snapshot v${targetVersionNo} lacks an immutable 64-character hex content_sha256 hash.`,
    };
  }

  if (normalizedBoundHash !== null && normalizedBoundHash !== sha.toLowerCase()) {
    return {
      eligible: false,
      reason: `Pinned approved_content_sha256 does not match frozen approved snapshot v${targetVersionNo} for agenda ${root.id}.`,
    };
  }

  return {
    eligible: true,
    candidate: {
      rootId: root.id,
      approvedVersionNo: targetVersionNo,
      approvedContentSha256: sha,
      approvedSnapshot: approvedSnap,
      title: String(approvedSnap.root?.agenda_title ?? ""),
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
  if (!isValidSha256Hex(returnedHash) || returnedHash !== selection.candidate.approvedContentSha256) {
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

export interface ApprovedAgendaSetPin {
  agenda_root_id: string;
  approved_version_no: number;
  approved_content_sha256: string;
}

export interface MeetingAgendaSetBindingResult {
  ok: boolean;
  recovered?: boolean;
  uncertain?: boolean;
  requestId?: string;
  error?: string;
  bindingSet?: {
    meetingId: string;
    meetingRevision: string;
    scheduled?: true;
    meetingStatus?: "Scheduled";
    bindings: Array<{
      agendaRootId: string;
      boundVersionNo: number;
      boundContentSha256: string;
      meetingRevision: string;
    }>;
  };
}

interface RawMeetingBindSetResponseData {
  meeting_id?: string;
  meeting_revision?: string | number;
  committed?: boolean;
  status?: string;
  scheduled?: boolean;
  meeting_status?: string;
  bindings?: Array<{
    agenda_root_id?: string;
    bound_version_no?: number;
    bound_content_sha256?: string;
    meeting_revision?: string | number;
  }>;
}

function validateCommittedMeetingBindSetData(params: {
  data: RawMeetingBindSetResponseData | undefined;
  envelopeRevision?: string | null;
  meetingId: string;
  expectedMeetingRevision: string;
  pins: readonly ApprovedAgendaSetPin[];
  scheduleNow: boolean;
}): { valid: true; bindingSet: NonNullable<MeetingAgendaSetBindingResult["bindingSet"]> } | { valid: false; error: string } {
  const { data, envelopeRevision, meetingId, expectedMeetingRevision, pins, scheduleNow } = params;
  if (!data || data.meeting_id !== meetingId) {
    return { valid: false, error: "Server meeting set binding response omitted or mismatched meeting_id." };
  }
  if (scheduleNow ? data.scheduled !== true || data.meeting_status !== "Scheduled" : data.scheduled === true || data.meeting_status === "Scheduled") {
    return { valid: false, error: "Server meeting set receipt does not match the requested scheduling intent." };
  }
  const nextMeetingRev =
    toRevisionDecimalString(data.meeting_revision) ?? toRevisionDecimalString(envelopeRevision);
  if (!nextMeetingRev || compareRevisionDecimalStrings(nextMeetingRev, expectedMeetingRevision) <= 0) {
    return {
      valid: false,
      error: "Server meeting set binding response omitted or failed to advance authoritative meeting_revision.",
    };
  }
  if (!Array.isArray(data.bindings) || data.bindings.length !== pins.length) {
    return {
      valid: false,
      error: "Server meeting set binding response returned missing, extra, or incomplete bindings.",
    };
  }
  const seenReturnedRoots = new Set<string>();
  const verifiedBindings: NonNullable<MeetingAgendaSetBindingResult["bindingSet"]>["bindings"] = [];
  for (let i = 0; i < pins.length; i += 1) {
    const expectedPin = pins[i];
    const returned = data.bindings[i];
    if (!returned || typeof returned !== "object") {
      return { valid: false, error: "Server meeting set binding response contained a malformed binding entry." };
    }
    const retRoot = typeof returned.agenda_root_id === "string" ? returned.agenda_root_id.trim() : "";
    const retHash =
      typeof returned.bound_content_sha256 === "string" ? returned.bound_content_sha256.trim().toLowerCase() : "";
    const retRev = toRevisionDecimalString(returned.meeting_revision) ?? nextMeetingRev;
    if (
      retRoot !== expectedPin.agenda_root_id ||
      seenReturnedRoots.has(retRoot) ||
      returned.bound_version_no !== expectedPin.approved_version_no ||
      !isValidSha256Hex(retHash) ||
      retHash !== expectedPin.approved_content_sha256.toLowerCase()
    ) {
      return {
        valid: false,
        error: `Server meeting set binding entry #${i + 1} did not match requested ordered pin (${expectedPin.agenda_root_id} v${expectedPin.approved_version_no}).`,
      };
    }
    seenReturnedRoots.add(retRoot);
    verifiedBindings.push({
      agendaRootId: retRoot,
      boundVersionNo: returned.bound_version_no,
      boundContentSha256: retHash,
      meetingRevision: retRev,
    });
  }
  return {
    valid: true,
    bindingSet: {
      meetingId,
      meetingRevision: nextMeetingRev,
      bindings: verifiedBindings,
      ...(scheduleNow ? { scheduled: true as const, meetingStatus: "Scheduled" as const } : {}),
    },
  };
}

/**
 * C15 atomic ordered-set consumer (`meeting_bind_approved_set` + exact `result` recovery).
 * Binds the complete ordered set of approved Studio agenda versions to an EXISTING empty draft
 * meeting atomically using a single stable operation UUID. Never substitutes a per-agenda loop
 * or fabricates success on ambiguous timeout.
 */
export async function bindApprovedAgendaVersionSetToMeeting(params: {
  rpcClient: AgendaStudioRpcTransport;
  capabilities: AgendaStudioBackendCapabilities;
  meetingId: string;
  expectedMeetingRevision: string;
  pins: readonly ApprovedAgendaSetPin[];
  tenantId?: string | null;
  requestId?: string;
  scheduleNow?: boolean;
  signal?: AbortSignal;
}): Promise<MeetingAgendaSetBindingResult> {
  const {
    rpcClient,
    capabilities,
    meetingId,
    expectedMeetingRevision,
    pins,
    tenantId,
    requestId,
    scheduleNow = false,
    signal,
  } = params;

  if (!capabilities.rpcAvailable || !capabilities.c15MeetingBindSetAvailable) {
    return {
      ok: false,
      error: "Atomic ordered-set approved agenda binding (meeting_bind_approved_set) is not enabled on this backend environment.",
    };
  }
  if (scheduleNow && (!capabilities.c15MeetingScheduleAvailable || !tenantId?.trim())) {
    return { ok: false, error: "Authorized atomic C15 scheduling and explicit tenant scope are required." };
  }
  const normalizedMeetingId = meetingId.trim();
  const normalizedExpectedRev = expectedMeetingRevision.trim();
  if (!normalizedMeetingId || !isValidRevisionDecimalString(normalizedExpectedRev)) {
    return {
      ok: false,
      error: "Valid existing draft meeting ID and decimal expected_revision are required for ordered set binding.",
    };
  }
  if (!Array.isArray(pins) || pins.length === 0) {
    return {
      ok: false,
      error: "At least one approved Studio agenda pin is required for ordered set binding.",
    };
  }

  const normalizedPins: ApprovedAgendaSetPin[] = [];
  const seenRoots = new Set<string>();
  for (const pin of pins) {
    const rootId = typeof pin.agenda_root_id === "string" ? pin.agenda_root_id.trim() : "";
    const verNo = pin.approved_version_no;
    const sha = typeof pin.approved_content_sha256 === "string" ? pin.approved_content_sha256.trim().toLowerCase() : "";
    if (!rootId || seenRoots.has(rootId) || !Number.isInteger(verNo) || verNo < 1 || !isValidSha256Hex(sha)) {
      return {
        ok: false,
        error: "Ordered agenda pin set contains duplicate, unapproved, or malformed (agenda_root_id, approved_version_no, approved_content_sha256).",
      };
    }
    seenRoots.add(rootId);
    normalizedPins.push({
      agenda_root_id: rootId,
      approved_version_no: verNo,
      approved_content_sha256: sha,
    });
  }

  const effectiveRequestId = requestId ?? createStudioRequestId();
  const normalizedTenant = tenantId?.trim() || null;

  const res = await rpcClient.invoke<RawMeetingBindSetResponseData>(
    "meeting_bind_approved_set",
    {
      request_id: effectiveRequestId,
      ...(normalizedTenant ? { tenant_id: normalizedTenant } : {}),
      expected_revision: normalizedExpectedRev,
      args: {
        meeting_id: normalizedMeetingId,
        pins: normalizedPins,
        ...(scheduleNow ? { schedule_now: true } : {}),
      },
    },
    signal,
  );

  if (res.ok) {
    if (
      res.request_id !== effectiveRequestId ||
      (normalizedTenant && res.tenant_id !== undefined && res.tenant_id !== null && res.tenant_id !== normalizedTenant)
    ) {
      return {
        ok: false,
        uncertain: true,
        requestId: effectiveRequestId,
        error: "Server meeting_bind_approved_set response identity did not match request UUID or tenant.",
      };
    }
    const validated = validateCommittedMeetingBindSetData({
      data: res.data,
      envelopeRevision: res.revision,
      meetingId: normalizedMeetingId,
      expectedMeetingRevision: normalizedExpectedRev,
      pins: normalizedPins,
      scheduleNow,
    });
    if (!validated.valid) {
      return {
        ok: false,
        uncertain: true,
        requestId: effectiveRequestId,
        error: validated.error,
      };
    }
    return {
      ok: true,
      recovered: false,
      requestId: effectiveRequestId,
      bindingSet: validated.bindingSet,
    };
  }

  // Definitive server non-commit rejection: zero bindings committed, safe to report without false recovery.
  if (res.authoritative_noncommit === true) {
    return {
      ok: false,
      uncertain: false,
      requestId: effectiveRequestId,
      error: res.message || "Approved agenda set binding was rejected by server.",
    };
  }

  // Ambiguous / timeout / lost-ACK outcome: recover using exact same UUID via `result` operation!
  const lookupRes = await rpcClient.invoke<RawMeetingBindSetResponseData>(
    "result",
    {
      request_id: effectiveRequestId,
      ...(normalizedTenant ? { tenant_id: normalizedTenant } : {}),
      expected_revision: null,
      args: {
        meeting_id: normalizedMeetingId,
        lookup_request_id: effectiveRequestId,
        expected_operation: "meeting_bind_approved_set",
      },
    },
    signal,
  );

  if (lookupRes.ok) {
    if (
      lookupRes.request_id !== effectiveRequestId ||
      (normalizedTenant && lookupRes.tenant_id !== undefined && lookupRes.tenant_id !== null && lookupRes.tenant_id !== normalizedTenant)
    ) {
      return {
        ok: false,
        uncertain: true,
        requestId: effectiveRequestId,
        error: "Recovery result response identity did not match request UUID or tenant.",
      };
    }
    const validated = validateCommittedMeetingBindSetData({
      data: lookupRes.data,
      envelopeRevision: lookupRes.revision,
      meetingId: normalizedMeetingId,
      expectedMeetingRevision: normalizedExpectedRev,
      pins: normalizedPins,
      scheduleNow,
    });
    if (!validated.valid) {
      return {
        ok: false,
        uncertain: true,
        requestId: effectiveRequestId,
        error: validated.error,
      };
    }
    return {
      ok: true,
      recovered: true,
      requestId: effectiveRequestId,
      bindingSet: validated.bindingSet,
    };
  }

  if (lookupRes.authoritative_noncommit === true) {
    return {
      ok: false,
      uncertain: false,
      requestId: effectiveRequestId,
      error: lookupRes.message || "Approved agenda set binding did not commit on server.",
    };
  }

  return {
    ok: false,
    uncertain: true,
    requestId: effectiveRequestId,
    error:
      lookupRes.message ||
      res.message ||
      "Approved agenda set binding outcome is uncertain; keep the planning draft intact and retry with the same request ID.",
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
      immutableSourceVerified?: true;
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
    temp_agenda_id?: string;
    source_meeting_id?: string | null;
    approval_status?: string;
    source_revision?: string | number;
    source_unchanged?: boolean;
    source_sha256?: string;
    promoted_revision?: string | number;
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
  const returnedSourceTempId =
    typeof res.data?.source_temp_agenda_id === "string" && res.data.source_temp_agenda_id.trim()
      ? res.data.source_temp_agenda_id.trim()
      : typeof res.data?.temp_agenda_id === "string" && res.data.temp_agenda_id.trim()
        ? res.data.temp_agenda_id.trim()
        : "";
  const returnedSourceMeetingId =
    typeof res.data?.source_meeting_id === "string" ? res.data.source_meeting_id.trim() : "";
  if (
    res.request_id !== effectiveRequestId ||
    !promotedId ||
    promotedId === tempAgenda.id ||
    returnedSourceTempId !== tempAgenda.id ||
    returnedSourceMeetingId !== check.sourceMeetingId ||
    (res.root_id !== null && res.root_id !== undefined && res.root_id !== tempAgenda.id) ||
    (normalizedTenant && res.tenant_id !== null && res.tenant_id !== undefined && res.tenant_id !== normalizedTenant)
  ) {
    return {
      ok: false,
      error: "Server promotion response omitted or mismatched promoted agenda ID or source meeting provenance.",
    };
  }

  if (res.data?.approval_status === "Approved") {
    return {
      ok: false,
      error: "Promoted temporary agenda must enter formal Studio workflow without bypassing permanent approval.",
    };
  }

  if (res.data?.approval_status !== "Draft" && res.data?.approval_status !== "Incomplete") {
    return {
      ok: false,
      error: "Server promotion response omitted or returned a non-Draft approval_status for the promoted Studio agenda.",
    };
  }

  const nextRev = toRevisionDecimalString(res.data?.source_revision);
  // C16 creates a new independent draft without mutating the historical source.
  // Accept an unchanged source only when the exact persisted receipt and
  // authorized Studio draft both prove the same immutable provenance.
  if (res.data?.source_unchanged !== undefined) {
    const promotedRevision = toRevisionDecimalString(res.data.promoted_revision);
    const sourceHash = res.data.source_sha256;
    const exactTenant = res.tenant_id;
    const invalid = { ok: false as const, error: "Immutable promotion provenance or authorized draft readback could not be verified. Retry safely to confirm." };
    if (
      res.data.source_unchanged !== true ||
      !nextRev || compareRevisionDecimalStrings(nextRev, normalizedExpectedRev) !== 0 ||
      res.revision !== nextRev ||
      res.root_id !== tempAgenda.id || res.version_no !== 1 ||
      !exactTenant || (normalizedTenant && exactTenant !== normalizedTenant) ||
      !promotedRevision || typeof sourceHash !== "string" || !SHA256_HEX_REGEX.test(sourceHash) ||
      res.data.approval_status !== "Draft" ||
      !["committed", "no_op", "unchanged"].includes(res.status ?? "")
    ) return invalid;

    try {
      const receipt = await rpcClient.lookupOperationResult<typeof res.data>(
        effectiveRequestId, tempAgenda.id, signal, "temp_agenda_promote", 1, exactTenant,
      );
      if (!receipt.ok || receipt.request_id !== effectiveRequestId ||
          receipt.root_id !== tempAgenda.id || receipt.version_no !== 1 ||
          receipt.tenant_id !== exactTenant || receipt.revision !== nextRev ||
          !["committed", "no_op", "unchanged"].includes(receipt.status ?? "") ||
          receipt.data?.source_unchanged !== true ||
          receipt.data?.promoted_agenda_id !== promotedId ||
          receipt.data?.source_temp_agenda_id !== returnedSourceTempId ||
          receipt.data?.source_meeting_id !== returnedSourceMeetingId ||
          receipt.data?.source_revision !== nextRev ||
          receipt.data?.source_sha256 !== sourceHash ||
          toRevisionDecimalString(receipt.data?.promoted_revision) !== promotedRevision ||
          receipt.data?.approval_status !== "Draft") return invalid;

      const readId = createStudioRequestId();
      const readback = await rpcClient.invoke<{
        root?: Record<string, unknown>;
        revisions?: Record<string, string | number>;
      }>("draft_read", {
        request_id: readId, root_id: promotedId, version_no: 1,
        tenant_id: exactTenant, expected_revision: null, args: {},
      }, signal);
      if (!readback.ok || readback.request_id !== readId ||
          readback.root_id !== promotedId || readback.version_no !== 1 ||
          readback.tenant_id !== exactTenant) return invalid;
      const root = readback.data?.root;
      const readRev = toRevisionDecimalString(readback.data?.revisions?.[promotedId]);
      if (!root || root.id !== promotedId || root.tenant_id !== exactTenant ||
          root.studio_root_id !== promotedId || root.studio_version_no !== 1 ||
          root.is_temporary !== false || root.approval_status !== "Draft" ||
          root.source_temporary_agenda_id !== returnedSourceTempId ||
          root.source_meeting_id !== returnedSourceMeetingId ||
          root.source_temporary_revision !== nextRev ||
          root.source_temporary_sha256 !== sourceHash ||
          !readRev || compareRevisionDecimalStrings(readRev, promotedRevision) < 0) return invalid;
    } catch {
      return invalid;
    }
    return { ok: true, promotedAgendaId: promotedId, sourceTempAgendaId: returnedSourceTempId,
      sourceMeetingId: returnedSourceMeetingId, revision: nextRev, immutableSourceVerified: true };
  }

  const revAdvancedOrCorrelatedNoop =
    nextRev !== null &&
    (compareRevisionDecimalStrings(nextRev, normalizedExpectedRev) > 0 ||
      ((res.status === "no_op" || res.status === "unchanged") &&
        compareRevisionDecimalStrings(nextRev, normalizedExpectedRev) === 0));
  if (!revAdvancedOrCorrelatedNoop) {
    return {
      ok: false,
      error: "Server promotion response omitted or failed to advance authoritative revision.",
    };
  }

  return {
    ok: true,
    promotedAgendaId: promotedId,
    sourceTempAgendaId: returnedSourceTempId,
    sourceMeetingId: returnedSourceMeetingId,
    revision: nextRev!,
  };
}

