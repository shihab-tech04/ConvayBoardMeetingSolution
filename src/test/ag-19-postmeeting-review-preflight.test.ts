import {describe,it,expect} from "vitest";
import {temporaryAgendaReviewContext} from "../app/pages/register-stock/temporaryAgendaReviewContext";
describe("AG-19 post-meeting review preflight",()=>{
 const agenda={is_temporary:true,meeting_id:"MTG-1"};
 const meeting={id:"m",meeting_id:"MTG-1",approval_status:"Awaiting Minutes"};
 const ended={meeting_id:"MTG-1",session_status:"ended"};
 it("requires confirmed closure and an ended session",()=>{
   expect(temporaryAgendaReviewContext(agenda,[meeting],[ended]).ready).toBe(true);
   for(const status of ["Draft","Approved","In Progress","Paused","Adjourned","Cancelled"]) {
     expect(temporaryAgendaReviewContext(agenda,[{...meeting,approval_status:status}],[ended]).ready).toBe(false);
   }
   expect(temporaryAgendaReviewContext(agenda,[meeting],[]).ready).toBe(false);
 });
 it("denies active or reopened sessions even when previous sessions ended",()=>{
   for(const status of ["active","paused","unknown"]) expect(temporaryAgendaReviewContext(agenda,[meeting],[ended,{...ended,session_status:status}]).ready).toBe(false);
 });
 it("does not borrow closure evidence from an unrelated or ambiguous meeting",()=>{
   expect(temporaryAgendaReviewContext(agenda,[meeting,{...meeting,id:"dup"}],[ended]).ready).toBe(false);
   expect(temporaryAgendaReviewContext(agenda,[meeting],[{...ended,meeting_id:"other"}]).ready).toBe(false);
   expect(temporaryAgendaReviewContext(agenda,[],[ended]).ready).toBe(false);
 });
 it("retains ordinary agenda approval without requiring a meeting",()=>{
   expect(temporaryAgendaReviewContext({is_temporary:false,meeting_id:""},[],[]).ready).toBe(true);
 });
});
