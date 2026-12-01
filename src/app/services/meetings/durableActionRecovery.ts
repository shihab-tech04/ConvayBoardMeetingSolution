/**
 * Durable Action Recovery, Deterministic IDs, Cross-Tab Leases & Atomic Batch Helpers.
 */
import { convayAuth } from "../supabase/convayAuth";

export interface AtomicBatchOp {
  entity_key: string;
  action: "create" | "update" | "delete";
  record_id?: string;
  payload?: { id?: string; [key: string]: unknown };
}

export interface DurableActionScope {
  tenantId?: string | null;
  actorUserId: string;
  recordId: string;
  actionKey: string;
}

export type DurableActionStatus = "submitting" | "ambiguous" | "rejected";

export interface DurableActionIntent {
  requestId: string;
  tenantId: string | null;
  actorUserId: string;
  recordId: string;
  actionKey: string;
  status: DurableActionStatus;
  payloadFingerprint?: string;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}

interface ActionLease {
  tabId: string;
  expiresAt: number;
}

const INTENT_PREFIX = "convay:action_intent:v1:";
const LEASE_PREFIX = "convay:action_lease:v1:";
const LEASE_TTL_MS = 30_000;

const DEFINITIVE_PRE_COMMIT_SQLSTATES = new Set([
  "42501",
  "23514",
  "22023",
  "22P02",
  "22001",
  "22003",
  "22007",
  "22008",
  "23502",
  "23503",
]);

export function resolveMeetingTenantId(tenantId?: string | null): string | null {
  if (tenantId === null || tenantId === undefined) return null;
  const trimmed = String(tenantId).trim();
  if (!trimmed || trimmed === "default_tenant" || trimmed === "legacy_null") {
    return null;
  }
  return trimmed;
}

export function createActionRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Deterministic FNV-1a 32-bit hex token for stable idempotent record IDs. */
export function deterministicToken(namespace: string, seed: string): string {
  const input = `${namespace}::${seed}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const primary = (hash >>> 0).toString(36).toUpperCase().padStart(7, "0");
  let hash2 = 0x9e3779b1;
  for (let i = input.length - 1; i >= 0; i -= 1) {
    hash2 ^= input.charCodeAt(i);
    hash2 = Math.imul(hash2, 0x85ebca6b);
  }
  const secondary = (hash2 >>> 0).toString(36).toUpperCase().padStart(7, "0");
  return `${primary}${secondary}`.slice(0, 12);
}

export function stableRecordId(prefix: string, scopeId: string, requestId: string): string {
  const cleanPrefix = prefix.replace(/[^A-Za-z0-9_-]/g, "").toUpperCase() || "REC";
  const token = deterministicToken(`${cleanPrefix}:${scopeId}`, requestId);
  return `${cleanPrefix}-${token}`;
}

export async function commitAtomicBatch(ops: AtomicBatchOp[]): Promise<number> {
  return convayAuth.applyBatch(ops);
}

function scopeKey(prefix: string, scope: DurableActionScope): string {
  const tenant = resolveMeetingTenantId(scope.tenantId) ?? "__global__";
  const actor = String(scope.actorUserId || "anonymous").trim();
  const record = String(scope.recordId || "global").trim();
  const action = String(scope.actionKey || "action").trim();
  return `${prefix}${tenant}:${actor}:${record}:${action}`;
}

export function readDurableActionIntent(scope: DurableActionScope): DurableActionIntent | null {
  if (typeof window === "undefined") return null;
  const key = scopeKey(INTENT_PREFIX, scope);
  try {
    const raw = sessionStorage.getItem(key) ?? localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DurableActionIntent;
    if (!parsed || typeof parsed.requestId !== "string" || !parsed.requestId.trim()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function persistIntent(scope: DurableActionScope, intent: DurableActionIntent): void {
  if (typeof window === "undefined") return;
  const key = scopeKey(INTENT_PREFIX, scope);
  const serialized = JSON.stringify(intent);
  try {
    sessionStorage.setItem(key, serialized);
  } catch {
    // Best-effort mirror
  }
  try {
    localStorage.setItem(key, serialized);
  } catch {
    // Best-effort mirror
  }
}

export function beginDurableActionIntent(
  scope: DurableActionScope,
  options?: { payloadFingerprint?: string; requestId?: string },
): DurableActionIntent {
  const existing = readDurableActionIntent(scope);
  const now = new Date().toISOString();

  if (existing) {
    const fingerprintChanged =
      options?.payloadFingerprint !== undefined &&
      existing.payloadFingerprint !== undefined &&
      existing.payloadFingerprint !== options.payloadFingerprint;

    if (existing.status === "rejected" && fingerprintChanged) {
      const next: DurableActionIntent = {
        requestId: options?.requestId || createActionRequestId(),
        tenantId: resolveMeetingTenantId(scope.tenantId),
        actorUserId: scope.actorUserId,
        recordId: scope.recordId,
        actionKey: scope.actionKey,
        status: "submitting",
        payloadFingerprint: options?.payloadFingerprint,
        createdAt: now,
        updatedAt: now,
      };
      persistIntent(scope, next);
      return next;
    }

    const reused: DurableActionIntent = {
      ...existing,
      status: "submitting",
      payloadFingerprint: options?.payloadFingerprint ?? existing.payloadFingerprint,
      updatedAt: now,
    };
    persistIntent(scope, reused);
    return reused;
  }

  const created: DurableActionIntent = {
    requestId: options?.requestId || createActionRequestId(),
    tenantId: resolveMeetingTenantId(scope.tenantId),
    actorUserId: scope.actorUserId,
    recordId: scope.recordId,
    actionKey: scope.actionKey,
    status: "submitting",
    payloadFingerprint: options?.payloadFingerprint,
    createdAt: now,
    updatedAt: now,
  };
  persistIntent(scope, created);
  return created;
}

export function markDurableActionFailed(
  scope: DurableActionScope,
  error: unknown,
): DurableActionIntent | null {
  const existing = readDurableActionIntent(scope);
  if (!existing) return null;

  const errObj =
    error && typeof error === "object"
      ? (error as { httpStatus?: number; sqlState?: string; code?: string; message?: string })
      : {};
  const sqlState = errObj.sqlState || errObj.code || "";
  const isDefinitiveRejection =
    DEFINITIVE_PRE_COMMIT_SQLSTATES.has(sqlState) ||
    (typeof errObj.httpStatus === "number" &&
      errObj.httpStatus >= 400 &&
      errObj.httpStatus < 500 &&
      errObj.httpStatus !== 408 &&
      errObj.httpStatus !== 429);

  const updated: DurableActionIntent = {
    ...existing,
    status: isDefinitiveRejection ? "rejected" : "ambiguous",
    errorMessage: error instanceof Error ? error.message : String(error ?? "Action failed"),
    updatedAt: new Date().toISOString(),
  };
  persistIntent(scope, updated);
  return updated;
}

export function clearDurableActionIntent(scope: DurableActionScope): void {
  if (typeof window === "undefined") return;
  const key = scopeKey(INTENT_PREFIX, scope);
  try {
    sessionStorage.removeItem(key);
  } catch {
    // Non-fatal
  }
  try {
    localStorage.removeItem(key);
  } catch {
    // Non-fatal
  }
}

export function acquireDurableActionLease(
  scope: DurableActionScope,
  tabId: string,
  ttlMs = LEASE_TTL_MS,
): boolean {
  if (typeof window === "undefined") return true;
  const key = scopeKey(LEASE_PREFIX, scope);
  const now = Date.now();
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const existing = JSON.parse(raw) as ActionLease;
      if (existing && existing.expiresAt > now && existing.tabId !== tabId) {
        return false;
      }
    }
    const lease: ActionLease = { tabId, expiresAt: now + ttlMs };
    localStorage.setItem(key, JSON.stringify(lease));
    return true;
  } catch {
    return true;
  }
}

export function releaseDurableActionLease(scope: DurableActionScope, tabId: string): void {
  if (typeof window === "undefined") return;
  const key = scopeKey(LEASE_PREFIX, scope);
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const existing = JSON.parse(raw) as ActionLease;
    if (!existing || existing.tabId === tabId) {
      localStorage.removeItem(key);
    }
  } catch {
    // Non-fatal
  }
}
