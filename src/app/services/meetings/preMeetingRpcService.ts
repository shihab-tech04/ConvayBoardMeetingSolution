/**
 * Typed Authenticated Service for SQL Candidate 627d6d3d Pre-Meeting & Lifecycle RPC Contracts.
 *
 * Matches the EXACT public SQL signatures on candidate 627d6d3d:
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
 *   8. convay_commit_minutes_review(p_tenant_id, p_record_id, p_minutes_id, p_request_id,
 *        p_expected_revision, p_decision, p_comment)
 *        p_decision ∈ {"advance", "revision"}
 *   9. convay_commit_lifecycle_action(p_action, p_tenant_id, p_record_id, p_request_id,
 *        p_expected_revision, p_payload)
 *        p_action ∈ {"progress", "adjourn", "publish_minutes", "archive"}
 *
 * Security & contract integrity guarantees:
 * - Strictly enforces whitelisted authoritative `p_action` and `p_decision` values.
 * - Never treats an RPC signature mismatch (e.g. PostgREST PGRST202 with "Perhaps you meant"
 *   candidate hint or Postgres 42883) as proof the backend is unavailable — fails closed.
 * - Never falls back on permission denials (42501), check violations (23514), duplicate/conflict
 *   (23505), serialization/revision conflicts (40001/409), 401/403/5xx, or network ambiguity.
 * - Validates returned tenant_id, record_id/pack_id/minutes_id, request_id, and committed state.
 */
import { convayAuth } from "../supabase/convayAuth";
import { createActionRequestId } from "./durableActionRecovery";
import { classifyRpcFailure, normalizeTenantScope } from "./submissionIntentRecovery";

export type PreMeetingRpcName =
  | "convay_read_premeeting_roster"
  | "convay_premeeting_manage"
  | "convay_confirm_premeeting_roster"
  | "convay_finalize_premeeting_roster"
  | "convay_manage_meeting_pack"
  | "convay_manage_meeting_reminders"
  | "convay_read_meeting_readiness";

export type LifecycleRpcName =
  | "convay_commit_minutes_review"
  | "convay_commit_lifecycle_action";

export type MeetingRpcName = PreMeetingRpcName | LifecycleRpcName;

export const PREMEETING_RPC_NAMES: readonly PreMeetingRpcName[] = [
  "convay_read_premeeting_roster",
  "convay_premeeting_manage",
  "convay_confirm_premeeting_roster",
  "convay_finalize_premeeting_roster",
  "convay_manage_meeting_pack",
  "convay_manage_meeting_reminders",
  "convay_read_meeting_readiness",
] as const;

export const LIFECYCLE_RPC_NAMES: readonly LifecycleRpcName[] = [
  "convay_commit_minutes_review",
  "convay_commit_lifecycle_action",
] as const;

export const ALL_MEETING_RPC_NAMES: readonly MeetingRpcName[] = [
  ...PREMEETING_RPC_NAMES,
  ...LIFECYCLE_RPC_NAMES,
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

export type MinutesReviewDecision = "advance" | "revision";

export type LifecycleCommitAction = "progress" | "adjourn" | "publish_minutes" | "archive";

export const AUTHORITATIVE_PREMEETING_ACTIONS = {
  premeetingManage: ["queue", "retry", "read_invitations", "read_my_rsvp", "respond"] as const,
  rosterFinalize: ["read", "finalize", "reopen"] as const,
  meetingPack: ["freeze", "manifest", "receipt", "ack", "read_ack"] as const,
  meetingReminders: ["queue", "read", "retry"] as const,
  minutesReviewDecision: ["advance", "revision"] as const,
  lifecycleAction: ["progress", "adjourn", "publish_minutes", "archive"] as const,
};

const PREMEETING_ACTION_SET = new Set<string>(AUTHORITATIVE_PREMEETING_ACTIONS.premeetingManage);
const FINALIZE_ACTION_SET = new Set<string>(AUTHORITATIVE_PREMEETING_ACTIONS.rosterFinalize);
const PACK_ACTION_SET = new Set<string>(AUTHORITATIVE_PREMEETING_ACTIONS.meetingPack);
const REMINDER_ACTION_SET = new Set<string>(AUTHORITATIVE_PREMEETING_ACTIONS.meetingReminders);
const MINUTES_DECISION_SET = new Set<string>(AUTHORITATIVE_PREMEETING_ACTIONS.minutesReviewDecision);
const LIFECYCLE_ACTION_SET = new Set<string>(AUTHORITATIVE_PREMEETING_ACTIONS.lifecycleAction);

export type PreMeetingRpcResult<T, R extends MeetingRpcName = MeetingRpcName> =
  | { status: "ok"; data: T }
  | { status: "rpc_unavailable"; rpc: R; reason: string };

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

export interface MinutesReviewReceipt {
  state: "committed";
  request_id: string;
  tenant_id: string | null;
  record_id: string;
  minutes_id: string;
  minutes_revision: number;
  approval_status: string;
  version: string;
  review_id: string;
  actor_id?: string;
  recorded_at?: string;
  replayed: boolean;
  raw: Record<string, unknown>;
}

export interface LifecycleActionReceipt {
  state: "committed";
  action: LifecycleCommitAction;
  request_id: string;
  tenant_id: string | null;
  record_id: string;
  meeting_revision: number;
  actor_id?: string;
  recorded_at?: string;
  replayed: boolean;
  progress_id?: string;
  action_record_id?: string;
  action_revision?: number;
  action_status?: string;
  progress_pct?: number;
  attendance_sealed?: number;
  sessions_ended?: number;
  approval_status?: string;
  delivery_id?: string;
  delivery_status?: "Queued" | "Delivered" | "Failed";
  minutes_id?: string;
  minutes_revision?: number;
  minutes_status?: string;
  recipient_count?: number;
  retention_years?: number;
  archived_minutes?: Array<{ minutes_id: string; revision: number }>;
  raw: Record<string, unknown>;
}

export interface EntityRecordMeta {
  record_id: string;
  revision: number;
  tenant_id: string | null;
  payload: Record<string, unknown>;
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
  rpc: MeetingRpcName,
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
 * Reads authoritative `revision`, `tenant_id`, and `payload` for an entity record
 * from `/rest/v1/convay_entity_records` before committing a revision-checked RPC.
 */
export async function readEntityRecordMeta(
  entityKey: string,
  recordId: string,
  tenantId?: string | null,
): Promise<EntityRecordMeta | null> {
  const cleanEntity = typeof entityKey === "string" ? entityKey.trim() : "";
  const cleanId = typeof recordId === "string" ? recordId.trim() : "";
  if (!cleanEntity || !cleanId) return null;

  const query = new URLSearchParams({
    entity_key: `eq.${cleanEntity}`,
    record_id: `eq.${cleanId}`,
    select: "record_id,revision,tenant_id,payload",
    limit: "1",
  });
  if (tenantId !== undefined) {
    const normalized = normalizeTenantScope(tenantId);
    query.set("tenant_id", normalized === null ? "is.null" : `eq.${normalized}`);
  }

  try {
    const res = await convayAuth.authenticatedRequest(
      `/rest/v1/convay_entity_records?${query.toString()}`,
      { method: "GET" },
    );
    const rows = await parseBodySafe(res);
    if (!Array.isArray(rows) || rows.length === 0) return null;
    const row = rows[0] as Record<string, unknown>;
    if (!row || typeof row !== "object") return null;
    const rev = parseOptionalNumber(row.revision) ?? 1;
    return {
      record_id: typeof row.record_id === "string" ? row.record_id : cleanId,
      revision: rev,
      tenant_id:
        row.tenant_id === null || row.tenant_id === undefined
          ? null
          : normalizeTenantScope(String(row.tenant_id)),
      payload:
        row.payload && typeof row.payload === "object" && !Array.isArray(row.payload)
          ? (row.payload as Record<string, unknown>)
          : {},
    };
  } catch {
    return null;
  }
}

/**
 * Detects PostgREST PGRST202 signature mismatch (when the function EXISTS in PostgreSQL
 * with different parameter names/types, so PostgREST emits a "Perhaps you meant to call"
 * hint or lists candidate signatures). Signature mismatches MUST NEVER be treated as
 * "backend unavailable".
 */
export function isRpcSignatureMismatch(
  rpc: MeetingRpcName,
  error: { message?: string; hint?: string; details?: string; code?: string; sqlState?: string },
): boolean {
  if (error.sqlState === "42883" || error.code === "42883") return true;
  const combined = `${error.message ?? ""}\n${error.hint ?? ""}\n${error.details ?? ""}`;
  if (/perhaps you meant to call/i.test(combined)) return true;
  if (/searched for the function/i.test(combined) && combined.includes(rpc)) {
    if (/with parameters|but no matches were found in the schema cache/i.test(combined)) {
      if (/hint|public\.[a-z0-9_]+\s*\(/i.test(error.hint ?? "")) return true;
    }
  }
  return false;
}

// Per-RPC capability cache: set to false ONLY upon proven undeployed PostgREST PGRST202
const rpcAvailabilityCache = new Map<MeetingRpcName, boolean>();

export function resetPreMeetingRpcCapabilityCache(): void {
  rpcAvailabilityCache.clear();
}

export function getPreMeetingRpcAvailability(rpc: MeetingRpcName): boolean | undefined {
  return rpcAvailabilityCache.get(rpc);
}

function buildSignatureMismatchError(
  rpc: MeetingRpcName,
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

async function invokePreMeetingRpc<T, R extends MeetingRpcName = MeetingRpcName>(
  rpc: R,
  params: Record<string, unknown>,
  validate: (raw: unknown) => T,
): Promise<PreMeetingRpcResult<T, R>> {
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

function asObject(raw: unknown, rpc: MeetingRpcName): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Unexpected response payload from ${rpc}.`);
  }
  return raw as Record<string, unknown>;
}

function validateTenantScope(
  obj: Record<string, unknown>,
  expectedTenantId: string | null,
  rpc: MeetingRpcName,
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
  rpc: MeetingRpcName,
  expected: { tenantId: string | null; recordId?: string; packId?: string; action?: string },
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
      : typeof obj.packId === "string"
        ? obj.packId
        : typeof obj.board_pack_id === "string"
          ? obj.board_pack_id
          : expected.packId;
  if (expected.packId && returnedPackId && returnedPackId !== expected.packId) {
    throw new Error(`Mismatched pack_id returned by ${rpc}.`);
  }

  if (rpc === "convay_manage_meeting_pack" && expected.action === "freeze") {
    const approvalStatus = obj.approvalStatus ?? obj.approval_status;
    if (approvalStatus !== undefined && approvalStatus !== "Published") {
      throw new Error(`convay_manage_meeting_pack(freeze) did not return Published approvalStatus.`);
    }
  }

  const rawStatus =
    typeof obj.delivery_status === "string"
      ? obj.delivery_status
      : typeof obj.state === "string"
        ? obj.state
        : typeof obj.status === "string"
          ? obj.status
          : undefined;
  const deliveryStatus =
    rawStatus === "Queued" || rawStatus === "queued"
      ? "Queued"
      : rawStatus === "Delivered" || rawStatus === "delivered" || rawStatus === "sent"
        ? "Delivered"
        : rawStatus === "Failed" || rawStatus === "failed"
          ? "Failed"
          : undefined;

  const items = Array.isArray(obj.items)
    ? (obj.items as Record<string, unknown>[])
    : Array.isArray(obj.files)
      ? (obj.files as Record<string, unknown>[])
      : Array.isArray(obj.invitations)
        ? (obj.invitations as Record<string, unknown>[])
        : Array.isArray(obj.reminders)
          ? (obj.reminders as Record<string, unknown>[])
          : Array.isArray(obj.acknowledgements)
            ? (obj.acknowledgements as Record<string, unknown>[])
            : typeof obj.acknowledgementId === "string" && obj.acknowledged === true
              ? [
                  {
                    acknowledgementId: obj.acknowledgementId,
                    acknowledgedAt: obj.acknowledgedAt ?? null,
                    packId: returnedPackId,
                  },
                ]
              : undefined;

  return {
    ok: true,
    tenant_id: tenantId,
    record_id: returnedRecordId,
    pack_id: returnedPackId,
    request_id: typeof obj.request_id === "string" ? obj.request_id : undefined,
    action: typeof obj.action === "string" ? obj.action : expected.action,
    revision: parseOptionalNumber(
      obj.revision ?? obj.meeting_revision ?? obj.frozenRevision ?? obj.roster_revision,
    ),
    roster_hash: typeof obj.roster_hash === "string" ? obj.roster_hash : null,
    confirmation_id: typeof obj.confirmation_id === "string" ? obj.confirmation_id : null,
    finalized:
      typeof obj.finalized === "boolean"
        ? obj.finalized
        : obj.state === "finalized" || Boolean(obj.finalized_at),
    delivery_status: deliveryStatus,
    affected_count:
      typeof obj.affected_count === "number"
        ? obj.affected_count
        : Array.isArray(items)
          ? items.length
          : undefined,
    confirmed_at: typeof obj.confirmed_at === "string" ? obj.confirmed_at : null,
    finalized_at:
      typeof obj.finalized_at === "string"
        ? obj.finalized_at
        : obj.state === "finalized" && typeof obj.recorded_at === "string"
          ? obj.recorded_at
          : null,
    reopened_at:
      typeof obj.reopened_at === "string"
        ? obj.reopened_at
        : obj.state === "open" && typeof obj.recorded_at === "string"
          ? obj.recorded_at
          : null,
    items,
    raw: obj,
  };
}

function validateMinutesReviewReceipt(
  raw: unknown,
  expected: {
    tenantId: string | null;
    recordId: string;
    minutesId: string;
    requestId: string;
  },
): MinutesReviewReceipt {
  const obj = asObject(raw, "convay_commit_minutes_review");
  if (obj.state !== "committed") {
    throw new Error("convay_commit_minutes_review did not return a committed transaction receipt.");
  }
  const tenantId = validateTenantScope(obj, expected.tenantId, "convay_commit_minutes_review");
  const returnedRecordId = typeof obj.record_id === "string" ? obj.record_id : "";
  if (returnedRecordId !== expected.recordId) {
    throw new Error("Mismatched record_id in convay_commit_minutes_review receipt.");
  }
  const returnedMinutesId = typeof obj.minutes_id === "string" ? obj.minutes_id : "";
  if (returnedMinutesId !== expected.minutesId) {
    throw new Error("Mismatched minutes_id in convay_commit_minutes_review receipt.");
  }
  const returnedRequestId = typeof obj.request_id === "string" ? obj.request_id : "";
  if (returnedRequestId !== expected.requestId) {
    throw new Error("Mismatched request_id in convay_commit_minutes_review receipt.");
  }
  const minutesRevision = parseOptionalNumber(obj.minutes_revision);
  if (minutesRevision === null || minutesRevision < 1) {
    throw new Error("Invalid minutes_revision in convay_commit_minutes_review receipt.");
  }
  const reviewId = typeof obj.review_id === "string" ? obj.review_id.trim() : "";
  const approvalStatus = typeof obj.approval_status === "string" ? obj.approval_status.trim() : "";
  if (!reviewId || !approvalStatus) {
    throw new Error("Incomplete review_id or approval_status in convay_commit_minutes_review receipt.");
  }

  return {
    state: "committed",
    request_id: returnedRequestId,
    tenant_id: tenantId,
    record_id: returnedRecordId,
    minutes_id: returnedMinutesId,
    minutes_revision: minutesRevision,
    approval_status: approvalStatus,
    version: typeof obj.version === "string" ? obj.version : "1.0",
    review_id: reviewId,
    actor_id: typeof obj.actor_id === "string" ? obj.actor_id : undefined,
    recorded_at: typeof obj.recorded_at === "string" ? obj.recorded_at : undefined,
    replayed: Boolean(obj.replayed),
    raw: obj,
  };
}

function validateLifecycleActionReceipt(
  raw: unknown,
  expected: {
    action: LifecycleCommitAction;
    tenantId: string | null;
    recordId: string;
    requestId: string;
  },
): LifecycleActionReceipt {
  const obj = asObject(raw, "convay_commit_lifecycle_action");
  if (obj.state !== "committed") {
    throw new Error(
      `convay_commit_lifecycle_action(${expected.action}) did not return a committed transaction receipt.`,
    );
  }
  if (obj.action !== expected.action) {
    throw new Error(`Mismatched action in convay_commit_lifecycle_action receipt.`);
  }
  const tenantId = validateTenantScope(obj, expected.tenantId, "convay_commit_lifecycle_action");
  const returnedRecordId = typeof obj.record_id === "string" ? obj.record_id : "";
  if (returnedRecordId !== expected.recordId) {
    throw new Error("Mismatched record_id in convay_commit_lifecycle_action receipt.");
  }
  const returnedRequestId = typeof obj.request_id === "string" ? obj.request_id : "";
  if (returnedRequestId !== expected.requestId) {
    throw new Error("Mismatched request_id in convay_commit_lifecycle_action receipt.");
  }
  const meetingRevision = parseOptionalNumber(obj.meeting_revision);
  if (meetingRevision === null || meetingRevision < 1) {
    throw new Error("Invalid meeting_revision in convay_commit_lifecycle_action receipt.");
  }

  if (expected.action === "progress") {
    const progressId = typeof obj.progress_id === "string" ? obj.progress_id.trim() : "";
    const actionRev = parseOptionalNumber(obj.action_revision);
    if (!progressId || actionRev === null || actionRev < 1) {
      throw new Error("Incomplete progress receipt from convay_commit_lifecycle_action(progress).");
    }
  } else if (expected.action === "adjourn") {
    if (obj.approval_status !== "Awaiting Minutes") {
      throw new Error("convay_commit_lifecycle_action(adjourn) did not transition to Awaiting Minutes.");
    }
  } else if (expected.action === "publish_minutes") {
    const deliveryId = typeof obj.delivery_id === "string" ? obj.delivery_id.trim() : "";
    if (!deliveryId || obj.delivery_status !== "Queued") {
      throw new Error(
        "convay_commit_lifecycle_action(publish_minutes) did not confirm queued delivery receipt.",
      );
    }
  } else if (expected.action === "archive") {
    if (obj.approval_status !== "Archived") {
      throw new Error("convay_commit_lifecycle_action(archive) did not transition to Archived.");
    }
  }

  return {
    state: "committed",
    action: expected.action,
    request_id: returnedRequestId,
    tenant_id: tenantId,
    record_id: returnedRecordId,
    meeting_revision: meetingRevision,
    actor_id: typeof obj.actor_id === "string" ? obj.actor_id : undefined,
    recorded_at: typeof obj.recorded_at === "string" ? obj.recorded_at : undefined,
    replayed: Boolean(obj.replayed),
    progress_id: typeof obj.progress_id === "string" ? obj.progress_id : undefined,
    action_record_id: typeof obj.action_record_id === "string" ? obj.action_record_id : undefined,
    action_revision: parseOptionalNumber(obj.action_revision) ?? undefined,
    action_status: typeof obj.action_status === "string" ? obj.action_status : undefined,
    progress_pct: parseOptionalNumber(obj.progress_pct) ?? undefined,
    attendance_sealed: parseOptionalNumber(obj.attendance_sealed) ?? undefined,
    sessions_ended: parseOptionalNumber(obj.sessions_ended) ?? undefined,
    approval_status: typeof obj.approval_status === "string" ? obj.approval_status : undefined,
    delivery_id: typeof obj.delivery_id === "string" ? obj.delivery_id : undefined,
    delivery_status:
      obj.delivery_status === "Queued" ||
      obj.delivery_status === "Delivered" ||
      obj.delivery_status === "Failed"
        ? obj.delivery_status
        : undefined,
    minutes_id: typeof obj.minutes_id === "string" ? obj.minutes_id : undefined,
    minutes_revision: parseOptionalNumber(obj.minutes_revision) ?? undefined,
    minutes_status: typeof obj.minutes_status === "string" ? obj.minutes_status : undefined,
    recipient_count: parseOptionalNumber(obj.recipient_count) ?? undefined,
    retention_years: parseOptionalNumber(obj.retention_years) ?? undefined,
    archived_minutes: Array.isArray(obj.archived_minutes)
      ? (obj.archived_minutes as Array<{ minutes_id: string; revision: number }>)
      : undefined,
    raw: obj,
  };
}

export const preMeetingRpcService = {
  /** 1. convay_read_premeeting_roster(p_tenant_id, p_record_id) */
  async readRoster(input: {
    tenantId: string | null;
    recordId: string;
  }): Promise<PreMeetingRpcResult<PreMeetingRosterSnapshot, "convay_read_premeeting_roster">> {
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
          revision: parseOptionalNumber(obj.revision ?? obj.meeting_revision ?? obj.roster_revision),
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
  }): Promise<PreMeetingRpcResult<PreMeetingReceipt, "convay_premeeting_manage">> {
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
      (raw) => validateReceipt(raw, "convay_premeeting_manage", { tenantId, recordId, action }),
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
    requestId?: string | null;
    expectedRevision?: number | null;
    expectedRosterHash?: string | null;
    write: boolean;
  }): Promise<PreMeetingRpcResult<PreMeetingReceipt, "convay_confirm_premeeting_roster">> {
    const tenantId = normalizeTenantScope(input.tenantId);
    const recordId = assertSafeId(input.recordId, "record ID");
    const requestId =
      input.requestId !== undefined && input.requestId !== null
        ? assertSafeId(input.requestId, "request ID")
        : input.write
          ? assertSafeId("", "request ID")
          : null;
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
  }): Promise<PreMeetingRpcResult<PreMeetingReceipt, "convay_finalize_premeeting_roster">> {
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
      (raw) =>
        validateReceipt(raw, "convay_finalize_premeeting_roster", { tenantId, recordId, action }),
    );
  },

  /** 5. convay_manage_meeting_pack(p_action, p_tenant_id, p_pack_id, p_request_id, p_payload) */
  async manageMeetingPack(input: {
    action: MeetingPackAction;
    tenantId: string | null;
    packId: string;
    requestId?: string | null;
    payload?: Record<string, unknown>;
  }): Promise<PreMeetingRpcResult<PreMeetingReceipt, "convay_manage_meeting_pack">> {
    const action = assertAllowedAction(input.action, PACK_ACTION_SET, "convay_manage_meeting_pack");
    const tenantId = normalizeTenantScope(input.tenantId);
    const packId = assertSafeId(input.packId, "pack ID");
    const requestId =
      input.requestId !== undefined && input.requestId !== null
        ? assertSafeId(input.requestId, "request ID")
        : action === "manifest"
          ? createActionRequestId()
          : action === "read_ack" || action === "receipt" || action === "ack"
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
      (raw) => validateReceipt(raw, "convay_manage_meeting_pack", { tenantId, packId, action }),
    );
  },

  /** 6. convay_manage_meeting_reminders(p_action, p_tenant_id, p_record_id, p_request_id, p_payload) */
  async manageMeetingReminders(input: {
    action: MeetingReminderAction;
    tenantId: string | null;
    recordId: string;
    requestId?: string | null;
    payload?: Record<string, unknown>;
  }): Promise<PreMeetingRpcResult<PreMeetingReceipt, "convay_manage_meeting_reminders">> {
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
      (raw) =>
        validateReceipt(raw, "convay_manage_meeting_reminders", { tenantId, recordId, action }),
    );
  },

  /** 7. convay_read_meeting_readiness(p_tenant_id, p_record_id) */
  async readReadiness(input: {
    tenantId: string | null;
    recordId: string;
  }): Promise<PreMeetingRpcResult<PreMeetingReadinessSnapshot, "convay_read_meeting_readiness">> {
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
        const blockers = Array.isArray(obj.blockers) ? (obj.blockers as string[]) : [];
        return {
          tenant_id: checkedTenant,
          record_id: returnedId,
          readiness:
            typeof obj.readiness === "string"
              ? obj.readiness
              : typeof obj.state === "string"
                ? obj.state
                : "Not Ready",
          invitations_queued:
            typeof obj.invitations_queued === "boolean"
              ? obj.invitations_queued
              : Number(obj.verified_invitation_count ?? 0) > 0,
          invitations_delivered:
            typeof obj.invitations_delivered === "boolean"
              ? obj.invitations_delivered
              : Number(obj.required_invitation_count ?? 0) > 0 &&
                Number(obj.verified_invitation_count ?? 0) >=
                  Number(obj.required_invitation_count ?? 0),
          roster_confirmed:
            typeof obj.roster_confirmed === "boolean"
              ? obj.roster_confirmed
              : !blockers.includes("roster_not_confirmed") &&
                (obj.confirmation as Record<string, unknown> | undefined)?.state === "confirmed",
          roster_finalized:
            typeof obj.roster_finalized === "boolean"
              ? obj.roster_finalized
              : !blockers.includes("roster_not_finalized") && Boolean(obj.confirmation),
          pack_published:
            typeof obj.pack_published === "boolean"
              ? obj.pack_published || Boolean(obj.pack_frozen)
              : Number(obj.frozen_pack_count ?? 0) > 0,
          pack_frozen:
            typeof obj.pack_frozen === "boolean"
              ? obj.pack_frozen
              : Number(obj.frozen_pack_count ?? 0) > 0,
          quorum_met:
            typeof obj.quorum_met === "boolean"
              ? obj.quorum_met
              : !blockers.includes("quorum_forecast_not_met"),
          checks: Array.isArray(obj.checks)
            ? (obj.checks as Array<{ key: string; label: string; done: boolean; detail?: string }>)
            : undefined,
          raw: obj,
        };
      },
    );
  },

  /**
   * 8. convay_commit_minutes_review(
   *      p_tenant_id, p_record_id, p_minutes_id, p_request_id,
   *      p_expected_revision, p_decision, p_comment
   *    )
   */
  async commitMinutesReview(input: {
    tenantId: string | null;
    recordId: string;
    minutesId: string;
    requestId: string;
    expectedRevision: number;
    decision: MinutesReviewDecision;
    comment?: string | null;
  }): Promise<PreMeetingRpcResult<MinutesReviewReceipt, "convay_commit_minutes_review">> {
    const decision = assertAllowedAction(
      input.decision,
      MINUTES_DECISION_SET,
      "convay_commit_minutes_review",
    );
    const tenantId = normalizeTenantScope(input.tenantId);
    const recordId = assertSafeId(input.recordId, "record ID");
    const minutesId = assertSafeId(input.minutesId, "minutes ID");
    const requestId = assertSafeId(input.requestId, "request ID");
    const expectedRevision = Math.max(1, Math.trunc(Number(input.expectedRevision) || 1));
    const comment = typeof input.comment === "string" ? input.comment.trim() : "";

    return invokePreMeetingRpc(
      "convay_commit_minutes_review",
      {
        p_tenant_id: tenantId,
        p_record_id: recordId,
        p_minutes_id: minutesId,
        p_request_id: requestId,
        p_expected_revision: expectedRevision,
        p_decision: decision,
        p_comment: comment,
      },
      (raw) =>
        validateMinutesReviewReceipt(raw, {
          tenantId,
          recordId,
          minutesId,
          requestId,
        }),
    );
  },

  /**
   * 9. convay_commit_lifecycle_action(
   *      p_action, p_tenant_id, p_record_id, p_request_id,
   *      p_expected_revision, p_payload
   *    )
   */
  async commitLifecycleAction(input: {
    action: LifecycleCommitAction;
    tenantId: string | null;
    recordId: string;
    requestId: string;
    expectedRevision: number;
    payload: Record<string, unknown>;
  }): Promise<PreMeetingRpcResult<LifecycleActionReceipt, "convay_commit_lifecycle_action">> {
    const action = assertAllowedAction(
      input.action,
      LIFECYCLE_ACTION_SET,
      "convay_commit_lifecycle_action",
    );
    const tenantId = normalizeTenantScope(input.tenantId);
    const recordId = assertSafeId(input.recordId, "record ID");
    const requestId = assertSafeId(input.requestId, "request ID");
    const expectedRevision = Math.max(1, Math.trunc(Number(input.expectedRevision) || 1));

    return invokePreMeetingRpc(
      "convay_commit_lifecycle_action",
      {
        p_action: action,
        p_tenant_id: tenantId,
        p_record_id: recordId,
        p_request_id: requestId,
        p_expected_revision: expectedRevision,
        p_payload: input.payload,
      },
      (raw) =>
        validateLifecycleActionReceipt(raw, {
          action,
          tenantId,
          recordId,
          requestId,
        }),
    );
  },
};
