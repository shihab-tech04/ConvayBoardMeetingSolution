import React, { useEffect, useMemo, useState } from "react";
import { FileText, Eye } from "lucide-react";
import { useDocumentRegistry, useDocumentVersionRegistry, type AgendaDocumentLink } from "../../data/boardMeetingData";
import { UnifiedDocumentViewer } from "../documents/UnifiedDocumentViewer";
import { resolveAgendaReviewDocument } from "./agendaReviewDocument";
import { Button } from "../buttons/Button";

/** Read-only agenda review uses the existing document viewer, never the editor.
 * Registry and storage authorization remain server-side; no local demo fallback. */
export function AgendaReviewDocuments({links,canRead}:{links:readonly AgendaDocumentLink[];canRead:boolean}) {
  const docs=useDocumentRegistry(), versions=useDocumentVersionRegistry();
  const [selected,setSelected]=useState<string|null>(null);
  const available=canRead && !docs.loading && !docs.error && !versions.loading && !versions.error;
  const activeLink=links.find(l=>l.id===selected);
  const resolved=useMemo(()=>available && activeLink ? resolveAgendaReviewDocument(activeLink,docs.items,versions.items) : undefined,[available,activeLink,docs.items,versions.items]);
  const source=useMemo(()=>resolved?{kind:"stored" as const,documentId:resolved.document.id,versionId:resolved.versionId}:undefined,[resolved?.document.id,resolved?.versionId]);
  useEffect(()=>{ if(!canRead || !activeLink) setSelected(null); },[canRead,activeLink]);
  return <>
    <div style={{display:"flex",flexDirection:"column",gap:6}}>
      {links.map(link=>{
        const row=available?resolveAgendaReviewDocument(link,docs.items,versions.items):undefined;
        const title=row?.document.doc_name || link.document_id;
        return <div key={link.id} style={{display:"flex",alignItems:"center",gap:8,padding:"6px 8px",background:"var(--color-muted)",borderRadius:6,border:"1px solid var(--color-border)"}}>
          <FileText size={13} style={{color:"var(--color-text-secondary)",flexShrink:0}}/>
          <div style={{flex:1,minWidth:0,overflowWrap:"anywhere"}}>
            <div style={{fontSize:"0.82rem",color:"var(--color-text-primary)"}}>{title}</div>
            <div style={{fontSize:"0.72rem",color:"var(--color-text-secondary)"}}>
              {!canRead?"Document access required":!available?(docs.error||versions.error?"Document metadata unavailable":"Loading document…"):!row?"Attached document or version unavailable":row.pinned?`v${row.versionLabel}`:"Legacy unpinned attachment"}
            </div>
          </div>
          {row && <Button variant="secondary" size="sm" leadingIcon={Eye} onClick={()=>setSelected(link.id)} aria-label={`Preview ${title}`}>Preview</Button>}
        </div>;
      })}
      {canRead && (docs.error||versions.error) && <Button variant="secondary" size="sm" onClick={()=>{void Promise.allSettled([docs.refresh?.(),versions.refresh?.()]);}}>Retry</Button>}
    </div>
    {source && resolved && <UnifiedDocumentViewer key={`${source.documentId}:${source.versionId??"legacy"}`} source={source} title={resolved.document.doc_name} documentId={source.documentId} version={resolved.versionLabel} mimeType={resolved.document.mime_type} fileName={resolved.document.file_name} readOnly onClose={()=>setSelected(null)}/>}
  </>;
}
