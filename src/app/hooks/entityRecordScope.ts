/** The SQL workspace is transport metadata and must never be written into a payload. */
const workspace = Symbol("convay.entity.workspace");
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function bindEntityWorkspace<T extends object>(record: T, tenant: unknown): T {
  if (tenant === null || typeof tenant === "string" && uuid.test(tenant)) {
    Object.defineProperty(record, workspace, { value: tenant, configurable: true, enumerable: false });
  }
  return record;
}

export function entityWorkspace(record: object | null | undefined): string | null | undefined {
  return record ? (record as { [workspace]?: string | null })[workspace] : undefined;
}

export function sameEntityWorkspace(a: object | null | undefined, b: object | null | undefined): boolean {
  const tenant = entityWorkspace(a);
  return tenant !== undefined && tenant === entityWorkspace(b);
}

export function findArchiveMeeting<T extends { id: string; meeting_id?: unknown }>(rows: readonly T[], id: string | undefined): T | undefined {
  if (!id) return undefined;
  const exact = rows.find(row => row.id === id);
  if (exact) return exact;
  const matches = rows.filter(row => row.meeting_id === id);
  return matches.length === 1 ? matches[0] : undefined;
}
