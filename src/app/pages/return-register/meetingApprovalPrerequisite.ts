import { registryTenantFilter, type RegistryTenant } from "../../services/supabase/registryScope";

function requiresSignoff(value: unknown): boolean {
  return (
    value === true ||
    (typeof value === "string" && ["true", "yes"].includes(value.trim().toLowerCase()))
  );
}

/** Direct wizard scheduling is not an approval transition. Keep configured
 * sign-off meetings in the draft/approval workflow until the server approves them. */
export function meetingApprovalSchedulingBlocker(
  values: Record<string, unknown>,
  persistedDraft?: Record<string, unknown>,
): string | undefined {
  // A resumed draft must not bypass its saved approval configuration by
  // omitting or toggling a form field during the scheduling request.
  if (requiresSignoff(persistedDraft?.require_pre_schedule_signoff)) {
    return "The saved draft requires approval. Submit it for approval from Meeting Details, or explicitly save any permitted configuration change before scheduling.";
  }
  if (requiresSignoff(values.require_pre_schedule_signoff)) {
    return "Pre-schedule approval is required. Save the meeting as a draft, then submit it for approval from Meeting Details.";
  }
  return undefined;
}

/** The classic workflow has five steps. Configured templates use their saved
 * definition, not a fixed index. An invalid snapshot cannot authorize submission. */
export function isMeetingApprovalReviewReached(record: Record<string, unknown>): boolean {
  const raw = record.draft_current_step;
  const savedStep =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && /^\d+$/.test(raw.trim())
        ? Number(raw.trim())
        : NaN;
  if (!Number.isSafeInteger(savedStep) || savedStep < 0) return false;

  const snapshot = record.template_snapshot_json;
  if (snapshot === undefined || snapshot === null || snapshot === "") {
    // A dynamic meeting without its snapshot must be reopened, not submitted
    // using the legacy heuristic.
    if (record.template_id || record.template_revision || record.template_key) return false;
    const rawTotal = record.draft_total_steps;
    const parsedTotal =
      typeof rawTotal === "number"
        ? rawTotal
        : typeof rawTotal === "string" && /^\d+$/.test(rawTotal.trim())
          ? Number(rawTotal.trim())
          : NaN;
    if (Number.isSafeInteger(parsedTotal) && parsedTotal >= 1) {
      return savedStep >= parsedTotal - 1;
    }
    return savedStep >= 4;
  }

  try {
    const definition: unknown = typeof snapshot === "string" ? JSON.parse(snapshot) : snapshot;
    if (!definition || typeof definition !== "object" || !("steps" in definition)) return false;
    const steps = (definition as { steps: unknown }).steps;
    if (!Array.isArray(steps) || !steps.length || steps.some((step) => !step || typeof step !== "object")) {
      return false;
    }
    // The complete saved planning flow must be reached before submission.
    return savedStep === steps.length - 1;
  } catch {
    return false;
  }
}

const CONFIGURATION_KEYS = [
  "require_pre_schedule_signoff",
  "approver_guidance",
  "approval_submission_note",
] as const;

/** Compare the actual saved planning fields. Missing or altered data is not
 * confirmed merely because the draft mutation returned a successful response. */
export function assertMeetingApprovalConfiguration(
  saved: Record<string, unknown>,
  expected: Record<string, unknown>,
): void {
  for (const key of CONFIGURATION_KEYS) {
    if (expected[key] === undefined || expected[key] === null) continue;
    const normalize = (value: unknown) =>
      key === "require_pre_schedule_signoff"
        ? requiresSignoff(value)
          ? true
          : value === false ||
              (typeof value === "string" && ["false", "no"].includes(value.trim().toLowerCase()))
            ? false
            : value
        : value;
    if (normalize(saved[key]) !== normalize(expected[key])) {
      throw new Error(
        "Approval configuration write was acknowledged but readback did not match. Reopen the saved draft before submitting.",
      );
    }
  }
}

export type ApprovalRecord = {
  record_id: string;
  tenant_id: string | null;
  revision: number;
  payload: Record<string, unknown> & { id: string };
};

export type ApprovalRequest = (path: string, init?: RequestInit) => Promise<Response>;

/** RLS-filtered exact record read; never use browser cache as approval evidence. */
export async function readMeetingApprovalRecord(
  request: ApprovalRequest,
  recordId: string,
  expectedTenant?: RegistryTenant,
): Promise<ApprovalRecord> {
  const id = recordId.trim();
  if (!id) throw new Error("A meeting ID is required.");
  const params = new URLSearchParams({
    select: "record_id,tenant_id,revision,payload",
    entity_key: "eq.bms.meetings",
    record_id: "eq." + id,
    limit: "2",
  });
  if (expectedTenant !== undefined) params.set("tenant_id", registryTenantFilter(expectedTenant));
  const response = await request("/rest/v1/convay_entity_records?" + params.toString());
  if (!response.ok) throw new Error("Unable to verify meeting approval state. Refresh and retry.");
  const rows: unknown = await response.json();
  if (!Array.isArray(rows) || rows.length !== 1) {
    throw new Error("Meeting is unavailable or ambiguous. Refresh the meeting register.");
  }
  const row = rows[0] as ApprovalRecord;
  if (
    !row ||
    row.record_id !== id ||
    row.payload?.id !== id ||
    !(row.tenant_id === null || typeof row.tenant_id === "string") ||
    (expectedTenant !== undefined && row.tenant_id !== expectedTenant) ||
    !Number.isSafeInteger(row.revision) ||
    row.revision < 1
  ) {
    throw new Error("Invalid meeting approval readback. Refresh and retry.");
  }
  return row;
}
