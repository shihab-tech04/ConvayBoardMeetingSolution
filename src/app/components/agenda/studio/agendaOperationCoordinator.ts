import { canonicalizeJsonValue, createStudioRequestId } from "./agendaStudioApi";
import type { AgendaStudioRpcOperation } from "./agendaStudioApi";

export type CoordinatedOperationStatus = "in_flight" | "unknown_commit";

export interface CoordinatedOperationRecord<TPayload = Record<string, unknown>> {
  scopeKey: string;
  operation: AgendaStudioRpcOperation;
  rootId: string | null;
  versionNo: number | null;
  targetId: string;
  requestId: string;
  expectedRevision: string | null;
  immutablePayload: TPayload;
  fingerprint: string;
  status: CoordinatedOperationStatus;
  createdAtIso: string;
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
 * R4-02: Scoped in-memory coordinator preserving deterministic RFC 4122 request_id,
 * expected_revision, and frozen immutable payload across UNKNOWN_COMMIT retries while
 * cleanly separating retries of the same edit from genuinely new logical edits.
 * Strictly non-persistent (never caches signed URLs, tokens, or confidential payloads).
 */
export class PendingOperationCoordinator {
  private entries = new Map<string, CoordinatedOperationRecord>();

  getPending(scopeKey: string): CoordinatedOperationRecord | undefined {
    return this.entries.get(scopeKey);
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
        existing: CoordinatedOperationRecord<TPayload>;
      }
    | {
        blockedByUnknownCommit: false;
        reusedFromUnknown: boolean;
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
    const existing = this.entries.get(params.scopeKey) as CoordinatedOperationRecord<TPayload> | undefined;
    if (existing) {
      if (existing.fingerprint === fingerprint) {
        return {
          blockedByUnknownCommit: false,
          reusedFromUnknown: existing.status === "unknown_commit",
          record: existing,
        };
      }
      if (existing.status === "unknown_commit") {
        return {
          blockedByUnknownCommit: true,
          existing,
        };
      }
    }

    const nowIso = new Date().toISOString();
    const record: CoordinatedOperationRecord<TPayload> = {
      scopeKey: params.scopeKey,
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
    };
    this.entries.set(params.scopeKey, record as CoordinatedOperationRecord);
    return {
      blockedByUnknownCommit: false,
      reusedFromUnknown: false,
      record,
    };
  }

  markUnknownCommit(scopeKey: string): void {
    const entry = this.entries.get(scopeKey);
    if (entry) {
      entry.status = "unknown_commit";
    }
  }

  clearScopeKey(scopeKey: string): void {
    this.entries.delete(scopeKey);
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
