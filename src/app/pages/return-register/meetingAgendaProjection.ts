import type { AgendaSubmission } from "../../data/boardMeetingData";

/** Read-only meeting projection. Keep active descendants, including those below
 * archived ancestors, consistent with recursive meeting eligibility and the
 * authoritative meeting document plan. Accept record and legacy agenda IDs. */
export function meetingAgendaOutline(root: AgendaSubmission, rows: readonly AgendaSubmission[]) {
  const seen = new Set<string>([root.id, root.agenda_id].filter(Boolean));
  const result: Array<{item: AgendaSubmission; outline: string; level: number}> = [];
  const visit = (parent: AgendaSubmission, prefix: string, level: number) => {
    const children = rows.filter(row => row.parent_agenda_id &&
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
  visit(root, "1", 2);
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
  return durationMinutes(root.estimated_duration) + meetingAgendaOutline(root, rows)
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
