import type {
  AgendaDocumentLink,
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
} from "../../../data/boardMeetingData";
import type { BmsUser } from "../../../data/bmsUsers";
import type { AccessSnapshot } from "../../../services/supabase/convayAccess";
import { hasAccess } from "../../../services/supabase/convayAccess";
import { collectAgendaRegisterDescendants } from "../../../pages/register-stock/agendaRegisterDescendants";
import { sanitizeAgendaHtml } from "../../../utils/sanitizeAgendaHtml";
import {
  legacyAgendaAttachmentAllowed,
  resolvePinnedAgendaPreview,
} from "../agendaAttachmentVersions";
import { validateCompleteAgenda } from "../agendaCreationFields";
import { validatePreferredAgendaDate } from "../agendaDecisionContext";
import { agendaDurationInput, validateAgendaDuration } from "../agendaSchedulingFields";
import type { ScopedComposerStateManager } from "./agendaComposerStore";
import { buildStudioOutlineNodes } from "./agendaHierarchyEngine";
import {
  confidentialityRank,
  isActiveDirectoryUser,
  isEligibleApproverCandidate,
  isEligibleCcCandidate,
  isKnownConfidentiality,
  validateAgendaSetupRecipients,
} from "./agendaPermissionsAndApproval";
import {
  AGENDA_TEMPLATES,
  readAgendaStudioMetadata,
  type AgendaExtendedSubmission,
  type AgendaGovernanceBodyOption,
  type AgendaRecipient,
  type AgendaStudioMetadata,
} from "./agendaStudioTypes";

const EDITABLE_STATUS_SET = new Set(["Draft", "Incomplete", "Reopened", "Revision Requested"]);
const MAX_AGENDA_HIERARCHY_DEPTH = 3;

// A03/A04 normative field limits (in Unicode code points)
export const AGENDA_TITLE_MAX_CP = 250;
export const AGENDA_DIVISION_MAX_CP = 250;
export const AGENDA_DECISION_MAX_CP = 4000;
export const AGENDA_FINANCIAL_MAX_CP = 4000;
export const AGENDA_SUMMARY_MAX_CP = 4000;
export const AGENDA_DESCRIPTION_MAX_CP = 100000;
export const AGENDA_SUBJECT_MAX_CP = 180;
export const AGENDA_MESSAGE_MAX_CP = 4000;

export const DECISION_REQUIRED_PURPOSES = new Set(["For Decision", "For Approval"]);

export function codePointLength(value?: string | null): number {
  if (!value) return 0;
  return Array.from(value).length;
}

export function truncateCodePoints(value: string, maxCodePoints: number): string {
  const chars = Array.from(value);
  if (chars.length <= maxCodePoints) return value;
  return chars.slice(0, maxCodePoints).join("");
}

/**
 * Generates the default Send cover subject (`<Agenda Name> — Approval required`),
 * truncating safely at 180 Unicode code points without splitting surrogate pairs.
 */
export function buildDefaultAgendaSubject(agendaTitle?: string | null): string {
  const base = (agendaTitle ?? "").trim() || "Board Agenda";
  const suffix = " — Approval required";
  const maxBase = Math.max(0, AGENDA_SUBJECT_MAX_CP - codePointLength(suffix));
  const clippedBase = truncateCodePoints(base, maxBase).trimEnd();
  return `${clippedBase}${suffix}`;
}

/**
 * Strips HTML tags and non-breaking spaces after sanitization to verify visible text exists.
 */
export function hasVisibleRichTextDescription(html?: string | null): boolean {
  if (!html || typeof html !== "string") return false;
  const sanitized = sanitizeAgendaHtml(html);
  const plain = sanitized
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > 0;
}

/**
 * Determines whether an agenda item belongs to a Convay Agenda Studio hierarchy
 * (versus temporary post-meeting items or pre-Studio legacy register entries).
 * Rev11 Batch 1B: Fails closed (returns `true`) when a non-temporary child item has an
 * unresolved/missing ancestor or cycle in partial readbacks so missing metadata NEVER
 * silently grants generic legacy write authority to Studio items.
 */
export function isStudioManagedAgendaTree(
  item: AgendaSubmission | null | undefined,
  allItems: readonly AgendaSubmission[],
): boolean {
  if (!item || item.is_temporary) return false;
  const selfStudio = (item as AgendaExtendedSubmission)?.agenda_studio;
  if (selfStudio && typeof selfStudio === "object") return true;

  let root: AgendaSubmission = item;
  if (item.parent_agenda_id) {
    const visited = new Set<string>([item.id]);
    let cur: AgendaSubmission | undefined = item;
    while (cur?.parent_agenda_id) {
      if (visited.has(cur.parent_agenda_id)) {
        // Cycle in partial/corrupted tree — fail closed as Studio-managed
        return true;
      }
      const parentMatches = allItems.filter(
        (a) =>
          a.id === cur!.parent_agenda_id ||
          (typeof a.agenda_id === "string" && a.agenda_id === cur!.parent_agenda_id),
      );
      if (parentMatches.length !== 1) {
        // Unresolved or ambiguous ancestor on partial readback — fail closed so missing root metadata
        // never downgrades a Studio child into generic legacy mutation authority.
        return true;
      }
      const parent = parentMatches[0];
      if (parent.is_temporary) return false;
      const parentStudio = (parent as AgendaExtendedSubmission)?.agenda_studio;
      if (parentStudio && typeof parentStudio === "object") return true;
      if (visited.has(parent.id)) return true;
      visited.add(parent.id);
      if (parent.agenda_id) visited.add(parent.agenda_id);
      root = parent;
      cur = parent;
    }
  }
  const rawStudio = (root as AgendaExtendedSubmission)?.agenda_studio;
  return Boolean(rawStudio && typeof rawStudio === "object");
}

export interface SetupValidationInput {
  title: string;
  recipientsTo: readonly AgendaRecipient[];
  recipientsCc: readonly AgendaRecipient[];
  activeUsers: readonly BmsUser[];
  access: AccessSnapshot;
  confidentiality?: string;
  durationMins?: string;
  preferredMeetingDate?: string;
  presenterUserId?: string;
  ownerUserId?: string;
  tenantId?: string;
  /** IDs returned by the server's body- and classification-scoped directory. */
  scopedEligibility?: ScopedAgendaEligibility;
}

export interface ScopedAgendaEligibility {
  to: ReadonlySet<string>;
  cc: ReadonlySet<string>;
}

export interface SetupStageValidationResult {
  valid: boolean;
  errors: Record<string, string>;
}

export function validateSetupStage(input: SetupValidationInput): SetupStageValidationResult {
  const recipientValidation = validateAgendaSetupRecipients({
    title: input.title,
    recipientsTo: input.recipientsTo,
    recipientsCc: input.recipientsCc,
  });
  const errors: Record<string, string> = { ...recipientValidation.errors };

  if (!errors.title && codePointLength(input.title.trim()) > AGENDA_TITLE_MAX_CP) {
    errors.title = `Agenda Name must be ${AGENDA_TITLE_MAX_CP} characters or fewer.`;
  }

  const durErr = validateAgendaDuration(input.durationMins ?? "", false);
  if (durErr) errors.duration_mins = durErr;

  const dateErr = validatePreferredAgendaDate(input.preferredMeetingDate ?? "");
  if (dateErr) errors.preferred_meeting_date = dateErr;

  if (input.confidentiality && !isKnownConfidentiality(input.confidentiality)) {
    errors.confidentiality = "Select a valid confidentiality classification.";
  }

  const userMap = new Map(input.activeUsers.map((u) => [u.id, u]));

  if (!errors.recipientsTo && input.recipientsTo.length > 0) {
    const invalidApprovers = input.recipientsTo.filter((r) => {
      if (input.scopedEligibility) return !input.scopedEligibility.to.has(r.user_id);
      const candidate = userMap.get(r.user_id);
      if (!candidate) return true;
      return !isEligibleApproverCandidate(candidate, input.access, {
        confidentiality: input.confidentiality,
        tenantId: input.tenantId,
      });
    });
    if (invalidApprovers.length > 0) {
      errors.recipientsTo = `Approver(s) unavailable or lacking agd_approve authority: ${invalidApprovers.map((a) => a.name).join(", ")}.`;
    }
  }

  if (!errors.recipientsCc && input.recipientsCc.length > 0) {
    const invalidCc = input.recipientsCc.filter((r) => {
      if (input.scopedEligibility) return !input.scopedEligibility.cc.has(r.user_id);
      const candidate = userMap.get(r.user_id);
      if (!candidate) return true;
      return !isEligibleCcCandidate(candidate, input.access, {
        confidentiality: input.confidentiality,
        tenantId: input.tenantId,
      });
    });
    if (invalidCc.length > 0) {
      errors.recipientsCc = `CC recipient(s) inactive or ineligible for this classification: ${invalidCc.map((a) => a.name).join(", ")}.`;
    }
  }

  if (input.presenterUserId) {
    const presenter = userMap.get(input.presenterUserId);
    if (input.scopedEligibility ? !input.scopedEligibility.cc.has(input.presenterUserId) : !presenter || !isActiveDirectoryUser(presenter)) {
      errors.presenter_user_id = "Select an active presenter.";
    }
  }

  if (input.ownerUserId) {
    const owner = userMap.get(input.ownerUserId);
    if (input.scopedEligibility ? !input.scopedEligibility.cc.has(input.ownerUserId) : !owner || !isActiveDirectoryUser(owner)) {
      errors.owner_user_id = "Select an active owner.";
    }
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  };
}

export interface ItemValidationIssue {
  itemId: string;
  serial: string;
  title: string;
  reason: string;
  fieldKey?: string;
}

export interface BuilderValidationResult {
  valid: boolean;
  dirtyItemIds: string[];
  issues: ItemValidationIssue[];
  blockingReasons: string[];
}

export const GOVERNANCE_STAGE_FIELD_KEYS = new Set([
  "committee",
  "governance_body_id",
  "meeting_type",
  "agenda_category",
  "submitting_division",
  "submitted_by",
  "owner_user_id",
  "presenter_user_id",
  "purpose",
  "priority",
  "confidentiality",
  "voting_required",
  "duration_mins",
  "preferred_meeting_date",
  "proposed_decision",
  "financial_impact",
  "background_summary",
]);

/**
 * Rev03 Preparation -> Governance gate: validates agenda title, hierarchy integrity,
 * visible item descriptions, and attachment pin integrity WITHOUT demanding full
 * governance metadata collected in the following Governance Details stage.
 */
export function validatePreparationStage(params: {
  root: AgendaSubmission;
  activeChildren: readonly AgendaSubmission[];
  composerManager?: ScopedComposerStateManager;
  businessVersion: number;
  docLinks: readonly AgendaDocumentLink[];
  documents: readonly BoardDocument[];
  versions?: readonly DocumentVersion[];
  userScope?: { userId?: string; tenantId?: string };
}): BuilderValidationResult {
  const {
    root,
    activeChildren,
    composerManager,
    businessVersion,
    docLinks,
    documents,
    versions = [],
    userScope,
  } = params;

  const issues: ItemValidationIssue[] = [];
  const blockingReasons: string[] = [];

  if (root.approval_status === "Archived" || Boolean(root.archived_at)) {
    const reason = "Archived agendas cannot be edited or prepared for submission.";
    issues.push({ itemId: root.id, serial: "ROOT", title: root.agenda_title || "Root", reason });
    blockingReasons.push(reason);
  }

  const seenItemIds = new Set<string>([root.id]);
  const duplicateIds = new Set<string>();
  const nonArchivedChildren: AgendaSubmission[] = [];
  for (const c of activeChildren) {
    if (c.id === root.id) {
      if (c !== root) duplicateIds.add(c.id);
      continue;
    }
    if (c.approval_status === "Archived" || Boolean(c.archived_at)) continue;
    if (seenItemIds.has(c.id)) {
      duplicateIds.add(c.id);
      continue;
    }
    seenItemIds.add(c.id);
    nonArchivedChildren.push(c);
  }

  for (const dupId of duplicateIds) {
    const reason = `Duplicate agenda item identifier (${dupId}) detected in hierarchy.`;
    issues.push({ itemId: dupId, serial: "DUP", title: dupId, reason });
    blockingReasons.push(reason);
  }

  const activeTree = [root, ...nonArchivedChildren];
  const activeById = new Map(activeTree.map((item) => [item.id, item]));
  const outlineNodes = buildStudioOutlineNodes(root.id, "0", activeTree);
  const serialMap = new Map(outlineNodes.map((n) => [n.item.id, n.level === 1 ? "ROOT" : n.serial]));

  const dirtyItemIds = composerManager
    ? composerManager.getDirtyWriteItems(root.id, businessVersion, activeTree, userScope)
    : [];

  if (dirtyItemIds.length > 0) {
    const labels = dirtyItemIds
      .map((id) => {
        const node = activeTree.find((a) => a.id === id);
        return node?.agenda_title || serialMap.get(id) || id;
      })
      .join(", ");
    blockingReasons.push(`Save or discard unsaved description edits before continuing (${labels}).`);
  }

  if (!(root.agenda_title ?? "").trim()) {
    const reason = "Agenda name is required.";
    issues.push({ itemId: root.id, serial: "ROOT", title: "Untitled Agenda", reason, fieldKey: "title" });
    blockingReasons.push(reason);
  } else if (codePointLength(root.agenda_title.trim()) > AGENDA_TITLE_MAX_CP) {
    const reason = `Agenda name must be ${AGENDA_TITLE_MAX_CP} characters or fewer.`;
    issues.push({ itemId: root.id, serial: "ROOT", title: root.agenda_title, reason, fieldKey: "title" });
    blockingReasons.push(reason);
  }

  if (codePointLength(root.description) > AGENDA_DESCRIPTION_MAX_CP) {
    const reason = `Root agenda: Description exceeds ${AGENDA_DESCRIPTION_MAX_CP.toLocaleString()} characters.`;
    issues.push({ itemId: root.id, serial: "ROOT", title: root.agenda_title || "Root", reason, fieldKey: "description" });
    blockingReasons.push(reason);
  }

  if (nonArchivedChildren.length === 0) {
    const reason = "Add at least one agenda item before continuing.";
    issues.push({ itemId: root.id, serial: "ROOT", title: root.agenda_title || "Root", reason });
    blockingReasons.push(reason);
  }

  for (const child of nonArchivedChildren) {
    const serial = serialMap.get(child.id) ?? "Item";
    const title = (child.agenda_title ?? "").trim();

    let depth = 1;
    let curParentId = child.parent_agenda_id;
    const visited = new Set<string>([child.id]);
    let brokenHierarchyReason: string | null = null;

    if (!curParentId || !activeById.has(curParentId)) {
      brokenHierarchyReason = `Item "${title || child.id}" references a missing or archived parent agenda.`;
    } else {
      while (curParentId) {
        if (visited.has(curParentId)) {
          brokenHierarchyReason = `Item "${title || child.id}" contains a hierarchy cycle.`;
          break;
        }
        visited.add(curParentId);
        depth += 1;
        const parentItem = activeById.get(curParentId);
        if (!parentItem) {
          brokenHierarchyReason = `Item "${title || child.id}" has an unresolved ancestor in the agenda tree.`;
          break;
        }
        if (parentItem.id === root.id) break;
        curParentId = parentItem.parent_agenda_id;
      }
      if (!brokenHierarchyReason && depth > MAX_AGENDA_HIERARCHY_DEPTH) {
        brokenHierarchyReason = `Item "${title || child.id}" exceeds the maximum 3-level hierarchy depth.`;
      }
    }

    if (brokenHierarchyReason) {
      issues.push({ itemId: child.id, serial, title: title || "Untitled", reason: brokenHierarchyReason });
      blockingReasons.push(brokenHierarchyReason);
    }

    if (!title) {
      const reason = `Item ${serial} requires a title.`;
      issues.push({ itemId: child.id, serial, title: "Untitled", reason, fieldKey: "title" });
      blockingReasons.push(reason);
    } else if (codePointLength(title) > AGENDA_TITLE_MAX_CP) {
      const reason = `Item ${serial} title must be ${AGENDA_TITLE_MAX_CP} characters or fewer.`;
      issues.push({ itemId: child.id, serial, title, reason, fieldKey: "title" });
      blockingReasons.push(reason);
    }

    if (codePointLength(child.description) > AGENDA_DESCRIPTION_MAX_CP) {
      const reason = `Item ${serial} (${title || "Untitled"}): Description exceeds ${AGENDA_DESCRIPTION_MAX_CP.toLocaleString()} characters.`;
      issues.push({ itemId: child.id, serial, title: title || "Untitled", reason, fieldKey: "description" });
      blockingReasons.push(reason);
    }

    if (!hasVisibleRichTextDescription(child.description)) {
      const reason = `Item ${serial} (${title || "Untitled"}): missing a description.`;
      issues.push({ itemId: child.id, serial, title: title || "Untitled", reason, fieldKey: "description" });
      blockingReasons.push(reason);
    }
  }

  const activeIds = new Set(activeTree.map((a) => a.id));
  const docMap = new Map(documents.map((d) => [d.id, d]));
  const relevantLinks = docLinks.filter((l) => activeIds.has(l.agenda_id));
  const seenItemDocVer = new Set<string>();

  for (const link of relevantLinks) {
    const doc = docMap.get(link.document_id) ?? documents.find((d) => d.doc_id === link.document_id);
    const itemTitle = activeTree.find((a) => a.id === link.agenda_id)?.agenda_title ?? link.agenda_id;
    const itemSerial = serialMap.get(link.agenda_id) ?? "Item";

    const dupKey = `${link.agenda_id}::${link.document_id}::${link.document_version_id ?? ""}`;
    if (seenItemDocVer.has(dupKey)) {
      const reason = `Duplicate attachment pin for "${doc?.doc_name ?? link.document_id}" on "${itemTitle}".`;
      issues.push({ itemId: link.agenda_id, serial: itemSerial, title: itemTitle, reason });
      blockingReasons.push(reason);
      continue;
    }
    seenItemDocVer.add(dupKey);

    const docArchived = Boolean(doc && (doc.approval_status === "Archived" || (doc as { archived_at?: string | null }).archived_at));
    const docTenantId = (doc as { tenant_id?: string | null } | undefined)?.tenant_id;
    const crossTenantDoc = Boolean(doc && userScope?.tenantId && docTenantId && docTenantId !== userScope.tenantId);

    if (!doc || docArchived || crossTenantDoc) {
      const reason = crossTenantDoc
        ? `Linked document "${doc?.doc_name ?? link.document_id}" on "${itemTitle}" belongs to a different tenant.`
        : `Linked document "${doc?.doc_name ?? link.document_id}" on "${itemTitle}" is archived or missing.`;
      issues.push({ itemId: link.agenda_id, serial: itemSerial, title: itemTitle, reason });
      blockingReasons.push(reason);
      continue;
    }

    if (link.document_version_id) {
      const pinned = resolvePinnedAgendaPreview(doc, link.document_version_id, versions);
      const pinnedRec = pinned as ({ archived_at?: string | null; approval_status?: string } | undefined);
      const pinnedArchived = Boolean(pinnedRec && (pinnedRec.archived_at || pinnedRec.approval_status === "Archived"));
      if (!pinned || pinnedArchived) {
        const reason = `Linked document "${doc.doc_name ?? doc.id}" on "${itemTitle}" is missing a valid pinned version (${link.document_version_id}).`;
        issues.push({ itemId: link.agenda_id, serial: itemSerial, title: itemTitle, reason });
        blockingReasons.push(reason);
      }
    } else if (!legacyAgendaAttachmentAllowed(doc.id || doc.doc_id, documents, versions)) {
      const reason = `Linked document "${doc.doc_name ?? doc.id}" on "${itemTitle}" is missing a valid pinned version.`;
      issues.push({ itemId: link.agenda_id, serial: itemSerial, title: itemTitle, reason });
      blockingReasons.push(reason);
    }
  }

  return {
    valid: blockingReasons.length === 0,
    dirtyItemIds,
    issues,
    blockingReasons,
  };
}

export function validateBuilderStage(params: {
  root: AgendaSubmission;
  activeChildren: readonly AgendaSubmission[];
  composerManager?: ScopedComposerStateManager;
  businessVersion: number;
  docLinks: readonly AgendaDocumentLink[];
  documents: readonly BoardDocument[];
  versions?: readonly DocumentVersion[];
  governanceBodies?: readonly AgendaGovernanceBodyOption[];
  userScope?: { userId?: string; tenantId?: string };
}): BuilderValidationResult {
  const {
    root,
    activeChildren,
    composerManager,
    businessVersion,
    docLinks,
    documents,
    versions = [],
    governanceBodies,
    userScope,
  } = params;

  const issues: ItemValidationIssue[] = [];
  const blockingReasons: string[] = [];

  if (root.approval_status === "Archived" || Boolean(root.archived_at)) {
    const reason = "Archived agendas cannot be edited or prepared for submission.";
    issues.push({ itemId: root.id, serial: "ROOT", title: root.agenda_title || "Root", reason });
    blockingReasons.push(reason);
  }

  const seenItemIds = new Set<string>([root.id]);
  const duplicateIds = new Set<string>();
  const nonArchivedChildren: AgendaSubmission[] = [];
  for (const c of activeChildren) {
    if (c.id === root.id) {
      if (c !== root) duplicateIds.add(c.id);
      continue;
    }
    if (c.approval_status === "Archived" || Boolean(c.archived_at)) {
      continue;
    }
    if (seenItemIds.has(c.id)) {
      duplicateIds.add(c.id);
      continue;
    }
    seenItemIds.add(c.id);
    nonArchivedChildren.push(c);
  }

  for (const dupId of duplicateIds) {
    const reason = `Duplicate agenda item identifier (${dupId}) detected in hierarchy.`;
    issues.push({ itemId: dupId, serial: "DUP", title: dupId, reason });
    blockingReasons.push(reason);
  }

  const activeTree = [root, ...nonArchivedChildren];
  const activeById = new Map(activeTree.map((item) => [item.id, item]));
  const outlineNodes = buildStudioOutlineNodes(root.id, "0", activeTree);
  const serialMap = new Map(outlineNodes.map((n) => [n.item.id, n.level === 1 ? "ROOT" : n.serial]));

  const dirtyItemIds = composerManager
    ? composerManager.getDirtyWriteItems(root.id, businessVersion, activeTree, userScope)
    : [];

  if (dirtyItemIds.length > 0) {
    const labels = dirtyItemIds
      .map((id) => {
        const node = activeTree.find((a) => a.id === id);
        return node?.agenda_title || serialMap.get(id) || id;
      })
      .join(", ");
    blockingReasons.push(`Save or discard unsaved description edits before continuing (${labels}).`);
  }

  // 1. Root required governance fields & A03/A04 length/enum constraints
  const rootExt = root as AgendaExtendedSubmission;
  const rootRec = root as unknown as Record<string, string>;
  const rootFieldErrors = validateCompleteAgenda({
    title: root.agenda_title ?? "",
    reference: root.agenda_reference ?? root.id ?? "",
    committee: root.committee ?? "",
    meeting_type: root.meeting_type ?? "",
    agenda_category: root.agenda_category ?? "",
    submitting_division: root.submitting_division ?? "",
    submitted_by: root.submitted_by ?? "",
    presenter_user_id: rootRec.presenter_user_id ?? "",
    owner_user_id: root.owner_user_id ?? "",
    purpose: root.purpose ?? "",
    confidentiality: root.confidentiality ?? "",
  });

  if (!(root.agenda_title ?? "").trim()) {
    const reason = "Agenda name is required.";
    issues.push({ itemId: root.id, serial: "ROOT", title: "Untitled Agenda", reason, fieldKey: "title" });
    blockingReasons.push(reason);
  } else if (codePointLength(root.agenda_title.trim()) > AGENDA_TITLE_MAX_CP) {
    const reason = `Agenda name must be ${AGENDA_TITLE_MAX_CP} characters or fewer.`;
    issues.push({ itemId: root.id, serial: "ROOT", title: root.agenda_title, reason, fieldKey: "title" });
    blockingReasons.push(reason);
  }

  for (const [key, msg] of Object.entries(rootFieldErrors)) {
    if (key === "title" || !msg) continue;
    const reason = `Root agenda: ${msg}`;
    issues.push({ itemId: root.id, serial: "ROOT", title: root.agenda_title || "Root", reason, fieldKey: key });
    blockingReasons.push(reason);
  }

  // A display label alone cannot satisfy the server's stable-ID contract.
  if (governanceBodies && (root.committee ?? "").trim()) {
    const govId = rootExt.governance_body_id?.trim() ?? "";
    const selected = governanceBodies?.find((body) => body.id === govId);
    if (!govId || (governanceBodies && (!selected || selected.name.trim().toLowerCase() !== (root.committee ?? "").trim().toLowerCase()))) {
      const reason = "Root agenda: Select a current authorized Governance Body to continue.";
      issues.push({ itemId: root.id, serial: "ROOT", title: root.agenda_title || "Root", reason, fieldKey: "committee" });
      blockingReasons.push(reason);
    }
  }

  if (root.confidentiality && !isKnownConfidentiality(root.confidentiality)) {
    const reason = `Root agenda: Unknown confidentiality level "${root.confidentiality}".`;
    issues.push({ itemId: root.id, serial: "ROOT", title: root.agenda_title || "Root", reason, fieldKey: "confidentiality" });
    blockingReasons.push(reason);
  }

  if (codePointLength(root.submitting_division) > AGENDA_DIVISION_MAX_CP) {
    const reason = `Root agenda: Submitting division must be ${AGENDA_DIVISION_MAX_CP} characters or fewer.`;
    issues.push({ itemId: root.id, serial: "ROOT", title: root.agenda_title || "Root", reason, fieldKey: "submitting_division" });
    blockingReasons.push(reason);
  }

  if (codePointLength(rootExt.background_summary) > AGENDA_SUMMARY_MAX_CP) {
    const reason = `Root agenda: Background or summary must be ${AGENDA_SUMMARY_MAX_CP} characters or fewer.`;
    issues.push({ itemId: root.id, serial: "ROOT", title: root.agenda_title || "Root", reason, fieldKey: "background_summary" });
    blockingReasons.push(reason);
  }

  if (codePointLength(root.description) > AGENDA_DESCRIPTION_MAX_CP) {
    const reason = `Root agenda: Description exceeds ${AGENDA_DESCRIPTION_MAX_CP.toLocaleString()} characters.`;
    issues.push({ itemId: root.id, serial: "ROOT", title: root.agenda_title || "Root", reason, fieldKey: "description" });
    blockingReasons.push(reason);
  }

  if (codePointLength(root.proposed_decision) > AGENDA_DECISION_MAX_CP) {
    const reason = `Root agenda: Proposed decision must be ${AGENDA_DECISION_MAX_CP} characters or fewer.`;
    issues.push({ itemId: root.id, serial: "ROOT", title: root.agenda_title || "Root", reason, fieldKey: "proposed_decision" });
    blockingReasons.push(reason);
  }

  if (codePointLength(root.financial_impact) > AGENDA_FINANCIAL_MAX_CP) {
    const reason = `Root agenda: Financial impact must be ${AGENDA_FINANCIAL_MAX_CP} characters or fewer.`;
    issues.push({ itemId: root.id, serial: "ROOT", title: root.agenda_title || "Root", reason, fieldKey: "financial_impact" });
    blockingReasons.push(reason);
  }

  // A04: voting_required=Yes OR purpose in {For Decision, For Approval} requires nonblank proposed_decision
  const rootNeedsDecision =
    root.voting_required === "Yes" || DECISION_REQUIRED_PURPOSES.has((root.purpose ?? "").trim());
  if (rootNeedsDecision && !(root.proposed_decision ?? "").trim()) {
    const reason = "Root agenda: Proposed decision is required when voting is required or purpose is For Approval / For Decision.";
    issues.push({ itemId: root.id, serial: "ROOT", title: root.agenda_title || "Root", reason, fieldKey: "proposed_decision" });
    blockingReasons.push(reason);
  }

  const rootDurInput = agendaDurationInput(root.estimated_duration);
  if (rootDurInput) {
    const rootDurErr = validateAgendaDuration(rootDurInput, false);
    if (rootDurErr) {
      const reason = `Root agenda: ${rootDurErr}`;
      issues.push({ itemId: root.id, serial: "ROOT", title: root.agenda_title || "Root", reason, fieldKey: "duration_mins" });
      blockingReasons.push(reason);
    }
  }
  const rootDateErr = validatePreferredAgendaDate(root.preferred_meeting_date ?? "");
  if (rootDateErr) {
    const reason = `Root agenda: ${rootDateErr}`;
    issues.push({ itemId: root.id, serial: "ROOT", title: root.agenda_title || "Root", reason, fieldKey: "preferred_meeting_date" });
    blockingReasons.push(reason);
  }

  // 2. Minimum child count (at least one active agenda item under root)
  if (nonArchivedChildren.length === 0) {
    const reason = "Add at least one agenda item before continuing.";
    issues.push({ itemId: root.id, serial: "ROOT", title: root.agenda_title || "Root", reason });
    blockingReasons.push(reason);
  }

  // 3. Hierarchy integrity & child item completeness (title, purpose, duration, date, visible description, A04 rules)
  const rootConfRank = confidentialityRank(root.confidentiality);
  for (const child of nonArchivedChildren) {
    const serial = serialMap.get(child.id) ?? "Item";
    const title = (child.agenda_title ?? "").trim();

    let depth = 1;
    let curParentId = child.parent_agenda_id;
    const visited = new Set<string>([child.id]);
    let brokenHierarchyReason: string | null = null;

    if (!curParentId || !activeById.has(curParentId)) {
      brokenHierarchyReason = `Item "${title || child.id}" references a missing or archived parent agenda.`;
    } else {
      while (curParentId) {
        if (visited.has(curParentId)) {
          brokenHierarchyReason = `Item "${title || child.id}" contains a hierarchy cycle.`;
          break;
        }
        visited.add(curParentId);
        depth += 1;
        const parentItem = activeById.get(curParentId);
        if (!parentItem) {
          brokenHierarchyReason = `Item "${title || child.id}" has an unresolved ancestor in the agenda tree.`;
          break;
        }
        if (parentItem.id === root.id) break;
        curParentId = parentItem.parent_agenda_id;
      }
      if (!brokenHierarchyReason && depth > MAX_AGENDA_HIERARCHY_DEPTH) {
        brokenHierarchyReason = `Item "${title || child.id}" exceeds the maximum 3-level hierarchy depth.`;
      }
    }

    if (brokenHierarchyReason) {
      issues.push({ itemId: child.id, serial, title: title || "Untitled", reason: brokenHierarchyReason });
      blockingReasons.push(brokenHierarchyReason);
    }

    if (!title) {
      const reason = `Item ${serial} requires a title.`;
      issues.push({ itemId: child.id, serial, title: "Untitled", reason, fieldKey: "title" });
      blockingReasons.push(reason);
    } else if (codePointLength(title) > AGENDA_TITLE_MAX_CP) {
      const reason = `Item ${serial} title must be ${AGENDA_TITLE_MAX_CP} characters or fewer.`;
      issues.push({ itemId: child.id, serial, title, reason, fieldKey: "title" });
      blockingReasons.push(reason);
    }

    const durErr = validateAgendaDuration(agendaDurationInput(child.estimated_duration), true);
    if (durErr) {
      const reason = `Item ${serial} (${title || "Untitled"}): ${durErr}`;
      issues.push({ itemId: child.id, serial, title: title || "Untitled", reason, fieldKey: "duration_mins" });
      blockingReasons.push(reason);
    }

    const dateErr = validatePreferredAgendaDate(child.preferred_meeting_date ?? "");
    if (dateErr) {
      const reason = `Item ${serial} (${title || "Untitled"}): ${dateErr}`;
      issues.push({ itemId: child.id, serial, title: title || "Untitled", reason, fieldKey: "preferred_meeting_date" });
      blockingReasons.push(reason);
    }

    if (!(child.purpose ?? "").trim()) {
      const reason = `Item ${serial} (${title || "Untitled"}): Purpose is required.`;
      issues.push({ itemId: child.id, serial, title: title || "Untitled", reason, fieldKey: "purpose" });
      blockingReasons.push(reason);
    }

    // A04: Child confidentiality cannot be unknown and cannot weaken root confidentiality
    if (child.confidentiality) {
      if (!isKnownConfidentiality(child.confidentiality)) {
        const reason = `Item ${serial} (${title || "Untitled"}): Unknown confidentiality level "${child.confidentiality}".`;
        issues.push({ itemId: child.id, serial, title: title || "Untitled", reason, fieldKey: "confidentiality" });
        blockingReasons.push(reason);
      } else if (rootConfRank > 0 && confidentialityRank(child.confidentiality) < rootConfRank) {
        const reason = `Item ${serial} (${title || "Untitled"}): Confidentiality (${child.confidentiality}) cannot be less restrictive than root agenda (${root.confidentiality}).`;
        issues.push({ itemId: child.id, serial, title: title || "Untitled", reason, fieldKey: "confidentiality" });
        blockingReasons.push(reason);
      }
    }

    const childNeedsDecision =
      child.voting_required === "Yes" || DECISION_REQUIRED_PURPOSES.has((child.purpose ?? "").trim());
    if (childNeedsDecision && !(child.proposed_decision ?? "").trim()) {
      const reason = `Item ${serial} (${title || "Untitled"}): Proposed decision is required when voting is required or purpose is For Approval / For Decision.`;
      issues.push({ itemId: child.id, serial, title: title || "Untitled", reason, fieldKey: "proposed_decision" });
      blockingReasons.push(reason);
    }

    if (codePointLength(child.proposed_decision) > AGENDA_DECISION_MAX_CP) {
      const reason = `Item ${serial} (${title || "Untitled"}): Proposed decision must be ${AGENDA_DECISION_MAX_CP} characters or fewer.`;
      issues.push({ itemId: child.id, serial, title: title || "Untitled", reason, fieldKey: "proposed_decision" });
      blockingReasons.push(reason);
    }

    if (codePointLength(child.financial_impact) > AGENDA_FINANCIAL_MAX_CP) {
      const reason = `Item ${serial} (${title || "Untitled"}): Financial impact must be ${AGENDA_FINANCIAL_MAX_CP} characters or fewer.`;
      issues.push({ itemId: child.id, serial, title: title || "Untitled", reason, fieldKey: "financial_impact" });
      blockingReasons.push(reason);
    }

    if (codePointLength(child.description) > AGENDA_DESCRIPTION_MAX_CP) {
      const reason = `Item ${serial} (${title || "Untitled"}): Description exceeds ${AGENDA_DESCRIPTION_MAX_CP.toLocaleString()} characters.`;
      issues.push({ itemId: child.id, serial, title: title || "Untitled", reason, fieldKey: "description" });
      blockingReasons.push(reason);
    }

    if (!hasVisibleRichTextDescription(child.description)) {
      const reason = `Item ${serial} (${title || "Untitled"}): missing a description.`;
      issues.push({ itemId: child.id, serial, title: title || "Untitled", reason, fieldKey: "description" });
      blockingReasons.push(reason);
    }
  }

  // 4. Attachment link & pinned document version integrity check + no duplicate (doc, ver) on same item
  const activeIds = new Set(activeTree.map((a) => a.id));
  const docMap = new Map(documents.map((d) => [d.id, d]));
  const relevantLinks = docLinks.filter((l) => activeIds.has(l.agenda_id));
  const seenItemDocVer = new Set<string>();

  for (const link of relevantLinks) {
    const doc = docMap.get(link.document_id) ?? documents.find((d) => d.doc_id === link.document_id);
    const itemTitle = activeTree.find((a) => a.id === link.agenda_id)?.agenda_title ?? link.agenda_id;
    const itemSerial = serialMap.get(link.agenda_id) ?? "Item";

    const dupKey = `${link.agenda_id}::${link.document_id}::${link.document_version_id ?? ""}`;
    if (seenItemDocVer.has(dupKey)) {
      const reason = `Duplicate attachment pin for "${doc?.doc_name ?? link.document_id}" on "${itemTitle}".`;
      issues.push({ itemId: link.agenda_id, serial: itemSerial, title: itemTitle, reason });
      blockingReasons.push(reason);
      continue;
    }
    seenItemDocVer.add(dupKey);

    const docArchived = Boolean(doc && (doc.approval_status === "Archived" || (doc as { archived_at?: string | null }).archived_at));
    const docTenantId = (doc as { tenant_id?: string | null } | undefined)?.tenant_id;
    const crossTenantDoc = Boolean(doc && userScope?.tenantId && docTenantId && docTenantId !== userScope.tenantId);

    if (!doc || docArchived || crossTenantDoc) {
      const reason = crossTenantDoc
        ? `Linked document "${doc?.doc_name ?? link.document_id}" on "${itemTitle}" belongs to a different tenant.`
        : `Linked document "${doc?.doc_name ?? link.document_id}" on "${itemTitle}" is archived or missing.`;
      issues.push({
        itemId: link.agenda_id,
        serial: itemSerial,
        title: itemTitle,
        reason,
      });
      blockingReasons.push(reason);
      continue;
    }

    if (link.document_version_id) {
      const pinned = resolvePinnedAgendaPreview(doc, link.document_version_id, versions);
      const pinnedRec = pinned as ({ archived_at?: string | null; approval_status?: string } | undefined);
      const pinnedArchived = Boolean(pinnedRec && (pinnedRec.archived_at || pinnedRec.approval_status === "Archived"));
      if (!pinned || pinnedArchived) {
        const reason = `Linked document "${doc.doc_name ?? doc.id}" on "${itemTitle}" is missing a valid pinned version (${link.document_version_id}).`;
        issues.push({
          itemId: link.agenda_id,
          serial: itemSerial,
          title: itemTitle,
          reason,
        });
        blockingReasons.push(reason);
      }
    } else if (!legacyAgendaAttachmentAllowed(doc.id || doc.doc_id, documents, versions)) {
      const reason = `Linked document "${doc.doc_name ?? doc.id}" on "${itemTitle}" is missing a valid pinned version.`;
      issues.push({
        itemId: link.agenda_id,
        serial: itemSerial,
        title: itemTitle,
        reason,
      });
      blockingReasons.push(reason);
    }
  }

  return {
    valid: blockingReasons.length === 0,
    dirtyItemIds,
    issues,
    blockingReasons,
  };
}

export function validateTemplateStage(
  studio: AgendaStudioMetadata,
  expectedContentSha256?: string | null,
): { valid: boolean; error?: string } {
  const tpl = AGENDA_TEMPLATES.find((t) => t.key === studio.template_key);
  if (!tpl) {
    return { valid: false, error: "Select a valid document template format before continuing." };
  }
  if (!Number.isFinite(studio.template_revision) || studio.template_revision < 1) {
    return { valid: false, error: "Template revision metadata is invalid." };
  }
  if (!studio.template_confirmed) {
    return {
      valid: false,
      error: "Confirm a document template in the Template Gallery before continuing.",
    };
  }
  if (expectedContentSha256 && studio.template_confirmed_sha256 !== expectedContentSha256) {
    return {
      valid: false,
      error: "Agenda content changed after template confirmation. Re-confirm the template and Final Preview before sending.",
    };
  }
  return { valid: true };
}

export interface SendReadinessResult {
  ready: boolean;
  blockingReasons: string[];
  dirtyItemIds: string[];
}

export function validateFinalSendReadiness(params: {
  root: AgendaSubmission;
  allAgendas: readonly AgendaSubmission[];
  docLinks: readonly AgendaDocumentLink[];
  documents: readonly BoardDocument[];
  versions?: readonly DocumentVersion[];
  activeUsers: readonly BmsUser[];
  governanceBodies?: readonly AgendaGovernanceBodyOption[];
  access: AccessSnapshot;
  currentUserId: string;
  subject: string;
  message?: string;
  expectedContentSha256?: string | null;
  composerManager?: ScopedComposerStateManager;
  studioOverride?: AgendaStudioMetadata;
  tenantId?: string;
  scopedEligibility?: ScopedAgendaEligibility;
}): SendReadinessResult {
  const {
    root,
    allAgendas,
    docLinks,
    documents,
    versions,
    activeUsers,
    governanceBodies,
    access,
    currentUserId,
    subject,
    message = "",
    expectedContentSha256,
    composerManager,
    studioOverride,
    tenantId,
    scopedEligibility,
  } = params;

  const studio = studioOverride ?? readAgendaStudioMetadata(root);
  const reasons: string[] = [];

  if (!hasAccess("agd_submit", access)) {
    reasons.push("You do not hold active submission permission (agd_submit).");
  }
  if (!EDITABLE_STATUS_SET.has(root.approval_status ?? "Draft")) {
    reasons.push(`Status "${root.approval_status}" cannot be submitted directly. Start a new draft version first.`);
  }
  if (root.archived_at) {
    reasons.push("Archived agendas cannot be submitted.");
  }

  if (studio.snapshots.some((s) => s.version_number === studio.business_version)) {
    reasons.push(
      `Snapshot v${studio.business_version} is already frozen. Start a new draft version (v${studio.business_version + 1}) before submitting.`,
    );
  }

  const setupRes = validateSetupStage({
    title: root.agenda_title ?? "",
    recipientsTo: studio.recipients_to,
    recipientsCc: studio.recipients_cc,
    activeUsers,
    access,
    confidentiality: root.confidentiality,
    durationMins: agendaDurationInput(root.estimated_duration),
    preferredMeetingDate: root.preferred_meeting_date,
    presenterUserId: (root as unknown as Record<string, string>).presenter_user_id,
    ownerUserId: root.owner_user_id,
    tenantId,
    scopedEligibility,
  });
  for (const err of Object.values(setupRes.errors)) {
    reasons.push(err);
  }

  const activeChildren = collectAgendaRegisterDescendants(root.id, allAgendas).filter(
    (d) => d.approval_status !== "Archived" && !d.archived_at,
  );
  const builderRes = validateBuilderStage({
    root,
    activeChildren,
    composerManager,
    businessVersion: studio.business_version,
    docLinks,
    documents,
    versions,
    governanceBodies,
    userScope: { userId: currentUserId, tenantId },
  });
  for (const br of builderRes.blockingReasons) {
    reasons.push(br);
  }

  const tplRes = validateTemplateStage(studio, expectedContentSha256);
  if (!tplRes.valid && tplRes.error) {
    reasons.push(tplRes.error);
  }

  const trimmedSubject = subject.trim();
  if (!trimmedSubject && !(root.agenda_title ?? "").trim()) {
    reasons.push("Cover email subject is required.");
  } else if (codePointLength(trimmedSubject) > AGENDA_SUBJECT_MAX_CP) {
    reasons.push(`Cover subject must be ${AGENDA_SUBJECT_MAX_CP} characters or fewer.`);
  }

  if (codePointLength(message) > AGENDA_MESSAGE_MAX_CP) {
    reasons.push(`Cover message must be ${AGENDA_MESSAGE_MAX_CP} characters or fewer.`);
  }

  return {
    ready: reasons.length === 0,
    blockingReasons: Array.from(new Set(reasons)),
    dirtyItemIds: builderRes.dirtyItemIds,
  };
}
