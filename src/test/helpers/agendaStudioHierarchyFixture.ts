import type { AgendaSubmission } from "../../app/data/boardMeetingData";

/** In-memory fixture for the strict hierarchy RPC receipt used by controller tests. */
export function applyFixtureHierarchyMutation(
  original: readonly AgendaSubmission[],
  args: Record<string, unknown>,
) {
  let items = original.map((item) => ({ ...item }));
  const action = String(args.action ?? "");
  const sourceId = String(args.source_id ?? "");
  const source = items.find((item) => item.id === sourceId);
  const copyMap: Record<string, string> = {};
  const createdIds: string[] = [];
  const deletedIds: string[] = [];
  const descendants = (id: string): AgendaSubmission[] => {
    const children = items.filter((item) => item.parent_agenda_id === id);
    return children.flatMap((child) => [child, ...descendants(child.id)]);
  };
  const allocate = () => {
    let n = 1;
    while (items.some((item) => item.id === `AGD-FIXTURE-COPY-${n}`) || createdIds.includes(`AGD-FIXTURE-COPY-${n}`)) n++;
    const id = `AGD-FIXTURE-COPY-${n}`;
    createdIds.push(id);
    return id;
  };
  if (action === "rename" && source) {
    source.agenda_title = String(args.title);
  } else if (action === "duplicate" && source) {
    const subtree = [source, ...descendants(source.id)];
    for (const item of subtree) copyMap[item.id] = allocate();
    for (const item of subtree) {
      const id = copyMap[item.id];
      items.push({
        ...item, id, agenda_id: id, agenda_reference: id,
        parent_agenda_id: item.id === source.id ? String(args.target_parent_id ?? source.parent_agenda_id) : copyMap[item.parent_agenda_id!],
        agenda_title: item.id === source.id ? String(args.title ?? item.agenda_title) : item.agenda_title,
        display_order: item.id === source.id ? Number(args.target_order ?? 1) : item.display_order,
      });
    }
  } else if (action === "remove" && source) {
    deletedIds.push(source.id, ...descendants(source.id).map((item) => item.id));
    items = items.filter((item) => !deletedIds.includes(item.id));
    items.filter((item) => item.parent_agenda_id === source.parent_agenda_id)
      .sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0))
      .forEach((item, index) => { item.display_order = index + 1; });
  } else if ((action === "move" || action === "reparent" || action === "promote") && source) {
    source.parent_agenda_id = String(args.target_parent_id ?? source.parent_agenda_id);
    const siblings = items.filter((item) => item.id !== source.id && item.parent_agenda_id === source.parent_agenda_id)
      .sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0));
    siblings.splice(Number(args.target_order ?? 1) - 1, 0, source);
    siblings.forEach((item, index) => { item.display_order = index + 1; });
  } else {
    throw new Error(`Unsupported fixture hierarchy action ${action}`);
  }
  return { items, createdIds, deletedIds, copyMap };
}
