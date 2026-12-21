import { convayAuth } from "../../services/supabase/convayAuth";
import type { TableRow, FilterDef } from "../modulePageUtils";
import type { ReportPurpose, ReportScope } from "./scopedAnalytics";

export const REGISTER_PERMISSIONS = { resolutions: "res_view", decisions: "dec_view", actions: "act_view", attendance: "mtg_view" } as const;
export type ArchiveRegisterKind = keyof typeof REGISTER_PERMISSIONS;
export const REGISTER_DIMENSIONS: Record<ArchiveRegisterKind, readonly string[]> = {
  resolutions: ["source_meeting", "resolution_type", "approval_status", "vote_result"],
  decisions: ["source_meeting", "decision_owner", "implementation_status", "approval_status"],
  actions: ["source_meeting", "assigned_to", "priority", "implementation_status"],
  attendance: ["meeting_id", "attendance_mode", "quorum_eligible", "signed"],
};
export type RegisterQuery = { search: string; from: string; to: string; filters: Record<string, string> };
export type RegisterResult = { kind: ArchiveRegisterKind; tenant_id: string | null; rows: TableRow[];
  total: number; fingerprint: string; options: Record<string, string[]> };
const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const scopeId = (v: unknown): v is string | null => v === null || typeof v === "string" && uuid.test(v);
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === "string");
async function rpc(name: string, body: Record<string, unknown>): Promise<unknown> {
  const response = await convayAuth.authenticatedRequest("/rest/v1/rpc/" + name, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(object(data) && typeof data.message === "string" ? data.message : "Archive register unavailable.");
  return data;
}
export async function archiveRegisterScopes(kind: ArchiveRegisterKind): Promise<ReportScope[]> {
  const data = await rpc("convay_archive_register_scopes", { p_kind: kind }), seen = new Set<string>();
  if (!Array.isArray(data) || data.some(s => {
    if (!object(s) || !scopeId(s.tenant_id) || typeof s.label !== "string" || !s.label) return true;
    const id = s.tenant_id ?? "legacy"; if (seen.has(id)) return true; seen.add(id); return false;
  })) throw new Error("Invalid archive workspace response.");
  return data as ReportScope[];
}
export async function collectArchiveRegister(kind: ArchiveRegisterKind, tenant: string | null, query: RegisterQuery,
  purpose: ReportPurpose, current: () => boolean): Promise<RegisterResult> {
  if (!scopeId(tenant) || query.search.length > 200 || query.from && query.to && query.from > query.to ||
    kind === "attendance" && Boolean(query.from || query.to)) throw new Error("Invalid archive register filters.");
  let result: RegisterResult | null = null;
  do {
    if (!current()) throw new Error("Archive register changed. Refresh and retry.");
    const offset = result?.rows.length ?? 0;
    const data = await rpc("convay_archive_register_query", { p_kind: kind, p_tenant_id: tenant, p_purpose: purpose,
      p_search: query.search.trim() || null, p_from: query.from || null, p_to: query.to || null,
      p_filters: query.filters, p_offset: offset, p_limit: 500 });
    if (!current()) throw new Error("Archive register changed. Refresh and retry.");
    if (!object(data) || data.kind !== kind || data.tenant_id !== tenant || !Array.isArray(data.rows) ||
      data.rows.some(r => !object(r) || typeof r.id !== "string" || !r.id ||
        Object.values(r).some(v => !["string", "number", "boolean"].includes(typeof v))) ||
      !Number.isSafeInteger(data.total) || Number(data.total) < 0 || Number(data.total) > 100000 ||
      typeof data.fingerprint !== "string" || !data.fingerprint || !object(data.options) ||
      !REGISTER_DIMENSIONS[kind].every(k => strings((data.options as Record<string, unknown>)[k]))) {
      throw new Error("Invalid or oversized archive register response.");
    }
    const page = data as unknown as RegisterResult;
    if (!result) result = { ...page, rows: [] };
    if (result.fingerprint !== page.fingerprint || result.total !== page.total || !page.rows.length && offset < page.total)
      throw new Error("Archive register changed while loading. Refresh and retry.");
    const seen = new Set(result.rows.map(r => r.id));
    for (const row of page.rows) {
      if (seen.has(row.id)) throw new Error("Archive register pagination changed. Refresh and retry.");
      seen.add(row.id);
    }
    result.rows.push(...page.rows);
    if (result.rows.length > result.total) throw new Error("Invalid archive register pagination.");
  } while (result.rows.length < result.total);
  return result;
}
export function withRegisterOptions(filters: FilterDef[], options?: Record<string, string[]>): FilterDef[] {
  return filters.map(f => f.type === "select" ? { ...f, options: ["All", ...(options?.[f.key] ?? []).filter(v => v.trim().toLowerCase() !== "all")] } : f);
}
