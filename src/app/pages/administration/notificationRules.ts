import { convayAuth } from "../../services/supabase/convayAuth";
import type { ReportScope } from "../archive-reports/scopedAnalytics";

export type NotificationRule = { id: string; name: string; trigger_event: string; channel: string;
  template_id: string; template_revision: number; version: number; active_revision: number | null;
  status: string; updated_at: string };
export type RuleTemplate = { id: string; name: string; channel: string; revision: number };
export type RuleHistory = { versions: { revision: number; name: string; template_id: string; template_revision: number; created_at: string }[];
  events: { action: string; revision: number; occurred_at: string }[];
  runs: { id: string; status: string; count: number; attempt: number; failure_code: string | null; updated_at: string }[] };
export type RuleAction = "list" | "templates" | "history" | "create" | "revise" | "activate" | "deactivate" | "archive" | "retry";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const rev = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) > 0;
const id = (v: unknown): v is string => str(v) && uuid.test(v);
async function rpc(name: string, body: Record<string, unknown>): Promise<unknown> {
  const response = await convayAuth.authenticatedRequest("/rest/v1/rpc/" + name, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(obj(data) && str(data.message) ? data.message : "Notification rules are unavailable.");
  return data;
}
export async function notificationRuleScopes(): Promise<ReportScope[]> {
  const data = await rpc("convay_notification_rule_scopes", {}), seen = new Set<string>();
  if (!Array.isArray(data) || data.some(s => {
    if (!obj(s) || !(s.tenant_id === null || id(s.tenant_id)) || !str(s.label)) return true;
    const key = s.tenant_id ?? "legacy"; if (seen.has(key)) return true; seen.add(key); return false;
  })) throw new Error("Invalid notification workspace response.");
  return data as ReportScope[];
}
export async function ruleRequest(scope: string | null, action: RuleAction,
  payload: Record<string, unknown> = {}): Promise<unknown> {
  if (scope !== null && !id(scope)) throw new Error("Invalid notification workspace.");
  return rpc("convay_notification_rule_manage", { p_action: action, p_tenant_id: scope, p_payload: payload });
}
export async function listNotificationRules(scope: string | null): Promise<NotificationRule[]> {
  const data = await ruleRequest(scope, "list");
  if (!Array.isArray(data) || data.some(r => !obj(r) || !id(r.id) || !id(r.template_id) || !rev(r.version)
    || !rev(r.template_revision) || !(r.active_revision === null || rev(r.active_revision))
    || !["name", "trigger_event", "channel", "status", "updated_at"].every(k => str(r[k]))))
    throw new Error("Invalid notification rule response.");
  return data as NotificationRule[];
}
export async function listRuleTemplates(scope: string | null): Promise<RuleTemplate[]> {
  const data = await ruleRequest(scope, "templates");
  if (!Array.isArray(data) || data.some(r => !obj(r) || !id(r.id) || !rev(r.revision) || !str(r.name)
    || !["System Notification", "Portal Alert"].includes(String(r.channel))))
    throw new Error("Invalid in-app template response.");
  return data as RuleTemplate[];
}
export async function notificationRuleHistory(scope: string | null, ruleId: string): Promise<RuleHistory> {
  if (!id(ruleId)) throw new Error("Invalid rule identity.");
  const data = await ruleRequest(scope, "history", { id: ruleId });
  if (!obj(data) || !Array.isArray(data.versions) || !Array.isArray(data.events) || !Array.isArray(data.runs)
    || data.versions.some(v => !obj(v) || !rev(v.revision) || !id(v.template_id) || !rev(v.template_revision) || !str(v.name) || !str(v.created_at))
    || data.events.some(v => !obj(v) || !rev(v.revision) || !str(v.action) || !str(v.occurred_at))
    || data.runs.some(v => !obj(v) || !id(v.id) || !rev(v.attempt) || !Number.isSafeInteger(v.count)
      || Number(v.count) < 0 || !["processing", "delivered", "failed"].includes(String(v.status))
      || !(v.failure_code === null || typeof v.failure_code === "string") || !str(v.updated_at)))
    throw new Error("Invalid notification rule history.");
  return data as RuleHistory;
}
export async function writeNotificationRule(scope: string | null,
  action: Exclude<RuleAction, "list" | "templates" | "history">, payload: Record<string, unknown>): Promise<void> {
  const data = await ruleRequest(scope, action, payload);
  if (!obj(data) || !id(data.id) || (action !== "retry" && !rev(data.revision))
    || (action === "retry" && (data.id !== payload.run_id || !["delivered", "failed"].includes(String(data.status)))))
    throw new Error("The server did not confirm the rule change. Retry the same request.");
}
