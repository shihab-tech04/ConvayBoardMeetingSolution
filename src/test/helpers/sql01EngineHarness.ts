import { createHash } from "node:crypto";

export interface Sql01Operation {
  entity_key: string;
  action: "create" | "update" | "delete";
  record_id?: string;
  id?: string;
  payload?: Record<string, unknown>;
}

export interface Sql01EntityRecord {
  entity_key: string;
  record_id: string;
  payload: Record<string, unknown>;
  tenant_id: string | null;
  created_at: string;
  revision: number;
}

export interface Sql01ChildRef {
  entity_key: string;
  record_id: string;
  created_at: string;
  action: "create" | "update" | "delete";
}

export interface Sql01ReceiptRow {
  actor_id: string;
  request_id: string;
  tenant_id: string | null;
  record_id: string;
  record_created_at: string;
  operation: "create" | "update";
  batch_hash: string | null;
  meeting_id: string;
  batch_size: number;
  child_events: number;
  child_refs: Record<string, Sql01ChildRef>;
  recorded_at: string;
}

export interface Sql01ActorGrant {
  userId: string;
  token: string;
  permissions: Set<string>;
  legacyUnscopedAuthorized: boolean;
  activeTenants: Set<string>;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ALLOWED_CHILD_ENTITIES = new Set([
  "bms.meetingParticipantLinks",
  "bms.participants",
  "bms.rsvp",
  "bms.meetingAgendaLinks",
  "bms.meetingDocumentLinks",
]);

function deepClone<T>(val: T): T {
  return JSON.parse(JSON.stringify(val)) as T;
}

function isSubsetJson(superset: Record<string, unknown>, subset: Record<string, unknown>): boolean {
  for (const [k, v] of Object.entries(subset)) {
    if (JSON.stringify(superset[k]) !== JSON.stringify(v)) {
      return false;
    }
  }
  return true;
}

function sha256Ops(ops: Sql01Operation[]): string {
  return createHash("sha256").update(JSON.stringify(ops), "utf8").digest("hex");
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function sqlErrorResponse(code: string, message: string, status = 400): Response {
  return jsonResponse({ code, message }, status);
}

/**
 * Stateful PostgreSQL + PostgREST SQL-01 behavioral engine matching PR #331
 * `supabase/sql/convay_meeting_submission_recovery.sql` and `convay_apply_entity_batch`:
 * - Exact RPC parameter signatures (PGRST202 if unexpected params passed)
 * - SHA-256 batch_hash intent comparison and concurrent replay serialization
 * - Trigger-based receipt creation, child_events counting, child_refs accumulation (incl. delete+create)
 * - Atomic transaction rollback on SQLSTATE 22023 / 23505 / 23514 / 42501 / 55000
 * - Strict actor + tenant authorization and permission revocation checks
 */
export class Sql01BehavioralEngine {
  public readonly entities = new Map<string, Sql01EntityRecord>();
  public readonly receipts = new Map<string, Sql01ReceiptRow>();
  public readonly actorsByToken = new Map<string, Sql01ActorGrant>();
  public readonly callLog: string[] = [];

  private clockSeq = 0;
  private dropNextApplyResponseOnce = false;

  registerActor(grant: Sql01ActorGrant): void {
    this.actorsByToken.set(grant.token, grant);
  }

  simulateDropNextApplyResponse(): void {
    this.dropNextApplyResponseOnce = true;
  }

  private nextIsoTimestamp(): string {
    this.clockSeq += 1;
    const ms = Date.UTC(2026, 10, 30, 0, 0, 0) + this.clockSeq * 1000;
    return new Date(ms).toISOString();
  }

  private entityMapKey(entityKey: string, recordId: string): string {
    return `${entityKey}::${recordId}`;
  }

  private receiptMapKey(actorId: string, requestId: string): string {
    return `${actorId}::${requestId}`;
  }

  private authenticate(headers?: HeadersInit): Sql01ActorGrant | null {
    const hdrs = new Headers(headers);
    const auth = hdrs.get("Authorization") || hdrs.get("authorization") || "";
    const token = auth.replace(/^Bearer\s+/i, "").trim();
    if (!token) return null;
    return this.actorsByToken.get(token) ?? null;
  }

  private isTenantAuthorized(actor: Sql01ActorGrant, tenantId: string | null): boolean {
    if (tenantId === null) return actor.legacyUnscopedAuthorized;
    return actor.activeTenants.has(tenantId);
  }

  private canReadMeetings(actor: Sql01ActorGrant): boolean {
    return actor.permissions.has("mtg_view") || actor.permissions.has("mtg_create");
  }

  private canWriteEntity(actor: Sql01ActorGrant, entityKey: string): boolean {
    if (entityKey === "bms.meetings" || ALLOWED_CHILD_ENTITIES.has(entityKey)) {
      return actor.permissions.has("mtg_create");
    }
    return false;
  }

  public installFetchSpy(): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
    return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const url = new URL(urlStr, "https://sql01.local");
      this.callLog.push(`${init?.method ?? "GET"} ${url.pathname}`);

      const actor = this.authenticate(init?.headers);
      if (!actor) {
        return sqlErrorResponse("42501", "JWT required", 401);
      }

      const scopedApply = url.pathname.endsWith("/rest/v1/rpc/convay_apply_scoped_meeting_submission");
      if (scopedApply || url.pathname.endsWith("/rest/v1/rpc/convay_apply_meeting_submission")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        if (scopedApply && !body.p_tenant_id) return sqlErrorResponse("42501", "Company scope required", 403);
        const keys = Object.keys(body).sort();
        if (JSON.stringify(keys) !== JSON.stringify(["p_ops", "p_request_id", "p_tenant_id"])) {
          return sqlErrorResponse(
            "PGRST202",
            "Could not find the function public.convay_apply_meeting_submission with provided parameter signature",
            404,
          );
        }
        const res = this.execApplyMeetingSubmission(
          actor,
          body.p_request_id as string | null,
          (body.p_tenant_id as string | null | undefined) ?? null,
          body.p_ops as Sql01Operation[],
        );
        if (this.dropNextApplyResponseOnce) {
          this.dropNextApplyResponseOnce = false;
          throw new Error("Simulated lost HTTP response after server commit");
        }
        return res;
      }

      if (url.pathname.endsWith("/rest/v1/rpc/convay_read_meeting_submission_batch")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        const keys = Object.keys(body);
        if (keys.length !== 1 || keys[0] !== "p_request_id") {
          return sqlErrorResponse(
            "PGRST202",
            "Could not find the function public.convay_read_meeting_submission_batch with provided parameter signature",
            404,
          );
        }
        return this.execReadMeetingSubmissionBatch(actor, body.p_request_id as string | null);
      }

      if (url.pathname.endsWith("/rest/v1/rpc/convay_apply_entity_batch")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { p_ops?: Sql01Operation[] };
        return this.execLegacyApplyBatch(actor, null, body.p_ops ?? []);
      }

      if (url.pathname.endsWith("/rest/v1/convay_entity_records")) {
        return this.execQueryEntityRecords(actor, url.searchParams);
      }

      return sqlErrorResponse("PGRST202", `Unknown endpoint: ${url.pathname}`, 404);
    };
  }

  private execQueryEntityRecords(actor: Sql01ActorGrant, params: URLSearchParams): Response {
    const entityEq = params.get("entity_key")?.replace(/^eq\./, "");
    const recordEq = params.get("record_id")?.replace(/^eq\./, "");
    const meetingEq = params.get("payload->>meeting_id")?.replace(/^eq\./, "");
    const tenantFilter = params.get("tenant_id");

    if (entityEq && !this.canReadMeetings(actor)) {
      return sqlErrorResponse("42501", "Read permission denied", 403);
    }

    const matches: Sql01EntityRecord[] = [];
    for (const rec of this.entities.values()) {
      if (!this.isTenantAuthorized(actor, rec.tenant_id)) continue;
      if (entityEq && rec.entity_key !== entityEq) continue;
      if (recordEq && rec.record_id !== recordEq) continue;
      if (meetingEq && rec.payload.meeting_id !== meetingEq) continue;
      if (tenantFilter === "is.null" && rec.tenant_id !== null) continue;
      if (tenantFilter?.startsWith("eq.") && rec.tenant_id !== tenantFilter.slice(3)) continue;
      matches.push(deepClone(rec));
    }
    matches.sort((a, b) => a.record_id.localeCompare(b.record_id));
    return jsonResponse(matches, 200);
  }

  private execReadMeetingSubmissionBase(
    actor: Sql01ActorGrant,
    pRequestId: string | null,
  ): { ok: true; data: Record<string, unknown>; receipt?: Sql01ReceiptRow } | { ok: false; res: Response } {
    if (!this.canReadMeetings(actor)) {
      return { ok: false, res: sqlErrorResponse("42501", "Meeting read permission required", 403) };
    }
    if (!pRequestId || !UUID_REGEX.test(pRequestId)) {
      return { ok: false, res: sqlErrorResponse("22023", "Request ID required", 400) };
    }
    const receipt = this.receipts.get(this.receiptMapKey(actor.userId, pRequestId));
    if (!receipt) {
      return { ok: true, data: { request_id: pRequestId, state: "not_found" } };
    }
    const root = this.entities.get(this.entityMapKey("bms.meetings", receipt.record_id));
    if (
      !root ||
      root.created_at !== receipt.record_created_at ||
      root.tenant_id !== receipt.tenant_id ||
      !this.isTenantAuthorized(actor, root.tenant_id)
    ) {
      return { ok: true, data: { request_id: pRequestId, state: "unavailable" }, receipt };
    }
    return {
      ok: true,
      data: {
        request_id: pRequestId,
        state: "committed",
        record_id: receipt.record_id,
        tenant_id: receipt.tenant_id,
        operation: receipt.operation,
        recorded_at: receipt.recorded_at,
      },
      receipt,
    };
  }

  public execReadMeetingSubmissionBatch(actor: Sql01ActorGrant, pRequestId: string | null): Response {
    const baseResult = this.execReadMeetingSubmissionBase(actor, pRequestId);
    if (!baseResult.ok) return baseResult.res;
    const base = baseResult.data;
    if (base.state !== "committed" || !baseResult.receipt) {
      return jsonResponse(base, 200);
    }
    const receipt = baseResult.receipt;
    if (receipt.batch_hash === null) {
      return jsonResponse({ ...base, state: "legacy_receipt" }, 200);
    }
    const root = this.entities.get(this.entityMapKey("bms.meetings", receipt.record_id));
    if (
      !root ||
      root.created_at !== receipt.record_created_at ||
      root.tenant_id !== receipt.tenant_id ||
      root.payload.meeting_id !== receipt.meeting_id ||
      root.payload.request_id !== pRequestId
    ) {
      return jsonResponse({ ...base, state: "unavailable" }, 200);
    }
    if (receipt.child_events !== receipt.batch_size - 1) {
      return jsonResponse({ ...base, state: "unavailable" }, 200);
    }
    for (const ref of Object.values(receipt.child_refs)) {
      if (!this.canReadMeetings(actor)) {
        return jsonResponse({ ...base, state: "unavailable" }, 200);
      }
      const child = this.entities.get(this.entityMapKey(ref.entity_key, ref.record_id));
      if (ref.action === "delete") {
        if (child) {
          return jsonResponse({ ...base, state: "unavailable" }, 200);
        }
      } else {
        if (
          !child ||
          child.created_at !== ref.created_at ||
          child.tenant_id !== receipt.tenant_id ||
          child.payload.meeting_id !== receipt.meeting_id ||
          !this.isTenantAuthorized(actor, child.tenant_id)
        ) {
          return jsonResponse({ ...base, state: "unavailable" }, 200);
        }
      }
    }

    return jsonResponse(
      {
        ...base,
        batch_size: receipt.batch_size,
        child_refs: deepClone(receipt.child_refs),
        meeting_id: receipt.meeting_id,
      },
      200,
    );
  }

  public execApplyMeetingSubmission(
    actor: Sql01ActorGrant,
    pRequestId: string | null,
    pTenantId: string | null,
    pOps: Sql01Operation[],
  ): Response {
    if (
      !this.canReadMeetings(actor) ||
      !this.isTenantAuthorized(actor, pTenantId)
    ) {
      return sqlErrorResponse("42501", "Submission scope denied", 403);
    }
    if (!pRequestId || !UUID_REGEX.test(pRequestId) || !Array.isArray(pOps)) {
      return sqlErrorResponse("22023", "Invalid submission", 400);
    }
    if (pOps.length < 1 || pOps.length > 500) {
      return sqlErrorResponse("22023", "Invalid submission size", 400);
    }

    const first = pOps[0];
    const firstRecordId =
      first?.record_id ??
      first?.id ??
      (first?.payload && typeof first.payload.id === "string" ? first.payload.id : undefined);
    if (
      !first ||
      first.entity_key !== "bms.meetings" ||
      (first.action !== "create" && first.action !== "update") ||
      first.payload?.request_id !== pRequestId ||
      !firstRecordId
    ) {
      return sqlErrorResponse("22023", "Invalid meeting operation", 400);
    }

    for (const childOp of pOps.slice(1)) {
      if (
        !ALLOWED_CHILD_ENTITIES.has(childOp.entity_key) ||
        !["create", "update", "delete"].includes(childOp.action)
      ) {
        return sqlErrorResponse("22023", "Invalid meeting child operation", 400);
      }
    }

    const batchHash = sha256Ops(pOps);
    const existingReceipt = this.receipts.get(this.receiptMapKey(actor.userId, pRequestId));
    if (existingReceipt) {
      if (existingReceipt.batch_hash !== batchHash || existingReceipt.tenant_id !== pTenantId) {
        return sqlErrorResponse(
          "22023",
          "Request already committed with different or legacy intent",
          400,
        );
      }
      const readRes = this.execReadMeetingSubmissionBatch(actor, pRequestId);
      // Inspect computed state synchronously
      const readBody = JSON.parse(
        JSON.stringify(this.peekReadResult(actor, pRequestId)),
      ) as Record<string, unknown>;
      if (readBody.state !== "committed") {
        return sqlErrorResponse("55000", "Committed submission no longer available", 400);
      }
      void readRes;
      return jsonResponse({ ...readBody, replayed: true }, 200);
    }

    // Snapshot DB for atomic rollback if any operation or trigger fails
    const entitiesSnapshot = deepClone(Array.from(this.entities.entries()));
    const receiptsSnapshot = deepClone(Array.from(this.receipts.entries()));

    try {
      const ctx = {
        actor_id: actor.userId,
        request_id: pRequestId,
        tenant_id: pTenantId,
        record_id: firstRecordId,
        batch_hash: batchHash,
        batch_size: pOps.length,
        ops: pOps,
      };
      this.applyBatchWithTriggerContext(actor, pTenantId, pOps, ctx);

      const finalReceipt = this.receipts.get(this.receiptMapKey(actor.userId, pRequestId));
      if (!finalReceipt || finalReceipt.child_events !== finalReceipt.batch_size - 1) {
        throw Object.assign(new Error("Incomplete meeting submission receipt"), { sqlState: "23514", httpStatus: 400 });
      }

      const readBody = this.peekReadResult(actor, pRequestId);
      if (readBody.state !== "committed" || readBody.batch_size !== pOps.length) {
        throw Object.assign(new Error("Incomplete submission readback"), { sqlState: "55000", httpStatus: 400 });
      }
      return jsonResponse({ ...readBody, replayed: false }, 200);
    } catch (err: unknown) {
      // Atomic transaction rollback
      this.entities.clear();
      for (const [k, v] of entitiesSnapshot) this.entities.set(k, v);
      this.receipts.clear();
      for (const [k, v] of receiptsSnapshot) this.receipts.set(k, v);

      const e = err as { sqlState?: string; httpStatus?: number; message?: string };
      return sqlErrorResponse(e.sqlState || "40000", e.message || "Transaction aborted", e.httpStatus || 400);
    }
  }

  private peekReadResult(actor: Sql01ActorGrant, pRequestId: string): Record<string, unknown> {
    const baseResult = this.execReadMeetingSubmissionBase(actor, pRequestId);
    if (!baseResult.ok) return { state: "unavailable" };
    const receipt = baseResult.receipt;
    if (baseResult.data.state !== "committed" || !receipt) return baseResult.data;
    const root = this.entities.get(this.entityMapKey("bms.meetings", receipt.record_id));
    if (
      !root ||
      root.created_at !== receipt.record_created_at ||
      root.tenant_id !== receipt.tenant_id ||
      root.payload.meeting_id !== receipt.meeting_id ||
      root.payload.request_id !== pRequestId ||
      receipt.child_events !== receipt.batch_size - 1
    ) {
      return { ...baseResult.data, state: "unavailable" };
    }
    return {
      ...baseResult.data,
      batch_size: receipt.batch_size,
      child_refs: deepClone(receipt.child_refs),
      meeting_id: receipt.meeting_id,
    };
  }

  private execLegacyApplyBatch(
    actor: Sql01ActorGrant,
    tenantId: string | null,
    ops: Sql01Operation[],
  ): Response {
    const entitiesSnapshot = deepClone(Array.from(this.entities.entries()));
    const receiptsSnapshot = deepClone(Array.from(this.receipts.entries()));
    try {
      const processed = this.applyBatchWithTriggerContext(actor, tenantId, ops, null);
      return jsonResponse(processed, 200);
    } catch (err: unknown) {
      this.entities.clear();
      for (const [k, v] of entitiesSnapshot) this.entities.set(k, v);
      this.receipts.clear();
      for (const [k, v] of receiptsSnapshot) this.receipts.set(k, v);
      const e = err as { sqlState?: string; httpStatus?: number; message?: string };
      return sqlErrorResponse(e.sqlState || "40000", e.message || "Batch failed", e.httpStatus || 400);
    }
  }

  private applyBatchWithTriggerContext(
    actor: Sql01ActorGrant,
    tenantId: string | null,
    ops: Sql01Operation[],
    ctx: {
      actor_id: string;
      request_id: string;
      tenant_id: string | null;
      record_id: string;
      batch_hash: string;
      batch_size: number;
      ops: Sql01Operation[];
    } | null,
  ): number {
    if (!Array.isArray(ops) || ops.length < 1 || ops.length > 500) {
      throw Object.assign(new Error("Invalid batch size"), { sqlState: "22023", httpStatus: 400 });
    }

    let processed = 0;
    for (const op of ops) {
      const entity = op.entity_key;
      const action = op.action;
      const recId =
        op.record_id ??
        op.id ??
        (op.payload && typeof op.payload.id === "string" ? op.payload.id : undefined);
      const recData = op.payload ? deepClone(op.payload) : undefined;

      if (!this.canWriteEntity(actor, entity) || !this.isTenantAuthorized(actor, tenantId)) {
        throw Object.assign(new Error("RLS write permission denied"), { sqlState: "42501", httpStatus: 403 });
      }
      if (!entity || !recId || recId.length < 1 || recId.length > 180) {
        throw Object.assign(new Error("Invalid entity or record ID"), { sqlState: "22023", httpStatus: 400 });
      }

      const mapKey = this.entityMapKey(entity, recId);

      if (action === "create") {
        if (!recData || typeof recData !== "object" || recData.id !== recId) {
          throw Object.assign(new Error("Invalid created record"), { sqlState: "22023", httpStatus: 400 });
        }
        if (this.entities.has(mapKey)) {
          throw Object.assign(new Error(`duplicate key value violates unique constraint (${recId})`), {
            sqlState: "23505",
            httpStatus: 409,
          });
        }
        const newRow: Sql01EntityRecord = {
          entity_key: entity,
          record_id: recId,
          payload: recData,
          tenant_id: tenantId,
          created_at: this.nextIsoTimestamp(),
          revision: 1,
        };
        this.entities.set(mapKey, newRow);
        this.runAfterTriggers(actor, "INSERT", null, newRow, ctx);
      } else if (action === "update") {
        if (!recData || typeof recData !== "object") {
          throw Object.assign(new Error("Invalid record patch"), { sqlState: "22023", httpStatus: 400 });
        }
        if ("id" in recData && recData.id !== recId) {
          throw Object.assign(new Error("Cannot replace record identity"), { sqlState: "22023", httpStatus: 400 });
        }
        const existing = this.entities.get(mapKey);
        if (!existing || !this.isTenantAuthorized(actor, existing.tenant_id)) {
          throw Object.assign(new Error("Record unavailable for update"), { sqlState: "P0002", httpStatus: 404 });
        }
        const oldRow = deepClone(existing);
        const mergedPayload = { ...existing.payload, ...recData };
        delete mergedPayload.id;
        if (existing.payload.id !== undefined) mergedPayload.id = existing.payload.id;
        const newRow: Sql01EntityRecord = {
          ...existing,
          payload: mergedPayload,
          revision: existing.revision + 1,
        };
        this.entities.set(mapKey, newRow);
        this.runAfterTriggers(actor, "UPDATE", oldRow, newRow, ctx);
      } else if (action === "delete") {
        const existing = this.entities.get(mapKey);
        if (!existing || !this.isTenantAuthorized(actor, existing.tenant_id)) {
          throw Object.assign(new Error("Record unavailable for deletion"), { sqlState: "P0002", httpStatus: 404 });
        }
        const oldRow = deepClone(existing);
        this.entities.delete(mapKey);
        this.runAfterTriggers(actor, "DELETE", oldRow, null, ctx);
      } else {
        throw Object.assign(new Error("Invalid operation"), { sqlState: "22023", httpStatus: 400 });
      }
      processed += 1;
    }

    return processed;
  }

  private runAfterTriggers(
    actor: Sql01ActorGrant,
    tgOp: "INSERT" | "UPDATE" | "DELETE",
    oldRow: Sql01EntityRecord | null,
    newRow: Sql01EntityRecord | null,
    ctx: {
      actor_id: string;
      request_id: string;
      tenant_id: string | null;
      record_id: string;
      batch_hash: string;
      batch_size: number;
      ops: Sql01Operation[];
    } | null,
  ): void {
    const activeRow = tgOp === "DELETE" ? oldRow! : newRow!;
    // Trigger 1: bms.meetings receipt trigger
    if (activeRow.entity_key === "bms.meetings" && (tgOp === "INSERT" || tgOp === "UPDATE")) {
      const reqText = typeof activeRow.payload.request_id === "string" ? activeRow.payload.request_id.trim() : "";
      if (!reqText && ctx === null) return;
      if (!UUID_REGEX.test(reqText)) {
        throw Object.assign(new Error("Invalid meeting request ID"), { sqlState: "22023", httpStatus: 400 });
      }
      if (!this.isTenantAuthorized(actor, activeRow.tenant_id)) {
        throw Object.assign(new Error("Meeting request scope denied"), { sqlState: "42501", httpStatus: 403 });
      }
      const meetingId = typeof activeRow.payload.meeting_id === "string" ? activeRow.payload.meeting_id : "";
      if (ctx) {
        if (
          ctx.request_id !== reqText ||
          ctx.tenant_id !== activeRow.tenant_id ||
          ctx.record_id !== activeRow.record_id ||
          ctx.actor_id !== actor.userId ||
          !meetingId ||
          !isSubsetJson(activeRow.payload, ctx.ops[0]?.payload ?? {})
        ) {
          throw Object.assign(new Error("Submission context mismatch"), { sqlState: "22023", httpStatus: 400 });
        }
      }
      const rKey = this.receiptMapKey(actor.userId, reqText);
      if (this.receipts.has(rKey)) {
        throw Object.assign(
          new Error("Meeting request already committed; recover its original record"),
          { sqlState: "23505", httpStatus: 409 },
        );
      }
      this.receipts.set(rKey, {
        actor_id: actor.userId,
        request_id: reqText,
        tenant_id: activeRow.tenant_id,
        record_id: activeRow.record_id,
        record_created_at: activeRow.created_at,
        operation: tgOp === "INSERT" ? "create" : "update",
        batch_hash: ctx ? ctx.batch_hash : null,
        meeting_id: meetingId,
        batch_size: ctx ? ctx.batch_size : 1,
        child_events: 0,
        child_refs: {},
        recorded_at: this.nextIsoTimestamp(),
      });
      return;
    }

    // Trigger 2: child record capture trigger
    if (ctx && ALLOWED_CHILD_ENTITIES.has(activeRow.entity_key)) {
      const rKey = this.receiptMapKey(actor.userId, ctx.request_id);
      const receipt = this.receipts.get(rKey);
      const opAction: "create" | "update" | "delete" =
        tgOp === "DELETE" ? "delete" : tgOp === "INSERT" ? "create" : "update";

      if (
        !receipt ||
        receipt.batch_hash !== ctx.batch_hash ||
        ctx.actor_id !== actor.userId ||
        ctx.record_id !== receipt.record_id ||
        ctx.tenant_id !== receipt.tenant_id ||
        ctx.batch_size !== receipt.batch_size ||
        activeRow.tenant_id !== receipt.tenant_id ||
        activeRow.payload.meeting_id !== receipt.meeting_id
      ) {
        throw Object.assign(new Error("Submission child scope mismatch"), { sqlState: "42501", httpStatus: 403 });
      }
      if (tgOp === "UPDATE" && oldRow) {
        if (oldRow.tenant_id !== receipt.tenant_id || oldRow.payload.meeting_id !== receipt.meeting_id) {
          throw Object.assign(new Error("Submission child original scope mismatch"), {
            sqlState: "42501",
            httpStatus: 403,
          });
        }
      }
      const expectedOp = ctx.ops[receipt.child_events + 1];
      const expectedChildRecordId =
        expectedOp?.record_id ??
        expectedOp?.id ??
        (expectedOp?.payload && typeof expectedOp.payload.id === "string" ? expectedOp.payload.id : undefined);
      if (
        !expectedOp ||
        expectedOp.entity_key !== activeRow.entity_key ||
        expectedOp.action !== opAction ||
        expectedChildRecordId !== activeRow.record_id ||
        (opAction !== "delete" && !isSubsetJson(activeRow.payload, expectedOp.payload ?? {}))
      ) {
        throw Object.assign(new Error("Submission child operation mismatch"), {
          sqlState: "22023",
          httpStatus: 400,
        });
      }

      receipt.child_events += 1;
      receipt.child_refs[`${activeRow.entity_key}:${activeRow.record_id}`] = {
        entity_key: activeRow.entity_key,
        record_id: activeRow.record_id,
        created_at: activeRow.created_at,
        action: opAction,
      };
    }
  }
}
