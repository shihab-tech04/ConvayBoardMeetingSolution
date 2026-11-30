/**
 * Typed Authenticated Service for SQL Candidate 2a6fa141 Pre-Meeting RPC Contracts.
 *
 * Integrates the seven authoritative pre-meeting RPCs:
 *   1. convay_read_premeeting_roster
 *   2. convay_premeeting_manage
 *   3. convay_confirm_premeeting_roster
 *   4. convay_finalize_premeeting_roster
 *   5. convay_manage_meeting_pack
 *   6. convay_manage_meeting_reminders
 *   7. convay_read_meeting_readiness
 *
 * Strict capability gating (matching SQL-01 submissionIntentRecovery.ts):
 * - Calls the authoritative RPC over authenticated PostgREST when available.
 * - Returns `{ status: "rpc_unavailable" }` ONLY when PostgREST explicitly proves
 *   the function is not yet deployed (`PGRST202` without SQLSTATE).
 * - NEVER falls back on permission denials (`42501`), check violations (`23514`),
 *   duplicate/conflict errors (`23505`), 401/403/409/5xx, or network ambiguity —
 *   those always throw and fail closed.
 */
import { convayAuth } from "../supabase/convayAuth";
import { classifyRpcFailure } from "./submissionIntentRecovery";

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

export type PreMeetingRpcResult<T> =
  | { status: "ok"; data: T }
  | { status: "rpc_unavailable"; rpc: PreMeetingRpcName; reason: string };

export interface PreMeetingRosterSnapshot {
  meeting_id: string;
  participants: Record<string, unknown>[];
  participant_links: Record<string, unknown>[];
  rsvps: Record<string, unknown>[];
  deliveries?: Record<string, unknown>[];
  confirmed_at?: string | null;
  confirmed_by?: string | null;
  finalized_at?: string | null;
}

export interface PreMeetingManageInput {
  meetingId: string;
  action:
    | "queue_invitations"
    | "update_rsvp"
    | "add_external_invitee"
    | "assign_alternate"
    | "add_participant"
    | "remove_participant";
  requestId: string;
  payload: Record<string, unknown>;
}

export interface PreMeetingMutationReceipt {
  ok: boolean;
  meeting_id: string;
  request_id?: string;
  action?: string;
  delivery_status?: "Queued" | "Delivered" | "Failed";
  affected_count?: number;
  record_id?: string;
  confirmed_at?: string;
  finalized_at?: string;
}

export interface PreMeetingReadinessSnapshot {
  meeting_id: string;
  readiness: string;
  invitations_queued: boolean;
  invitations_delivered: boolean;
  roster_confirmed: boolean;
  pack_published: boolean;
  quorum_met: boolean;
  checks?: Array<{ key: string; label: string; done: boolean; detail?: string }>;
}

const SAFE_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,180}$/;

function assertSafeId(value: string, label: string): string {
  const trimmed = value.trim();
  if (!SAFE_ID_PATTERN.test(trimmed)) {
    throw new Error(`Invalid ${label}.`);
  }
  return trimmed;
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

// Per-RPC capability cache: set to false ONLY upon proven PostgREST PGRST202
const rpcAvailabilityCache = new Map<PreMeetingRpcName, boolean>();

export function resetPreMeetingRpcCapabilityCache(): void {
  rpcAvailabilityCache.clear();
}

export function getPreMeetingRpcAvailability(rpc: PreMeetingRpcName): boolean | undefined {
  return rpcAvailabilityCache.get(rpc);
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

function validateMutationReceipt(
  raw: unknown,
  rpc: PreMeetingRpcName,
  expectedMeetingId: string,
): PreMeetingMutationReceipt {
  const obj = asObject(raw, rpc);
  if (obj.ok === false) {
    throw new Error(
      typeof obj.message === "string" ? obj.message : `${rpc} did not confirm the mutation.`,
    );
  }
  const returnedMeeting = typeof obj.meeting_id === "string" ? obj.meeting_id : expectedMeetingId;
  if (returnedMeeting !== expectedMeetingId) {
    throw new Error(`Mismatched meeting_id returned by ${rpc}.`);
  }
  return {
    ok: true,
    meeting_id: returnedMeeting,
    request_id: typeof obj.request_id === "string" ? obj.request_id : undefined,
    action: typeof obj.action === "string" ? obj.action : undefined,
    delivery_status:
      obj.delivery_status === "Queued" ||
      obj.delivery_status === "Delivered" ||
      obj.delivery_status === "Failed"
        ? obj.delivery_status
        : undefined,
    affected_count: typeof obj.affected_count === "number" ? obj.affected_count : undefined,
    record_id: typeof obj.record_id === "string" ? obj.record_id : undefined,
    confirmed_at: typeof obj.confirmed_at === "string" ? obj.confirmed_at : undefined,
    finalized_at: typeof obj.finalized_at === "string" ? obj.finalized_at : undefined,
  };
}

export const preMeetingRpcService = {
  /** 1. convay_read_premeeting_roster */
  async readRoster(meetingId: string): Promise<PreMeetingRpcResult<PreMeetingRosterSnapshot>> {
    const id = assertSafeId(meetingId, "meeting ID");
    return invokePreMeetingRpc("convay_read_premeeting_roster", { p_meeting_id: id }, (raw) => {
      const obj = asObject(raw, "convay_read_premeeting_roster");
      return {
        meeting_id: typeof obj.meeting_id === "string" ? obj.meeting_id : id,
        participants: Array.isArray(obj.participants) ? (obj.participants as Record<string, unknown>[]) : [],
        participant_links: Array.isArray(obj.participant_links) ? (obj.participant_links as Record<string, unknown>[]) : [],
        rsvps: Array.isArray(obj.rsvps) ? (obj.rsvps as Record<string, unknown>[]) : [],
        deliveries: Array.isArray(obj.deliveries) ? (obj.deliveries as Record<string, unknown>[]) : undefined,
        confirmed_at: typeof obj.confirmed_at === "string" ? obj.confirmed_at : null,
        confirmed_by: typeof obj.confirmed_by === "string" ? obj.confirmed_by : null,
        finalized_at: typeof obj.finalized_at === "string" ? obj.finalized_at : null,
      };
    });
  },

  /** 2. convay_premeeting_manage */
  async managePreMeeting(input: PreMeetingManageInput): Promise<PreMeetingRpcResult<PreMeetingMutationReceipt>> {
    const id = assertSafeId(input.meetingId, "meeting ID");
    const reqId = assertSafeId(input.requestId, "request ID");
    return invokePreMeetingRpc(
      "convay_premeeting_manage",
      {
        p_meeting_id: id,
        p_action: input.action,
        p_request_id: reqId,
        p_payload: input.payload,
      },
      (raw) => validateMutationReceipt(raw, "convay_premeeting_manage", id),
    );
  },

  /** 3. convay_confirm_premeeting_roster */
  async confirmRoster(input: {
    meetingId: string;
    requestId: string;
    note?: string;
    overrideQuorum?: boolean;
  }): Promise<PreMeetingRpcResult<PreMeetingMutationReceipt>> {
    const id = assertSafeId(input.meetingId, "meeting ID");
    const reqId = assertSafeId(input.requestId, "request ID");
    return invokePreMeetingRpc(
      "convay_confirm_premeeting_roster",
      {
        p_meeting_id: id,
        p_request_id: reqId,
        p_note: (input.note ?? "").trim(),
        p_override_quorum: Boolean(input.overrideQuorum),
      },
      (raw) => validateMutationReceipt(raw, "convay_confirm_premeeting_roster", id),
    );
  },

  /** 4. convay_finalize_premeeting_roster */
  async finalizeRoster(input: {
    meetingId: string;
    requestId: string;
    note?: string;
  }): Promise<PreMeetingRpcResult<PreMeetingMutationReceipt>> {
    const id = assertSafeId(input.meetingId, "meeting ID");
    const reqId = assertSafeId(input.requestId, "request ID");
    return invokePreMeetingRpc(
      "convay_finalize_premeeting_roster",
      {
        p_meeting_id: id,
        p_request_id: reqId,
        p_note: (input.note ?? "").trim(),
      },
      (raw) => validateMutationReceipt(raw, "convay_finalize_premeeting_roster", id),
    );
  },

  /** 5. convay_manage_meeting_pack */
  async manageMeetingPack(input: {
    meetingId: string;
    action: "add_document" | "create_pack" | "publish_pack" | "upload_version";
    requestId: string;
    payload: Record<string, unknown>;
  }): Promise<PreMeetingRpcResult<PreMeetingMutationReceipt>> {
    const id = assertSafeId(input.meetingId, "meeting ID");
    const reqId = assertSafeId(input.requestId, "request ID");
    return invokePreMeetingRpc(
      "convay_manage_meeting_pack",
      {
        p_meeting_id: id,
        p_action: input.action,
        p_request_id: reqId,
        p_payload: input.payload,
      },
      (raw) => validateMutationReceipt(raw, "convay_manage_meeting_pack", id),
    );
  },

  /** 6. convay_manage_meeting_reminders */
  async manageMeetingReminders(input: {
    meetingId: string;
    action: "queue_reminder" | "update_policy";
    requestId: string;
    payload: Record<string, unknown>;
  }): Promise<PreMeetingRpcResult<PreMeetingMutationReceipt>> {
    const id = assertSafeId(input.meetingId, "meeting ID");
    const reqId = assertSafeId(input.requestId, "request ID");
    return invokePreMeetingRpc(
      "convay_manage_meeting_reminders",
      {
        p_meeting_id: id,
        p_action: input.action,
        p_request_id: reqId,
        p_payload: input.payload,
      },
      (raw) => validateMutationReceipt(raw, "convay_manage_meeting_reminders", id),
    );
  },

  /** 7. convay_read_meeting_readiness */
  async readReadiness(meetingId: string): Promise<PreMeetingRpcResult<PreMeetingReadinessSnapshot>> {
    const id = assertSafeId(meetingId, "meeting ID");
    return invokePreMeetingRpc("convay_read_meeting_readiness", { p_meeting_id: id }, (raw) => {
      const obj = asObject(raw, "convay_read_meeting_readiness");
      return {
        meeting_id: typeof obj.meeting_id === "string" ? obj.meeting_id : id,
        readiness: typeof obj.readiness === "string" ? obj.readiness : "Not Ready",
        invitations_queued: Boolean(obj.invitations_queued),
        invitations_delivered: Boolean(obj.invitations_delivered),
        roster_confirmed: Boolean(obj.roster_confirmed),
        pack_published: Boolean(obj.pack_published),
        quorum_met: Boolean(obj.quorum_met),
        checks: Array.isArray(obj.checks)
          ? (obj.checks as Array<{ key: string; label: string; done: boolean; detail?: string }>)
          : undefined,
      };
    });
  },
};
