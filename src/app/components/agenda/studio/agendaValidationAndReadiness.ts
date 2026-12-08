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
  isActiveDirectoryUser,
  isEligibleApproverCandidate,
  isEligibleCcCandidate,
  validateAgendaSetupRecipients,
} from "./agendaPermissionsAndApproval";
import {
  AGENDA_TEMPLATES,
  readAgendaStudioMetadata,
  type AgendaExtendedSubmission,
  type AgendaRecipient,
  type AgendaStudioMetadata,
} from "./agendaStudioTypes";

const EDITABLE_STATUS_SET = new Set(["Draft", "Incomplete", "Reopened", "Revision Requested"]);
const MAX_AGENDA_HIERARCHY_DEPTH = 3;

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
 */
export function isStudioManagedAgendaTree(
  item: AgendaSubmission | null | undefined,
  allItems: readonly AgendaSubmission[],
): boolean {
  if (!item || item.is_temporary) return false;
  let root: AgendaSubmission = item;
  if (item.parent_agenda_id) {
    const visited = new Set<string>([item.id]);
    let cur: AgendaSubmission | undefined = item;
    while (cur?.parent_agenda_id) {
      if (visited.has(cur.parent_agenda_id)) break;
      const parent = allItems.find((a) => a.id === cur!.parent_agenda_id);
      if (!parent) break;
      visited.add(parent.id);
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

  const durErr = validateAgendaDuration(input.durationMins ?? "", false);
  if (durErr) errors.duration_mins = durErr;

  const dateErr = validatePreferredAgendaDate(input.preferredMeetingDate ?? "");
  if (dateErr) errors.preferred_meeting_date = dateErr;

  const userMap = new Map(input.activeUsers.map((u) => [u.id, u]));

  if (!errors.recipientsTo && input.recipientsTo.length > 0) {
    const invalidApprovers = input.recipientsTo.filter((r) => {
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
    if (!presenter || !isActiveDirectoryUser(presenter)) {
      errors.presenter_user_id = "Select an active presenter.";
    }
  }

  if (input.ownerUserId) {
    const owner = userMap.get(input.ownerUserId);
    if (!owner || !isActiveDirectoryUser(owner)) {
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

export function validateBuilderStage(params: {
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

  const nonArchivedChildren = activeChildren.filter(
    (c) => c.id !== root.id && c.approval_status !== "Archived",
  );
  const activeTree = [root, ...nonArchivedChildren];
  const activeById = new Map(activeTree.map((item) => [item.id, item]));
  const outlineNodes = buildStudioOutlineNodes(root.id, "0", activeTree);
  const serialMap = new Map(outlineNodes.map((n) => [n.item.id, n.level === 1 ? "ROOT" : n.serial]));

  const dirtyItemIds = composerManager
    ? composerManager.getDirtyWriteItems(root.id, businessVersion, activeTree, userScope)
    : [];

  const issues: ItemValidationIssue[] = [];
  const blockingReasons: string[] = [];

  if (dirtyItemIds.length > 0) {
    const labels = dirtyItemIds
      .map((id) => {
        const node = activeTree.find((a) => a.id === id);
        return node?.agenda_title || serialMap.get(id) || id;
      })
      .join(", ");
    blockingReasons.push(`Save or discard unsaved description edits before continuing (${labels}).`);
  }

  // 1. Root required governance fields via validateCompleteAgenda (no owner/presenter conflation)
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
  }
  for (const [key, msg] of Object.entries(rootFieldErrors)) {
    if (key === "title" || !msg) continue;
    const reason = `Root agenda: ${msg}`;
    issues.push({ itemId: root.id, serial: "ROOT", title: root.agenda_title || "Root", reason, fieldKey: key });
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

  // 3. Hierarchy integrity & child item completeness (title, purpose, duration, date, visible description)
  for (const child of nonArchivedChildren) {
    const serial = serialMap.get(child.id) ?? "Item";
    const title = (child.agenda_title ?? "").trim();

    // Check hierarchy: parent exists in activeTree, no cycle, depth <= 3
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

    if (!hasVisibleRichTextDescription(child.description)) {
      const reason = `Item ${serial} (${title || "Untitled"}): missing a description.`;
      issues.push({ itemId: child.id, serial, title: title || "Untitled", reason, fieldKey: "description" });
      blockingReasons.push(reason);
    }
  }

  // 4. Attachment link & pinned document version integrity check
  const activeIds = new Set(activeTree.map((a) => a.id));
  const docMap = new Map(documents.map((d) => [d.id, d]));
  const relevantLinks = docLinks.filter((l) => activeIds.has(l.agenda_id));
  for (const link of relevantLinks) {
    const doc = docMap.get(link.document_id) ?? documents.find((d) => d.doc_id === link.document_id);
    const itemTitle = activeTree.find((a) => a.id === link.agenda_id)?.agenda_title ?? link.agenda_id;
    const itemSerial = serialMap.get(link.agenda_id) ?? "Item";

    if (!doc || doc.approval_status === "Archived") {
      const reason = `Linked document "${doc?.doc_name ?? link.document_id}" on "${itemTitle}" is archived or missing.`;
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
      if (!pinned) {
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

export function validateTemplateStage(studio: AgendaStudioMetadata): { valid: boolean; error?: string } {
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
      error: "Confirm a document template in the Template Gallery before continuing to Final Send.",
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
  access: AccessSnapshot;
  currentUserId: string;
  subject: string;
  composerManager?: ScopedComposerStateManager;
  studioOverride?: AgendaStudioMetadata;
  tenantId?: string;
}): SendReadinessResult {
  const {
    root,
    allAgendas,
    docLinks,
    documents,
    versions,
    activeUsers,
    access,
    currentUserId,
    subject,
    composerManager,
    studioOverride,
    tenantId,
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
  });
  for (const err of Object.values(setupRes.errors)) {
    reasons.push(err);
  }

  const activeChildren = collectAgendaRegisterDescendants(root.id, allAgendas).filter(
    (d) => d.approval_status !== "Archived",
  );
  const builderRes = validateBuilderStage({
    root,
    activeChildren,
    composerManager,
    businessVersion: studio.business_version,
    docLinks,
    documents,
    versions,
    userScope: { userId: currentUserId, tenantId },
  });
  for (const br of builderRes.blockingReasons) {
    reasons.push(br);
  }

  const tplRes = validateTemplateStage(studio);
  if (!tplRes.valid && tplRes.error) {
    reasons.push(tplRes.error);
  }

  if (!subject.trim() && !(root.agenda_title ?? "").trim()) {
    reasons.push("Cover email subject is required.");
  }

  return {
    ready: reasons.length === 0,
    blockingReasons: Array.from(new Set(reasons)),
    dirtyItemIds: builderRes.dirtyItemIds,
  };
}
