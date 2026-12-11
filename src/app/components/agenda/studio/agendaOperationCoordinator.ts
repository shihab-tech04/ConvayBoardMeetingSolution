import { canonicalizeJsonValue, createStudioRequestId } from "./agendaStudioApi";
import type { AgendaStudioRpcOperation } from "./agendaStudioApi";

export type CoordinatedOperationStatus =
  | "pending"
  | "in_flight"
  | "acknowledged_awaiting_verification"
  | "unknown_commit"
  | "verified"
  | "definitive_rejection";

export interface CoordinatedOperationRecord<TPayload = Record<string, unknown>> {
  scopeKey: string;
  rootVersionLockKey: string;
  assignedRootId?: string | null;
  assignedRootVersionLockKey?: string | null;
  operation: AgendaStudioRpcOperation;
  rootId: string | null;
  versionNo: number | null;
  targetId: string;
  requestId: string;
  expectedRevision: string | null;
  immutablePayload: TPayload;
  fingerprint: string;
  status: CoordinatedOperationStatus;
  lastAckEnvelope?: unknown;
  /** Rev09 B: Non-persistent in-memory verifier bound to original immutable inputs/scope/revision */
  verifyCapturedAck?: (ackEnvelope: unknown) => Promise<boolean>;
  createdAtIso: string;
  updatedAtIso?: string;
}

export function buildOperationScopeKey(params: {
  tenantId: string;
  userId: string;
  rootId?: string | null;
  versionNo?: number | null;
  operation: AgendaStudioRpcOperation;
  targetId?: string | null;
}): string {
  const { tenantId, userId, rootId, versionNo, operation, targetId } = params;
  return `${tenantId || "default"}::${userId || "anon"}::${rootId || "new"}::v${versionNo ?? 1}::${operation}::${targetId || "root"}`;
}

export function extractRootVersionLockKey(scopeKey: string): string {
  const parts = scopeKey.split("::");
  if (parts.length >= 4) {
    return `${parts[0]}::${parts[1]}::${parts[2]}::${parts[3]}`;
  }
  return scopeKey;
}

export function isUnresolvedOperationStatus(status: CoordinatedOperationStatus): boolean {
  return (
    status === "pending" ||
    status === "in_flight" ||
    status === "acknowledged_awaiting_verification" ||
    status === "unknown_commit"
  );
}

export function computeStableOperationFingerprint(value: unknown): string {
  return JSON.stringify(canonicalizeJsonValue(value));
}

function freezeDeepClone<T>(value: T): T {
  const cloned = JSON.parse(JSON.stringify(value)) as T;
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    Object.freeze(node);
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
    } else {
      for (const v of Object.values(node as Record<string, unknown>)) walk(v);
    }
  };
  walk(cloned);
  return cloned;
}

/**
 * R4-02 / R5-01 / Rev08 A1: Scoped in-memory coordinator preserving deterministic RFC 4122 request_id,
 * expected_revision, and frozen immutable payload across UNKNOWN_COMMIT retries and ACK-resume verification
 * while serializing in-flight / acknowledged-awaiting-verification / unknown-commit mutations per
 * (tenantId, userId, rootId, versionNo) including setup_create server-assigned root transfer locking.
 * Strictly non-persistent (never caches signed URLs, tokens, or confidential payloads).
 */
export class PendingOperationCoordinator {
  private entries = new Map<string, CoordinatedOperationRecord>();

  getPending(scopeKey: string): CoordinatedOperationRecord | undefined {
    const exact = this.entries.get(scopeKey);
    if (exact && isUnresolvedOperationStatus(exact.status)) {
      return exact;
    }
    return undefined;
  }

  getPendingForRoot(
    tenantId: string,
    userId: string,
    rootId?: string | null,
    versionNo?: number | null,
  ): CoordinatedOperationRecord | undefined {
    const lockKey = `${tenantId || "default"}::${userId || "anon"}::${rootId || "new"}::v${versionNo ?? 1}`;
    for (const entry of this.entries.values()) {
      if (
        (entry.rootVersionLockKey === lockKey || entry.assignedRootVersionLockKey === lockKey) &&
        isUnresolvedOperationStatus(entry.status)
      ) {
        return entry;
      }
    }
    return undefined;
  }

  private findUnresolvedForScopeOrRoot<TPayload>(
    scopeKey: string,
    rootVersionLockKey: string,
  ): CoordinatedOperationRecord<TPayload> | undefined {
    const exact = this.entries.get(scopeKey) as CoordinatedOperationRecord<TPayload> | undefined;
    if (exact && isUnresolvedOperationStatus(exact.status)) {
      return exact;
    }
    for (const entry of this.entries.values()) {
      if (
        (entry.rootVersionLockKey === rootVersionLockKey ||
          entry.assignedRootVersionLockKey === rootVersionLockKey) &&
        isUnresolvedOperationStatus(entry.status)
      ) {
        return entry as CoordinatedOperationRecord<TPayload>;
      }
    }
    return undefined;
  }

  prepareOperation<TPayload>(params: {
    scopeKey: string;
    operation: AgendaStudioRpcOperation;
    rootId?: string | null;
    versionNo?: number | null;
    targetId?: string;
    expectedRevision: string | null;
    logicalInput: unknown;
    buildPayload: (nowIso: string) => TPayload;
    forceRetryRequestId?: string;
  }):
    | {
        blockedByUnknownCommit: true;
        blockedByInFlight: boolean;
        blockedReason: CoordinatedOperationStatus;
        existing: CoordinatedOperationRecord<TPayload>;
      }
    | {
        blockedByUnknownCommit: false;
        reusedFromUnknown: boolean;
        resumeVerificationFromAck: boolean;
        record: CoordinatedOperationRecord<TPayload>;
      } {
    const fingerprint = computeStableOperationFingerprint({
      operation: params.operation,
      rootId: params.rootId ?? null,
      versionNo: params.versionNo ?? null,
      targetId: params.targetId ?? "root",
      expectedRevision: params.expectedRevision,
      logicalInput: params.logicalInput,
    });
    const rootVersionLockKey = extractRootVersionLockKey(params.scopeKey);
    const existing = this.findUnresolvedForScopeOrRoot<TPayload>(params.scopeKey, rootVersionLockKey);

    if (existing) {
      // Rev08 A1: Allow reuse ONLY for the exact same (scopeKey, fingerprint) when retrying from
      // "unknown_commit", OR resume authoritative readback verification WITHOUT re-dispatching
      // when retrying from "acknowledged_awaiting_verification" with a recorded ACK envelope.
      // Never dispatch the same input a second time while in_flight/pending, and never allow
      // a different input or operation to overwrite an unresolved record.
      if (
        existing.scopeKey === params.scopeKey &&
        existing.fingerprint === fingerprint &&
        existing.status === "unknown_commit"
      ) {
        existing.status = "in_flight";
        existing.updatedAtIso = new Date().toISOString();
        return {
          blockedByUnknownCommit: false,
          reusedFromUnknown: true,
          resumeVerificationFromAck: false,
          record: existing,
        };
      }
      if (
        existing.scopeKey === params.scopeKey &&
        existing.fingerprint === fingerprint &&
        existing.status === "acknowledged_awaiting_verification" &&
        existing.lastAckEnvelope !== undefined
      ) {
        existing.status = "in_flight";
        existing.updatedAtIso = new Date().toISOString();
        return {
          blockedByUnknownCommit: false,
          reusedFromUnknown: false,
          resumeVerificationFromAck: true,
          record: existing,
        };
      }
      return {
        blockedByUnknownCommit: true,
        blockedByInFlight: existing.status === "pending" || existing.status === "in_flight",
        blockedReason: existing.status,
        existing,
      };
    }

    const nowIso = new Date().toISOString();
    const record: CoordinatedOperationRecord<TPayload> = {
      scopeKey: params.scopeKey,
      rootVersionLockKey,
      assignedRootId: null,
      assignedRootVersionLockKey: null,
      operation: params.operation,
      rootId: params.rootId ?? null,
      versionNo: params.versionNo ?? null,
      targetId: params.targetId ?? "root",
      requestId: params.forceRetryRequestId ?? createStudioRequestId(),
      expectedRevision: params.expectedRevision,
      immutablePayload: freezeDeepClone(params.buildPayload(nowIso)),
      fingerprint,
      status: "in_flight",
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };
    this.entries.set(params.scopeKey, record as CoordinatedOperationRecord);
    return {
      blockedByUnknownCommit: false,
      reusedFromUnknown: false,
      resumeVerificationFromAck: false,
      record,
    };
  }

  bindAssignedRootId(scopeKey: string, expectedRequestId: string | undefined, assignedRootId: string): boolean {
    const entry = this.entries.get(scopeKey);
    if (!entry) return false;
    if (expectedRequestId && entry.requestId !== expectedRequestId) return false;
    const trimmed = assignedRootId.trim();
    if (!trimmed) return false;
    const parts = entry.rootVersionLockKey.split("::");
    const tenantPart = parts[0] || "default";
    const userPart = parts[1] || "anon";
    const verPart = parts[3] || `v${entry.versionNo ?? 1}`;
    entry.assignedRootId = trimmed;
    entry.assignedRootVersionLockKey = `${tenantPart}::${userPart}::${trimmed}::${verPart}`;
    entry.updatedAtIso = new Date().toISOString();
    return true;
  }

  markInFlight(scopeKey: string, expectedRequestId?: string): boolean {
    const entry = this.entries.get(scopeKey);
    if (!entry) return false;
    if (expectedRequestId && entry.requestId !== expectedRequestId) return false;
    entry.status = "in_flight";
    entry.updatedAtIso = new Date().toISOString();
    return true;
  }

  attachAckVerifier(
    scopeKey: string,
    expectedRequestId: string | undefined,
    verifier: (ackEnvelope: unknown) => Promise<boolean>,
  ): boolean {
    const entry = this.entries.get(scopeKey);
    if (!entry) return false;
    if (expectedRequestId && entry.requestId !== expectedRequestId) return false;
    entry.verifyCapturedAck = verifier;
    entry.updatedAtIso = new Date().toISOString();
    return true;
  }

  markAcknowledgedAwaitingVerification(
    scopeKey: string,
    expectedRequestId?: string,
    ackEnvelope?: unknown,
  ): boolean {
    const entry = this.entries.get(scopeKey);
    if (!entry) return false;
    if (expectedRequestId && entry.requestId !== expectedRequestId) return false;
    entry.status = "acknowledged_awaiting_verification";
    if (ackEnvelope !== undefined) {
      entry.lastAckEnvelope = ackEnvelope;
    }
    entry.updatedAtIso = new Date().toISOString();
    return true;
  }

  markUnknownCommit(
    scopeKey: string,
    expectedRequestId?: string,
    options?: { clearAck?: boolean },
  ): boolean {
    const entry = this.entries.get(scopeKey);
    if (!entry) return false;
    if (expectedRequestId && entry.requestId !== expectedRequestId) return false;
    entry.status = "unknown_commit";
    if (options?.clearAck) {
      entry.lastAckEnvelope = undefined;
    }
    entry.updatedAtIso = new Date().toISOString();
    return true;
  }

  markVerifiedAndClear(scopeKey: string, expectedRequestId?: string): boolean {
    const entry = this.entries.get(scopeKey);
    if (!entry) return false;
    if (expectedRequestId && entry.requestId !== expectedRequestId) return false;
    entry.status = "verified";
    this.entries.delete(scopeKey);
    return true;
  }

  markDefinitiveRejectionAndClear(scopeKey: string, expectedRequestId?: string): boolean {
    const entry = this.entries.get(scopeKey);
    if (!entry) return false;
    if (expectedRequestId && entry.requestId !== expectedRequestId) return false;
    entry.status = "definitive_rejection";
    this.entries.delete(scopeKey);
    return true;
  }

  clearScopeKey(scopeKey: string, expectedRequestId?: string): boolean {
    const entry = this.entries.get(scopeKey);
    if (!entry) return false;
    if (expectedRequestId && entry.requestId !== expectedRequestId) return false;
    this.entries.delete(scopeKey);
    return true;
  }

  clearAllForActor(tenantId: string, userId: string): void {
    const prefix = `${tenantId || "default"}::${userId || "anon"}::`;
    for (const key of Array.from(this.entries.keys())) {
      if (!key.startsWith(prefix)) {
        this.entries.delete(key);
      }
    }
  }

  clearAll(): void {
    this.entries.clear();
  }
}
