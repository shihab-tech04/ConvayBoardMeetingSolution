import { convayAuth } from "../supabase/convayAuth";

type JsonAnswers = Record<string, unknown>;
export type PhaseScope = {
  tenantId: string;
  recordId: string;
  meetingId: string;
  templateId: string;
  templateRevision: number;
  stepId: string;
  phase: "during_meeting" | "post_meeting";
  actorId: string;
};
export type PhaseSnapshot = {
  scope: PhaseScope;
  meetingRevision: number;
  phaseRevision: number;
  stepRevision: number;
  answers: JsonAnswers;
  canWrite: boolean;
  replayed?: boolean;
};
export type PhaseIntent = {
  snapshot: PhaseSnapshot;
  requestId: string;
  answers: JsonAnswers;
};

export class PhaseSqlContractError extends Error {
  readonly definitiveRejection: boolean;
  readonly sqlReason?: string;

  constructor(
    message: string,
    options?: { definitiveRejection?: boolean; sqlReason?: string },
  ) {
    super(message);
    this.name = "PhaseSqlContractError";
    this.definitiveRejection = Boolean(options?.definitiveRejection);
    this.sqlReason = options?.sqlReason;
  }
}

const KNOWN_SQL_REJECTION_PATTERNS: Array<{
  pattern: RegExp;
  message: string;
  definitive: boolean;
}> = [
  {
    pattern: /Custom step requires additional field certification|Unsupported custom lifecycle step/i,
    message:
      "Additional SQL phase certification is required for linked options, attachments, regex validation, cross-step visibility, or non-MT-41 step answers.",
    definitive: true,
  },
  {
    pattern: /Configured step role denied/i,
    message: "Your role is not permitted to view or edit answers for this workflow step.",
    definitive: true,
  },
  {
    pattern: /Meeting phase is not writable/i,
    message: "This meeting status does not currently allow editing answers in this phase.",
    definitive: true,
  },
  {
    pattern: /Stale meeting or phase revision/i,
    message: "Another update was saved since you loaded this step. Reload stored answers and try again.",
    definitive: true,
  },
  {
    pattern: /Phase request intent differs|Hidden field cannot be written|Unknown or foreign step field|Required phase field missing/i,
    message: "The phase answer payload failed server validation. Review your entries and try again.",
    definitive: true,
  },
];

function object(value: unknown): value is JsonAnswers {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function revision(value: unknown, min: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min;
}
function uuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}

export function equalPhaseAnswers(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => equalPhaseAnswers(v, b[i]))
    );
  }
  return (
    object(a) &&
    object(b) &&
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(
      (k) => Object.prototype.hasOwnProperty.call(b, k) && equalPhaseAnswers(a[k], b[k]),
    )
  );
}

async function request(path: string, init: RequestInit): Promise<unknown> {
  const res = await convayAuth.authenticatedRequest(path, init);
  if (!res.ok) {
    let rawMsg = "";
    try {
      const body = (await res.json()) as { message?: unknown; error?: unknown; details?: unknown };
      if (typeof body?.message === "string") rawMsg = body.message;
      else if (typeof body?.error === "string") rawMsg = body.error;
    } catch {
      rawMsg = "";
    }
    if (rawMsg) {
      for (const entry of KNOWN_SQL_REJECTION_PATTERNS) {
        if (entry.pattern.test(rawMsg)) {
          throw new PhaseSqlContractError(entry.message, {
            definitiveRejection: entry.definitive,
            sqlReason: rawMsg,
          });
        }
      }
    }
    throw new Error(
      "The authorized phase answer request was not accepted. Refresh or retry the same save.",
    );
  }
  return res.json();
}

export async function resolvePhaseScope(
  input: Omit<PhaseScope, "tenantId">,
): Promise<PhaseScope> {
  if (
    !uuid(input.actorId) ||
    !uuid(input.templateId) ||
    !revision(input.templateRevision, 1) ||
    !input.recordId ||
    !input.meetingId
  ) {
    throw new Error("Verified meeting identity required.");
  }
  const query = new URLSearchParams({
    entity_key: "eq.bms.meetings",
    record_id: "eq." + input.recordId,
    select: "record_id,tenant_id,payload",
    limit: "2",
  });
  const result = await request("/rest/v1/convay_entity_records?" + query.toString(), {
    method: "GET",
  });
  if (!Array.isArray(result) || result.length !== 1 || !object(result[0])) {
    throw new Error("Meeting record unavailable.");
  }
  const row = result[0];
  const payload = row.payload;
  if (
    row.record_id !== input.recordId ||
    !uuid(row.tenant_id) ||
    !object(payload) ||
    payload.meeting_id !== input.meetingId ||
    payload.template_id !== input.templateId ||
    Number(payload.template_revision) !== input.templateRevision
  ) {
    throw new Error("Authorized tenant meeting and pinned template required.");
  }
  return { ...input, tenantId: row.tenant_id };
}

export function parsePhaseSnapshot(
  raw: unknown,
  scope: PhaseScope,
  intent?: PhaseIntent,
): PhaseSnapshot {
  if (
    !object(raw) ||
    raw.state !== (intent ? "committed" : "read") ||
    raw.tenant_id !== scope.tenantId ||
    raw.record_id !== scope.recordId ||
    raw.meeting_id !== scope.meetingId ||
    raw.template_id !== scope.templateId ||
    raw.template_revision !== scope.templateRevision ||
    raw.step_id !== scope.stepId ||
    raw.phase !== scope.phase ||
    raw.actor_id !== scope.actorId ||
    !revision(raw.meeting_revision, 1) ||
    !revision(raw.phase_revision, 0) ||
    !revision(raw.step_revision, 0) ||
    raw.step_revision > raw.phase_revision ||
    !object(raw.answers) ||
    typeof raw.can_write !== "boolean"
  ) {
    throw new Error("Unverified phase answer response.");
  }
  if (
    intent &&
    (raw.request_id !== intent.requestId ||
      raw.meeting_revision !== intent.snapshot.meetingRevision ||
      raw.phase_revision !== intent.snapshot.phaseRevision + 1 ||
      raw.step_revision !== intent.snapshot.stepRevision + 1 ||
      !equalPhaseAnswers(raw.answers, intent.answers))
  ) {
    throw new Error("Save receipt does not match the frozen request.");
  }
  return {
    scope,
    meetingRevision: raw.meeting_revision,
    phaseRevision: raw.phase_revision,
    stepRevision: raw.step_revision,
    answers: raw.answers,
    canWrite: raw.can_write,
    ...(typeof raw.replayed === "boolean" ? { replayed: raw.replayed } : {}),
  };
}

async function rpc(scope: PhaseScope, intent?: PhaseIntent): Promise<PhaseSnapshot> {
  const raw = await request("/rest/v1/rpc/convay_meeting_phase_answers", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      p_action: intent ? "commit" : "read",
      p_tenant_id: scope.tenantId,
      p_record_id: scope.recordId,
      p_template_id: scope.templateId,
      p_template_revision: scope.templateRevision,
      p_step_id: scope.stepId,
      p_request_id: intent?.requestId ?? null,
      p_expected_meeting_revision: intent?.snapshot.meetingRevision ?? null,
      p_expected_phase_revision: intent?.snapshot.phaseRevision ?? null,
      p_answers: intent?.answers ?? null,
    }),
  });
  return parsePhaseSnapshot(raw, scope, intent);
}

export function readPhaseAnswers(scope: PhaseScope) {
  return rpc(scope);
}

export async function savePhaseAnswers(intent: PhaseIntent) {
  const committed = await rpc(intent.snapshot.scope, intent);
  const latest = await rpc(intent.snapshot.scope);
  if (
    latest.stepRevision !== committed.stepRevision ||
    latest.phaseRevision < committed.phaseRevision ||
    !equalPhaseAnswers(latest.answers, committed.answers)
  ) {
    throw new Error(
      "Save receipt obtained, but latest readback differs. Reload before making another change.",
    );
  }
  return latest;
}
