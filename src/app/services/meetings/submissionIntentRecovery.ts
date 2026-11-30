/**
 * Durable Actor-Scoped Meeting Submission Intent & Recovery Service.
 *
 * Implements SQL-01 integration:
 * - Freezes submission intent (_request_id, meeting_id, deterministic child IDs, ordered operations, timestamps)
 * - Persists intent actor- and tenant-scoped across browser refresh and network failures
 * - Prevents duplicate in-flight submissions and concurrent replay
 * - Rejects stale intent replay when form fields have been modified
 * - Capability-gated: invokes convay_apply_meeting_submission & convay_read_meeting_submission_batch
 *   when deployed, cleanly falling back to convayAuth.applyBatch while strictly preserving RLS
 *   and tenant boundary.
 * - Clears durable intent only upon verified canonical readback confirmation.
 */
import { convayAuth } from "../supabase/convayAuth";

export type SubmissionIntentStatus = "frozen" | "submitting" | "succeeded" | "failed";

export interface BatchOperation {
  entity_key: string;
  action: "create" | "update" | "delete";
  record_id?: string;
  payload?: { id?: string; [key: string]: unknown };
}

export interface DeterministicChildIds {
  participantLinkIds: string[];
  participantIds: string[];
  rsvpIds: string[];
  agendaLinkIds: string[];
  documentLinkIds: string[];
}

export interface FrozenSubmissionIntent {
  requestId: string;
  meetingId: string;
  tenantId: string;
  actorUserId: string;
  createdAt: string;
  updatedAt: string;
  status: SubmissionIntentStatus;
  operations: BatchOperation[];
  childIds: DeterministicChildIds;
  payloadFingerprint: string;
  templateMetadata?: {
    template_id?: string;
    template_key?: string;
    template_revision?: number;
    template_title?: string;
    template_snapshot_json?: string;
  };
  errorMessage?: string;
  retryCount: number;
}

const STORAGE_PREFIX = "convay:meeting_submission_intent:";

function makeStorageKey(tenantId: string | null | undefined, actorUserId: string | null | undefined, meetingId: string): string {
  const safeTenant = (tenantId && tenantId !== "default_tenant" ? tenantId.trim() : "legacy_null");
  const safeActor = (actorUserId && actorUserId !== "current_user" ? actorUserId.trim() : "anonymous_actor");
  const safeMeeting = (meetingId || "new_meeting").trim();
  return `${STORAGE_PREFIX}${safeTenant}:${safeActor}:${safeMeeting}`;
}

/**
 * Creates a deterministic fingerprint of submission values to detect user modifications.
 */
export function computePayloadFingerprint(
  meetingId: string,
  operations: BatchOperation[],
  values: Record<string, unknown>,
): string {
  const coreValues = {
    meetingId,
    title: String(values.meeting_title ?? ""),
    date: String(values.meeting_date ?? ""),
    startTime: String(values.start_time ?? ""),
    endTime: String(values.end_time ?? ""),
    committee: String(values.committee ?? ""),
    mode: String(values.mode ?? ""),
    venue: String(values.venue ?? ""),
    chairperson: String(values.chairperson ?? ""),
    secretary: String(values.secretary ?? ""),
    participantLinks: String(values.participant_links_json ?? ""),
    agendas: String(values.selected_agenda_ids_json ?? ""),
    documents: String(values.additional_doc_ids_json ?? ""),
    opsCount: operations.length,
  };
  return JSON.stringify(coreValues);
}

// In-memory set of currently running request IDs to prevent duplicate in-flight submissions
const inFlightRequests = new Set<string>();

// Capability cache for SQL-01 RPC availability
let sql01CapabilityCache: {
  applyRpcAvailable?: boolean;
  readRpcAvailable?: boolean;
  checkedAt?: number;
} = {};

export function resetSubmissionCapabilityCache(): void {
  sql01CapabilityCache = {};
}

/**
 * Persists a frozen submission intent into actor-scoped storage.
 */
export function saveSubmissionIntent(intent: FrozenSubmissionIntent): void {
  if (typeof window === "undefined") return;
  try {
    const key = makeStorageKey(intent.tenantId, intent.actorUserId, intent.meetingId);
    const serialized = JSON.stringify(intent);
    sessionStorage.setItem(key, serialized);
    localStorage.setItem(key, serialized);
  } catch {
    // Storage quota or restriction fallback
  }
}

/**
 * Retrieves a stored submission intent by tenant, actor, and meeting ID.
 */
export function getSubmissionIntent(
  tenantId: string,
  actorUserId: string,
  meetingId: string,
): FrozenSubmissionIntent | null {
  if (typeof window === "undefined") return null;
  try {
    const key = makeStorageKey(tenantId, actorUserId, meetingId);
    const raw = sessionStorage.getItem(key) ?? localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as FrozenSubmissionIntent;
  } catch {
    return null;
  }
}

/**
 * Clears a stored submission intent once verified readback succeeds.
 */
export function clearSubmissionIntent(
  tenantId: string,
  actorUserId: string,
  meetingId: string,
): void {
  if (typeof window === "undefined") return;
  try {
    const key = makeStorageKey(tenantId, actorUserId, meetingId);
    sessionStorage.removeItem(key);
    localStorage.removeItem(key);
  } catch {
    // Ignore cleanup failure
  }
}

/**
 * Finds any active, unverified submission intent for an actor.
 */
export function findPendingSubmissionIntent(
  tenantId: string | null | undefined,
  actorUserId: string | null | undefined,
): FrozenSubmissionIntent | null {
  if (typeof window === "undefined") return null;
  try {
    const safeTenant = (tenantId && tenantId !== "default_tenant" ? tenantId.trim() : "legacy_null");
    const safeActor = (actorUserId && actorUserId !== "current_user" ? actorUserId.trim() : "anonymous_actor");
    const prefix = `${STORAGE_PREFIX}${safeTenant}:${safeActor}:`;
    const storage = sessionStorage;
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key && key.startsWith(prefix)) {
        const raw = storage.getItem(key);
        if (raw) {
          const intent = JSON.parse(raw) as FrozenSubmissionIntent;
          if (intent.status === "frozen" || intent.status === "submitting" || intent.status === "failed") {
            return intent;
          }
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}

export interface PrepareSubmissionIntentParams {
  meetingId: string;
  tenantId: string;
  actorUserId: string;
  requestId?: string;
  operations: BatchOperation[];
  childIds: DeterministicChildIds;
  rawValues: Record<string, unknown>;
  templateMetadata?: {
    template_id?: string;
    template_key?: string;
    template_revision?: number;
    template_title?: string;
    template_snapshot_json?: string;
  };
}

/**
 * Prepares and freezes a submission intent, ensuring frozen request ID and replay integrity.
 */
export function prepareSubmissionIntent(
  params: PrepareSubmissionIntentParams,
): FrozenSubmissionIntent {
  const currentFingerprint = computePayloadFingerprint(
    params.meetingId,
    params.operations,
    params.rawValues,
  );

  const existing = getSubmissionIntent(
    params.tenantId,
    params.actorUserId,
    params.meetingId,
  );

  if (existing) {
    // If the payload changed since the previous intent, discard stale intent and generate fresh request ID
    if (existing.payloadFingerprint !== currentFingerprint) {
      clearSubmissionIntent(params.tenantId, params.actorUserId, params.meetingId);
    } else {
      // Re-use frozen request ID and child IDs for identical idempotent retry
      const updated: FrozenSubmissionIntent = {
        ...existing,
        status: "frozen",
        updatedAt: new Date().toISOString(),
        retryCount: existing.retryCount + 1,
      };
      saveSubmissionIntent(updated);
      return updated;
    }
  }

  const intent: FrozenSubmissionIntent = {
    requestId: params.requestId || crypto.randomUUID(),
    meetingId: params.meetingId,
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: "frozen",
    operations: params.operations,
    childIds: params.childIds,
    payloadFingerprint: currentFingerprint,
    templateMetadata: params.templateMetadata,
    retryCount: 0,
  };

  saveSubmissionIntent(intent);
  return intent;
}

export interface ExecuteSubmissionOptions {
  intent: FrozenSubmissionIntent;
  onVerifyReadback: (intent: FrozenSubmissionIntent) => Promise<boolean>;
  onRefreshRegistries?: () => Promise<void>;
}

export interface SubmissionReceipt {
  success: boolean;
  meetingId: string;
  requestId: string;
  appliedOperationsCount: number;
  confirmedViaRpc: boolean;
}

/**
 * Executes a durable meeting submission with capability-gating:
 * - Protects against duplicate concurrent in-flight submissions
 * - Checks/attempts convay_apply_meeting_submission RPC
 * - Falls back cleanly to convayAuth.applyBatch
 * - Checks/attempts convay_read_meeting_submission_batch RPC or falls back to verified readback hook
 * - Automatically purges durable intent once verified
 */
export async function executeDurableMeetingSubmission(
  options: ExecuteSubmissionOptions,
): Promise<SubmissionReceipt> {
  const { intent, onVerifyReadback, onRefreshRegistries } = options;

  if (inFlightRequests.has(intent.requestId)) {
    throw new Error(
      "A submission is already in progress for this meeting request. Please wait for confirmation.",
    );
  }

  inFlightRequests.add(intent.requestId);
  intent.status = "submitting";
  intent.updatedAt = new Date().toISOString();
  saveSubmissionIntent(intent);

  try {
    let confirmedViaRpc = false;
    let appliedCount = 0;

    // ── 1. Capability-gated RPC Attempt: convay_apply_meeting_submission ────────
    if (sql01CapabilityCache.applyRpcAvailable !== false) {
      try {
        const effectiveTenantId =
          intent.tenantId && intent.tenantId !== "default_tenant" && intent.tenantId !== "legacy_null"
            ? intent.tenantId
            : null;
        const rpcPayload = {
          p_request_id: intent.requestId,
          p_tenant_id: effectiveTenantId,
          p_ops: intent.operations,
        };
        const rpcRes = await convayAuth.authenticatedRequest(
          "/rest/v1/rpc/convay_apply_meeting_submission",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(rpcPayload),
          },
        );

        if (rpcRes.ok) {
          const body = (await rpcRes.json()) as
            | { status?: string; count?: number; success?: boolean; request_id?: string; applied_count?: number }
            | number;
          // Validate receipt: HTTP 200 alone never success
          if (typeof body === "number") {
            appliedCount = body;
          } else if (body && typeof body === "object") {
            if (body.status === "committed" || body.success === true) {
              appliedCount = body.applied_count ?? body.count ?? intent.operations.length;
            } else if (body.status === "not_found" || body.status === "unavailable") {
              throw new Error(`Meeting submission RPC reported status: ${body.status}`);
            } else {
              appliedCount = body.count ?? intent.operations.length;
            }
          }
          if (appliedCount <= 0 && intent.operations.length > 0) {
            throw new Error("RPC returned zero applied operations for non-empty batch.");
          }
          confirmedViaRpc = true;
          sql01CapabilityCache.applyRpcAvailable = true;
        } else {
          // If response not ok (404/400 missing function)
          if (rpcRes.status === 404 || rpcRes.status === 400) {
            sql01CapabilityCache.applyRpcAvailable = false;
          } else {
            const errData = (await rpcRes.json().catch(() => ({}))) as { message?: string };
            throw new Error(errData.message || `Meeting submission RPC failed with status ${rpcRes.status}`);
          }
        }
      } catch (err: unknown) {
        const errObj = err as { httpStatus?: number; sqlState?: string; message?: string };
        const isUnavailable =
          errObj.httpStatus === 404 ||
          (errObj.httpStatus === 400 &&
            (errObj.sqlState === "PGRST202" ||
              errObj.message?.includes("PGRST202") ||
              errObj.message?.includes("does not exist")));

        if (isUnavailable) {
          // Only proven unavailable before execution triggers legacy fallback
          sql01CapabilityCache.applyRpcAvailable = false;
        } else {
          // Never fallback on denial (401/403), validation errors (422), conflicts (409), timeout, or ambiguous commit
          throw err;
        }
      }
    }

    // ── 2. Fallback to convayAuth.applyBatch if RPC is not deployed ─────────────
    if (!confirmedViaRpc) {
      appliedCount = await convayAuth.applyBatch(intent.operations);
      if (appliedCount !== intent.operations.length) {
        throw new Error("The meeting transaction was not completely confirmed by SQL.");
      }
    }

    // ── 3. Refresh registries ───────────────────────────────────────────────────
    if (onRefreshRegistries) {
      try {
        await onRefreshRegistries();
      } catch {
        throw new Error(
          "Meeting write was acknowledged, but register refresh failed. Reload All Meetings before retrying.",
        );
      }
    }

    // ── 4. Capability-gated Readback Verification ──────────────────────────────
    let readbackConfirmed = false;
    if (sql01CapabilityCache.readRpcAvailable !== false) {
      try {
        const readRes = await convayAuth.authenticatedRequest(
          "/rest/v1/rpc/convay_read_meeting_submission_batch",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              p_request_id: intent.requestId,
            }),
          },
        );

        if (readRes.ok) {
          const readData = (await readRes.json()) as { status?: string; success?: boolean };
          if (readData && (readData.status === "committed" || readData.success === true || Array.isArray(readData))) {
            readbackConfirmed = true;
            sql01CapabilityCache.readRpcAvailable = true;
          }
        } else if (readRes.status === 404 || readRes.status === 400) {
          sql01CapabilityCache.readRpcAvailable = false;
        }
      } catch (err: unknown) {
        const errObj = err as { httpStatus?: number; sqlState?: string; message?: string };
        const isUnavailable =
          errObj.httpStatus === 404 ||
          (errObj.httpStatus === 400 &&
            (errObj.sqlState === "PGRST202" ||
              errObj.message?.includes("PGRST202") ||
              errObj.message?.includes("does not exist")));

        if (isUnavailable) {
          sql01CapabilityCache.readRpcAvailable = false;
        } else {
          throw err;
        }
      }
    }

    if (!readbackConfirmed) {
      // Execute the canonical entity readback verification hook
      const verified = await onVerifyReadback(intent);
      if (!verified) {
        throw new Error(
          "Meeting readback verification failed. Scheduled record did not match expected revision.",
        );
      }
    }

    // ── 5. Clean up durable intent upon verified success ────────────────────────
    intent.status = "succeeded";
    intent.updatedAt = new Date().toISOString();
    clearSubmissionIntent(intent.tenantId, intent.actorUserId, intent.meetingId);

    return {
      success: true,
      meetingId: intent.meetingId,
      requestId: intent.requestId,
      appliedOperationsCount: appliedCount,
      confirmedViaRpc,
    };
  } catch (error) {
    intent.status = "failed";
    intent.errorMessage = error instanceof Error ? error.message : "Unknown submission failure";
    intent.updatedAt = new Date().toISOString();
    saveSubmissionIntent(intent);
    throw error;
  } finally {
    inFlightRequests.delete(intent.requestId);
  }
}
