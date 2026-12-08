import { convayAuth } from "../../../services/supabase/convayAuth";
import type { AgendaDocumentLink, AgendaSubmission } from "../../../data/boardMeetingData";
import type { AgendaStudioMetadata, AgendaTemplateKey } from "./agendaStudioTypes";

/**
 * Canonical A09 SQL RPC operation names for `public.convay_agenda_studio(p_operation, p_request)`.
 * SQL/RLS implementation is owned by the backend workstream (C01-C06).
 */
export type AgendaStudioRpcOperation =
  | "capabilities"
  | "setup_create"
  | "setup_update"
  | "draft_read"
  | "draft_save_batch"
  | "item_mutate"
  | "template_confirm"
  | "attachment_reserve"
  | "attachment_complete"
  | "attachment_link"
  | "attachment_unlink"
  | "attachment_read"
  | "attachment_list_library"
  | "send_submit"
  | "review_decision"
  | "comment_post"
  | "version_create";

export type AgendaStudioErrorCode =
  | "FORBIDDEN"
  | "VALIDATION"
  | "CONFLICT"
  | "DEPENDENCY_UNAVAILABLE"
  | "INVALID_STATE"
  | "UNAVAILABLE"
  | "NETWORK";

export interface AgendaStudioRpcRequest<TArgs = Record<string, unknown>> {
  request_id: string;
  root_id?: string | null;
  version_no?: number | null;
  expected_revision?: number | null;
  args: TArgs;
}

export interface AgendaStudioRpcSuccess<TData = Record<string, unknown>> {
  ok: true;
  request_id: string;
  root_id?: string | null;
  version_no?: number | null;
  revision?: number | null;
  status?: string | null;
  server_time?: string;
  data: TData;
}

export interface AgendaStudioRpcFailure {
  ok: false;
  request_id?: string;
  code: AgendaStudioErrorCode;
  message: string;
  field?: string;
  item_id?: string;
  retryable: boolean;
}

export type AgendaStudioRpcEnvelope<TData = Record<string, unknown>> =
  | AgendaStudioRpcSuccess<TData>
  | AgendaStudioRpcFailure;

export interface AgendaStudioBackendCapabilities {
  probed: boolean;
  rpcAvailable: boolean;
  /** C05 private staged upload bucket + reserve/complete/promote RPCs */
  privateUploadStagingAvailable: boolean;
  /** C06 template confirmation + content hash enforcement */
  templateHashConfirmationAvailable: boolean;
  /** C01-C04 authoritative Studio RPC operations */
  studioRpcOperations: string[];
  reason?: string;
}

export const DEFAULT_FAIL_CLOSED_CAPABILITIES: AgendaStudioBackendCapabilities = {
  probed: false,
  rpcAvailable: false,
  privateUploadStagingAvailable: false,
  templateHashConfirmationAvailable: false,
  studioRpcOperations: [],
  reason: "Private agenda attachment staging (C05) is awaiting backend capability verification.",
};

export class AgendaStudioApiError extends Error {
  readonly code: AgendaStudioErrorCode;
  readonly field?: string;
  readonly itemId?: string;
  readonly retryable: boolean;

  constructor(params: {
    code: AgendaStudioErrorCode;
    message: string;
    field?: string;
    itemId?: string;
    retryable?: boolean;
  }) {
    super(params.message);
    this.name = "AgendaStudioApiError";
    this.code = params.code;
    this.field = params.field;
    this.itemId = params.itemId;
    this.retryable = params.retryable ?? false;
  }
}

/**
 * Maps PostgreSQL SQLSTATE codes per A09 normative specification:
 * 42501 -> FORBIDDEN
 * 22023 -> VALIDATION
 * 40001 -> CONFLICT
 * 23503 -> DEPENDENCY_UNAVAILABLE
 * 23514 -> INVALID_STATE
 */
export function mapSqlStateToStudioErrorCode(sqlState?: string | null, httpStatus?: number): AgendaStudioErrorCode {
  switch ((sqlState ?? "").trim()) {
    case "42501":
      return "FORBIDDEN";
    case "22023":
      return "VALIDATION";
    case "40001":
      return "CONFLICT";
    case "23503":
      return "DEPENDENCY_UNAVAILABLE";
    case "23514":
      return "INVALID_STATE";
    default:
      if (httpStatus === 401 || httpStatus === 403) return "FORBIDDEN";
      if (httpStatus === 409) return "CONFLICT";
      if (httpStatus === 404 || httpStatus === 501) return "UNAVAILABLE";
      if (httpStatus && httpStatus >= 400 && httpStatus < 500) return "VALIDATION";
      return "UNAVAILABLE";
  }
}

// ── A08 Client-Side Upload Pre-Validation (15 MiB max, safe whitelist) ────────

export const AGENDA_UPLOAD_MAX_BYTES = 15 * 1024 * 1024; // 15 MiB = 15,728,640 bytes
export const AGENDA_UPLOAD_MAX_FILENAME_CHARS = 255;

export const ALLOWED_AGENDA_UPLOAD_EXTENSIONS = new Set([
  "pdf",
  "docx",
  "xlsx",
  "pptx",
  "txt",
  "csv",
  "png",
  "jpg",
  "jpeg",
]);

export const REJECTED_AGENDA_UPLOAD_EXTENSIONS = new Set([
  "exe",
  "bat",
  "cmd",
  "sh",
  "msi",
  "ps1",
  "vbs",
  "js",
  "mjs",
  "cjs",
  "html",
  "htm",
  "svg",
  "docm",
  "xlsm",
  "pptm",
  "dotm",
  "xltm",
  "potm",
  "scr",
  "dll",
  "com",
  "jar",
  "app",
]);

export const ALLOWED_AGENDA_UPLOAD_MIME_TYPES = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
  "text/csv",
  "application/csv",
  "image/png",
  "image/jpeg",
]);

export interface AgendaUploadValidationResult {
  valid: boolean;
  error?: string;
  extension?: string;
}

export function validateAgendaStagedUploadFile(file: {
  name: string;
  size: number;
  type?: string;
}): AgendaUploadValidationResult {
  const rawName = (file.name ?? "").trim();
  if (!rawName) {
    return { valid: false, error: "File name is required." };
  }
  const codePointLength = Array.from(rawName).length;
  if (codePointLength > AGENDA_UPLOAD_MAX_FILENAME_CHARS) {
    return {
      valid: false,
      error: `File name must be ${AGENDA_UPLOAD_MAX_FILENAME_CHARS} characters or fewer.`,
    };
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return { valid: false, error: "Empty files cannot be uploaded." };
  }
  if (file.size > AGENDA_UPLOAD_MAX_BYTES) {
    return {
      valid: false,
      error: "File exceeds the 15 MiB maximum limit for agenda attachments.",
    };
  }

  const lastDot = rawName.lastIndexOf(".");
  const ext = lastDot > 0 ? rawName.slice(lastDot + 1).toLowerCase() : "";
  if (!ext || REJECTED_AGENDA_UPLOAD_EXTENSIONS.has(ext) || !ALLOWED_AGENDA_UPLOAD_EXTENSIONS.has(ext)) {
    return {
      valid: false,
      error:
        "Unsupported or unsafe file type. Allowed formats: PDF, DOCX, XLSX, PPTX, TXT, CSV, PNG, JPEG. Executables and macro-enabled files are blocked.",
    };
  }

  const mime = (file.type ?? "").trim().toLowerCase();
  if (mime && !ALLOWED_AGENDA_UPLOAD_MIME_TYPES.has(mime)) {
    return {
      valid: false,
      error: `File MIME type (${mime}) is not permitted for agenda attachments.`,
    };
  }

  return { valid: true, extension: ext };
}

// ── Deterministic Content SHA-256 for C06 Template Confirmation ───────────────

export function buildCanonicalAgendaHashPayload(params: {
  root: AgendaSubmission;
  items: readonly AgendaSubmission[];
  studioMeta: AgendaStudioMetadata;
  docLinks: readonly AgendaDocumentLink[];
}): string {
  const { root, items, studioMeta, docLinks } = params;
  const activeItems = items
    .filter((i) => i.id !== root.id && i.approval_status !== "Archived")
    .sort((a, b) => {
      const la = a.agenda_level ?? 2;
      const lb = b.agenda_level ?? 2;
      if (la !== lb) return la - lb;
      const pa = a.parent_agenda_id ?? "";
      const pb = b.parent_agenda_id ?? "";
      if (pa !== pb) return pa.localeCompare(pb);
      const oa = a.display_order ?? 0;
      const ob = b.display_order ?? 0;
      if (oa !== ob) return oa - ob;
      return a.id.localeCompare(b.id);
    });

  const activeIds = new Set([root.id, ...activeItems.map((i) => i.id)]);
  const sortedLinks = docLinks
    .filter((l) => activeIds.has(l.agenda_id))
    .map((l) => ({
      agenda_id: l.agenda_id,
      document_id: l.document_id,
      document_version_id: l.document_version_id ?? "",
      display_order: l.display_order ?? 0,
    }))
    .sort((a, b) =>
      `${a.agenda_id}:${a.document_id}:${a.document_version_id}`.localeCompare(
        `${b.agenda_id}:${b.document_id}:${b.document_version_id}`,
      ),
    );

  const normalizeRow = (r: AgendaSubmission) => {
    const rec = r as unknown as Record<string, unknown>;
    return {
      id: r.id,
      parent_agenda_id: r.parent_agenda_id ?? "",
      agenda_level: r.agenda_level ?? 1,
      display_order: r.display_order ?? 0,
      agenda_title: (r.agenda_title ?? "").trim(),
      agenda_reference: (r.agenda_reference ?? "").trim(),
      committee: (r.committee ?? "").trim(),
      governance_body_id: typeof rec.governance_body_id === "string" ? rec.governance_body_id : "",
      meeting_type: (r.meeting_type ?? "").trim(),
      agenda_category: (r.agenda_category ?? "").trim(),
      submitting_division: (r.submitting_division ?? "").trim(),
      owner_user_id: r.owner_user_id ?? "",
      presenter_user_id: typeof rec.presenter_user_id === "string" ? rec.presenter_user_id : "",
      purpose: (r.purpose ?? "").trim(),
      priority: (r.priority ?? "").trim(),
      confidentiality: (r.confidentiality ?? "").trim(),
      voting_required: (r.voting_required ?? "").trim(),
      estimated_duration: (r.estimated_duration ?? "").trim(),
      preferred_meeting_date: (r.preferred_meeting_date ?? "").trim(),
      proposed_decision: (r.proposed_decision ?? "").trim(),
      financial_impact: (r.financial_impact ?? "").trim(),
      background_summary: typeof rec.background_summary === "string" ? rec.background_summary.trim() : "",
      description: (r.description ?? "").trim(),
    };
  };

  return JSON.stringify({
    v: studioMeta.business_version,
    root: normalizeRow(root),
    items: activeItems.map(normalizeRow),
    to: studioMeta.recipients_to.map((r) => r.user_id).sort(),
    cc: studioMeta.recipients_cc.map((r) => r.user_id).sort(),
    links: sortedLinks,
  });
}

function fallbackDeterministicHex256(input: string): string {
  // Deterministic 256-bit digest fallback for environments without SubtleCrypto
  const seeds = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35, 0x27d4eb2f, 0x165667b1, 0xd6e8feb8, 0xa5a3564e];
  const lanes = [...seeds];
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    for (let l = 0; l < lanes.length; l += 1) {
      lanes[l] = Math.imul(lanes[l] ^ (ch + l * 31 + i), 16777619) >>> 0;
    }
  }
  return lanes.map((n) => n.toString(16).padStart(8, "0")).join("");
}

export async function computeCanonicalContentSha256(params: {
  root: AgendaSubmission;
  items: readonly AgendaSubmission[];
  studioMeta: AgendaStudioMetadata;
  docLinks: readonly AgendaDocumentLink[];
}): Promise<string> {
  const payload = buildCanonicalAgendaHashPayload(params);
  try {
    if (typeof crypto !== "undefined" && crypto.subtle && typeof TextEncoder !== "undefined") {
      const bytes = new TextEncoder().encode(payload);
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    }
  } catch {
    // Fall through to deterministic digest in non-secure test contexts
  }
  return fallbackDeterministicHex256(payload);
}

// ── A09 RPC Transport & Session-Scoped Capability Cache ───────────────────────

export interface AgendaStudioRpcTransport {
  invoke<TData = Record<string, unknown>>(
    operation: AgendaStudioRpcOperation,
    request: AgendaStudioRpcRequest,
    signal?: AbortSignal,
  ): Promise<AgendaStudioRpcEnvelope<TData>>;
  probeCapabilities(scopeKey: string, signal?: AbortSignal): Promise<AgendaStudioBackendCapabilities>;
  resetCapabilityCache(scopeKey?: string): void;
}

export interface StagedAttachmentReserveArgs {
  item_id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  sha256?: string;
}

export interface StagedAttachmentReserveData {
  staged_attachment_id: string;
  upload_url: string;
  storage_path: string;
  expires_at?: string;
}

export interface TemplateConfirmArgs {
  template_key: AgendaTemplateKey;
  template_revision: number;
  content_sha256: string;
}

export function createAgendaStudioRpcClient(
  rpcPath = "/rest/v1/rpc/convay_agenda_studio",
): AgendaStudioRpcTransport {
  const capCache = new Map<string, AgendaStudioBackendCapabilities>();
  const inflightCap = new Map<string, Promise<AgendaStudioBackendCapabilities>>();

  async function invoke<TData = Record<string, unknown>>(
    operation: AgendaStudioRpcOperation,
    request: AgendaStudioRpcRequest,
    signal?: AbortSignal,
  ): Promise<AgendaStudioRpcEnvelope<TData>> {
    let res: Response;
    try {
      res = await convayAuth.authenticatedRequest(rpcPath, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          p_operation: operation,
          p_request: request,
        }),
        signal,
      });
    } catch (error) {
      return {
        ok: false,
        request_id: request.request_id,
        code: "NETWORK",
        message: error instanceof Error ? error.message : "Network error calling Agenda Studio RPC.",
        retryable: true,
      };
    }

    const body = (await res.json().catch(() => null)) as
      | (Partial<AgendaStudioRpcEnvelope<TData>> & { code?: string; message?: string; hint?: string })
      | null;

    if (!res.ok) {
      const mappedCode = mapSqlStateToStudioErrorCode(body?.code, res.status);
      return {
        ok: false,
        request_id: request.request_id,
        code: mappedCode,
        message:
          body?.message ||
          (res.status === 404
            ? "Agenda Studio backend RPC (convay_agenda_studio) is not deployed on this environment."
            : `Agenda Studio RPC failed (${res.status}).`),
        retryable: mappedCode === "CONFLICT" || res.status >= 500,
      };
    }

    if (body && typeof body === "object" && "ok" in body) {
      if (body.ok === true) {
        return {
          ok: true,
          request_id: body.request_id ?? request.request_id,
          root_id: body.root_id,
          version_no: body.version_no,
          revision: body.revision,
          status: body.status,
          server_time: body.server_time,
          data: (body.data ?? {}) as TData,
        };
      }
      const failBody = body as Partial<AgendaStudioRpcFailure>;
      return {
        ok: false,
        request_id: failBody.request_id ?? request.request_id,
        code: (failBody.code as AgendaStudioErrorCode) || "VALIDATION",
        message: failBody.message || "Agenda Studio request was rejected by server.",
        field: failBody.field,
        item_id: failBody.item_id,
        retryable: Boolean(failBody.retryable),
      };
    }

    return {
      ok: true,
      request_id: request.request_id,
      data: (body ?? {}) as TData,
    };
  }

  async function probeCapabilities(
    scopeKey: string,
    signal?: AbortSignal,
  ): Promise<AgendaStudioBackendCapabilities> {
    const cached = capCache.get(scopeKey);
    if (cached) return cached;
    const pending = inflightCap.get(scopeKey);
    if (pending) return pending;

    const promise = (async (): Promise<AgendaStudioBackendCapabilities> => {
      const reqId = `cap-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const res = await invoke<{
        operations?: string[];
        private_upload_staging?: boolean;
        template_hash_confirmation?: boolean;
      }>("capabilities", { request_id: reqId, args: {} }, signal);

      let result: AgendaStudioBackendCapabilities;
      if (!res.ok) {
        result = {
          probed: true,
          rpcAvailable: false,
          privateUploadStagingAvailable: false,
          templateHashConfirmationAvailable: false,
          studioRpcOperations: [],
          reason:
            res.code === "FORBIDDEN"
              ? "Your account is not permitted to use private agenda attachment staging."
              : "Private agenda attachment staging (C05) is awaiting backend SQL/Storage deployment. Choose an existing Document Library version or wait for backend staging deployment.",
        };
      } else {
        const ops = Array.isArray(res.data?.operations) ? res.data.operations : [];
        const hasStaging =
          Boolean(res.data?.private_upload_staging) ||
          (ops.includes("attachment_reserve") && ops.includes("attachment_complete"));
        result = {
          probed: true,
          rpcAvailable: true,
          privateUploadStagingAvailable: hasStaging,
          templateHashConfirmationAvailable:
            Boolean(res.data?.template_hash_confirmation) || ops.includes("template_confirm"),
          studioRpcOperations: ops,
          reason: hasStaging
            ? undefined
            : "Private agenda attachment staging (C05) is not enabled on this backend yet.",
        };
      }

      capCache.set(scopeKey, result);
      inflightCap.delete(scopeKey);
      return result;
    })();

    inflightCap.set(scopeKey, promise);
    return promise;
  }

  function resetCapabilityCache(scopeKey?: string): void {
    if (scopeKey) {
      capCache.delete(scopeKey);
      inflightCap.delete(scopeKey);
    } else {
      capCache.clear();
      inflightCap.clear();
    }
  }

  return { invoke, probeCapabilities, resetCapabilityCache };
}

export const defaultAgendaStudioRpcClient = createAgendaStudioRpcClient();
