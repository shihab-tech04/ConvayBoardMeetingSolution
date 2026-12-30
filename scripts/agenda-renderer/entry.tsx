import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { AgendaDocumentRenderer } from "../../src/app/components/agenda/studio/AgendaDocumentRenderer";
import { AGENDA_TEMPLATES, readAgendaStudioMetadata, type AgendaAttachmentProjection } from "../../src/app/components/agenda/studio/agendaStudioTypes";
import type { AgendaSubmission } from "../../src/app/data/boardMeetingData";
import "../../src/styles/theme.css";
import "../../src/styles/tokens.css";
import "../../src/styles/typography.css";
// Keep the print certification independent of unrelated application CSS changes.
import "./certified-styles/globals.css";
import "./certified-styles/features.css";

type Obj = Record<string, unknown>;
const obj=(v:unknown):v is Obj=>!!v&&typeof v==="object"&&!Array.isArray(v);
const nonempty=(v:unknown):v is string=>typeof v==="string"&&v.trim().length>0;
const rows=(v:unknown):Obj[]=>{if(!Array.isArray(v)||!v.every(obj))throw Error("Invalid exact render rows");return v;};
const digest=/^[a-f0-9]{64}$/;
function render(claim:Obj){
 if(!obj(claim.content)||!obj(claim.presentation))throw Error("Invalid render claim");
 const c=claim.content,p=claim.presentation,r=c.root;
 if(!obj(r)||r.id!==claim.root_id||c.tenant_id!==claim.tenant_id||c.version_no!==claim.version_no||!obj(r.agenda_studio)||!obj(p.resolved_user_names)||!(p.locale==="en"||p.locale==="bn"))throw Error("Render identity mismatch");
 const meta=readAgendaStudioMetadata(r as unknown as AgendaSubmission);
 if(!AGENDA_TEMPLATES.some(t=>t.key===r.agenda_studio.template_key&&t.revision===meta.template_revision)||meta.business_version!==claim.version_no)throw Error("Uncertified template version");
 const items=rows(c.items);const ids=new Set<string>();
 for(const item of [r,...items]){
  if(!nonempty(item.id)||ids.has(item.id)||item.tenant_id!==claim.tenant_id||!nonempty(item.agenda_title))throw Error("Invalid render tree");
  ids.add(item.id);
 }
 for(const item of items)if(!nonempty(item.parent_agenda_id)||!ids.has(item.parent_agenda_id))throw Error("Missing parent");
 const links:AgendaAttachmentProjection[]=[];const linkIds=new Set<string>();
 for(const l of [...rows(c.staged_attachments),...rows(c.links)]){
  if(!nonempty(l.id)||linkIds.has(l.id)||!nonempty(l.agenda_id)||!ids.has(l.agenda_id)||l.tenant_id!==claim.tenant_id||!nonempty(l.file_name)||!nonempty(l.mime_type)||typeof l.sha256!=="string"||!digest.test(l.sha256)||typeof l.bytes!=="number"||!Number.isSafeInteger(l.bytes)||l.bytes<1)throw Error("Missing exact attachment pin");
  linkIds.add(l.id);
  const common={link_id:l.id,agenda_id:l.agenda_id,file_name:l.file_name,mime_type:l.mime_type,display_order:typeof l.display_order==="number"?l.display_order:0};
  if(l.origin==="staged"&&nonempty(l.upload_id))links.push({...common,origin:"staged",upload_id:l.upload_id,sha256:l.sha256,bytes:l.bytes});
  else if(l.origin==="library"&&nonempty(l.document_id)&&nonempty(l.document_version_id)&&nonempty(l.version_label))links.push({...common,origin:"library",document_id:l.document_id,document_version_id:l.document_version_id,version_label:l.version_label});
  else throw Error("Unresolved exact attachment");
 }
 const name=(id:string)=>{const v=(p.resolved_user_names as Obj)[id];if(!nonempty(v))throw Error("Missing frozen user name");return v;};
 document.documentElement.lang=p.locale;
 const mount=document.getElementById("root");if(!mount)throw Error("Missing private render mount");
 const root=createRoot(mount);
 flushSync(()=>root.render(<AgendaDocumentRenderer root={r as unknown as AgendaSubmission} items={items as unknown as AgendaSubmission[]} docLinks={[]} documents={[]} versions={[]} templateKey={meta.template_key} studioMeta={meta} locale={p.locale as "en"|"bn"} resolveUserName={name} frozenAttachmentProjections={links}/>));
 const anchors=Array.from(mount.querySelectorAll("[data-agenda-anchor-id]")).map(x=>x.getAttribute("data-agenda-anchor-id"));
 if(anchors.length!==ids.size||new Set(anchors).size!==ids.size||anchors.some(x=>!x||!ids.has(x)))throw Error("Incomplete rendered tree");
 if(mount.querySelectorAll("[data-attachment-origin]").length!==links.length)throw Error("Incomplete attachment rendering");
 return {anchors,attachments:links.length,template:meta.template_key};
}
Object.defineProperty(window,"__convayRenderAgenda",{value:render,writable:false,configurable:false});
