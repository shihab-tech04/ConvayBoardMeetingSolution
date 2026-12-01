/**
 * Authoritative Pre-Meeting & Lifecycle SQL RPC Client (SQL Candidate 627d6d3d / 3c344c44).
 *
 * Enforces exact public PostgREST RPC signatures, authoritative action whitelists,
 * strict signature-mismatch detection, and committed transaction receipt validation.
 */
import { convayAuth } from "../supabase/convayAuth";

export const PREMEETING_RPC_NAMES = [
  "convay_read_premeeting_roster",
  "convay_premeeting_manage",
  "convay_confirm_premeeting_roster",
  "convay_finalize_premeeting_roster",
  "convay_manage_meeting_pack",
  "convay_manage_meeting_reminders",
  "convay_read_meeting_readiness",
] as const;

export const ALL_MEETING_RPC_NAMES = [
  ...PREMEETING_RPC_NAMES,
  "convay_commit_minutes_review",
  "convay_commit_lifecycle_action",
] as const;

export type PreMeetingRpcName = (typeof PREMEETING_RPC_NAMES)[number];
export type MeetingRpcName = (typeof ALL_MEETING_RPC_NAMES)[number];

export const AUTHORITATIVE_PREMEETING_ACTIONS = {
  premeetingManage: ["queue", "retry", "read_invitations", "read_my_rsvp", "respond"] as const,
  rosterFinalize: ["read", "finalize", "reopen"] as const,
  meetingPack: ["freeze", "manifest", "receipt", "ack", "read_ack"] as const,
  meetingReminders: ["queue", "read", "retry"] as const,
  minutesReviewDecision: ["advance", "revision"] as const,
  lifecycleAction: ["adjourn", "publish_minutes", "progress", "archive"] as const,
} as const;

export type PreMeetingManageAction = (typeof AUTHORITATIVE_PREMEETING_ACTIONS.premeetingManage)[number];
export type RosterFinalizeAction = (typeof AUTHORITATIVE_PREMEETING_ACTIONS.rosterFinalize)[number];
export type MeetingPackAction = (typeof AUTHORITATIVE_PREMEETING_ACTIONS.meetingPack)[number];
export type MeetingRemindersAction = (typeof AUTHORITATIVE_PREMEETING_ACTIONS.meetingReminders)[number];
export type MinutesReviewDecision = (typeof AUTHORITATIVE_PREMEETING_ACTIONS.minutesReviewDecision)[number];
export type LifecycleCommitAction = (typeof AUTHORITATIVE_PREMEETING_ACTIONS.lifecycleAction)[number];

export interface PreMeetingRosterParticipant {
  user_id?: string;
  participant_id?: string;
  link_id?: string;
  link_revision?: number;
  rsvp_id?: string;
  rsvp_revision?: number;
  response?: string;
  name?: string;
  unacknowledged?: boolean;
  [key: string]: unknown;
}

export interface PreMeetingRosterSnapshot {
  tenant_id: string | null;
  record_id: string;
  revision: number | null;
  roster_hash: string | null;
  confirmation_id: string | null;
  confirmed_at: string | null;
  finalized_at: string | null;
  participants: PreMeetingRosterParticipant[];
  participant_links: Array<Record<string, unknown>>;
  rsvps: Array<Record<string, unknown>>;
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
  raw: Record<string, unknown>;
}

export interface PreMeetingReceipt {
  ok: boolean;
  tenant_id: string | null;
  record_id?: string;
  pack_id?: string;
  action?: string;
  request_id?: string | null;
  revision: number | null;
  roster_hash?: string | null;
  confirmation_id?: string | null;
  affected_count?: number;
  delivery_status?: string;
  items?: Array<Record<string, unknown>>;
  raw: Record<string, unknown>;
}

export interface MinutesReviewCommitReceipt {
  state: "committed";
  tenant_id: string | null;
  record_id: string;
  minutes_id: string;
  request_id: string;
  review_id: string;
  approval_status: string;
  version: string;
  minutes_revision: number;
  replayed: boolean;
  raw: Record<string, unknown>;
}

export interface LifecycleCommitReceipt {
  state: "committed";
  action: LifecycleCommitAction;
  tenant_id: string | null;
  record_id: string;
  request_id: string;
  meeting_revision: number;
  approval_status?: string;
  attendance_sealed?: number;
  sessions_ended?: number;
  minutes_id?: string;
  minutes_revision?: number;
  minutes_status?: string;
  delivery_id?: string;
  delivery_status?: string;
  action_record_id?: string;
  action_revision?: number;
  action_status?: string;
  progress_pct?: number;
  progress_id?: string;
  replayed: boolean;
  raw: Record<string, unknown>;
}

export type RpcCallResult<T> =
  | { status: "ok"; data: T }
  | { status: "rpc_unavailable"; rpc: MeetingRpcName; reason: string };

const rpcAvailabilityCache = new Map<MeetingRpcName, boolean>();

export function getPreMeetingRpcAvailability(rpc: MeetingRpcName): boolean | undefined {
  return rpcAvailabilityCache.get(rpc);
}

export function resetPreMeetingRpcCapabilityCache(): void {
  rpcAvailabilityCache.clear();
}

function assertSafeId(value: string, label: string): string {
  const trimmed = String(value ?? "").trim();
  if (!trimmed || trimmed.length > 180) {
    throw new Error(`Valid ${label} is required.`);
  }
  return trimmed;
}

function assertAllowedAction<T extends string>(
  action: string,
  allowed: readonly T[],
  rpcName: MeetingRpcName,
): T {
  if (!(allowed as readonly string[]).includes(action)) {
    throw new Error(`Unsupported action "${action}" for ${rpcName}.`);
  }
  return action as T;
}

function parseRevision(obj: Record<string, unknown>): number | null {
  const candidate = obj.frozenRevision ?? obj.meeting_revision ?? obj.revision;
  const num = Number(candidate);
  return Number.isFinite(num) && num >= 1 ? Math.trunc(num) : null;
}

function validateReceipt(
  raw: unknown,
  rpcName: MeetingRpcName,
  expected: { tenantId: string | null; recordId?: string; packId?: string; action?: string },
): PreMeetingReceipt {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${rpcName} returned an invalid receipt.`);
  }
  const obj = raw as Record<string, unknown>;
  const returnedTenant = typeof obj.tenant_id === "string" ? obj.tenant_id : expected.tenantId;
  if (expected.tenantId && returnedTenant && returnedTenant !== expected.tenantId) {
    throw new Error(`${rpcName} returned mismatched tenant_id.`);
  }
  const returnedRecordId = typeof obj.record_id === "string" ? obj.record_id : expected.recordId;
  if (expected.recordId && returnedRecordId && returnedRecordId !== expected.recordId) {
    throw new Error(`${rpcName} returned mismatched record_id.`);
  }
  const returnedPackId =
    typeof obj.pack_id === "string"
      ? obj.pack_id
      : typeof obj.packId === "string"
        ? obj.packId
        : expected.packId;
  if (expected.packId && returnedPackId && returnedPackId !== expected.packId) {
    throw new Error(`${rpcName} returned mismatched pack_id.`);
  }

  const items = Array.isArray(obj.items)
    ? (obj.items as Array<Record<string, unknown>>)
    : Array.isArray(obj.acknowledgements)
      ? (obj.acknowledgements as Array<Record<string, unknown>>)
      : Array.isArray(obj.invitations)
        ? (obj.invitations as Array<Record<string, unknown>>)
        : Array.isArray(obj.reminders)
          ? (obj.reminders as Array<Record<string, unknown>>)
          : undefined;

  return {
    ok: obj.ok !== false,
    tenant_id: returnedTenant ?? null,
    record_id: returnedRecordId,
    pack_id: returnedPackId,
    action: typeof obj.action === "string" ? obj.action : expected.action,
    request_id: typeof obj.request_id === "string" ? obj.request_id : null,
    revision: parseRevision(obj),
    roster_hash: typeof obj.roster_hash === "string" ? obj.roster_hash : null,
    confirmation_id: typeof obj.confirmation_id === "string" ? obj.confirmation_id : null,
    affected_count: typeof obj.affected_count === "number" ? obj.affected_count : undefined,
    delivery_status: typeof obj.delivery_status === "string" ? obj.delivery_status : undefined,
    items,
    raw: obj,
  };
}

async function invokeMeetingRpc<T>(
  rpcName: MeetingRpcName,
  body: Record<string, unknown>,
  transform: (raw: unknown) => T,
): Promise<RpcCallResult<T>> {
  if (rpcAvailabilityCache.get(rpcName) === false) {
    return { status: "rpc_unavailable", rpc: rpcName, reason: "Cached unavailable" };
  }

  try {
    const res = await convayAuth.authenticatedRequest(`/rest/v1/rpc/${rpcName}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const parsed = await res.json();
    rpcAvailabilityCache.set(rpcName, true);
    return { status: "ok", data: transform(parsed) };
  } catch (error) {
    const err = error as {
      code?: string;
      sqlState?: string;
      httpStatus?: number;
      hint?: string;
      message?: string;
    };
    const msg = String(err?.message ?? "");
    const hint = String(err?.hint ?? "");

    if (err?.code === "PGRST202") {
      const isSignatureMismatch =
        /perhaps you meant/i.test(hint) ||
        /with parameters/i.test(msg);
      if (isSignatureMismatch) {
        throw new Error(
          `RPC signature mismatch calling ${rpcName}: ${msg}${hint ? ` (${hint})` : ""}`,
        );
      }
      rpcAvailabilityCache.set(rpcName, false);
      return { status: "rpc_unavailable", rpc: rpcName, reason: msg || "Function not found" };
    }
    throw error;
  }
}

export async function readEntityRecordMeta(
  entityKey: string,
  recordId: string,
  tenantId?: string | null,
): Promise<{
  record_id: string;
  revision: number;
  tenant_id: string | null;
  payload: Record<string, unknown>;
} | null> {
  const params = new URLSearchParams({
    select: "record_id,revision,tenant_id,payload",
    entity_key: `eq.${entityKey}`,
    record_id: `eq.${recordId}`,
  });
  if (tenantId) {
    params.set("tenant_id", `eq.${tenantId}`);
  }
  const res = await convayAuth.authenticatedRequest(
    `/rest/v1/convay_entity_records?${params.toString()}`,
    { method: "GET" },
  );
  const rows = (await res.json()) as Array<{
    record_id?: string;
    revision?: number;
    tenant_id?: string | null;
    payload?: Record<string, unknown>;
  }>;
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const row = rows[0];
  return {
    record_id: String(row.record_id ?? recordId),
    revision: Number.isFinite(Number(row.revision)) ? Math.trunc(Number(row.revision)) : 1,
    tenant_id: typeof row.tenant_id === "string" ? row.tenant_id : null,
    payload: row.payload && typeof row.payload === "object" ? row.payload : {},
  };
}

export const preMeetingRpcService = {
  async readRoster(input: {
    tenantId: string | null;
    recordId: string;
  }): Promise<RpcCallResult<PreMeetingRosterSnapshot>> {
    const recordId = assertSafeId(input.recordId, "meeting record ID");
    return invokeMeetingRpc(
      "convay_read_premeeting_roster",
      {
        p_tenant_id: input.tenantId,
        p_record_id: recordId,
      },
      (raw) => {
        const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
        return {
          tenant_id: typeof obj.tenant_id === "string" ? obj.tenant_id : input.tenantId,
          record_id: typeof obj.record_id === "string" ? obj.record_id : recordId,
          revision: parseRevision(obj),
          roster_hash: typeof obj.roster_hash === "string" ? obj.roster_hash : null,
          confirmation_id: typeof obj.confirmation_id === "string" ? obj.confirmation_id : null,
          confirmed_at: typeof obj.confirmed_at === "string" ? obj.confirmed_at : null,
          finalized_at: typeof obj.finalized_at === "string" ? obj.finalized_at : null,
          participants: Array.isArray(obj.participants)
            ? (obj.participants as PreMeetingRosterParticipant[])
            : [],
          participant_links: Array.isArray(obj.participant_links)
            ? (obj.participant_links as Array<Record<string, unknown>>)
            : [],
          rsvps: Array.isArray(obj.rsvps) ? (obj.rsvps as Array<Record<string, unknown>>) : [],
          raw: obj,
        };
      },
    );
  },

  async managePreMeeting(input: {
    action: PreMeetingManageAction;
    tenantId: string | null;
    recordId: string;
    requestId: string | null;
    payload: Record<string, unknown>;
  }): Promise<RpcCallResult<PreMeetingReceipt>> {
    const action = assertAllowedAction(
      input.action,
      AUTHORITATIVE_PREMEETING_ACTIONS.premeetingManage,
      "convay_premeeting_manage",
    );
    const recordId = assertSafeId(input.recordId, "meeting record ID");
    return invokeMeetingRpc(
      "convay_premeeting_manage",
      {
        p_action: action,
        p_tenant_id: input.tenantId,
        p_record_id: recordId,
        p_request_id: input.requestId,
        p_payload: input.payload ?? {},
      },
      (raw) =>
        validateReceipt(raw, "convay_premeeting_manage", {
          tenantId: input.tenantId,
          recordId,
          action,
        }),
    );
  },

  async confirmRoster(input: {
    tenantId: string | null;
    recordId: string;
    requestId: string | null;
    expectedRevision: number | null;
    expectedRosterHash: string | null;
    write: boolean;
  }): Promise<RpcCallResult<PreMeetingReceipt>> {
    const recordId = assertSafeId(input.recordId, "meeting record ID");
    return invokeMeetingRpc(
      "convay_confirm_premeeting_roster",
      {
        p_tenant_id: input.tenantId,
        p_record_id: recordId,
        p_request_id: input.requestId,
        p_expected_revision: input.expectedRevision,
        p_expected_roster_hash: input.expectedRosterHash,
        p_write: input.write,
      },
      (raw) =>
        validateReceipt(raw, "convay_confirm_premeeting_roster", {
          tenantId: input.tenantId,
          recordId,
        }),
    );
  },

  async finalizeRoster(input: {
    action: RosterFinalizeAction;
    tenantId: string | null;
    recordId: string;
    requestId: string | null;
    expectedRevision?: number | null;
    confirmationId?: string | null;
    reason?: string | null;
  }): Promise<RpcCallResult<PreMeetingReceipt>> {
    const action = assertAllowedAction(
      input.action,
      AUTHORITATIVE_PREMEETING_ACTIONS.rosterFinalize,
      "convay_finalize_premeeting_roster",
    );
    const recordId = assertSafeId(input.recordId, "meeting record ID");
    return invokeMeetingRpc(
      "convay_finalize_premeeting_roster",
      {
        p_action: action,
        p_tenant_id: input.tenantId,
        p_record_id: recordId,
        p_request_id: input.requestId,
        p_expected_revision: input.expectedRevision ?? null,
        p_confirmation_id: input.confirmationId ?? null,
        p_reason: input.reason ?? null,
      },
      (raw) =>
        validateReceipt(raw, "convay_finalize_premeeting_roster", {
          tenantId: input.tenantId,
          recordId,
          action,
        }),
    );
  },

  async manageMeetingPack(input: {
    action: MeetingPackAction;
    tenantId: string | null;
    packId: string;
    requestId: string | null;
    payload: Record<string, unknown>;
  }): Promise<RpcCallResult<PreMeetingReceipt>> {
    const action = assertAllowedAction(
      input.action,
      AUTHORITATIVE_PREMEETING_ACTIONS.meetingPack,
      "convay_manage_meeting_pack",
    );
    const packId = assertSafeId(input.packId, "pack ID");
    return invokeMeetingRpc(
      "convay_manage_meeting_pack",
      {
        p_action: action,
        p_tenant_id: input.tenantId,
        p_pack_id: packId,
        p_request_id: input.requestId,
        p_payload: input.payload ?? {},
      },
      (raw) =>
        validateReceipt(raw, "convay_manage_meeting_pack", {
          tenantId: input.tenantId,
          packId,
          action,
        }),
    );
  },

  async manageMeetingReminders(input: {
    action: MeetingRemindersAction;
    tenantId: string | null;
    recordId: string;
    requestId: string | null;
    payload: Record<string, unknown>;
  }): Promise<RpcCallResult<PreMeetingReceipt>> {
    const action = assertAllowedAction(
      input.action,
      AUTHORITATIVE_PREMEETING_ACTIONS.meetingReminders,
      "convay_manage_meeting_reminders",
    );
    const recordId = assertSafeId(input.recordId, "meeting record ID");
    return invokeMeetingRpc(
      "convay_manage_meeting_reminders",
      {
        p_action: action,
        p_tenant_id: input.tenantId,
        p_record_id: recordId,
        p_request_id: input.requestId,
        p_payload: input.payload ?? {},
      },
      (raw) =>
        validateReceipt(raw, "convay_manage_meeting_reminders", {
          tenantId: input.tenantId,
          recordId,
          action,
        }),
    );
  },

  async readReadiness(input: {
    tenantId: string | null;
    recordId: string;
  }): Promise<RpcCallResult<PreMeetingReadinessSnapshot>> {
    const recordId = assertSafeId(input.recordId, "meeting record ID");
    return invokeMeetingRpc(
      "convay_read_meeting_readiness",
      {
        p_tenant_id: input.tenantId,
        p_record_id: recordId,
      },
      (raw) => {
        const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
        return {
          tenant_id: typeof obj.tenant_id === "string" ? obj.tenant_id : input.tenantId,
          record_id: typeof obj.record_id === "string" ? obj.record_id : recordId,
          readiness: typeof obj.readiness === "string" ? obj.readiness : "Not Ready",
          invitations_queued: Boolean(obj.invitations_queued),
          invitations_delivered: Boolean(obj.invitations_delivered),
          roster_confirmed: Boolean(obj.roster_confirmed),
          roster_finalized: Boolean(obj.roster_finalized),
          pack_published: Boolean(obj.pack_published),
          pack_frozen: Boolean(obj.pack_frozen),
          quorum_met: Boolean(obj.quorum_met),
          raw: obj,
        };
      },
    );
  },

  async commitMinutesReview(input: {
    tenantId: string | null;
    recordId: string;
    minutesId: string;
    requestId: string;
    expectedRevision: number;
    decision: MinutesReviewDecision;
    comment: string;
  }): Promise<RpcCallResult<MinutesReviewCommitReceipt>> {
    const decision = assertAllowedAction(
      input.decision,
      AUTHORITATIVE_PREMEETING_ACTIONS.minutesReviewDecision,
      "convay_commit_minutes_review",
    );
    const recordId = assertSafeId(input.recordId, "meeting record ID");
    const minutesId = assertSafeId(input.minutesId, "minutes ID");
    const requestId = assertSafeId(input.requestId, "request ID");
    return invokeMeetingRpc(
      "convay_commit_minutes_review",
      {
        p_tenant_id: input.tenantId,
        p_record_id: recordId,
        p_minutes_id: minutesId,
        p_request_id: requestId,
        p_expected_revision: input.expectedRevision,
        p_decision: decision,
        p_comment: input.comment ?? "",
      },
      (raw) => {
        const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
        if (obj.state !== "committed") {
          throw new Error("convay_commit_minutes_review did not return a committed receipt.");
        }
        return {
          state: "committed",
          tenant_id: typeof obj.tenant_id === "string" ? obj.tenant_id : input.tenantId,
          record_id: typeof obj.record_id === "string" ? obj.record_id : recordId,
          minutes_id: typeof obj.minutes_id === "string" ? obj.minutes_id : minutesId,
          request_id: typeof obj.request_id === "string" ? obj.request_id : requestId,
          review_id: String(obj.review_id ?? ""),
          approval_status: String(obj.approval_status ?? ""),
          version: String(obj.version ?? "1.0"),
          minutes_revision: Number(obj.minutes_revision ?? input.expectedRevision + 1),
          replayed: obj.replayed === true,
          raw: obj,
        };
      },
    );
  },

  async commitLifecycleAction(input: {
    action: LifecycleCommitAction;
    tenantId: string | null;
    recordId: string;
    requestId: string;
    expectedRevision: number;
    payload: Record<string, unknown>;
  }): Promise<RpcCallResult<LifecycleCommitReceipt>> {
    const action = assertAllowedAction(
      input.action,
      AUTHORITATIVE_PREMEETING_ACTIONS.lifecycleAction,
      "convay_commit_lifecycle_action",
    );
    const recordId = assertSafeId(input.recordId, "meeting record ID");
    const requestId = assertSafeId(input.requestId, "request ID");
    return invokeMeetingRpc(
      "convay_commit_lifecycle_action",
      {
        p_action: action,
        p_tenant_id: input.tenantId,
        p_record_id: recordId,
        p_request_id: requestId,
        p_expected_revision: input.expectedRevision,
        p_payload: input.payload ?? {},
      },
      (raw) => {
        const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
        if (obj.state !== "committed") {
          throw new Error(`convay_commit_lifecycle_action(${action}) did not return a committed receipt.`);
        }
        return {
          state: "committed",
          action,
          tenant_id: typeof obj.tenant_id === "string" ? obj.tenant_id : input.tenantId,
          record_id: typeof obj.record_id === "string" ? obj.record_id : recordId,
          request_id: typeof obj.request_id === "string" ? obj.request_id : requestId,
          meeting_revision: Number(obj.meeting_revision ?? input.expectedRevision),
          approval_status: typeof obj.approval_status === "string" ? obj.approval_status : undefined,
          attendance_sealed: typeof obj.attendance_sealed === "number" ? obj.attendance_sealed : undefined,
          sessions_ended: typeof obj.sessions_ended === "number" ? obj.sessions_ended : undefined,
          minutes_id: typeof obj.minutes_id === "string" ? obj.minutes_id : undefined,
          minutes_revision: typeof obj.minutes_revision === "number" ? obj.minutes_revision : undefined,
          minutes_status: typeof obj.minutes_status === "string" ? obj.minutes_status : undefined,
          delivery_id: typeof obj.delivery_id === "string" ? obj.delivery_id : undefined,
          delivery_status: typeof obj.delivery_status === "string" ? obj.delivery_status : undefined,
          action_record_id: typeof obj.action_record_id === "string" ? obj.action_record_id : undefined,
          action_revision: typeof obj.action_revision === "number" ? obj.action_revision : undefined,
          action_status: typeof obj.action_status === "string" ? obj.action_status : undefined,
          progress_pct: typeof obj.progress_pct === "number" ? obj.progress_pct : undefined,
          progress_id: typeof obj.progress_id === "string" ? obj.progress_id : undefined,
          replayed: obj.replayed === true,
          raw: obj,
        };
      },
    );
  },
};
