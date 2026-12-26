import type { BoardDocument, DocumentVersion } from "../../data/boardMeetingData";

type Doc = Pick<BoardDocument, "id" | "doc_id" | "version" | "current_version_id" | "content_type">;
type Version = Pick<DocumentVersion, "id" | "version_id" | "document_id" | "version_number">;
// Studio can resolve a single authorized tenant for an administrator who has
// no directory tenant hint. Use the authenticated RPC envelope for library scope.
export function resolveAgendaLibraryTenant(serverTenant: unknown, hint?: string | null): string | null {
  if (typeof serverTenant !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(serverTenant)) return null;
  if (hint && hint.toLowerCase() !== serverTenant.toLowerCase()) return null;
  return serverTenant.toLowerCase();
}
export function agendaLibraryTenantMatches(rowTenant: unknown, expected: string | null): boolean {
  return typeof rowTenant === "string" && !!expected && rowTenant.toLowerCase() === expected.toLowerCase();
}
/** Display a version number without exposing an opaque document identifier. */
export function formatAgendaDocumentVersion(value: unknown): string {
  if (typeof value !== "string") return "";
  const number = value.trim().replace(/^v/i, "");
  return /^\d+(?:\.\d+)*$/.test(number) ? `v${number}` : "";
}
const owns = (doc: Doc, version: Version) => version.document_id === doc.id || version.document_id === doc.doc_id;
export function resolvePinnedAgendaPreview<T extends Version>(doc: Doc, versionId: string, versions: readonly T[]): T | undefined {
  if (!versionId.trim()) return undefined;
  const matches = versions.filter(v => owns(doc,v) && (v.id === versionId || v.version_id === versionId));
  return matches.length === 1 && !!matches[0].version_number.trim() ? matches[0] : undefined;
}
export function resolveAgendaAttachmentVersion<D extends Doc, V extends Version>(docId: string, docs: readonly D[], versions: readonly V[]) {
  const matches = docs.filter(d => d.id === docId || d.doc_id === docId);
  if (matches.length !== 1) throw new Error("Document is unavailable or ambiguous. Refresh the library.");
  const document = matches[0];
  const current = document.current_version_id
    ? resolvePinnedAgendaPreview(document, document.current_version_id, versions)
    : (() => {
        const candidates = versions.filter(v => owns(document,v) && v.version_number === document.version);
        return candidates.length === 1 ? candidates[0] : undefined;
      })();
  if (!current || !current.version_number.trim() || current.version_number !== document.version ||
      !(current.version_id || current.id).trim()) {
    throw new Error("The current document version is unavailable or ambiguous. Refresh the library.");
  }
  return {document, versionId: current.version_id || current.id};
}

/** Retain legacy library linking only if there is a unique document and no
 * authoritative current pointer or ambiguous version. Never use this fallback
 * on a failed network/storage read, a missing document or a conflicting pin. */
export function legacyAgendaAttachmentAllowed(docId:string,docs:readonly Doc[],versions:readonly Version[]):boolean {
  const matches=docs.filter(d=>d.id===docId || d.doc_id===docId);
  if(matches.length!==1 || matches[0].current_version_id) return false;
  const doc=matches[0];
  return versions.filter(v=>owns(doc,v) && v.version_number===doc.version).length <= 1;
}

type OriginalStore = {
  getOriginalFile(id:string, versionId?:string):Promise<File|null>;
  putOriginalFile(id:string, file:File, versionId?:string):Promise<string>;
};
async function equalFile(a:File,b:File):Promise<boolean> {
  if(a.name !== b.name || a.size !== b.size || (a.type || "application/octet-stream") !== (b.type || "application/octet-stream")) return false;
  const x = new Uint8Array(await a.arrayBuffer()), y = new Uint8Array(await b.arrayBuffer());
  return x.every((v,i)=>v===y[i]);
}
/** Only new document creation has the exact original source. Never backfill an
 * old version by copying mutable latest, and never overwrite an existing pin. */
export async function persistInitialAgendaOriginal(id:string,versionId:string,file:File,store:OriginalStore):Promise<void> {
  if (!id.trim() || !versionId.trim() || versionId === "latest") throw new Error("Exact version identity is required.");
  let existing = await store.getOriginalFile(id,versionId);
  if (!existing) {
    const saved = await store.putOriginalFile(id,file,versionId);
    if (saved !== `file:${id}:${versionId}`) throw new Error("Exact original was not confirmed.");
    existing = await store.getOriginalFile(id,versionId);
  }
  if (!existing || !await equalFile(existing,file)) throw new Error("Exact original content was not confirmed or differs from the saved version.");
}
type EditorStore = {
  getEditorContent(id:string,versionId?:string):Promise<string|null>;
  putEditorContent(id:string,content:string,versionId?:string):Promise<string>;
};
export async function persistInitialAgendaEditor(id:string,versionId:string,content:string,store:EditorStore):Promise<void> {
  if (!id.trim() || !versionId.trim() || versionId === "live") throw new Error("Exact version identity is required.");
  let existing=await store.getEditorContent(id,versionId);
  if(existing===null){
    const saved=await store.putEditorContent(id,content,versionId);
    if(saved!==`editor:${id}:${versionId}`) throw new Error("Exact editor version was not confirmed.");
    existing=await store.getEditorContent(id,versionId);
  }
  if(existing!==content) throw new Error("Exact editor content was not confirmed or differs from the saved version.");
}
