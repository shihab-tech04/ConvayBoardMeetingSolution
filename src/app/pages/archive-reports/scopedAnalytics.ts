import { convayAuth } from "../../services/supabase/convayAuth";
import type { TableRow } from "../modulePageUtils";

export const REPORT_PERMISSIONS = {
  meeting_performance: "rep_meeting", participation: "rep_attendance", governance: "rep_governance",
  decisions_actions: "rep_decisions", financial_resource_impact: "rep_meeting",
} as const;
export type ReportId = keyof typeof REPORT_PERMISSIONS;
export type ReportPurpose = "read" | "export" | "print";
export type ReportScope = { tenant_id: string | null; label: string };
export type ReportQuery = { search: string; from: string; to: string; body: string; dimensions: Record<string, string>; today: string };
export type ReportResult = {
  report: ReportId; tenant_id: string | null; rows: TableRow[]; total: number; fingerprint: string;
  options: { bodies: string[]; statuses: string[]; dimensions: Record<string, string[]> };
  metrics: Record<string, number>;
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const scopeId = (v: unknown): v is string | null => v === null || typeof v === "string" && uuid.test(v);
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === "string");

async function rpc(name: string, body: Record<string, unknown>) {
  const response = await convayAuth.authenticatedRequest("/rest/v1/rpc/" + name, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(object(payload) && typeof payload.message === "string" ? payload.message : "Report could not be loaded");
  return payload;
}

export async function listReportScopes(report: ReportId): Promise<ReportScope[]> {
  const data = await rpc("convay_report_scopes", { p_report: report });
  const ids = new Set<string>();
  if (!Array.isArray(data) || data.some(s => {
    if (!object(s) || !scopeId(s.tenant_id) || typeof s.label !== "string" || !s.label) return true;
    const key = s.tenant_id ?? "legacy";
    if (ids.has(key)) return true;
    ids.add(key); return false;
  })) throw new Error("Invalid report workspace response");
  return data as ReportScope[];
}

/** Read every authorized page and reject changes during pagination. */
export async function collectScopedReport(report: ReportId, tenant: string | null, query: ReportQuery,
  purpose: ReportPurpose, current: () => boolean): Promise<ReportResult> {
  if (!scopeId(tenant) || query.search.length > 200 || (query.from && query.to && query.from > query.to)) {
    throw new Error("Invalid report scope or filters");
  }
  let result: ReportResult | null = null;
  do {
    if (!current()) throw new Error("Report workspace or filters changed. Please retry.");
    const offset = result?.rows.length ?? 0;
    const data = await rpc("convay_report_query", {
      p_report: report, p_tenant_id: tenant, p_purpose: purpose, p_search: query.search.trim() || null,
      p_from: query.from || null, p_to: query.to || null, p_body: query.body || null, p_status: null,
      p_today: query.today, p_offset: offset, p_limit: 500, p_filters: query.dimensions,
    });
    if (!current()) throw new Error("Report workspace or filters changed. Please retry.");
    const metrics = object(data) && object(data.metrics) ? data.metrics : null;
    if (!object(data) || data.report !== report || data.tenant_id !== tenant || !Array.isArray(data.rows)
      || data.rows.some(r => !object(r) || typeof r.id !== "string" || !r.id)
      || !Number.isSafeInteger(data.total) || Number(data.total) < 0 || Number(data.total) > 100000
      || typeof data.fingerprint !== "string" || !data.fingerprint
      || !object(data.options) || !strings(data.options.bodies) || !strings(data.options.statuses)
      || !object(data.options.dimensions) || !Object.values(data.options.dimensions).every(strings)
      || !metrics || !["completed", "scheduled", "cancelled", "quorum_met", "active", "implemented", "in_person", "virtual",
        "participants", "unknown_participation", "meetings_held", "resolutions_passed", "actions", "overdue"].every(k => typeof metrics[k] === "number" && Number.isFinite(metrics[k]))) {
      throw new Error("Invalid or oversized report response. Narrow the filters and retry.");
    }
    const page = data as unknown as ReportResult;
    if (!result) result = { ...page, rows: [] };
    if (result.fingerprint !== page.fingerprint || result.total !== page.total || (page.rows.length === 0 && offset < page.total)) {
      throw new Error("Report changed while loading. Refresh and retry.");
    }
    const seen = new Set(result.rows.map(r => r.id));
    for (const row of page.rows) {
      if (seen.has(row.id)) throw new Error("Report pagination changed. Refresh and retry.");
      seen.add(row.id);
    }
    result.rows.push(...page.rows);
    if (result.rows.length > result.total) throw new Error("Invalid report pagination");
  } while (result.rows.length < result.total);
  return result;
}
