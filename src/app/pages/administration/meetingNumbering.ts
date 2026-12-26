import { convayAuth } from "../../services/supabase/convayAuth";

export type NumberingScope = { tenant_id: string | null; label: string };
export type MeetingNumbering = {
  tenant_id: string | null;
  configured: boolean;
  revision: number;
  prefix?: string;
  minimum_digits?: number;
  next_value?: number;
};
export type NumberingIntent = {
  tenant: string | null;
  expectedRevision: number;
  requestId: string;
  prefix: string;
  minimumDigits: number;
  nextValue: number;
};

const record = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

async function rpc(name: string, body: Record<string, unknown>): Promise<unknown> {
  const response = await convayAuth.authenticatedRequest("/rest/v1/rpc/" + name, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data: unknown = await response.json();
  if (!response.ok) throw new Error(record(data) && typeof data.message === "string"
    ? data.message : "Meeting numbering is unavailable.");
  return data;
}

export function validateNumberingIntent(intent: NumberingIntent): void {
  if (!/^[A-Z][A-Z0-9_-]{0,19}$/.test(intent.prefix))
    throw new Error("Enter an uppercase prefix of 1–20 letters, numbers, hyphens or underscores.");
  if (!Number.isSafeInteger(intent.minimumDigits) || intent.minimumDigits < 1 || intent.minimumDigits > 12
    || !Number.isSafeInteger(intent.nextValue) || intent.nextValue < 1 || intent.nextValue > 999999999999
    || !Number.isSafeInteger(intent.expectedRevision) || intent.expectedRevision < 0)
    throw new Error("Enter a valid digit count and next sequence.");
}

export async function listNumberingScopes(): Promise<NumberingScope[]> {
  const data = await rpc("convay_meeting_numbering_scopes", {});
  if (!Array.isArray(data) || data.some(s => !record(s) || typeof s.label !== "string"
    || (s.tenant_id !== null && typeof s.tenant_id !== "string")))
    throw new Error("Invalid numbering workspace response.");
  return data as NumberingScope[];
}

export async function readMeetingNumbering(tenant: string | null): Promise<MeetingNumbering> {
  const data = await rpc("convay_meeting_numbering_read", { p_tenant: tenant });
  if (!record(data) || data.tenant_id !== tenant || typeof data.configured !== "boolean"
    || !Number.isSafeInteger(data.revision) || (data.configured && (
      typeof data.prefix !== "string" || !Number.isSafeInteger(data.minimum_digits)
      || !Number.isSafeInteger(data.next_value))))
    throw new Error("Invalid numbering configuration response.");
  return data as MeetingNumbering;
}

export async function saveMeetingNumbering(intent: NumberingIntent): Promise<MeetingNumbering> {
  validateNumberingIntent(intent);
  // Retry uses the same request ID and exact payload after an ambiguous response.
  const receipt = await rpc("convay_meeting_numbering_configure", {
    p_tenant: intent.tenant, p_expected_revision: intent.expectedRevision, p_request_id: intent.requestId,
    p_prefix: intent.prefix, p_minimum_digits: intent.minimumDigits, p_next_value: intent.nextValue,
  });
  if (!record(receipt) || receipt.tenant_id !== intent.tenant || receipt.request_id !== intent.requestId
    || receipt.revision !== intent.expectedRevision + 1 || receipt.prefix !== intent.prefix
    || receipt.minimum_digits !== intent.minimumDigits || receipt.next_value !== intent.nextValue)
    throw new Error("Numbering save was not confirmed. Retry the same request.");
  const saved = await readMeetingNumbering(intent.tenant);
  if (!saved.configured || saved.revision !== receipt.revision || saved.prefix !== intent.prefix
    || saved.minimum_digits !== intent.minimumDigits || (saved.next_value ?? 0) < intent.nextValue)
    throw new Error("Numbering changed before it could be verified. Reload the configuration.");
  return saved;
}
