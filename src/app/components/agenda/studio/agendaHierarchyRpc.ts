export type AgendaStudioHierarchyAction = "add" | "rename" | "duplicate" | "move" | "reparent" | "promote" | "remove";

export interface AgendaStudioHierarchyMutationInput {
  action: AgendaStudioHierarchyAction;
  sourceId?: string;
  targetParentId?: string;
  targetOrder?: number;
  title?: string;
  revisions: Readonly<Record<string, string>>;
}

/**
 * Build the strict v2.0 hierarchy RPC argument shape. Revisions come from an
 * authoritative draft_read; the server still locks and revalidates every row.
 */
export function buildAgendaStudioHierarchyMutationArgs(
  input: AgendaStudioHierarchyMutationInput,
): Record<string, unknown> {
  const { action, sourceId, targetParentId, targetOrder, title } = input;
  const revisions = Object.fromEntries(
    Object.entries(input.revisions).sort(([left], [right]) => left.localeCompare(right)),
  );

  if (Object.keys(revisions).length === 0 ||
      Object.entries(revisions).some(([id, revision]) => !id.trim() || !/^[1-9]\\d*$/.test(revision))) {
    throw new Error("An authoritative revision is required for every draft hierarchy row.");
  }
  if (action !== "add" && (!sourceId || !sourceId.trim())) {
    throw new Error("A source agenda item is required for this hierarchy action.");
  }
  if (targetParentId !== undefined && !targetParentId.trim()) {
    throw new Error("A target parent is required when supplied.");
  }
  if (targetOrder !== undefined && (!Number.isSafeInteger(targetOrder) || targetOrder < 1)) {
    throw new Error("The target agenda order must be a positive integer.");
  }
  if (title !== undefined && (!title.trim() || title.trim().length > 250 || /[<>]/.test(title))) {
    throw new Error("Agenda item titles must be plain text with 1 to 250 characters.");
  }
  if ((action === "add" || action === "rename") && title === undefined) {
    throw new Error("A title is required for this hierarchy action.");
  }
  if (action === "add" && targetParentId === undefined) {
    throw new Error("A parent agenda is required when adding an item.");
  }

  return {
    action,
    ...(sourceId ? { source_id: sourceId } : {}),
    ...(targetParentId ? { target_parent_id: targetParentId } : {}),
    ...(targetOrder !== undefined ? { target_order: targetOrder } : {}),
    ...(title !== undefined ? { title: title.trim() } : {}),
    revisions,
  };
}
