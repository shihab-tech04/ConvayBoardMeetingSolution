import { convayAuth } from "../supabase/convayAuth";
import { createActionRequestId } from "./durableActionRecovery";
import { classifyRpcFailure, normalizeTenantScope } from "./submissionIntentRecovery";

export type OutcomeKind = "decision" | "resolution" | "action";

export type DecisionAction = "create" | "edit" | "approve" | "defer" | "implement";
export type ResolutionAction = "create" | "adopt" | "reject";
export type ActionItemAction =
  | "create"
  | "progress"
  | "request_extension"
  | "reassign"
  | "review_extension"
  | "review_completion"
  | "close";

export type OutcomeAction = DecisionAction | ResolutionAction | ActionItemAction;
export type OutcomeSort = "title" | "date" | "priority" | "status";
export type ActionPriority = "Critical" | "High" | "Normal" | "Low";

export interface OutcomeCommandReceipt {
  kind: OutcomeKind;
  recordId: string;
  meetingId: string;
  revision: number;
  status: string;
  replayed: boolean;
}

export interface OutcomeHistoryEntry {
  action: string;
  actorId: string;
  at: string;
  revision: number;
  reason: string | null;
  previousOwner: string | null;
  owner: string | null;
  previousDueDate: string | null;
  dueDate: string | null;
  status: string | null;
}

export interface ActionUpdateEntry {
  id: string;
  kind: "bms.progressupdates" | "bms.extensions" | "bms.completions";
  record: Record<string, unknown>;
}

export interface OutcomeRegisterRow extends Record<string, unknown> {
  id: string;
  revision: number;
}

export interface OutcomeRegisterResponse {
  kind: OutcomeKind;
  tenantId: string;
  total: number;
  rows: OutcomeRegisterRow[];
  history?: OutcomeHistoryEntry[];
  updates?: ActionUpdateEntry[];
}

export interface DecisionCreatePayload {
  title: string;
  reference?: string | null;
  agenda_id?: string | null;
  type: string;
  owner_id: string;
  reviewer_id: string;
  effective_date?: string | null;
  deadline?: string | null;
  financial_impact?: string | null;
}

export type DecisionEditPayload = Partial<DecisionCreatePayload>;

export interface ResolutionCreatePayload {
  title: string;
  type: string;
  text: string;
  round_id: string;
  decision_id?: string | null;
  effective_date: string;
}

export interface ActionCreatePayload {
  title: string;
  decision_id: string;
  resolution_id?: string | null;
  owner_id: string;
  priority: ActionPriority;
  due_date: string;
}

export interface ActionProgressPayload {
  percent: number;
  note: string;
  document_ids?: string[];
}

export interface OutcomeCommandArgs {
  tenantId: string;
  meetingRecordId: string;
  kind: OutcomeKind;
  action: OutcomeAction;
  recordId: string | null;
  expectedRevision: number;
  requestId?: string;
  payload: Record<string, unknown>;
  /** Optional current actor UUID for early client-side self-review checks (server always re-enforces). */
  actorId?: string;
}

export interface OutcomeRegisterQueryArgs {
  tenantId: string;
  kind: OutcomeKind;
  recordId?: string | null;
  search?: string | null;
  filters?: Record<string, string>;
  from?: string | null;
  to?: string | null;
  sort?: OutcomeSort;
  offset?: number;
  limit?: number;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DAY_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const ALLOWED_PRIORITIES = new Set<string>(["Critical", "High", "Normal", "Low"]);
const ALLOWED_SORTS = new Set<string>(["title", "date", "priority", "status"]);

const DECISION_FIELDS = [
  "decision_id", "decision_title", "decision_reference", "meeting_id", "source_meeting", "agenda_item",
  "decision_type", "decision_owner", "decision_owner_user_id", "reviewer_user_id", "effective_date",
  "implementation_deadline", "financial_impact", "implementation_status", "approval_status",
  "created_at", "updated_at", "reviewed_by", "reviewed_at", "review_reason",
] as const;

const RESOLUTION_FIELDS = [
  "resolution_id", "resolution_title", "resolution_type", "resolution_text", "meeting_id",
  "source_meeting", "source_decision", "source_motion", "source_vote", "agenda_item", "proposed_by",
  "seconded_by", "vote_result", "votes_for", "votes_against", "abstentions", "effective_date",
  "approval_status", "created_at", "updated_at", "reviewed_by", "reviewed_at", "review_reason",
] as const;

const ACTION_FIELDS = [
  "action_id", "action_title", "meeting_id", "source_meeting", "source_decision", "source_resolution",
  "assigned_to", "action_owner", "owner_user_id", "priority", "due_date", "completion_date",
  "progress", "implementation_status", "action_status", "completion_status", "approval_status",
  "pending_extension_id", "completion_review_id", "created_at", "updated_at", "closed_by", "closed_at",
] as const;

export const OUTCOME_REGISTER_DIMENSIONS: Record<OutcomeKind, readonly string[]> = {
  decision: DECISION_FIELDS,
  resolution: RESOLUTION_FIELDS,
  action: ACTION_FIELDS,
};

const DECISION_EDIT_KEYS = new Set([
  "title", "reference", "agenda_id", "type", "owner_id", "reviewer_id",
  "effective_date", "deadline", "financial_impact",
]);
const RESOLUTION_CREATE_KEYS = new Set([
  "title", "type", "text", "round_id", "decision_id", "effective_date",
]);
const ACTION_CREATE_KEYS = new Set([
  "title", "decision_id", "resolution_id", "owner_id", "priority", "due_date",
]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function assertUuid(value: unknown, label: string): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!UUID_REGEX.test(trimmed)) {
    throw new Error(`Valid ${label} UUID is required.`);
  }
  return trimmed;
}

function assertNonEmptyString(value: unknown, label: string, maxLen: number): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) {
    throw new Error(`${label} is required.`);
  }
  if (trimmed.length > maxLen) {
    throw new Error(`${label} must be ${maxLen} characters or fewer.`);
  }
  return trimmed;
}

function assertIsoDay(value: unknown, label: string): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!ISO_DAY_REGEX.test(trimmed)) {
    throw new Error(`${label} must use YYYY-MM-DD format.`);
  }
  const parsed = new Date(`${trimmed}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== trimmed) {
    throw new Error(`${label} is not a valid calendar date.`);
  }
  return trimmed;
}

function assertAllowedKeys(payload: Record<string, unknown>, allowed: ReadonlySet<string>, context: string): void {
  const extra = Object.keys(payload).filter((k) => !allowed.has(k));
  if (extra.length > 0) {
    throw new Error(`Unexpected field(s) for ${context}: ${extra.join(", ")}.`);
  }
}

function hasKey(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

async function parseJsonSafe(res: Response): Promise<unknown> {
  if (typeof res.text === "function") {
    const raw = await res.text().catch(() => "");
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return { message: raw };
    }
  }
  if (typeof res.json === "function") {
    return res.json().catch(() => null);
  }
  return null;
}

/**
 * Validates and normalizes payload shapes strictly against PR #464
 * (`public.convay_outcome_command`) before sending over PostgREST.
 */
export function validateOutcomeCommandPayload(
  kind: OutcomeKind,
  action: OutcomeAction,
  payload: Record<string, unknown>,
  actorId?: string,
): Record<string, unknown> {
  if (!isRecord(payload)) {
    throw new Error("Outcome payload must be an object.");
  }

  if (kind === "decision") {
    if (action === "create") {
      assertAllowedKeys(payload, DECISION_EDIT_KEYS, "decision.create");
      const title = assertNonEmptyString(payload.title, "Decision title", 500);
      const type = assertNonEmptyString(payload.type, "Decision type", 120);
      const ownerId = assertUuid(payload.owner_id, "decision owner");
      const reviewerId = assertUuid(payload.reviewer_id, "decision reviewer");
      if (actorId && reviewerId.toLowerCase() === actorId.trim().toLowerCase()) {
        throw new Error("An independent decision reviewer is required.");
      }
      const normalized: Record<string, unknown> = { title, type, owner_id: ownerId, reviewer_id: reviewerId };
      if (payload.reference != null) normalized.reference = String(payload.reference);
      if (payload.agenda_id != null) normalized.agenda_id = String(payload.agenda_id);
      if (payload.effective_date != null) normalized.effective_date = assertIsoDay(payload.effective_date, "Effective date");
      if (payload.deadline != null) normalized.deadline = assertIsoDay(payload.deadline, "Implementation deadline");
      if (payload.financial_impact != null) normalized.financial_impact = String(payload.financial_impact);
      return normalized;
    }
    if (action === "edit") {
      assertAllowedKeys(payload, DECISION_EDIT_KEYS, "decision.edit");
      const normalized: Record<string, unknown> = {};
      if (hasKey(payload, "title")) normalized.title = assertNonEmptyString(payload.title, "Decision title", 500);
      if (hasKey(payload, "type")) normalized.type = assertNonEmptyString(payload.type, "Decision type", 120);
      if (hasKey(payload, "reference")) normalized.reference = payload.reference == null ? null : String(payload.reference);
      if (hasKey(payload, "agenda_id")) normalized.agenda_id = payload.agenda_id == null ? null : String(payload.agenda_id);
      if (hasKey(payload, "owner_id")) normalized.owner_id = assertUuid(payload.owner_id, "decision owner");
      if (hasKey(payload, "reviewer_id")) {
        const reviewerId = assertUuid(payload.reviewer_id, "decision reviewer");
        if (actorId && reviewerId.toLowerCase() === actorId.trim().toLowerCase()) {
          throw new Error("An independent decision reviewer is required.");
        }
        normalized.reviewer_id = reviewerId;
      }
      if (hasKey(payload, "effective_date")) {
        normalized.effective_date = payload.effective_date == null ? null : assertIsoDay(payload.effective_date, "Effective date");
      }
      if (hasKey(payload, "deadline")) {
        normalized.deadline = payload.deadline == null ? null : assertIsoDay(payload.deadline, "Implementation deadline");
      }
      if (hasKey(payload, "financial_impact")) {
        normalized.financial_impact = payload.financial_impact == null ? null : String(payload.financial_impact);
      }
      return normalized;
    }
    if (action === "approve" || action === "defer" || action === "implement") {
      assertAllowedKeys(payload, new Set(["reason"]), `decision.${action}`);
      if (action === "defer") {
        return { reason: assertNonEmptyString(payload.reason, "Deferral reason", 2000) };
      }
      return payload.reason == null ? {} : { reason: String(payload.reason) };
    }
    throw new Error(`Unsupported decision action: ${action}.`);
  }

  if (kind === "resolution") {
    if (action === "create") {
      assertAllowedKeys(payload, RESOLUTION_CREATE_KEYS, "resolution.create");
      const normalized: Record<string, unknown> = {
        title: assertNonEmptyString(payload.title, "Resolution title", 500),
        type: assertNonEmptyString(payload.type, "Resolution type", 120),
        text: assertNonEmptyString(payload.text, "Resolution text", 20000),
        round_id: assertUuid(payload.round_id, "passed vote round"),
        effective_date: assertIsoDay(payload.effective_date, "Effective date"),
      };
      if (payload.decision_id != null) normalized.decision_id = String(payload.decision_id);
      return normalized;
    }
    if (action === "adopt" || action === "reject") {
      assertAllowedKeys(payload, new Set(["reason"]), `resolution.${action}`);
      if (action === "reject") {
        return { reason: assertNonEmptyString(payload.reason, "Rejection reason", 2000) };
      }
      return payload.reason == null ? {} : { reason: String(payload.reason) };
    }
    throw new Error(`Unsupported resolution action: ${action}.`);
  }

  // kind === "action"
  if (action === "create") {
    assertAllowedKeys(payload, ACTION_CREATE_KEYS, "action.create");
    const priority = String(payload.priority ?? "");
    if (!ALLOWED_PRIORITIES.has(priority)) {
      throw new Error("Action priority must be Critical, High, Normal, or Low.");
    }
    const normalized: Record<string, unknown> = {
      title: assertNonEmptyString(payload.title, "Action title", 500),
      decision_id: assertNonEmptyString(payload.decision_id, "Source decision ID", 200),
      owner_id: assertUuid(payload.owner_id, "action owner"),
      priority,
      due_date: assertIsoDay(payload.due_date, "Due date"),
    };
    if (payload.resolution_id != null) normalized.resolution_id = String(payload.resolution_id);
    return normalized;
  }
  if (action === "progress") {
    assertAllowedKeys(payload, new Set(["percent", "note", "document_ids"]), "action.progress");
    const pct = payload.percent;
    if (typeof pct !== "number" || !Number.isInteger(pct) || pct < 0 || pct > 100) {
      throw new Error("Progress percent must be an integer between 0 and 100.");
    }
    const note = assertNonEmptyString(payload.note, "Progress note", 4000);
    const docs = payload.document_ids ?? [];
    if (!Array.isArray(docs) || docs.length > 20 || docs.some((d) => typeof d !== "string" || !d.trim())) {
      throw new Error("document_ids must contain at most 20 valid document IDs.");
    }
    return { percent: pct, note, document_ids: docs.map((d) => d.trim()) };
  }
  if (action === "request_extension") {
    assertAllowedKeys(payload, new Set(["due_date", "reason"]), "action.request_extension");
    return {
      due_date: assertIsoDay(payload.due_date, "Requested due date"),
      reason: assertNonEmptyString(payload.reason, "Extension reason", 2000),
    };
  }
  if (action === "reassign") {
    assertAllowedKeys(payload, new Set(["owner_id", "reason"]), "action.reassign");
    return {
      owner_id: assertUuid(payload.owner_id, "new action owner"),
      reason: assertNonEmptyString(payload.reason, "Reassignment reason", 2000),
    };
  }
  if (action === "review_extension" || action === "review_completion") {
    assertAllowedKeys(payload, new Set(["accept", "reason"]), `action.${action}`);
    if (typeof payload.accept !== "boolean") {
      throw new Error("Review decision (accept) must be a boolean.");
    }
    return {
      accept: payload.accept,
      reason: assertNonEmptyString(payload.reason, "Review reason", 2000),
    };
  }
  if (action === "close") {
    assertAllowedKeys(payload, new Set([]), "action.close");
    return {};
  }
  throw new Error(`Unsupported action item action: ${action}.`);
}

function validateReceipt(raw: unknown, expectedKind: OutcomeKind): OutcomeCommandReceipt {
  if (!isRecord(raw)) {
    throw new Error("Unexpected response from convay_outcome_command.");
  }
  if (
    raw.kind !== expectedKind ||
    typeof raw.recordId !== "string" ||
    !raw.recordId ||
    typeof raw.meetingId !== "string" ||
    !raw.meetingId ||
    !Number.isInteger(raw.revision) ||
    Number(raw.revision) < 1 ||
    typeof raw.status !== "string" ||
    !raw.status ||
    typeof raw.replayed !== "boolean"
  ) {
    throw new Error("Incomplete receipt returned by convay_outcome_command.");
  }
  return {
    kind: expectedKind,
    recordId: raw.recordId,
    meetingId: raw.meetingId,
    revision: Number(raw.revision),
    status: raw.status,
    replayed: raw.replayed,
  };
}

export async function runOutcomeCommand(args: OutcomeCommandArgs): Promise<OutcomeCommandReceipt> {
  const tenant = normalizeTenantScope(args.tenantId);
  if (!tenant || !UUID_REGEX.test(tenant)) {
    throw new Error("A company workspace UUID is required.");
  }
  const meetingRecordId = assertNonEmptyString(args.meetingRecordId, "Meeting record ID", 200);
  const requestId = assertUuid(args.requestId ?? createActionRequestId(), "request");
  const isCreate = args.action === "create";
  if (isCreate && (args.recordId !== null || args.expectedRevision !== 0)) {
    throw new Error("Outcome creation requires recordId=null and expectedRevision=0.");
  }
  if (!isCreate && (!args.recordId || !Number.isInteger(args.expectedRevision) || args.expectedRevision < 1)) {
    throw new Error("Outcome updates require recordId and expectedRevision >= 1.");
  }
  const normalizedPayload = validateOutcomeCommandPayload(args.kind, args.action, args.payload, args.actorId);
  if (JSON.stringify(normalizedPayload).length > 65536) {
    throw new Error("Outcome payload exceeds the maximum allowed size.");
  }

  let res: Response;
  try {
    res = await convayAuth.authenticatedRequest("/rest/v1/rpc/convay_outcome_command", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        p_tenant: tenant,
        p_meeting: meetingRecordId,
        p_kind: args.kind,
        p_action: args.action,
        p_record: args.recordId,
        p_expected_revision: args.expectedRevision,
        p_request: requestId,
        p_payload: normalizedPayload,
      }),
    });
  } catch (err) {
    throw classifyRpcFailure(undefined, undefined, "Outcome command request failed.", err).error;
  }

  const body = await parseJsonSafe(res);
  if (res.ok === false) {
    throw classifyRpcFailure(res.status, body, "Outcome command was rejected.").error;
  }
  return validateReceipt(body, args.kind);
}

export async function queryOutcomeRegister(args: OutcomeRegisterQueryArgs): Promise<OutcomeRegisterResponse> {
  const tenant = normalizeTenantScope(args.tenantId);
  if (!tenant || !UUID_REGEX.test(tenant)) {
    throw new Error("A company workspace UUID is required.");
  }
  const sort = args.sort ?? "title";
  if (!ALLOWED_SORTS.has(sort)) {
    throw new Error("Invalid outcome register sort order.");
  }
  const offset = args.offset ?? 0;
  const limit = args.limit ?? 100;
  if (!Number.isInteger(offset) || offset < 0) {
    throw new Error("Outcome register offset must be a non-negative integer.");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
    throw new Error("Outcome register limit must be between 1 and 500.");
  }
  const search = args.search?.trim() || null;
  if (search && search.length > 200) {
    throw new Error("Search query must be 200 characters or fewer.");
  }
  const from = args.from ? assertIsoDay(args.from, "Start date") : null;
  const to = args.to ? assertIsoDay(args.to, "End date") : null;
  if (from && to && from > to) {
    throw new Error("Start date must be on or before end date.");
  }

  const allowedDims = new Set<string>(OUTCOME_REGISTER_DIMENSIONS[args.kind]);
  const filters: Record<string, string> = {};
  for (const [k, v] of Object.entries(args.filters ?? {})) {
    if (!allowedDims.has(k)) {
      throw new Error(`Invalid filter dimension "${k}" for ${args.kind} register.`);
    }
    if (typeof v !== "string" || v.length > 300) {
      throw new Error(`Invalid filter value for "${k}".`);
    }
    if (v.trim()) filters[k] = v.trim();
  }

  let res: Response;
  try {
    res = await convayAuth.authenticatedRequest("/rest/v1/rpc/convay_outcome_register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        p_tenant: tenant,
        p_kind: args.kind,
        p_record: args.recordId ?? null,
        p_search: search,
        p_filters: filters,
        p_from: from,
        p_to: to,
        p_sort: sort,
        p_offset: offset,
        p_limit: limit,
      }),
    });
  } catch (err) {
    throw classifyRpcFailure(undefined, undefined, "Outcome register query failed.", err).error;
  }

  const body = await parseJsonSafe(res);
  if (res.ok === false) {
    throw classifyRpcFailure(res.status, body, "Outcome register request was rejected.").error;
  }
  if (!isRecord(body) || body.kind !== args.kind || body.tenantId !== tenant || !Array.isArray(body.rows)) {
    throw new Error("Unexpected response from convay_outcome_register.");
  }
  if (typeof body.total !== "number" || !Number.isInteger(body.total) || body.total < 0) {
    throw new Error("Invalid total count returned by convay_outcome_register.");
  }
  return {
    kind: args.kind,
    tenantId: tenant,
    total: body.total,
    rows: body.rows as OutcomeRegisterRow[],
    ...(Array.isArray(body.history) ? { history: body.history as OutcomeHistoryEntry[] } : {}),
    ...(Array.isArray(body.updates) ? { updates: body.updates as ActionUpdateEntry[] } : {}),
  };
}

export const scopedOutcomesService = {
  runOutcomeCommand,
  queryOutcomeRegister,

  readOutcomeDetail(tenantId: string, kind: OutcomeKind, recordId: string) {
    return queryOutcomeRegister({
      tenantId,
      kind,
      recordId: assertNonEmptyString(recordId, "Outcome record ID", 200),
      offset: 0,
      limit: 1,
    });
  },

  createDecision(input: {
    tenantId: string;
    meetingRecordId: string;
    payload: DecisionCreatePayload;
    requestId?: string;
    actorId?: string;
  }) {
    return runOutcomeCommand({
      tenantId: input.tenantId,
      meetingRecordId: input.meetingRecordId,
      kind: "decision",
      action: "create",
      recordId: null,
      expectedRevision: 0,
      requestId: input.requestId,
      actorId: input.actorId,
      payload: { ...input.payload },
    });
  },

  editDecision(input: {
    tenantId: string;
    meetingRecordId: string;
    recordId: string;
    expectedRevision: number;
    payload: DecisionEditPayload;
    requestId?: string;
    actorId?: string;
  }) {
    return runOutcomeCommand({
      tenantId: input.tenantId,
      meetingRecordId: input.meetingRecordId,
      kind: "decision",
      action: "edit",
      recordId: input.recordId,
      expectedRevision: input.expectedRevision,
      requestId: input.requestId,
      actorId: input.actorId,
      payload: { ...input.payload },
    });
  },

  approveDecision(input: {
    tenantId: string;
    meetingRecordId: string;
    recordId: string;
    expectedRevision: number;
    reason?: string;
    requestId?: string;
  }) {
    return runOutcomeCommand({
      tenantId: input.tenantId,
      meetingRecordId: input.meetingRecordId,
      kind: "decision",
      action: "approve",
      recordId: input.recordId,
      expectedRevision: input.expectedRevision,
      requestId: input.requestId,
      payload: input.reason != null ? { reason: input.reason } : {},
    });
  },

  deferDecision(input: {
    tenantId: string;
    meetingRecordId: string;
    recordId: string;
    expectedRevision: number;
    reason: string;
    requestId?: string;
  }) {
    return runOutcomeCommand({
      tenantId: input.tenantId,
      meetingRecordId: input.meetingRecordId,
      kind: "decision",
      action: "defer",
      recordId: input.recordId,
      expectedRevision: input.expectedRevision,
      requestId: input.requestId,
      payload: { reason: input.reason },
    });
  },

  implementDecision(input: {
    tenantId: string;
    meetingRecordId: string;
    recordId: string;
    expectedRevision: number;
    reason?: string;
    requestId?: string;
  }) {
    return runOutcomeCommand({
      tenantId: input.tenantId,
      meetingRecordId: input.meetingRecordId,
      kind: "decision",
      action: "implement",
      recordId: input.recordId,
      expectedRevision: input.expectedRevision,
      requestId: input.requestId,
      payload: input.reason != null ? { reason: input.reason } : {},
    });
  },

  createResolution(input: {
    tenantId: string;
    meetingRecordId: string;
    payload: ResolutionCreatePayload;
    requestId?: string;
  }) {
    return runOutcomeCommand({
      tenantId: input.tenantId,
      meetingRecordId: input.meetingRecordId,
      kind: "resolution",
      action: "create",
      recordId: null,
      expectedRevision: 0,
      requestId: input.requestId,
      payload: { ...input.payload },
    });
  },

  adoptResolution(input: {
    tenantId: string;
    meetingRecordId: string;
    recordId: string;
    expectedRevision: number;
    reason?: string;
    requestId?: string;
  }) {
    return runOutcomeCommand({
      tenantId: input.tenantId,
      meetingRecordId: input.meetingRecordId,
      kind: "resolution",
      action: "adopt",
      recordId: input.recordId,
      expectedRevision: input.expectedRevision,
      requestId: input.requestId,
      payload: input.reason != null ? { reason: input.reason } : {},
    });
  },

  rejectResolution(input: {
    tenantId: string;
    meetingRecordId: string;
    recordId: string;
    expectedRevision: number;
    reason: string;
    requestId?: string;
  }) {
    return runOutcomeCommand({
      tenantId: input.tenantId,
      meetingRecordId: input.meetingRecordId,
      kind: "resolution",
      action: "reject",
      recordId: input.recordId,
      expectedRevision: input.expectedRevision,
      requestId: input.requestId,
      payload: { reason: input.reason },
    });
  },

  createActionItem(input: {
    tenantId: string;
    meetingRecordId: string;
    payload: ActionCreatePayload;
    requestId?: string;
  }) {
    return runOutcomeCommand({
      tenantId: input.tenantId,
      meetingRecordId: input.meetingRecordId,
      kind: "action",
      action: "create",
      recordId: null,
      expectedRevision: 0,
      requestId: input.requestId,
      payload: { ...input.payload },
    });
  },

  recordActionProgress(input: {
    tenantId: string;
    meetingRecordId: string;
    recordId: string;
    expectedRevision: number;
    payload: ActionProgressPayload;
    requestId?: string;
  }) {
    return runOutcomeCommand({
      tenantId: input.tenantId,
      meetingRecordId: input.meetingRecordId,
      kind: "action",
      action: "progress",
      recordId: input.recordId,
      expectedRevision: input.expectedRevision,
      requestId: input.requestId,
      payload: { ...input.payload },
    });
  },

  requestActionExtension(input: {
    tenantId: string;
    meetingRecordId: string;
    recordId: string;
    expectedRevision: number;
    due_date: string;
    reason: string;
    requestId?: string;
  }) {
    return runOutcomeCommand({
      tenantId: input.tenantId,
      meetingRecordId: input.meetingRecordId,
      kind: "action",
      action: "request_extension",
      recordId: input.recordId,
      expectedRevision: input.expectedRevision,
      requestId: input.requestId,
      payload: { due_date: input.due_date, reason: input.reason },
    });
  },

  reassignActionItem(input: {
    tenantId: string;
    meetingRecordId: string;
    recordId: string;
    expectedRevision: number;
    owner_id: string;
    reason: string;
    requestId?: string;
  }) {
    return runOutcomeCommand({
      tenantId: input.tenantId,
      meetingRecordId: input.meetingRecordId,
      kind: "action",
      action: "reassign",
      recordId: input.recordId,
      expectedRevision: input.expectedRevision,
      requestId: input.requestId,
      payload: { owner_id: input.owner_id, reason: input.reason },
    });
  },

  reviewActionExtension(input: {
    tenantId: string;
    meetingRecordId: string;
    recordId: string;
    expectedRevision: number;
    accept: boolean;
    reason: string;
    requestId?: string;
  }) {
    return runOutcomeCommand({
      tenantId: input.tenantId,
      meetingRecordId: input.meetingRecordId,
      kind: "action",
      action: "review_extension",
      recordId: input.recordId,
      expectedRevision: input.expectedRevision,
      requestId: input.requestId,
      payload: { accept: input.accept, reason: input.reason },
    });
  },

  reviewActionCompletion(input: {
    tenantId: string;
    meetingRecordId: string;
    recordId: string;
    expectedRevision: number;
    accept: boolean;
    reason: string;
    requestId?: string;
  }) {
    return runOutcomeCommand({
      tenantId: input.tenantId,
      meetingRecordId: input.meetingRecordId,
      kind: "action",
      action: "review_completion",
      recordId: input.recordId,
      expectedRevision: input.expectedRevision,
      requestId: input.requestId,
      payload: { accept: input.accept, reason: input.reason },
    });
  },

  closeActionItem(input: {
    tenantId: string;
    meetingRecordId: string;
    recordId: string;
    expectedRevision: number;
    requestId?: string;
  }) {
    return runOutcomeCommand({
      tenantId: input.tenantId,
      meetingRecordId: input.meetingRecordId,
      kind: "action",
      action: "close",
      recordId: input.recordId,
      expectedRevision: input.expectedRevision,
      requestId: input.requestId,
      payload: {},
    });
  },
};
