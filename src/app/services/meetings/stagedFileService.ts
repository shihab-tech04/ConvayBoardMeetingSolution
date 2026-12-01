import { convayAuth } from "../supabase/convayAuth";
import { supabaseDocumentContentStore } from "../repositories/supabaseDocumentContentStore";

export interface StagedFileReference {
  document_id: string;
  version_id: string;
  content_id: string;
  storage_path: string;
  storage_version: string;
}

export function isStagedFileReference(value: unknown): value is StagedFileReference {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as StagedFileReference).document_id === "string" &&
    typeof (value as StagedFileReference).version_id === "string" &&
    typeof (value as StagedFileReference).content_id === "string" &&
    typeof (value as StagedFileReference).storage_path === "string" &&
    typeof (value as StagedFileReference).storage_version === "string"
  );
}

export async function stageTemplateFieldFile(options: {
  file: File;
  tenantId: string;
  documentId?: string;
  versionId?: string;
}): Promise<StagedFileReference> {
  const { file, tenantId } = options;
  if (!file || file.size === 0) {
    throw new Error("A non-empty file is required.");
  }
  if (file.size > 2 * 1024 * 1024) {
    throw new Error("File size cannot exceed 2 MiB for staged template attachments.");
  }
  if (!tenantId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId)) {
    throw new Error("An active tenant UUID is required to stage file references.");
  }

  const documentId = options.documentId?.trim() || `DOC-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const versionId = options.versionId?.trim() || `DV-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  // 1. Create document metadata record in bms.documents
  const now = new Date().toISOString();
  const resMeta = await convayAuth.registry("bms.documents", "create", {
    id: documentId,
    doc_id: documentId,
    doc_number: documentId,
    doc_name: file.name,
    doc_type: "Supplemental File",
    tenant_id: tenantId,
    owner: "Current User",
    version: "1.0",
    confidentiality: "Private",
    approval_status: "Draft",
    file_name: file.name,
    file_format: file.name.split(".").pop()?.toUpperCase() ?? "",
    mime_type: file.type || "application/octet-stream",
    file_size: file.size,
    content_type: "uploaded",
    created_at: now,
  });
  if (!resMeta.revision) {
    throw new Error("Document metadata creation was not confirmed by SQL.");
  }

  // 2. Create document version record in bms.docversions
  const resVer = await convayAuth.registry("bms.docversions", "create", {
    id: versionId,
    version_id: versionId,
    document_id: documentId,
    document_name: file.name,
    version_number: "1.0",
    change_summary: "Initial staged file upload",
    tenant_id: tenantId,
    created_by: "Current User",
    created_at: now,
    approval_status: "Draft",
    original_file_ref: file.name,
    file_size: file.size,
    snapshot_type: "manual",
    is_named: true,
  });
  if (!resVer.revision) {
    throw new Error("Document version creation was not confirmed by SQL.");
  }

  // 3. Upload binary + content record via supabaseDocumentContentStore
  await supabaseDocumentContentStore.putOriginalFile(documentId, file, versionId);

  // 4. Verify via authoritative SQL03 RPC convay_read_staged_file_reference
  const rpcRes = await convayAuth.authenticatedRequest("/rest/v1/rpc/convay_read_staged_file_reference", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      p_tenant_id: tenantId,
      p_document_id: documentId,
      p_version_id: versionId,
    }),
  });
  const data: unknown = await rpcRes.json().catch(() => null);
  if (!rpcRes.ok || !isStagedFileReference(data)) {
    throw new Error("Staged file reference could not be verified by SQL.");
  }

  return data;
}

export async function downloadStagedTemplateFile(ref: StagedFileReference): Promise<void> {
  if (!isStagedFileReference(ref)) {
    throw new Error("Invalid staged file reference.");
  }
  const res = await convayAuth.authenticatedRequest(
    `/storage/v1/object/authenticated/convay-documents/${ref.storage_path}`,
  );
  if (!res.ok) {
    throw new Error("Could not download the stored file from private storage.");
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = ref.storage_path.split("/").pop() || "document";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
