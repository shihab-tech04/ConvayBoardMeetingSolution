/**
 * Authenticated Custom Template Field File Staging & Download Service.
 *
 * Implements SQL-03 staged file attachment persistence:
 * - Validates authenticated actor identity and explicit active tenant UUID (never spoofs "Current User")
 * - Enforces file size (1..2,097,152 bytes / 2 MiB) and magic-byte validation via documentFileValidation
 * - Computes SHA-256 of actual file bytes (crypto.subtle with pure-TS fallback) so identical-metadata
 *   files with different bytes never collide
 * - Generates collision-resistant SHA-256 child IDs scoped to verified (tenantId, actorUserId, meetingKey, fieldKey, fingerprint)
 *   and refuses shared fallback keys ("draft", "meeting", "attachment")
 * - Preserves confidentiality (defaults uncommitted drafts to "Private"; never downgrades Private -> Internal)
 * - Deduplicates concurrent uploads per receipt scope, reconciles stale storage checkpoints cleanly,
 *   and suspends non-atomic client deletion until a server-verified atomic cleanup RPC is installed
 * - Verifies all 5 canonical keys against SQL-03 RPC convay_read_staged_file_reference on upload & download
 * - Resolves display filenames strictly from RLS-scoped convay_document_content under scoped session cache
 */
import * as convayAuthModule from "../supabase/convayAuth";
import { supabaseDocumentContentStore } from "../repositories/supabaseDocumentContentStore";
import { validateFile } from "../../utils/documentFileValidation";
import { normalizeActorScope } from "./submissionIntentRecovery";

const { convayAuth } = convayAuthModule;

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

const ALLOWED_CONFIDENTIALITY = new Set([
  "Public",
  "Internal",
  "Private",
  "Confidential",
  "Restricted",
  "Strictly Confidential",
]);
const RESERVED_GENERIC_SCOPE_KEYS = new Set(["draft", "meeting", "attachment"]);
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

export interface StagedFileCacheScope {
  tenantId?: string | null;
  actorUserId?: string | null;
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
const inFlightStaging = new Map<string, Promise<StagedFileReference>>();

function currentAuthEpoch(): number {
  try {
    const getter = (convayAuthModule as { getAuthSessionEpoch?: () => number }).getAuthSessionEpoch;
    return typeof getter === "function" ? getter() : 0;
  } catch {
    return 0;
  }
}

try {
  const subscribeAuth = (
    convayAuthModule as { subscribeAuthSessionChange?: (cb: () => void) => () => void }
  ).subscribeAuthSessionChange;
  if (typeof subscribeAuth === "function") {
    subscribeAuth(() => {
      resolvedFileNameCache.clear();
    });
  }
} catch {
  // Partial test mocks of convayAuth may omit optional session-epoch hooks
}

export function clearStagedFileNameCache(): void {
  resolvedFileNameCache.clear();
}

function makeFileNameCacheKey(
  id: string,
  scope?: StagedFileCacheScope,
): string {
  const epoch = currentAuthEpoch();
  const tenantPart =
    typeof scope?.tenantId === "string" && UUID_PATTERN.test(scope.tenantId.trim())
      ? scope.tenantId.trim().toLowerCase()
      : "_";
  const actorPart =
    typeof scope?.actorUserId === "string" && scope.actorUserId.trim()
      ? scope.actorUserId.trim().toLowerCase()
      : "_";
  return `${epoch}:${tenantPart}:${actorPart}:${id}`;
}

function setCachedFileNames(
  ref: Pick<StagedFileReference, "content_id" | "document_id">,
  fileName: string,
  scope?: StagedFileCacheScope,
): void {
  const safe = sanitizeDownloadFilename(fileName);
  resolvedFileNameCache.set(makeFileNameCacheKey(ref.content_id, scope), safe);
  resolvedFileNameCache.set(makeFileNameCacheKey(ref.document_id, scope), safe);
}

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

export function stagedFileReferencesMatch(
  a: Pick<StagedFileReference, "document_id" | "version_id" | "content_id" | "storage_path" | "storage_version">,
  b: Pick<StagedFileReference, "document_id" | "version_id" | "content_id" | "storage_path" | "storage_version">,
): boolean {
  return (
    a.document_id === b.document_id &&
    a.version_id === b.version_id &&
    a.content_id === b.content_id &&
    a.storage_path === b.storage_path &&
    a.storage_version === b.storage_version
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
    throw new Error("An active company workspace session is required for custom file attachments.");
  }
  return clean;
}

export function assertValidStagedFileScopeKey(
  value: string | null | undefined,
  kind: "meeting" | "field",
): string {
  const clean = typeof value === "string" ? value.trim() : "";
  if (!clean || RESERVED_GENERIC_SCOPE_KEYS.has(clean.toLowerCase())) {
    throw new Error(
      kind === "meeting"
        ? "A scoped meeting identifier is required before staging attachments."
        : "A valid template field key is required before staging attachments.",
    );
  }
  return clean;
}

export function resolveStagedFileConfidentiality(raw?: string | null): string {
  const clean = typeof raw === "string" ? raw.trim() : "";
  if (!clean) return "Private";
  if (!ALLOWED_CONFIDENTIALITY.has(clean)) {
    throw new Error("Invalid confidentiality classification for staged file attachment.");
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

// Pure-TS SHA-256 fallback for environments where crypto.subtle is unavailable (e.g. non-secure test contexts)
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256HexSync(data: Uint8Array): string {
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  const bitLen = data.length * 8;
  const withOneLen = data.length + 1;
  const padLen = withOneLen % 64 <= 56 ? 56 - (withOneLen % 64) : 120 - (withOneLen % 64);
  const padded = new Uint8Array(withOneLen + padLen + 8);
  padded.set(data, 0);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padded.length - 4, bitLen >>> 0, false);

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h[0], b = h[1], c = h[2], d = h[3];
    let e = h[4], f = h[5], g = h[6], hh = h[7];
    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (hh + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }
  return Array.from(h)
    .map((word) => word.toString(16).padStart(8, "0"))
    .join("");
}

async function readFileBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === "function") {
    return new Uint8Array(await file.arrayBuffer());
  }
  if (typeof FileReader !== "undefined") {
    const buf = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error ?? new Error("Unable to read file bytes."));
      reader.readAsArrayBuffer(file);
    });
    return new Uint8Array(buf);
  }
  return new Uint8Array(await new Response(file).arrayBuffer());
}

export async function computeFileContentSha256(file: File): Promise<string> {
  const bytes = await readFileBytes(file);
  if (typeof globalThis.crypto?.subtle?.digest === "function") {
    try {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const digest = await globalThis.crypto.subtle.digest("SHA-256", copy.buffer);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    } catch {
      // Fall back to deterministic pure-TS SHA-256 if WebCrypto throws
    }
  }
  return sha256HexSync(bytes);
}

export async function computeFileFingerprint(file: File): Promise<string> {
  const sha256 = await computeFileContentSha256(file);
  return `${sanitizeDownloadFilename(file.name)}:${file.size}:${file.lastModified}:${file.type || "bin"}:sha256-${sha256}`;
}

function utf8Sha256Hex(input: string): string {
  return sha256HexSync(new TextEncoder().encode(input));
}

export function computeDeterministicStagedIds(scope: {
  tenantId: string;
  actorUserId: string;
  meetingKey: string;
  fieldKey: string;
  fileFingerprint: string;
}): { documentId: string; versionId: string } {
  const validTenant = assertValidStagedFileTenant(scope.tenantId);
  const validActor = normalizeActorScope(scope.actorUserId);
  const validMeeting = assertValidStagedFileScopeKey(scope.meetingKey, "meeting");
  const validField = assertValidStagedFileScopeKey(scope.fieldKey, "field");
  const validFingerprint = isNonEmptyString(scope.fileFingerprint) ? scope.fileFingerprint.trim() : "";
  if (!validFingerprint) {
    throw new Error("A file fingerprint is required to allocate staged attachment IDs.");
  }
  const baseSeed = [validTenant, validActor, validMeeting, validField, validFingerprint].join("|");
  const docDigest = utf8Sha256Hex(`doc:${baseSeed}`).slice(0, 32).toUpperCase();
  const verDigest = utf8Sha256Hex(`ver:${baseSeed}`).slice(0, 32).toUpperCase();
  return {
    documentId: `DOC-${docDigest}`,
    versionId: `DV-${verDigest}`,
  };
}

function makeReceiptStorageKey(scope: {
  tenantId: string;
  actorUserId: string;
  meetingKey: string;
  fieldKey: string;
  fileFingerprint: string;
}): string {
  const hash = utf8Sha256Hex(
    `receipt:${scope.tenantId}|${scope.actorUserId}|${scope.meetingKey}|${scope.fieldKey}|${scope.fileFingerprint}`,
  ).slice(0, 32);
  return `${STAGED_RECEIPT_PREFIX}${scope.tenantId}:${scope.actorUserId}:${scope.meetingKey}:${hash}`;
}

export function computeStagedReceiptStorageKey(scope: {
  tenantId: string;
  actorUserId: string;
  meetingKey: string;
  fieldKey: string;
  fileFingerprint: string;
}): string {
  return makeReceiptStorageKey({
    ...scope,
    tenantId: assertValidStagedFileTenant(scope.tenantId),
    actorUserId: normalizeActorScope(scope.actorUserId),
    meetingKey: assertValidStagedFileScopeKey(scope.meetingKey, "meeting"),
    fieldKey: assertValidStagedFileScopeKey(scope.fieldKey, "field"),
  });
}

function readReceipt(
  key: string,
  expectedScope: {
    tenantId: string;
    actorUserId: string;
    meetingKey: string;
    fieldKey: string;
    fileFingerprint: string;
    fileName: string;
    fileSize: number;
    documentId: string;
    versionId: string;
  },
): StagedFileReceiptRecord | null {
  if (typeof window === "undefined") return null;
  const expectedContentId = `file:${expectedScope.documentId}:${expectedScope.versionId}`;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StagedFileReceiptRecord;
    const validVerifiedRef =
      parsed.verifiedRef === undefined ||
      (isStagedFileReference(parsed.verifiedRef) &&
        parsed.verifiedRef.document_id === expectedScope.documentId &&
        parsed.verifiedRef.version_id === expectedScope.versionId &&
        parsed.verifiedRef.content_id === expectedContentId);
    if (
      !parsed ||
      typeof parsed !== "object" ||
      parsed.documentId !== expectedScope.documentId ||
      parsed.versionId !== expectedScope.versionId ||
      parsed.tenantId !== expectedScope.tenantId ||
      parsed.actorUserId !== expectedScope.actorUserId ||
      parsed.meetingKey !== expectedScope.meetingKey ||
      parsed.fieldKey !== expectedScope.fieldKey ||
      parsed.fileFingerprint !== expectedScope.fileFingerprint ||
      parsed.fileName !== expectedScope.fileName ||
      parsed.fileSize !== expectedScope.fileSize ||
      typeof parsed.metadataSaved !== "boolean" ||
      typeof parsed.versionSaved !== "boolean" ||
      typeof parsed.originalSaved !== "boolean" ||
      !validVerifiedRef
    ) {
      try {
        localStorage.removeItem(key);
      } catch {
        // Non-fatal in storage-restricted contexts
      }
      return null;
    }
    if (parsed.originalSaved && parsed.verifiedRef === undefined) {
      parsed.originalSaved = false;
    }
    return parsed;
  } catch {
    try {
      localStorage.removeItem(key);
    } catch {
      // Non-fatal in storage-restricted contexts
    }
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

function isMissingStoredContentError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err ?? "")).toLowerCase();
  return (
    msg.includes("document content unavailable") ||
    msg.includes("private stored object unavailable") ||
    msg.includes("stored file metadata or size invalid")
  );
}

function extractErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  return fallback;
}

type RegistryLookupStatus = "present" | "absent";

class RegistryRecordMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RegistryRecordMismatchError";
  }
}

async function recordExistsInRegistry(scope: {
  entityKey: "bms.documents" | "bms.docversions";
  recordId: string;
  tenantId: string;
  actorUserId: string;
  documentId: string;
  versionId?: string;
  fileName: string;
  fileSize: number;
}): Promise<RegistryLookupStatus> {
  const params = new URLSearchParams({
    entity_key: `eq.${scope.entityKey}`,
    record_id: `eq.${scope.recordId}`,
    tenant_id: `eq.${scope.tenantId}`,
    select: "record_id,tenant_id,created_by,payload",
    limit: "1",
  });
  let res: Response;
  try {
    res = await convayAuth.authenticatedRequest(`/rest/v1/convay_entity_records?${params.toString()}`, {
      method: "GET",
    });
  } catch (err) {
    throw new Error(extractErrorMessage(err, `Unable to verify ${scope.entityKey} record in SQL.`));
  }
  if (!res.ok) {
    const errBody = (await res.json().catch(() => null)) as { message?: unknown } | null;
    const detail = errBody && typeof errBody.message === "string" ? errBody.message.trim() : "";
    throw new Error(detail || `Unable to verify ${scope.entityKey} record (${res.status}).`);
  }
  const rows = (await res.json().catch(() => null)) as Array<{
    record_id?: string;
    tenant_id?: string | null;
    created_by?: string | null;
    payload?: Record<string, unknown>;
  }> | null;
  if (!Array.isArray(rows)) {
    throw new Error(`Unexpected ${scope.entityKey} verification response from SQL.`);
  }
  if (rows.length === 0) {
    return "absent";
  }
  const matched = rows.some((r) => {
    if (!r || r.record_id !== scope.recordId) return false;
    if (!isNonEmptyString(r.tenant_id) || r.tenant_id.trim().toLowerCase() !== scope.tenantId.toLowerCase()) {
      return false;
    }
    if (!isNonEmptyString(r.created_by) || r.created_by.trim() !== scope.actorUserId) {
      return false;
    }
    const payload = r.payload;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return false;
    }
    if (scope.entityKey === "bms.documents") {
      return (
        payload.doc_id === scope.documentId &&
        payload.doc_name === scope.fileName &&
        payload.file_size !== undefined &&
        payload.file_size !== null &&
        Number.isSafeInteger(Number(payload.file_size)) &&
        Number(payload.file_size) === scope.fileSize
      );
    }
    return (
      isNonEmptyString(scope.versionId) &&
      payload.version_id === scope.versionId &&
      payload.document_id === scope.documentId &&
      payload.original_file_ref === scope.fileName &&
      payload.file_size !== undefined &&
      payload.file_size !== null &&
      Number.isSafeInteger(Number(payload.file_size)) &&
      Number(payload.file_size) === scope.fileSize
    );
  });
  if (!matched) {
    throw new RegistryRecordMismatchError(
      `Existing ${scope.entityKey} metadata does not match the staged attachment scope.`,
    );
  }
  return "present";
}

async function checkExistingContentBeforeUpload(scope: {
  documentId: string;
  versionId: string;
  fileName: string;
  fileSize: number;
}): Promise<"present" | "absent"> {
  const expectedContentId = `file:${scope.documentId}:${scope.versionId}`;
  const query = new URLSearchParams({
    select: "id,document_id,version_id,content_type,storage_path,file_name,size",
    id: `eq.${expectedContentId}`,
    limit: "1",
  });
  let res: Response;
  try {
    res = await convayAuth.authenticatedRequest(`/rest/v1/convay_document_content?${query.toString()}`, {
      method: "GET",
    });
  } catch (err) {
    throw new Error(extractErrorMessage(err, "Unable to verify stored file content state before upload."));
  }
  if (!res.ok) {
    const errBody = (await res.json().catch(() => null)) as { message?: unknown } | null;
    const detail = errBody && typeof errBody.message === "string" ? errBody.message.trim() : "";
    throw new Error(detail || `Unable to verify stored file content state (${res.status}).`);
  }
  const rows = (await res.json().catch(() => null)) as Array<{
    id?: string;
    document_id?: string;
    version_id?: string | null;
    content_type?: string | null;
    storage_path?: string | null;
    file_name?: string | null;
    size?: number | string | null;
  }> | null;
  if (!Array.isArray(rows)) {
    throw new Error("Unexpected stored file content response from SQL.");
  }
  if (rows.length === 0) {
    return "absent";
  }
  const row = rows[0];
  const rowSize = row?.size === null || row?.size === undefined ? NaN : Number(row.size);
  const rowFileName = isNonEmptyString(row?.file_name) ? sanitizeDownloadFilename(row.file_name) : "";
  const matchesIntent =
    Boolean(row) &&
    row.id === expectedContentId &&
    row.document_id === scope.documentId &&
    row.version_id === scope.versionId &&
    row.content_type === "original_file" &&
    isNonEmptyString(row.storage_path) &&
    rowFileName === scope.fileName &&
    Number.isSafeInteger(rowSize) &&
    rowSize === scope.fileSize;
  if (!matchesIntent) {
    throw new Error(
      "Existing pinned file content does not match the attachment metadata. Refresh and re-upload.",
    );
  }
  return "present";
}

async function readVerifiedStagedReference(
  tenantId: string,
  documentId: string,
  versionId: string,
  pinnedRef?: StagedFileReference,
): Promise<StagedFileReference> {
  const validTenant = assertValidStagedFileTenant(tenantId);
  let res: Response;
  try {
    res = await convayAuth.authenticatedRequest("/rest/v1/rpc/convay_read_staged_file_reference", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        p_tenant_id: validTenant,
        p_document_id: documentId,
        p_version_id: versionId,
      }),
    });
  } catch (err) {
    throw new Error(extractErrorMessage(err, "Staged file attachment could not be verified by SQL."));
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok || !isStagedFileReference(body)) {
    const detail =
      body && typeof body === "object" && "message" in body && typeof (body as { message?: unknown }).message === "string"
        ? (body as { message: string }).message
        : "";
    throw new Error(detail || "Staged file attachment could not be verified by SQL.");
  }
  const canonical = toCanonicalStagedFileReference(body);
  if (
    canonical.document_id !== documentId ||
    canonical.version_id !== versionId ||
    canonical.content_id !== `file:${documentId}:${versionId}`
  ) {
    throw new Error("Server staged file reference did not match the requested document.");
  }
  if (pinnedRef && !stagedFileReferencesMatch(canonical, pinnedRef)) {
    throw new Error(
      "Pinned staged file reference no longer matches server storage state. Refresh or re-upload before downloading.",
    );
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
  confidentiality?: string;
  accept?: string[];
  maxSizeMB?: number;
}): Promise<StagedFileReference> {
  const tenantId = assertValidStagedFileTenant(options.tenantId);
  const actorUserId = normalizeActorScope(options.actorUserId);
  const actorName = normalizeStagedFileActorDisplayName(options.actorDisplayName, actorUserId);
  const meetingKey = assertValidStagedFileScopeKey(options.meetingKey, "meeting");
  const fieldKey = assertValidStagedFileScopeKey(options.fieldKey, "field");
  const confidentiality = resolveStagedFileConfidentiality(options.confidentiality);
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
  const fileFingerprint = await computeFileFingerprint(file);
  const expectedIds = computeDeterministicStagedIds({
    tenantId,
    actorUserId,
    meetingKey,
    fieldKey,
    fileFingerprint,
  });
  const receiptKey = makeReceiptStorageKey({
    tenantId,
    actorUserId,
    meetingKey,
    fieldKey,
    fileFingerprint,
  });

  const existingInFlight = inFlightStaging.get(receiptKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const runStaging = async (): Promise<StagedFileReference> => {
    const existingReceipt = readReceipt(receiptKey, {
      tenantId,
      actorUserId,
      meetingKey,
      fieldKey,
      fileFingerprint,
      fileName: safeFileName,
      fileSize: file.size,
      documentId: expectedIds.documentId,
      versionId: expectedIds.versionId,
    });
    if (existingReceipt?.verifiedRef && isStagedFileReference(existingReceipt.verifiedRef)) {
      try {
        const reverified = await readVerifiedStagedReference(
          tenantId,
          expectedIds.documentId,
          expectedIds.versionId,
          existingReceipt.verifiedRef,
        );
        setCachedFileNames(reverified, safeFileName, { tenantId, actorUserId });
        return reverified;
      } catch (err) {
        // Reconcile only missing/invalid stored content; ACL denials or 5-key version mismatches fail closed.
        if (!isMissingStoredContentError(err)) {
          throw err;
        }
        existingReceipt.originalSaved = false;
        existingReceipt.verifiedRef = undefined;
        existingReceipt.updatedAt = new Date().toISOString();
        writeReceipt(receiptKey, existingReceipt);
      }
    }

    const ids = expectedIds;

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

    const ensureMetadataRow = async () => {
      if (receipt.metadataSaved) return;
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
          confidentiality,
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
        let lookupStatus: RegistryLookupStatus;
        try {
          lookupStatus = await recordExistsInRegistry({
            entityKey: "bms.documents",
            recordId: receipt.documentId,
            tenantId,
            actorUserId,
            documentId: receipt.documentId,
            fileName: safeFileName,
            fileSize: file.size,
          });
        } catch (lookupErr) {
          if (lookupErr instanceof RegistryRecordMismatchError) {
            throw err;
          }
          throw lookupErr;
        }
        if (lookupStatus !== "present") throw err;
        receipt.metadataSaved = true;
        receipt.updatedAt = new Date().toISOString();
        writeReceipt(receiptKey, receipt);
      }
    };

    const ensureVersionRow = async () => {
      if (receipt.versionSaved) return;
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
        let lookupStatus: RegistryLookupStatus;
        try {
          lookupStatus = await recordExistsInRegistry({
            entityKey: "bms.docversions",
            recordId: receipt.versionId,
            tenantId,
            actorUserId,
            documentId: receipt.documentId,
            versionId: receipt.versionId,
            fileName: safeFileName,
            fileSize: file.size,
          });
        } catch (lookupErr) {
          if (lookupErr instanceof RegistryRecordMismatchError) {
            throw err;
          }
          throw lookupErr;
        }
        if (lookupStatus !== "present") throw err;
        receipt.versionSaved = true;
        receipt.updatedAt = new Date().toISOString();
        writeReceipt(receiptKey, receipt);
      }
    };

    const hadResumedMetaFlags = Boolean(
      existingReceipt && (existingReceipt.metadataSaved || existingReceipt.versionSaved),
    );

    // 1. Ensure parent bms.documents row exists (required before storage & content RLS allow insert)
    await ensureMetadataRow();

    // 2. Ensure bms.docversions row exists
    await ensureVersionRow();

    // 3. Verify existing content state before uploading on resumed attempts, then upload private storage + content row
    if (!receipt.originalSaved) {
      let contentAlreadyCommitted = false;
      if (hadResumedMetaFlags) {
        const existingContent = await checkExistingContentBeforeUpload({
          documentId: receipt.documentId,
          versionId: receipt.versionId,
          fileName: safeFileName,
          fileSize: file.size,
        });
        contentAlreadyCommitted = existingContent === "present";
      }

      if (!contentAlreadyCommitted) {
        try {
          await supabaseDocumentContentStore.putOriginalFile(receipt.documentId, file, receipt.versionId);
        } catch (uploadErr) {
          const msg = extractErrorMessage(uploadErr, "").toLowerCase();
          const maybeStaleParent =
            hadResumedMetaFlags &&
            (msg.includes("row-level security") ||
              msg.includes("violates") ||
              msg.includes("foreign key") ||
              msg.includes("not found") ||
              msg.includes("permission") ||
              msg.includes("403") ||
              msg.includes("404"));
          if (!maybeStaleParent) throw uploadErr;

          // Only treat SQL 200 empty array ("absent") as confirmed absence; ACL/network failures throw cleanly.
          const [docStatus, verStatus] = await Promise.all([
            recordExistsInRegistry({
              entityKey: "bms.documents",
              recordId: receipt.documentId,
              tenantId,
              actorUserId,
              documentId: receipt.documentId,
              fileName: safeFileName,
              fileSize: file.size,
            }),
            recordExistsInRegistry({
              entityKey: "bms.docversions",
              recordId: receipt.versionId,
              tenantId,
              actorUserId,
              documentId: receipt.documentId,
              versionId: receipt.versionId,
              fileName: safeFileName,
              fileSize: file.size,
            }),
          ]);
          if (docStatus === "present" && verStatus === "present") throw uploadErr;

          if (docStatus === "absent") receipt.metadataSaved = false;
          if (verStatus === "absent") receipt.versionSaved = false;
          receipt.updatedAt = new Date().toISOString();
          writeReceipt(receiptKey, receipt);

          await ensureMetadataRow();
          await ensureVersionRow();
          await supabaseDocumentContentStore.putOriginalFile(receipt.documentId, file, receipt.versionId);
        }
      }
      receipt.originalSaved = true;
      receipt.updatedAt = new Date().toISOString();
      writeReceipt(receiptKey, receipt);
    }

    // 4. Read and validate canonical 5-key reference via SQL-03 RPC (with single reconciliation retry if content was missing)
    let verified: StagedFileReference;
    try {
      verified = await readVerifiedStagedReference(tenantId, receipt.documentId, receipt.versionId);
    } catch (err) {
      if (!isMissingStoredContentError(err)) {
        throw err;
      }
      receipt.originalSaved = false;
      receipt.verifiedRef = undefined;
      receipt.updatedAt = new Date().toISOString();
      writeReceipt(receiptKey, receipt);

      await supabaseDocumentContentStore.putOriginalFile(receipt.documentId, file, receipt.versionId);
      receipt.originalSaved = true;
      receipt.updatedAt = new Date().toISOString();
      writeReceipt(receiptKey, receipt);

      verified = await readVerifiedStagedReference(tenantId, receipt.documentId, receipt.versionId);
    }

    receipt.verifiedRef = verified;
    receipt.updatedAt = new Date().toISOString();
    writeReceipt(receiptKey, receipt);

    setCachedFileNames(verified, safeFileName, { tenantId, actorUserId });
    return verified;
  };

  const promise = runStaging().finally(() => {
    if (inFlightStaging.get(receiptKey) === promise) {
      inFlightStaging.delete(receiptKey);
    }
  });
  inFlightStaging.set(receiptKey, promise);
  return promise;
}

/**
 * Client-side non-atomic cleanup is intentionally suspended (fail-closed) until the
 * server-verified atomic staged-file cleanup RPC is installed.
 *
 * Client-side read-then-delete (`deleteByDocument` + sequential registry deletes) cannot
 * safely guard against concurrent draft/meeting commits or multi-version deletions.
 */
export async function removeUncommittedStagedFile(options: {
  ref: StagedFileReference;
  tenantId: string | null | undefined;
  actorUserId: string | null | undefined;
}): Promise<boolean> {
  void options;
  return false;
}

export function getCachedStagedFileName(
  ref: Pick<StagedFileReference, "content_id" | "document_id">,
  scope?: StagedFileCacheScope,
): string | null {
  return (
    resolvedFileNameCache.get(makeFileNameCacheKey(ref.content_id, scope)) ??
    resolvedFileNameCache.get(makeFileNameCacheKey(ref.document_id, scope)) ??
    null
  );
}

export function formatStagedFileDisplayName(
  ref: StagedFileReference,
  resolvedNames?: Readonly<Record<string, string>>,
  scope?: StagedFileCacheScope,
): string {
  const fromMap = resolvedNames?.[ref.content_id] ?? resolvedNames?.[ref.document_id];
  if (fromMap && fromMap.trim()) return sanitizeDownloadFilename(fromMap);
  const fromCache = getCachedStagedFileName(ref, scope);
  if (fromCache) return fromCache;
  return `Attachment (${ref.document_id})`;
}

/**
 * Queries authorized document content metadata under RLS to resolve original filenames
 * cleanly without exposing storage path UUID segments as user-facing filenames.
 */
export async function resolveStagedFileMetadata(
  refs: readonly StagedFileReference[],
  scope?: StagedFileCacheScope,
): Promise<Record<string, string>> {
  const validRefs = refs.filter(isStagedFileReference);
  const refByContentId = new Map(validRefs.map((r) => [r.content_id, r]));
  const out: Record<string, string> = {};
  const missingContentIds: string[] = [];

  for (const ref of validRefs) {
    const cached = getCachedStagedFileName(ref, scope);
    if (cached) {
      out[ref.content_id] = cached;
      out[ref.document_id] = cached;
    } else if (!missingContentIds.includes(ref.content_id)) {
      missingContentIds.push(ref.content_id);
    }
  }

  if (missingContentIds.length === 0) return out;

  const query = new URLSearchParams({
    select: "id,document_id,version_id,storage_path,file_name",
    id: `in.(${missingContentIds.join(",")})`,
  });
  let res: Response;
  try {
    res = await convayAuth.authenticatedRequest(`/rest/v1/convay_document_content?${query.toString()}`, {
      method: "GET",
    });
  } catch {
    return out;
  }
  if (!res.ok) return out;
  const rows = (await res.json().catch(() => [])) as Array<{
    id?: string;
    document_id?: string;
    version_id?: string | null;
    storage_path?: string | null;
    file_name?: string | null;
  }>;
  if (!Array.isArray(rows)) return out;
  for (const row of rows) {
    if (!isNonEmptyString(row.id) || !isNonEmptyString(row.file_name)) continue;
    const expectedRef = refByContentId.get(row.id);
    if (!expectedRef) continue;
    if (isNonEmptyString(row.document_id) && row.document_id !== expectedRef.document_id) continue;
    if (isNonEmptyString(row.version_id) && row.version_id !== expectedRef.version_id) continue;
    if (isNonEmptyString(row.storage_path) && row.storage_path !== expectedRef.storage_path) continue;
    const safe = sanitizeDownloadFilename(row.file_name);
    out[row.id] = safe;
    out[expectedRef.document_id] = safe;
    setCachedFileNames(expectedRef, safe, scope);
  }
  return out;
}

export async function downloadStagedTemplateFile(
  ref: StagedFileReference,
  options?: { tenantId?: string | null; actorUserId?: string | null },
): Promise<void> {
  if (!isStagedFileReference(ref)) {
    throw new Error("Invalid staged file reference.");
  }

  // Always fail closed unless an active company tenant UUID is present and SQL verifies all 5 pinned keys
  const tenantId = assertValidStagedFileTenant(options?.tenantId);
  const scope: StagedFileCacheScope = {
    tenantId,
    actorUserId: options?.actorUserId ?? null,
  };
  const activeRef = await readVerifiedStagedReference(
    tenantId,
    ref.document_id,
    ref.version_id,
    ref,
  );

  // Resolve authoritative filename via RLS metadata only (ignore any untrusted caller strings)
  const resolved = await resolveStagedFileMetadata([activeRef], scope).catch(
    () => ({} as Record<string, string>),
  );
  const downloadName =
    resolved[activeRef.content_id] ??
    resolved[activeRef.document_id] ??
    getCachedStagedFileName(activeRef, scope) ??
    activeRef.document_id;

  let res: Response;
  try {
    res = await convayAuth.authenticatedRequest(
      `/storage/v1/object/authenticated/convay-documents/${activeRef.storage_path}`,
      { method: "GET" },
    );
  } catch (err) {
    throw new Error(
      extractErrorMessage(
        err,
        "You are not authorized to download this stored attachment or it is unavailable.",
      ),
    );
  }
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
