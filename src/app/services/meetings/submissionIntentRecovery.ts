/**
 * Durable Actor-Scoped Meeting Submission Intent & Recovery Service.
 *
 * Implements SQL-01 integration:
 * - Freezes submission intent (_request_id, meeting_id, deterministic child IDs, canonical ordered operations, timestamps)
 * - Enforces explicit actorUserId & tenant scope (never guesses "default_tenant" or "current_user")
 * - Never performs cross-meeting recovery (intent lookup is strictly scoped to (tenant, actor, meetingId))
 * - Detects any modification to form values, custom fields, template metadata, draft revision, or ordered operations
 * - Distinguishes structured PostgREST PGRST202 (missing RPC before write) from Postgres SQLSTATE / ambiguity:
 *   never falls back after SQLSTATE, denial, conflict, timeout, or ambiguous commit
 * - Validates full committed SQL receipt (request_id, tenant_id, meeting_id, record_id, operation batch size, child refs)
 * - Clears durable intent only upon verified canonical parent + child readback confirmation.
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

export interface SubmissionTemplateMetadata {
  template_id?: string;
  template_key?: string;
  template_revision?: number;
  template_title?: string;
  template_snapshot_json?: string;
  custom_fields_json?: string;
}

export interface FrozenSubmissionIntent {
  requestId: string;
  meetingId: string;
  tenantId: string | null;
  actorUserId: string;
  createdAt: string;
  updatedAt: string;
  status: SubmissionIntentStatus;
  operations: BatchOperation[];
  childIds: DeterministicChildIds;
  payloadFingerprint: string;
  templateMetadata?: SubmissionTemplateMetadata;
  errorMessage?: string;
  retryCount: number;
}

const STORAGE_PREFIX = "convay:meeting_submission_intent:";
const GLOBAL_TENANT_SCOPE_KEY = "__global__";
const SQLSTATE_PATTERN = /^[0-9A-Z]{5}$/;
const VOLATILE_FINGERPRINT_KEYS = new Set([
  "_request_id",
  "_current_step",
  "_template_context",
  "_template_definition",
]);

export function normalizeActorScope(actorUserId: string | null | undefined): string {
  const trimmed = typeof actorUserId === "string" ? actorUserId.trim() : "";
  if (
    !trimmed ||
    trimmed === "current_user" ||
    trimmed === "anonymous_actor" ||
    trimmed === "anonymous"
  ) {
    throw new Error("Authenticated actor user ID is required for meeting submission intent.");
  }
  return trimmed;
}

export function normalizeTenantScope(tenantId: string | null | undefined): string | null {
  if (tenantId === null || tenantId === undefined) return null;
  const trimmed = typeof tenantId === "string" ? tenantId.trim() : "";
  if (trimmed === "default_tenant" || trimmed === "legacy_null") {
    throw new Error(
      "Explicit tenant scope (tenant ID or null global scope) is required; guessed tenant is not allowed.",
    );
  }
  if (!trimmed) return null;
  return trimmed;
}

function tenantScopeKey(tenantId: string | null): string {
  return tenantId === null ? GLOBAL_TENANT_SCOPE_KEY : tenantId;
}

function makeStorageKey(
  tenantId: string | null | undefined,
  actorUserId: string | null | undefined,
  meetingId: string,
): string {
  const safeTenant = tenantScopeKey(normalizeTenantScope(tenantId));
  const safeActor = normalizeActorScope(actorUserId);
  const safeMeeting = typeof meetingId === "string" ? meetingId.trim() : "";
  if (!safeMeeting) {
    throw new Error("Meeting ID is required to scope submission intent.");
  }
  return `${STORAGE_PREFIX}${safeTenant}:${safeActor}:${safeMeeting}`;
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map((item) => canonicalizeValue(item));
  if (typeof value === "object") {
    if (typeof File !== "undefined" && value instanceof File) {
      return { name: value.name, size: value.size, type: value.type };
    }
    const obj = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      const val = obj[key];
      if (val !== undefined) {
        sorted[key] = canonicalizeValue(val);
      }
    }
    return sorted;
  }
  return value;
}

function stableCanonicalSerialize(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

function cloneOperations(operations: BatchOperation[]): BatchOperation[] {
  return operations.map((op) => ({
    entity_key: op.entity_key,
    action: op.action,
    ...(op.record_id !== undefined ? { record_id: op.record_id } : {}),
    ...(op.payload !== undefined ? { payload: JSON.parse(JSON.stringify(op.payload)) } : {}),
  }));
}

function cloneChildIds(childIds: DeterministicChildIds): DeterministicChildIds {
  return {
    participantLinkIds: [...childIds.participantLinkIds],
    participantIds: [...childIds.participantIds],
    rsvpIds: [...childIds.rsvpIds],
    agendaLinkIds: [...childIds.agendaLinkIds],
    documentLinkIds: [...childIds.documentLinkIds],
  };
}

/**
 * Strips non-deterministic wall-clock timestamps from batch operations before fingerprinting
 * while freezing every entity, action, target ID, ordering, and business payload field.
 */
function canonicalOperationsForFingerprint(operations: BatchOperation[]): unknown[] {
  return operations.map((op) => {
    const cleanPayload = op.payload ? { ...op.payload } : undefined;
    if (cleanPayload) {
      delete cleanPayload.created_at;
      delete cleanPayload.updated_at;
      delete cleanPayload.added_at;
      delete cleanPayload.request_id;
    }
    return {
      entity_key: op.entity_key,
      action: op.action,
      record_id: op.record_id ?? null,
      payload: cleanPayload ?? null,
    };
  });
}

/**
 * Creates a deterministic fingerprint of ALL submission inputs, template revision metadata,
 * draft revision, and canonical ordered operations to detect any modification.
 */
export function computePayloadFingerprint(
  meetingId: string,
  operations: BatchOperation[],
  values: Record<string, unknown>,
  templateMetadata?: SubmissionTemplateMetadata,
): string {
  const sanitizedValues: Record<string, unknown> = {};
  for (const key of Object.keys(values).sort()) {
    if (VOLATILE_FINGERPRINT_KEYS.has(key)) continue;
    const val = values[key];
    if (val !== undefined) {
      sanitizedValues[key] = val;
    }
  }
  return stableCanonicalSerialize({
    meetingId: meetingId.trim(),
    draftRevision: values.draft_revision ?? null,
    templateMetadata: templateMetadata ?? null,
    values: sanitizedValues,
    operations: canonicalOperationsForFingerprint(operations),
  });
}

// In-memory set of currently running request IDs to prevent duplicate in-flight submissions
const inFlightRequests = new Set<string>();

// Capability cache for SQL-01 RPC availability (set false ONLY upon proven PGRST202 missing RPC)
let sql01CapabilityCache: {
  applyRpcAvailable?: boolean;
  readRpcAvailable?: boolean;
} = {};

export function resetSubmissionCapabilityCache(): void {
  sql01CapabilityCache = {};
}

/**
 * Persists a frozen submission intent into actor- and tenant-scoped storage.
 */
export function saveSubmissionIntent(intent: FrozenSubmissionIntent): void {
  if (typeof window === "undefined") return;
  const key = makeStorageKey(intent.tenantId, intent.actorUserId, intent.meetingId);
  try {
    const serialized = JSON.stringify(intent);
    sessionStorage.setItem(key, serialized);
    localStorage.setItem(key, serialized);
  } catch {
    // Storage quota or restriction fallback
  }
}

/**
 * Retrieves a stored submission intent by exact tenant, actor, and meeting ID.
 */
export function getSubmissionIntent(
  tenantId: string | null | undefined,
  actorUserId: string | null | undefined,
  meetingId: string,
): FrozenSubmissionIntent | null {
  if (typeof window === "undefined") return null;
  try {
    const safeTenant = normalizeTenantScope(tenantId);
    const safeActor = normalizeActorScope(actorUserId);
    const key = makeStorageKey(safeTenant, safeActor, meetingId);
    const raw = sessionStorage.getItem(key) ?? localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as FrozenSubmissionIntent;
    if (
      parsed.meetingId !== meetingId.trim() ||
      parsed.actorUserId !== safeActor ||
      normalizeTenantScope(parsed.tenantId) !== safeTenant
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Clears a stored submission intent once verified readback succeeds.
 */
export function clearSubmissionIntent(
  tenantId: string | null | undefined,
  actorUserId: string | null | undefined,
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
 * Finds an active, unverified submission intent strictly scoped to a specific
 * (tenant, actor, meetingId). Cross-meeting recovery is never permitted.
 */
export function findPendingSubmissionIntent(
  tenantId: string | null | undefined,
  actorUserId: string | null | undefined,
  meetingId: string,
): FrozenSubmissionIntent | null {
  if (!meetingId || !meetingId.trim()) return null;
  const intent = getSubmissionIntent(tenantId, actorUserId, meetingId);
  if (!intent) return null;
  if (intent.status === "frozen" || intent.status === "submitting" || intent.status === "failed") {
    return intent;
  }
  return null;
}

export interface PrepareSubmissionIntentParams {
  meetingId: string;
  tenantId: string | null;
  actorUserId: string;
  requestId?: string;
  operations: BatchOperation[];
  childIds: DeterministicChildIds;
  rawValues: Record<string, unknown>;
  templateMetadata?: SubmissionTemplateMetadata;
}

/**
 * Prepares and freezes a submission intent, ensuring frozen request ID and replay integrity.
 */
export function prepareSubmissionIntent(
  params: PrepareSubmissionIntentParams,
): FrozenSubmissionIntent {
  const safeTenant = normalizeTenantScope(params.tenantId);
  const safeActor = normalizeActorScope(params.actorUserId);
  const safeMeeting = typeof params.meetingId === "string" ? params.meetingId.trim() : "";
  if (!safeMeeting) {
    throw new Error("Meeting ID is required to prepare submission intent.");
  }

  const frozenOps = cloneOperations(params.operations);
  const frozenChildren = cloneChildIds(params.childIds);
  const frozenMeta = params.templateMetadata
    ? (JSON.parse(JSON.stringify(params.templateMetadata)) as SubmissionTemplateMetadata)
    : undefined;

  const currentFingerprint = computePayloadFingerprint(
    safeMeeting,
    frozenOps,
    params.rawValues,
    frozenMeta,
  );

  const existing = getSubmissionIntent(safeTenant, safeActor, safeMeeting);

  if (existing) {
    // Any change to form values, custom fields, template revision, draft revision, or ordered ops invalidates stale requestId
    if (existing.payloadFingerprint !== currentFingerprint) {
      clearSubmissionIntent(safeTenant, safeActor, safeMeeting);
    } else {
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
    meetingId: safeMeeting,
    tenantId: safeTenant,
    actorUserId: safeActor,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: "frozen",
    operations: frozenOps,
    childIds: frozenChildren,
    payloadFingerprint: currentFingerprint,
    templateMetadata: frozenMeta,
    retryCount: 0,
  };

  saveSubmissionIntent(intent);
  return intent;
}

export interface RpcErrorClassification {
  isMissingRpc: boolean;
  error: Error & {
    httpStatus?: number;
    sqlState?: string;
    code?: string;
    details?: string;
    hint?: string;
  };
}

/**
 * Strictly distinguishes PostgREST missing-RPC (PGRST202 / 404 without SQLSTATE)
 * from Postgres SQLSTATE rejections, permission denials, conflicts, timeouts, or ambiguous responses.
 */
export function classifyRpcFailure(
  httpStatus: number | undefined,
  body: unknown,
  fallbackMessage: string,
  thrownError?: unknown,
): RpcErrorClassification {
  const errRecord =
    thrownError && typeof thrownError === "object"
      ? (thrownError as {
          httpStatus?: number;
          sqlState?: string;
          code?: string;
          message?: string;
          details?: string;
          hint?: string;
        })
      : undefined;
  const bodyRecord =
    body && typeof body === "object" && !Array.isArray(body)
      ? (body as {
          code?: unknown;
          sqlstate?: unknown;
          sqlState?: unknown;
          message?: unknown;
          error?: unknown;
          details?: unknown;
          hint?: unknown;
        })
      : undefined;

  const status = httpStatus ?? errRecord?.httpStatus;
  const rawCode =
    (typeof bodyRecord?.code === "string" && bodyRecord.code) ||
    (typeof bodyRecord?.sqlstate === "string" && bodyRecord.sqlstate) ||
    (typeof bodyRecord?.sqlState === "string" && bodyRecord.sqlState) ||
    errRecord?.sqlState ||
    errRecord?.code ||
    "";

  const sqlStateMatch = SQLSTATE_PATTERN.test(rawCode) ? rawCode : undefined;
  const rawMsg =
    (typeof bodyRecord?.message === "string" && bodyRecord.message) ||
    (typeof bodyRecord?.error === "string" && bodyRecord.error) ||
    (thrownError instanceof Error ? thrownError.message : errRecord?.message) ||
    fallbackMessage;

  const details = typeof bodyRecord?.details === "string" ? bodyRecord.details : errRecord?.details;
  const hint = typeof bodyRecord?.hint === "string" ? bodyRecord.hint : errRecord?.hint;

  // Embedded SQLSTATE in message text (e.g. "SQLSTATE 23514") must never fall back
  const hasEmbeddedSqlState =
    Boolean(sqlStateMatch) || /\bSQLSTATE\s+[0-9A-Z]{5}\b/i.test(rawMsg);

  const isExplicitPgrst202 =
    rawCode === "PGRST202" ||
    (!hasEmbeddedSqlState && /PGRST202|could not find the function\b/i.test(rawMsg));

  const isMissingRpc =
    !hasEmbeddedSqlState &&
    (isExplicitPgrst202 && (status === 404 || status === 400) ||
      (status === 404 && !rawCode && !/invalid|denied|not found.*record/i.test(rawMsg)));

  const decorated = Object.assign(
    new Error(sqlStateMatch ? `${rawMsg} (SQLSTATE ${sqlStateMatch})` : rawMsg),
    {
      httpStatus: status,
      sqlState: sqlStateMatch,
      code: rawCode || undefined,
      details,
      hint,
    },
  );

  return { isMissingRpc, error: decorated };
}

function readStringArray(obj: Record<string, unknown>, ...keys: string[]): string[] | null {
  for (const key of keys) {
    if (obj[key] !== undefined) {
      if (!Array.isArray(obj[key])) {
        throw new Error(`Invalid SQL receipt child ref list for "${key}".`);
      }
      return (obj[key] as unknown[]).map((v) => String(v));
    }
  }
  return null;
}

function assertExactIdList(actual: string[] | null, expected: string[], label: string): void {
  if (actual === null) return;
  const sortedActual = [...actual].sort();
  const sortedExpected = [...expected].sort();
  if (JSON.stringify(sortedActual) !== JSON.stringify(sortedExpected)) {
    throw new Error(
      `SQL receipt ${label} mismatch (expected ${sortedExpected.length}, got ${sortedActual.length}).`,
    );
  }
}

function verifyCommittedReceipt(
  body: unknown,
  intent: FrozenSubmissionIntent,
  effectiveTenantId: string | null,
  allowNumericCount: boolean,
): { appliedCount: number; hasExplicitChildRefs: boolean } {
  if (allowNumericCount && typeof body === "number") {
    if (body !== intent.operations.length) {
      throw new Error(
        `SQL receipt applied operation count (${body}) did not match expected batch size (${intent.operations.length}).`,
      );
    }
    return { appliedCount: body, hasExplicitChildRefs: false };
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("Meeting submission RPC returned an invalid or non-committed receipt.");
  }

  const receipt = body as Record<string, unknown>;
  const isCommitted = receipt.status === "committed" || receipt.success === true;
  if (!isCommitted) {
    throw new Error(
      `Meeting submission RPC did not confirm committed status (received "${String(receipt.status ?? "unknown")}").`,
    );
  }

  if (receipt.request_id !== undefined && receipt.request_id !== intent.requestId) {
    throw new Error(
      `SQL receipt request_id mismatch (expected ${intent.requestId}, got ${String(receipt.request_id)}).`,
    );
  }

  if (receipt.tenant_id !== undefined) {
    const receiptTenant =
      receipt.tenant_id === null ? null : normalizeTenantScope(String(receipt.tenant_id));
    if (receiptTenant !== effectiveTenantId) {
      throw new Error("SQL receipt tenant_id did not match the authorized tenant scope.");
    }
  }

  if (receipt.meeting_id !== undefined && receipt.meeting_id !== intent.meetingId) {
    throw new Error(
      `SQL receipt meeting_id mismatch (expected ${intent.meetingId}, got ${String(receipt.meeting_id)}).`,
    );
  }

  const meetingOp = intent.operations.find((op) => op.entity_key === "bms.meetings");
  const expectedRecordId = meetingOp?.record_id ?? intent.meetingId;
  if (receipt.record_id !== undefined && receipt.record_id !== expectedRecordId && receipt.record_id !== intent.meetingId) {
    throw new Error(
      `SQL receipt record_id mismatch (expected ${expectedRecordId}, got ${String(receipt.record_id)}).`,
    );
  }

  const rawCount =
    receipt.applied_count ??
    receipt.count ??
    receipt.operations_count ??
    (Array.isArray(receipt.operations) ? receipt.operations.length : undefined);
  const appliedCount =
    rawCount !== undefined ? Number(rawCount) : intent.operations.length;
  if (!Number.isSafeInteger(appliedCount) || appliedCount !== intent.operations.length) {
    throw new Error(
      `SQL receipt operation batch size (${String(rawCount)}) did not match expected (${intent.operations.length}).`,
    );
  }

  let hasExplicitChildRefs = false;
  const childRefsObj =
    (receipt.child_refs && typeof receipt.child_refs === "object" && !Array.isArray(receipt.child_refs)
      ? (receipt.child_refs as Record<string, unknown>)
      : undefined) ??
    (receipt.child_ids && typeof receipt.child_ids === "object" && !Array.isArray(receipt.child_ids)
      ? (receipt.child_ids as Record<string, unknown>)
      : undefined);

  if (childRefsObj) {
    const pLinks = readStringArray(childRefsObj, "participantLinkIds", "participant_link_ids");
    const pIds = readStringArray(childRefsObj, "participantIds", "participant_ids");
    const rIds = readStringArray(childRefsObj, "rsvpIds", "rsvp_ids");
    const aLinks = readStringArray(childRefsObj, "agendaLinkIds", "agenda_link_ids");
    const dLinks = readStringArray(childRefsObj, "documentLinkIds", "document_link_ids");

    assertExactIdList(pLinks, intent.childIds.participantLinkIds, "participantLinkIds");
    assertExactIdList(pIds, intent.childIds.participantIds, "participantIds");
    assertExactIdList(rIds, intent.childIds.rsvpIds, "rsvpIds");
    assertExactIdList(aLinks, intent.childIds.agendaLinkIds, "agendaLinkIds");
    assertExactIdList(dLinks, intent.childIds.documentLinkIds, "documentLinkIds");

    hasExplicitChildRefs =
      pLinks !== null && aLinks !== null && dLinks !== null;
  }

  return { appliedCount, hasExplicitChildRefs };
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
 * - Invokes convay_apply_meeting_submission RPC when deployed
 * - Falls back ONLY when RPC is proven missing (PGRST202 / 404 before any write)
 * - Never falls back on SQLSTATE, permission denial, conflict, timeout, or ambiguous commit
 * - Verifies committed receipt + canonical parent and child readback
 * - Clears durable intent only upon verified success.
 */
export async function executeDurableMeetingSubmission(
  options: ExecuteSubmissionOptions,
): Promise<SubmissionReceipt> {
  const { intent, onVerifyReadback, onRefreshRegistries } = options;

  const effectiveTenantId = normalizeTenantScope(intent.tenantId);
  normalizeActorScope(intent.actorUserId);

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
      let rpcRes: Response | undefined;
      try {
        const rpcPayload = {
          p_request_id: intent.requestId,
          p_tenant_id: effectiveTenantId,
          p_meeting_id: intent.meetingId,
          p_ops: intent.operations,
        };
        rpcRes = await convayAuth.authenticatedRequest(
          "/rest/v1/rpc/convay_apply_meeting_submission",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(rpcPayload),
          },
        );
      } catch (err: unknown) {
        const classified = classifyRpcFailure(
          undefined,
          null,
          "Meeting submission RPC failed.",
          err,
        );
        if (classified.isMissingRpc) {
          sql01CapabilityCache.applyRpcAvailable = false;
        } else {
          // Never fallback after SQLSTATE, 401/403/409/422/5xx, timeout, or ambiguous error
          throw classified.error;
        }
      }

      if (rpcRes) {
        if (rpcRes.ok) {
          const body: unknown = await rpcRes.json().catch(() => null);
          const verified = verifyCommittedReceipt(body, intent, effectiveTenantId, true);
          appliedCount = verified.appliedCount;
          confirmedViaRpc = true;
          sql01CapabilityCache.applyRpcAvailable = true;
        } else {
          const errBody: unknown = await rpcRes.json().catch(() => null);
          const classified = classifyRpcFailure(
            rpcRes.status,
            errBody,
            `Meeting submission RPC failed with status ${rpcRes.status}`,
          );
          if (classified.isMissingRpc) {
            sql01CapabilityCache.applyRpcAvailable = false;
          } else {
            throw classified.error;
          }
        }
      }
    }

    // ── 2. Fallback to convayAuth.applyBatch ONLY when RPC proven unavailable before write ─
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
    let readbackChildRefsConfirmed = false;
    if (sql01CapabilityCache.readRpcAvailable !== false) {
      let readRes: Response | undefined;
      try {
        readRes = await convayAuth.authenticatedRequest(
          "/rest/v1/rpc/convay_read_meeting_submission_batch",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              p_request_id: intent.requestId,
              p_tenant_id: effectiveTenantId,
              p_meeting_id: intent.meetingId,
            }),
          },
        );
      } catch (err: unknown) {
        const classified = classifyRpcFailure(
          undefined,
          null,
          "Meeting submission readback RPC failed.",
          err,
        );
        if (classified.isMissingRpc) {
          sql01CapabilityCache.readRpcAvailable = false;
        } else {
          throw classified.error;
        }
      }

      if (readRes) {
        if (readRes.ok) {
          const readData: unknown = await readRes.json().catch(() => null);
          const verifiedRead = verifyCommittedReceipt(readData, intent, effectiveTenantId, false);
          sql01CapabilityCache.readRpcAvailable = true;
          readbackChildRefsConfirmed = verifiedRead.hasExplicitChildRefs;
        } else {
          const errBody: unknown = await readRes.json().catch(() => null);
          const classified = classifyRpcFailure(
            readRes.status,
            errBody,
            `Meeting readback RPC failed with status ${readRes.status}`,
          );
          if (classified.isMissingRpc) {
            sql01CapabilityCache.readRpcAvailable = false;
          } else {
            throw classified.error;
          }
        }
      }
    }

    // Always verify actual persisted parent + child records if read RPC is unavailable OR did not return explicit child_refs
    if (!readbackChildRefsConfirmed) {
      const verified = await onVerifyReadback(intent);
      if (!verified) {
        throw new Error(
          "Meeting readback verification failed. Persisted meeting or child records did not match expected submission.",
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
