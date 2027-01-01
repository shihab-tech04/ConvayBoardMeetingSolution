import { sameEntityWorkspace } from "../../hooks/entityRecordScope";

/** SQL scope metadata is authoritative; payload tenant hints and a missing
 * scope are never used to infer membership. Legacy NULL is a separate scope. */
export function meetingRegisterWorkspaceRows<T extends object>(
  meeting: object, rows: readonly T[],
): T[] {
  return rows.filter(row => sameEntityWorkspace(meeting, row));
}
