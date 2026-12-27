import { convayAuth } from "../supabase/convayAuth";
import { createActionRequestId } from "../meetings/durableActionRecovery";
import { classifyRpcFailure, normalizeTenantScope } from "../meetings/submissionIntentRecovery";

export interface MeetingWorkflowStepConfig {
  name: string;
  approver_ids: string[];
}

export interface MeetingWorkflowConfig {
  name: string;
  description?: string;
  allow_self_approval: boolean;
  allow_revision: boolean;
  steps: MeetingWorkflowStepConfig[];
}

export interface MeetingWorkflowDefinition {
  id: string;
  current_version: number;
  revision: number;
  active_version: number | null;
  archived: boolean;
  config: MeetingWorkflowConfig;
  replayed?: boolean;
}

export interface MeetingWorkflowVersionRecord {
  version: number;
  config: MeetingWorkflowConfig;
  created_by: string;
  created_at: string;
}

export interface MeetingWorkflowAdminEvent {
  id: number;
  tenant_id: string;
  definition_id: string;
  action: string;
  version: number;
  actor_id: string;
  occurred_at: string;
}

export interface MeetingWorkflowHistory {
  id: string;
  versions: MeetingWorkflowVersionRecord[];
  events: MeetingWorkflowAdminEvent[];
}

export interface MeetingWorkflowRuntimeEvent {
  attempt: number;
  step: number;
  action: string;
  actor_id: string;
  reason: string | null;
  occurred_at: string;
}

export type MeetingWorkflowRuntimeStatus =
  | { configured: false; restricted?: boolean }
  | {
      configured: true;
      definition_id: string;
      version: number;
      attempt: number;
      state: "Pending Approval" | "Revision Requested" | "Rejected" | "Approved";
      next_step: number;
      steps: MeetingWorkflowStepConfig[];
      events: MeetingWorkflowRuntimeEvent[];
    };

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(value: string, label: string): string {
  const trimmed = value.trim();
  if (!UUID_REGEX.test(trimmed)) {
    throw new Error(`Valid ${label} UUID is required.`);
  }
  return trimmed;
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

export function validateMeetingWorkflowConfig(config: MeetingWorkflowConfig): MeetingWorkflowConfig {
  const name = config.name.trim();
  if (name.length < 3 || name.length > 160) {
    throw new Error("Workflow name must be between 3 and 160 characters.");
  }
  const description = (config.description ?? "").trim();
  if (description.length > 2000) {
    throw new Error("Workflow description must be 2000 characters or fewer.");
  }
  if (!Array.isArray(config.steps) || config.steps.length < 1 || config.steps.length > 20) {
    throw new Error("Configure between 1 and 20 ordered approval steps.");
  }

  const normalizedSteps: MeetingWorkflowStepConfig[] = config.steps.map((step, index) => {
    const stepName = step.name.trim();
    if (!stepName || stepName.length > 120) {
      throw new Error(`Step ${index + 1} name must be 1–120 characters.`);
    }
    const uniqueApprovers = Array.from(
      new Set(
        (step.approver_ids ?? [])
          .map((id) => id.trim())
          .filter(Boolean),
      ),
    );
    if (uniqueApprovers.length < 1 || uniqueApprovers.length > 100) {
      throw new Error(`Step ${index + 1} requires between 1 and 100 unique reviewers.`);
    }
    for (const id of uniqueApprovers) {
      if (!UUID_REGEX.test(id)) {
        throw new Error(`Step ${index + 1} contains an invalid reviewer UUID (${id}).`);
      }
    }
    return {
      name: stepName,
      approver_ids: uniqueApprovers,
    };
  });

  return {
    name,
    ...(description ? { description } : {}),
    allow_self_approval: Boolean(config.allow_self_approval),
    allow_revision: Boolean(config.allow_revision),
    steps: normalizedSteps,
  };
}

async function callWorkflowAdminRpc<T>(args: {
  tenantId: string;
  action: "list" | "read" | "history" | "save" | "activate" | "deactivate" | "archive";
  definitionId: string | null;
  expectedRevision: number | null;
  requestId: string | null;
  config: Record<string, unknown> | null;
}): Promise<T> {
  const tenant = normalizeTenantScope(args.tenantId);
  if (!tenant || !UUID_REGEX.test(tenant)) {
    throw new Error("A company workspace UUID is required.");
  }
  let res: Response;
  try {
    res = await convayAuth.authenticatedRequest("/rest/v1/rpc/convay_meeting_workflow_admin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        p_tenant: tenant,
        p_action: args.action,
        p_definition: args.definitionId,
        p_expected: args.expectedRevision,
        p_request: args.requestId,
        p_config: args.config,
      }),
    });
  } catch (err) {
    throw classifyRpcFailure(undefined, undefined, "Workflow administration request failed.", err).error;
  }

  const body = await parseJsonSafe(res);
  if (res.ok === false) {
    throw classifyRpcFailure(res.status, body, "Workflow administration action was rejected.").error;
  }
  if (!body || typeof body !== "object") {
    throw new Error("Unexpected response from convay_meeting_workflow_admin.");
  }
  return body as T;
}

export const meetingWorkflowAdminService = {
  async listDefinitions(tenantId: string): Promise<MeetingWorkflowDefinition[]> {
    const raw = await callWorkflowAdminRpc<{ definitions?: MeetingWorkflowDefinition[] }>({
      tenantId,
      action: "list",
      definitionId: null,
      expectedRevision: null,
      requestId: null,
      config: null,
    });
    return Array.isArray(raw.definitions) ? raw.definitions : [];
  },

  async readDefinition(tenantId: string, definitionId: string): Promise<MeetingWorkflowDefinition> {
    return callWorkflowAdminRpc<MeetingWorkflowDefinition>({
      tenantId,
      action: "read",
      definitionId: assertUuid(definitionId, "workflow definition"),
      expectedRevision: null,
      requestId: null,
      config: null,
    });
  },

  async readHistory(tenantId: string, definitionId: string): Promise<MeetingWorkflowHistory> {
    return callWorkflowAdminRpc<MeetingWorkflowHistory>({
      tenantId,
      action: "history",
      definitionId: assertUuid(definitionId, "workflow definition"),
      expectedRevision: null,
      requestId: null,
      config: null,
    });
  },

  async saveDefinition(input: {
    tenantId: string;
    definitionId: string | null;
    expectedRevision: number;
    config: MeetingWorkflowConfig;
    requestId?: string;
  }): Promise<MeetingWorkflowDefinition> {
    const normalized = validateMeetingWorkflowConfig(input.config);
    const requestId = assertUuid(input.requestId ?? createActionRequestId(), "request");
    if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) {
      throw new Error("A valid expected revision is required.");
    }
    const result = await callWorkflowAdminRpc<Omit<MeetingWorkflowDefinition, "config">>({
      tenantId: input.tenantId,
      action: "save",
      definitionId: input.definitionId ? assertUuid(input.definitionId, "workflow definition") : null,
      expectedRevision: input.expectedRevision,
      requestId,
      config: normalized as unknown as Record<string, unknown>,
    });
    return {
      ...result,
      config: normalized,
    };
  },

  async transitionDefinition(input: {
    tenantId: string;
    action: "activate" | "deactivate" | "archive";
    definitionId: string;
    expectedRevision: number;
    requestId?: string;
  }): Promise<Omit<MeetingWorkflowDefinition, "config">> {
    const requestId = assertUuid(input.requestId ?? createActionRequestId(), "request");
    if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) {
      throw new Error("A saved workflow revision is required. Refresh and try again.");
    }
    return callWorkflowAdminRpc<Omit<MeetingWorkflowDefinition, "config">>({
      tenantId: input.tenantId,
      action: input.action,
      definitionId: assertUuid(input.definitionId, "workflow definition"),
      expectedRevision: input.expectedRevision,
      requestId,
      config: {},
    });
  },

  async readMeetingStatus(tenantId: string, recordId: string): Promise<MeetingWorkflowRuntimeStatus> {
    const tenant = normalizeTenantScope(tenantId);
    const trimmedRecord = recordId.trim();
    if (!tenant || !UUID_REGEX.test(tenant) || !trimmedRecord) {
      return { configured: false };
    }
    let res: Response;
    try {
      res = await convayAuth.authenticatedRequest("/rest/v1/rpc/convay_meeting_workflow_status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          p_tenant: tenant,
          p_record: trimmedRecord,
        }),
      });
    } catch (err) {
      throw classifyRpcFailure(undefined, undefined, "Unable to read meeting workflow status.", err).error;
    }

    const body = await parseJsonSafe(res);
    if (res.ok === false) {
      const msg = body && typeof body === "object" && "message" in body ? String((body as { message?: unknown }).message ?? "") : "";
      const code = body && typeof body === "object" && "code" in body ? String((body as { code?: unknown }).code ?? "") : "";
      if (code === "42501" || res.status === 403 || /unavailable/i.test(msg)) {
        return { configured: false, restricted: true };
      }
      throw classifyRpcFailure(res.status, body, "Unable to read meeting workflow status.").error;
    }
    if (!body || typeof body !== "object") {
      return { configured: false };
    }
    return body as MeetingWorkflowRuntimeStatus;
  },
};
