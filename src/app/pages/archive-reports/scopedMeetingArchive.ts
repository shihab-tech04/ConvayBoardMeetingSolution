import { convayAuth } from "../../services/supabase/convayAuth";
import type { TableRow } from "../modulePageUtils";
import type { ReportPurpose, ReportScope } from "./scopedAnalytics";

export const ARCHIVE_MEETING_DIMENSIONS = ["meeting_type", "committee", "meeting_year"] as const;
export type MeetingArchiveQuery = { search: string; from: string; to: string; filters: Record<string, string> };
export type MeetingArchiveResult = { tenant_id: string | null; rows: TableRow[]; total: number; fingerprint: string;
  options: Record<string, string[]>; metrics: { awaiting: number; completed: number; minutes_approved: number } };
const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const scopeId = (v: unknown): v is string | null => v === null || typeof v === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
async function rpc(name: string, body: Record<string, unknown>) {
  const response = await convayAuth.authenticatedRequest("/rest/v1/rpc/" + name, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(object(data) && typeof data.message === "string" ? data.message : "Meeting archive unavailable.");
  return data;
}
export async function meetingArchiveScopes(): Promise<ReportScope[]> {
  const data = await rpc("convay_meeting_archive_scopes", {}), seen = new Set<string>();
  if (!Array.isArray(data) || data.some(s => {
    if (!object(s) || !scopeId(s.tenant_id) || typeof s.label !== "string" || !s.label) return true;
    const key = s.tenant_id ?? "legacy"; if (seen.has(key)) return true; seen.add(key); return false;
  })) throw new Error("Invalid meeting archive workspace response.");
  return data as ReportScope[];
}
export async function collectMeetingArchive(tenant: string | null, query: MeetingArchiveQuery, purpose: ReportPurpose,
  current: () => boolean): Promise<MeetingArchiveResult> {
  if (!scopeId(tenant) || query.search.length > 200 || query.from && query.to && query.from > query.to)
    throw new Error("Invalid meeting archive filters.");
  let result: MeetingArchiveResult | null = null;
  do {
    if (!current()) throw new Error("Meeting archive changed. Refresh and retry.");
    const offset = result?.rows.length ?? 0;
    const data = await rpc("convay_meeting_archive_query", {
      p_tenant_id: tenant, p_purpose: purpose, p_search: query.search.trim() || null, p_from: query.from || null,
      p_to: query.to || null, p_filters: query.filters, p_offset: offset, p_limit: 500,
    });
    if (!current()) throw new Error("Meeting archive changed. Refresh and retry.");
    if (!object(data) || data.tenant_id !== tenant || !Array.isArray(data.rows) ||
      data.rows.some(r => !object(r) || typeof r.id !== "string" || !r.id ||
        Object.values(r).some(v => v !== null && !["string", "number", "boolean"].includes(typeof v))) ||
      !Number.isSafeInteger(data.total) || Number(data.total) < 0 || Number(data.total) > 100000 ||
      typeof data.fingerprint !== "string" || !data.fingerprint || !object(data.options) ||
      !ARCHIVE_MEETING_DIMENSIONS.every(k => Array.isArray((data.options as Record<string, unknown>)[k]) &&
        ((data.options as Record<string, unknown>)[k] as unknown[]).every(v => typeof v === "string")) ||
      !object(data.metrics) || !["awaiting", "completed", "minutes_approved"].every(k =>
        typeof (data.metrics as Record<string, unknown>)[k] === "number" && Number.isFinite((data.metrics as Record<string, unknown>)[k])))
      throw new Error("Invalid or oversized meeting archive response.");
    const page = data as unknown as MeetingArchiveResult;
    if (!result) result = { ...page, rows: [] };
    if (result.fingerprint !== page.fingerprint || result.total !== page.total || !page.rows.length && offset < page.total)
      throw new Error("Meeting archive changed while loading. Refresh and retry.");
    const seen = new Set(result.rows.map(r => r.id));
    for (const row of page.rows) {
      if (seen.has(row.id)) throw new Error("Meeting archive pagination changed. Refresh and retry.");
      seen.add(row.id);
    }
    result.rows.push(...page.rows);
    if (result.rows.length > result.total) throw new Error("Invalid meeting archive pagination.");
  } while (result.rows.length < result.total);
  return result;
}
