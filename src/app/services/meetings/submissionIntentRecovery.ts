/**
 * Durable Actor-Scoped Meeting Submission Intent & Recovery Service.
 *
 * Implements SQL-01 integration:
 * - Freezes submission intent (_request_id, meeting_id, deterministic child IDs, canonical ordered operations, rawValues/currentStep)
 * - Enforces explicit actorUserId & tenant scope (never guesses "default_tenant" or "current_user")
 * - Scopes pending new-meeting identities strictly by (tenantId, actorUserId, templateId, templateRevision)
 * - Never performs cross-meeting recovery (intent lookup is strictly scoped to (tenant, actor, meetingId))
 * - Detects any modification to form values, custom fields, template metadata, draft revision, or ordered operations
 * - Distinguishes structured PostgREST PGRST202 (missing RPC before write) from Postgres SQLSTATE / generic 404 / ambiguity:
 *   never falls back after SQLSTATE, generic 404, denial, conflict, timeout, or ambiguous commit
 * - Separates definitive pre-commit SQL/Auth rejections ("rejected", ambiguous=false) from ambiguous failures ("failed", ambiguous=true)
 * - Coordinates multi-tab concurrency using durable localStorage leases with TTL heartbeat and storage event sync
 * - Fails closed on storage failure and never discards unresolved intent or generates a new request after ambiguous submission
 * - Validates full committed SQL receipt (state=committed, request_id, tenant_id, meeting_id, record_id, operation, batch_size, child_refs)
 * - Clears durable intent only upon verified committed receipt + parent/child readback confirmation.
 */
import { convayAuth } from "../supabase/convayAuth";

export type SubmissionIntentStatus =
  | "frozen"
  | "submitting"
  | "succeeded"
  | "rejected"
  | "failed";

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
  rawValues?: Record<string, unknown>;
  currentStep?: number;
  errorMessage?: string;
  rejectionCode?: string;
  retryCount: number;
  ambiguous?: boolean;
}

export interface PendingTemplateScope {
  templateId?: string | null;
  templateRevision?: number | null;
}

export interface PendingNewMeetingIdentity {
  meetingId: string;
  requestId: string;
  tenantId: string | null;
  actorUserId: string;
  templateId?: string;
  templateRevision?: number;
  templateKey?: string;
  templateTitle?: string;
  draftValues?: Record<string, unknown>;
  currentStep?: number;
  createdAt: string;
  updatedAt: string;
}

export interface SubmissionLeaseRecord {
  tabId: string;
  requestId: string;
  meetingId: string;
  tenantId: string | null;
  actorUserId: string;
  acquiredAt: string;
  expiresAt: number;
}

const STORAGE_PREFIX = "convay:meeting_submission_intent:";
const PENDING_NEW_MEETING_PREFIX = "convay:pending_new_meeting:";
const SUBMISSION_LEASE_PREFIX = "convay:meeting_submission_lease:";
const RECOVERY_CHANGE_EVENT = "convay:submission-recovery-updated";
const GLOBAL_TENANT_SCOPE_KEY = "__global__";
const DEFAULT_TEMPLATE_SCOPE_KEY = "__default__";
const SQLSTATE_PATTERN = /^[0-9A-Z]{5}$/;
const DEFAULT_LEASE_TTL_MS = 30_000;
const LEASE_HEARTBEAT_INTERVAL_MS = 8_000;
const VOLATILE_FINGERPRINT_KEYS = new Set([
  "_request_id",
  "_current_step",
  "_pending_meeting_id",
  "_draft_meeting_id",
  "_template_context",
  "_template_definition",
]);
const VOLATILE_STORAGE_VALUE_KEYS = new Set([
  "_request_id",
  "_pending_meeting_id",
  "_draft_meeting_id",
  "_current_step",
  "_template_context",
  "_template_definition",
]);

const DEFINITIVE_PRE_COMMIT_SQLSTATES = new Set([
  "42501", // insufficient_privilege / RLS / scope check
  "23514", // check_violation / runtime template validation trigger
  "22P02", // invalid_text_representation
  "22001", // string_data_right_truncation
  "22003", // numeric_value_out_of_range
  "22007", // invalid_datetime_format
  "22008", // datetime_field_overflow
  "23502", // not_null_violation
  "23503", // foreign_key_violation
]);

const CURRENT_TAB_ID =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? `tab-${crypto.randomUUID()}`
    : `tab-${Math.random().toString(36).slice(2)}-${Date.now()}`;

function emitRecoveryChanged(): void {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  try {
    if (typeof CustomEvent === "function") {
      window.dispatchEvent(new CustomEvent(RECOVERY_CHANGE_EVENT));
    }
  } catch {
    // Non-fatal in minimal test environments
  }
}

/**
 * Subscribes to both same-tab and cross-tab durable submission intent,
 * pending identity, and active lease updates.
 */
export function subscribeSubmissionRecoveryChanges(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (
      !event.key ||
      event.key.startsWith(STORAGE_PREFIX) ||
      event.key.startsWith(PENDING_NEW_MEETING_PREFIX) ||
      event.key.startsWith(SUBMISSION_LEASE_PREFIX)
    ) {
      listener();
    }
  };
  const onCustom = () => listener();
  window.addEventListener("storage", onStorage);
  window.addEventListener(RECOVERY_CHANGE_EVENT, onCustom);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(RECOVERY_CHANGE_EVENT, onCustom);
  };
}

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

function normalizeTemplateScope(scope?: PendingTemplateScope): {
  templateIdKey: string;
  templateRevisionKey: string;
  normalizedTemplateId?: string;
  normalizedTemplateRevision?: number;
} {
  const rawTplId = typeof scope?.templateId === "string" ? scope.templateId.trim() : "";
  const rawRev = Number(scope?.templateRevision);
  const validRev = Number.isSafeInteger(rawRev) && rawRev >= 1 ? rawRev : undefined;
  return {
    templateIdKey: rawTplId || DEFAULT_TEMPLATE_SCOPE_KEY,
    templateRevisionKey: validRev !== undefined ? String(validRev) : "0",
    normalizedTemplateId: rawTplId || undefined,
    normalizedTemplateRevision: validRev,
  };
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

function sanitizeJsonValue(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "function" || typeof value === "symbol") return undefined;
  if (typeof File !== "undefined" && value instanceof File) return undefined;
  if (Array.isArray(value)) {
    const clean = value
      .map((item) => sanitizeJsonValue(item))
      .filter((item) => item !== undefined);
    return clean;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record)) {
      const sanitized = sanitizeJsonValue(record[key]);
      if (sanitized !== undefined) out[key] = sanitized;
    }
    return out;
  }
  return value;
}

export function sanitizeStorableFormValues(
  values: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  if (!values || typeof values !== "object" || Array.isArray(values)) return {};
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(values).sort()) {
    if (VOLATILE_STORAGE_VALUE_KEYS.has(key)) continue;
    const sanitized = sanitizeJsonValue(values[key]);
    if (sanitized !== undefined) {
      out[key] = sanitized;
    }
  }
  return out;
}

/**
 * Extracts a safe cloned dictionary of saved form values from a frozen intent
 * or pending new-meeting identity for exact UI restoration across refresh.
 */
export function extractRestorableFormValues(
  source: Pick<FrozenSubmissionIntent, "rawValues"> | Pick<PendingNewMeetingIdentity, "draftValues"> | null | undefined,
): Record<string, unknown> | null {
  if (!source) return null;
  const candidate =
    "rawValues" in source ? source.rawValues : "draftValues" in source ? source.draftValues : undefined;
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
  const sanitized = sanitizeStorableFormValues(candidate);
  return Object.keys(sanitized).length > 0 ? sanitized : null;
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

// In-memory set of currently running request IDs & meeting IDs within this tab
const inFlightRequests = new Set<string>();
const inFlightMeetings = new Set<string>();

// Capability cache for SQL-01 RPC availability (set false ONLY upon proven PGRST202 missing RPC)
let sql01CapabilityCache: {
  applyRpcAvailable?: boolean;
  applyScopedRpcAvailable?: boolean;
  readRpcAvailable?: boolean;
} = {};

export function resetSubmissionCapabilityCache(): void {
  sql01CapabilityCache = {};
}

/**
 * Persists a frozen submission intent into actor- and tenant-scoped storage.
 * Fails closed if browser storage cannot durably persist the intent.
 */
export function saveSubmissionIntent(intent: FrozenSubmissionIntent): void {
  if (typeof window === "undefined") return;
  const key = makeStorageKey(intent.tenantId, intent.actorUserId, intent.meetingId);
  try {
    const serialized = JSON.stringify(intent);
    sessionStorage.setItem(key, serialized);
    localStorage.setItem(key, serialized);
  } catch (err) {
    throw new Error(
      `Unable to persist durable meeting submission intent in browser storage (${err instanceof Error ? err.message : "storage error"}). Submission aborted to prevent duplicate writes.`,
    );
  }
  emitRecoveryChanged();
}

function parseStoredIntentRecord(
  raw: string,
  safeTenant: string | null,
  safeActor: string,
  safeMeeting: string,
): FrozenSubmissionIntent {
  const parsed = JSON.parse(raw) as FrozenSubmissionIntent;
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    typeof parsed.requestId !== "string" ||
    !parsed.requestId.trim() ||
    parsed.meetingId !== safeMeeting ||
    parsed.actorUserId !== safeActor ||
    normalizeTenantScope(parsed.tenantId) !== safeTenant
  ) {
    throw new Error("Stored durable meeting submission intent is invalid or mismatched.");
  }
  return parsed;
}

/**
 * Retrieves a stored submission intent by exact tenant, actor, and meeting ID.
 * Fails closed on storage read failure or corrupted/mismatched intent records.
 */
export function getSubmissionIntent(
  tenantId: string | null | undefined,
  actorUserId: string | null | undefined,
  meetingId: string,
): FrozenSubmissionIntent | null {
  if (typeof window === "undefined") return null;
  const safeTenant = normalizeTenantScope(tenantId);
  const safeActor = normalizeActorScope(actorUserId);
  const safeMeeting = typeof meetingId === "string" ? meetingId.trim() : "";
  const key = makeStorageKey(safeTenant, safeActor, safeMeeting);

  let sessionRaw: string | null = null;
  let localRaw: string | null = null;
  try {
    sessionRaw = sessionStorage.getItem(key);
    localRaw = localStorage.getItem(key);
  } catch (err) {
    throw new Error(
      `Unable to read durable meeting submission intent from browser storage (${err instanceof Error ? err.message : "storage error"}).`,
    );
  }

  if (sessionRaw === null && localRaw === null) return null;

  const sessionParsed =
    sessionRaw !== null ? parseStoredIntentRecord(sessionRaw, safeTenant, safeActor, safeMeeting) : null;
  const localParsed =
    localRaw !== null ? parseStoredIntentRecord(localRaw, safeTenant, safeActor, safeMeeting) : null;

  if (sessionParsed && localParsed) {
    const sTime = Date.parse(sessionParsed.updatedAt || "");
    const lTime = Date.parse(localParsed.updatedAt || "");
    if (!Number.isNaN(lTime) && (Number.isNaN(sTime) || lTime > sTime)) {
      return localParsed;
    }
    return sessionParsed;
  }
  return sessionParsed ?? localParsed;
}

/**
 * Clears a stored submission intent once verified readback succeeds.
 * Fails closed if browser storage cannot remove the stored intent.
 */
export function clearSubmissionIntent(
  tenantId: string | null | undefined,
  actorUserId: string | null | undefined,
  meetingId: string,
): void {
  if (typeof window === "undefined") return;
  const key = makeStorageKey(tenantId, actorUserId, meetingId);
  try {
    sessionStorage.removeItem(key);
    localStorage.removeItem(key);
  } catch (err) {
    throw new Error(
      `Unable to clear durable meeting submission intent from browser storage (${err instanceof Error ? err.message : "storage error"}).`,
    );
  }
  emitRecoveryChanged();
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
  if (
    intent.status === "frozen" ||
    intent.status === "submitting" ||
    intent.status === "rejected" ||
    intent.status === "failed"
  ) {
    return intent;
  }
  return null;
}

function makePendingNewMeetingKey(
  tenantId: string | null | undefined,
  actorUserId: string | null | undefined,
  templateScope?: PendingTemplateScope,
): string {
  const safeTenant = tenantScopeKey(normalizeTenantScope(tenantId));
  const safeActor = normalizeActorScope(actorUserId);
  const tpl = normalizeTemplateScope(templateScope);
  return `${PENDING_NEW_MEETING_PREFIX}${safeTenant}:${safeActor}:${tpl.templateIdKey}:${tpl.templateRevisionKey}`;
}

function parsePendingNewMeetingRecord(
  raw: string,
  safeTenant: string | null,
  safeActor: string,
  templateScope?: PendingTemplateScope,
): PendingNewMeetingIdentity {
  const parsed = JSON.parse(raw) as PendingNewMeetingIdentity;
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    typeof parsed.meetingId !== "string" ||
    !parsed.meetingId.trim() ||
    typeof parsed.requestId !== "string" ||
    !parsed.requestId.trim() ||
    parsed.actorUserId !== safeActor ||
    normalizeTenantScope(parsed.tenantId) !== safeTenant
  ) {
    throw new Error("Stored pending new-meeting identity is invalid or mismatched.");
  }
  if (templateScope) {
    const expected = normalizeTemplateScope(templateScope);
    const actual = normalizeTemplateScope({
      templateId: parsed.templateId,
      templateRevision: parsed.templateRevision,
    });
    if (
      actual.templateIdKey !== expected.templateIdKey ||
      actual.templateRevisionKey !== expected.templateRevisionKey
    ) {
      throw new Error("Stored pending new-meeting identity belongs to a different template revision.");
    }
  }
  return parsed;
}

export function getPendingNewMeetingIdentity(
  tenantId: string | null | undefined,
  actorUserId: string | null | undefined,
  templateScope?: PendingTemplateScope,
): PendingNewMeetingIdentity | null {
  if (typeof window === "undefined") return null;
  const safeTenant = normalizeTenantScope(tenantId);
  const safeActor = normalizeActorScope(actorUserId);
  const key = makePendingNewMeetingKey(safeTenant, safeActor, templateScope);

  let sessionRaw: string | null = null;
  let localRaw: string | null = null;
  try {
    sessionRaw = sessionStorage.getItem(key);
    localRaw = localStorage.getItem(key);
  } catch (err) {
    throw new Error(
      `Unable to read pending new-meeting identity from browser storage (${err instanceof Error ? err.message : "storage error"}).`,
    );
  }

  if (sessionRaw === null && localRaw === null) return null;

  const sessionParsed =
    sessionRaw !== null
      ? parsePendingNewMeetingRecord(sessionRaw, safeTenant, safeActor, templateScope)
      : null;
  const localParsed =
    localRaw !== null
      ? parsePendingNewMeetingRecord(localRaw, safeTenant, safeActor, templateScope)
      : null;

  if (sessionParsed && localParsed) {
    const sTime = Date.parse(sessionParsed.updatedAt || "");
    const lTime = Date.parse(localParsed.updatedAt || "");
    if (!Number.isNaN(lTime) && (Number.isNaN(sTime) || lTime > sTime)) {
      return localParsed;
    }
    return sessionParsed;
  }
  return sessionParsed ?? localParsed;
}

export function savePendingNewMeetingIdentity(identity: PendingNewMeetingIdentity): void {
  if (typeof window === "undefined") return;
  const safeTenant = normalizeTenantScope(identity.tenantId);
  const safeActor = normalizeActorScope(identity.actorUserId);
  if (!identity.meetingId.trim() || !identity.requestId.trim()) {
    throw new Error("Pending new-meeting identity requires non-empty meetingId and requestId.");
  }
  const tpl = normalizeTemplateScope({
    templateId: identity.templateId,
    templateRevision: identity.templateRevision,
  });
  const key = makePendingNewMeetingKey(safeTenant, safeActor, {
    templateId: tpl.normalizedTemplateId,
    templateRevision: tpl.normalizedTemplateRevision,
  });
  const normalizedDraftValues =
    identity.draftValues !== undefined ? sanitizeStorableFormValues(identity.draftValues) : undefined;
  const normalizedStep =
    typeof identity.currentStep === "number" &&
    Number.isSafeInteger(identity.currentStep) &&
    identity.currentStep >= 0
      ? identity.currentStep
      : undefined;
  try {
    const serialized = JSON.stringify({
      ...identity,
      tenantId: safeTenant,
      actorUserId: safeActor,
      meetingId: identity.meetingId.trim(),
      requestId: identity.requestId.trim(),
      ...(tpl.normalizedTemplateId ? { templateId: tpl.normalizedTemplateId } : {}),
      ...(tpl.normalizedTemplateRevision !== undefined
        ? { templateRevision: tpl.normalizedTemplateRevision }
        : {}),
      ...(normalizedDraftValues !== undefined ? { draftValues: normalizedDraftValues } : {}),
      ...(normalizedStep !== undefined ? { currentStep: normalizedStep } : {}),
    });
    sessionStorage.setItem(key, serialized);
    localStorage.setItem(key, serialized);
  } catch (err) {
    throw new Error(
      `Unable to persist pending new-meeting identity in browser storage (${err instanceof Error ? err.message : "storage error"}).`,
    );
  }
  emitRecoveryChanged();
}

export function clearPendingNewMeetingIdentity(
  tenantId: string | null | undefined,
  actorUserId: string | null | undefined,
  templateScope?: PendingTemplateScope,
): void {
  if (typeof window === "undefined") return;
  const key = makePendingNewMeetingKey(tenantId, actorUserId, templateScope);
  try {
    sessionStorage.removeItem(key);
    localStorage.removeItem(key);
  } catch (err) {
    throw new Error(
      `Unable to clear pending new-meeting identity from browser storage (${err instanceof Error ? err.message : "storage error"}).`,
    );
  }
  emitRecoveryChanged();
}

export function listPendingNewMeetingIdentities(
  tenantId: string | null | undefined,
  actorUserId: string | null | undefined,
): PendingNewMeetingIdentity[] {
  if (typeof window === "undefined") return [];
  const safeTenant = normalizeTenantScope(tenantId);
  const safeActor = normalizeActorScope(actorUserId);
  const scopePrefix = `${PENDING_NEW_MEETING_PREFIX}${tenantScopeKey(safeTenant)}:${safeActor}:`;
  const byKey = new Map<string, PendingNewMeetingIdentity>();

  const scanStorage = (store: Storage) => {
    for (let i = 0; i < store.length; i += 1) {
      const k = store.key(i);
      if (!k || !k.startsWith(scopePrefix)) continue;
      const raw = store.getItem(k);
      if (!raw) continue;
      try {
        const parsed = parsePendingNewMeetingRecord(raw, safeTenant, safeActor);
        const existing = byKey.get(k);
        if (!existing) {
          byKey.set(k, parsed);
        } else {
          const prevTime = Date.parse(existing.updatedAt || "");
          const nextTime = Date.parse(parsed.updatedAt || "");
          if (!Number.isNaN(nextTime) && (Number.isNaN(prevTime) || nextTime > prevTime)) {
            byKey.set(k, parsed);
          }
        }
      } catch {
        // Skip invalid entries during directory listing; exact getPendingNewMeetingIdentity remains fail-closed
      }
    }
  };

  try {
    scanStorage(sessionStorage);
    scanStorage(localStorage);
  } catch (err) {
    throw new Error(
      `Unable to list pending new-meeting identities (${err instanceof Error ? err.message : "storage error"}).`,
    );
  }

  return Array.from(byKey.values()).sort((a, b) =>
    (b.updatedAt || "").localeCompare(a.updatedAt || ""),
  );
}

export function listAllPendingNewMeetingIdentitiesForActor(
  actorUserId: string | null | undefined,
): PendingNewMeetingIdentity[] {
  if (typeof window === "undefined") return [];
  const safeActor = normalizeActorScope(actorUserId);
  const byKey = new Map<string, PendingNewMeetingIdentity>();

  const scanStorage = (store: Storage) => {
    for (let i = 0; i < store.length; i += 1) {
      const k = store.key(i);
      if (!k || !k.startsWith(PENDING_NEW_MEETING_PREFIX)) continue;
      const raw = store.getItem(k);
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw) as PendingNewMeetingIdentity;
        if (
          !parsed ||
          typeof parsed !== "object" ||
          Array.isArray(parsed) ||
          typeof parsed.meetingId !== "string" ||
          !parsed.meetingId.trim() ||
          typeof parsed.requestId !== "string" ||
          !parsed.requestId.trim() ||
          parsed.actorUserId !== safeActor
        ) {
          continue;
        }
        const existing = byKey.get(k);
        if (!existing) {
          byKey.set(k, parsed);
        } else {
          const prevTime = Date.parse(existing.updatedAt || "");
          const nextTime = Date.parse(parsed.updatedAt || "");
          if (!Number.isNaN(nextTime) && (Number.isNaN(prevTime) || nextTime > prevTime)) {
            byKey.set(k, parsed);
          }
        }
      } catch {
        // Ignore malformed record in directory scan
      }
    }
  };

  try {
    scanStorage(sessionStorage);
    scanStorage(localStorage);
  } catch (err) {
    throw new Error(
      `Unable to list pending new-meeting identities (${err instanceof Error ? err.message : "storage error"}).`,
    );
  }

  return Array.from(byKey.values()).sort((a, b) =>
    (b.updatedAt || "").localeCompare(a.updatedAt || ""),
  );
}

export function ensurePendingNewMeetingIdentity(params: {
  tenantId: string | null | undefined;
  actorUserId: string | null | undefined;
  allocateMeetingId: () => string;
  templateId?: string;
  templateRevision?: number;
  templateKey?: string;
  templateTitle?: string;
}): PendingNewMeetingIdentity {
  const safeTenant = normalizeTenantScope(params.tenantId);
  const safeActor = normalizeActorScope(params.actorUserId);
  const templateScope: PendingTemplateScope = {
    templateId: params.templateId,
    templateRevision: params.templateRevision,
  };
  const existing = getPendingNewMeetingIdentity(safeTenant, safeActor, templateScope);
  if (existing) {
    const pendingIntent = getSubmissionIntent(safeTenant, safeActor, existing.meetingId);
    if (pendingIntent && pendingIntent.requestId !== existing.requestId) {
      const reconciled: PendingNewMeetingIdentity = {
        ...existing,
        requestId: pendingIntent.requestId,
        ...(pendingIntent.rawValues ? { draftValues: pendingIntent.rawValues } : {}),
        ...(pendingIntent.currentStep !== undefined
          ? { currentStep: pendingIntent.currentStep }
          : {}),
        updatedAt: new Date().toISOString(),
      };
      savePendingNewMeetingIdentity(reconciled);
      return reconciled;
    }
    return existing;
  }

  const allocatedMeetingId = String(params.allocateMeetingId() ?? "").trim();
  if (!allocatedMeetingId) {
    throw new Error("Unable to allocate a meeting ID for pending new meeting.");
  }
  const tpl = normalizeTemplateScope(templateScope);
  const now = new Date().toISOString();
  const created: PendingNewMeetingIdentity = {
    meetingId: allocatedMeetingId,
    requestId: crypto.randomUUID(),
    tenantId: safeTenant,
    actorUserId: safeActor,
    ...(tpl.normalizedTemplateId ? { templateId: tpl.normalizedTemplateId } : {}),
    ...(tpl.normalizedTemplateRevision !== undefined
      ? { templateRevision: tpl.normalizedTemplateRevision }
      : {}),
    ...(params.templateKey ? { templateKey: params.templateKey } : {}),
    ...(params.templateTitle ? { templateTitle: params.templateTitle } : {}),
    createdAt: now,
    updatedAt: now,
  };
  savePendingNewMeetingIdentity(created);
  return created;
}

export function updatePendingNewMeetingDraftState(params: {
  tenantId: string | null | undefined;
  actorUserId: string | null | undefined;
  templateId?: string | null;
  templateRevision?: number | null;
  draftValues?: Record<string, unknown>;
  currentStep?: number;
  requestId?: string;
}): PendingNewMeetingIdentity | null {
  if (typeof window === "undefined") return null;
  const safeTenant = normalizeTenantScope(params.tenantId);
  const safeActor = normalizeActorScope(params.actorUserId);
  const scope: PendingTemplateScope = {
    templateId: params.templateId,
    templateRevision: params.templateRevision,
  };
  const existing = getPendingNewMeetingIdentity(safeTenant, safeActor, scope);
  if (!existing) return null;

  const next: PendingNewMeetingIdentity = {
    ...existing,
    ...(params.requestId && params.requestId.trim() ? { requestId: params.requestId.trim() } : {}),
    ...(params.draftValues !== undefined
      ? { draftValues: sanitizeStorableFormValues(params.draftValues) }
      : {}),
    ...(typeof params.currentStep === "number" &&
    Number.isSafeInteger(params.currentStep) &&
    params.currentStep >= 0
      ? { currentStep: params.currentStep }
      : {}),
    updatedAt: new Date().toISOString(),
  };
  savePendingNewMeetingIdentity(next);
  return next;
}

// ─── Multi-tab Cross-Tab Lease Management ────────────────────────────────────

function makeLeaseKeys(
  tenantId: string | null,
  actorUserId: string,
  requestId: string,
  meetingId: string,
): [string, string] {
  const safeTenant = tenantScopeKey(tenantId);
  return [
    `${SUBMISSION_LEASE_PREFIX}${safeTenant}:${actorUserId}:req:${requestId}`,
    `${SUBMISSION_LEASE_PREFIX}${safeTenant}:${actorUserId}:mtg:${meetingId}`,
  ];
}

function readLeaseRecord(key: string): SubmissionLeaseRecord | null {
  if (typeof window === "undefined") return null;
  const raw = localStorage.getItem(key);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as SubmissionLeaseRecord;
    if (
      !parsed ||
      typeof parsed.tabId !== "string" ||
      typeof parsed.expiresAt !== "number"
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function getActiveSubmissionLease(params: {
  tenantId: string | null | undefined;
  actorUserId: string | null | undefined;
  requestId?: string;
  meetingId: string;
}): SubmissionLeaseRecord | null {
  if (typeof window === "undefined") return null;
  const safeTenant = normalizeTenantScope(params.tenantId);
  const safeActor = normalizeActorScope(params.actorUserId);
  const now = Date.now();
  const keys = params.requestId
    ? makeLeaseKeys(safeTenant, safeActor, params.requestId, params.meetingId)
    : [`${SUBMISSION_LEASE_PREFIX}${tenantScopeKey(safeTenant)}:${safeActor}:mtg:${params.meetingId}`];
  for (const key of keys) {
    const lease = readLeaseRecord(key);
    if (lease && lease.expiresAt > now) {
      return lease;
    }
  }
  return null;
}

function acquireCrossTabLeases(params: {
  tenantId: string | null;
  actorUserId: string;
  requestId: string;
  meetingId: string;
  tabId: string;
  ttlMs: number;
}): () => void {
  if (typeof window === "undefined") return () => {};
  const keys = makeLeaseKeys(
    params.tenantId,
    params.actorUserId,
    params.requestId,
    params.meetingId,
  );
  const now = Date.now();
  for (const key of keys) {
    const existing = readLeaseRecord(key);
    if (existing && existing.expiresAt > now && existing.tabId !== params.tabId) {
      throw new Error(
        `Another browser tab is currently submitting meeting ${params.meetingId}. Wait for it to complete and verify its saved state.`,
      );
    }
  }

  const writeLease = (ts: number) => {
    const record: SubmissionLeaseRecord = {
      tabId: params.tabId,
      requestId: params.requestId,
      meetingId: params.meetingId,
      tenantId: params.tenantId,
      actorUserId: params.actorUserId,
      acquiredAt: new Date(ts).toISOString(),
      expiresAt: ts + params.ttlMs,
    };
    const serialized = JSON.stringify(record);
    for (const key of keys) {
      localStorage.setItem(key, serialized);
    }
  };

  try {
    writeLease(now);
    for (const key of keys) {
      const verified = readLeaseRecord(key);
      if (!verified || verified.tabId !== params.tabId) {
        throw new Error(
          `Another browser tab acquired the submission lock for meeting ${params.meetingId}.`,
        );
      }
    }
  } catch (err) {
    // Clean up any partial key written by this tab
    for (const key of keys) {
      const current = readLeaseRecord(key);
      if (current?.tabId === params.tabId) {
        try {
          localStorage.removeItem(key);
        } catch {
          // Ignore cleanup error on storage failure
        }
      }
    }
    throw err instanceof Error
      ? err
      : new Error("Unable to acquire cross-tab submission lease.");
  }

  emitRecoveryChanged();

  const heartbeatInterval = Math.min(
    LEASE_HEARTBEAT_INTERVAL_MS,
    Math.max(100, Math.floor(params.ttlMs / 3)),
  );
  const timer = setInterval(() => {
    try {
      for (const key of keys) {
        const current = readLeaseRecord(key);
        if (current?.tabId !== params.tabId) return;
      }
      writeLease(Date.now());
    } catch {
      // Heartbeat storage failure will naturally expire TTL cleanly
    }
  }, heartbeatInterval);

  return () => {
    clearInterval(timer);
    let changed = false;
    for (const key of keys) {
      try {
        const current = readLeaseRecord(key);
        if (!current || current.tabId === params.tabId) {
          localStorage.removeItem(key);
          changed = true;
        }
      } catch {
        // Keep cleanup non-throwing in finally
      }
    }
    if (changed) emitRecoveryChanged();
  };
}

export interface PrepareSubmissionIntentParams {
  meetingId: string;
  tenantId: string | null;
  actorUserId: string;
  requestId?: string;
  operations: BatchOperation[];
  childIds: DeterministicChildIds;
  rawValues: Record<string, unknown>;
  currentStep?: number;
  templateMetadata?: SubmissionTemplateMetadata;
}

/**
 * Prepares and freezes a submission intent, ensuring frozen request ID and replay integrity.
 * Preserves exact rawValues and currentStep for full restoration after refresh.
 * Permits editing & minting a fresh requestId after a definitive pre-commit rejection ("rejected" & !ambiguous),
 * while strictly blocking value edits on unresolved/ambiguous submissions.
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
  const frozenRawValues = sanitizeStorableFormValues(params.rawValues);
  const frozenStep =
    typeof params.currentStep === "number" &&
    Number.isSafeInteger(params.currentStep) &&
    params.currentStep >= 0
      ? params.currentStep
      : typeof params.rawValues._current_step === "number" &&
          Number.isSafeInteger(params.rawValues._current_step) &&
          params.rawValues._current_step >= 0
        ? params.rawValues._current_step
        : undefined;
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
    if (existing.payloadFingerprint !== currentFingerprint) {
      const isUnresolvedOrAmbiguous =
        existing.status === "submitting" ||
        existing.status === "failed" ||
        existing.ambiguous === true;
      if (isUnresolvedOrAmbiguous) {
        throw new Error(
          `Unresolved meeting submission (${existing.requestId}) is still pending recovery. Retry or reconcile the existing submission before changing values and generating a new request.`,
        );
      }
      // Strictly unsubmitted ("frozen") or definitively rejected pre-commit ("rejected" && !ambiguous)
      // edits clear the stale request so a clean new requestId is minted.
      clearSubmissionIntent(safeTenant, safeActor, safeMeeting);
    } else {
      const priorAmbiguous =
        existing.ambiguous === true ||
        existing.status === "failed" ||
        existing.status === "submitting";
      const updated: FrozenSubmissionIntent = {
        ...existing,
        rawValues: existing.rawValues ?? frozenRawValues,
        ...(existing.currentStep !== undefined
          ? {}
          : frozenStep !== undefined
            ? { currentStep: frozenStep }
            : {}),
        status:
          existing.status === "submitting" &&
          (inFlightRequests.has(existing.requestId) ||
            Boolean(
              getActiveSubmissionLease({
                tenantId: safeTenant,
                actorUserId: safeActor,
                requestId: existing.requestId,
                meetingId: safeMeeting,
              }),
            ))
            ? "submitting"
            : existing.status === "failed"
              ? "failed"
              : existing.status === "rejected" && existing.ambiguous !== true
                ? "rejected"
                : "frozen",
        ambiguous: priorAmbiguous,
        updatedAt: new Date().toISOString(),
        retryCount: existing.retryCount + 1,
      };
      if (!inFlightRequests.has(existing.requestId)) {
        saveSubmissionIntent(updated);
      }
      return updated;
    }
  }

  const finalRequestId =
    existing &&
    existing.status === "rejected" &&
    existing.ambiguous !== true &&
    params.requestId === existing.requestId
      ? crypto.randomUUID()
      : params.requestId || crypto.randomUUID();
  if (frozenOps[0]?.entity_key === "bms.meetings" && frozenOps[0].payload) {
    frozenOps[0].payload.request_id = finalRequestId;
  }

  const intent: FrozenSubmissionIntent = {
    requestId: finalRequestId,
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
    rawValues: frozenRawValues,
    ...(frozenStep !== undefined ? { currentStep: frozenStep } : {}),
    retryCount: 0,
    ambiguous: false,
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

  const isStructuredPgrst202 = rawCode === "PGRST202";

  const isMissingRpc =
    !hasEmbeddedSqlState &&
    isStructuredPgrst202 &&
    (status === undefined || status === 404 || status === 400);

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

/**
 * Determines whether a failed apply attempt is a 100% deterministic pre-commit rejection
 * (so zero DB changes occurred and the user can safely edit fields and mint a new request).
 * Never returns true when prior state was ambiguous, after post-write ACK, on timeouts/5xx,
 * or on already-committed/concurrency errors (23505, 40001, 40P01, 55000, 57014, or 22023 "already committed").
 */
export function isDefinitivePreCommitRejection(
  error: unknown,
  context: { wasPreviouslyAmbiguous: boolean; postCommitStarted: boolean },
): boolean {
  if (context.wasPreviouslyAmbiguous || context.postCommitStarted) return false;
  if (!error || typeof error !== "object") return false;
  const record = error as {
    httpStatus?: number;
    sqlState?: string;
    code?: string;
    message?: string;
  };
  const status = record.httpStatus;
  if (
    typeof status !== "number" ||
    status < 400 ||
    status >= 500 ||
    status === 408 ||
    status === 429
  ) {
    return false;
  }

  const sqlState = typeof record.sqlState === "string" ? record.sqlState.trim() : "";
  const code = typeof record.code === "string" ? record.code.trim() : "";
  const message = typeof record.message === "string" ? record.message : "";

  if (code === "PGRST202") return false;
  if (sqlState === "23505" || sqlState === "40001" || sqlState === "40P01" || sqlState === "55000" || sqlState === "57014") {
    return false;
  }
  if (sqlState === "22023") {
    if (/already committed|committed submission|nested meeting/i.test(message)) {
      return false;
    }
    return true;
  }
  if (DEFINITIVE_PRE_COMMIT_SQLSTATES.has(sqlState)) {
    return true;
  }
  if (status === 401 || status === 403 || code === "PGRST301") {
    return true;
  }
  return false;
}

interface SqlChildRefEntry {
  entity_key: string;
  record_id: string;
  action: "create" | "update" | "delete";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function verifyCommittedReceipt(
  body: unknown,
  intent: FrozenSubmissionIntent,
  effectiveTenantId: string | null,
  requireReplayedBoolean: boolean,
): { appliedCount: number; hasExplicitChildRefs: boolean } {
  if (!isPlainObject(body)) {
    throw new Error("Meeting submission RPC returned an invalid or non-committed receipt.");
  }

  const receipt = body;
  if (receipt.state !== "committed") {
    throw new Error(
      `Meeting submission RPC did not confirm state="committed" (received "${String(receipt.state ?? "unknown")}").`,
    );
  }

  if (typeof receipt.request_id !== "string" || receipt.request_id !== intent.requestId) {
    throw new Error(
      `SQL receipt request_id mismatch (expected ${intent.requestId}, got ${String(receipt.request_id ?? "missing")}).`,
    );
  }

  if (!Object.prototype.hasOwnProperty.call(receipt, "tenant_id") || receipt.tenant_id === undefined) {
    throw new Error("SQL receipt tenant_id is missing.");
  }
  if (receipt.tenant_id !== null && typeof receipt.tenant_id !== "string") {
    throw new Error("SQL receipt tenant_id has invalid type.");
  }
  const receiptTenant =
    receipt.tenant_id === null ? null : normalizeTenantScope(receipt.tenant_id);
  if (receiptTenant !== effectiveTenantId) {
    throw new Error("SQL receipt tenant_id did not match the authorized tenant scope.");
  }

  if (typeof receipt.meeting_id !== "string" || receipt.meeting_id !== intent.meetingId) {
    throw new Error(
      `SQL receipt meeting_id mismatch (expected ${intent.meetingId}, got ${String(receipt.meeting_id ?? "missing")}).`,
    );
  }

  const firstOp = intent.operations[0];
  const expectedRecordId =
    firstOp?.record_id ??
    (firstOp?.payload && typeof firstOp.payload.id === "string" ? firstOp.payload.id : undefined) ??
    intent.meetingId;
  if (typeof receipt.record_id !== "string" || receipt.record_id !== expectedRecordId) {
    throw new Error(
      `SQL receipt record_id mismatch (expected ${expectedRecordId}, got ${String(receipt.record_id ?? "missing")}).`,
    );
  }

  if (!firstOp || receipt.operation !== firstOp.action) {
    throw new Error(
      `SQL receipt operation mismatch (expected ${String(firstOp?.action ?? "unknown")}, got ${String(receipt.operation ?? "missing")}).`,
    );
  }

  if (
    typeof receipt.batch_size !== "number" ||
    !Number.isSafeInteger(receipt.batch_size) ||
    receipt.batch_size !== intent.operations.length
  ) {
    throw new Error(
      `SQL receipt batch_size (${String(receipt.batch_size ?? "missing")}) did not match expected (${intent.operations.length}).`,
    );
  }

  if (requireReplayedBoolean && typeof receipt.replayed !== "boolean") {
    throw new Error("SQL apply receipt did not return boolean replayed flag.");
  }

  if (!isPlainObject(receipt.child_refs)) {
    throw new Error("SQL receipt child_refs must be a keyed object.");
  }

  const expectedChildMap = new Map<string, SqlChildRefEntry>();
  for (const op of intent.operations.slice(1)) {
    const childRecordId =
      op.record_id ??
      (op.payload && typeof op.payload.id === "string" ? op.payload.id : undefined);
    if (!childRecordId) {
      throw new Error(`Child operation for ${op.entity_key} is missing record_id.`);
    }
    expectedChildMap.set(`${op.entity_key}:${childRecordId}`, {
      entity_key: op.entity_key,
      record_id: childRecordId,
      action: op.action,
    });
  }

  const childRefsObj = receipt.child_refs;
  const actualKeys = Object.keys(childRefsObj).sort();
  const expectedKeys = Array.from(expectedChildMap.keys()).sort();
  if (JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys)) {
    throw new Error(
      `SQL receipt child_refs key mismatch (expected ${expectedKeys.length}, got ${actualKeys.length}).`,
    );
  }

  for (const [refKey, expectedEntry] of expectedChildMap.entries()) {
    const actualEntry = childRefsObj[refKey];
    if (!isPlainObject(actualEntry)) {
      throw new Error(`SQL receipt child_refs entry "${refKey}" is invalid.`);
    }
    if (
      actualEntry.entity_key !== expectedEntry.entity_key ||
      actualEntry.record_id !== expectedEntry.record_id ||
      actualEntry.action !== expectedEntry.action ||
      typeof actualEntry.created_at !== "string" ||
      actualEntry.created_at.trim().length === 0
    ) {
      throw new Error(`SQL receipt child_refs entry "${refKey}" failed field verification.`);
    }
  }

  const assertDeterministicIdsPresent = (entityKey: string, ids: string[]) => {
    for (const id of ids) {
      const entry = childRefsObj[`${entityKey}:${id}`];
      if (!isPlainObject(entry) || entry.action === "delete") {
        throw new Error(`SQL receipt child_refs missing active ${entityKey} record "${id}".`);
      }
    }
  };

  assertDeterministicIdsPresent("bms.meetingParticipantLinks", intent.childIds.participantLinkIds);
  assertDeterministicIdsPresent("bms.participants", intent.childIds.participantIds);
  assertDeterministicIdsPresent("bms.rsvp", intent.childIds.rsvpIds);
  assertDeterministicIdsPresent("bms.meetingAgendaLinks", intent.childIds.agendaLinkIds);
  assertDeterministicIdsPresent("bms.meetingDocumentLinks", intent.childIds.documentLinkIds);

  return { appliedCount: receipt.batch_size, hasExplicitChildRefs: true };
}

export interface ExecuteSubmissionOptions {
  intent: FrozenSubmissionIntent;
  onVerifyReadback: (intent: FrozenSubmissionIntent) => Promise<boolean>;
  onRefreshRegistries?: () => Promise<void>;
  /** Tenant-scoped submissions cannot fall back to a legacy global write. */
  requireAuthoritativeRpc?: boolean;
  /** Verify the full canonical snapshot even when SQL returns child references. */
  requireExactReadback?: boolean;
  /** Optional browser-tab identifier override for multi-tab concurrency tests. */
  tabId?: string;
  /** Optional cross-tab lease TTL override (defaults to 30s). */
  leaseTtlMs?: number;
}

export interface SubmissionReceipt {
  success: boolean;
  meetingId: string;
  requestId: string;
  appliedOperationsCount: number;
  confirmedViaRpc: boolean;
}

/**
 * Executes a durable meeting submission with capability-gating and multi-tab lease coordination:
 * - Protects against duplicate concurrent in-flight submissions within and across tabs
 * - Invokes convay_apply_meeting_submission(p_request_id, p_tenant_id, p_ops) when deployed
 * - Falls back ONLY when RPC is proven missing via structured PGRST202 before any write and never after ambiguity
 * - Distinguishes deterministic pre-commit rejections ("rejected", ambiguous=false) from ambiguous failures
 * - Verifies committed receipt (state=committed, batch_size, operation, request/tenant/meeting/record, child_refs)
 * - Clears durable intent only upon verified success.
 */
export async function executeDurableMeetingSubmission(
  options: ExecuteSubmissionOptions,
): Promise<SubmissionReceipt> {
  const {
    intent,
    onVerifyReadback,
    onRefreshRegistries,
    requireAuthoritativeRpc = false,
    requireExactReadback = false,
    tabId = CURRENT_TAB_ID,
    leaseTtlMs = DEFAULT_LEASE_TTL_MS,
  } = options;

  const effectiveTenantId = normalizeTenantScope(intent.tenantId);
  const safeActor = normalizeActorScope(intent.actorUserId);

  if (inFlightRequests.has(intent.requestId) || inFlightMeetings.has(intent.meetingId)) {
    throw new Error(
      "A submission is already in progress for this meeting request. Please wait for confirmation.",
    );
  }

  // Re-check latest stored intent across tabs before touching locks or network
  const latestStored = getSubmissionIntent(effectiveTenantId, safeActor, intent.meetingId);
  if (latestStored?.status === "succeeded") {
    throw new Error(
      `Meeting ${intent.meetingId} was already confirmed in another session. Refresh the register to view it.`,
    );
  }
  const activeLease = getActiveSubmissionLease({
    tenantId: effectiveTenantId,
    actorUserId: safeActor,
    requestId: intent.requestId,
    meetingId: intent.meetingId,
  });
  if (activeLease && activeLease.tabId !== tabId) {
    throw new Error(
      `Another browser tab is currently submitting meeting ${intent.meetingId}. Wait for it to finish and check its status.`,
    );
  }
  if (
    latestStored &&
    latestStored.requestId !== intent.requestId &&
    (latestStored.status === "submitting" ||
      latestStored.status === "failed" ||
      latestStored.ambiguous === true)
  ) {
    throw new Error(
      `Another submission request (${latestStored.requestId}) for meeting ${intent.meetingId} is unresolved. Recover it before sending a new request.`,
    );
  }

  const priorStatus = latestStored?.status ?? intent.status;
  const priorAmbiguous = latestStored?.ambiguous === true || intent.ambiguous === true;
  const priorUpdatedAt = intent.updatedAt;
  const wasPreviouslyAmbiguous =
    priorAmbiguous || priorStatus === "failed" || priorStatus === "submitting";
  let dispatchStarted = false;
  let postCommitStarted = false;
  let releaseCrossTabLeases: (() => void) | null = null;

  inFlightRequests.add(intent.requestId);
  inFlightMeetings.add(intent.meetingId);
  try {
    releaseCrossTabLeases = acquireCrossTabLeases({
      tenantId: effectiveTenantId,
      actorUserId: safeActor,
      requestId: intent.requestId,
      meetingId: intent.meetingId,
      tabId,
      ttlMs: leaseTtlMs,
    });

    intent.status = "submitting";
    intent.ambiguous = true;
    intent.updatedAt = new Date().toISOString();
    saveSubmissionIntent(intent);

    let confirmedViaRpc = false;
    let appliedCount = 0;
    dispatchStarted = true;

    // ── 1. Capability-gated RPC Attempt: convay_apply_meeting_submission ────────
    const applyCapability = effectiveTenantId ? "applyScopedRpcAvailable" : "applyRpcAvailable";
    const applyRpc = effectiveTenantId ? "convay_apply_scoped_meeting_submission" : "convay_apply_meeting_submission";
    if (sql01CapabilityCache[applyCapability] !== false) {
      let rpcRes: Response | undefined;
      try {
        const rpcPayload = {
          p_request_id: intent.requestId,
          p_tenant_id: effectiveTenantId,
          p_ops: intent.operations,
        };
        rpcRes = await convayAuth.authenticatedRequest(
          "/rest/v1/rpc/" + applyRpc,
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
          sql01CapabilityCache[applyCapability] = false;
        } else {
          // Never fallback after SQLSTATE, generic 404, 401/403/409/422/5xx, timeout, or ambiguous error
          throw classified.error;
        }
      }

      if (rpcRes) {
        if (rpcRes.ok) {
          postCommitStarted = true;
          const body: unknown = await rpcRes.json().catch(() => null);
          const verified = verifyCommittedReceipt(body, intent, effectiveTenantId, true);
          appliedCount = verified.appliedCount;
          confirmedViaRpc = true;
          sql01CapabilityCache[applyCapability] = true;
        } else {
          const errBody: unknown = await rpcRes.json().catch(() => null);
          const classified = classifyRpcFailure(
            rpcRes.status,
            errBody,
            `Meeting submission RPC failed with status ${rpcRes.status}`,
          );
          if (classified.isMissingRpc) {
            sql01CapabilityCache[applyCapability] = false;
          } else {
            throw classified.error;
          }
        }
      }
    }

    // ── 2. Fallback to convayAuth.applyBatch ONLY when RPC proven unavailable via PGRST202
    //       AND there has never been a prior ambiguous attempt for this intent ──────────
    if (!confirmedViaRpc) {
      if (wasPreviouslyAmbiguous) {
        throw new Error(
          "Previous submission state is uncertain and idempotent SQL-01 recovery is unavailable. Legacy batch retry is blocked to prevent duplicate meeting records.",
        );
      }
      if (requireAuthoritativeRpc || effectiveTenantId)
        throw new Error("Authoritative tenant-scoped meeting submission is unavailable. No legacy batch was sent.");
      try {
        appliedCount = await convayAuth.applyBatch(intent.operations);
      } catch (batchErr: unknown) {
        const classified = classifyRpcFailure(
          undefined,
          null,
          "Batch submission failed.",
          batchErr,
        );
        throw classified.error;
      }
      postCommitStarted = true;
      if (appliedCount !== intent.operations.length) {
        throw new Error("The meeting transaction was not completely confirmed by SQL.");
      }
    }

    // ── 3. Refresh registries ───────────────────────────────────────────────────
    postCommitStarted = true;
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

    // Verify actual persisted parent + child records when read RPC is unavailable via PGRST202
    if (!readbackChildRefsConfirmed || requireExactReadback) {
      const verified = await onVerifyReadback(intent);
      if (!verified) {
        throw new Error(
          "Meeting readback verification failed. Persisted meeting or child records did not match expected submission.",
        );
      }
    }

    // ── 5. Clean up durable intent upon verified success ────────────────────────
    intent.status = "succeeded";
    intent.ambiguous = false;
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
    if (!dispatchStarted && !wasPreviouslyAmbiguous) {
      intent.status = priorStatus;
      intent.ambiguous = priorAmbiguous;
      intent.updatedAt = priorUpdatedAt;
      throw error;
    }

    const definitiveRejection = isDefinitivePreCommitRejection(error, {
      wasPreviouslyAmbiguous,
      postCommitStarted,
    });

    if (definitiveRejection) {
      const errRecord = error as { sqlState?: string; code?: string; message?: string };
      intent.status = "rejected";
      intent.ambiguous = false;
      intent.rejectionCode = errRecord.sqlState || errRecord.code;
      intent.errorMessage = error instanceof Error ? error.message : "Submission was rejected.";
      intent.updatedAt = new Date().toISOString();
    } else {
      intent.status = "failed";
      intent.ambiguous = true;
      intent.errorMessage = error instanceof Error ? error.message : "Unknown submission failure";
      intent.updatedAt = new Date().toISOString();
    }

    try {
      saveSubmissionIntent(intent);
    } catch (storageErr) {
      const baseMsg = error instanceof Error ? error.message : "Unknown submission failure";
      const storageMsg =
        storageErr instanceof Error ? storageErr.message : "Unable to persist failure state.";
      throw new Error(`${baseMsg} (${storageMsg})`);
    }
    throw error;
  } finally {
    if (releaseCrossTabLeases) {
      releaseCrossTabLeases();
    }
    inFlightRequests.delete(intent.requestId);
    inFlightMeetings.delete(intent.meetingId);
  }
}
