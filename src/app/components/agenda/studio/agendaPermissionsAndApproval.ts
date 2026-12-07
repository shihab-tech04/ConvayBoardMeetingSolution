import type { BmsUser } from "../../../data/bmsUsers";
import type { AgendaSubmission } from "../../../data/boardMeetingData";
import { hasAccess, type AccessSnapshot } from "../../../services/supabase/convayAccess";
import {
  createDefaultStudioMetadata,
  readAgendaStudioMetadata,
  type AgendaExtendedSubmission,
  type AgendaRecipient,
  type AgendaRecipientDecision,
  type AgendaStudioMetadata,
  type AgendaTimelineEvent,
} from "./agendaStudioTypes";

export interface RecipientValidationResult {
  valid: boolean;
  errors: {
    title?: string;
    recipientsTo?: string;
    recipientsCc?: string;
  };
}

export interface CandidateEligibilityOptions {
  confidentiality?: string;
  tenantId?: string;
}

const RESTRICTED_CLASSIFICATIONS = new Set(["Confidential", "Restricted"]);

/**
 * Checks account lifecycle status and temporal access window (start / expiry).
 */
export function isActiveDirectoryUser(user: BmsUser, nowMs = Date.now()): boolean {
  const status = (user.account_status ?? "").toLowerCase();
  if (["inactive", "deactivated", "archived", "suspended", "locked", "draft"].includes(status)) {
    return false;
  }
  if (user.access_start_at) {
    const start = Date.parse(user.access_start_at);
    if (!Number.isNaN(start) && start > nowMs) return false;
  }
  if (user.access_expires_at) {
    const expiry = Date.parse(user.access_expires_at);
    if (!Number.isNaN(expiry) && expiry <= nowMs) return false;
  }
  return true;
}

function resolveUserEffectiveRoleIds(user: BmsUser, accessSnapshot?: AccessSnapshot | null): string[] {
  const ids = new Set<string>();
  if (Array.isArray(user.role_ids)) {
    for (const id of user.role_ids) if (id) ids.add(id);
  }
  if (user.primary_role_id) ids.add(user.primary_role_id);
  const legacyRoleId = (user as unknown as { role_id?: string }).role_id;
  if (legacyRoleId) ids.add(legacyRoleId);

  for (const assignment of accessSnapshot?.user_assignments ?? []) {
    const a = assignment as typeof assignment & { status?: string };
    if (
      a.user_id === user.id &&
      a.role_id &&
      a.status !== "Inactive" &&
      a.status !== "Revoked"
    ) {
      ids.add(a.role_id);
    }
  }
  return Array.from(ids);
}

/**
 * Resolves effective role-permission capabilities for any directory candidate FAIL-CLOSED.
 * Admin designation strings or empty role definitions NEVER confer approval authority.
 * Authoritative SQL still enforces RLS/permissions per actor on decision RPCs.
 */
export function isEligibleApproverCandidate(
  user: BmsUser,
  accessSnapshot?: AccessSnapshot | null,
  options?: CandidateEligibilityOptions,
): boolean {
  if (!isActiveDirectoryUser(user)) return false;
  if (user.user_type === "Service Account") return false;
  if (options?.confidentiality && RESTRICTED_CLASSIFICATIONS.has(options.confidentiality)) {
    if (user.user_type === "External Participant") return false;
  }
  const userTenant = (user as unknown as { tenant_id?: string }).tenant_id;
  if (options?.tenantId && userTenant && userTenant !== options.tenantId) {
    return false;
  }

  // Fail closed unless authoritative role snapshot is loaded without error.
  if (!accessSnapshot || !accessSnapshot.loaded || accessSnapshot.error) return false;

  const roles = accessSnapshot.roles ?? [];
  const userRoleIds = resolveUserEffectiveRoleIds(user, accessSnapshot);
  if (roles.length === 0 || userRoleIds.length === 0) return false;

  const matchedRoles = roles.filter((r) => userRoleIds.includes(r.id) && r.status === "Active");
  if (matchedRoles.length === 0) return false;

  return matchedRoles.some((r) => Array.isArray(r.permission_ids) && r.permission_ids.includes("agd_approve"));
}

/**
 * Resolves effective CC viewer/commenter eligibility FAIL-CLOSED when role metadata is present.
 */
export function isEligibleCcCandidate(
  user: BmsUser,
  accessSnapshot?: AccessSnapshot | null,
  options?: CandidateEligibilityOptions,
): boolean {
  if (!isActiveDirectoryUser(user)) return false;
  if (user.user_type === "Service Account") return false;
  if (options?.confidentiality && RESTRICTED_CLASSIFICATIONS.has(options.confidentiality)) {
    if (user.user_type === "External Participant") return false;
  }
  const userTenant = (user as unknown as { tenant_id?: string }).tenant_id;
  if (options?.tenantId && userTenant && userTenant !== options.tenantId) {
    return false;
  }

  if (accessSnapshot) {
    if (!accessSnapshot.loaded || accessSnapshot.error) return false;
    const roles = accessSnapshot.roles ?? [];
    if (roles.length > 0) {
      const userRoleIds = resolveUserEffectiveRoleIds(user, accessSnapshot);
      if (userRoleIds.length === 0) return false;
      const matchedRoles = roles.filter((r) => userRoleIds.includes(r.id) && r.status === "Active");
      if (matchedRoles.length === 0) return false;
      return matchedRoles.some((r) =>
        r.permission_ids?.some((p) => ["agd_view", "agd_review", "agd_approve", "agd_submit"].includes(p)),
      );
    }
  }
  return true;
}

/**
 * Checks whether the signed-in actor holds BOTH effective maker (agd_submit) AND effective checker (agd_approve) grants.
 * Admin designation alone NEVER satisfies this check.
 */
export function hasDualMakerCheckerGrants(access: AccessSnapshot): boolean {
  return (
    access.loaded &&
    !access.error &&
    hasAccess("agd_submit", access) &&
    hasAccess("agd_approve", access)
  );
}

export type SelfApprovalMode = "none" | "sole" | "partial";

/**
 * Determines whether the signed-in dual-grant Admin is explicitly selected in `To` approvers
 * and which self-approval action applies ("Send & approve own agenda" vs "Send & approve my part").
 * Saving a draft or not selecting oneself in `To` returns "none".
 */
export function resolveAdminSelfApprovalMode(
  currentUserId: string | null | undefined,
  access: AccessSnapshot,
  recipientsTo: readonly AgendaRecipient[],
): SelfApprovalMode {
  if (!currentUserId || !hasDualMakerCheckerGrants(access)) return "none";
  const selectedIds = new Set(recipientsTo.map((r) => r.user_id));
  if (!selectedIds.has(currentUserId)) return "none";
  return selectedIds.size === 1 ? "sole" : "partial";
}

/**
 * Validates Setup email-style recipients and agenda name.
 */
export function validateAgendaSetupRecipients(input: {
  title: string;
  recipientsTo: readonly AgendaRecipient[];
  recipientsCc: readonly AgendaRecipient[];
}): RecipientValidationResult {
  const errors: RecipientValidationResult["errors"] = {};
  if (!input.title.trim()) {
    errors.title = "Agenda name is required.";
  }

  const toIds = input.recipientsTo.map((r) => r.user_id);
  const ccIds = input.recipientsCc.map((r) => r.user_id);

  if (input.recipientsTo.length === 0) {
    errors.recipientsTo = "Select at least one approver (To).";
  } else if (new Set(toIds).size !== toIds.length) {
    errors.recipientsTo = "Duplicate approvers are not allowed.";
  }

  if (new Set(ccIds).size !== ccIds.length) {
    errors.recipientsCc = "Duplicate CC recipients are not allowed.";
  } else {
    const toSet = new Set(toIds);
    const overlapping = input.recipientsCc.filter((c) => toSet.has(c.user_id));
    if (overlapping.length > 0) {
      errors.recipientsCc = `Recipient cannot appear in both To and CC (${overlapping.map((o) => o.name).join(", ")}).`;
    }
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  };
}

export interface ApprovalProgressSummary {
  required: number;
  approved: number;
  rejected: number;
  revisionRequested: number;
  pending: number;
  label: string;
  remainingApprovers: AgendaRecipientDecision[];
  allApproved: boolean;
  validSet: boolean;
  integrityError?: string;
}

/**
 * Summarizes approval progress strictly against the exact set of required `recipients_to` IDs.
 * Never returns `0/0` as progress and rejects corrupted/duplicate/extra/missing-row sets.
 */
export function summarizeApprovalProgress(studio: AgendaStudioMetadata): ApprovalProgressSummary {
  const expectedToIds = Array.from(new Set(studio.recipients_to.map((r) => r.user_id).filter(Boolean)));
  if (expectedToIds.length === 0) {
    return {
      required: 0,
      approved: 0,
      rejected: 0,
      revisionRequested: 0,
      pending: 0,
      label: "—",
      remainingApprovers: [],
      allApproved: false,
      validSet: false,
      integrityError: "No required To approvers assigned for this round.",
    };
  }

  const activeRound = studio.round_decisions.filter((d) => d.round_version === studio.round_version);
  const expectedSet = new Set(expectedToIds);
  const seenIds = new Set<string>();
  let integrityError: string | undefined;

  for (const dec of activeRound) {
    if (seenIds.has(dec.user_id)) {
      integrityError = `Duplicate approval entry detected for ${dec.name}.`;
      break;
    }
    if (!expectedSet.has(dec.user_id)) {
      integrityError = `Unassigned approver entry (${dec.name}) found in round v${studio.round_version}.`;
      break;
    }
    seenIds.add(dec.user_id);
  }

  // Build canonical rows indexed by expected To set
  const decisionById = new Map(activeRound.map((d) => [d.user_id, d]));
  const canonicalRows: AgendaRecipientDecision[] = studio.recipients_to.map((rec) => {
    const existing = decisionById.get(rec.user_id);
    if (existing) return existing;
    return {
      user_id: rec.user_id,
      name: rec.name,
      email: rec.email,
      role: rec.role ?? rec.designation,
      round_version: studio.round_version,
      decision: "pending",
    };
  });

  if (!integrityError && activeRound.length > 0 && seenIds.size !== expectedSet.size) {
    const missing = studio.recipients_to.filter((r) => !seenIds.has(r.user_id)).map((r) => r.name);
    integrityError = `Missing round decision record(s) for: ${missing.join(", ")}.`;
  }

  const required = expectedToIds.length;
  const approved = canonicalRows.filter((d) => d.decision === "approved").length;
  const rejected = canonicalRows.filter((d) => d.decision === "rejected").length;
  const revisionRequested = canonicalRows.filter((d) => d.decision === "revision_requested").length;
  const pendingDecisions = canonicalRows.filter((d) => d.decision === "pending");

  const exactUnanimous =
    !integrityError &&
    required > 0 &&
    approved === required &&
    rejected === 0 &&
    revisionRequested === 0 &&
    pendingDecisions.length === 0;

  return {
    required,
    approved,
    rejected,
    revisionRequested,
    pending: pendingDecisions.length,
    label: `${approved}/${required}`,
    remainingApprovers: pendingDecisions,
    allApproved: exactUnanimous,
    validSet: !integrityError,
    integrityError,
  };
}

/**
 * Checks whether all selected To approvers remain active and eligible in the live user directory.
 */
export function findIneligibleRoundApprovers(
  studio: AgendaStudioMetadata,
  activeUsers: readonly BmsUser[],
  accessSnapshot?: AccessSnapshot | null,
  confidentiality?: string,
): AgendaRecipient[] {
  if (!accessSnapshot || !accessSnapshot.loaded || accessSnapshot.error || activeUsers.length === 0) {
    return [];
  }
  const map = new Map(activeUsers.map((u) => [u.id, u]));
  return studio.recipients_to.filter((rec) => {
    const u = map.get(rec.user_id);
    if (!u) return true;
    return !isEligibleApproverCandidate(u, accessSnapshot, { confidentiality });
  });
}

export interface ActorScopeForAgenda {
  isMaker: boolean;
  isToApprover: boolean;
  isUndecidedToApprover: boolean;
  isCcRecipient: boolean;
  canApproveRound: boolean;
  canRequestRevisionRound: boolean;
  canRejectRound: boolean;
  canComment: boolean;
  canEditDraft: boolean;
  canCreateNewVersion: boolean;
  canViewSnapshotVersion: (recipientsTo: readonly AgendaRecipient[], recipientsCc: readonly AgendaRecipient[]) => boolean;
  nextActionText: string;
}

const EDITABLE_SET = new Set(["Draft", "Incomplete", "Reopened", "Revision Requested"]);
const PENDING_SET = new Set(["Pending Approval", "Pending Review", "Ready for Review", "Partially Approved"]);

export function deriveActorScopeForAgenda(
  agenda: AgendaSubmission,
  currentUserId: string | null | undefined,
  _currentUserName: string | null | undefined,
  access: AccessSnapshot,
  studioOverride?: AgendaStudioMetadata,
): ActorScopeForAgenda {
  const rawStudio = (agenda as AgendaExtendedSubmission).agenda_studio;
  const studio = studioOverride ?? readAgendaStudioMetadata(agenda);
  const status = agenda.approval_status ?? "Draft";
  const createdBy = (agenda as unknown as { created_by?: string }).created_by;

  // Authoritative identity check: strictly use stable BMS account ID, NEVER display-name equality.
  const isMaker = Boolean(
    currentUserId && (agenda.owner_user_id === currentUserId || createdBy === currentUserId),
  );
  const hasStudioMeta = Boolean(studioOverride || (rawStudio && typeof rawStudio === "object"));

  const inTo = Boolean(currentUserId && studio.recipients_to.some((r) => r.user_id === currentUserId));
  const inCc = Boolean(
    currentUserId && studio.recipients_cc.some((r) => r.user_id === currentUserId) && !inTo,
  );

  const myDecision = currentUserId
    ? studio.round_decisions.find(
        (d) => d.round_version === studio.round_version && d.user_id === currentUserId,
      )
    : undefined;

  const isPendingRound = PENDING_SET.has(status);
  const isUndecidedToApprover = isPendingRound && inTo && (!myDecision || myDecision.decision === "pending");

  // CC must NEVER get approval/reject/revision permissions or controls even if user holds general role grants.
  const canActAsApprover = isUndecidedToApprover && !inCc && hasAccess("agd_view", access);
  const canApproveRound = canActAsApprover && hasAccess("agd_approve", access);
  const canRejectRound = canActAsApprover && hasAccess("agd_approve", access);
  const canRequestRevisionRound =
    canActAsApprover && (hasAccess("agd_review", access) || hasAccess("agd_approve", access));

  // Comments & Snapshot visibility are scoped to Maker, To approver, or CC participant for Studio agendas
  const isParticipant = isMaker || inTo || inCc;
  const canComment = hasStudioMeta
    ? isParticipant && hasAccess("agd_view", access)
    : isParticipant || hasAccess("agd_review", access) || hasAccess("agd_approve", access);

  // Edit Draft restricted to assigned Maker/Owner holding agd_submit (and never CC)
  const canEditDraft =
    !agenda.archived_at &&
    EDITABLE_SET.has(status) &&
    hasAccess("agd_submit", access) &&
    !inCc &&
    (isMaker || (!agenda.owner_user_id && access.is_super_admin));

  // Start new draft version: Maker on Revision Requested/Rejected/Approved (or authorized approver reopening)
  const canCreateNewVersion =
    !agenda.archived_at &&
    ["Revision Requested", "Rejected", "Approved"].includes(status) &&
    hasAccess("agd_submit", access) &&
    !inCc &&
    (status === "Revision Requested" ? isMaker : isMaker && hasAccess("agd_approve", access));

  const canViewSnapshotVersion = (
    snapTo: readonly AgendaRecipient[],
    snapCc: readonly AgendaRecipient[],
  ): boolean => {
    if (!currentUserId || !hasAccess("agd_view", access)) return false;
    if (isMaker || access.is_super_admin) return true;
    return (
      snapTo.some((r) => r.user_id === currentUserId) ||
      snapCc.some((r) => r.user_id === currentUserId)
    );
  };

  const progress = summarizeApprovalProgress(studio);
  let nextActionText = "Review agenda details";
  if (status === "Draft" || status === "Incomplete" || status === "Reopened") {
    nextActionText = isMaker ? "Complete content & send for approval" : "Author drafting";
  } else if (isPendingRound) {
    if (progress.integrityError) {
      nextActionText = "Round verification issue — review required";
    } else if (isUndecidedToApprover) {
      nextActionText = "Your approval decision is required";
    } else if (inCc) {
      nextActionText = `Shared as CC (${progress.label} approved)`;
    } else {
      const remNames = progress.remainingApprovers.map((r) => r.name).join(", ");
      nextActionText = remNames ? `Waiting on ${remNames}` : `Pending approval (${progress.label})`;
    }
  } else if (status === "Approved") {
    nextActionText = "Approved & Meeting Ready";
  } else if (status === "Revision Requested") {
    nextActionText = isMaker ? "Revise & send new version" : "Revision requested from maker";
  } else if (status === "Rejected") {
    nextActionText = isMaker ? "Review rejection or start new version" : "Closed as Rejected";
  } else if (status === "Archived") {
    nextActionText = "Archived";
  }

  return {
    isMaker,
    isToApprover: inTo,
    isUndecidedToApprover,
    isCcRecipient: inCc,
    canApproveRound,
    canRequestRevisionRound,
    canRejectRound,
    canComment,
    canEditDraft,
    canCreateNewVersion,
    canViewSnapshotVersion,
    nextActionText,
  };
}

/**
 * Transitions the parallel approval round when a To approver makes a decision.
 * Enforces unanimous approval rules cleanly:
 * - Parallel: all exact To approvers must individually approve the same version.
 * - Rejects corrupted round_decisions sets (duplicates, empty To set, extra unknown entries).
 * - 1 reject closes round as Rejected (remaining pending -> closed_unvoted).
 * - 1 request_revision closes round as Revision Requested (remaining pending -> closed_unvoted).
 */
export function applyParallelApprovalDecision(params: {
  studio: AgendaStudioMetadata;
  currentStatus: string;
  actor: { id: string; name: string; role: string };
  decision: "approved" | "rejected" | "revision_requested";
  reason?: string;
  note?: string;
  at: string;
  capacity?: "approver" | "admin_self_approval";
}): {
  nextStatus: string;
  nextStudio: AgendaStudioMetadata;
  timelineEvent: AgendaTimelineEvent;
} {
  const { studio, currentStatus, actor, decision, reason = "", note = "", at, capacity = "approver" } = params;

  if (!PENDING_SET.has(currentStatus)) {
    throw new Error(`This agenda version (v${studio.business_version}) is not pending approval.`);
  }
  if (studio.recipients_to.length === 0) {
    throw new Error("This agenda has no assigned To approvers for approval.");
  }
  if (studio.recipients_cc.some((c) => c.user_id === actor.id) && !studio.recipients_to.some((t) => t.user_id === actor.id)) {
    throw new Error("CC recipients cannot approve, reject, or request revision.");
  }
  const targetRecipient = studio.recipients_to.find((t) => t.user_id === actor.id);
  if (!targetRecipient) {
    throw new Error("Only selected To approvers for this round may record a decision.");
  }

  // Validate exact identity set integrity on existing round_decisions if present
  const expectedIds = new Set(studio.recipients_to.map((r) => r.user_id));
  const roundRows = studio.round_decisions.filter((d) => d.round_version === studio.round_version);
  if (roundRows.length > 0) {
    const seen = new Set<string>();
    for (const row of roundRows) {
      if (seen.has(row.user_id)) {
        throw new Error(`Approval round integrity error: duplicate entry for ${row.name}.`);
      }
      if (!expectedIds.has(row.user_id)) {
        throw new Error(`Approval round integrity error: unassigned approver ${row.name}.`);
      }
      seen.add(row.user_id);
    }
    if (seen.size !== expectedIds.size) {
      throw new Error("Approval round integrity error: round decision set does not match required To approvers.");
    }
  }

  const existingDecisions: AgendaRecipientDecision[] =
    studio.round_decisions.length > 0
      ? studio.round_decisions.map((d) => ({ ...d }))
      : studio.recipients_to.map((r) => ({
          user_id: r.user_id,
          name: r.name,
          email: r.email,
          role: r.role ?? r.designation,
          round_version: studio.round_version,
          decision: "pending",
        }));

  const entry = existingDecisions.find(
    (d) => d.user_id === actor.id && d.round_version === studio.round_version,
  );
  if (!entry) {
    throw new Error("Approver record is not bound to this submission round.");
  }
  if (entry.decision !== "pending") {
    throw new Error("Your decision has already been recorded for this version.");
  }
  if (decision === "rejected" && !reason.trim()) {
    throw new Error("Rejection reason is required.");
  }
  if (decision === "revision_requested" && !reason.trim()) {
    throw new Error("Revision reason is required.");
  }

  entry.decision = decision;
  entry.reason = reason.trim() || undefined;
  entry.note = note.trim() || undefined;
  entry.decided_at = at;
  entry.capacity = capacity;

  let nextStatus = currentStatus;
  if (decision === "rejected") {
    nextStatus = "Rejected";
    for (const other of existingDecisions) {
      if (other.round_version === studio.round_version && other.decision === "pending") {
        other.decision = "closed_unvoted";
      }
    }
  } else if (decision === "revision_requested") {
    nextStatus = "Revision Requested";
    for (const other of existingDecisions) {
      if (other.round_version === studio.round_version && other.decision === "pending") {
        other.decision = "closed_unvoted";
      }
    }
  } else {
    const active = existingDecisions.filter((d) => d.round_version === studio.round_version);
    const decidedIds = new Set(active.filter((d) => d.decision === "approved").map((d) => d.user_id));
    const allExactApproved =
      expectedIds.size > 0 &&
      active.length === expectedIds.size &&
      Array.from(expectedIds).every((id) => decidedIds.has(id));
    nextStatus = allExactApproved ? "Approved" : "Partially Approved";
  }

  const activeAfter = existingDecisions.filter((d) => d.round_version === studio.round_version);
  const approvedCount = activeAfter.filter((d) => d.decision === "approved").length;
  const totalReq = expectedIds.size;

  const timelineEvent: AgendaTimelineEvent = {
    id: `TL-${studio.round_version}-${actor.id}-${Date.now()}`,
    version_number: studio.business_version,
    actor_id: actor.id,
    actor_name: actor.name,
    actor_role: actor.role,
    actor_capacity: capacity === "admin_self_approval" ? "admin_dual" : "approver",
    action:
      decision === "approved"
        ? capacity === "admin_self_approval"
          ? "admin_self_approved"
          : "approved"
        : decision,
    status_from: currentStatus,
    status_to: nextStatus,
    reason: reason.trim() || undefined,
    note: note.trim() || undefined,
    progress_label: `${approvedCount}/${totalReq}`,
    server_time: at,
  };

  // Also keep matching historical snapshot decision status up to date without mutating snapshot content
  const updatedSnapshots = studio.snapshots.map((snap) =>
    snap.version_number === studio.business_version
      ? {
          ...snap,
          approval_status: nextStatus,
          decisions: activeAfter.map((d) => ({ ...d })),
        }
      : snap,
  );

  const nextStudio: AgendaStudioMetadata = {
    ...studio,
    approved_version: nextStatus === "Approved" ? studio.business_version : studio.approved_version,
    round_decisions: existingDecisions,
    timeline: [...studio.timeline, timelineEvent],
    snapshots: updatedSnapshots,
  };

  return { nextStatus, nextStudio, timelineEvent };
}

/**
 * Prepares fresh draft metadata for creating a new business version after Revision Requested / Rejected / Reopen,
 * preserving all historical snapshots strictly immutable.
 */
export function prepareNewDraftVersion(
  studio: AgendaStudioMetadata,
  actor: { id: string; name: string; role: string },
  currentStatus: string,
  at: string,
): AgendaStudioMetadata {
  const nextVersion = Math.max(studio.business_version, ...studio.snapshots.map((s) => s.version_number), 0) + 1;
  const event: AgendaTimelineEvent = {
    id: `TL-NEWVER-${nextVersion}-${Date.now()}`,
    version_number: nextVersion,
    actor_id: actor.id,
    actor_name: actor.name,
    actor_role: actor.role,
    actor_capacity: "maker",
    action: "new_version_draft",
    status_from: currentStatus,
    status_to: "Draft",
    note: `Started new draft version v${nextVersion} from v${studio.business_version}`,
    server_time: at,
  };

  return createDefaultStudioMetadata({
    ...studio,
    business_version: nextVersion,
    round_version: nextVersion,
    round_decisions: [],
    timeline: [...studio.timeline, event],
    snapshots: studio.snapshots, // untouched immutable snapshots
  });
}
