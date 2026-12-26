import { convayAuth } from "../../services/supabase/convayAuth";
import type { TableRow } from "../modulePageUtils";

export type WorkflowScope = { tenant_id: string | null; label: string };
export type HistoryCursor = { occurred_at: string; event_id: string };
export type HistoryQuery = { search: string; from: string; to: string };
export type WorkflowEvent = HistoryCursor & {
  actor_name: string; workflow_name: string; entity_type: string; entity_id: string;
  revision: string | null; action: string; step: string; reason: string | null; status: string | null;
};
export type HistoryPage = { tenant_id: string | null; events: WorkflowEvent[]; next_cursor: HistoryCursor | null };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const tenant = (v: unknown): v is string | null => v === null || (typeof v === "string" && uuid.test(v));
const nullableText = (v: unknown) => v === null || typeof v === "string";
const cursor = (v: unknown): v is HistoryCursor & Record<string, unknown> => object(v) && text(v.event_id) && v.event_id.length <= 200
  && text(v.occurred_at) && Number.isFinite(Date.parse(v.occurred_at));

async function rpc(name: string, body: Record<string, unknown>): Promise<unknown> {
  const response = await convayAuth.authenticatedRequest("/rest/v1/rpc/" + name, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(object(data) && text(data.message) ? data.message : "Workflow history is unavailable.");
  return data;
}

export async function workflowHistoryScopes(): Promise<WorkflowScope[]> {
  const data = await rpc("convay_workflow_history_scopes", {});
  const seen = new Set<string>();
  if (!Array.isArray(data) || data.some(s => {
    if (!object(s) || !tenant(s.tenant_id) || !text(s.label)) return true;
    const key = s.tenant_id ?? "legacy";
    if (seen.has(key)) return true;
    seen.add(key); return false;
  })) throw new Error("Invalid workflow workspace response.");
  return data as WorkflowScope[];
}

export async function workflowHistoryPage(scope: string | null, query: HistoryQuery,
  before: HistoryCursor | null = null): Promise<HistoryPage> {
  if (!tenant(scope) || (before !== null && !cursor(before)) || query.search.length > 200
    || (query.from && !/^\d{4}-\d{2}-\d{2}$/.test(query.from))
    || (query.to && !/^\d{4}-\d{2}-\d{2}$/.test(query.to))
    || (query.from && query.to && query.from > query.to)) throw new Error("Invalid workflow history filters.");
  const data = await rpc("convay_workflow_history_query", {
    p_tenant_id: scope, p_search: query.search.trim() || null, p_from: query.from || null, p_to: query.to || null,
    p_before: before?.occurred_at ?? null, p_before_id: before?.event_id ?? null, p_limit: 100,
  });
  const seen = new Set<string>();
  if (!object(data) || data.tenant_id !== scope || !Array.isArray(data.events)
    || (data.next_cursor !== null && !cursor(data.next_cursor)) || data.events.some(e => {
      if (!object(e) || !cursor(e) || !["actor_name", "workflow_name", "entity_type", "entity_id", "action", "step"]
        .every(k => text(e[k])) || !nullableText(e.revision) || !nullableText(e.reason) || !nullableText(e.status)) return true;
      if (seen.has(e.event_id)) return true;
      seen.add(e.event_id); return false;
    }) || (data.next_cursor !== null && !seen.has(data.next_cursor.event_id)))
    throw new Error("Invalid workflow history response.");
  return data as HistoryPage;
}

export function workflowEventRow(e: WorkflowEvent): TableRow {
  return { id: e.event_id, history_id: e.event_id, workflow_name: e.workflow_name, entity_type: e.entity_type,
    entity_id: e.entity_id, actor: e.actor_name, action_date: e.occurred_at, action: e.action,
    status: e.status ?? "Recorded", step: e.step, reason: e.reason ?? "No reason recorded", revision: e.revision ?? "—" };
}
