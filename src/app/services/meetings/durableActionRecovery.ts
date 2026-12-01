/**
 * Durable Actor/Tenant/Record-Scoped Action Recovery & Deterministic Identity Service.
 *
 * Ensures modal and lifecycle mutations survive:
 * - Page reloads and browser restarts (persisted to both sessionStorage & localStorage)
 * - Modal close & reopen
 * - Interrupted mid-flight requests (status="submitting" recovered as ambiguous)
 * - Lost HTTP responses (status="ambiguous" reuses the exact frozen requestId)
 *
 * Strictly scoped by (tenantId, actorUserId, recordId, actionKey) so recovery
 * never leaks across tenants, users, or records.
 */
import { convayAuth } from "../supabase/convayAuth";
import { readAccessSnapshot } from "../supabase/convayAccess";
import {
  isDefinitivePreCommitRejection,
  normalizeTenantScope,
} from "./submissionIntentRecovery";

export interface AtomicBatchOp {
  entity_key: string;
  action: "create" | "update" | "delete";
  record_id?: string;
  payload?: { id?: string; [key: string]: unknown };
}

export type DurableActionStatus = "pending" | "submitting" | "ambiguous" | "rejected";

export interface DurableActionScope {
  tenantId: string | null;
  actorUserId: string;
  recordId: string;
  actionKey: string;
}

export interface DurableActionIntent {
  requestId: string;
  tenantId: string | null;
  actorUserId: string;
  recordId: string;
  actionKey: string;
  payloadFingerprint: string;
  expectedRevision?: number | null;
  status: DurableActionStatus;
  retryCount: number;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

const ACTION_INTENT_PREFIX = "convay:meeting_action_intent:";
const ACTION_LEASE_PREFIX = "convay:meeting_action_lease:";
const ACTION_RECOVERY_EVENT = "convay:meeting-action-recovery-updated";
const SESSION_KEY = "convay.supabase.session.v1";
const GLOBAL_TENANT_KEY = "__global__";
const ACTION_LEASE_TTL_MS = 30_000;
const TAB_OWNER_ID =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? `tab-${crypto.randomUUID()}`
    : `tab-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;

function emitActionRecoveryChanged(): void {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  try {
    if (typeof CustomEvent === "function") {
      window.dispatchEvent(new CustomEvent(ACTION_RECOVERY_EVENT));
    }
  } catch {
    // Non-fatal in minimal test environments
  }
}

export function subscribeDurableActionChanges(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (
      !event.key ||
      event.key.startsWith(ACTION_INTENT_PREFIX) ||
      event.key.startsWith(ACTION_LEASE_PREFIX)
    ) {
      listener();
    }
  };
  const onCustom = () => listener();
  window.addEventListener("storage", onStorage);
  window.addEventListener(ACTION_RECOVERY_EVENT, onCustom);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(ACTION_RECOVERY_EVENT, onCustom);
  };
}

/**
 * Generates a compact, deterministic hex token from a scope + requestId.
 * Identical across retries of the same user intent; zero reliance on wall-clock clocks.
 */
export function deterministicToken(scope: string, requestId: string): string {
  const input = `${scope}::${requestId}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const part2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `${part1}${part2}`.slice(0, 12).toUpperCase();
}

/**
 * Produces a stable, collision-resistant entity ID bound to a caller's requestId.
 * Re-submitting the same requestId produces the exact same ID, preventing duplicates on retry.
 */
export function stableRecordId(prefix: string, scope: string, requestId: string): string {
  const cleanPrefix = prefix.replace(/[^A-Za-z0-9_-]/g, "").toUpperCase() || "REC";
  const cleanScope = scope.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || "SCOPE";
  return `${cleanPrefix}-${cleanScope}-${deterministicToken(`${cleanPrefix}:${scope}`, requestId)}`;
}

export function createActionRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `req-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

export async function commitAtomicBatch(ops: AtomicBatchOp[]): Promise<number> {
  return convayAuth.applyBatch(ops);
}

/**
 * Resolves the authenticated actor user ID from explicit input or the stored Convay auth session.
 */
export function resolveActorScopeId(explicitActorUserId?: string | null): string {
  const explicit = typeof explicitActorUserId === "string" ? explicitActorUserId.trim() : "";
  if (explicit && explicit !== "current_user" && explicit !== "anonymous") {
    return explicit;
  }
  if (typeof window !== "undefined") {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY) ?? localStorage.getItem(SESSION_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { userId?: unknown };
        if (typeof parsed.userId === "string" && parsed.userId.trim()) {
          return parsed.userId.trim();
        }
      }
    } catch {
      // Ignore storage read errors here; durable storage layer handles errors explicitly
    }
  }
  return "";
}

/**
 * Resolves the authoritative tenant context for a meeting operation:
 * 1. Explicit tenantId argument (including explicit null for global scope)
 * 2. Meeting record's own `tenant_id`
 * 3. Server-verified `company_admin_tenant_ids[0]` when non-super-admin has a single tenant scope
 * 4. Otherwise `null` (global scope). Never guesses `"default_tenant"`.
 */
export function resolveMeetingTenantId(
  explicitTenantId?: string | null,
  meeting?: Record<string, unknown> | null,
): string | null {
  if (explicitTenantId !== undefined) {
    return normalizeTenantScope(explicitTenantId);
  }
  const recordTenant =
    meeting && typeof meeting.tenant_id === "string" && meeting.tenant_id.trim()
      ? meeting.tenant_id.trim()
      : null;
  if (recordTenant) {
    return normalizeTenantScope(recordTenant);
  }
  const snapshot = readAccessSnapshot();
  if (
    snapshot.loaded &&
    !snapshot.is_super_admin &&
    Array.isArray(snapshot.company_admin_tenant_ids) &&
    snapshot.company_admin_tenant_ids.length === 1
  ) {
    return normalizeTenantScope(snapshot.company_admin_tenant_ids[0]);
  }
  return null;
}

function canonicalizeForFingerprint(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map((v) => canonicalizeForFingerprint(v));
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(rec).sort()) {
      if (rec[k] !== undefined) sorted[k] = canonicalizeForFingerprint(rec[k]);
    }
    return sorted;
  }
  return value;
}

export function computeActionFingerprint(payload: unknown): string {
  const serialized = JSON.stringify(canonicalizeForFingerprint(payload ?? {}));
  return deterministicToken("fp", serialized);
}

function makeActionLeaseKey(scope: DurableActionScope): string | null {
  const safeActor = scope.actorUserId.trim();
  const safeRecord = scope.recordId.trim();
  const safeAction = scope.actionKey.trim();
  if (!safeActor || !safeRecord || !safeAction) return null;
  const safeTenant = normalizeTenantScope(scope.tenantId);
  const tenantPart = safeTenant === null ? GLOBAL_TENANT_KEY : safeTenant;
  return `${ACTION_LEASE_PREFIX}${tenantPart}:${safeActor}:${safeRecord}:${safeAction}`;
}

export function acquireDurableActionLease(
  scope: DurableActionScope,
  ownerId: string = TAB_OWNER_ID,
): boolean {
  if (typeof window === "undefined") return true;
  const key = makeActionLeaseKey(scope);
  if (!key) return true;
  const now = new Date().getTime();
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw) as { ownerId?: string; expiresAt?: number };
      if (
        parsed.ownerId &&
        parsed.ownerId !== ownerId &&
        typeof parsed.expiresAt === "number" &&
        parsed.expiresAt > now
      ) {
        return false;
      }
    }
    localStorage.setItem(
      key,
      JSON.stringify({ ownerId, expiresAt: now + ACTION_LEASE_TTL_MS }),
    );
    emitActionRecoveryChanged();
    return true;
  } catch {
    return false;
  }
}

export function releaseDurableActionLease(
  scope: DurableActionScope,
  ownerId: string = TAB_OWNER_ID,
): void {
  if (typeof window === "undefined") return;
  const key = makeActionLeaseKey(scope);
  if (!key) return;
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw) as { ownerId?: string };
      if (!parsed.ownerId || parsed.ownerId === ownerId) {
        localStorage.removeItem(key);
        emitActionRecoveryChanged();
      }
    }
  } catch {
    // Non-fatal lease release
  }
}

function makeActionStorageKey(scope: DurableActionScope): string | null {
  const safeActor = scope.actorUserId.trim();
  const safeRecord = scope.recordId.trim();
  const safeAction = scope.actionKey.trim();
  if (!safeActor || !safeRecord || !safeAction) return null;
  const safeTenant = normalizeTenantScope(scope.tenantId);
  const tenantPart = safeTenant === null ? GLOBAL_TENANT_KEY : safeTenant;
  return `${ACTION_INTENT_PREFIX}${tenantPart}:${safeActor}:${safeRecord}:${safeAction}`;
}

function parseStoredActionIntent(
  raw: string,
  expected: DurableActionScope,
): DurableActionIntent | null {
  try {
    const parsed = JSON.parse(raw) as DurableActionIntent;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      typeof parsed.requestId !== "string" ||
      !parsed.requestId.trim() ||
      parsed.actorUserId !== expected.actorUserId.trim() ||
      parsed.recordId !== expected.recordId.trim() ||
      parsed.actionKey !== expected.actionKey.trim() ||
      normalizeTenantScope(parsed.tenantId) !== normalizeTenantScope(expected.tenantId)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function readDurableActionIntent(scope: DurableActionScope): DurableActionIntent | null {
  if (typeof window === "undefined") return null;
  const key = makeActionStorageKey(scope);
  if (!key) return null;

  let sessionRaw: string | null = null;
  let localRaw: string | null = null;
  try {
    sessionRaw = sessionStorage.getItem(key);
    localRaw = localStorage.getItem(key);
  } catch {
    return null;
  }
  if (!sessionRaw && !localRaw) return null;

  const sParsed = sessionRaw ? parseStoredActionIntent(sessionRaw, scope) : null;
  const lParsed = localRaw ? parseStoredActionIntent(localRaw, scope) : null;

  if (sParsed && lParsed) {
    const sTime = Date.parse(sParsed.updatedAt || "");
    const lTime = Date.parse(lParsed.updatedAt || "");
    return !Number.isNaN(lTime) && (Number.isNaN(sTime) || lTime > sTime) ? lParsed : sParsed;
  }
  return sParsed ?? lParsed;
}

function writeDurableActionIntent(intent: DurableActionIntent): void {
  if (typeof window === "undefined") return;
  const key = makeActionStorageKey(intent);
  if (!key) return;
  const serialized = JSON.stringify(intent);
  try {
    sessionStorage.setItem(key, serialized);
    localStorage.setItem(key, serialized);
  } catch (err) {
    throw new Error(
      `Unable to persist durable action recovery state (${err instanceof Error ? err.message : "storage error"}).`,
    );
  }
  emitActionRecoveryChanged();
}

/**
 * Freezes or reuses a durable requestId scoped to (tenantId, actorUserId, recordId, actionKey)
 * before sending the mutation across the network.
 *
 * - Reuses the exact requestId whenever an interrupted ("submitting") or lost-response ("ambiguous")
 *   intent exists, preventing duplicate writes after page reload or modal reopen.
 * - Allows minting a fresh requestId ONLY if a prior attempt was definitively rejected pre-commit
 *   AND the caller modified the payload.
 */
export function beginDurableActionIntent(
  scope: DurableActionScope,
  options?: {
    payloadFingerprint?: string;
    expectedRevision?: number | null;
    fallbackRequestId?: string;
  },
): DurableActionIntent {
  const safeTenant = normalizeTenantScope(scope.tenantId);
  const safeActor = scope.actorUserId.trim();
  const safeRecord = scope.recordId.trim();
  const safeAction = scope.actionKey.trim();
  const fingerprint = options?.payloadFingerprint ?? "";
  const now = new Date().toISOString();

  const existing = readDurableActionIntent(scope);
  if (existing) {
    const isUnresolved =
      existing.status === "ambiguous" || existing.status === "submitting";
    const canMintNewAfterRejection =
      existing.status === "rejected" &&
      Boolean(fingerprint) &&
      Boolean(existing.payloadFingerprint) &&
      existing.payloadFingerprint !== fingerprint;

    const nextIntent: DurableActionIntent = {
      ...existing,
      requestId: !isUnresolved && canMintNewAfterRejection
        ? createActionRequestId()
        : existing.requestId,
      payloadFingerprint: fingerprint || existing.payloadFingerprint,
      expectedRevision:
        options?.expectedRevision !== undefined
          ? options.expectedRevision
          : existing.expectedRevision,
      status: "submitting",
      retryCount: !isUnresolved && canMintNewAfterRejection ? 0 : existing.retryCount + 1,
      updatedAt: now,
    };
    writeDurableActionIntent(nextIntent);
    return nextIntent;
  }

  const created: DurableActionIntent = {
    requestId: options?.fallbackRequestId?.trim() || createActionRequestId(),
    tenantId: safeTenant,
    actorUserId: safeActor,
    recordId: safeRecord,
    actionKey: safeAction,
    payloadFingerprint: fingerprint,
    expectedRevision: options?.expectedRevision ?? null,
    status: "submitting",
    retryCount: 0,
    createdAt: now,
    updatedAt: now,
  };
  writeDurableActionIntent(created);
  return created;
}

/**
 * Records a failure on the durable intent:
 * - Definitive pre-commit rejections (42501/23514/401/403/etc.) become "rejected"
 * - Network drops, timeouts, 5xx, 409/40001/23505, or previously ambiguous intents stay "ambiguous"
 *   with their exact requestId frozen for safe retry after reload/reopen.
 */
export function markDurableActionFailed(
  scope: DurableActionScope,
  error: unknown,
): DurableActionIntent | null {
  const existing = readDurableActionIntent(scope);
  if (!existing) return null;

  const wasPreviouslyAmbiguous = existing.retryCount > 0 && existing.status === "ambiguous";
  const definitive = isDefinitivePreCommitRejection(error, {
    wasPreviouslyAmbiguous,
    postCommitStarted: false,
  });

  const next: DurableActionIntent = {
    ...existing,
    status: definitive ? "rejected" : "ambiguous",
    lastError: error instanceof Error ? error.message : String(error ?? "Action failed."),
    updatedAt: new Date().toISOString(),
  };
  writeDurableActionIntent(next);
  return next;
}

export function clearDurableActionIntent(scope: DurableActionScope): void {
  if (typeof window === "undefined") return;
  const key = makeActionStorageKey(scope);
  if (!key) return;
  try {
    sessionStorage.removeItem(key);
    localStorage.removeItem(key);
  } catch {
    // Non-fatal cleanup
  }
  emitActionRecoveryChanged();
}

export function listDurableActionIntentsForScope(
  tenantId: string | null | undefined,
  actorUserId: string,
): DurableActionIntent[] {
  if (typeof window === "undefined") return [];
  const safeActor = actorUserId.trim();
  if (!safeActor) return [];
  const safeTenant = normalizeTenantScope(tenantId);
  const prefix = `${ACTION_INTENT_PREFIX}${safeTenant === null ? GLOBAL_TENANT_KEY : safeTenant}:${safeActor}:`;
  const byKey = new Map<string, DurableActionIntent>();

  const scan = (store: Storage) => {
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      if (!key || !key.startsWith(prefix)) continue;
      const raw = store.getItem(key);
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw) as DurableActionIntent;
        if (
          parsed &&
          typeof parsed.requestId === "string" &&
          parsed.actorUserId === safeActor &&
          normalizeTenantScope(parsed.tenantId) === safeTenant
        ) {
          const prev = byKey.get(key);
          if (!prev || (parsed.updatedAt || "") > (prev.updatedAt || "")) {
            byKey.set(key, parsed);
          }
        }
      } catch {
        // Ignore malformed entry
      }
    }
  };

  try {
    scan(sessionStorage);
    scan(localStorage);
  } catch {
    return [];
  }

  return Array.from(byKey.values()).sort((a, b) =>
    (b.updatedAt || "").localeCompare(a.updatedAt || ""),
  );
}
