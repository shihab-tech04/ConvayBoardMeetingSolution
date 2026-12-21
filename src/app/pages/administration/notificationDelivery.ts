import { convayAuth } from "../../services/supabase/convayAuth";

export type DeliveryFilters = { search: string; from: string; to: string };
export type DeliveryCursor = { event_id: string; occurred_at: string };
export type DeliveryEvent = DeliveryCursor & { source: string; rule_name: string; recipient: string | null;
  status: string; attempt: number | null; retry_run_id: string | null };
export type DeliveryPage = { tenant_id: string | null; items: DeliveryEvent[]; next_cursor: DeliveryCursor | null };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const eventId = /^(rule|invitation):[0-9a-f:-]+$/;
const sources = ["In-app rule", "Meeting invitation", "Meeting reminder"];
const statuses = ["queued", "dispatching", "sent", "delivered", "failed", "unknown", "cancelled"];
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const validCursor = (v: unknown): v is DeliveryCursor => object(v) && typeof v.event_id === "string"
  && v.event_id.length <= 100 && eventId.test(v.event_id) && typeof v.occurred_at === "string"
  && Number.isFinite(Date.parse(v.occurred_at));
const validEvent = (v: unknown): v is DeliveryEvent => {
  if (!object(v) || !validCursor(v)) return false;
  const r = v as unknown as Record<string, unknown>;
  return sources.includes(String(r.source)) && typeof r.rule_name === "string" && r.rule_name.length > 0
    && (r.recipient === null || typeof r.recipient === "string") && statuses.includes(String(r.status))
    && (r.attempt === null || (Number.isSafeInteger(r.attempt) && Number(r.attempt) > 0))
    && (r.retry_run_id === null || (typeof r.retry_run_id === "string" && uuid.test(r.retry_run_id)
      && r.source === "In-app rule" && r.status === "failed"));
};
export class DeliveryRpcError extends Error {
  constructor(message: string, readonly code?: string) { super(message); }
}
function params(tenant: string | null, f: DeliveryFilters) {
  if ((tenant !== null && !uuid.test(tenant)) || f.search.length > 200
    || (f.from && !/^\d{4}-\d{2}-\d{2}$/.test(f.from)) || (f.to && !/^\d{4}-\d{2}-\d{2}$/.test(f.to))
    || (f.from && f.to && f.from > f.to)) throw new Error("Invalid delivery filters.");
  return { p_tenant: tenant, p_search: f.search.trim() || null, p_from: f.from || null, p_to: f.to || null };
}
async function rpc(name: string, body: Record<string, unknown>): Promise<unknown> {
  const response = await convayAuth.authenticatedRequest("/rest/v1/rpc/" + name, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new DeliveryRpcError(
    object(data) && typeof data.message === "string" ? data.message : "Delivery logs are unavailable.",
    object(data) && typeof data.code === "string" ? data.code : undefined);
  return data;
}
function itemsValid(items: unknown): items is DeliveryEvent[] {
  return Array.isArray(items) && items.every(validEvent) && new Set(items.map(v => v.event_id)).size === items.length;
}
export async function deliveryPage(tenant: string | null, filters: DeliveryFilters,
  cursor: DeliveryCursor | null = null): Promise<DeliveryPage> {
  if (cursor !== null && !validCursor(cursor)) throw new Error("Invalid delivery cursor.");
  const data = await rpc("convay_notification_delivery_log", { ...params(tenant, filters),
    p_before: cursor?.occurred_at ?? null, p_before_id: cursor?.event_id ?? null });
  if (!object(data) || data.tenant_id !== tenant || !itemsValid(data.items) || data.items.length > 100
    || (data.next_cursor !== null && (!validCursor(data.next_cursor)
      || !data.items.some(e => e.event_id === (data.next_cursor as DeliveryCursor).event_id))))
    throw new Error("Invalid delivery log response.");
  return data as DeliveryPage;
}
export async function exportDelivery(tenant: string | null, filters: DeliveryFilters, requestId: string): Promise<DeliveryEvent[]> {
  if (!uuid.test(requestId)) throw new Error("Invalid export request.");
  const data = await rpc("convay_notification_delivery_export", { ...params(tenant, filters), p_request: requestId });
  if (!object(data) || data.tenant_id !== tenant || data.request_id !== requestId
    || !itemsValid(data.items) || data.items.length > 1000) throw new Error("Invalid delivery export response.");
  return data.items;
}
export function deliveryCsv(items: DeliveryEvent[]): string {
  const cell = (v: unknown) => {
    let s = v == null ? "" : String(v);
    if (/^[\s]*[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  };
  return [["Event ID", "Date and time", "Source", "Rule", "Recipient", "Status", "Attempt"],
    ...items.map(e => [e.event_id, e.occurred_at, e.source, e.rule_name, e.recipient, e.status, e.attempt])]
    .map(row => row.map(cell).join(",")).join("\r\n");
}
