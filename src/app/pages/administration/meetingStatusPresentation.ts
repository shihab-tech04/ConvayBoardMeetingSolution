import { convayAuth } from "../../services/supabase/convayAuth";

export type StatusTone = "success" | "warning" | "error" | "secondary" | "neutral";
export type StatusPresentation = { status_key: string; label_en: string; label_bn: string | null; tone: StatusTone };
export type StatusSetting = Omit<StatusPresentation, "label_en" | "tone"> & {
  label_en: string | null; tone: StatusTone | null; enabled: boolean; revision: number;
  default_label: string; default_tone: StatusTone;
};
const tones: readonly string[] = ["success", "warning", "error", "secondary", "neutral"];
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
async function rpc(name: string, args: Record<string, unknown>): Promise<unknown> {
  const r = await convayAuth.authenticatedRequest("/rest/v1/rpc/" + name, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(args),
  });
  const data: unknown = await r.json();
  if (!r.ok) throw new Error(object(data) && typeof data.message === "string" ? data.message : "Status settings are unavailable.");
  return data;
}
function validPresentation(s: unknown): s is StatusPresentation {
  return object(s) && typeof s.status_key === "string" && typeof s.label_en === "string"
    && (s.label_bn === null || typeof s.label_bn === "string") && typeof s.tone === "string" && tones.includes(s.tone);
}
export async function readStatusPresentations(tenant: string | null): Promise<StatusPresentation[]> {
  const data = await rpc("convay_meeting_status_presentations", { p_tenant: tenant });
  if (!object(data) || data.tenant_id !== tenant || !Array.isArray(data.statuses)
    || !data.statuses.every(validPresentation)) throw new Error("Invalid status presentation response.");
  return data.statuses;
}
export async function readStatusSettings(tenant: string | null): Promise<StatusSetting[]> {
  const data = await rpc("convay_meeting_status_admin_read", { p_tenant: tenant });
  if (!object(data) || data.tenant_id !== tenant || !Array.isArray(data.statuses)
    || !data.statuses.every(s => object(s) && typeof s.status_key === "string"
      && typeof s.default_label === "string" && tones.includes(String(s.default_tone))
      && typeof s.enabled === "boolean" && Number.isSafeInteger(s.revision)
      && (!s.enabled || validPresentation(s)))) throw new Error("Invalid status configuration response.");
  return data.statuses as StatusSetting[];
}
export type StatusIntent = {
  tenant: string | null; key: string; revision: number; requestId: string;
  enabled: boolean; labelEn: string; labelBn: string; tone: StatusTone;
};
export async function saveStatusSetting(i: StatusIntent): Promise<StatusSetting[]> {
  const en = i.enabled ? i.labelEn.trim() : null, bn = i.enabled ? i.labelBn.trim() || null : null;
  if (!i.key || !Number.isSafeInteger(i.revision) || i.revision < 0
    || (i.enabled && (!en || en.length > 80 || (bn?.length ?? 0) > 80 || !tones.includes(i.tone))))
    throw new Error("Enter a valid status label and color.");
  const receipt = await rpc("convay_meeting_status_configure", {
    p_tenant: i.tenant, p_status_key: i.key, p_expected_revision: i.revision, p_request_id: i.requestId,
    p_enabled: i.enabled, p_label_en: en, p_label_bn: bn, p_tone: i.enabled ? i.tone : null,
  });
  if (!object(receipt) || receipt.tenant_id !== i.tenant || receipt.status_key !== i.key
    || receipt.revision !== i.revision + 1 || receipt.request_id !== i.requestId
    || receipt.enabled !== i.enabled || receipt.label_en !== en || receipt.label_bn !== bn
    || receipt.tone !== (i.enabled ? i.tone : null)) throw new Error("Status save was not confirmed.");
  const settings = await readStatusSettings(i.tenant), saved = settings.find(s => s.status_key === i.key);
  if (!saved || saved.revision !== receipt.revision || saved.enabled !== i.enabled
    || saved.label_en !== en || saved.label_bn !== bn || saved.tone !== (i.enabled ? i.tone : null))
    throw new Error("Status configuration changed before readback. Reload and retry.");
  return settings;
}
