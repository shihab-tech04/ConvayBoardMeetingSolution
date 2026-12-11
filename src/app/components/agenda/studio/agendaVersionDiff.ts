import type { AgendaDocumentLink, AgendaSubmission } from "../../../data/boardMeetingData";
import { collectAgendaRegisterDescendants } from "../../../pages/register-stock/agendaRegisterDescendants";
import {
  readAgendaStudioMetadata,
  type AgendaRecipient,
  type AgendaStudioMetadata,
  type AgendaVersionSnapshot,
} from "./agendaStudioTypes";

export interface VersionDiffEntry {
  section: "fields" | "hierarchy" | "order" | "attachments" | "template" | "recipients";
  label: string;
  before: string;
  after: string;
}

/**
 * Creates a frozen immutable snapshot of the agenda tree, links, recipients, and template.
 */
export function buildFrozenAgendaSnapshot(params: {
  parent: AgendaSubmission;
  allAgendas: readonly AgendaSubmission[];
  docLinks: readonly AgendaDocumentLink[];
  studio: AgendaStudioMetadata;
  actorName: string;
  at: string;
  status: string;
}): AgendaVersionSnapshot {
  const { parent, allAgendas, docLinks, studio, actorName, at, status } = params;
  const descendants = collectAgendaRegisterDescendants(parent.id, allAgendas).filter(
    (d) => d.approval_status !== "Archived",
  );
  const memberIds = new Set([parent.id, ...descendants.map((d) => d.id)]);
  const links = docLinks.filter((l) => memberIds.has(l.agenda_id));

  const stripVolatile = (row: AgendaSubmission): Record<string, unknown> => {
    const { approval_history: _h, agenda_studio: _s, ...rest } = row as AgendaSubmission & {
      agenda_studio?: unknown;
    };
    return JSON.parse(JSON.stringify(rest)) as Record<string, unknown>;
  };

  return {
    version_number: studio.business_version,
    version_label: `v${studio.business_version}`,
    template_key: studio.template_key,
    template_revision: studio.template_revision,
    frozen_at: at,
    frozen_by: actorName,
    approval_status: status,
    subject: studio.subject,
    message: studio.message,
    recipients_to: studio.recipients_to.map((r) => ({ ...r })),
    recipients_cc: studio.recipients_cc.map((r) => ({ ...r })),
    decisions: studio.round_decisions
      .filter((d) => d.round_version === studio.round_version)
      .map((d) => ({ ...d })),
    root: stripVolatile(parent),
    items: descendants.map(stripVolatile),
    attachment_links: links.map((l) => ({ ...l })),
  };
}

const COMPARED_FIELDS: Array<[string, string, boolean?]> = [
  ["agenda_title", "Agenda Name"],
  ["agenda_reference", "Reference"],
  ["committee", "Governance Body"],
  ["meeting_type", "Meeting Type"],
  ["agenda_category", "Category"],
  ["submitting_division", "Submitting Division"],
  ["submitted_by", "Submitted By"],
  ["owner_user_id", "Owner", true],
  ["presenter_user_id", "Presenter", true],
  ["purpose", "Purpose"],
  ["priority", "Priority"],
  ["confidentiality", "Confidentiality"],
  ["estimated_duration", "Duration"],
  ["preferred_meeting_date", "Preferred Date"],
  ["voting_required", "Voting Required"],
  ["proposed_decision", "Proposed Decision"],
  ["financial_impact", "Financial Impact"],
  ["description", "Description"],
];

function cleanStr(val: unknown): string {
  if (val === null || val === undefined) return "";
  return String(val).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function formatFieldVal(
  val: unknown,
  isUserId?: boolean,
  resolveUserName?: (id: string) => string,
): string {
  const s = cleanStr(val);
  if (!s) return "—";
  if (isUserId) {
    const resolved = resolveUserName ? resolveUserName(s) : s;
    return resolved && resolved !== s ? `${resolved} (${s})` : s;
  }
  return s;
}

function formatRecipientsSet(list: readonly AgendaRecipient[]): string {
  return [...list]
    .sort((a, b) => a.user_id.localeCompare(b.user_id))
    .map((r) => `${r.name} [${r.user_id}]`)
    .join(", ");
}

/**
 * Compares two snapshots (`older` vs `newer`) across fields, owner/presenter, ID-keyed recipients,
 * hierarchy, resolved parent position order, pinned attachments, and template.
 */
export function diffAgendaSnapshots(
  older: AgendaVersionSnapshot,
  newer: AgendaVersionSnapshot,
  resolveUserName?: (id: string) => string,
): VersionDiffEntry[] {
  const diffs: VersionDiffEntry[] = [];

  // 1. Root governance/decision & actor fields
  for (const [key, label, isUser] of COMPARED_FIELDS) {
    const rawA = cleanStr(older.root[key]);
    const rawB = cleanStr(newer.root[key]);
    if (rawA !== rawB) {
      diffs.push({
        section: "fields",
        label: `Root · ${label}`,
        before: formatFieldVal(older.root[key], isUser, resolveUserName),
        after: formatFieldVal(newer.root[key], isUser, resolveUserName),
      });
    }
  }

  // 2. Template / presentation
  if (older.template_key !== newer.template_key || older.template_revision !== newer.template_revision) {
    diffs.push({
      section: "template",
      label: "Document Template",
      before: `${older.template_key} (rev ${older.template_revision})`,
      after: `${newer.template_key} (rev ${newer.template_revision})`,
    });
  }

  // 3. Recipients (identity-keyed, so distinct users sharing a display name diff cleanly)
  const oldToKey = older.recipients_to.map((r) => r.user_id).sort().join("|");
  const newToKey = newer.recipients_to.map((r) => r.user_id).sort().join("|");
  if (oldToKey !== newToKey) {
    diffs.push({
      section: "recipients",
      label: "Approvers (To)",
      before: formatRecipientsSet(older.recipients_to) || "—",
      after: formatRecipientsSet(newer.recipients_to) || "—",
    });
  }
  const oldCcKey = older.recipients_cc.map((r) => r.user_id).sort().join("|");
  const newCcKey = newer.recipients_cc.map((r) => r.user_id).sort().join("|");
  if (oldCcKey !== newCcKey) {
    diffs.push({
      section: "recipients",
      label: "CC Recipients",
      before: formatRecipientsSet(older.recipients_cc) || "—",
      after: formatRecipientsSet(newer.recipients_cc) || "—",
    });
  }

  // 4. Hierarchy & items
  const oldById = new Map(older.items.map((item) => [String(item.id), item]));
  const newById = new Map(newer.items.map((item) => [String(item.id), item]));

  const resolveParentLabel = (snap: AgendaVersionSnapshot, byId: Map<string, Record<string, unknown>>, pid: unknown): string => {
    const id = String(pid ?? "");
    if (!id || id === String(snap.root.id)) return "Root";
    const parent = byId.get(id);
    return parent ? cleanStr(parent.agenda_title) || id : id;
  };

  for (const [id, oldItem] of oldById) {
    if (!newById.has(id)) {
      diffs.push({
        section: "hierarchy",
        label: `Item Removed`,
        before: cleanStr(oldItem.agenda_title) || id,
        after: "Removed",
      });
    }
  }

  for (const [id, newItem] of newById) {
    const oldItem = oldById.get(id);
    if (!oldItem) {
      diffs.push({
        section: "hierarchy",
        label: `Item Added`,
        before: "—",
        after: cleanStr(newItem.agenda_title) || id,
      });
      continue;
    }

    if (
      String(oldItem.parent_agenda_id ?? "") !== String(newItem.parent_agenda_id ?? "") ||
      Number(oldItem.display_order ?? 0) !== Number(newItem.display_order ?? 0)
    ) {
      diffs.push({
        section: "order",
        label: `Position · ${cleanStr(newItem.agenda_title) || id}`,
        before: `${resolveParentLabel(older, oldById, oldItem.parent_agenda_id)} · #${String(oldItem.display_order ?? 0)}`,
        after: `${resolveParentLabel(newer, newById, newItem.parent_agenda_id)} · #${String(newItem.display_order ?? 0)}`,
      });
    }

    for (const [key, label, isUser] of COMPARED_FIELDS) {
      const rawA = cleanStr(oldItem[key]);
      const rawB = cleanStr(newItem[key]);
      if (rawA !== rawB) {
        diffs.push({
          section: "fields",
          label: `${cleanStr(newItem.agenda_title) || id} · ${label}`,
          before: formatFieldVal(oldItem[key], isUser, resolveUserName),
          after: formatFieldVal(newItem[key], isUser, resolveUserName),
        });
      }
    }
  }

  // 5. Attachments (pinned document IDs & versions)
  const formatLinkKey = (links: Array<Record<string, unknown>>) =>
    links
      .map((l) => `${String(l.agenda_id)}:${String(l.document_id)}@${String(l.document_version_id ?? "legacy")}`)
      .sort();
  const oldLinks = formatLinkKey(older.attachment_links);
  const newLinks = formatLinkKey(newer.attachment_links);
  if (JSON.stringify(oldLinks) !== JSON.stringify(newLinks)) {
    diffs.push({
      section: "attachments",
      label: "Attached Document Versions",
      before: oldLinks.length ? `${oldLinks.length} attachment(s)` : "None",
      after: newLinks.length ? `${newLinks.length} attachment(s)` : "None",
    });
  }

  return diffs;
}

export interface ApprovedMeetingBindingContract {
  eligible: boolean;
  agendaId: string;
  approvedVersion: number | null;
  workingVersion: number;
  approvedSnapshot: AgendaVersionSnapshot | null;
  isNewerUnapprovedDraftPresent: boolean;
  reason?: string;
}

/**
 * Downstream contract helper (R09) for Meeting Selection / Binding without modifying Meeting Widget owned code.
 * Maps a Studio or legacy parent agenda strictly to its immutable approved version when selecting for meetings.
 */
export function resolveApprovedAgendaForMeetingBinding(
  parent: AgendaSubmission,
): ApprovedMeetingBindingContract {
  const studio = readAgendaStudioMetadata(parent);
  if (parent.archived_at) {
    return {
      eligible: false,
      agendaId: parent.id,
      approvedVersion: studio.approved_version ?? null,
      workingVersion: studio.business_version,
      approvedSnapshot: null,
      isNewerUnapprovedDraftPresent: false,
      reason: "Archived agendas cannot be bound to meetings.",
    };
  }

  const approvedVer = studio.approved_version ?? (parent.approval_status === "Approved" ? studio.business_version : null);
  if (!approvedVer) {
    return {
      eligible: false,
      agendaId: parent.id,
      approvedVersion: null,
      workingVersion: studio.business_version,
      approvedSnapshot: null,
      isNewerUnapprovedDraftPresent: true,
      reason: "Agenda has no approved version yet.",
    };
  }

  const snap = studio.snapshots.find((s) => s.version_number === approvedVer) ?? null;
  if (studio.snapshots.length > 0 && !snap) {
    return {
      eligible: false,
      agendaId: parent.id,
      approvedVersion: approvedVer,
      workingVersion: studio.business_version,
      approvedSnapshot: null,
      isNewerUnapprovedDraftPresent: studio.business_version > approvedVer,
      reason: `Approved snapshot v${approvedVer} metadata is missing.`,
    };
  }

  return {
    eligible: true,
    agendaId: parent.id,
    approvedVersion: approvedVer,
    workingVersion: studio.business_version,
    approvedSnapshot: snap,
    isNewerUnapprovedDraftPresent:
      studio.business_version > approvedVer || parent.approval_status !== "Approved",
  };
}
