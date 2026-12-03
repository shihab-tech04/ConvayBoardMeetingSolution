import {describe,it,expect} from "vitest";
import type {AgendaSubmission} from "../app/data/boardMeetingData";
import {verifyPromotionReceipt} from "../app/pages/register-stock/temporaryAgendaPromotion";
describe("AG-19 permanent promotion readback",()=>{
 const receipt={agenda_id:"new",source_agenda_id:"old",replayed:false};
 const draft={id:"new",source_temporary_agenda_id:"old",source_meeting_id:"m",is_temporary:false,approval_status:"Draft",meeting_id:""} as AgendaSubmission;
 it("requires a unique permanent Draft with exact source",()=>expect(verifyPromotionReceipt(receipt,"old",[draft])).toBe("new"));
 it("rejects mismatched, absent, temporary, duplicate or scheduled receipt",()=>{
   expect(()=>verifyPromotionReceipt(receipt,"old",[])).toThrow();
   expect(()=>verifyPromotionReceipt(receipt,"old",[draft,{...draft,id:"other"}])).toThrow();
   expect(()=>verifyPromotionReceipt(receipt,"old",[{...draft,is_temporary:true}])).toThrow();
   expect(()=>verifyPromotionReceipt(receipt,"old",[{...draft,meeting_id:"m"}])).toThrow();
   expect(()=>verifyPromotionReceipt({...receipt,source_agenda_id:"other"},"old",[draft])).toThrow();
 });
 it("recovers the one permanent identity without recreating a modified draft",()=>{
   expect(verifyPromotionReceipt({...receipt,replayed:true},"old",[{...draft,approval_status:"Approved"}])).toBe("new");
 });
});
