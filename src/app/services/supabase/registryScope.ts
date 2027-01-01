/** Scope is SQL transport metadata, not the mutable JSON record. */
export type RegistryTenant = string | null;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isRegistryTenant(value: unknown): value is RegistryTenant {
  return value === null || (typeof value === "string" && uuid.test(value));
}
export class RegistryScopeError extends Error {
  constructor(message = "Record workspace is unavailable or ambiguous. Refresh and try again.") {
    super(message);
    this.name = "RegistryScopeError";
  }
}
export function registryTenantFilter(tenant: RegistryTenant): string {
  if (!isRegistryTenant(tenant)) throw new RegistryScopeError();
  return tenant === null ? "is.null" : "eq." + tenant;
}
export type RegistryIdentity = { record_id: string; tenant_id: RegistryTenant; revision: number };
export function exactRegistryReceipt(raw: unknown, id: string, tenant?: RegistryTenant): RegistryIdentity {
  if (!Array.isArray(raw) || raw.length !== 1) throw new RegistryScopeError();
  const row = raw[0] as Partial<RegistryIdentity> | null;
  if (!row || row.record_id !== id || !isRegistryTenant(row.tenant_id)
      || (tenant !== undefined && row.tenant_id !== tenant)
      || !Number.isSafeInteger(row.revision) || Number(row.revision) < 1) throw new RegistryScopeError();
  return row as RegistryIdentity;
}
/** Older list consumers are keyed by bare ID. Never collapse two workspaces
 * into one cached row. Explicitly scoped list callers can disambiguate. */
export function verifyRegistryList<T extends {record_id?: string; tenant_id?: RegistryTenant}>(rows: T[], tenant?: RegistryTenant): void {
  const ids = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row.record_id !== "string" || !row.record_id.trim()
      || !isRegistryTenant(row.tenant_id) || (tenant !== undefined && row.tenant_id !== tenant)
      || ids.has(row.record_id)) throw new RegistryScopeError();
    ids.add(row.record_id);
  }
}
