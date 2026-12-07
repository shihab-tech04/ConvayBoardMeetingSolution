import type { BmsUser } from "../../../data/bmsUsers";
import type { AgendaSubmission } from "../../../data/boardMeetingData";
import { hasAccess, type AccessSnapshot } from "../../../services/supabase/convayAccess";
import {
  createDefaultStudioMetadata,
  readAgendaStudioMetadata,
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

/**
 * Active, non-deactivated directory user filter.
 */
export function isActiveDirectoryUser(user: BmsUser): boolean {
  return !["inactive", "deactivated", "archived", "suspended", "locked"].includes(
    (user.account_status ?? "").toLowerCase(),
  );
}

/**
 * Resolves effective role-permission capabilities for any directory candidate when role metadata is present.
 * Note: Authoritative SQL still enforces RLS/permissions per actor on decision RPCs.
 * Admin designation strings alone NEVER confer approval authority.
 */
export function isEligibleApproverCandidate(
  user: BmsUser,
  accessSnapshot?: AccessSnapshot | null,
): boolean {
  if (!isActiveDirectoryUser(user)) return false;
  // If snapshot provides role definitions with permission_ids and user carries role_ids, verify agd_approve or super_admin role where mapped.
  const roles = accessSnapshot?.roles ?? [];
  const userRoleIds = user.role_ids ?? (user.role_id ? [user.role_id] : []);
  if (roles.length > 0 && userRoleIds.length > 0) {
    const matchedRoles = roles.filter((r) => userRoleIds.includes(r.id) && r.status === "Active");
    if (matchedRoles.length > 0) {
      return matchedRoles.some(
        (r) =>
          r.permission_ids?.includes("agd_approve") ||
          r.name?.toLowerCase() === "super admin",
      );
    }
  }
  // When user directory entries carry explicit account_status active without granular role mappings attached,
  // allow active directory members who are not purely external read-only guests unless marked with role metadata.
  if (user.user_type === "Service Account") return false;
  return true;
}

export function isEligibleCcCandidate(user: BmsUser): boolean {
  return isActiveDirectoryUser(user) && user.user_type !== "Service Account";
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
 * Enforces:
 * - Required Agenda Name
 * - >= 1 Approver (To)
 * - No duplicate identities within To or CC
 * - No overlap between To and CC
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
}

export function summarizeApprovalProgress(studio: AgendaStudioMetadata): ApprovalProgressSummary {
  const activeRound = studio.round_decisions.filter((d) => d.round_version === studio.round_version);
  const required = activeRound.length || studio.recipients_to.length;
  const approved = activeRound.filter((d) => d.decision === "approved").length;
  const rejected = activeRound.filter((d) => d.decision === "rejected").length;
  const revisionRequested = activeRound.filter((d) => d.decision === "revision_requested").length;
  const pendingDecisions = activeRound.filter((d) => d.decision === "pending");
  return {
    required,
    approved,
    rejected,
    revisionRequested,
    pending: pendingDecisions.length,
    label: required > 0 ? `${approved}/${required}` : "0/0",
    remainingApprovers: pendingDecisions,
    allApproved: required > 0 && approved === required && rejected === 0 && revisionRequested === 0,
  };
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
  nextActionText: string;
}

const EDITABLE_SET = new Set(["Draft", "Incomplete", "Reopened", "Revision Requested"]);
const PENDING_SET = new Set(["Pending Approval", "Pending Review", "Ready for Review", "Partially Approved"]);

export function deriveActorScopeForAgenda(
  agenda: AgendaSubmission,
  currentUserId: string | null | undefined,
  currentUserName: string | null | undefined,
  access: AccessSnapshot,
  studioOverride?: AgendaStudioMetadata,
): ActorScopeForAgenda {
  const studio = studioOverride ?? readAgendaStudioMetadata(agenda);
  const status = agenda.approval_status ?? "Draft";
  const isMaker =
    (!!currentUserId && agenda.owner_user_id === currentUserId) ||
    (!!currentUserName && agenda.submitted_by === currentUserName);

  const inTo = !!currentUserId && studio.recipients_to.some((r) => r.user_id === currentUserId);
  const inCc = !!currentUserId && studio.recipients_cc.some((r) => r.user_id === currentUserId) && !inTo;

  const myDecision = currentUserId
    ? studio.round_decisions.find(
        (d) => d.round_version === studio.round_version && d.user_id === currentUserId,
      )
    : undefined;

  const isPendingRound = PENDING_SET.has(status);
  const isUndecidedToApprover = isPendingRound && inTo && (!myDecision || myDecision.decision === "pending");

  // CC must NEVER get approval/reject/revision permissions or controls even if user holds general role grants.
  const canActAsApprover = isUndecidedToApprover && !inCc;
  const canApproveRound = canActAsApprover && hasAccess("agd_approve", access);
  const canRejectRound = canActAsApprover && hasAccess("agd_approve", access);
  const canRequestRevisionRound =
    canActAsApprover && (hasAccess("agd_review", access) || hasAccess("agd_approve", access));

  const canComment = isMaker || inTo || inCc || hasAccess("agd_view", access);
  const canEditDraft = !agenda.archived_at && EDITABLE_SET.has(status) && hasAccess("agd_submit", access) && !inCc;
  const canCreateNewVersion =
    !agenda.archived_at &&
    ["Revision Requested", "Rejected", "Approved"].includes(status) &&
    hasAccess("agd_submit", access) &&
    !inCc;

  const progress = summarizeApprovalProgress(studio);
  let nextActionText = "Review agenda details";
  if (status === "Draft" || status === "Incomplete") {
    nextActionText = isMaker ? "Complete content & send for approval" : "Author drafting";
  } else if (isPendingRound) {
    if (isUndecidedToApprover) {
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
    nextActionText,
  };
}

/**
 * Transitions the parallel approval round when a To approver makes a decision.
 * Enforces unanimous approval rules cleanly:
 * - Parallel: all To approvers must individually approve the same version.
 * - 1 reject closes round as Rejected (remaining pending -> closed_unvoted).
 * - 1 request_revision closes round as Revision Requested (remaining pending -> closed_unvoted).
 * - Prevents duplicate/stale/CC decisions.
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
  if (studio.recipients_cc.some((c) => c.user_id === actor.id) && !studio.recipients_to.some((t) => t.user_id === actor.id)) {
    throw new Error("CC recipients cannot approve, reject, or request revision.");
  }
  const targetRecipient = studio.recipients_to.find((t) => t.user_id === actor.id);
  if (!targetRecipient) {
    throw new Error("Only selected To approvers for this round may record a decision.");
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
    const allApproved = active.length > 0 && active.every((d) => d.decision === "approved");
    nextStatus = allApproved ? "Approved" : "Partially Approved";
  }

  const activeAfter = existingDecisions.filter((d) => d.round_version === studio.round_version);
  const approvedCount = activeAfter.filter((d) => d.decision === "approved").length;
  const totalReq = activeAfter.length;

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
          decisions: existingDecisions.map((d) => ({ ...d })),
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
  const nextVersion = studio.business_version + 1;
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
