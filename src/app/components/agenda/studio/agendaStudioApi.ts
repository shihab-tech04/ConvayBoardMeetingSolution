import { convayAuth } from "../../../services/supabase/convayAuth";
import { waitForAgendaRenderer } from "./agendaStudioRendererReadiness";
import type { AgendaDocumentLink, AgendaSubmission } from "../../../data/boardMeetingData";
import type { AccessSnapshot } from "../../../services/supabase/convayAccess";
import type {
  AgendaStagedAttachmentLink,
  AgendaStudioMetadata,
  AgendaTemplateKey,
} from "./agendaStudioTypes";

/**
 * Provisional A09 SQL RPC operation names for `public.convay_agenda_studio(p_operation, p_request)`.
 * Contract revision and exact operation registry must be confirmed by the SQL owner (C01-C16).
 */
export type AgendaStudioRpcOperation =
  | "capabilities"
  | "result"
  | "setup_create"
  | "setup_update"
  | "draft_list"
  | "draft_read"
  | "draft_save_batch"
  | "item_mutate"
  | "recipients_search"
  | "template_confirm"
  | "attachment_reserve"
  | "attachment_complete"
  | "attachment_link"
  | "attachment_unlink"
  | "attachment_read"
  | "attachment_list_library"
  | "send_submit"
  | "self_approve"
  | "review_decision"
  | "comment_post"
  | "comment_reply"
  | "comments_read"
  | "version_create"
  | "version_reopen"
  | "version_archive"
  | "version_restore"
  | "version_read_exact"
  | "version_list"
  | "version_compare"
  | "notifications_resolve"
  | "meeting_bind_approved"
  | "meeting_bind_approved_set"
  | "temp_agenda_promote";

export type AgendaStudioErrorCode =
  | "FORBIDDEN"
  | "VALIDATION"
  | "CONFLICT"
  | "DEPENDENCY_UNAVAILABLE"
  | "INVALID_STATE"
  | "INVALID_SNAPSHOT"
  | "UNKNOWN_COMMIT"
  | "QUOTA_EXCEEDED"
  | "UNAVAILABLE"
  | "NETWORK";

const KNOWN_ERROR_CODES = new Set<AgendaStudioErrorCode>([
  "FORBIDDEN",
  "VALIDATION",
  "CONFLICT",
  "DEPENDENCY_UNAVAILABLE",
  "INVALID_STATE",
  "INVALID_SNAPSHOT",
  "UNKNOWN_COMMIT",
  "QUOTA_EXCEEDED",
  "UNAVAILABLE",
  "NETWORK",
]);

const MUTATION_OPERATIONS = new Set<AgendaStudioRpcOperation>([
  "setup_create",
  "setup_update",
  "draft_save_batch",
  "item_mutate",
  "template_confirm",
  "attachment_reserve",
  "attachment_complete",
  "attachment_link",
  "attachment_unlink",
  "send_submit",
  "self_approve",
  "review_decision",
  "comment_post",
  "comment_reply",
  "version_create",
  "version_reopen",
  "version_archive",
  "version_restore",
  "meeting_bind_approved",
  "meeting_bind_approved_set",
  "temp_agenda_promote",
]);

const MEETING_SCOPED_SET_OPERATIONS = new Set<string>([
  "meeting_bind_approved_set",
]);

const REQUIRED_C01_C02_OPERATIONS = [
  "setup_create",
  "setup_update",
  "draft_read",
  "draft_save_batch",
  "item_mutate",
  "result",
] as const;

const REQUIRED_C05_STAGING_OPERATIONS = [
  "attachment_reserve",
  "attachment_complete",
  "attachment_link",
  "attachment_unlink",
  "attachment_read",
  "attachment_list_library",
] as const;

export const SUPPORTED_STUDIO_CONTRACT_REVISIONS = new Set(["1", "2", "v1", "v2", "v2.0"]);

// ── RFC 4122 UUID & Decimal-String Revision Helpers (R2-02) ──────────────────

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DECIMAL_REVISION_REGEX = /^[1-9]\d*$/;

export function isValidUuid(value?: string | null): boolean {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}

export function createStudioRequestId(): string {
  if (typeof globalThis.crypto !== "undefined") {
    if (typeof globalThis.crypto.randomUUID === "function") {
      return globalThis.crypto.randomUUID();
    }
    if (typeof globalThis.crypto.getRandomValues === "function") {
      const bytes = new Uint8Array(16);
      globalThis.crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
      bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
  }
  throw new AgendaStudioApiError({
    code: "DEPENDENCY_UNAVAILABLE",
    message: "Cryptographic UUID generator is unavailable in this browser context.",
  });
}

export function isValidRevisionDecimalString(value: unknown): value is string {
  return typeof value === "string" && DECIMAL_REVISION_REGEX.test(value.trim());
}

export function toRevisionDecimalString(value: string | number | bigint | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") {
    return value > 0n ? value.toString() : null;
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 1) return null;
    return String(value);
  }
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return DECIMAL_REVISION_REGEX.test(trimmed) ? trimmed : null;
}

/**
 * Losslessly compares two positive decimal revision strings without ever coercing to JS Number.
 * Handles arbitrary-precision bigint strings safely.
 */
export function compareRevisionDecimalStrings(
  a: string | number | bigint | null | undefined,
  b: string | number | bigint | null | undefined,
): number {
  const normA = toRevisionDecimalString(a);
  const normB = toRevisionDecimalString(b);
  if (normA === normB) return 0;
  if (!normA) return -1;
  if (!normB) return 1;
  if (normA.length !== normB.length) {
    return normA.length < normB.length ? -1 : 1;
  }
  return normA < normB ? -1 : 1;
}

/**
 * Builds a deterministic capability cache key scoped by authenticated actor,
 * active tenant, AND relevant access context (roles & permissions).
 */
export function buildCapabilityScopeKey(
  userId: string,
  tenantId: string,
  access?: Pick<AccessSnapshot, "is_super_admin" | "effective_permissions" | "user_role_ids" | "company_admin_tenant_ids"> | null,
): string {
  const perms = Array.isArray(access?.effective_permissions)
    ? [...access.effective_permissions].sort(compareUtf8CodeUnits).join(",")
    : "";
  const roles = Array.isArray(access?.user_role_ids)
    ? [...access.user_role_ids].sort(compareUtf8CodeUnits).join(",")
    : "";
  const companyTenants = Array.isArray(access?.company_admin_tenant_ids)
    ? [...access.company_admin_tenant_ids].sort(compareUtf8CodeUnits).join(",")
    : "";
  const flags = `${access?.is_super_admin ? "1" : "0"}:${companyTenants}`;
  return `${userId || "anon"}::${tenantId || "default"}::${flags}::${roles}::${perms}`;
}

export type AgendaStudioFailureClassification =
  | "pre_dispatch_validation"
  | "ambiguous_outcome"
  | "lookup_failure"
  | "authoritative_definitive_noncommit"
  | "read_error";

export interface AgendaStudioRpcRequest<TArgs = Record<string, unknown>> {
  /** Mandatory RFC 4122 UUID */
  request_id: string;
  root_id?: string | null;
  version_no?: number | null;
  tenant_id?: string | null;
  /** Mandatory positive decimal string on mutations (null on create/read/capabilities/result) */
  expected_revision?: string | null;
  args: TArgs;
  /** Client-only frozen locale, serialized outside the SQL request by C07 transport. */
  submission_locale?: "en" | "bn";
}

export interface AgendaStudioRpcSuccess<TData = Record<string, unknown>> {
  ok: true;
  request_id: string;
  operation?: AgendaStudioRpcOperation | string | null;
  root_id?: string | null;
  version_no?: number | null;
  tenant_id?: string | null;
  /** Decimal string revision returned by server */
  revision?: string | null;
  status?: string | null;
  server_time?: string;
  data: TData;
}

export interface AgendaStudioRpcFailure {
  ok: false;
  /** Server-echoed request_id ONLY when validated or pre-dispatch; never fabricated on bare non-2xx or transport failure */
  request_id?: string;
  operation?: AgendaStudioRpcOperation | string | null;
  root_id?: string | null;
  version_no?: number | null;
  tenant_id?: string | null;
  status?: string | null;
  code: AgendaStudioErrorCode;
  message: string;
  field?: string;
  item_id?: string;
  retryable: boolean;
  cause?: "session" | "permission" | "input" | "network" | "server";
  classification?: AgendaStudioFailureClassification;
  authoritative_noncommit?: boolean;
}

export type AgendaStudioRpcEnvelope<TData = Record<string, unknown>> =
  | AgendaStudioRpcSuccess<TData>
  | AgendaStudioRpcFailure;

const DEFINITIVE_REJECTION_CODES = new Set<AgendaStudioErrorCode>([
  "FORBIDDEN",
  "VALIDATION",
  "CONFLICT",
  "INVALID_STATE",
  "INVALID_SNAPSHOT",
  "QUOTA_EXCEEDED",
]);

/**
 * Rev08 A2 / Rev09 A: Determines whether a failure envelope represents an authoritative, strictly
 * correlated server-proven definitive non-commit (or pre-dispatch validation rejection), which is the
 * ONLY condition allowed to release an in-flight/pending mutation lock without authoritative readback.
 * Bare non-2xx HTTP responses, SQLSTATE-only errors, transport/abort failures, lookup permission
 * denials (FORBIDDEN on result lookup), uncorrelated/contradictory 2xx failure envelopes, and
 * statusless or mock-only envelopes ALWAYS return false.
 */
export function isAuthoritativeDefinitiveNoncommit(
  envelope: AgendaStudioRpcEnvelope<unknown> | undefined | null,
  expectedRequestId?: string | null,
  options?: { isLookup?: boolean },
): boolean {
  if (!envelope || envelope.ok) return false;
  if (envelope.authoritative_noncommit !== true) return false;
  if (expectedRequestId && envelope.request_id !== expectedRequestId) {
    return false;
  }
  if (envelope.classification === "pre_dispatch_validation") {
    return true;
  }
  if (envelope.classification !== "authoritative_definitive_noncommit") {
    return false;
  }
  if (options?.isLookup && envelope.code === "FORBIDDEN") {
    return false;
  }
  if (typeof envelope.request_id !== "string" || !isValidUuid(envelope.request_id)) {
    return false;
  }
  if (!DEFINITIVE_REJECTION_CODES.has(envelope.code)) {
    return false;
  }
  const statusNorm = typeof envelope.status === "string" ? envelope.status.trim().toLowerCase() : "";
  return DEFINITIVE_NONCOMMIT_LOOKUP_STATUSES.has(statusNorm);
}

export interface AgendaStudioBackendCapabilities {
  probed: boolean;
  rpcAvailable: boolean;
  contractRevision?: string | null;
  /** C01/C02 authoritative create/read/save RPC availability */
  authoritativeWriteReadAvailable: boolean;
  /** C01 authoritative maker-scoped draft_list read availability */
  draftListAvailable?: boolean;
  /** C04 scoped server-side recipient search availability */
  scopedRecipientsAvailable: boolean;
  /** C05 private staged upload bucket + ALL required sub-ops (reserve/complete/link/unlink/read/list_library) */
  privateUploadStagingAvailable: boolean;
  /** C06 server-acknowledged template confirmation + SHA-256 enforcement */
  templateHashConfirmationAvailable: boolean;
  /** Phase 2 C07 submit/send authoritative RPC availability */
  c07SubmitAvailable: boolean;
  /** Phase 2 C07 dual-role explicit self-approval RPC availability */
  c07SelfApproveAvailable?: boolean;
  /** Server confirms atomic self-approval is a mode of send_submit, not a separate write route. */
  c07AtomicSelfApproveAvailable?: boolean;
  /** Phase 2 C08 review decision / self-approve authoritative RPC availability */
  c08DecideAvailable: boolean;
  /** Phase 2 C09 scoped comments/replies authoritative RPC availability */
  c09CommentsAvailable?: boolean;
  /** Phase 2/3 C10 working draft revision creation authoritative RPC availability */
  c10VersionCreateAvailable?: boolean;
  /** Phase 3 C10 lifecycle reopen/archive/restore authoritative RPC availability */
  c10LifecycleAvailable?: boolean;
  /** Phase 3 C11 exact-version read/list/compare authoritative RPC availability */
  c11HistoryAvailable?: boolean;
  /** Phase 3 C14 exact-version notification deep-link resolution RPC availability */
  c14NotificationsAvailable?: boolean;
  /** Phase 3 C15 approved-version meeting binding RPC availability */
  c15MeetingBindAvailable?: boolean;
  /** Phase 3 C15 atomic ordered-set meeting binding RPC availability */
  c15MeetingBindSetAvailable?: boolean;
  /** Explicit backend authorization for atomic binding plus scheduling. */
  c15MeetingScheduleAvailable?: boolean;
  /** Phase 3 C16 temporary live agenda promotion RPC availability */
  c16TempPromoteAvailable?: boolean;
  /** Exact declared operation list from server */
  studioRpcOperations: string[];
  /** Owner-confirmed HTTPS origins allowed for C05 signed PUT/GET transfers */
  trustedStorageOrigins?: string[];
  /** Whether C05 signed transfer URLs require explicit valid expires_at timestamps (fail closed by default) */
  signedUrlRequiresExpiry?: boolean;
  /** Rev09 A: Owner-confirmed result lookup statuses explicitly proven safe for same-UUID immutable replay (empty by default: lookup/readback only) */
  confirmedSafeReplayStatuses?: string[];
  transientError?: boolean;
  reason?: string;
}

export const DEFAULT_FAIL_CLOSED_CAPABILITIES: AgendaStudioBackendCapabilities = {
  probed: false,
  rpcAvailable: false,
  contractRevision: null,
  authoritativeWriteReadAvailable: false,
  draftListAvailable: false,
  scopedRecipientsAvailable: false,
  privateUploadStagingAvailable: false,
  templateHashConfirmationAvailable: false,
  c07SubmitAvailable: false,
  c07SelfApproveAvailable: false,
  c07AtomicSelfApproveAvailable: false,
  c08DecideAvailable: false,
  c09CommentsAvailable: false,
  c10VersionCreateAvailable: false,
  c10LifecycleAvailable: false,
  c11HistoryAvailable: false,
  c14NotificationsAvailable: false,
  c15MeetingBindAvailable: false,
  c15MeetingBindSetAvailable: false,
  c15MeetingScheduleAvailable: false,
  c16TempPromoteAvailable: false,
  studioRpcOperations: [],
  trustedStorageOrigins: [],
  signedUrlRequiresExpiry: true,
  confirmedSafeReplayStatuses: [],
  transientError: false,
  reason: "Agenda Studio backend capabilities (C01-C06) are awaiting verification.",
};

/**
 * Rev11 Batch 1A: Shared commit-evidence consistency validator used across both direct mutation
 * responses and `result` lookup responses. Rejects contradictory `data.committed` or `data.status`
 * claims in either direction (`ok:true` with `data.committed !== true`, or `ok:false` with
 * `data.committed !== false`) so neither branch can falsely claim commit or definitive non-commit.
 */
export function validateCommittedEvidenceConsistency(params: {
  ok: boolean;
  statusNorm: string;
  dataObj: Record<string, unknown> | null;
}): string | null {
  const { ok, statusNorm, dataObj } = params;
  if (!dataObj) return null;

  const hasCommittedKey = Object.prototype.hasOwnProperty.call(dataObj, "committed");
  const hasDataStatusKey = Object.prototype.hasOwnProperty.call(dataObj, "status");
  const rawDataStatus = hasDataStatusKey ? dataObj.status : undefined;
  const dataStatusNorm = typeof rawDataStatus === "string" ? rawDataStatus.trim().toLowerCase() : "";

  if (ok) {
    if (hasCommittedKey && dataObj.committed !== true) {
      return `Committed response carried contradictory data.committed (${String(dataObj.committed)}).`;
    }
    if (hasDataStatusKey && rawDataStatus !== undefined && rawDataStatus !== null) {
      if (!dataStatusNorm || !COMMITTED_LOOKUP_STATUSES.has(dataStatusNorm)) {
        return `Committed response carried contradictory data.status (${String(rawDataStatus)}).`;
      }
    }
    return null;
  }

  // ok === false: any data.committed other than explicit `false` contradicts non-commit!
  if (hasCommittedKey && dataObj.committed !== false) {
    return `Failure envelope carried contradictory data.committed (${String(dataObj.committed)}).`;
  }
  if (hasDataStatusKey && rawDataStatus !== undefined && rawDataStatus !== null) {
    if (
      COMMITTED_LOOKUP_STATUSES.has(dataStatusNorm) ||
      (statusNorm &&
        DEFINITIVE_NONCOMMIT_LOOKUP_STATUSES.has(statusNorm) &&
        dataStatusNorm &&
        !DEFINITIVE_NONCOMMIT_LOOKUP_STATUSES.has(dataStatusNorm))
    ) {
      return `Failure envelope carried contradictory data.status (${String(rawDataStatus)}).`;
    }
  }
  return null;
}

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
  const normalized = (sqlState ?? "").trim();
  switch (normalized) {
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
      if (KNOWN_ERROR_CODES.has(normalized as AgendaStudioErrorCode)) {
        return normalized as AgendaStudioErrorCode;
      }
      if (httpStatus === 401 || httpStatus === 403) return "FORBIDDEN";
      if (httpStatus === 409) return "CONFLICT";
      if (httpStatus === 429) return "QUOTA_EXCEEDED";
      if (httpStatus === 404 || httpStatus === 501 || httpStatus === 503) return "UNAVAILABLE";
      if (httpStatus && httpStatus >= 500) return "UNKNOWN_COMMIT";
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

/**
 * R4-04: Strict HTTPS + owner-confirmed trusted origin validation for C05 signed transfer URLs.
 * Fails closed when trustedOrigins is missing/empty, credentials/hash exist, or origin mismatches.
 */
export function normalizeTrustedStorageOrigins(origins?: readonly string[] | null): string[] {
  if (!Array.isArray(origins)) return [];
  const normalized = new Set<string>();
  for (const raw of origins) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    try {
      const parsed = new URL(raw.trim());
      if (parsed.protocol === "https:" && parsed.hostname && !parsed.username && !parsed.password) {
        normalized.add(parsed.origin.toLowerCase());
      }
    } catch {
      // Ignore malformed origin entry
    }
  }
  return Array.from(normalized);
}

export function validateSignedTransferUrl(
  url?: string | null,
  trustedOrigins?: readonly string[] | null,
): boolean {
  if (!url || typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || !parsed.hostname) return false;
  if (parsed.username || parsed.password || parsed.hash) return false;

  const allowedOrigins = normalizeTrustedStorageOrigins(trustedOrigins);
  if (allowedOrigins.length === 0) return false;
  return allowedOrigins.includes(parsed.origin.toLowerCase());
}

/**
 * R4-04: Validates signed URL expiry timestamp (`expires_at`).
 * Fails closed when omitted (`undefined`/`null`), empty, malformed, or expired (`<= nowMs`).
 */
export function validateSignedTransferUrlExpiry(
  expiresAt?: string | null,
  nowMs = Date.now(),
  requireExpiry = true,
): boolean {
  if (expiresAt === undefined || expiresAt === null) {
    return !requireExpiry;
  }
  if (typeof expiresAt !== "string") return false;
  const trimmed = expiresAt.trim();
  if (!trimmed) return false;
  const parsedMs = Date.parse(trimmed);
  if (!Number.isFinite(parsedMs)) return false;
  return parsedMs > nowMs;
}

export async function readFileBytes(file: Blob): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === "function") {
    return new Uint8Array(await file.arrayBuffer());
  }
  if (typeof FileReader !== "undefined") {
    return await new Promise<Uint8Array>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
      reader.onerror = () => reject(reader.error ?? new Error("Could not read file bytes."));
      reader.readAsArrayBuffer(file);
    });
  }
  throw new AgendaStudioApiError({
    code: "DEPENDENCY_UNAVAILABLE",
    message: "Unable to read local file bytes for SHA-256 verification.",
  });
}

export interface SignedByteUploadParams {
  uploadUrl: string;
  bytes: Uint8Array;
  mimeType: string;
  expiresAt?: string | null;
  trustedOrigins?: readonly string[] | null;
  requireExpiry?: boolean;
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
}

export async function uploadBytesToSignedUrl(params: SignedByteUploadParams): Promise<void> {
  const {
    uploadUrl,
    bytes,
    mimeType,
    expiresAt,
    trustedOrigins,
    requireExpiry = true,
    signal,
    onProgress,
  } = params;
  if (!validateSignedTransferUrl(uploadUrl, trustedOrigins)) {
    throw new AgendaStudioApiError({
      code: "VALIDATION",
      message: "Backend returned an untrusted, non-HTTPS, or malformed upload URL. Upload aborted safely.",
    });
  }
  if (!validateSignedTransferUrlExpiry(expiresAt, Date.now(), requireExpiry)) {
    throw new AgendaStudioApiError({
      code: "FORBIDDEN",
      message: "Signed upload URL is missing expiry, expired, or malformed. Please retry to reserve a fresh upload target.",
      retryable: true,
    });
  }
  if (signal?.aborted) {
    throw new AgendaStudioApiError({
      code: "NETWORK",
      message: "Upload cancelled.",
      retryable: true,
    });
  }

  onProgress?.(5);
  const bodyBlob = new Blob([bytes.buffer as ArrayBuffer], { type: mimeType || "application/octet-stream" });

  let res: Response;
  try {
    res = await fetch(uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Type": mimeType || "application/octet-stream",
      },
      redirect: "error",
      body: bodyBlob,
      signal,
    });
  } catch (error) {
    const aborted = Boolean(signal?.aborted) || (error instanceof DOMException && error.name === "AbortError");
    throw new AgendaStudioApiError({
      code: aborted ? "NETWORK" : "UNKNOWN_COMMIT",
      message: aborted
        ? "Upload cancelled before completion."
        : error instanceof Error
          ? error.message
          : "Network error transferring private attachment bytes (redirects are blocked).",
      retryable: true,
    });
  }

  if (res.redirected) {
    throw new AgendaStudioApiError({
      code: "FORBIDDEN",
      message: "Signed upload request attempted an unauthorized redirect. Upload aborted safely.",
      retryable: false,
    });
  }

  if (!res.ok) {
    const authRejected = res.status === 401 || res.status === 403 || res.status === 410;
    const message =
      res.status === 401
        ? "Storage session rejected upload credentials. Refresh your session and retry."
        : res.status === 403 || res.status === 410
          ? "Upload URL expired or was rejected by storage policy. Please retry."
          : res.status === 409
            ? "Upload target conflicted with an existing staged object. Reconciling before retry."
            : res.status >= 500
              ? `Storage service returned temporary error HTTP ${res.status}.`
              : `Private attachment upload failed with HTTP ${res.status}.`;
    throw new AgendaStudioApiError({
      code: authRejected ? "FORBIDDEN" : res.status === 409 ? "CONFLICT" : res.status >= 500 ? "UNKNOWN_COMMIT" : "VALIDATION",
      message,
      retryable: authRejected || res.status >= 500,
    });
  }
  onProgress?.(100);
}

// ── R2-05: Real Cryptographic FIPS 180-4 SHA-256 & Canonical Serialization ────

export function compareUtf8CodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function canonicalizeJsonValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    return value.map((entry) => canonicalizeJsonValue(entry));
  }
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>;
    const sortedKeys = Object.keys(rec).sort(compareUtf8CodeUnits);
    const out: Record<string, unknown> = {};
    for (const k of sortedKeys) {
      if (rec[k] !== undefined) {
        out[k] = canonicalizeJsonValue(rec[k]);
      }
    }
    return out;
  }
  return value;
}

/**
 * Computes a genuine FIPS 180-4 SHA-256 hex digest using Web Crypto SubtleCrypto.
 * Fails closed (throws AgendaStudioApiError) if Web Crypto SHA-256 is unavailable —
 * NEVER falls back to a non-cryptographic or custom toy hash.
 */
export async function computeSha256Hex(input: string | Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== "function") {
    throw new AgendaStudioApiError({
      code: "DEPENDENCY_UNAVAILABLE",
      message: "Cryptographic SHA-256 (Web Crypto SubtleCrypto) is unavailable in this environment.",
      retryable: false,
    });
  }
  const rawBytes =
    typeof input === "string"
      ? new TextEncoder().encode(input)
      : input;
  const copy = new Uint8Array(rawBytes.byteLength);
  copy.set(rawBytes);
  const digest = await subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function buildCanonicalAgendaHashPayload(params: {
  root: AgendaSubmission;
  items: readonly AgendaSubmission[];
  studioMeta: AgendaStudioMetadata;
  docLinks: readonly AgendaDocumentLink[];
  stagedAttachments?: readonly AgendaStagedAttachmentLink[];
}): string {
  const { root, items, studioMeta, docLinks } = params;
  const stagedList = params.stagedAttachments ?? studioMeta.staged_attachments ?? [];

  const activeItems = items
    .filter((i) => i.id !== root.id && i.approval_status !== "Archived")
    .sort((a, b) => {
      const la = a.agenda_level ?? 2;
      const lb = b.agenda_level ?? 2;
      if (la !== lb) return la - lb;
      const pa = a.parent_agenda_id ?? "";
      const pb = b.parent_agenda_id ?? "";
      if (pa !== pb) return compareUtf8CodeUnits(pa, pb);
      const oa = a.display_order ?? 0;
      const ob = b.display_order ?? 0;
      if (oa !== ob) return oa - ob;
      return compareUtf8CodeUnits(a.id, b.id);
    });

  const activeIds = new Set([root.id, ...activeItems.map((i) => i.id)]);

  const sortedLibraryLinks = docLinks
    .filter((l) => activeIds.has(l.agenda_id))
    .map((l) => ({
      origin: "library",
      agenda_id: l.agenda_id,
      document_id: l.document_id,
      document_version_id: l.document_version_id ?? "",
      display_order: l.display_order ?? 0,
    }))
    .sort((a, b) =>
      compareUtf8CodeUnits(
        `${a.agenda_id}\0${a.display_order}\0${a.document_id}\0${a.document_version_id}`,
        `${b.agenda_id}\0${b.display_order}\0${b.document_id}\0${b.document_version_id}`,
      ),
    );

  const sortedStagedLinks = stagedList
    .filter((s) => activeIds.has(s.agenda_id))
    .map((s) => ({
      origin: "staged",
      agenda_id: s.agenda_id,
      upload_id: s.upload_id,
      file_name: s.file_name,
      mime_type: s.mime_type,
      bytes: s.bytes,
      sha256: s.sha256,
      display_order: s.display_order ?? 0,
    }))
    .sort((a, b) =>
      compareUtf8CodeUnits(
        `${a.agenda_id}\0${a.display_order}\0${a.upload_id}\0${a.sha256}`,
        `${b.agenda_id}\0${b.display_order}\0${b.upload_id}\0${b.sha256}`,
      ),
    );

  const normalizeRow = (r: AgendaSubmission) => {
    const rec = r as unknown as Record<string, unknown>;
    return {
      agenda_category: (r.agenda_category ?? "").trim(),
      agenda_level: r.agenda_level ?? 1,
      agenda_reference: (r.agenda_reference ?? "").trim(),
      agenda_title: (r.agenda_title ?? "").trim(),
      background_summary: typeof rec.background_summary === "string" ? rec.background_summary.trim() : "",
      committee: (r.committee ?? "").trim(),
      confidentiality: (r.confidentiality ?? "").trim(),
      description: (r.description ?? "").trim(),
      display_order: r.display_order ?? 0,
      estimated_duration: (r.estimated_duration ?? "").trim(),
      financial_impact: (r.financial_impact ?? "").trim(),
      governance_body_id: typeof rec.governance_body_id === "string" ? rec.governance_body_id.trim() : "",
      id: r.id,
      meeting_type: (r.meeting_type ?? "").trim(),
      owner_user_id: r.owner_user_id ?? "",
      parent_agenda_id: r.parent_agenda_id ?? "",
      preferred_meeting_date: (r.preferred_meeting_date ?? "").trim(),
      presenter_user_id: typeof rec.presenter_user_id === "string" ? rec.presenter_user_id.trim() : "",
      priority: (r.priority ?? "").trim(),
      proposed_decision: (r.proposed_decision ?? "").trim(),
      purpose: (r.purpose ?? "").trim(),
      submitting_division: (r.submitting_division ?? "").trim(),
      voting_required: (r.voting_required ?? "").trim(),
    };
  };

  const canonicalObject = canonicalizeJsonValue({
    schema_version: "convay.agenda.v2",
    business_version: studioMeta.business_version,
    template_key: studioMeta.template_key,
    template_revision: studioMeta.template_revision,
    subject: (studioMeta.subject ?? "").trim(),
    message: (studioMeta.message ?? "").trim(),
    root: normalizeRow(root),
    items: activeItems.map(normalizeRow),
    recipients_to: studioMeta.recipients_to.map((r) => r.user_id).sort(compareUtf8CodeUnits),
    recipients_cc: studioMeta.recipients_cc.map((r) => r.user_id).sort(compareUtf8CodeUnits),
    attachments_library: sortedLibraryLinks,
    attachments_staged: sortedStagedLinks,
  });

  return JSON.stringify(canonicalObject);
}

export async function computeCanonicalContentSha256(params: {
  root: AgendaSubmission;
  items: readonly AgendaSubmission[];
  studioMeta: AgendaStudioMetadata;
  docLinks: readonly AgendaDocumentLink[];
  stagedAttachments?: readonly AgendaStagedAttachmentLink[];
}): Promise<string> {
  const payload = buildCanonicalAgendaHashPayload(params);
  return computeSha256Hex(payload);
}

// ── A09 RPC Transport & Scoped Capability Cache (R2-02) ──────────────────────

export interface AgendaStudioRpcTransport {
  invoke<TData = Record<string, unknown>>(
    operation: AgendaStudioRpcOperation,
    request: AgendaStudioRpcRequest,
    signal?: AbortSignal,
  ): Promise<AgendaStudioRpcEnvelope<TData>>;
  lookupOperationResult<TData = Record<string, unknown>>(
    originalRequestId: string,
    rootId?: string | null,
    signal?: AbortSignal,
    expectedOperation?: AgendaStudioRpcOperation,
    expectedVersionNo?: number | null,
    tenantId?: string | null,
  ): Promise<AgendaStudioRpcEnvelope<TData>>;
  probeCapabilities(
    scopeKey: string,
    options?: { signal?: AbortSignal; forceRetry?: boolean; tenantId?: string },
  ): Promise<AgendaStudioBackendCapabilities>;
  resetCapabilityCache(scopeKey?: string): void;
}

export interface StagedAttachmentReserveArgs {
  item_id: string;
  file_name: string;
  mime_type: string;
  bytes: number;
  sha256: string;
}

export interface StagedAttachmentReserveData {
  upload_id: string;
  upload_url: string;
  storage_path?: string;
  expires_at?: string;
}

export interface StagedAttachmentCompleteArgs {
  item_id: string;
  upload_id: string;
  file_name: string;
  mime_type: string;
  bytes: number;
  sha256: string;
}

export interface StagedAttachmentReadData {
  download_url: string;
  expires_at?: string;
}

export interface TemplateConfirmArgs {
  template_key: AgendaTemplateKey;
  template_revision: number;
  content_sha256: string;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

type DraftSaveBatchNormalization =
  | { ok: true; args: Record<string, unknown> }
  | { ok: false; message: string };

/**
 * The composer builds the same registry-operation envelope used by the legacy
 * batch writer. The Agenda Studio SQL RPC deliberately accepts only its
 * narrower `items`/`cover` contract. Translate at the transport boundary so
 * neither the UI nor the database has to accept the other's private shape.
 */
function normalizeDraftSaveBatchArgs(
  args: Record<string, unknown>,
  rootId: string | null | undefined,
): DraftSaveBatchNormalization {
  if (!("operations" in args)) return { ok: true, args };
  if ("items" in args || "cover" in args) {
    return { ok: false, message: "Draft save cannot mix composer operations with SQL item patches." };
  }
  if (Object.keys(args).some((key) => key !== "operations")) {
    return { ok: false, message: "Draft save contains unsupported composer arguments." };
  }

  const operations = args.operations;
  if (!Array.isArray(operations) || operations.length === 0) {
    return { ok: false, message: "Draft save requires at least one agenda item operation." };
  }

  const seenIds = new Set<string>();
  const items: Array<{ item_id: string; expected_revision: string; field_patch: Record<string, unknown> }> = [];
  let cover: Record<string, string> | undefined;

  for (const operation of operations) {
    if (
      !isPlainObject(operation) ||
      Object.keys(operation).some((key) => !["entity_key", "action", "record_id", "expected_revision", "payload"].includes(key)) ||
      operation.entity_key !== "bms.agenda" ||
      operation.action !== "update" ||
      typeof operation.record_id !== "string" ||
      operation.record_id.trim() === "" ||
      !isValidRevisionDecimalString(operation.expected_revision) ||
      !isPlainObject(operation.payload)
    ) {
      return { ok: false, message: "Draft save contains an invalid agenda item operation." };
    }

    const itemId = operation.record_id;
    if (seenIds.has(itemId)) {
      return { ok: false, message: "Draft save contains duplicate agenda item operations." };
    }
    seenIds.add(itemId);

    const payload = operation.payload;
    const { updated_at: _clientTimestamp, agenda_studio: studioMetadata, ...fieldPatch } = payload;
    // The governance label is a display value. SQL derives it from the
    // authorized body ID, and rejects it as a client-writable field.
    if ("committee" in fieldPatch) {
      if (itemId !== rootId || !("governance_body_id" in fieldPatch)) {
        return { ok: false, message: "A governance label requires the root governance body ID." };
      }
      delete fieldPatch.committee;
    }
    if (studioMetadata !== undefined) {
      if (itemId !== rootId || !isPlainObject(studioMetadata)) {
        return { ok: false, message: "Only the agenda root may include Studio cover metadata." };
      }
      const nextCover: Record<string, string> = {};
      for (const key of ["subject", "message"] as const) {
        const value = studioMetadata[key];
        if (value !== undefined) {
          if (typeof value !== "string") {
            return { ok: false, message: `Draft cover ${key} must be text.` };
          }
          nextCover[key] = value;
        }
      }
      if (Object.keys(nextCover).length > 0) cover = nextCover;
    }

    items.push({
      item_id: itemId,
      expected_revision: operation.expected_revision,
      field_patch: fieldPatch,
    });
  }

  return {
    ok: true,
    args: {
      items,
      ...(cover ? { cover } : {}),
    },
  };
}

const SETUP_FIELD_KEYS = [
  "governance_body_id", "meeting_type", "agenda_category", "submitting_division",
  "owner_user_id", "presenter_user_id", "purpose", "priority", "confidentiality",
  "voting_required", "estimated_duration", "preferred_meeting_date", "proposed_decision",
  "financial_impact", "background_summary",
] as const;

/** Translate the editor's setup into the server's atomic field and recipient contract. */
export function normalizeAgendaSetupArgs(setup: Record<string, unknown>, creating: boolean): Record<string, unknown> {
  const meta = isPlainObject(setup.agenda_studio) ? setup.agenda_studio : {};
  const ids = (rows: unknown) => Array.isArray(rows) ? rows.map(row => row?.user_id) : null;
  const fields: Record<string, unknown> = {};
  for (const key of SETUP_FIELD_KEYS) if (key in setup) fields[key] = setup[key];
  const reference = creating && setup.agenda_reference === setup.id ? "" : setup.agenda_reference;
  return {
    title: setup.agenda_title,
    to_user_ids: ids(meta.recipients_to),
    cc_user_ids: ids(meta.recipients_cc),
    ...(Object.keys(fields).length || "agenda_reference" in setup
      ? { fields, reference: typeof reference === "string" ? reference : "" }
      : {}),
  };
}

const COMMITTED_LOOKUP_STATUSES = new Set(["committed", "completed", "no_op", "unchanged"]);
const DEFINITIVE_NONCOMMIT_LOOKUP_STATUSES = new Set([
  "rejected",
  "aborted",
  "failed",
  "not_committed",
  "rolled_back",
  "definitive_rejection",
]);
const UNRESOLVED_LOOKUP_STATUSES = new Set(["not_found", "pending", "unknown", "in_flight"]);

export function createAgendaStudioRpcClient(
  rpcPathOrConfig: string | { baseUrl?: string; rpcPath?: string; onRendererPreparing?: (waiting: boolean) => void } = "/rest/v1/rpc/convay_agenda_studio",
): AgendaStudioRpcTransport {
  const rpcPath =
    typeof rpcPathOrConfig === "string"
      ? rpcPathOrConfig
      : `${(rpcPathOrConfig.baseUrl ?? "").replace(/\/+$/, "")}${rpcPathOrConfig.rpcPath ?? "/rest/v1/rpc/convay_agenda_studio"}`;
  const onRendererPreparing = typeof rpcPathOrConfig === "object" ? rpcPathOrConfig.onRendererPreparing : undefined;
  const capCache = new Map<string, AgendaStudioBackendCapabilities>();
  const inflightCap = new Map<string, Promise<AgendaStudioBackendCapabilities>>();
  const inflightControllers = new Map<string, AbortController>();
  let cacheEpoch = 0;

  async function invoke<TData = Record<string, unknown>>(
    operation: AgendaStudioRpcOperation,
    request: AgendaStudioRpcRequest,
    signal?: AbortSignal,
  ): Promise<AgendaStudioRpcEnvelope<TData>> {
    if (operation === "draft_save_batch" && isPlainObject(request.args)) {
      const normalized = normalizeDraftSaveBatchArgs(request.args, request.root_id);
      if (!normalized.ok) {
        return {
          ok: false,
          request_id: request.request_id,
          code: "VALIDATION",
          message: normalized.message,
          retryable: false,
          classification: "pre_dispatch_validation",
          authoritative_noncommit: true,
        };
      }
      if (normalized.args !== request.args) request = { ...request, args: normalized.args };
    }

    // The database assigns root identity. Setup fields and recipients are saved together.
    const setup = operation === "setup_create" && isPlainObject(request.args.agenda) ? request.args.agenda
      : operation === "setup_update" && isPlainObject(request.args.updates) ? request.args.updates : null;
    if (setup && isPlainObject(setup.agenda_studio)) {
      request = { ...request,
        ...(operation === "setup_create" ? { root_id: null, version_no: null } : {}),
        args: normalizeAgendaSetupArgs(setup, operation === "setup_create"),
      };
    }
    // R2-02: Enforce RFC 4122 UUID request_id
    if (!isValidUuid(request.request_id)) {
      return {
        ok: false,
        request_id: request.request_id,
        code: "VALIDATION",
        message: "Invalid request_id: RFC 4122 UUID is required.",
        retryable: false,
        classification: "pre_dispatch_validation",
        authoritative_noncommit: true,
      };
    }

    // R2-02: Enforce mandatory decimal-string expected_revision on mutations (null only on create/read/capabilities/result)
    const requiresRevision = MUTATION_OPERATIONS.has(operation) && operation !== "setup_create";
    if (requiresRevision && !isValidRevisionDecimalString(request.expected_revision)) {
      return {
        ok: false,
        request_id: request.request_id,
        code: "VALIDATION",
        message: "Mutation requires a valid decimal-string expected_revision.",
        retryable: false,
        classification: "pre_dispatch_validation",
        authoritative_noncommit: true,
      };
    }
    if (
      request.expected_revision !== null &&
      request.expected_revision !== undefined &&
      !isValidRevisionDecimalString(request.expected_revision)
    ) {
      return {
        ok: false,
        request_id: request.request_id,
        code: "VALIDATION",
        message: "expected_revision must be a positive decimal string or null.",
        retryable: false,
        classification: "pre_dispatch_validation",
        authoritative_noncommit: true,
      };
    }

    // R5-02: Pre-dispatch abort maps to NETWORK (safe pre-dispatch non-commit); once authenticatedRequest
    // is invoked (post-dispatch), any abort or network failure on a mutation or result lookup is ambiguous.
    if (signal?.aborted) {
      return {
        ok: false,
        request_id: request.request_id,
        code: "NETWORK",
        message: "Request was aborted prior to dispatch.",
        retryable: true,
        classification: "pre_dispatch_validation",
        authoritative_noncommit: true,
      };
    }

    const isMutation = MUTATION_OPERATIONS.has(operation);
    const isLookup = operation === "result";
    const isMutationOrResult = isMutation || isLookup;

    let res: Response;
    try {
      // Only evidence-bearing C05 writes use the authenticated Edge verifier.
      // All other operations, including durable receipt recovery, retain A09.
      // Custom injected RPC paths used by existing tests/integrations stay intact.
      const verifiedTransfer =
        operation === "attachment_complete" ||
        (operation === "attachment_link" && request.args?.origin === "library");
      const defaultRpc = rpcPath === "/rest/v1/rpc/convay_agenda_studio";
      const trustedSubmit = defaultRpc && operation === "send_submit";
      const { submission_locale: submissionLocale, ...wireRequest } = request;
      if (trustedSubmit && submissionLocale !== "en" && submissionLocale !== "bn") {
        return { ok: false, request_id: request.request_id, code: "VALIDATION", message: "Explicit frozen submission locale is required.", retryable: false, classification: "pre_dispatch_validation", authoritative_noncommit: true };
      }
      if (trustedSubmit) {
        const readiness = await waitForAgendaRenderer({
          request: (probeSignal) => convayAuth.authenticatedRequest(
            "/functions/v1/convay-agenda-submit?action=renderer_readiness",
            { method: "GET", signal: probeSignal },
          ),
          signal,
          onWaiting: onRendererPreparing,
        });
        if (readiness !== "ready") {
          return {
            ok: false, request_id: request.request_id,
            code: readiness === "auth" ? "FORBIDDEN" : "NETWORK",
            message: readiness === "auth" ? "Sign in again before sending this agenda."
              : readiness === "aborted" ? "Submission was cancelled before dispatch."
              : "The document renderer is unavailable or still starting. Your draft remains saved. Please retry.",
            retryable: true, classification: "pre_dispatch_validation", authoritative_noncommit: true,
          };
        }
      }
      const endpoint = trustedSubmit ? "/functions/v1/convay-agenda-submit"
        : verifiedTransfer && defaultRpc ? "/functions/v1/convay-agenda-verify" : rpcPath;
      res = await convayAuth.authenticatedRequest(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          p_operation: operation,
          p_request: wireRequest,
          ...(trustedSubmit ? { p_locale: submissionLocale } : {}),
        }),
        signal,
      });
    } catch (error) {
      const aborted = Boolean(signal?.aborted) || (error instanceof DOMException && error.name === "AbortError");
      // Rev08 A2: NEVER fabricate server request_id on transport/abort errors!
      return {
        ok: false,
        code: isMutationOrResult ? "UNKNOWN_COMMIT" : "NETWORK",
        ...(setup ? { cause: "network" as const } : {}),
        message: aborted
          ? isMutationOrResult
            ? "Request was aborted after dispatch; commit outcome is unknown."
            : "Request was aborted."
          : error instanceof Error
            ? error.message
            : "Network error calling Agenda Studio RPC.",
        retryable: true,
        classification: isLookup ? "lookup_failure" : isMutation ? "ambiguous_outcome" : "read_error",
        authoritative_noncommit: false,
      };
    }

    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }

    if (!res.ok) {
      const errObj = isPlainObject(body) ? body : {};
      const echoedServerRequestId =
        typeof errObj.request_id === "string" && isValidUuid(errObj.request_id)
          ? errObj.request_id
          : undefined;
      const fallbackMessage =
        res.status === 401
          ? "Authentication required (401): please sign in again before invoking Agenda Studio RPC."
          : res.status === 403
            ? "Access denied (403): you do not have permission for this Agenda Studio operation."
            : res.status === 404
              ? "Agenda Studio backend RPC (convay_agenda_studio) or requested record was not found (404)."
              : res.status === 409
                ? "Version or revision conflict (409): this draft was modified elsewhere."
                : res.status === 429
                  ? "Too many requests (429): Agenda Studio rate limit or quota exceeded."
                  : res.status >= 500
                    ? `Server error (${res.status}) calling Agenda Studio RPC; commit status is uncertain.`
                    : `Agenda Studio RPC failed (${res.status}).`;

      // A structured PostgREST rejection is different from a bare proxy error.
      // No echoed UUID is invented. The coordinator retains uncertain requests.
      if (setup && typeof errObj.message === "string" && !("committed" in errObj) && !("data" in errObj) &&
          !("request_id" in errObj) && !("ok" in errObj)) {
        const cause = res.status === 401 && ["PGRST301","PGRST303","42501"].includes(String(errObj.code)) ? "session"
          : res.status === 403 && errObj.code === "42501" ? "permission"
          : res.status === 400 && ["22023","22P02"].includes(String(errObj.code)) ? "input" : null;
        if (cause) return { ok: false, code: cause === "input" ? "VALIDATION" : "FORBIDDEN", cause,
          message: cause === "session" ? "Sign in again." : cause === "permission" ? "Agenda creation denied." : "Check agenda details.",
          retryable: false, classification: "authoritative_definitive_noncommit", authoritative_noncommit: true };
      }

      // Rev08 A2: Bare non-2xx HTTP responses on mutations (including HTTP 409 {code:"40001"} or HTTP 400 {})
      // NEVER prove non-commit and NEVER fabricate server request_id. Always fail closed as UNKNOWN_COMMIT!
      if (isMutation) {
        return {
          ok: false,
          ...(echoedServerRequestId ? { request_id: echoedServerRequestId } : {}),
          ...(setup && res.status >= 500 ? { cause: "server" as const } : {}),
          code: "UNKNOWN_COMMIT",
          message:
            typeof errObj.message === "string" && errObj.message.trim()
              ? errObj.message
              : fallbackMessage,
          field: typeof errObj.field === "string" ? errObj.field : undefined,
          item_id: typeof errObj.item_id === "string" ? errObj.item_id : undefined,
          retryable: true,
          classification: "ambiguous_outcome",
          authoritative_noncommit: false,
        };
      }

      // Rev08 A2: Non-2xx on `result` lookup is ALWAYS a lookup_failure (never proof of non-commit or replay permission).
      if (isLookup) {
        const lookupCode: AgendaStudioErrorCode =
          res.status === 401 || res.status === 403 ? "FORBIDDEN" : "UNKNOWN_COMMIT";
        return {
          ok: false,
          ...(echoedServerRequestId ? { request_id: echoedServerRequestId } : {}),
          code: lookupCode,
          message:
            typeof errObj.message === "string" && errObj.message.trim()
              ? errObj.message
              : fallbackMessage,
          retryable: lookupCode !== "FORBIDDEN",
          classification: "lookup_failure",
          authoritative_noncommit: false,
        };
      }

      // Safe HTTP status mapping preserved strictly for read-only operations
      // (capabilities, draft_read, recipients_search, attachment_read, attachment_list_library).
      const mappedCode = mapSqlStateToStudioErrorCode(
        typeof errObj.code === "string" ? errObj.code : undefined,
        res.status,
      );
      return {
        ok: false,
        ...(echoedServerRequestId ? { request_id: echoedServerRequestId } : {}),
        code: mappedCode,
        message:
          typeof errObj.message === "string" && errObj.message.trim()
            ? errObj.message
            : fallbackMessage,
        field: typeof errObj.field === "string" ? errObj.field : undefined,
        item_id: typeof errObj.item_id === "string" ? errObj.item_id : undefined,
        retryable:
          typeof errObj.retryable === "boolean"
            ? errObj.retryable
            : mappedCode === "CONFLICT" || mappedCode === "UNKNOWN_COMMIT" || res.status >= 500,
        classification: "read_error",
        authoritative_noncommit: false,
      };
    }

    // R2-02 / R5-02 / Rev08 A2: Strict response envelope validation — NEVER treat arbitrary 2xx JSON/null as success
    // and NEVER fabricate request_id on malformed responses!
    if (!isPlainObject(body) || typeof body.ok !== "boolean") {
      return {
        ok: false,
        code: "UNKNOWN_COMMIT",
        message: "Server returned a malformed Agenda Studio envelope; commit outcome is unknown.",
        retryable: true,
        classification: isLookup ? "lookup_failure" : isMutation ? "ambiguous_outcome" : "read_error",
        authoritative_noncommit: false,
      };
    }

    const expectedOpFromArgs =
      isLookup &&
      typeof (request.args as { expected_operation?: unknown } | undefined)?.expected_operation === "string"
        ? String((request.args as { expected_operation?: unknown }).expected_operation)
        : null;
    const expectedVerFromArgs =
      isLookup &&
      typeof (request.args as { expected_version_no?: unknown } | undefined)?.expected_version_no === "number"
        ? Number((request.args as { expected_version_no?: unknown }).expected_version_no)
        : null;
    const requiredVer = request.version_no ?? expectedVerFromArgs;
    const expectedTenant =
      typeof request.tenant_id === "string" && request.tenant_id.trim() ? request.tenant_id.trim() : null;
    const bodyTenant =
      typeof body.tenant_id === "string" && body.tenant_id.trim() ? body.tenant_id.trim() : null;
    const tenantMismatched = Boolean(
      (expectedTenant && bodyTenant !== expectedTenant) ||
        (expectedTenant && !bodyTenant),
    );

    if (body.ok === false) {
      const rawCode = typeof body.code === "string" ? body.code.trim() : "";
      const isDocumentedStudioCode = KNOWN_ERROR_CODES.has(rawCode as AgendaStudioErrorCode);
      const bodyRequestId = typeof body.request_id === "string" ? body.request_id : undefined;
      const hasCorrelatedRequestId = bodyRequestId === request.request_id;
      const bodyOp = typeof body.operation === "string" && body.operation.trim() ? body.operation.trim() : null;
      const bodyDataObj = isPlainObject(body.data) ? body.data : null;
      const dataOp =
        bodyDataObj && typeof bodyDataObj.operation === "string" && bodyDataObj.operation.trim()
          ? bodyDataObj.operation.trim()
          : null;
      const bodyRootId = typeof body.root_id === "string" ? body.root_id.trim() : body.root_id === null ? null : undefined;
      const bodyVersionNo =
        typeof body.version_no === "number" && Number.isInteger(body.version_no) && body.version_no >= 1
          ? body.version_no
          : undefined;
      const statusNorm = typeof body.status === "string" ? body.status.trim().toLowerCase() : "";

      if (isMutation) {
        const opMatches = bodyOp !== null && bodyOp === operation;
        const rootMatches =
          request.root_id
            ? typeof bodyRootId === "string" && bodyRootId === request.root_id
            : bodyRootId === null || typeof bodyRootId === "string";
        const versionMatches =
          requiredVer !== undefined && requiredVer !== null
            ? bodyVersionNo === requiredVer
            : bodyVersionNo === undefined || bodyVersionNo >= 1;
        const isDefinitiveCode =
          isDocumentedStudioCode && DEFINITIVE_REJECTION_CODES.has(rawCode as AgendaStudioErrorCode);
        const hasDefinitiveNoncommitStatus = DEFINITIVE_NONCOMMIT_LOOKUP_STATUSES.has(statusNorm);

        const evidenceContradiction = validateCommittedEvidenceConsistency({
          ok: false,
          statusNorm,
          dataObj: bodyDataObj,
        });

        if (
          !hasCorrelatedRequestId ||
          !isDefinitiveCode ||
          !hasDefinitiveNoncommitStatus ||
          !opMatches ||
          !rootMatches ||
          !versionMatches ||
          tenantMismatched ||
          evidenceContradiction !== null
        ) {
          return {
            ok: false,
            ...(bodyRequestId ? { request_id: bodyRequestId } : {}),
            ...(bodyOp ? { operation: bodyOp } : {}),
            ...(bodyRootId !== undefined ? { root_id: bodyRootId } : {}),
            ...(bodyVersionNo !== undefined ? { version_no: bodyVersionNo } : {}),
            ...(bodyTenant ? { tenant_id: bodyTenant } : {}),
            ...(statusNorm ? { status: statusNorm } : {}),
            code: "UNKNOWN_COMMIT",
            message:
              evidenceContradiction ??
              (typeof body.message === "string" && body.message.trim()
                ? body.message
                : "Server returned an uncorrelated, contradictory, or unconfirmed failure envelope; commit outcome is unknown."),
            field: typeof body.field === "string" ? body.field : undefined,
            item_id: typeof body.item_id === "string" ? body.item_id : undefined,
            retryable: false,
            classification: "ambiguous_outcome",
            authoritative_noncommit: false,
          };
        }

        return {
          ok: false,
          request_id: bodyRequestId,
          operation: bodyOp,
          root_id: bodyRootId ?? null,
          version_no: bodyVersionNo ?? null,
          ...(bodyTenant ? { tenant_id: bodyTenant } : {}),
          status: statusNorm,
          code: rawCode as AgendaStudioErrorCode,
          message:
            typeof body.message === "string" && body.message.trim()
              ? body.message
              : "Agenda Studio request was rejected by server.",
          field: typeof body.field === "string" ? body.field : undefined,
          item_id: typeof body.item_id === "string" ? body.item_id : undefined,
          retryable: Boolean(body.retryable),
          classification: "authoritative_definitive_noncommit",
          authoritative_noncommit: true,
        };
      }

      if (isLookup) {
        // Lookup FORBIDDEN is ALWAYS a lookup_failure — denial of read access NEVER proves mutation non-commit!
        if (rawCode === "FORBIDDEN") {
          return {
            ok: false,
            ...(bodyRequestId ? { request_id: bodyRequestId } : {}),
            ...(bodyOp ? { operation: bodyOp } : {}),
            ...(bodyRootId !== undefined ? { root_id: bodyRootId } : {}),
            ...(bodyVersionNo !== undefined ? { version_no: bodyVersionNo } : {}),
            ...(bodyTenant ? { tenant_id: bodyTenant } : {}),
            ...(statusNorm ? { status: statusNorm } : {}),
            code: "FORBIDDEN",
            message:
              typeof body.message === "string" && body.message.trim()
                ? body.message
                : "Operation result lookup was denied; commit outcome remains unknown.",
            retryable: false,
            classification: "lookup_failure",
            authoritative_noncommit: false,
          };
        }

        const conflictingOps = Boolean(bodyOp && bodyOp !== "result" && dataOp && bodyOp !== dataOp);
        const effectiveTargetOp = (bodyOp && bodyOp !== "result" ? bodyOp : null) ?? dataOp;
        const opMatches =
          !conflictingOps &&
          Boolean(effectiveTargetOp) &&
          MUTATION_OPERATIONS.has(effectiveTargetOp as AgendaStudioRpcOperation) &&
          (!expectedOpFromArgs || effectiveTargetOp === expectedOpFromArgs);
        const rootMatches =
          request.root_id
            ? typeof bodyRootId === "string" && bodyRootId === request.root_id
            : bodyRootId === null || typeof bodyRootId === "string";
        const versionMatches =
          requiredVer !== undefined && requiredVer !== null
            ? bodyVersionNo === requiredVer
            : bodyVersionNo !== undefined && bodyVersionNo >= 1;
        const hasDocumentedNoncommitStatus = DEFINITIVE_NONCOMMIT_LOOKUP_STATUSES.has(statusNorm);
        const isDefinitiveNoncommitCode =
          isDocumentedStudioCode &&
          DEFINITIVE_REJECTION_CODES.has(rawCode as AgendaStudioErrorCode) &&
          rawCode !== "FORBIDDEN";

        const lookupEvidenceContradiction = validateCommittedEvidenceConsistency({
          ok: false,
          statusNorm,
          dataObj: bodyDataObj,
        });

        // Rev09 A / Rev11 1A: Unresolved pending/unknown/not_found/in_flight lookups MUST strictly correlate
        // request_id, operation, root_id, version_no, tenant_id, and carry zero contradictory commit evidence.
        // Even when correlated, retryable is forced false — status alone NEVER authorizes replay.
        const isCorrelatedPendingUnknown =
          hasCorrelatedRequestId &&
          rawCode === "UNKNOWN_COMMIT" &&
          UNRESOLVED_LOOKUP_STATUSES.has(statusNorm) &&
          opMatches &&
          rootMatches &&
          versionMatches &&
          !tenantMismatched &&
          lookupEvidenceContradiction === null;

        if (isCorrelatedPendingUnknown) {
          return {
            ok: false,
            request_id: bodyRequestId,
            operation: effectiveTargetOp!,
            root_id: bodyRootId ?? null,
            version_no: bodyVersionNo ?? null,
            ...(bodyTenant ? { tenant_id: bodyTenant } : {}),
            status: statusNorm,
            code: "UNKNOWN_COMMIT",
            message:
              typeof body.message === "string" && body.message.trim()
                ? body.message
                : `Operation lookup returned unresolved status (${statusNorm}).`,
            retryable: false,
            classification: "ambiguous_outcome",
            authoritative_noncommit: false,
          };
        }

        if (
          !hasCorrelatedRequestId ||
          !isDefinitiveNoncommitCode ||
          !opMatches ||
          !rootMatches ||
          !versionMatches ||
          !hasDocumentedNoncommitStatus ||
          tenantMismatched ||
          lookupEvidenceContradiction !== null
        ) {
          return {
            ok: false,
            ...(bodyRequestId ? { request_id: bodyRequestId } : {}),
            ...(effectiveTargetOp ? { operation: effectiveTargetOp } : {}),
            ...(bodyRootId !== undefined ? { root_id: bodyRootId } : {}),
            ...(bodyVersionNo !== undefined ? { version_no: bodyVersionNo } : {}),
            ...(bodyTenant ? { tenant_id: bodyTenant } : {}),
            ...(statusNorm ? { status: statusNorm } : {}),
            code: "UNKNOWN_COMMIT",
            message:
              lookupEvidenceContradiction ??
              (typeof body.message === "string" && body.message.trim()
                ? body.message
                : "Operation lookup did not return an authoritative correlated non-commit result."),
            field: typeof body.field === "string" ? body.field : undefined,
            item_id: typeof body.item_id === "string" ? body.item_id : undefined,
            retryable: false,
            classification: "lookup_failure",
            authoritative_noncommit: false,
          };
        }

        return {
          ok: false,
          request_id: bodyRequestId,
          operation: effectiveTargetOp!,
          root_id: bodyRootId ?? null,
          version_no: bodyVersionNo ?? null,
          ...(bodyTenant ? { tenant_id: bodyTenant } : {}),
          status: statusNorm,
          code: rawCode as AgendaStudioErrorCode,
          message:
            typeof body.message === "string" && body.message.trim()
              ? body.message
              : "Operation was definitively rejected by server.",
          field: typeof body.field === "string" ? body.field : undefined,
          item_id: typeof body.item_id === "string" ? body.item_id : undefined,
          retryable: Boolean(body.retryable),
          classification: "authoritative_definitive_noncommit",
          authoritative_noncommit: true,
        };
      }

      // Read-only operation negative envelope
      const mappedCode = mapSqlStateToStudioErrorCode(rawCode || undefined, 400);
      return {
        ok: false,
        ...(bodyRequestId ? { request_id: bodyRequestId } : {}),
        ...(bodyOp ? { operation: bodyOp } : {}),
        code: mappedCode,
        message:
          typeof body.message === "string" && body.message.trim()
            ? body.message
            : "Agenda Studio request was rejected by server.",
        field: typeof body.field === "string" ? body.field : undefined,
        item_id: typeof body.item_id === "string" ? body.item_id : undefined,
        retryable: Boolean(body.retryable),
        classification: "read_error",
        authoritative_noncommit: false,
      };
    }

    // body.ok === true: strictly verify echoed request_id, operation, root_id, version_no, tenant_id, data object, and decimal-string revision!
    if (typeof body.request_id !== "string" || body.request_id !== request.request_id) {
      return {
        ok: false,
        code: "UNKNOWN_COMMIT",
        message: "Server response request_id did not match the submitted request UUID.",
        retryable: true,
        classification: isLookup ? "lookup_failure" : isMutation ? "ambiguous_outcome" : "read_error",
        authoritative_noncommit: false,
      };
    }
    if (tenantMismatched) {
      return {
        ok: false,
        request_id: body.request_id,
        code: "UNKNOWN_COMMIT",
        message: "Server response tenant_id did not match the active tenant scope.",
        retryable: true,
        classification: isLookup ? "lookup_failure" : isMutation ? "ambiguous_outcome" : "read_error",
        authoritative_noncommit: false,
      };
    }
    if (!isPlainObject(body.data)) {
      return {
        ok: false,
        request_id: body.request_id,
        code: "UNKNOWN_COMMIT",
        message: "Server response omitted a valid data payload.",
        retryable: true,
        classification: isLookup ? "lookup_failure" : isMutation ? "ambiguous_outcome" : "read_error",
        authoritative_noncommit: false,
      };
    }

    const bodyOp = typeof body.operation === "string" ? body.operation.trim() : null;
    const dataOp = typeof body.data.operation === "string" ? body.data.operation.trim() : null;
    const returnedRevision = body.revision;

    if (isMutation) {
      // R5-02 / Rev08 A2 / Rev09 A / Rev11 1A: Mutation success envelopes MUST explicitly include matching operation,
      // root_id, version_no, decimal-string revision, and neither status nor data.committed may contradict commit.
      const bodyStatusRaw = body.status;
      const bodyStatusNorm = typeof bodyStatusRaw === "string" ? bodyStatusRaw.trim().toLowerCase() : "";
      if (
        bodyStatusRaw !== undefined &&
        bodyStatusRaw !== null &&
        !COMMITTED_LOOKUP_STATUSES.has(bodyStatusNorm)
      ) {
        return {
          ok: false,
          request_id: body.request_id,
          ...(bodyOp ? { operation: bodyOp } : {}),
          ...(typeof body.root_id === "string" ? { root_id: body.root_id } : {}),
          ...(typeof body.version_no === "number" ? { version_no: body.version_no } : {}),
          ...(bodyTenant ? { tenant_id: bodyTenant } : {}),
          ...(bodyStatusNorm ? { status: bodyStatusNorm } : {}),
          code: "UNKNOWN_COMMIT",
          message: `Mutation success envelope carried contradictory status (${String(bodyStatusRaw)}).`,
          retryable: false,
          classification: "ambiguous_outcome",
          authoritative_noncommit: false,
        };
      }
      const mutationEvidenceContradiction = validateCommittedEvidenceConsistency({
        ok: true,
        statusNorm: bodyStatusNorm,
        dataObj: body.data,
      });
      if (mutationEvidenceContradiction !== null) {
        return {
          ok: false,
          request_id: body.request_id,
          ...(bodyOp ? { operation: bodyOp } : {}),
          ...(typeof body.root_id === "string" ? { root_id: body.root_id } : {}),
          ...(typeof body.version_no === "number" ? { version_no: body.version_no } : {}),
          ...(bodyTenant ? { tenant_id: bodyTenant } : {}),
          ...(bodyStatusNorm ? { status: bodyStatusNorm } : {}),
          code: "UNKNOWN_COMMIT",
          message: mutationEvidenceContradiction,
          retryable: false,
          classification: "ambiguous_outcome",
          authoritative_noncommit: false,
        };
      }
      if (!bodyOp || bodyOp !== operation) {
        return {
          ok: false,
          request_id: body.request_id,
          code: "UNKNOWN_COMMIT",
          message: "Mutation response omitted or mismatched operation.",
          retryable: false,
          classification: "ambiguous_outcome",
          authoritative_noncommit: false,
        };
      }
      const isMeetingSetMutation = MEETING_SCOPED_SET_OPERATIONS.has(operation);
      if (isMeetingSetMutation) {
        const expectedMeetingId =
          typeof (request.args as { meeting_id?: unknown } | undefined)?.meeting_id === "string"
            ? String((request.args as { meeting_id?: unknown }).meeting_id).trim()
            : "";
        const returnedMeetingId =
          typeof body.data.meeting_id === "string" ? body.data.meeting_id.trim() : "";
        if (!expectedMeetingId || returnedMeetingId !== expectedMeetingId) {
          return {
            ok: false,
            request_id: body.request_id,
            code: "UNKNOWN_COMMIT",
            message: "Meeting set binding response omitted or mismatched meeting_id.",
            retryable: false,
            classification: "ambiguous_outcome",
            authoritative_noncommit: false,
          };
        }
      } else {
        if (
          typeof body.root_id !== "string" ||
          !body.root_id.trim() ||
          (request.root_id && body.root_id !== request.root_id)
        ) {
          return {
            ok: false,
            request_id: body.request_id,
            code: "UNKNOWN_COMMIT",
            message: "Mutation response omitted or mismatched root_id.",
            retryable: false,
            classification: "ambiguous_outcome",
            authoritative_noncommit: false,
          };
        }
        if (
          typeof body.version_no !== "number" ||
          !Number.isInteger(body.version_no) ||
          body.version_no < 1 ||
          (request.version_no !== undefined && request.version_no !== null && body.version_no !== request.version_no)
        ) {
          return {
            ok: false,
            request_id: body.request_id,
            code: "UNKNOWN_COMMIT",
            message: "Mutation response omitted or mismatched version_no.",
            retryable: false,
            classification: "ambiguous_outcome",
            authoritative_noncommit: false,
          };
        }
      }
      if (!isValidRevisionDecimalString(returnedRevision)) {
        return {
          ok: false,
          request_id: body.request_id,
          code: "UNKNOWN_COMMIT",
          message: "Mutation response did not include an authoritative decimal-string revision.",
          retryable: false,
          classification: "ambiguous_outcome",
          authoritative_noncommit: false,
        };
      }
    } else if (isLookup) {
      // R5-02 / Rev08 A2 / Rev11 1A: Operation result lookup MUST explicitly include a documented committed terminal status
      // (or explicit data.committed === true when status is absent — preserved pending SQL owner confirmation),
      // target mutation operation, root_id, version_no, decimal-string revision, and NO contradictory data.committed/data.status.
      const statusNorm = typeof body.status === "string" ? body.status.trim().toLowerCase() : "";
      const lookupCommitContradiction = validateCommittedEvidenceConsistency({
        ok: true,
        statusNorm,
        dataObj: body.data,
      });
      if (lookupCommitContradiction !== null) {
        return {
          ok: false,
          request_id: body.request_id,
          ...(bodyOp ? { operation: bodyOp } : {}),
          ...(typeof body.root_id === "string" ? { root_id: body.root_id } : {}),
          ...(typeof body.version_no === "number" ? { version_no: body.version_no } : {}),
          ...(bodyTenant ? { tenant_id: bodyTenant } : {}),
          ...(statusNorm ? { status: statusNorm } : {}),
          code: "UNKNOWN_COMMIT",
          message: lookupCommitContradiction,
          retryable: false,
          classification: "lookup_failure",
          authoritative_noncommit: false,
        };
      }
      const hasCommittedStatus =
        COMMITTED_LOOKUP_STATUSES.has(statusNorm) || (!statusNorm && body.data.committed === true);
      if (!hasCommittedStatus) {
        return {
          ok: false,
          request_id: body.request_id,
          code: "UNKNOWN_COMMIT",
          message: statusNorm
            ? `Operation lookup returned non-committed status (${body.status}).`
            : "Operation lookup omitted a documented terminal status.",
          retryable: true,
          classification: "lookup_failure",
          authoritative_noncommit: false,
        };
      }
      if (bodyOp && bodyOp !== "result" && dataOp && bodyOp !== dataOp) {
        return {
          ok: false,
          request_id: body.request_id,
          code: "UNKNOWN_COMMIT",
          message: "Operation lookup returned conflicting operation fields.",
          retryable: true,
          classification: "lookup_failure",
          authoritative_noncommit: false,
        };
      }
      const effectiveTargetOp = (bodyOp && bodyOp !== "result" ? bodyOp : null) ?? dataOp;
      if (
        !effectiveTargetOp ||
        !MUTATION_OPERATIONS.has(effectiveTargetOp as AgendaStudioRpcOperation) ||
        (expectedOpFromArgs && effectiveTargetOp !== expectedOpFromArgs)
      ) {
        return {
          ok: false,
          request_id: body.request_id,
          code: "UNKNOWN_COMMIT",
          message: "Operation lookup omitted or mismatched target mutation operation.",
          retryable: true,
          classification: "lookup_failure",
          authoritative_noncommit: false,
        };
      }
      const isMeetingSetLookup = MEETING_SCOPED_SET_OPERATIONS.has(effectiveTargetOp);
      if (isMeetingSetLookup) {
        const expectedMeetingId =
          typeof (request.args as { meeting_id?: unknown } | undefined)?.meeting_id === "string"
            ? String((request.args as { meeting_id?: unknown }).meeting_id).trim()
            : "";
        const returnedMeetingId =
          typeof body.data.meeting_id === "string" ? body.data.meeting_id.trim() : "";
        if (!expectedMeetingId || returnedMeetingId !== expectedMeetingId) {
          return {
            ok: false,
            request_id: body.request_id,
            code: "UNKNOWN_COMMIT",
            message: "Operation lookup omitted or mismatched meeting_id for meeting_bind_approved_set.",
            retryable: true,
            classification: "lookup_failure",
            authoritative_noncommit: false,
          };
        }
      } else {
        if (
          typeof body.root_id !== "string" ||
          !body.root_id.trim() ||
          (request.root_id && body.root_id !== request.root_id)
        ) {
          return {
            ok: false,
            request_id: body.request_id,
            code: "UNKNOWN_COMMIT",
            message: "Operation lookup omitted or mismatched root_id.",
            retryable: true,
            classification: "lookup_failure",
            authoritative_noncommit: false,
          };
        }
        if (
          typeof body.version_no !== "number" ||
          !Number.isInteger(body.version_no) ||
          body.version_no < 1 ||
          (requiredVer !== undefined && requiredVer !== null && body.version_no !== requiredVer)
        ) {
          return {
            ok: false,
            request_id: body.request_id,
            code: "UNKNOWN_COMMIT",
            message: "Operation lookup omitted or mismatched version_no.",
            retryable: true,
            classification: "lookup_failure",
            authoritative_noncommit: false,
          };
        }
      }
      if (!isValidRevisionDecimalString(returnedRevision)) {
        return {
          ok: false,
          request_id: body.request_id,
          code: "UNKNOWN_COMMIT",
          message: "Operation lookup omitted a valid decimal-string revision.",
          retryable: true,
          classification: "lookup_failure",
          authoritative_noncommit: false,
        };
      }
    } else {
      if (bodyOp && bodyOp !== operation) {
        return {
          ok: false,
          request_id: body.request_id,
          code: "UNKNOWN_COMMIT",
          message: "Server response operation did not match the requested Agenda Studio operation.",
          retryable: true,
          classification: "read_error",
          authoritative_noncommit: false,
        };
      }
      if (request.root_id && typeof body.root_id === "string" && body.root_id !== request.root_id) {
        return {
          ok: false,
          request_id: body.request_id,
          code: "UNKNOWN_COMMIT",
          message: "Server response root_id did not match the requested root agenda.",
          retryable: true,
          classification: "read_error",
          authoritative_noncommit: false,
        };
      }
      if (
        request.version_no !== undefined &&
        request.version_no !== null &&
        typeof body.version_no === "number" &&
        body.version_no !== request.version_no
      ) {
        return {
          ok: false,
          request_id: body.request_id,
          code: "UNKNOWN_COMMIT",
          message: "Server response version_no did not match the requested version.",
          retryable: true,
          classification: "read_error",
          authoritative_noncommit: false,
        };
      }
      if (
        returnedRevision !== undefined &&
        returnedRevision !== null &&
        !isValidRevisionDecimalString(returnedRevision)
      ) {
        return {
          ok: false,
          request_id: body.request_id,
          code: "UNKNOWN_COMMIT",
          message: "Server returned a non-decimal revision token.",
          retryable: true,
          classification: "read_error",
          authoritative_noncommit: false,
        };
      }
    }

    return {
      ok: true,
      request_id: body.request_id,
      operation: isLookup ? ((bodyOp && bodyOp !== "result" ? bodyOp : null) ?? dataOp) : (bodyOp ?? operation),
      root_id: typeof body.root_id === "string" ? body.root_id : null,
      version_no: typeof body.version_no === "number" ? body.version_no : null,
      ...(bodyTenant ? { tenant_id: bodyTenant } : {}),
      revision: typeof returnedRevision === "string" ? returnedRevision : null,
      status: typeof body.status === "string" ? body.status : null,
      server_time: typeof body.server_time === "string" ? body.server_time : undefined,
      data: body.data as TData,
    };
  }

  /**
   * R2-02 / R4-02 / R5-02 / Rev09 A: Looks up the committed outcome of an ambiguous/timed-out mutation
   * using the EXACT SAME original RFC 4122 request UUID and validates operation, root_id, version_no,
   * optional tenant_id, and revision.
   */
  async function lookupOperationResult<TData = Record<string, unknown>>(
    originalRequestId: string,
    rootId?: string | null,
    signal?: AbortSignal,
    expectedOperation?: AgendaStudioRpcOperation,
    expectedVersionNo?: number | null,
    tenantId?: string | null,
  ): Promise<AgendaStudioRpcEnvelope<TData>> {
    if (expectedOperation === "setup_create") {
      // Recover by the immutable actor-scoped receipt even before root assignment.
      rootId = null;
      expectedVersionNo = null;
    }
    const normalizedTenant = typeof tenantId === "string" && tenantId.trim() ? tenantId.trim() : undefined;
    return invoke<TData>(
      "result",
      {
        request_id: originalRequestId,
        root_id: rootId ?? null,
        version_no: expectedVersionNo ?? null,
        ...(normalizedTenant ? { tenant_id: normalizedTenant } : {}),
        expected_revision: null,
        args: {
          lookup_request_id: originalRequestId,
          ...(expectedOperation ? { expected_operation: expectedOperation } : {}),
          ...(expectedVersionNo !== undefined && expectedVersionNo !== null
            ? { expected_version_no: expectedVersionNo }
            : {}),
        },
      },
      signal,
    );
  }

  async function probeCapabilities(
    scopeKey: string,
    options?: { signal?: AbortSignal; forceRetry?: boolean; tenantId?: string },
  ): Promise<AgendaStudioBackendCapabilities> {
    const forceRetry = Boolean(options?.forceRetry);
    if (!forceRetry) {
      const cached = capCache.get(scopeKey);
      if (cached) return cached;
      const pending = inflightCap.get(scopeKey);
      if (pending) return pending;
    } else {
      const prevCtrl = inflightControllers.get(scopeKey);
      prevCtrl?.abort();
      inflightControllers.delete(scopeKey);
      inflightCap.delete(scopeKey);
      capCache.delete(scopeKey);
    }

    const startEpoch = cacheEpoch;
    const localController = new AbortController();
    inflightControllers.set(scopeKey, localController);

    const onExternalAbort = () => localController.abort();
    if (options?.signal) {
      if (options.signal.aborted) {
        localController.abort();
      } else {
        options.signal.addEventListener("abort", onExternalAbort, { once: true });
      }
    }

    let currentPromise: Promise<AgendaStudioBackendCapabilities> | null = null;
    currentPromise = (async (): Promise<AgendaStudioBackendCapabilities> => {
      try {
        const reqId = createStudioRequestId();
        const res = await invoke<{
          contract_revision?: string | number;
          operations?: string[];
          private_upload_staging?: boolean;
          template_hash_confirmation?: boolean;
          phase2_workflow_enabled?: boolean;
          atomic_self_approval?: boolean;
          phase3_lifecycle_enabled?: boolean;
          phase3_meeting_schedule_enabled?: boolean;
          trusted_storage_origins?: string[];
          storage_origins?: string[];
          signed_url_requires_expiry?: boolean;
          safe_replay_statuses?: string[];
        }>(
          "capabilities",
          {
            request_id: reqId,
            root_id: null,
            expected_revision: null,
            ...(options?.tenantId ? { tenant_id: options.tenantId } : {}),
            args: {},
          },
          localController.signal,
        );

        let result: AgendaStudioBackendCapabilities;
        if (!res.ok) {
          const isTransient = res.code === "NETWORK" || res.code === "UNKNOWN_COMMIT";
          result = {
            ...DEFAULT_FAIL_CLOSED_CAPABILITIES,
            probed: true,
            transientError: isTransient,
            reason:
              res.code === "FORBIDDEN"
                ? "Your account is not permitted to use Agenda Studio server capabilities."
                : isTransient
                  ? "Could not reach Agenda Studio capability endpoint. Retry manually once connectivity recovers."
                  : "Agenda Studio backend contracts (C01-C06) are not deployed on this environment yet.",
          };
        } else {
          const rawContractRev =
            res.data.contract_revision !== undefined && res.data.contract_revision !== null
              ? String(res.data.contract_revision).trim()
              : "";
          const contractValid = SUPPORTED_STUDIO_CONTRACT_REVISIONS.has(rawContractRev);
          const ops = Array.isArray(res.data.operations)
            ? res.data.operations.filter((o): o is string => typeof o === "string")
            : [];
          const opSet = new Set(ops);
          const trustedStorageOrigins = normalizeTrustedStorageOrigins(
            res.data.trusted_storage_origins ?? res.data.storage_origins,
          );
          const signedUrlRequiresExpiry = res.data.signed_url_requires_expiry !== false;
          const confirmedSafeReplayStatuses = Array.isArray(res.data.safe_replay_statuses)
            ? Array.from(
                new Set(
                  res.data.safe_replay_statuses
                    .filter((s): s is string => typeof s === "string")
                    .map((s) => s.trim().toLowerCase())
                    .filter(
                      (s) =>
                        s.length > 0 &&
                        !COMMITTED_LOOKUP_STATUSES.has(s) &&
                        !DEFINITIVE_NONCOMMIT_LOOKUP_STATUSES.has(s),
                    ),
                ),
              )
            : [];

          // R2-02: Require valid contract_revision AND exact required operation sets
          const hasAllC05Ops =
            contractValid &&
            res.data.private_upload_staging !== false &&
            REQUIRED_C05_STAGING_OPERATIONS.every((op) => opSet.has(op));
          const hasC06 =
            contractValid &&
            res.data.template_hash_confirmation !== false &&
            opSet.has("template_confirm");
          const hasC01C02 =
            contractValid &&
            REQUIRED_C01_C02_OPERATIONS.every((op) => opSet.has(op));
          const hasDraftList = contractValid && opSet.has("draft_list");
          const hasC04 = contractValid && opSet.has("recipients_search");

          // Rev12 Batch 2B/3: Phase 2/3 capabilities fail closed UNLESS full C01-C06 prerequisites,
          // explicit server-confirmed phase feature flags AND exact required operation sets are declared.
          const phase2Confirmed =
            contractValid &&
            hasC01C02 &&
            hasC04 &&
            hasC06 &&
            res.data.phase2_workflow_enabled === true;
          const phase3Confirmed =
            phase2Confirmed &&
            res.data.phase3_lifecycle_enabled === true;

          const hasC07 = phase2Confirmed && opSet.has("send_submit");
          const hasC08 = phase2Confirmed && hasC07 && opSet.has("review_decision");
          const hasAtomicSelfApprove = hasC07 && hasC08 && res.data.atomic_self_approval === true;
          const hasC07SelfApprove = hasC07 && hasC08 && (opSet.has("self_approve") || hasAtomicSelfApprove);
          const hasC09 =
            phase2Confirmed &&
            hasC07 &&
            opSet.has("comment_post") &&
            opSet.has("comment_reply") &&
            opSet.has("comments_read");
          const hasC10Create = phase2Confirmed && hasC07 && opSet.has("version_create");
          const hasC10Lifecycle =
            phase3Confirmed &&
            hasC10Create &&
            opSet.has("version_reopen") &&
            opSet.has("version_archive") &&
            opSet.has("version_restore");
          const hasC11 =
            phase3Confirmed &&
            opSet.has("version_read_exact") &&
            opSet.has("version_list") &&
            opSet.has("version_compare");
          const hasC14 = phase3Confirmed && opSet.has("notifications_resolve");
          const hasC15 = phase3Confirmed && opSet.has("meeting_bind_approved");
          const hasC15Set = phase3Confirmed && opSet.has("meeting_bind_approved_set");
          const hasC16 = phase3Confirmed && opSet.has("temp_agenda_promote");

          result = {
            probed: true,
            rpcAvailable: contractValid,
            contractRevision: rawContractRev || null,
            authoritativeWriteReadAvailable: hasC01C02,
            draftListAvailable: hasDraftList,
            scopedRecipientsAvailable: hasC04,
            privateUploadStagingAvailable: hasAllC05Ops,
            templateHashConfirmationAvailable: hasC06,
            c07SubmitAvailable: hasC07,
            c07SelfApproveAvailable: hasC07SelfApprove,
            c07AtomicSelfApproveAvailable: hasAtomicSelfApprove,
            c08DecideAvailable: hasC08,
            c09CommentsAvailable: hasC09,
            c10VersionCreateAvailable: hasC10Create,
            c10LifecycleAvailable: hasC10Lifecycle,
            c11HistoryAvailable: hasC11,
            c14NotificationsAvailable: hasC14,
            c15MeetingBindAvailable: hasC15,
            c15MeetingBindSetAvailable: hasC15Set,
            c15MeetingScheduleAvailable: hasC15Set && res.data.phase3_meeting_schedule_enabled === true,
            c16TempPromoteAvailable: hasC16,
            studioRpcOperations: ops,
            trustedStorageOrigins,
            signedUrlRequiresExpiry,
            confirmedSafeReplayStatuses,
            transientError: false,
            reason: !contractValid
              ? "Agenda Studio backend returned an unsupported or missing contract_revision."
              : hasAllC05Ops
                ? undefined
                : "Private agenda attachment staging (C05) requires all staging operations to be deployed on the backend.",
          };
        }

        // R2-02: Never let aborted or stale-epoch probes repopulate cache after logout/scope change!
        if (startEpoch === cacheEpoch && !localController.signal.aborted) {
          if (!result.transientError) {
            capCache.set(scopeKey, result);
          }
          inflightCap.delete(scopeKey);
          inflightControllers.delete(scopeKey);
        }
        return result;
      } finally {
        options?.signal?.removeEventListener("abort", onExternalAbort);
        if (inflightControllers.get(scopeKey) === localController) {
          inflightControllers.delete(scopeKey);
        }
        if (inflightCap.get(scopeKey) === currentPromise) {
          inflightCap.delete(scopeKey);
        }
      }
    })();

    inflightCap.set(scopeKey, currentPromise);
    return currentPromise;
  }

  function resetCapabilityCache(scopeKey?: string): void {
    cacheEpoch += 1;
    if (scopeKey) {
      inflightControllers.get(scopeKey)?.abort();
      inflightControllers.delete(scopeKey);
      capCache.delete(scopeKey);
      inflightCap.delete(scopeKey);
    } else {
      for (const ctrl of inflightControllers.values()) {
        ctrl.abort();
      }
      inflightControllers.clear();
      capCache.clear();
      inflightCap.clear();
    }
  }

  return { invoke, lookupOperationResult, probeCapabilities, resetCapabilityCache };
}

export const defaultAgendaStudioRpcClient = createAgendaStudioRpcClient();
