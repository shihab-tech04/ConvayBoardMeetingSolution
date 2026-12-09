import type { AgendaSubmission } from "../../data/boardMeetingData";
import { selectBindableApprovedAgendaVersion } from "../../components/agenda/studio/agendaLifecycleIntegration";
import { isStudioManagedAgendaTree } from "../../components/agenda/studio/agendaValidationAndReadiness";

/** For Studio-managed agendas with a bindable approved version snapshot,
 * project root fields from the frozen approved snapshot rather than a reopened working draft. */
export function resolveMeetingProjectedAgendaRoot(
  root: AgendaSubmission,
  rows: readonly AgendaSubmission[],
): AgendaSubmission {
  if (!isStudioManagedAgendaTree(root, rows)) return root;
  const bindCheck = selectBindableApprovedAgendaVersion(root);
  if (!bindCheck.eligible || !bindCheck.candidate) return root;
  const snapRoot = bindCheck.candidate.approvedSnapshot.root as Partial<AgendaSubmission>;
  return {
    ...root,
    agenda_title: snapRoot.agenda_title || root.agenda_title,
    agenda_reference: snapRoot.agenda_reference ?? root.agenda_reference,
    purpose: (snapRoot.purpose as AgendaSubmission["purpose"]) ?? root.purpose,
    agenda_category: (snapRoot.agenda_category as AgendaSubmission["agenda_category"]) ?? root.agenda_category,
    estimated_duration: snapRoot.estimated_duration ?? root.estimated_duration,
    confidentiality: (snapRoot.confidentiality as AgendaSubmission["confidentiality"]) ?? root.confidentiality,
    voting_required: (snapRoot.voting_required as AgendaSubmission["voting_required"]) ?? root.voting_required,
    priority: (snapRoot.priority as AgendaSubmission["priority"]) ?? root.priority,
    approval_status: "Approved",
  };
}

function buildSnapshotProjectionRows(
  root: AgendaSubmission,
  rows: readonly AgendaSubmission[],
): { projectedRoot: AgendaSubmission; projectedRows: readonly AgendaSubmission[] } {
  if (!isStudioManagedAgendaTree(root, rows)) {
    return { projectedRoot: root, projectedRows: rows };
  }
  const bindCheck = selectBindableApprovedAgendaVersion(root);
  if (!bindCheck.eligible || !bindCheck.candidate) {
    return { projectedRoot: root, projectedRows: rows };
  }
  const snap = bindCheck.candidate.approvedSnapshot;
  const projectedRoot = resolveMeetingProjectedAgendaRoot(root, rows);
  const projectedItems: AgendaSubmission[] = (snap.items ?? []).map((rawItem, idx) => {
    const item = rawItem as Partial<AgendaSubmission> & { id?: string };
    const itemId = String(item.id ?? `${projectedRoot.id}-item-${idx + 1}`);
    return {
      ...root,
      id: itemId,
      agenda_id: item.agenda_id || itemId,
      parent_agenda_id: item.parent_agenda_id ?? projectedRoot.id,
      agenda_title: item.agenda_title ?? "",
      display_order: typeof item.display_order === "number" ? item.display_order : idx + 1,
      estimated_duration: item.estimated_duration ?? "",
      purpose: (item.purpose as AgendaSubmission["purpose"]) ?? root.purpose,
      agenda_category: (item.agenda_category as AgendaSubmission["agenda_category"]) ?? root.agenda_category,
      confidentiality: (item.confidentiality as AgendaSubmission["confidentiality"]) ?? root.confidentiality,
      voting_required: (item.voting_required as AgendaSubmission["voting_required"]) ?? root.voting_required,
      approval_status: "Approved",
      archived_at: item.archived_at,
    };
  });
  return {
    projectedRoot,
    projectedRows: [projectedRoot, ...projectedItems],
  };
}

/** Read-only meeting projection. Keep active descendants, including those below
 * archived ancestors, consistent with recursive meeting eligibility and the
 * authoritative meeting document plan. Accept record and legacy agenda IDs. */
export function meetingAgendaOutline(root: AgendaSubmission, rows: readonly AgendaSubmission[]) {
  const { projectedRoot, projectedRows } = buildSnapshotProjectionRows(root, rows);
  const seen = new Set<string>([projectedRoot.id, projectedRoot.agenda_id].filter(Boolean));
  const result: Array<{item: AgendaSubmission; outline: string; level: number}> = [];
  const visit = (parent: AgendaSubmission, prefix: string, level: number) => {
    const children = projectedRows.filter(row => row.parent_agenda_id &&
      (row.parent_agenda_id === parent.id || row.parent_agenda_id === parent.agenda_id))
      .sort((a,b) => (a.display_order ?? 0) - (b.display_order ?? 0));
    let index = 0;
    for (const item of children) {
      if (seen.has(item.id) || (item.agenda_id && seen.has(item.agenda_id))) continue;
      seen.add(item.id);
      if (item.agenda_id) seen.add(item.agenda_id);
      const outline = prefix + "." + (++index);
      if (!item.archived_at) result.push({item, outline, level});
      visit(item, outline, level + 1);
    }
  };
  visit(projectedRoot, "1", 2);
  return result;
}

function durationMinutes(value: string | undefined): number {
  if (!value) return 0;
  const raw = value.trim();
  const hours = raw.match(/(\d+)\s*h(?:ours?)?/i);
  const minutes = raw.match(/(\d+)\s*m(?:in(?:utes?)?)?/i);
  if (hours || minutes) return Number(hours?.[1] ?? 0) * 60 + Number(minutes?.[1] ?? 0);
  return /^\d+$/.test(raw) ? Number(raw) : 0;
}

export function meetingAgendaDuration(root: AgendaSubmission, rows: readonly AgendaSubmission[]): number {
  if (root.archived_at) return 0;
  const projectedRoot = resolveMeetingProjectedAgendaRoot(root, rows);
  return durationMinutes(projectedRoot.estimated_duration) + meetingAgendaOutline(root, rows)
    .reduce((sum, row) => sum + durationMinutes(row.item.estimated_duration), 0);
}

export function meetingAgendaRelatedIds(selected: readonly string[], rows: readonly AgendaSubmission[]): Set<string> {
  const ids = new Set<string>();
  const add = (item: AgendaSubmission) => {
    ids.add(item.id);
    if (item.agenda_id) ids.add(item.agenda_id);
  };
  for (const id of selected) {
    const root = rows.find(row => row.id === id || row.agenda_id === id);
    if (!root || root.archived_at) continue;
    add(root);
    for (const {item} of meetingAgendaOutline(root, rows)) add(item);
  }
  return ids;
}
