import type { AgendaDocumentLink, AgendaSubmission } from "../../../data/boardMeetingData";
import { collectAgendaRegisterDescendants } from "../../../pages/register-stock/agendaRegisterDescendants";
import type { AgendaStudioMetadata, AgendaVersionSnapshot } from "./agendaStudioTypes";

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
  const descendants = collectAgendaRegisterDescendants(parent.id, allAgendas);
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
    decisions: studio.round_decisions.map((d) => ({ ...d })),
    root: stripVolatile(parent),
    items: descendants.map(stripVolatile),
    attachment_links: links.map((l) => ({ ...l })),
  };
}

const COMPARED_FIELDS: Array<[string, string]> = [
  ["agenda_title", "Agenda Name"],
  ["agenda_reference", "Reference"],
  ["committee", "Governance Body"],
  ["meeting_type", "Meeting Type"],
  ["agenda_category", "Category"],
  ["submitting_division", "Submitting Division"],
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

/**
 * Compares two snapshots (`older` vs `newer`) across fields, hierarchy, order, attachments, template, and recipients.
 */
export function diffAgendaSnapshots(
  older: AgendaVersionSnapshot,
  newer: AgendaVersionSnapshot,
): VersionDiffEntry[] {
  const diffs: VersionDiffEntry[] = [];

  // 1. Root governance/decision fields
  for (const [key, label] of COMPARED_FIELDS) {
    const a = cleanStr(older.root[key]);
    const b = cleanStr(newer.root[key]);
    if (a !== b) {
      diffs.push({
        section: "fields",
        label: `Root · ${label}`,
        before: a || "—",
        after: b || "—",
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

  // 3. Recipients
  const oldTo = older.recipients_to.map((r) => r.name).sort().join(", ");
  const newTo = newer.recipients_to.map((r) => r.name).sort().join(", ");
  if (oldTo !== newTo) {
    diffs.push({
      section: "recipients",
      label: "Approvers (To)",
      before: oldTo || "—",
      after: newTo || "—",
    });
  }
  const oldCc = older.recipients_cc.map((r) => r.name).sort().join(", ");
  const newCc = newer.recipients_cc.map((r) => r.name).sort().join(", ");
  if (oldCc !== newCc) {
    diffs.push({
      section: "recipients",
      label: "CC Recipients",
      before: oldCc || "—",
      after: newCc || "—",
    });
  }

  // 4. Hierarchy & items
  const oldById = new Map(older.items.map((item) => [String(item.id), item]));
  const newById = new Map(newer.items.map((item) => [String(item.id), item]));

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
        before: `Parent ${String(oldItem.parent_agenda_id ?? "root")} · #${String(oldItem.display_order ?? 0)}`,
        after: `Parent ${String(newItem.parent_agenda_id ?? "root")} · #${String(newItem.display_order ?? 0)}`,
      });
    }

    for (const [key, label] of COMPARED_FIELDS) {
      const a = cleanStr(oldItem[key]);
      const b = cleanStr(newItem[key]);
      if (a !== b) {
        diffs.push({
          section: "fields",
          label: `${cleanStr(newItem.agenda_title) || id} · ${label}`,
          before: a || "—",
          after: b || "—",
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
