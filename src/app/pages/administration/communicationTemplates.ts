import { convayAuth } from "../../services/supabase/convayAuth";
import type { ReportScope } from "../archive-reports/scopedAnalytics";

export type TemplateSurface = "templates" | "notifications";
export const TEMPLATE_CHANNELS = ["Email", "SMS", "System Notification", "Portal Alert"] as const;
export const TEMPLATE_EVENTS = ["Meeting Scheduled", "RSVP Pending", "Agenda Published", "Board Pack Released",
  "Minutes Distributed", "Action Due Soon", "Meeting Cancelled", "Approval Requested", "Resolution Published"] as const;
export const TEMPLATE_LANGUAGES = ["English", "Bengali", "Both"] as const;
export const TEMPLATE_VARIABLES = ["meeting_title", "meeting_date", "start_time", "time_zone", "meeting_id", "recipient_name"] as const;
export type TemplateRow = {
  id: string; template_id: string; template_name: string; channel: string; trigger_event: string; language: string;
  version: number; active_revision: number | null; status: string; subject: string; body: string;
  created_by: string; created_at: string; updated_at: string;
};
export type TemplateVersion = { revision: number; name: string; created_at: string };
export type TemplateContent = { id: string; revision: number; current_revision: number; active_revision: number | null;
  archived: boolean; channel: string; trigger_event: string; language: string; name: string; subject: string; body: string };
export type TemplateAction = "list" | "read" | "history" | "preview" | "create" | "revise" | "activate" | "deactivate" | "archive" | "test";
const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const strings = (o: Record<string, unknown>, keys: string[]) => keys.every(k => typeof o[k] === "string");
const revision = (v: unknown) => Number.isSafeInteger(v) && Number(v) > 0;

async function rpc(name: string, body: Record<string, unknown>) {
  const response = await convayAuth.authenticatedRequest("/rest/v1/rpc/" + name, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(object(data) && typeof data.message === "string" ? data.message : "Communication templates are unavailable.");
  return data;
}
export async function templateScopes(surface: TemplateSurface): Promise<ReportScope[]> {
  const data = await rpc("convay_communication_template_scopes", { p_surface: surface });
  const seen = new Set<string>();
  if (!Array.isArray(data) || data.some(s => {
    if (!object(s) || !(s.tenant_id === null || typeof s.tenant_id === "string" && uuid.test(s.tenant_id))
      || typeof s.label !== "string" || !s.label) return true;
    const key = s.tenant_id ?? "legacy";
    if (seen.has(key)) return true;
    seen.add(key); return false;
  })) throw new Error("Invalid template workspace response.");
  return data as ReportScope[];
}
export async function templateRequest(surface: TemplateSurface, tenant: string | null, action: TemplateAction,
  payload: Record<string, unknown> = {}): Promise<unknown> {
  if (tenant !== null && !uuid.test(tenant)) throw new Error("Invalid template workspace.");
  return rpc("convay_communication_template_manage", { p_action: action, p_tenant_id: tenant, p_payload: { ...payload, surface } });
}
export async function listTemplates(surface: TemplateSurface, tenant: string | null): Promise<TemplateRow[]> {
  const data = await templateRequest(surface, tenant, "list");
  if (!object(data) || !Array.isArray(data.templates) || data.templates.some(r => !object(r)
    || !strings(r, ["id", "template_id", "template_name", "channel", "trigger_event", "language", "status",
      "subject", "body", "created_by", "created_at", "updated_at"]) || !uuid.test(String(r.id))
    || !revision(r.version) || !(r.active_revision === null || revision(r.active_revision)))) throw new Error("Invalid template list.");
  return data.templates as TemplateRow[];
}
export async function templateContent(surface: TemplateSurface, tenant: string | null, id: string, version?: number): Promise<TemplateContent> {
  const data = await templateRequest(surface, tenant, "read", { id, ...(version ? { revision: version } : {}) });
  if (!object(data) || !strings(data, ["id", "channel", "trigger_event", "language", "name", "subject", "body"])
    || data.id !== id || !revision(data.revision) || !revision(data.current_revision) || typeof data.archived !== "boolean"
    || !(data.active_revision === null || revision(data.active_revision))) throw new Error("Invalid template version.");
  return data as TemplateContent;
}
export async function templateHistory(surface: TemplateSurface, tenant: string | null, id: string): Promise<TemplateVersion[]> {
  const data = await templateRequest(surface, tenant, "history", { id });
  if (!object(data) || !Array.isArray(data.versions) || data.versions.some(v => !object(v) || !revision(v.revision)
    || !strings(v, ["name", "created_at"]))) throw new Error("Invalid template history.");
  return data.versions as TemplateVersion[];
}
export async function previewTemplate(surface: TemplateSurface, tenant: string | null, id: string, version: number,
  values: Record<string, string>): Promise<{ subject: string; body: string }> {
  const data = await templateRequest(surface, tenant, "preview", { id, revision: version, values });
  if (!object(data) || !strings(data, ["subject", "body"]) || data.revision !== version) throw new Error("Invalid template preview.");
  return { subject: String(data.subject), body: String(data.body) };
}
export async function writeTemplate(surface: TemplateSurface, tenant: string | null, action: Exclude<TemplateAction, "list" | "read" | "history" | "preview">,
  payload: Record<string, unknown>): Promise<{ id: string; revision: number }> {
  const data = await templateRequest(surface, tenant, action, payload);
  if (!object(data) || typeof data.id !== "string" || !uuid.test(data.id) || !revision(data.revision)
    || payload.id && data.id !== payload.id) throw new Error("The server did not confirm the template change. Retry the same request.");
  return { id: data.id, revision: Number(data.revision) };
}
const ALLOWED_TEMPLATE_VARS = new Set<string>(TEMPLATE_VARIABLES);

function validateCommunicationText(text: string, label: string): string | null {
  const unknown = new Set<string>();
  for (const match of text.matchAll(/\{\{([a-z_]+)\}\}/g)) {
    const token = match[1];
    if (!ALLOWED_TEMPLATE_VARS.has(token)) {
      unknown.add(token);
    }
  }
  if (unknown.size > 0) {
    return `${label} contains unsupported template variable(s): ${Array.from(unknown).join(", ")}. Allowed variables: ${TEMPLATE_VARIABLES.map(v => `{{${v}}}`).join(", ")}.`;
  }
  const remainder = text.replace(/\{\{[a-z_]+\}\}/g, "");
  if (/[{}]/.test(remainder)) {
    return `${label} contains invalid template variable syntax. Use exact tokens: ${TEMPLATE_VARIABLES.map(v => `{{${v}}}`).join(", ")}.`;
  }
  return null;
}

export function validateCommunicationTemplateForm(form: {
  name: string;
  subject: string;
  body: string;
}): string | null {
  const name = form.name.trim();
  if (!name) return "Enter a template name.";
  if (name.length < 3 || name.length > 160) return "Template name must be between 3 and 160 characters.";

  const subject = form.subject.trim();
  if (!subject) return "Enter a subject.";
  if (subject.length > 180) return "Subject must be 180 characters or fewer.";
  if (/[\r\n]/.test(subject)) return "Subject must be a single line.";
  const subjectError = validateCommunicationText(subject, "Subject");
  if (subjectError) return subjectError;

  if (!form.body.trim()) return "Enter a message body.";
  if (form.body.length > 4000) return "Message body must be 4,000 characters or fewer.";
  const bodyError = validateCommunicationText(form.body, "Message body");
  if (bodyError) return bodyError;

  return null;
}

