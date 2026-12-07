import type { AgendaSubmission } from "../../../data/boardMeetingData";
import { agendaBuilderPath, agendaBuilderCanEdit, agendaBuilderSiblings } from "../agendaBuilderHierarchy";

export interface OutlineNode {
  item: AgendaSubmission;
  serial: string;
  level: 1 | 2 | 3;
  parentId: string | null;
  hasChildren: boolean;
  editable: boolean;
}

export type DropPlacement = "before" | "inside" | "after";

export interface HierarchyMoveValidation {
  valid: boolean;
  reason?: string;
  nextParentId: string | null;
  nextLevel: 1 | 2 | 3;
  updates: Array<{ id: string; parent_agenda_id?: string | null; agenda_level: 1 | 2 | 3; display_order: number }>;
}

/**
 * Computes depth of subtree rooted at `itemId` (1 = leaf, 2 = has direct children).
 */
export function subtreeRelativeDepth(itemId: string, rows: readonly AgendaSubmission[], rootId: string): number {
  const children = agendaBuilderSiblings(itemId, rows).filter((child) => {
    const path = agendaBuilderPath(child.id, rows);
    return path && path[0]?.id === rootId;
  });
  if (children.length === 0) return 1;
  let max = 1;
  for (const child of children) {
    const childDepth = subtreeRelativeDepth(child.id, rows, rootId);
    if (1 + childDepth > max) max = 1 + childDepth;
  }
  return max;
}

/**
 * Returns flattened depth-first outline nodes starting from the Root (serial "1" or rootSerial).
 */
export function buildStudioOutlineNodes(
  rootId: string,
  rootSerial: string,
  rows: readonly AgendaSubmission[],
): OutlineNode[] {
  const rootPath = agendaBuilderPath(rootId, rows);
  if (!rootPath || rootPath.length !== 1) return [];
  const root = rootPath[0];
  const rootChildren = agendaBuilderSiblings(root.id, rows);
  const nodes: OutlineNode[] = [
    {
      item: root,
      serial: rootSerial || "0",
      level: 1,
      parentId: null,
      hasChildren: rootChildren.length > 0,
      editable: agendaBuilderCanEdit([root]),
    },
  ];

  const seen = new Set<string>([root.id]);
  const visit = (parentId: string, prefix: string, level: 2 | 3) => {
    const sibs = agendaBuilderSiblings(parentId, rows);
    let idx = 0;
    for (const child of sibs) {
      if (seen.has(child.id)) continue;
      const path = agendaBuilderPath(child.id, rows);
      if (!path || path[0]?.id !== root.id || path.length !== level) continue;
      seen.add(child.id);
      idx += 1;
      const serial = level === 2 && (rootSerial === "0" || rootSerial === "")
        ? String(idx)
        : `${prefix}.${idx}`;
      const grandchildren = level < 3 ? agendaBuilderSiblings(child.id, rows) : [];
      nodes.push({
        item: child,
        serial,
        level,
        parentId,
        hasChildren: grandchildren.length > 0,
        editable: agendaBuilderCanEdit(path),
      });
      if (level === 2) {
        visit(child.id, serial, 3);
      }
    }
  };

  visit(root.id, rootSerial === "0" ? "" : rootSerial, 2);
  return nodes;
}

/**
 * Evaluates whether moving `sourceId` relative to `targetId` (`before` | `inside` | `after`)
 * within `rootId` is structurally valid (depth <= 3, no cycles, editable) and returns the exact
 * deterministic sibling display_order / parent_agenda_id updates needed.
 */
export function validateAndPlanHierarchyMove(
  rootId: string,
  sourceId: string,
  targetId: string,
  placement: DropPlacement,
  rows: readonly AgendaSubmission[],
): HierarchyMoveValidation {
  const invalid = (reason: string): HierarchyMoveValidation => ({
    valid: false,
    reason,
    nextParentId: null,
    nextLevel: 2,
    updates: [],
  });

  if (!sourceId || !targetId) return invalid("Select an item to move.");
  if (sourceId === rootId) return invalid("The main agenda root cannot be reordered or nested.");
  if (sourceId === targetId) return invalid("Cannot move an item onto itself.");

  const root = rows.find((r) => r.id === rootId);
  if (!root || !agendaBuilderCanEdit([root])) {
    return invalid("Reopen this agenda before reordering or moving items.");
  }

  const sourcePath = agendaBuilderPath(sourceId, rows);
  if (!sourcePath || sourcePath[0]?.id !== rootId || sourcePath.length < 2) {
    return invalid("Moved item does not belong to this agenda.");
  }
  if (!agendaBuilderCanEdit(sourcePath)) {
    return invalid("Only editable draft or revision-requested items can be moved.");
  }
  const sourceItem = sourcePath[sourcePath.length - 1];

  const targetPath = agendaBuilderPath(targetId, rows);
  if (!targetPath || targetPath[0]?.id !== rootId) {
    return invalid("Target position does not belong to this agenda.");
  }
  const targetItem = targetPath[targetPath.length - 1];

  // Prevent cycles: target cannot be inside source's subtree
  if (targetPath.some((node) => node.id === sourceId)) {
    return invalid("Cannot move an agenda item inside itself or one of its child items.");
  }

  const sourceSubtreeDepth = subtreeRelativeDepth(sourceId, rows, rootId); // 1 (no children) or 2 (has L3 children)

  let nextParentId: string;
  let nextLevel: 2 | 3;

  if (placement === "inside") {
    if (targetId === rootId) {
      nextParentId = rootId;
      nextLevel = 2;
    } else if (targetPath.length === 2) {
      nextParentId = targetId;
      nextLevel = 3;
    } else {
      return invalid("Maximum hierarchy depth is 3 levels (Root → Agenda Item → Child Agenda).");
    }
  } else {
    if (targetId === rootId) {
      return invalid("Cannot place an item outside the main agenda root.");
    }
    nextParentId = targetItem.parent_agenda_id ?? rootId;
    nextLevel = targetPath.length === 2 ? 2 : 3;
  }

  // Depth check with subtree preservation
  const maxResultDepth = nextLevel + (sourceSubtreeDepth - 1);
  if (maxResultDepth > 3) {
    return invalid("Items that already contain child agendas cannot be nested inside another item (3-level limit).");
  }

  const nextParentPath = agendaBuilderPath(nextParentId, rows);
  if (!nextParentPath || !agendaBuilderCanEdit(nextParentPath)) {
    return invalid("Destination parent is locked and cannot accept changes.");
  }

  const oldParentId = sourceItem.parent_agenda_id ?? rootId;
  const oldSiblings = agendaBuilderSiblings(oldParentId, rows).filter((s) => s.id !== sourceId);
  const destSiblingsBase =
    oldParentId === nextParentId
      ? oldSiblings
      : agendaBuilderSiblings(nextParentId, rows).filter((s) => s.id !== sourceId);

  let insertIndex = destSiblingsBase.length;
  if (placement !== "inside") {
    const targetIdx = destSiblingsBase.findIndex((s) => s.id === targetId);
    if (targetIdx >= 0) {
      insertIndex = placement === "before" ? targetIdx : targetIdx + 1;
    }
  }

  const newDestSiblings = [
    ...destSiblingsBase.slice(0, insertIndex),
    sourceItem,
    ...destSiblingsBase.slice(insertIndex),
  ];

  const updates: HierarchyMoveValidation["updates"] = [];
  const pushIfChanged = (
    item: AgendaSubmission,
    desiredParentId: string,
    desiredLevel: 2 | 3,
    desiredOrder: number,
  ) => {
    const currentParent = item.parent_agenda_id ?? rootId;
    const currentLevel = item.agenda_level ?? (currentParent === rootId ? 2 : 3);
    const currentOrder = item.display_order ?? 0;
    if (
      currentParent !== desiredParentId ||
      currentLevel !== desiredLevel ||
      currentOrder !== desiredOrder
    ) {
      updates.push({
        id: item.id,
        parent_agenda_id: desiredParentId,
        agenda_level: desiredLevel,
        display_order: desiredOrder,
      });
    }
  };

  newDestSiblings.forEach((sib, idx) => {
    pushIfChanged(sib, nextParentId, nextLevel, idx + 1);
  });

  if (oldParentId !== nextParentId) {
    const oldLevel: 2 | 3 = oldParentId === rootId ? 2 : 3;
    oldSiblings.forEach((sib, idx) => {
      pushIfChanged(sib, oldParentId, oldLevel, idx + 1);
    });
  }

  // If moving an L3 leaf -> L2 or staying same level, children keep level 3.
  return {
    valid: true,
    nextParentId,
    nextLevel,
    updates,
  };
}

/**
 * Returns eligible Level-2 parents in `rootId` that can receive `sourceId` without exceeding 3 levels.
 */
export function eligibleTargetParents(
  rootId: string,
  sourceId: string,
  rows: readonly AgendaSubmission[],
): Array<{ id: string; label: string; level: 1 | 2 }> {
  const sourceDepth = subtreeRelativeDepth(sourceId, rows, rootId);
  const root = rows.find((r) => r.id === rootId);
  if (!root) return [];
  const result: Array<{ id: string; label: string; level: 1 | 2 }> = [
    { id: rootId, label: `${root.agenda_title || "Main Agenda"} (Top level)`, level: 1 },
  ];
  if (sourceDepth === 1) {
    const l2Sibs = agendaBuilderSiblings(rootId, rows);
    for (const item of l2Sibs) {
      if (item.id === sourceId) continue;
      if (agendaBuilderCanEdit([root, item])) {
        result.push({ id: item.id, label: item.agenda_title || item.id, level: 2 });
      }
    }
  }
  return result;
}
