import { convayAuth } from "../supabase/convayAuth";
import { createActionRequestId } from "../meetings/durableActionRecovery";
import { classifyRpcFailure, normalizeTenantScope } from "../meetings/submissionIntentRecovery";

export type ContentTemplateKind = "minutes" | "resolution" | "document";
export type ContentTemplateLanguage = "English" | "Bengali" | "Both";
export type ContentTemplateFormat = "Text" | "PDF" | "DOCX" | "XLSX";

export const CONTENT_TEMPLATE_LANGUAGES = ["English", "Bengali", "Both"] as const;
export const CONTENT_TEMPLATE_FORMATS = ["Text", "PDF", "DOCX", "XLSX"] as const;
export const CONTENT_TEMPLATE_VARIABLES = [
  "meeting_title",
  "meeting_date",
  "governance_body",
] as const;

export type ContentTemplateAction =
  | "list"
  | "available"
  | "read"
  | "history"
  | "create"
  | "revise"
  | "activate"
  | "archive"
  | "duplicate"
  | "render"
  | "bind";

export interface ContentTemplateFields {
  name: string;
  category: string;
  language: ContentTemplateLanguage;
  file_format: ContentTemplateFormat;
  description?: string;
  body: string;
  body_record_id?: string | null;
}

export interface ContentTemplateSummary {
  id: string;
  kind: ContentTemplateKind;
  bodyRecordId: string | null;
  revision: number;
  activeRevision: number | null;
  archived: boolean;
  name: string;
  category: string;
  language: ContentTemplateLanguage;
  fileFormat: ContentTemplateFormat;
}

export interface AvailableContentTemplate {
  id: string;
  revision: number;
  name: string;
  category: string;
  language: ContentTemplateLanguage;
  fileFormat: ContentTemplateFormat;
  bodyRecordId: string | null;
}

export interface ContentTemplateDetail {
  id: string;
  kind: ContentTemplateKind;
  revision: number;
  activeRevision: number | null;
  archived: boolean;
  bodyRecordId: string | null;
  name: string;
  category: string;
  language: ContentTemplateLanguage;
  fileFormat: ContentTemplateFormat;
  description: string;
  body: string;
  sha256: string;
}

export interface ContentTemplateVersionSummary {
  revision: number;
  name: string;
  createdAt: string;
  sha256: string;
}

export interface ContentTemplateMutationReceipt {
  templateId: string;
  revision: number;
  action: ContentTemplateAction;
  replayed: boolean;
}

export interface ContentTemplateRenderResult {
  templateId: string;
  revision: number;
  body: string;
  sha256: string;
  fileFormat: ContentTemplateFormat;
}

export interface ContentTemplateBindReceipt {
  templateId: string;
  revision: number;
  targetId: string;
  targetKey: string;
  replayed: boolean;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_LANGUAGES = new Set<string>(CONTENT_TEMPLATE_LANGUAGES);
const ALLOWED_FORMATS = new Set<string>(CONTENT_TEMPLATE_FORMATS);
const ALLOWED_VARIABLES = new Set<string>(CONTENT_TEMPLATE_VARIABLES);
const ALLOWED_FIELDS = new Set<string>([
  "name",
  "category",
  "language",
  "file_format",
  "description",
  "body",
  "body_record_id",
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
 * Validates template body placeholders against the exact PR #469 SQL contract
 * (`convay_private.validate_content_template`).
 */
export function validateContentTemplateVariables(body: string): string | null {
  const unknown = new Set<string>();
  for (const match of body.matchAll(/\{\{([a-z_]+)\}\}/g)) {
    const token = match[1];
    if (!ALLOWED_VARIABLES.has(token)) {
      unknown.add(token);
    }
  }
  if (unknown.size > 0) {
    return `Unsupported template variable(s): ${Array.from(unknown).join(", ")}. Allowed: ${CONTENT_TEMPLATE_VARIABLES.map((v) => `{{${v}}}`).join(", ")}.`;
  }
  const remainder = body.replace(/\{\{[a-z_]+\}\}/g, "");
  if (/[{}]/.test(remainder)) {
    return `Invalid template variable syntax. Use exact tokens: ${CONTENT_TEMPLATE_VARIABLES.map((v) => `{{${v}}}`).join(", ")}.`;
  }
  return null;
}

/**
 * Validates and normalizes content template fields before sending to
 * `public.convay_content_template_command`.
 */
export function validateContentTemplateFields(input: ContentTemplateFields): Record<string, unknown> {
  const raw = input as unknown as Record<string, unknown>;
  const extra = Object.keys(raw).filter((k) => !ALLOWED_FIELDS.has(k));
  if (extra.length > 0) {
    throw new Error(`Unexpected content template field(s): ${extra.join(", ")}.`);
  }

  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name.length < 1 || name.length > 160) {
    throw new Error("Template name must be between 1 and 160 characters.");
  }
  const category = typeof input.category === "string" ? input.category.trim() : "";
  if (category.length < 1 || category.length > 100) {
    throw new Error("Template category must be between 1 and 100 characters.");
  }
  if (!ALLOWED_LANGUAGES.has(input.language)) {
    throw new Error("Language must be English, Bengali, or Both.");
  }
  if (!ALLOWED_FORMATS.has(input.file_format)) {
    throw new Error("File format must be Text, PDF, DOCX, or XLSX.");
  }
  const description = typeof input.description === "string" ? input.description : "";
  if (description.length > 2000) {
    throw new Error("Description must be 2,000 characters or fewer.");
  }
  const body = typeof input.body === "string" ? input.body : "";
  if (body.trim().length < 1 || body.length > 100000) {
    throw new Error("Template body must be between 1 and 100,000 characters.");
  }
  const varError = validateContentTemplateVariables(body);
  if (varError) {
    throw new Error(varError);
  }

  const payload: Record<string, unknown> = {
    name,
    category,
    language: input.language,
    file_format: input.file_format,
    description,
    body,
  };
  if (input.body_record_id != null && String(input.body_record_id).trim() !== "") {
    payload.body_record_id = String(input.body_record_id).trim();
  }
  return payload;
}

async function callContentTemplateRpc<T>(args: {
  tenantId: string;
  kind: ContentTemplateKind;
  action: ContentTemplateAction;
  templateId: string | null;
  revision: number | null;
  requestId: string | null;
  payload: Record<string, unknown>;
}): Promise<T> {
  const tenant = normalizeTenantScope(args.tenantId);
  if (!tenant || !UUID_REGEX.test(tenant)) {
    throw new Error("A company workspace UUID is required.");
  }

  let res: Response;
  try {
    res = await convayAuth.authenticatedRequest("/rest/v1/rpc/convay_content_template_command", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        p_tenant: tenant,
        p_kind: args.kind,
        p_action: args.action,
        p_template: args.templateId,
        p_revision: args.revision,
        p_request: args.requestId,
        p_payload: args.payload,
      }),
    });
  } catch (err) {
    throw classifyRpcFailure(undefined, undefined, "Content template request failed.", err).error;
  }

  const body = await parseJsonSafe(res);
  if (res.ok === false) {
    throw classifyRpcFailure(res.status, body, "Content template action was rejected.").error;
  }
  if (!isRecord(body)) {
    throw new Error("Unexpected response from convay_content_template_command.");
  }
  return body as T;
}

export const governedContentTemplateService = {
  async list(tenantId: string, kind: ContentTemplateKind): Promise<ContentTemplateSummary[]> {
    const raw = await callContentTemplateRpc<{ templates?: ContentTemplateSummary[] }>({
      tenantId,
      kind,
      action: "list",
      templateId: null,
      revision: null,
      requestId: null,
      payload: {},
    });
    return Array.isArray(raw.templates) ? raw.templates : [];
  },

  async available(
    tenantId: string,
    kind: ContentTemplateKind,
    meetingId?: string | null,
  ): Promise<AvailableContentTemplate[]> {
    const trimmedMeeting = meetingId?.trim() || "";
    if ((kind === "minutes" || kind === "resolution") && !trimmedMeeting) {
      throw new Error("Meeting ID is required to list available minutes or resolution templates.");
    }
    const raw = await callContentTemplateRpc<{ templates?: AvailableContentTemplate[] }>({
      tenantId,
      kind,
      action: "available",
      templateId: null,
      revision: null,
      requestId: null,
      payload: trimmedMeeting ? { meeting_id: trimmedMeeting } : {},
    });
    return Array.isArray(raw.templates) ? raw.templates : [];
  },

  async read(
    tenantId: string,
    kind: ContentTemplateKind,
    templateId: string,
    revision?: number | null,
  ): Promise<ContentTemplateDetail> {
    const id = assertUuid(templateId, "template");
    if (revision != null && (!Number.isInteger(revision) || revision < 1)) {
      throw new Error("Template revision must be a positive integer.");
    }
    const raw = await callContentTemplateRpc<ContentTemplateDetail>({
      tenantId,
      kind,
      action: "read",
      templateId: id,
      revision: revision ?? null,
      requestId: null,
      payload: {},
    });
    if (raw.id !== id || typeof raw.body !== "string" || typeof raw.sha256 !== "string") {
      throw new Error("Invalid template detail returned by server.");
    }
    return raw;
  },

  async history(
    tenantId: string,
    kind: ContentTemplateKind,
    templateId: string,
  ): Promise<ContentTemplateVersionSummary[]> {
    const id = assertUuid(templateId, "template");
    const raw = await callContentTemplateRpc<{ versions?: ContentTemplateVersionSummary[] }>({
      tenantId,
      kind,
      action: "history",
      templateId: id,
      revision: null,
      requestId: null,
      payload: {},
    });
    return Array.isArray(raw.versions) ? raw.versions : [];
  },

  async create(input: {
    tenantId: string;
    kind: ContentTemplateKind;
    fields: ContentTemplateFields;
    requestId?: string;
  }): Promise<ContentTemplateMutationReceipt> {
    const requestId = assertUuid(input.requestId ?? createActionRequestId(), "request");
    const payload = validateContentTemplateFields(input.fields);
    const raw = await callContentTemplateRpc<ContentTemplateMutationReceipt>({
      tenantId: input.tenantId,
      kind: input.kind,
      action: "create",
      templateId: null,
      revision: 0,
      requestId,
      payload,
    });
    if (typeof raw.templateId !== "string" || !Number.isInteger(raw.revision) || typeof raw.replayed !== "boolean") {
      throw new Error("Incomplete receipt returned by convay_content_template_command(create).");
    }
    return raw;
  },

  async revise(input: {
    tenantId: string;
    kind: ContentTemplateKind;
    templateId: string;
    expectedRevision: number;
    fields: ContentTemplateFields;
    requestId?: string;
  }): Promise<ContentTemplateMutationReceipt> {
    const id = assertUuid(input.templateId, "template");
    if (!Number.isInteger(input.expectedRevision) || input.expectedRevision < 1) {
      throw new Error("Expected revision must be a positive integer.");
    }
    const requestId = assertUuid(input.requestId ?? createActionRequestId(), "request");
    const payload = validateContentTemplateFields(input.fields);
    const raw = await callContentTemplateRpc<ContentTemplateMutationReceipt>({
      tenantId: input.tenantId,
      kind: input.kind,
      action: "revise",
      templateId: id,
      revision: input.expectedRevision,
      requestId,
      payload,
    });
    if (raw.templateId !== id || !Number.isInteger(raw.revision) || typeof raw.replayed !== "boolean") {
      throw new Error("Incomplete receipt returned by convay_content_template_command(revise).");
    }
    return raw;
  },

  async activate(input: {
    tenantId: string;
    kind: ContentTemplateKind;
    templateId: string;
    expectedRevision: number;
    requestId?: string;
  }): Promise<ContentTemplateMutationReceipt> {
    const id = assertUuid(input.templateId, "template");
    if (!Number.isInteger(input.expectedRevision) || input.expectedRevision < 1) {
      throw new Error("Expected revision must be a positive integer.");
    }
    const requestId = assertUuid(input.requestId ?? createActionRequestId(), "request");
    const raw = await callContentTemplateRpc<ContentTemplateMutationReceipt>({
      tenantId: input.tenantId,
      kind: input.kind,
      action: "activate",
      templateId: id,
      revision: input.expectedRevision,
      requestId,
      payload: {},
    });
    if (raw.templateId !== id || !Number.isInteger(raw.revision) || typeof raw.replayed !== "boolean") {
      throw new Error("Incomplete receipt returned by convay_content_template_command(activate).");
    }
    return raw;
  },

  async archive(input: {
    tenantId: string;
    kind: ContentTemplateKind;
    templateId: string;
    expectedRevision: number;
    requestId?: string;
  }): Promise<ContentTemplateMutationReceipt> {
    const id = assertUuid(input.templateId, "template");
    if (!Number.isInteger(input.expectedRevision) || input.expectedRevision < 1) {
      throw new Error("Expected revision must be a positive integer.");
    }
    const requestId = assertUuid(input.requestId ?? createActionRequestId(), "request");
    const raw = await callContentTemplateRpc<ContentTemplateMutationReceipt>({
      tenantId: input.tenantId,
      kind: input.kind,
      action: "archive",
      templateId: id,
      revision: input.expectedRevision,
      requestId,
      payload: {},
    });
    if (raw.templateId !== id || !Number.isInteger(raw.revision) || typeof raw.replayed !== "boolean") {
      throw new Error("Incomplete receipt returned by convay_content_template_command(archive).");
    }
    return raw;
  },

  async duplicate(input: {
    tenantId: string;
    kind: ContentTemplateKind;
    templateId: string;
    expectedRevision: number;
    name: string;
    requestId?: string;
  }): Promise<ContentTemplateMutationReceipt> {
    const id = assertUuid(input.templateId, "template");
    if (!Number.isInteger(input.expectedRevision) || input.expectedRevision < 1) {
      throw new Error("Expected revision must be a positive integer.");
    }
    const name = input.name.trim();
    if (name.length < 1 || name.length > 160) {
      throw new Error("Duplicate template name must be between 1 and 160 characters.");
    }
    const requestId = assertUuid(input.requestId ?? createActionRequestId(), "request");
    const raw = await callContentTemplateRpc<ContentTemplateMutationReceipt>({
      tenantId: input.tenantId,
      kind: input.kind,
      action: "duplicate",
      templateId: id,
      revision: input.expectedRevision,
      requestId,
      payload: { name },
    });
    if (typeof raw.templateId !== "string" || !Number.isInteger(raw.revision) || typeof raw.replayed !== "boolean") {
      throw new Error("Incomplete receipt returned by convay_content_template_command(duplicate).");
    }
    return raw;
  },

  async render(input: {
    tenantId: string;
    kind: ContentTemplateKind;
    templateId: string;
    activeRevision: number;
    meetingId?: string | null;
  }): Promise<ContentTemplateRenderResult> {
    const id = assertUuid(input.templateId, "template");
    if (!Number.isInteger(input.activeRevision) || input.activeRevision < 1) {
      throw new Error("Active template revision is required.");
    }
    const trimmedMeeting = input.meetingId?.trim() || "";
    if ((input.kind === "minutes" || input.kind === "resolution") && !trimmedMeeting) {
      throw new Error("Meeting ID is required to render minutes or resolution templates.");
    }
    const raw = await callContentTemplateRpc<ContentTemplateRenderResult>({
      tenantId: input.tenantId,
      kind: input.kind,
      action: "render",
      templateId: id,
      revision: input.activeRevision,
      requestId: null,
      payload: trimmedMeeting ? { meeting_id: trimmedMeeting } : {},
    });
    if (
      raw.templateId !== id ||
      raw.revision !== input.activeRevision ||
      typeof raw.body !== "string" ||
      typeof raw.sha256 !== "string"
    ) {
      throw new Error("Invalid render response returned by server.");
    }
    return raw;
  },

  async bind(input: {
    tenantId: string;
    kind: ContentTemplateKind;
    templateId: string;
    activeRevision: number;
    targetId: string;
    meetingId?: string | null;
    requestId?: string;
  }): Promise<ContentTemplateBindReceipt> {
    const id = assertUuid(input.templateId, "template");
    if (!Number.isInteger(input.activeRevision) || input.activeRevision < 1) {
      throw new Error("Active template revision is required.");
    }
    const targetId = input.targetId.trim();
    if (!targetId || targetId.length > 180) {
      throw new Error("Draft target ID (1–180 characters) is required.");
    }
    const trimmedMeeting = input.meetingId?.trim() || "";
    if ((input.kind === "minutes" || input.kind === "resolution") && !trimmedMeeting) {
      throw new Error("Meeting ID is required to bind minutes or resolution templates.");
    }
    const requestId = assertUuid(input.requestId ?? createActionRequestId(), "request");
    const payload: Record<string, unknown> = { target_id: targetId };
    if (trimmedMeeting) payload.meeting_id = trimmedMeeting;

    const raw = await callContentTemplateRpc<ContentTemplateBindReceipt>({
      tenantId: input.tenantId,
      kind: input.kind,
      action: "bind",
      templateId: id,
      revision: input.activeRevision,
      requestId,
      payload,
    });
    if (
      raw.templateId !== id ||
      raw.revision !== input.activeRevision ||
      raw.targetId !== targetId ||
      typeof raw.replayed !== "boolean"
    ) {
      throw new Error("Incomplete receipt returned by convay_content_template_command(bind).");
    }
    return raw;
  },
};
