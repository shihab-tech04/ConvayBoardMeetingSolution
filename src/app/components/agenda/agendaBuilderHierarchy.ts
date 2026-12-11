import type { AgendaSubmission } from "../../data/boardMeetingData";
const editable = new Set(["Draft", "Incomplete", "Reopened", "Revision Requested"]);
/** Resolve only a unique row by canonical or legacy identity. */
function resolve(id: string, rows: readonly AgendaSubmission[]) {
  const matches = rows.filter(a => a.id === id || a.agenda_id === id);
  return matches.length === 1 ? matches[0] : undefined;
}
export function agendaBuilderPath(id: string, rows: readonly AgendaSubmission[]): AgendaSubmission[] | null {
  const path: AgendaSubmission[] = [];
  const seen = new Set<string>();
  let next: string | null | undefined = id;
  while (next) {
    const row = resolve(next, rows);
    if (!row || seen.has(row.id) || path.length >= 3) return null;
    seen.add(row.id); path.unshift(row); next = row.parent_agenda_id;
  }
  return path;
}
export function agendaBuilderCanEdit(path: readonly AgendaSubmission[]): boolean {
  return path.length > 0 && path.every(row => !row.archived_at && editable.has(row.approval_status));
}
export function agendaBuilderSiblings(parentId: string, rows: readonly AgendaSubmission[]): AgendaSubmission[] {
  const parent = resolve(parentId, rows);
  if (!parent) return [];
  return rows.filter(row => row.parent_agenda_id && (row.parent_agenda_id === parent.id ||
    row.parent_agenda_id === parent.agenda_id) && resolve(row.id, rows) === row)
    .sort((a,b) => (a.display_order ?? 0) - (b.display_order ?? 0));
}
export function agendaBuilderHasChildren(id: string, rows: readonly AgendaSubmission[]): boolean {
  const parent = resolve(id, rows);
  return !!parent && rows.some(row => row.parent_agenda_id &&
    (row.parent_agenda_id === parent.id || row.parent_agenda_id === parent.agenda_id));
}
export function agendaBuilderOutline(rootId: string, prefix: string, rows: readonly AgendaSubmission[]) {
  const result: Array<{item: AgendaSubmission; outline: string; level: number}> = [];
  const rootPath = agendaBuilderPath(rootId, rows);
  if (!rootPath || rootPath.length !== 1) return result;
  const seen = new Set([rootPath[0].id]);
  const visit = (parentId: string, numbering: string, level: number) => {
    if (level > 3) return;
    let n = 0;
    for (const item of agendaBuilderSiblings(parentId, rows)) {
      if (seen.has(item.id)) continue;
      const path = agendaBuilderPath(item.id, rows);
      if (!path || path[0].id !== rootPath[0].id || path.length !== level) continue;
      seen.add(item.id);
      const outline = numbering + "." + (++n);
      result.push({item,outline,level});
      visit(item.id,outline,level+1);
    }
  };
  visit(rootPath[0].id,prefix,2);
  return result;
}
