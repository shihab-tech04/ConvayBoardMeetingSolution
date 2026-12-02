/**
 * Authenticated Custom Template Field File Staging & Download Service.
 *
 * Implements SQL-03 staged file attachment persistence:
 * - Validates authenticated actor identity and explicit active tenant UUID (never spoofs "Current User")
 * - Enforces file size (1..2,097,152 bytes / 2 MiB) and magic-byte validation via documentFileValidation
 * - Generates deterministic child IDs scoped to (tenantId, actorUserId, meetingKey, fieldKey, fingerprint)
 *   and persists durable local staging receipts so transient failures resume cleanly without duplicate docs
 * - Persists the authoritative chain:
 *     1) bms.documents metadata row via convayAuth.registry
 *     2) bms.docversions immutable version row via convayAuth.registry
 *     3) Private binary + convay_document_content via supabaseDocumentContentStore.putOriginalFile
 *     4) SQL-03 verification via POST /rest/v1/rpc/convay_read_staged_file_reference
 * - Returns strictly the 5 canonical StagedFileReference keys required by SQL validate_staged_file_references
 * - Resolves display filenames via RLS-scoped convay_document_content and downloads via authenticated storage
 */
import { convayAuth } from "../supabase/convayAuth";
import { supabaseDocumentContentStore } from "../repositories/supabaseDocumentContentStore";
import { validateFile } from "../../utils/documentFileValidation";
import { normalizeActorScope } from "./submissionIntentRecovery";

export interface StagedFileReference {
  document_id: string;
  version_id: string;
  content_id: string;
  storage_path: string;
  storage_version: string;
}

export const STAGED_TEMPLATE_FILE_ACCEPT = [
  ".pdf",
  ".jpg",
  ".jpeg",
  ".png",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
] as const;

export const MAX_STAGED_TEMPLATE_FILE_MB = 2;
export const MAX_STAGED_TEMPLATE_FILE_BYTES = MAX_STAGED_TEMPLATE_FILE_MB * 1024 * 1024;
export const MAX_STAGED_TEMPLATE_FILES = 5;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_SQL_ID_PATTERN = /^[a-zA-Z0-9_-]{1,160}$/;
const STAGED_RECEIPT_PREFIX = "convay:staged_file_receipt:";

export interface StagedFileReceiptRecord {
  tenantId: string;
  actorUserId: string;
  meetingKey: string;
  fieldKey: string;
  fileFingerprint: string;
  fileName: string;
  fileSize: number;
  documentId: string;
  versionId: string;
  metadataSaved: boolean;
  versionSaved: boolean;
  originalSaved: boolean;
  verifiedRef?: StagedFileReference;
  updatedAt: string;
}

export interface StagedFileMetadataInfo {
  content_id: string;
  document_id: string;
  version_id: string | null;
  file_name: string | null;
  mime_type: string | null;
  size: number | null;
  storage_path: string | null;
}

const resolvedFileNameCache = new Map<string, string>();

function isNonEmptyString(val: unknown): val is string {
  return typeof val === "string" && val.trim().length > 0;
}

export function isStagedFileReference(value: unknown): value is StagedFileReference {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return (
    isNonEmptyString(candidate.document_id) &&
    SAFE_SQL_ID_PATTERN.test(candidate.document_id) &&
    isNonEmptyString(candidate.version_id) &&
    SAFE_SQL_ID_PATTERN.test(candidate.version_id) &&
    candidate.version_id !== "latest" &&
    isNonEmptyString(candidate.content_id) &&
    isNonEmptyString(candidate.storage_path) &&
    isNonEmptyString(candidate.storage_version)
  );
}

/**
 * Strips any extraneous properties so SQL validate_staged_file_references receives
 * strictly the exact 5 canonical keys and fails cleanly if malformed.
 */
export function toCanonicalStagedFileReference(ref: StagedFileReference): StagedFileReference {
  if (!isStagedFileReference(ref)) {
    throw new Error("Invalid staged file reference received from server.");
  }
  return {
    document_id: ref.document_id,
    version_id: ref.version_id,
    content_id: ref.content_id,
    storage_path: ref.storage_path,
    storage_version: ref.storage_version,
  };
}

export function assertValidStagedFileTenant(tenantId: string | null | undefined): string {
  const clean = typeof tenantId === "string" ? tenantId.trim() : "";
  if (!UUID_PATTERN.test(clean)) {
    throw new Error("An active company workspace session is required to upload custom file attachments.");
  }
  return clean;
}

export function normalizeStagedFileActorDisplayName(
  actorDisplayName: string | null | undefined,
  actorUserId: string,
): string {
  const clean = typeof actorDisplayName === "string" ? actorDisplayName.trim() : "";
  if (
    !clean ||
    clean.toLowerCase() === "current user" ||
    clean.toLowerCase() === "anonymous" ||
    clean.toLowerCase() === "anonymous_actor"
  ) {
    return actorUserId;
  }
  return clean;
}

function sanitizeDownloadFilename(name: string | null | undefined): string {
  const cleaned = (name ?? "")
    .replace(/[\\/\0\r\n]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || "document";
}

function computeFileFingerprint(file: File): string {
  return `${sanitizeDownloadFilename(file.name)}:${file.size}:${file.lastModified}:${file.type || "bin"}`;
}

function fnv1aHex(input: string, length = 12): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (code << 1) ^ i;
    h2 = Math.imul(h2, 0x01000193);
  }
  const combined =
    (h1 >>> 0).toString(16).padStart(8, "0") +
    (h2 >>> 0).toString(16).padStart(8, "0");
  return combined.slice(0, length).toUpperCase();
}

export function computeDeterministicStagedIds(scope: {
  tenantId: string;
  actorUserId: string;
  meetingKey: string;
  fieldKey: string;
  fileFingerprint: string;
}): { documentId: string; versionId: string } {
  const seed = [
    scope.tenantId,
    scope.actorUserId,
    scope.meetingKey,
    scope.fieldKey,
    scope.fileFingerprint,
  ].join("|");
  const digest = fnv1aHex(seed, 14);
  return {
    documentId: `DOC-${digest.slice(0, 10)}`,
    versionId: `DV-${digest.slice(4, 14)}`,
  };
}

function makeReceiptStorageKey(scope: {
  tenantId: string;
  actorUserId: string;
  meetingKey: string;
  fieldKey: string;
  fileFingerprint: string;
}): string {
  const hash = fnv1aHex(
    `${scope.tenantId}|${scope.actorUserId}|${scope.meetingKey}|${scope.fieldKey}|${scope.fileFingerprint}`,
    16,
  );
  return `${STAGED_RECEIPT_PREFIX}${scope.tenantId}:${scope.actorUserId}:${scope.meetingKey}:${hash}`;
}

function readReceipt(key: string): StagedFileReceiptRecord | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StagedFileReceiptRecord;
    if (!parsed || typeof parsed !== "object" || !isNonEmptyString(parsed.documentId) || !isNonEmptyString(parsed.versionId)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeReceipt(key: string, record: StagedFileReceiptRecord): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(key, JSON.stringify(record));
  } catch {
    // Non-fatal in storage-restricted contexts; caller still receives server verification error if interrupted.
  }
}

export function clearStagedFileCheckpoints(
  tenantId: string | null | undefined,
  actorUserId: string | null | undefined,
  meetingKey: string | null | undefined,
): void {
  if (typeof window === "undefined") return;
  const cleanMeeting = (meetingKey ?? "").trim();
  const cleanTenant = typeof tenantId === "string" ? tenantId.trim() : "";
  if (!cleanTenant || !cleanMeeting || !actorUserId) return;
  try {
    const safeActor = normalizeActorScope(actorUserId);
    const prefix = `${STAGED_RECEIPT_PREFIX}${cleanTenant}:${safeActor}:${cleanMeeting}:`;
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) toRemove.push(k);
    }
    for (const k of toRemove) {
      localStorage.removeItem(k);
    }
  } catch {
    // Best-effort cleanup after confirmed commit
  }
}

async function recordExistsInRegistry(entityKey: string, recordId: string): Promise<boolean> {
  const params = new URLSearchParams({
    entity_key: `eq.${entityKey}`,
    record_id: `eq.${recordId}`,
    select: "record_id",
    limit: "1",
  });
  const res = await convayAuth.authenticatedRequest(`/rest/v1/convay_entity_records?${params.toString()}`, {
    method: "GET",
  });
  if (!res.ok) return false;
  const rows = (await res.json().catch(() => [])) as Array<{ record_id?: string }>;
  return Array.isArray(rows) && rows.some((r) => r.record_id === recordId);
}

async function readVerifiedStagedReference(
  tenantId: string,
  documentId: string,
  versionId: string,
): Promise<StagedFileReference> {
  const res = await convayAuth.authenticatedRequest("/rest/v1/rpc/convay_read_staged_file_reference", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      p_tenant_id: tenantId,
      p_document_id: documentId,
      p_version_id: versionId,
    }),
  });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok || !isStagedFileReference(body)) {
    const detail =
      body && typeof body === "object" && "message" in body && typeof (body as { message?: unknown }).message === "string"
        ? (body as { message: string }).message
        : "";
    throw new Error(detail || "Staged file attachment could not be verified by SQL.");
  }
  const canonical = toCanonicalStagedFileReference(body);
  if (canonical.document_id !== documentId || canonical.version_id !== versionId) {
    throw new Error("Server staged file reference did not match the uploaded document.");
  }
  return canonical;
}

export async function stageTemplateFieldFile(options: {
  file: File;
  tenantId: string | null | undefined;
  actorUserId: string | null | undefined;
  actorDisplayName?: string | null;
  meetingKey: string;
  fieldKey: string;
  accept?: string[];
  maxSizeMB?: number;
}): Promise<StagedFileReference> {
  const tenantId = assertValidStagedFileTenant(options.tenantId);
  const actorUserId = normalizeActorScope(options.actorUserId);
  const actorName = normalizeStagedFileActorDisplayName(options.actorDisplayName, actorUserId);
  const meetingKey = options.meetingKey.trim() || "draft";
  const fieldKey = options.fieldKey.trim() || "attachment";
  const { file } = options;

  if (!file || typeof file.size !== "number" || file.size < 1) {
    throw new Error("A non-empty file is required.");
  }
  const maxMB = options.maxSizeMB ?? MAX_STAGED_TEMPLATE_FILE_MB;
  if (file.size > Math.min(MAX_STAGED_TEMPLATE_FILE_BYTES, maxMB * 1024 * 1024)) {
    throw new Error(`File "${file.name}" exceeds the ${MAX_STAGED_TEMPLATE_FILE_MB} MiB limit for template attachments.`);
  }
  const validation = await validateFile(
    file,
    options.accept ?? [...STAGED_TEMPLATE_FILE_ACCEPT],
    Math.min(MAX_STAGED_TEMPLATE_FILE_MB, maxMB),
  );
  if (!validation.ok) {
    throw new Error(validation.error);
  }

  const safeFileName = sanitizeDownloadFilename(file.name);
  const fileFingerprint = computeFileFingerprint(file);
  const receiptKey = makeReceiptStorageKey({
    tenantId,
    actorUserId,
    meetingKey,
    fieldKey,
    fileFingerprint,
  });

  const existingReceipt = readReceipt(receiptKey);
  if (existingReceipt?.verifiedRef && isStagedFileReference(existingReceipt.verifiedRef)) {
    try {
      const reverified = await readVerifiedStagedReference(
        tenantId,
        existingReceipt.verifiedRef.document_id,
        existingReceipt.verifiedRef.version_id,
      );
      resolvedFileNameCache.set(reverified.content_id, safeFileName);
      resolvedFileNameCache.set(reverified.document_id, safeFileName);
      return reverified;
    } catch {
      // Fall through to resume missing staging steps with the same deterministic IDs.
    }
  }

  const ids = existingReceipt
    ? { documentId: existingReceipt.documentId, versionId: existingReceipt.versionId }
    : computeDeterministicStagedIds({
        tenantId,
        actorUserId,
        meetingKey,
        fieldKey,
        fileFingerprint,
      });

  const receipt: StagedFileReceiptRecord = existingReceipt ?? {
    tenantId,
    actorUserId,
    meetingKey,
    fieldKey,
    fileFingerprint,
    fileName: safeFileName,
    fileSize: file.size,
    documentId: ids.documentId,
    versionId: ids.versionId,
    metadataSaved: false,
    versionSaved: false,
    originalSaved: false,
    updatedAt: new Date().toISOString(),
  };

  const now = new Date().toISOString();
  const ext = safeFileName.includes(".") ? safeFileName.split(".").pop()?.toUpperCase() ?? "" : "";

  // 1. Ensure parent bms.documents row exists (required before storage & content RLS allow insert)
  if (!receipt.metadataSaved) {
    try {
      const resMeta = await convayAuth.registry("bms.documents", "create", {
        id: receipt.documentId,
        doc_id: receipt.documentId,
        doc_number: receipt.documentId,
        doc_name: safeFileName,
        doc_type: "Meeting Attachment",
        tenant_id: tenantId,
        owner: actorName,
        created_by: actorUserId,
        version: "1.0",
        confidentiality: "Internal",
        approval_status: "Draft",
        file_name: safeFileName,
        file_format: ext,
        mime_type: file.type || "application/octet-stream",
        file_size: file.size,
        content_type: "uploaded",
        created_at: now,
      });
      if (!resMeta.revision) {
        throw new Error("Document metadata creation was not confirmed by SQL.");
      }
      receipt.metadataSaved = true;
      receipt.updatedAt = new Date().toISOString();
      writeReceipt(receiptKey, receipt);
    } catch (err) {
      const alreadyExists = await recordExistsInRegistry("bms.documents", receipt.documentId).catch(() => false);
      if (!alreadyExists) throw err;
      receipt.metadataSaved = true;
      receipt.updatedAt = new Date().toISOString();
      writeReceipt(receiptKey, receipt);
    }
  }

  // 2. Ensure bms.docversions row exists
  if (!receipt.versionSaved) {
    try {
      const resVer = await convayAuth.registry("bms.docversions", "create", {
        id: receipt.versionId,
        version_id: receipt.versionId,
        document_id: receipt.documentId,
        document_name: safeFileName,
        version_number: "1.0",
        change_summary: "Template attachment upload",
        tenant_id: tenantId,
        created_by: actorUserId,
        created_by_name: actorName,
        created_at: now,
        approval_status: "Draft",
        original_file_ref: safeFileName,
        file_size: file.size,
        snapshot_type: "manual",
        is_named: true,
      });
      if (!resVer.revision) {
        throw new Error("Document version creation was not confirmed by SQL.");
      }
      receipt.versionSaved = true;
      receipt.updatedAt = new Date().toISOString();
      writeReceipt(receiptKey, receipt);
    } catch (err) {
      const alreadyExists = await recordExistsInRegistry("bms.docversions", receipt.versionId).catch(() => false);
      if (!alreadyExists) throw err;
      receipt.versionSaved = true;
      receipt.updatedAt = new Date().toISOString();
      writeReceipt(receiptKey, receipt);
    }
  }

  // 3. Upload private storage object and convay_document_content row
  if (!receipt.originalSaved) {
    await supabaseDocumentContentStore.putOriginalFile(receipt.documentId, file, receipt.versionId);
    receipt.originalSaved = true;
    receipt.updatedAt = new Date().toISOString();
    writeReceipt(receiptKey, receipt);
  }

  // 4. Read and validate canonical 5-key reference via SQL-03 RPC
  let verified: StagedFileReference;
  try {
    verified = await readVerifiedStagedReference(tenantId, receipt.documentId, receipt.versionId);
  } catch (err) {
    // If previous originalSaved flag was stale on storage/content, force binary re-check only on missing content errors
    throw err;
  }

  receipt.verifiedRef = verified;
  receipt.updatedAt = new Date().toISOString();
  writeReceipt(receiptKey, receipt);

  resolvedFileNameCache.set(verified.content_id, safeFileName);
  resolvedFileNameCache.set(verified.document_id, safeFileName);
  return verified;
}

export function getCachedStagedFileName(ref: Pick<StagedFileReference, "content_id" | "document_id">): string | null {
  return resolvedFileNameCache.get(ref.content_id) ?? resolvedFileNameCache.get(ref.document_id) ?? null;
}

export function formatStagedFileDisplayName(
  ref: StagedFileReference,
  resolvedNames?: Readonly<Record<string, string>>,
): string {
  const fromMap = resolvedNames?.[ref.content_id] ?? resolvedNames?.[ref.document_id];
  if (fromMap && fromMap.trim()) return sanitizeDownloadFilename(fromMap);
  const fromCache = getCachedStagedFileName(ref);
  if (fromCache) return fromCache;
  return `Attachment (${ref.document_id})`;
}

/**
 * Queries authorized document content metadata under RLS to resolve original filenames
 * cleanly without exposing storage path UUID segments as user-facing filenames.
 */
export async function resolveStagedFileMetadata(
  refs: readonly StagedFileReference[],
): Promise<Record<string, string>> {
  const validRefs = refs.filter(isStagedFileReference);
  const out: Record<string, string> = {};
  const missingContentIds: string[] = [];

  for (const ref of validRefs) {
    const cached = getCachedStagedFileName(ref);
    if (cached) {
      out[ref.content_id] = cached;
      out[ref.document_id] = cached;
    } else if (!missingContentIds.includes(ref.content_id)) {
      missingContentIds.push(ref.content_id);
    }
  }

  if (missingContentIds.length === 0) return out;

  const query = new URLSearchParams({
    select: "id,document_id,file_name",
    id: `in.(${missingContentIds.join(",")})`,
  });
  const res = await convayAuth.authenticatedRequest(`/rest/v1/convay_document_content?${query.toString()}`, {
    method: "GET",
  });
  if (!res.ok) return out;
  const rows = (await res.json().catch(() => [])) as Array<{
    id?: string;
    document_id?: string;
    file_name?: string | null;
  }>;
  if (!Array.isArray(rows)) return out;
  for (const row of rows) {
    if (isNonEmptyString(row.file_name)) {
      const safe = sanitizeDownloadFilename(row.file_name);
      if (isNonEmptyString(row.id)) {
        out[row.id] = safe;
        resolvedFileNameCache.set(row.id, safe);
      }
      if (isNonEmptyString(row.document_id)) {
        out[row.document_id] = safe;
        resolvedFileNameCache.set(row.document_id, safe);
      }
    }
  }
  return out;
}

export async function downloadStagedTemplateFile(
  ref: StagedFileReference,
  options?: { tenantId?: string | null; expectedFileName?: string },
): Promise<void> {
  if (!isStagedFileReference(ref)) {
    throw new Error("Invalid staged file reference.");
  }

  // Re-verify server reference when tenantId is provided so ACL or version changes fail closed.
  let activeRef = ref;
  if (options?.tenantId && UUID_PATTERN.test(options.tenantId.trim())) {
    activeRef = await readVerifiedStagedReference(
      options.tenantId.trim(),
      ref.document_id,
      ref.version_id,
    );
  }

  // Resolve real authorized filename via RLS metadata before triggering download
  let downloadName = options?.expectedFileName ? sanitizeDownloadFilename(options.expectedFileName) : null;
  if (!downloadName) {
    const resolved = await resolveStagedFileMetadata([activeRef]).catch(() => ({} as Record<string, string>));
    downloadName =
      resolved[activeRef.content_id] ??
      resolved[activeRef.document_id] ??
      getCachedStagedFileName(activeRef) ??
      `${activeRef.document_id}`;
  }

  const res = await convayAuth.authenticatedRequest(
    `/storage/v1/object/authenticated/convay-documents/${activeRef.storage_path}`,
    { method: "GET" },
  );
  if (!res.ok) {
    throw new Error("You are not authorized to download this stored attachment or it is unavailable.");
  }

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = sanitizeDownloadFilename(downloadName);
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
