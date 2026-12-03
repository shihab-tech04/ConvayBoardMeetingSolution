import type { AgendaDocumentLink, BoardDocument, DocumentVersion } from "../../data/boardMeetingData";
import { resolvePinnedAgendaPreview } from "./agendaAttachmentVersions";

export function resolveAgendaReviewDocument(link: AgendaDocumentLink, docs: readonly BoardDocument[], versions: readonly DocumentVersion[]) {
  const matches=docs.filter(doc=>doc.id===link.document_id || doc.doc_id===link.document_id);
  if(matches.length!==1) return undefined;
  const document=matches[0];
  // A present but malformed/unresolved pin is not a legacy attachment.
  if(link.document_version_id!==undefined && link.document_version_id!==null && link.document_version_id!==""){
    if(typeof link.document_version_id!=="string") return undefined;
    const version=resolvePinnedAgendaPreview(document,link.document_version_id,versions);
    if(!version) return undefined;
    return {document, versionId:link.document_version_id, versionLabel:version.version_number, pinned:true};
  }
  return {document,versionId:undefined,versionLabel:document.version,pinned:false};
}
