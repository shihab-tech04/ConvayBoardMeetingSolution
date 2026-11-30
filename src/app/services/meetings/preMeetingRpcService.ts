/**
 * Typed Authenticated Service for SQL Candidate 2a6fa141 Pre-Meeting RPC Contracts.
 *
 * Matches the EXACT public SQL signatures on candidate 2a6fa141:
 *   1. convay_read_premeeting_roster(p_tenant_id, p_record_id)
 *   2. convay_premeeting_manage(p_action, p_tenant_id, p_record_id, p_request_id, p_payload)
 *        p_action ∈ {"queue", "retry", "read_invitations", "read_my_rsvp", "respond"}
 *   3. convay_confirm_premeeting_roster(p_tenant_id, p_record_id, p_request_id,
 *        p_expected_revision, p_expected_roster_hash, p_write)
 *   4. convay_finalize_premeeting_roster(p_action, p_tenant_id, p_record_id, p_request_id,
 *        p_expected_revision, p_confirmation_id, p_reason)
 *        p_action ∈ {"read", "finalize", "reopen"}
 *   5. convay_manage_meeting_pack(p_action, p_tenant_id, p_pack_id, p_request_id, p_payload)
 *        p_action ∈ {"freeze", "manifest", "receipt", "ack", "read_ack"}
 *   6. convay_manage_meeting_reminders(p_action, p_tenant_id, p_record_id, p_request_id, p_payload)
 *        p_action ∈ {"queue", "read", "retry"}
 *   7. convay_read_meeting_readiness(p_tenant_id, p_record_id)
 *
 * Security & contract integrity guarantees:
 * - Strictly enforces whitelisted authoritative `p_action` values (never sends invented actions).
 * - Never treats an RPC signature mismatch (e.g. PostgREST PGRST202 with "Perhaps you meant"
 *   candidate hint or Postgres 42883) as proof the backend is unavailable — fails closed.
 * - Never falls back on permission denials (42501), check violations (23514), duplicate/conflict
 *   (23505), serialization/revision conflicts (40001/409), 401/403/5xx, or network ambiguity.
 * - Validates returned tenant_id and record_id/pack_id against the requested scope.
 */
import { convayAuth } from "../supabase/convayAuth";
import { classifyRpcFailure, normalizeTenantScope } from "./submissionIntentRecovery";

export type PreMeetingRpcName =
  | "convay_read_premeeting_roster"
  | "convay_premeeting_manage"
  | "convay_confirm_premeeting_roster"
  | "convay_finalize_premeeting_roster"
  | "convay_manage_meeting_pack"
  | "convay_manage_meeting_reminders"
  | "convay_read_meeting_readiness";

export const PREMEETING_RPC_NAMES: readonly PreMeetingRpcName[] = [
  "convay_read_premeeting_roster",
  "convay_premeeting_manage",
  "convay_confirm_premeeting_roster",
  "convay_finalize_premeeting_roster",
  "convay_manage_meeting_pack",
  "convay_manage_meeting_reminders",
  "convay_read_meeting_readiness",
] as const;

export type PreMeetingManageAction =
  | "queue"
  | "retry"
  | "read_invitations"
  | "read_my_rsvp"
  | "respond";

export type RosterFinalizeAction = "read" | "finalize" | "reopen";

export type MeetingPackAction = "freeze" | "manifest" | "receipt" | "ack" | "read_ack";

export type MeetingReminderAction = "queue" | "read" | "retry";

export const AUTHORITATIVE_PREMEETING_ACTIONS = {
  premeetingManage: ["queue", "retry", "read_invitations", "read_my_rsvp", "respond"] as const,
  rosterFinalize: ["read", "finalize", "reopen"] as const,
  meetingPack: ["freeze", "manifest", "receipt", "ack", "read_ack"] as const,
  meetingReminders: ["queue", "read", "retry"] as const,
};

const PREMEETING_ACTION_SET = new Set<string>(AUTHORITATIVE_PREMEETING_ACTIONS.premeetingManage);
const FINALIZE_ACTION_SET = new Set<string>(AUTHORITATIVE_PREMEETING_ACTIONS.rosterFinalize);
const PACK_ACTION_SET = new Set<string>(AUTHORITATIVE_PREMEETING_ACTIONS.meetingPack);
const REMINDER_ACTION_SET = new Set<string>(AUTHORITATIVE_PREMEETING_ACTIONS.meetingReminders);

export type PreMeetingRpcResult<T> =
  | { status: "ok"; data: T }
  | { status: "rpc_unavailable"; rpc: PreMeetingRpcName; reason: string };

export interface PreMeetingRosterSnapshot {
  tenant_id: string | null;
  record_id: string;
  revision: number | null;
  roster_hash: string | null;
  confirmation_id: string | null;
  confirmed_at: string | null;
  confirmed_by: string | null;
  finalized_at: string | null;
  finalized_by: string | null;
  participants: Record<string, unknown>[];
  participant_links: Record<string, unknown>[];
  rsvps: Record<string, unknown>[];
  invitations: Record<string, unknown>[];
  deliveries: Record<string, unknown>[];
  raw: Record<string, unknown>;
}

export interface PreMeetingReceipt {
  ok: boolean;
  tenant_id: string | null;
  record_id?: string;
  pack_id?: string;
  request_id?: string;
  action?: string;
  revision?: number | null;
  roster_hash?: string | null;
  confirmation_id?: string | null;
  finalized?: boolean;
  delivery_status?: "Queued" | "Delivered" | "Failed";
  affected_count?: number;
  confirmed_at?: string | null;
  finalized_at?: string | null;
  reopened_at?: string | null;
  items?: Record<string, unknown>[];
  raw: Record<string, unknown>;
}

export interface PreMeetingReadinessSnapshot {
  tenant_id: string | null;
  record_id: string;
  readiness: string;
  invitations_queued: boolean;
  invitations_delivered: boolean;
  roster_confirmed: boolean;
  roster_finalized: boolean;
  pack_published: boolean;
  pack_frozen: boolean;
  quorum_met: boolean;
  checks?: Array<{ key: string; label: string; done: boolean; detail?: string }>;
  raw: Record<string, unknown>;
}

const SAFE_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,180}$/;

function assertSafeId(value: string, label: string): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!SAFE_ID_PATTERN.test(trimmed)) {
    throw new Error(`Invalid ${label}.`);
  }
  return trimmed;
}

function assertAllowedAction<T extends string>(
  action: T,
  allowed: Set<string>,
  rpc: PreMeetingRpcName,
): T {
  if (!allowed.has(action)) {
    throw new Error(`Unsupported action "${String(action)}" for SQL RPC ${rpc}.`);
  }
  return action;
}

async function parseBodySafe(res: Response): Promise<unknown> {
  const text = await res.text().catch(() => "");
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}

/**
 * Detects PostgREST PGRST202 signature mismatch (when the function EXISTS in PostgreSQL
 * with different parameter names/types, so PostgREST emits a "Perhaps you meant to call"
 * hint or lists candidate signatures). Signature mismatches MUST NEVER be treated as
 * "backend unavailable".
 */
export function isRpcSignatureMismatch(
  rpc: PreMeetingRpcName,
  error: { message?: string; hint?: string; details?: string; code?: string; sqlState?: string },
): boolean {
  if (error.sqlState === "42883" || error.code === "42883") return true;
  const combined = `${error.message ?? ""}\n${error.hint ?? ""}\n${error.details ?? ""}`;
  if (/perhaps you meant to call/i.test(combined)) return true;
  if (/searched for the function/i.test(combined) && combined.includes(rpc)) {
    if (/with parameters|but no matches were found in the schema cache/i.test(combined)) {
      // Only a signature mismatch if candidate hints or overload parameter names are returned
      if (/hint|public\.[a-z0-9_]+\s*\(/i.test(error.hint ?? "")) return true;
    }
  }
  return false;
}

// Per-RPC capability cache: set to false ONLY upon proven undeployed PostgREST PGRST202
const rpcAvailabilityCache = new Map<PreMeetingRpcName, boolean>();

export function resetPreMeetingRpcCapabilityCache(): void {
  rpcAvailabilityCache.clear();
}

export function getPreMeetingRpcAvailability(rpc: PreMeetingRpcName): boolean | undefined {
  return rpcAvailabilityCache.get(rpc);
}

function buildSignatureMismatchError(
  rpc: PreMeetingRpcName,
  base: Error & { httpStatus?: number; code?: string; hint?: string; details?: string },
): Error & { isSignatureMismatch: true; httpStatus?: number; code?: string } {
  return Object.assign(
    new Error(
      `SQL RPC contract signature mismatch for ${rpc}: ${base.message}${
        base.hint ? ` (${base.hint})` : ""
      }`,
    ),
    {
      isSignatureMismatch: true as const,
      httpStatus: base.httpStatus,
      code: base.code,
    },
  );
}

async function invokePreMeetingRpc<T>(
  rpc: PreMeetingRpcName,
  params: Record<string, unknown>,
  validate: (raw: unknown) => T,
): Promise<PreMeetingRpcResult<T>> {
  if (rpcAvailabilityCache.get(rpc) === false) {
    return {
      status: "rpc_unavailable",
      rpc,
      reason: `RPC ${rpc} is not deployed on this environment (cached PGRST202).`,
    };
  }

  let res: Response;
  try {
    res = await convayAuth.authenticatedRequest(`/rest/v1/rpc/${rpc}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
    });
  } catch (requestErr) {
    const classified = classifyRpcFailure(
      undefined,
      undefined,
      `SQL RPC ${rpc} rejected the request.`,
      requestErr,
    );
    if (isRpcSignatureMismatch(rpc, classified.error)) {
      throw buildSignatureMismatchError(rpc, classified.error);
    }
    if (classified.isMissingRpc) {
      rpcAvailabilityCache.set(rpc, false);
      return {
        status: "rpc_unavailable",
        rpc,
        reason: classified.error.message,
      };
    }
    throw classified.error;
  }

  const body = await parseBodySafe(res);
  if (!res.ok) {
    const classified = classifyRpcFailure(
      res.status,
      body,
      `SQL RPC ${rpc} rejected the request.`,
    );
    if (isRpcSignatureMismatch(rpc, classified.error)) {
      throw buildSignatureMismatchError(rpc, classified.error);
    }
    if (classified.isMissingRpc) {
      rpcAvailabilityCache.set(rpc, false);
      return {
        status: "rpc_unavailable",
        rpc,
        reason: classified.error.message,
      };
    }
    throw classified.error;
  }

  rpcAvailabilityCache.set(rpc, true);
  return { status: "ok", data: validate(body) };
}

function asObject(raw: unknown, rpc: PreMeetingRpcName): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Unexpected response payload from ${rpc}.`);
  }
  return raw as Record<string, unknown>;
}

function validateTenantScope(
  obj: Record<string, unknown>,
  expectedTenantId: string | null,
  rpc: PreMeetingRpcName,
): string | null {
  if (Object.prototype.hasOwnProperty.call(obj, "tenant_id") && obj.tenant_id !== undefined) {
    const returned = obj.tenant_id === null ? null : normalizeTenantScope(String(obj.tenant_id));
    if (returned !== expectedTenantId) {
      throw new Error(`Tenant scope mismatch returned by ${rpc}.`);
    }
    return returned;
  }
  return expectedTenantId;
}

function parseOptionalNumber(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim() && Number.isFinite(Number(val))) return Number(val);
  return null;
}

function validateReceipt(
  raw: unknown,
  rpc: PreMeetingRpcName,
  expected: { tenantId: string | null; recordId?: string; packId?: string },
): PreMeetingReceipt {
  const obj = asObject(raw, rpc);
  if (obj.ok === false) {
    throw new Error(
      typeof obj.message === "string" ? obj.message : `${rpc} did not confirm the operation.`,
    );
  }
  const tenantId = validateTenantScope(obj, expected.tenantId, rpc);
  const returnedRecordId =
    typeof obj.record_id === "string"
      ? obj.record_id
      : typeof obj.meeting_id === "string"
        ? obj.meeting_id
        : expected.recordId;
  if (expected.recordId && returnedRecordId && returnedRecordId !== expected.recordId) {
    throw new Error(`Mismatched record_id returned by ${rpc}.`);
  }
  const returnedPackId =
    typeof obj.pack_id === "string"
      ? obj.pack_id
      : typeof obj.board_pack_id === "string"
        ? obj.board_pack_id
        : expected.packId;
  if (expected.packId && returnedPackId && returnedPackId !== expected.packId) {
    throw new Error(`Mismatched pack_id returned by ${rpc}.`);
  }

  const rawStatus =
    typeof obj.delivery_status === "string"
      ? obj.delivery_status
      : typeof obj.status === "string"
        ? obj.status
        : undefined;
  const deliveryStatus =
    rawStatus === "Queued" || rawStatus === "queued"
      ? "Queued"
      : rawStatus === "Delivered" || rawStatus === "delivered"
        ? "Delivered"
        : rawStatus === "Failed" || rawStatus === "failed"
          ? "Failed"
          : undefined;

  return {
    ok: true,
    tenant_id: tenantId,
    record_id: returnedRecordId,
    pack_id: returnedPackId,
    request_id: typeof obj.request_id === "string" ? obj.request_id : undefined,
    action: typeof obj.action === "string" ? obj.action : undefined,
    revision: parseOptionalNumber(obj.revision ?? obj.roster_revision),
    roster_hash: typeof obj.roster_hash === "string" ? obj.roster_hash : null,
    confirmation_id: typeof obj.confirmation_id === "string" ? obj.confirmation_id : null,
    finalized: typeof obj.finalized === "boolean" ? obj.finalized : Boolean(obj.finalized_at),
    delivery_status: deliveryStatus,
    affected_count: typeof obj.affected_count === "number" ? obj.affected_count : undefined,
    confirmed_at: typeof obj.confirmed_at === "string" ? obj.confirmed_at : null,
    finalized_at: typeof obj.finalized_at === "string" ? obj.finalized_at : null,
    reopened_at: typeof obj.reopened_at === "string" ? obj.reopened_at : null,
    items: Array.isArray(obj.items)
      ? (obj.items as Record<string, unknown>[])
      : Array.isArray(obj.invitations)
        ? (obj.invitations as Record<string, unknown>[])
        : Array.isArray(obj.reminders)
          ? (obj.reminders as Record<string, unknown>[])
          : Array.isArray(obj.acknowledgements)
            ? (obj.acknowledgements as Record<string, unknown>[])
            : undefined,
    raw: obj,
  };
}

export const preMeetingRpcService = {
  /** 1. convay_read_premeeting_roster(p_tenant_id, p_record_id) */
  async readRoster(input: {
    tenantId: string | null;
    recordId: string;
  }): Promise<PreMeetingRpcResult<PreMeetingRosterSnapshot>> {
    const tenantId = normalizeTenantScope(input.tenantId);
    const recordId = assertSafeId(input.recordId, "record ID");
    return invokePreMeetingRpc(
      "convay_read_premeeting_roster",
      {
        p_tenant_id: tenantId,
        p_record_id: recordId,
      },
      (raw) => {
        const obj = asObject(raw, "convay_read_premeeting_roster");
        const checkedTenant = validateTenantScope(obj, tenantId, "convay_read_premeeting_roster");
        const returnedId =
          typeof obj.record_id === "string"
            ? obj.record_id
            : typeof obj.meeting_id === "string"
              ? obj.meeting_id
              : recordId;
        if (returnedId !== recordId) {
          throw new Error("Mismatched record_id returned by convay_read_premeeting_roster.");
        }
        return {
          tenant_id: checkedTenant,
          record_id: returnedId,
          revision: parseOptionalNumber(obj.revision ?? obj.roster_revision),
          roster_hash: typeof obj.roster_hash === "string" ? obj.roster_hash : null,
          confirmation_id: typeof obj.confirmation_id === "string" ? obj.confirmation_id : null,
          confirmed_at: typeof obj.confirmed_at === "string" ? obj.confirmed_at : null,
          confirmed_by: typeof obj.confirmed_by === "string" ? obj.confirmed_by : null,
          finalized_at: typeof obj.finalized_at === "string" ? obj.finalized_at : null,
          finalized_by: typeof obj.finalized_by === "string" ? obj.finalized_by : null,
          participants: Array.isArray(obj.participants) ? (obj.participants as Record<string, unknown>[]) : [],
          participant_links: Array.isArray(obj.participant_links) ? (obj.participant_links as Record<string, unknown>[]) : [],
          rsvps: Array.isArray(obj.rsvps) ? (obj.rsvps as Record<string, unknown>[]) : [],
          invitations: Array.isArray(obj.invitations) ? (obj.invitations as Record<string, unknown>[]) : [],
          deliveries: Array.isArray(obj.deliveries) ? (obj.deliveries as Record<string, unknown>[]) : [],
          raw: obj,
        };
      },
    );
  },

  /** 2. convay_premeeting_manage(p_action, p_tenant_id, p_record_id, p_request_id, p_payload) */
  async managePreMeeting(input: {
    action: PreMeetingManageAction;
    tenantId: string | null;
    recordId: string;
    requestId?: string | null;
    payload?: Record<string, unknown>;
  }): Promise<PreMeetingRpcResult<PreMeetingReceipt>> {
    const action = assertAllowedAction(input.action, PREMEETING_ACTION_SET, "convay_premeeting_manage");
    const tenantId = normalizeTenantScope(input.tenantId);
    const recordId = assertSafeId(input.recordId, "record ID");
    const isRead = action === "read_invitations" || action === "read_my_rsvp";
    const requestId =
      input.requestId !== undefined && input.requestId !== null
        ? assertSafeId(input.requestId, "request ID")
        : isRead
          ? null
          : assertSafeId("", "request ID");

    return invokePreMeetingRpc(
      "convay_premeeting_manage",
      {
        p_action: action,
        p_tenant_id: tenantId,
        p_record_id: recordId,
        p_request_id: requestId,
        p_payload: input.payload ?? {},
      },
      (raw) => validateReceipt(raw, "convay_premeeting_manage", { tenantId, recordId }),
    );
  },

  /**
   * 3. convay_confirm_premeeting_roster(
   *      p_tenant_id, p_record_id, p_request_id,
   *      p_expected_revision, p_expected_roster_hash, p_write
   *    )
   */
  async confirmRoster(input: {
    tenantId: string | null;
    recordId: string;
    requestId: string;
    expectedRevision?: number | null;
    expectedRosterHash?: string | null;
    write: boolean;
  }): Promise<PreMeetingRpcResult<PreMeetingReceipt>> {
    const tenantId = normalizeTenantScope(input.tenantId);
    const recordId = assertSafeId(input.recordId, "record ID");
    const requestId = assertSafeId(input.requestId, "request ID");
    return invokePreMeetingRpc(
      "convay_confirm_premeeting_roster",
      {
        p_tenant_id: tenantId,
        p_record_id: recordId,
        p_request_id: requestId,
        p_expected_revision: input.expectedRevision ?? null,
        p_expected_roster_hash: input.expectedRosterHash ?? null,
        p_write: Boolean(input.write),
      },
      (raw) => validateReceipt(raw, "convay_confirm_premeeting_roster", { tenantId, recordId }),
    );
  },

  /**
   * 4. convay_finalize_premeeting_roster(
   *      p_action, p_tenant_id, p_record_id, p_request_id,
   *      p_expected_revision, p_confirmation_id, p_reason
   *    )
   */
  async finalizeRoster(input: {
    action: RosterFinalizeAction;
    tenantId: string | null;
    recordId: string;
    requestId?: string | null;
    expectedRevision?: number | null;
    confirmationId?: string | null;
    reason?: string | null;
  }): Promise<PreMeetingRpcResult<PreMeetingReceipt>> {
    const action = assertAllowedAction(
      input.action,
      FINALIZE_ACTION_SET,
      "convay_finalize_premeeting_roster",
    );
    const tenantId = normalizeTenantScope(input.tenantId);
    const recordId = assertSafeId(input.recordId, "record ID");
    const requestId =
      input.requestId !== undefined && input.requestId !== null
        ? assertSafeId(input.requestId, "request ID")
        : action === "read"
          ? null
          : assertSafeId("", "request ID");

    return invokePreMeetingRpc(
      "convay_finalize_premeeting_roster",
      {
        p_action: action,
        p_tenant_id: tenantId,
        p_record_id: recordId,
        p_request_id: requestId,
        p_expected_revision: input.expectedRevision ?? null,
        p_confirmation_id: input.confirmationId ? input.confirmationId.trim() : null,
        p_reason: input.reason ? input.reason.trim() : null,
      },
      (raw) => validateReceipt(raw, "convay_finalize_premeeting_roster", { tenantId, recordId }),
    );
  },

  /** 5. convay_manage_meeting_pack(p_action, p_tenant_id, p_pack_id, p_request_id, p_payload) */
  async manageMeetingPack(input: {
    action: MeetingPackAction;
    tenantId: string | null;
    packId: string;
    requestId?: string | null;
    payload?: Record<string, unknown>;
  }): Promise<PreMeetingRpcResult<PreMeetingReceipt>> {
    const action = assertAllowedAction(input.action, PACK_ACTION_SET, "convay_manage_meeting_pack");
    const tenantId = normalizeTenantScope(input.tenantId);
    const packId = assertSafeId(input.packId, "pack ID");
    const isRead = action === "manifest" || action === "read_ack";
    const requestId =
      input.requestId !== undefined && input.requestId !== null
        ? assertSafeId(input.requestId, "request ID")
        : isRead
          ? null
          : assertSafeId("", "request ID");

    return invokePreMeetingRpc(
      "convay_manage_meeting_pack",
      {
        p_action: action,
        p_tenant_id: tenantId,
        p_pack_id: packId,
        p_request_id: requestId,
        p_payload: input.payload ?? {},
      },
      (raw) => validateReceipt(raw, "convay_manage_meeting_pack", { tenantId, packId }),
    );
  },

  /** 6. convay_manage_meeting_reminders(p_action, p_tenant_id, p_record_id, p_request_id, p_payload) */
  async manageMeetingReminders(input: {
    action: MeetingReminderAction;
    tenantId: string | null;
    recordId: string;
    requestId?: string | null;
    payload?: Record<string, unknown>;
  }): Promise<PreMeetingRpcResult<PreMeetingReceipt>> {
    const action = assertAllowedAction(
      input.action,
      REMINDER_ACTION_SET,
      "convay_manage_meeting_reminders",
    );
    const tenantId = normalizeTenantScope(input.tenantId);
    const recordId = assertSafeId(input.recordId, "record ID");
    const requestId =
      input.requestId !== undefined && input.requestId !== null
        ? assertSafeId(input.requestId, "request ID")
        : action === "read"
          ? null
          : assertSafeId("", "request ID");

    return invokePreMeetingRpc(
      "convay_manage_meeting_reminders",
      {
        p_action: action,
        p_tenant_id: tenantId,
        p_record_id: recordId,
        p_request_id: requestId,
        p_payload: input.payload ?? {},
      },
      (raw) => validateReceipt(raw, "convay_manage_meeting_reminders", { tenantId, recordId }),
    );
  },

  /** 7. convay_read_meeting_readiness(p_tenant_id, p_record_id) */
  async readReadiness(input: {
    tenantId: string | null;
    recordId: string;
  }): Promise<PreMeetingRpcResult<PreMeetingReadinessSnapshot>> {
    const tenantId = normalizeTenantScope(input.tenantId);
    const recordId = assertSafeId(input.recordId, "record ID");
    return invokePreMeetingRpc(
      "convay_read_meeting_readiness",
      {
        p_tenant_id: tenantId,
        p_record_id: recordId,
      },
      (raw) => {
        const obj = asObject(raw, "convay_read_meeting_readiness");
        const checkedTenant = validateTenantScope(obj, tenantId, "convay_read_meeting_readiness");
        const returnedId =
          typeof obj.record_id === "string"
            ? obj.record_id
            : typeof obj.meeting_id === "string"
              ? obj.meeting_id
              : recordId;
        if (returnedId !== recordId) {
          throw new Error("Mismatched record_id returned by convay_read_meeting_readiness.");
        }
        return {
          tenant_id: checkedTenant,
          record_id: returnedId,
          readiness: typeof obj.readiness === "string" ? obj.readiness : "Not Ready",
          invitations_queued: Boolean(obj.invitations_queued),
          invitations_delivered: Boolean(obj.invitations_delivered),
          roster_confirmed: Boolean(obj.roster_confirmed),
          roster_finalized: Boolean(obj.roster_finalized),
          pack_published: Boolean(obj.pack_published || obj.pack_frozen),
          pack_frozen: Boolean(obj.pack_frozen),
          quorum_met: Boolean(obj.quorum_met),
          checks: Array.isArray(obj.checks)
            ? (obj.checks as Array<{ key: string; label: string; done: boolean; detail?: string }>)
            : undefined,
          raw: obj,
        };
      },
    );
  },
};
