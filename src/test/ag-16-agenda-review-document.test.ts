import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import type {AgendaDocumentLink,BoardDocument,DocumentVersion} from "../app/data/boardMeetingData";
import {resolveAgendaReviewDocument} from "../app/components/agenda/agendaReviewDocument";
const doc={id:"d",doc_id:"DOC-D",doc_name:"Board paper",version:"2.0",current_version_id:"v2"} as BoardDocument;
const v1={id:"v1",version_id:"v1",document_id:"d",version_number:"1.0"} as DocumentVersion;
const v2={...v1,id:"v2",version_id:"v2",version_number:"2.0"};
const link={id:"l",agenda_id:"a",document_id:"DOC-D",document_version_id:"v1"} as AgendaDocumentLink;
describe("AG16 read-only review of exact linked document",()=>{
 it("uses saved historical pin rather than the current version",()=>{
   expect(resolveAgendaReviewDocument(link,[doc],[v1,v2])).toMatchObject({versionId:"v1",versionLabel:"1.0",pinned:true});
 });
 it("fails closed for missing, conflicting, malformed and foreign pins",()=>{
   expect(resolveAgendaReviewDocument(link,[doc],[v2])).toBeUndefined();
   expect(resolveAgendaReviewDocument(link,[doc],[{...v1,document_id:"other"}])).toBeUndefined();
   expect(resolveAgendaReviewDocument(link,[doc],[v1,{...v1,id:"duplicate"}])).toBeUndefined();
   expect(resolveAgendaReviewDocument({...link,document_version_id:" "},[doc],[v1])).toBeUndefined();
   expect(resolveAgendaReviewDocument(link,[doc,{...doc,id:"duplicate"}],[v1])).toBeUndefined();
 });
 it("retains explicitly unpinned legacy attachment without pretending it is historical",()=>{
   expect(resolveAgendaReviewDocument({...link,document_version_id:undefined},[doc],[v2])).toMatchObject({pinned:false,versionId:undefined,versionLabel:"2.0"});
 });
 it("wires both levels to the authorized exact read-only viewer",()=>{
   const register=readFileSync("src/app/pages/register-stock/Register4ListPage.tsx","utf8");
   const panel=readFileSync("src/app/components/agenda/AgendaReviewDocuments.tsx","utf8");
   const viewer=readFileSync("src/app/components/documents/UnifiedDocumentViewer.tsx","utf8");
   expect(register.match(/<AgendaReviewDocuments /g)).toHaveLength(2);
   expect(register).toContain('hasAccess("doc_view",access)');
   expect(panel).toContain("versionId:resolved.versionId");
   expect(panel).toContain("readOnly onClose");
   expect(viewer).toContain("annotate: !readOnly &&");
 });
});
