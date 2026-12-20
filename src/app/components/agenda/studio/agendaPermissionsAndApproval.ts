import type { AgendaDocumentLink, AgendaSubmission } from "../../../data/boardMeetingData";
import type { BmsUser } from "../../../data/bmsUsers";
import { hasAccess, type AccessSnapshot } from "../../../services/supabase/convayAccess";
import {
  createDefaultStudioMetadata,
  readAgendaStudioMetadata,
  type AgendaCommentEntry,
  type AgendaRecipient,
  type AgendaRecipientDecision,
  type AgendaStudioMetadata,
  type AgendaTimelineEvent,
  type AgendaVersionSnapshot,
} from "./agendaStudioTypes";

export type AdminSelfApprovalMode = "self_approve_now" | "send_to_approvers";

export interface RecipientValidationResult {
  valid: boolean;
  errors: Record<string, string>;
}

const DEACTIVATED_ACCOUNT_STATUSES = new Set(["inactive", "deactivated", "archived", "suspended", "disabled"]);

export function isActiveDirectoryUser(user?: BmsUser | null): boolean {
  if (!user || !user.id) return false;
  const status = (user.account_status ?? "active").toLowerCase().trim();
  if (DEACTIVATED_ACCOUNT_STATUSES.has(status)) return false;
  if (user.user_type === "Service Account") return false;
  return true;
}

/**
 * Resolves the effective permission IDs for a candidate BmsUser from the RBAC AccessSnapshot.
 */
export function resolveCandidatePermissionSet(
  user: BmsUser,
  accessSnapshot?: AccessSnapshot | null,
): Set<string> {
  const perms = new Set<string>();
  if (!accessSnapshot || !accessSnapshot.loaded || accessSnapshot.error) {
    return perms;
  }

  const activeRolesById = new Map(
    (accessSnapshot.roles ?? [])
      .filter((r) => (r.status ?? "Active").toLowerCase() === "active")
      .map((r) => [r.id, r]),
  );

  const candidateRoleIds = new Set<string>(user.role_ids ?? []);
  for (const assignment of accessSnapshot.user_assignments ?? []) {
    const assignmentStatus = (assignment as { status?: string }).status ?? "Active";
    if (
      assignment.user_id === user.id &&
      assignmentStatus.toLowerCase() === "active"
    ) {
      candidateRoleIds.add(assignment.role_id);
    }
  }

  for (const roleId of candidateRoleIds) {
    const role = activeRolesById.get(roleId);
    if (!role) continue;
    for (const pid of role.permission_ids ?? []) {
      perms.add(pid);
    }
  }

  return perms;
}

export const CANONICAL_CONFIDENTIALITY_LEVELS = [
  "Public",
  "Internal",
  "Confidential",
  "Strictly Confidential",
] as const;

export function isStrictConfidentiality(level?: string | null): boolean {
  const v = (level ?? "").trim();
  return v === "Strictly Confidential" || v === "Restricted";
}

export function isKnownConfidentiality(level?: string | null): boolean {
  const v = (level ?? "").trim();
  return (
    v === "Public" ||
    v === "Internal" ||
    v === "Confidential" ||
    v === "Strictly Confidential" ||
    v === "Restricted"
  );
}

export function confidentialityRank(level?: string | null): number {
  const v = (level ?? "").trim();
  if (v === "Public") return 1;
  if (v === "Internal") return 2;
  if (v === "Confidential") return 3;
  if (v === "Strictly Confidential" || v === "Restricted") return 4;
  return -1;
}

export function effectiveAgendaConfidentiality(levels: readonly (string | null | undefined)[]): string {
  const rank = Math.max(-1, ...levels.map(confidentialityRank));
  return rank > 0 ? CANONICAL_CONFIDENTIALITY_LEVELS[rank - 1] : "";
}

export function normalizeConfidentialityForWrite(level?: string | null): string {
  const v = (level ?? "").trim();
  if (v === "Restricted") return "Strictly Confidential";
  return v;
}

/**
 * Checks whether a directory user is eligible to be selected as a `To` (required approver)
 * recipient. Fails closed if AccessSnapshot is unloaded/errored or candidate lacks `agd_approve`.
 */
export function isEligibleApproverCandidate(
  user: BmsUser,
  accessSnapshot?: AccessSnapshot | null,
  options?: {
    confidentiality?: string;
    tenantId?: string;
  },
): boolean {
  if (!isActiveDirectoryUser(user)) return false;
  if (!accessSnapshot || !accessSnapshot.loaded || accessSnapshot.error) return false;

  if (options?.tenantId) {
    const userTenant = (user as { tenant_id?: string }).tenant_id;
    if (!userTenant || userTenant !== options.tenantId) {
      return false;
    }
  }

  if (
    (options?.confidentiality === "Confidential" || isStrictConfidentiality(options?.confidentiality)) &&
    user.user_type === "External Participant"
  ) {
    return false;
  }

  const candidatePerms = resolveCandidatePermissionSet(user, accessSnapshot);
  return candidatePerms.has("agd_approve");
}

/**
 * Checks whether a directory user is eligible to be selected as a `CC` (read/comment)
 * recipient. Strictly fails closed if AccessSnapshot is absent/unloaded/errored or roles are empty.
 */
export function isEligibleCcCandidate(
  user: BmsUser,
  accessSnapshot?: AccessSnapshot | null,
  options?: {
    confidentiality?: string;
    tenantId?: string;
  },
): boolean {
  if (!isActiveDirectoryUser(user)) return false;
  if (!accessSnapshot || !accessSnapshot.loaded || accessSnapshot.error) return false;

  if (options?.tenantId) {
    const userTenant = (user as { tenant_id?: string }).tenant_id;
    if (!userTenant || userTenant !== options.tenantId) {
      return false;
    }
  }

  if (
    isStrictConfidentiality(options?.confidentiality) &&
    user.user_type === "External Participant"
  ) {
    return false;
  }

  const roles = accessSnapshot.roles ?? [];
  if (roles.length === 0) return false;

  const candidatePerms = resolveCandidatePermissionSet(user, accessSnapshot);
  if (!candidatePerms.has("agd_view")) return false;
  if (isStrictConfidentiality(options?.confidentiality)) {
    return candidatePerms.has("agd_approve") || candidatePerms.has("agd_review");
  }
  return true;
}

/**
 * Validates Setup recipient rules:
 * - Agenda Name required
 * - At least 1 `To` recipient
 * - No duplicate users in `To`
 * - No duplicate users in `CC`
 * - Same user cannot be in both `To` and `CC`
 */
export function validateAgendaSetupRecipients(params: {
  title: string;
  recipientsTo: readonly AgendaRecipient[];
  recipientsCc: readonly AgendaRecipient[];
}): RecipientValidationResult {
  const errors: Record<string, string> = {};
  if (!params.title.trim()) {
    errors.title = "Agenda Name is required.";
  }

  if (params.recipientsTo.length === 0) {
    errors.recipientsTo = "Select at least one required Approver (To).";
  }

  const toIds = new Set<string>();
  for (const r of params.recipientsTo) {
    if (!r.user_id) {
      errors.recipientsTo = "Every To recipient must have a valid user ID.";
      break;
    }
    if (toIds.has(r.user_id)) {
      errors.recipientsTo = `Duplicate To recipient: ${r.name}.`;
      break;
    }
    toIds.add(r.user_id);
  }

  const ccIds = new Set<string>();
  for (const r of params.recipientsCc) {
    if (!r.user_id) {
      errors.recipientsCc = "Every CC recipient must have a valid user ID.";
      break;
    }
    if (ccIds.has(r.user_id)) {
      errors.recipientsCc = `Duplicate CC recipient: ${r.name}.`;
      break;
    }
    if (toIds.has(r.user_id)) {
      errors.recipientsCc = `${r.name} is already in To (Approvers) and cannot also be in CC.`;
      break;
    }
    ccIds.add(r.user_id);
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  };
}

/**
 * Checks whether the current user holds BOTH maker (`agd_submit`) AND checker (`agd_approve`)
 * grants in the authoritative server access snapshot.
 */
export function hasDualMakerCheckerGrants(access: AccessSnapshot): boolean {
  if (!access.loaded || access.error) return false;
  return Boolean(
    access.is_super_admin ||
      (hasAccess("agd_submit", access) && hasAccess("agd_approve", access)),
  );
}

/**
 * Determines whether an admin/super-admin user can use immediate self-approval
 * ("sole" when only self in To, "partial" when self + others in To, or "none").
 */
export function resolveAdminSelfApprovalMode(
  currentUserId: string,
  access: AccessSnapshot,
  recipientsTo: readonly AgendaRecipient[],
): "none" | "sole" | "partial" {
  if (!hasDualMakerCheckerGrants(access)) return "none";
  if (!currentUserId) return "none";
  const uniqueToIds = Array.from(new Set(recipientsTo.map((r) => r.user_id).filter(Boolean)));
  if (!uniqueToIds.includes(currentUserId)) return "none";
  return uniqueToIds.length === 1 ? "sole" : "partial";
}

export interface ApprovalProgressSummary {
  required: number;
  approved: number;
  rejected: number;
  revisionRequested: number;
  pending: number;
  allApproved: boolean;
  validSet: boolean;
  integrityError?: string;
  label: string;
}

export function summarizeApprovalProgress(
  studio: AgendaStudioMetadata,
  options?: { allowUnsentEmptyRound?: boolean },
): ApprovalProgressSummary {
  const rawToIds = studio.recipients_to.map((r) => r.user_id).filter(Boolean);
  const expectedToIds = Array.from(new Set(rawToIds));
  const hasDuplicateToRecipients = expectedToIds.length !== rawToIds.length;
  const required = rawToIds.length;

  const allDecisions = studio.round_decisions ?? [];
  const hasMismatchedRoundVersion = allDecisions.some(
    (d) => d.round_version !== studio.round_version,
  );
  const activeRound = allDecisions.filter((d) => d.round_version === studio.round_version);

  let integrityError: string | undefined;
  if (required === 0 && activeRound.length > 0) {
    integrityError = "Round decisions exist without assigned To approvers.";
  } else if (hasDuplicateToRecipients) {
    integrityError = "Duplicate To approver IDs in round configuration.";
  } else if (hasMismatchedRoundVersion) {
    integrityError = `Round decision version mismatch: expected round v${studio.round_version}.`;
  } else if (required > 0 && activeRound.length === 0) {
    if (!options?.allowUnsentEmptyRound) {
      integrityError = "Missing round decision rows for assigned To approvers.";
    }
  } else if (activeRound.length > 0) {
    const decisionUserIds = activeRound.map((d) => d.user_id);
    const uniqueDecisionIds = new Set(decisionUserIds);
    if (uniqueDecisionIds.size !== decisionUserIds.length) {
      integrityError = "Duplicate approver decision records in active round.";
    } else if (activeRound.length !== expectedToIds.length) {
      integrityError = "Round decision count does not match assigned To approvers.";
    } else {
      for (const uid of expectedToIds) {
        if (!uniqueDecisionIds.has(uid)) {
          integrityError = `Missing round decision record for assigned To approver (${uid}).`;
          break;
        }
      }
      if (!integrityError) {
        for (const uid of uniqueDecisionIds) {
          if (!expectedToIds.includes(uid)) {
            integrityError = `Unassigned approver (${uid}) found in active round decisions.`;
            break;
          }
        }
      }
    }
  }

  const validSet = !integrityError && (required === 0 || activeRound.length === expectedToIds.length || Boolean(options?.allowUnsentEmptyRound && activeRound.length === 0));
  const approved = expectedToIds.filter((uid) =>
    activeRound.some((d) => d.user_id === uid && d.decision === "approved"),
  ).length;
  const rejected = expectedToIds.filter((uid) =>
    activeRound.some((d) => d.user_id === uid && d.decision === "rejected"),
  ).length;
  const revisionRequested = expectedToIds.filter((uid) =>
    activeRound.some((d) => d.user_id === uid && d.decision === "revision_requested"),
  ).length;
  const pending = Math.max(0, required - approved - rejected - revisionRequested);
  const allApproved =
    validSet &&
    required > 0 &&
    activeRound.length === expectedToIds.length &&
    approved === required &&
    rejected === 0 &&
    revisionRequested === 0;

  let label = "—";
  if (required > 0) {
    if (integrityError && !(options?.allowUnsentEmptyRound && activeRound.length === 0)) {
      label = "Round integrity error";
    } else {
      label = `${approved}/${required}`;
    }
  }

  return {
    required,
    approved,
    rejected,
    revisionRequested,
    pending,
    allApproved,
    validSet,
    integrityError,
    label,
  };
}

/**
 * Checks whether all currently assigned To approvers in an active round still hold active
 * `agd_approve` eligibility in the directory and RBAC snapshot.
 */
export function findIneligibleRoundApprovers(
  studio: AgendaStudioMetadata,
  activeUsers?: readonly BmsUser[],
  access?: AccessSnapshot | null,
  confidentiality?: string,
  tenantId?: string,
): AgendaRecipient[] {
  if (!activeUsers || activeUsers.length === 0 || !access) return [];
  const userMap = new Map(activeUsers.map((u) => [u.id, u]));
  return studio.recipients_to.filter((recipient) => {
    const candidate = userMap.get(recipient.user_id);
    if (!candidate) return true;
    return !isEligibleApproverCandidate(candidate, access, {
      confidentiality,
      tenantId,
    });
  });
}

export interface ActorAgendaScope {
  isMaker: boolean;
  isPresenter: boolean;
  isToApprover: boolean;
  isUndecidedToApprover: boolean;
  isCcRecipient: boolean;
  canEditDraft: boolean;
  canApproveRound: boolean;
  canRejectRound: boolean;
  canRequestRevisionRound: boolean;
  canCreateNewVersion: boolean;
  canComment: boolean;
  canViewCurrentVersion: boolean;
  canViewSnapshotVersion: (versionNumber: number) => boolean;
  permittedSnapshotVersions: number[];
  myDecision?: AgendaRecipientDecision;
  nextActionText: string;
}

export function deriveActorScopeForAgenda(
  agenda: AgendaSubmission,
  currentUserId: string,
  _currentUserName: string,
  access: AccessSnapshot,
  studioOverride?: AgendaStudioMetadata,
): ActorAgendaScope {
  // R5-04: Never grant actor scope or visibility from unverified local studioOverride metadata;
  // always derive authorization strictly from the persisted metadata on `agenda`.
  const studio = readAgendaStudioMetadata(agenda);
  const status = agenda.approval_status ?? "Draft";
  const isArchived = status === "Archived" || Boolean(agenda.archived_at);

  // Strict user_id identity matching — never match by display name (submitted_by)
  // and for Studio-managed records NEVER substitute owner_user_id or presenter_user_id when created_by is missing.
  const hasStudioRecord = Boolean(
    studioOverride ||
      ((agenda as { agenda_studio?: unknown }).agenda_studio &&
        typeof (agenda as { agenda_studio?: unknown }).agenda_studio === "object"),
  );
  const createdById = (agenda as { created_by?: string }).created_by;
  const isMaker =
    Boolean(currentUserId) &&
    (hasStudioRecord
      ? Boolean(createdById && createdById === currentUserId)
      : createdById
        ? createdById === currentUserId
        : agenda.owner_user_id === currentUserId);

  const presenterId = (agenda as unknown as Record<string, string>).presenter_user_id;
  const isPresenter = Boolean(currentUserId && presenterId && presenterId === currentUserId);

  const isToApprover =
    Boolean(currentUserId) &&
    studio.recipients_to.some((r) => r.user_id === currentUserId);
  const isCcRecipient =
    Boolean(currentUserId) &&
    !isToApprover &&
    studio.recipients_cc.some((r) => r.user_id === currentUserId);

  const activeDecisions = studio.round_decisions.filter(
    (d) => d.round_version === studio.round_version,
  );
  const myDecision = activeDecisions.find((d) => d.user_id === currentUserId);
  const isEditableDraft = ["Draft", "Incomplete", "Reopened", "Revision Requested"].includes(status);
  const isSubmittedPending = ["Pending Approval", "Partially Approved"].includes(status);

  const hasSubmitGrant = hasAccess("agd_submit", access);
  const hasApproveGrant = hasAccess("agd_approve", access);
  const hasReviewGrant = hasAccess("agd_review", access) || hasApproveGrant;

  const progress = summarizeApprovalProgress(studio, {
    allowUnsentEmptyRound: isEditableDraft,
  });

  const isUndecidedToApprover = Boolean(
    isToApprover &&
      isSubmittedPending &&
      progress.validSet &&
      myDecision &&
      myDecision.decision === "pending",
  );

  // Studio-managed agendas scope current version visibility strictly:
  // - Unsent Studio working drafts (no frozen snapshot for current business_version) are visible ONLY to Maker (never To/CC or blanket super_admin).
  // - Submitted Studio versions are visible strictly to Maker, current-version To/CC, or Super Admin.
  const hasStudioConfig =
    studio.recipients_to.length > 0 ||
    studio.recipients_cc.length > 0 ||
    studio.snapshots.length > 0;
  const hasFrozenCurrentSnap = studio.snapshots.some(
    (s) => s.version_number === studio.business_version,
  );
  const isUnsentStudioDraft = hasStudioRecord && isEditableDraft && !hasFrozenCurrentSnap;
  const canViewCurrentVersion = isUnsentStudioDraft
    ? Boolean(isMaker)
    : hasStudioConfig
      ? Boolean(isMaker || isToApprover || isCcRecipient || access.is_super_admin)
      : Boolean(isMaker || isToApprover || isCcRecipient || access.is_super_admin || hasAccess("agd_view", access));

  const canViewSnapshotVersion = (versionNumber: number): boolean => {
    if (isMaker || access.is_super_admin) return true;
    const snap = studio.snapshots.find((s) => s.version_number === versionNumber);
    if (!snap) {
      return versionNumber === studio.business_version && canViewCurrentVersion;
    }
    return (
      Boolean(currentUserId) &&
      (snap.recipients_to.some((r) => r.user_id === currentUserId) ||
        snap.recipients_cc.some((r) => r.user_id === currentUserId))
    );
  };

  const permittedSnapshotVersions = studio.snapshots
    .filter((s) => canViewSnapshotVersion(s.version_number))
    .map((s) => s.version_number);

  const canEditDraft = Boolean(isEditableDraft && !isArchived && isMaker && hasSubmitGrant);
  const canApproveRound = Boolean(
    !isArchived && isUndecidedToApprover && hasApproveGrant && progress.validSet,
  );
  const canRejectRound = Boolean(
    !isArchived && isUndecidedToApprover && hasApproveGrant && progress.validSet,
  );
  const canRequestRevisionRound = Boolean(
    !isArchived && isUndecidedToApprover && hasReviewGrant && progress.validSet,
  );
  const canCreateNewVersion = Boolean(
    !isArchived &&
      isMaker &&
      hasSubmitGrant &&
      ["Approved", "Rejected", "Revision Requested", "Pending Approval", "Partially Approved"].includes(status),
  );
  const canComment = Boolean(
    !isArchived && (isMaker || isToApprover || isCcRecipient) && canViewCurrentVersion,
  );

  let nextActionText = "No action required";
  if (!canViewCurrentVersion && permittedSnapshotVersions.length > 0) {
    const latestVer = permittedSnapshotVersions[permittedSnapshotVersions.length - 1];
    nextActionText = `View only (v${latestVer} snapshot)`;
  } else if (isArchived) {
    nextActionText = "Archived";
  } else if (!progress.validSet && isSubmittedPending) {
    nextActionText = "Round integrity error";
  } else if (canApproveRound) {
    nextActionText = "Approve / Request Revision / Reject";
  } else if (status === "Revision Requested" && isMaker) {
    nextActionText = "Revise & Resubmit (v" + studio.business_version + ")";
  } else if (status === "Rejected" && isMaker) {
    nextActionText = "Create New Version (v" + (studio.business_version + 1) + ")";
  } else if (isEditableDraft && isMaker) {
    nextActionText = "Complete & Send for Approval";
  } else if (isSubmittedPending) {
    nextActionText = `Waiting for ${progress.pending} approver${progress.pending === 1 ? "" : "s"}`;
  } else if (status === "Approved") {
    nextActionText = "Ready for Meeting";
  } else if (isCcRecipient) {
    nextActionText = "View & Comment (CC)";
  }

  return {
    isMaker,
    isPresenter,
    isToApprover,
    isUndecidedToApprover,
    isCcRecipient,
    canEditDraft,
    canApproveRound,
    canRejectRound,
    canRequestRevisionRound,
    canCreateNewVersion,
    canComment,
    canViewCurrentVersion,
    canViewSnapshotVersion,
    permittedSnapshotVersions,
    myDecision,
    nextActionText,
  };
}

export interface AuthorizedAgendaProjection {
  authorized: boolean;
  isHistoricalOnly: boolean;
  snapshotIntegrityError: string | null;
  displayedVersionNumber: number;
  projectedVersionNumber: number;
  displayedStatus: string;
  displayedRoot: AgendaSubmission;
  projectedRoot: AgendaSubmission;
  displayedItems: AgendaSubmission[];
  projectedChildren: AgendaSubmission[];
  displayedDocLinks: AgendaDocumentLink[];
  projectedDocLinks: AgendaDocumentLink[];
  displayedStudioMeta: AgendaStudioMetadata;
  projectedStudioMeta: AgendaStudioMetadata;
  permittedSnapshots: AgendaVersionSnapshot[];
  activeSnapshot: AgendaVersionSnapshot | null;
  visibleComments: AgendaCommentEntry[];
  visibleTimeline: AgendaTimelineEvent[];
}

const SUBMITTED_SNAPSHOT_REQUIRED_STATUSES = new Set([
  "Pending Approval",
  "Partially Approved",
  "Approved",
  "Rejected",
  "Revision Requested",
]);

/**
 * Single authorized view model (R03, R05, R08) used across Register, Drawer, and Review Workspace:
 * - Isolates historical recipients removed in newer versions to their latest permitted frozen snapshot.
 * - Filters comments, timeline events, and versions strictly to permitted snapshot versions.
 * - Never falls back to mutable live data when a submitted Studio agenda is missing its required frozen snapshot.
 */
export function resolveAuthorizedAgendaProjection(params: {
  root: AgendaSubmission;
  liveChildItems: readonly AgendaSubmission[];
  liveDocLinks: readonly AgendaDocumentLink[];
  studioMeta?: AgendaStudioMetadata;
  scope?: ActorAgendaScope;
  currentUserId?: string;
  currentUserName?: string;
  access?: AccessSnapshot;
  requestedVersionNumber?: number | null;
}): AuthorizedAgendaProjection {
  const { root, liveChildItems, liveDocLinks, requestedVersionNumber } = params;
  // R5-04: Always read persisted metadata from `root` for authorization & snapshot projection;
  // never grant access from unverified local `params.studioMeta`.
  const studioMeta = readAgendaStudioMetadata(root, params.studioMeta);
  const scope =
    params.scope ??
    deriveActorScopeForAgenda(
      root,
      params.currentUserId ?? "",
      params.currentUserName ?? "",
      params.access ?? {
        loaded: false,
        error: null,
        is_super_admin: false,
        effective_permissions: [],
        user_role_ids: [],
        roles: [],
        permissions: [],
        user_assignments: [],
      },
    );

  const permittedSnapshots = [...studioMeta.snapshots]
    .filter((s) => scope.canViewSnapshotVersion(s.version_number))
    .sort((a, b) => a.version_number - b.version_number);

  const canViewVersionNumber = (ver: number): boolean => {
    if (ver === studioMeta.business_version && scope.canViewCurrentVersion) return true;
    return scope.canViewSnapshotVersion(ver);
  };

  const commentVersion = (c: AgendaCommentEntry): number =>
    c.round_version ?? (c as { version_number?: number }).version_number ?? studioMeta.round_version;

  const visibleComments = studioMeta.comments.filter((c) => canViewVersionNumber(commentVersion(c)));
  const visibleTimeline = studioMeta.timeline.filter((e) => canViewVersionNumber(e.version_number));

  const withAliases = (base: {
    authorized: boolean;
    isHistoricalOnly: boolean;
    snapshotIntegrityError: string | null;
    displayedVersionNumber: number;
    displayedStatus: string;
    displayedRoot: AgendaSubmission;
    displayedItems: AgendaSubmission[];
    displayedDocLinks: AgendaDocumentLink[];
    displayedStudioMeta: AgendaStudioMetadata;
    permittedSnapshots: AgendaVersionSnapshot[];
    activeSnapshot: AgendaVersionSnapshot | null;
    visibleComments: AgendaCommentEntry[];
    visibleTimeline: AgendaTimelineEvent[];
  }): AuthorizedAgendaProjection => ({
    ...base,
    projectedVersionNumber: base.displayedVersionNumber,
    projectedRoot: base.displayedRoot,
    projectedChildren: base.displayedItems,
    projectedDocLinks: base.displayedDocLinks,
    projectedStudioMeta: base.displayedStudioMeta,
  });

  const projectFromSnapshot = (
    snap: AgendaVersionSnapshot,
    isCurrentVersion: boolean,
  ): AuthorizedAgendaProjection => {
    const projectedStatus = isCurrentVersion
      ? (root.approval_status ?? snap.approval_status)
      : snap.approval_status;
    const snapComments = visibleComments.filter((c) => commentVersion(c) <= snap.version_number);
    const snapTimeline = visibleTimeline.filter((e) => e.version_number <= snap.version_number);
    const projectedStudio: AgendaStudioMetadata = createDefaultStudioMetadata({
      business_version: snap.version_number,
      approved_version:
        studioMeta.approved_version && canViewVersionNumber(studioMeta.approved_version)
          ? studioMeta.approved_version
          : projectedStatus === "Approved"
            ? snap.version_number
            : null,
      template_key: snap.template_key,
      template_revision: snap.template_revision,
      template_confirmed: true,
      recipients_to: snap.recipients_to,
      recipients_cc: snap.recipients_cc,
      subject: snap.subject ?? "",
      message: snap.message ?? "",
      round_version: snap.version_number,
      round_decisions:
        isCurrentVersion &&
        studioMeta.round_version === snap.version_number &&
        studioMeta.round_decisions.length > 0
          ? studioMeta.round_decisions
          : snap.decisions,
      comments: snapComments,
      timeline: snapTimeline,
      snapshots: permittedSnapshots,
    });

    const projectedRoot = {
      ...(snap.root as unknown as AgendaSubmission),
      id: root.id,
      agenda_id: (snap.root.agenda_id as string) ?? root.agenda_id,
      approval_status: projectedStatus,
      agenda_studio: projectedStudio,
    } as AgendaSubmission;

    return withAliases({
      authorized: true,
      isHistoricalOnly: !isCurrentVersion || !scope.canViewCurrentVersion,
      snapshotIntegrityError: null,
      displayedVersionNumber: snap.version_number,

      displayedStatus: projectedStatus,
      displayedRoot: projectedRoot,
      displayedItems: snap.items as unknown as AgendaSubmission[],
      displayedDocLinks: snap.attachment_links as unknown as AgendaDocumentLink[],
      displayedStudioMeta: projectedStudio,
      permittedSnapshots,
      activeSnapshot: snap,
      visibleComments: snapComments,
      visibleTimeline: snapTimeline,
    });
  };

  // Case 1: Actor is NOT authorized on current version
  if (!scope.canViewCurrentVersion) {
    const requestedPermittedSnap =
      requestedVersionNumber != null
        ? permittedSnapshots.find((s) => s.version_number === requestedVersionNumber)
        : permittedSnapshots[permittedSnapshots.length - 1];
    if (permittedSnapshots.length === 0 || !requestedPermittedSnap) {
      const redactedStudio = createDefaultStudioMetadata({
        business_version: 1,
        snapshots: [],
      });
      return withAliases({
        authorized: false,
        isHistoricalOnly: false,
        snapshotIntegrityError: "You do not have permission to view this agenda version.",
        displayedVersionNumber: requestedVersionNumber ?? 1,
        displayedStatus: "Restricted",
        displayedRoot: {
          id: root.id,
          agenda_id: root.agenda_id,
          agenda_title: "Restricted Agenda",
          approval_status: "Restricted",
        } as AgendaSubmission,
        displayedItems: [],
        displayedDocLinks: [],
        displayedStudioMeta: redactedStudio,
        permittedSnapshots: [],
        activeSnapshot: null,
        visibleComments: [],
        visibleTimeline: [],
      });
    }

    return projectFromSnapshot(requestedPermittedSnap, false);
  }


  // Case 2: Actor IS authorized on current version, and explicitly requested an older snapshot version
  if (
    requestedVersionNumber != null &&
    requestedVersionNumber !== studioMeta.business_version
  ) {
    const requestedSnap = permittedSnapshots.find(
      (s) => s.version_number === requestedVersionNumber,
    );
    if (!requestedSnap) {
      return withAliases({
        authorized: true,
        isHistoricalOnly: false,
        snapshotIntegrityError: `Frozen snapshot for version v${requestedVersionNumber} is missing or not available.`,
        displayedVersionNumber: requestedVersionNumber,
        displayedStatus: root.approval_status ?? "Draft",
        displayedRoot: { ...root, agenda_title: root.agenda_title ?? "Snapshot Unavailable" },
        displayedItems: [],
        displayedDocLinks: [],
        displayedStudioMeta: {
          ...studioMeta,
          comments: visibleComments,
          timeline: visibleTimeline,
          snapshots: permittedSnapshots,
        },
        permittedSnapshots,
        activeSnapshot: null,
        visibleComments,
        visibleTimeline,
      });
    }
    return projectFromSnapshot(requestedSnap, false);
  }

  // Case 3: Actor is viewing current business_version
  const currentStatus = root.approval_status ?? "Draft";
  const currentFrozenSnap = permittedSnapshots.find(
    (s) => s.version_number === studioMeta.business_version,
  );

  // R08: Submitted Studio agendas MUST resolve from an immutable frozen snapshot — never fall back to mutable live items!
  const isStudioRecord = Boolean(
    params.studioMeta ||
      ((root as { agenda_studio?: unknown }).agenda_studio &&
        typeof (root as { agenda_studio?: unknown }).agenda_studio === "object"),
  );

  if (SUBMITTED_SNAPSHOT_REQUIRED_STATUSES.has(currentStatus) && isStudioRecord) {
    if (!currentFrozenSnap) {
      return withAliases({
        authorized: true,
        isHistoricalOnly: false,
        snapshotIntegrityError: `Frozen snapshot for version v${studioMeta.business_version} (${currentStatus}) is missing. Review and approval actions are blocked until snapshot integrity is restored.`,
        displayedVersionNumber: studioMeta.business_version,
        displayedStatus: currentStatus,
        displayedRoot: {
          id: root.id,
          agenda_id: root.agenda_id,
          agenda_title: root.agenda_title ?? "Snapshot Integrity Error",
          agenda_reference: root.agenda_reference,
          committee: root.committee,
          approval_status: currentStatus,
        } as AgendaSubmission,
        displayedItems: [],
        displayedDocLinks: [],
        displayedStudioMeta: {
          ...studioMeta,
          comments: visibleComments,
          timeline: visibleTimeline,
          snapshots: permittedSnapshots,
        },
        permittedSnapshots,
        activeSnapshot: null,
        visibleComments,
        visibleTimeline,
      });
    }
    return projectFromSnapshot(currentFrozenSnap, true);
  }

  // Case 4: Editable draft version (or legacy non-Studio record)
  return withAliases({
    authorized: true,
    isHistoricalOnly: false,
    snapshotIntegrityError: null,
    displayedVersionNumber: studioMeta.business_version,
    displayedStatus: currentStatus,
    displayedRoot: root,
    displayedItems: [...liveChildItems],
    displayedDocLinks: [...liveDocLinks],
    displayedStudioMeta: {
      ...studioMeta,
      comments: visibleComments,
      timeline: visibleTimeline,
      snapshots: permittedSnapshots,
    },
    permittedSnapshots,
    activeSnapshot: currentFrozenSnap ?? null,
    visibleComments,
    visibleTimeline,
  });
}

export interface ParallelDecisionResult {
  nextStatus: string;
  nextStudio: AgendaStudioMetadata;
  summary: ApprovalProgressSummary;
}

/**
 * Pure state transition engine for parallel `To` recipient approval rounds:
 * - Every `To` recipient must approve for status -> `Approved`
 * - Partial approvals -> `Partially Approved`
 * - Any 1 `Request Revision` -> `Revision Requested` (closes remaining pending votes in this round)
 * - Any 1 `Reject` -> `Rejected` (closes remaining pending votes in this round)
 * - Duplicate votes or CC votes in the same round are rejected.
 * - Missing or malformed round_decisions are rejected (no synthesized pending rows).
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
}): ParallelDecisionResult {
  const {
    studio,
    currentStatus,
    actor,
    decision,
    reason = "",
    note = "",
    at,
    capacity = "approver",
  } = params;

  if (!["Pending Approval", "Partially Approved"].includes(currentStatus)) {
    throw new Error(`Cannot record an approval decision while agenda is in "${currentStatus}" status.`);
  }

  const isTo = studio.recipients_to.some((r) => r.user_id === actor.id);
  const isCc = studio.recipients_cc.some((r) => r.user_id === actor.id);
  if (!isTo) {
    if (isCc) {
      throw new Error("CC recipients cannot approve, reject, or request revision.");
    }
    throw new Error("Only assigned To approvers for the active version can record a decision.");
  }

  if ((decision === "rejected" || decision === "revision_requested") && !reason.trim()) {
    throw new Error(
      decision === "rejected"
        ? "Rejection reason is required."
        : "Revision request reason is required.",
    );
  }

  const currentIntegrity = summarizeApprovalProgress(studio);
  if (!currentIntegrity.validSet) {
    throw new Error(
      currentIntegrity.integrityError
        ? `Approval round integrity error: ${currentIntegrity.integrityError}`
        : "Approval round configuration does not match assigned To approvers.",
    );
  }

  const roundVersion = studio.round_version;
  const existingRound = studio.round_decisions.filter((d) => d.round_version === roundVersion);
  const otherRounds = studio.round_decisions.filter((d) => d.round_version !== roundVersion);
  const activeList: AgendaRecipientDecision[] = existingRound.map((d) => ({ ...d }));

  const targetIdx = activeList.findIndex((d) => d.user_id === actor.id);
  if (targetIdx < 0) {
    throw new Error("Approver record not found in active round.");
  }

  if (activeList[targetIdx].decision !== "pending") {
    throw new Error("Your decision for this approval round has already been recorded.");
  }

  activeList[targetIdx] = {
    ...activeList[targetIdx],
    decision,
    reason: reason.trim() || undefined,
    note: note.trim() || undefined,
    decided_at: at,
    capacity,
  };

  let nextStatus = currentStatus;
  let approvedVersion = studio.approved_version ?? null;

  if (decision === "rejected") {
    nextStatus = "Rejected";
    for (let i = 0; i < activeList.length; i += 1) {
      if (activeList[i].decision === "pending") {
        activeList[i] = { ...activeList[i], decision: "closed_unvoted", decided_at: at };
      }
    }
  } else if (decision === "revision_requested") {
    nextStatus = "Revision Requested";
    for (let i = 0; i < activeList.length; i += 1) {
      if (activeList[i].decision === "pending") {
        activeList[i] = { ...activeList[i], decision: "closed_unvoted", decided_at: at };
      }
    }
  } else {
    const tempStudio: AgendaStudioMetadata = {
      ...studio,
      round_decisions: [...otherRounds, ...activeList],
    };
    const progress = summarizeApprovalProgress(tempStudio);
    if (!progress.validSet) {
      throw new Error(progress.integrityError || "Round decision set failed validation.");
    }
    if (progress.allApproved) {
      nextStatus = "Approved";
      approvedVersion = studio.business_version;
    } else if (progress.approved > 0) {
      nextStatus = "Partially Approved";
    } else {
      nextStatus = "Pending Approval";
    }
  }

  const updatedSnapshots = studio.snapshots.map((snap) =>
    snap.version_number === studio.business_version
      ? {
          ...snap,
          approval_status: nextStatus,
          decisions: activeList.map((d) => ({ ...d })),
        }
      : snap,
  );

  const preliminaryStudio: AgendaStudioMetadata = {
    ...studio,
    approved_version: approvedVersion,
    round_decisions: [...otherRounds, ...activeList],
    snapshots: updatedSnapshots,
  };
  const summary = summarizeApprovalProgress(preliminaryStudio);

  const timelineEvent: AgendaTimelineEvent = {
    id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    version_number: studio.business_version,
    actor_id: actor.id,
    actor_name: actor.name,
    actor_role: actor.role,
    actor_capacity: capacity === "admin_self_approval" ? "admin_dual" : capacity,
    action: decision,
    status_from: currentStatus,
    status_to: nextStatus,
    reason: reason.trim() || undefined,
    note: note.trim() || undefined,
    progress_label: summary.label,
    server_time: at,
  };

  return {
    nextStatus,
    nextStudio: {
      ...preliminaryStudio,
      timeline: [...studio.timeline, timelineEvent],
    },
    summary,
  };
}

/**
 * Transitions an agenda to a new editable business version (`vN -> vN+1`),
 * preserving all frozen snapshots and approved_version while clearing active round votes.
 */
export function prepareNewDraftVersion(
  studio: AgendaStudioMetadata,
  actor: { id: string; name: string; role: string },
  currentStatus: string,
  at: string,
): AgendaStudioMetadata {
  const nextVersion = studio.business_version + 1;
  const event: AgendaTimelineEvent = {
    id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    version_number: nextVersion,
    actor_id: actor.id,
    actor_name: actor.name,
    actor_role: actor.role,
    actor_capacity: "maker",
    action: "create_new_version",
    status_from: currentStatus,
    status_to: "Draft",
    note: `Created editable draft version v${nextVersion} from v${studio.business_version}.`,
    server_time: at,
  };

  return {
    ...studio,
    business_version: nextVersion,
    template_confirmed: false,
    round_version: nextVersion,
    round_decisions: [],
    timeline: [...studio.timeline, event],
  };
}
