import { describe, expect, it } from "vitest";
import { readDocumentReadiness } from "../app/pages/return-register/documentReadiness";
import { buildMeetingDocumentPlan } from "../app/pages/return-register/meetingDocumentPlan";

const doc={id:"row-1",doc_id:"DOC-1",doc_name:"Board paper",version:"2.0",related_meeting:"",related_agenda:"",current_version_id:"V2",original_file_ref:"storage/current",confidentiality:"Internal"};
const old={id:"row-v1",version_id:"V1",document_id:"DOC-1",version_number:"1.0",content_ref:"storage/historical"};
const current={id:"row-v2",version_id:"V2",document_id:"DOC-1",version_number:"2.0"};
const link={id:"link",meeting_id:"M1",document_id:"DOC-1",version:"2.0",source:"additional" as const,display_order:1};
const read=(links: Parameters<typeof readDocumentReadiness>[3],docs: Parameters<typeof readDocumentReadiness>[5]=[doc],versions: Parameters<typeof readDocumentReadiness>[6]=[old,current])=>readDocumentReadiness("M1",[],[],links,[],docs,versions);
describe("MT-11 exact material version identity",()=>{
  it("rejects a saved pin that is not visible even when the current file exists",()=>expect(read([{...link,document_version_id:"MISSING"}])[0].status).toBe("unavailable_version"));
  it("rejects a pin whose immutable version conflicts with the saved label",()=>expect(read([{...link,document_version_id:"V1"}])[0].status).toBe("unavailable_version"));
  it("rejects a foreign document's pin",()=>expect(read([{...link,document_version_id:"FOREIGN"}],[doc],[old,current,{...current,id:"foreign-row",version_id:"FOREIGN",document_id:"DOC-OTHER"}])[0].status).toBe("unavailable_version"));
  it("resolves historical versions through the exact pin and its own content",()=>expect(read([{...link,version:"1.0",document_version_id:"row-v1"}])[0]).toMatchObject({version:"1.0",status:"reference_present"}));
  it("never borrows current bytes for a different pinned version sharing the label",()=>expect(read([{...link,document_version_id:"OLD2"}],[doc],[old,current,{id:"old2",version_id:"OLD2",document_id:"DOC-1",version_number:"2.0"}])[0].status).toBe("missing_content"));
  it("allows matching current version bytes and row aliases",()=>expect(read([{...link,document_version_id:"row-v2"}])[0].status).toBe("reference_present"));
  it("preserves legacy unpinned documents without an explicit current version ID",()=>expect(read([link],[{...doc,current_version_id:undefined}],[])[0].status).toBe("reference_present"));
  it("does not accept an unresolved current version pointer",()=>expect(read([link],[doc],[old])[0].status).toBe("unavailable_version"));
  it("does not accept a current pointer with a different version label",()=>expect(read([link],[doc],[{...current,version_number:"3.0"}])[0].status).toBe("unavailable_version"));
  it("does not collapse different pinned versions sharing a label",()=>expect(read([{...link,document_version_id:"V2"},{...link,id:"other",document_version_id:"OLD2"}],[doc],[current,{id:"old2",version_id:"OLD2",document_id:"DOC-1",version_number:"2.0"}]).map(r=>r.status)).toEqual(["reference_present","missing_content"]));
  it("rejects ambiguous current pointers before constructing schedule links",()=>{
    const p=buildMeetingDocumentPlan([],[{doc_id:"DOC-1",version:"2.0",source_label:"Board paper"}],[],[],[doc],[current,{...current,id:"other-row"}]);
    expect(p.documents).toEqual([]);expect(p.errors[0]).toMatch(/unavailable or ambiguous/);
  });
  it("rejects missing current pointers before constructing schedule links",()=>{
    const p=buildMeetingDocumentPlan([],[{doc_id:"DOC-1",version:"2.0",source_label:"Board paper"}],[],[],[doc],[old]);
    expect(p.documents).toEqual([]);expect(p.errors[0]).toMatch(/unavailable or ambiguous/);
  });
  it("preserves the verified current version ID in the schedule plan",()=>{
    const p=buildMeetingDocumentPlan([],[{doc_id:"DOC-1",version:"2.0",source_label:"Board paper"}],[],[],[doc],[old,current]);
    expect(p.errors).toEqual([]);expect(p.documents[0]).toMatchObject({document_id:"DOC-1",version:"2.0",document_version_id:"V2"});
  });
});
