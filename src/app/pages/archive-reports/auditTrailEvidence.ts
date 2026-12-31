import { convayAuth } from "../../services/supabase/convayAuth";
import type { TableRow } from "../modulePageUtils";

export type AuditScope = { tenant_id: string | null; label: string };
export type AuditCursor = { occurred_at: string; event_id: string };
export type AuditEvent = AuditCursor & {
  actor_id: string | null;
  actor_name: string | null;
  action: string;
  entity_type: string;
  entity_id: string;
  revision: string | null;
  details?: Record<string, unknown> | null;
};
export type AuditQuery = { search: string; from: string; to: string };
export type AuditPurpose = "read" | "export" | "print";
export const EMPTY_AUDIT_QUERY: AuditQuery = { search: "", from: "", to: "" };
export type AuditPage = {
  tenant_id: string | null;
  events: AuditEvent[];
  next_cursor: AuditCursor | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const tenant = (v: unknown): v is string | null => v === null || (typeof v === "string" && UUID.test(v));
const cursor = (v: unknown): v is AuditCursor =>
  object(v) && text(v.event_id) && v.event_id.length <= 200
  && text(v.occurred_at) && Number.isFinite(Date.parse(v.occurred_at));

async function rpc(name: string, body: Record<string, unknown>): Promise<unknown> {
  const response = await convayAuth.authenticatedRequest("/rest/v1/rpc/" + name, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(object(payload) && text(payload.message) ? payload.message : "Audit records could not be loaded");
  }
  return payload;
}

export async function listAuditScopes(): Promise<AuditScope[]> {
  const result = await rpc("convay_audit_scopes", {});
  const ids = new Set<string>();
  if (!Array.isArray(result) || result.some(s => {
    if (!object(s) || !tenant(s.tenant_id) || !text(s.label)) return true;
    const id = s.tenant_id ?? "legacy";
    if (ids.has(id)) return true;
    ids.add(id);
    return false;
  })) throw new Error("Invalid audit workspace response");
  return result as AuditScope[];
}

export async function readAuditPage(tenantId: string | null, before: AuditCursor | null = null,
  query: AuditQuery = EMPTY_AUDIT_QUERY, purpose: AuditPurpose = "read"): Promise<AuditPage> {
  if (!tenant(tenantId) || (before !== null && !cursor(before))) throw new Error("Invalid audit scope or cursor");
  if (query.search.length > 200 || (query.from && !/^\d{4}-\d{2}-\d{2}$/.test(query.from))
    || (query.to && !/^\d{4}-\d{2}-\d{2}$/.test(query.to))
    || (query.from && query.to && query.from > query.to)) throw new Error("Invalid audit search or date range");
  const result = await rpc("convay_audit_query_details", {
    p_tenant_id: tenantId, p_search: query.search.trim() || null,
    p_from: query.from || null, p_to: query.to || null, p_purpose: purpose,
    p_before: before?.occurred_at ?? null, p_before_id: before?.event_id ?? null,
    p_limit: purpose === "read" ? 100 : 200,
  });
  const ids = new Set<string>();
  if (!object(result) || result.tenant_id !== tenantId || !Array.isArray(result.events)
    || (result.next_cursor !== null && !cursor(result.next_cursor))
    || result.events.some((e: unknown) => {
      if (!object(e) || !text(e.action) || !text(e.entity_type) || !text(e.entity_id)
        || !(e.actor_id === null || (typeof e.actor_id === "string" && UUID.test(e.actor_id)))
        || !(e.actor_name === null || typeof e.actor_name === "string")
        || !(e.revision === null || typeof e.revision === "string")
        || !(e.details === undefined || e.details === null || object(e.details)) || !cursor(e)) return true;
      if (ids.has(e.event_id)) return true;
      ids.add(e.event_id);
      return false;
    })) throw new Error("Invalid audit event response");
  return result as AuditPage;
}

export function auditEventRow(event: AuditEvent): TableRow {
  return {
    id: event.event_id, audit_id: event.event_id, timestamp: event.occurred_at, date: event.occurred_at,
    actor_name: event.actor_name || event.actor_id || "Unavailable",
    action: event.action === "INSERT" ? "Created" : event.action === "UPDATE" ? "Updated"
      : event.action === "DELETE" ? "Deleted" : event.action.replace(/_/g, " "),
    entity_type: event.entity_type, entity_id: event.entity_id, status: "Recorded",
    details: event.details && Object.keys(event.details).length
      ? JSON.stringify(event.details)
      : event.revision ? "Revision " + event.revision : "Event metadata",
  };
}
