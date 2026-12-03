import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import type {AgendaSubmission} from "../app/data/boardMeetingData";
import {isAgendaMeetingReady,validateOptionalMeetingAgendas} from "../app/pages/return-register/meetingAgendaSelection";
const row=(id:string,temporary:boolean)=>({id,agenda_id:id,agenda_title:id,approval_status:"Approved",meeting_readiness:"Meeting Ready",is_temporary:temporary,parent_agenda_id:null} as AgendaSubmission);
describe("AG-15 prevent rescheduling original temporary agenda",()=>{
 it("excludes temporary source even after explicit approval",()=>{
   const temp=row("temp",true),ordinary=row("ordinary",false);
   expect(isAgendaMeetingReady(temp,[temp,ordinary])).toBe(false);
   expect(isAgendaMeetingReady(ordinary,[temp,ordinary])).toBe(true);
 });
 it("rejects a stale saved selection with explicit recovery guidance",()=>{
   const temp=row("temp",true);
   expect(validateOptionalMeetingAgendas([{agenda_id:"temp",display_order:1}],[temp])[0]).toMatch(/temporary.*Remove it/);
   expect(validateOptionalMeetingAgendas([],[temp])).toEqual([]);
 });
 it("keeps independent permanent drafts subject to ordinary approval",()=>{
   const permanent={...row("permanent",false),approval_status:"Draft",meeting_readiness:"In Review"};
   expect(isAgendaMeetingReady(permanent,[permanent])).toBe(false);
   expect(isAgendaMeetingReady(row("permanent",false),[row("permanent",false)])).toBe(true);
 });
 it("excludes original temporary records from the picker and rechecks readiness on Add",()=>{
   const src=readFileSync("src/app/components/forms/AgendaDocumentStep.tsx","utf8");
   expect(src).toContain("if (agenda.is_temporary) return false;");
   expect(src).toContain("pendingIds.has(a.agenda_id ?? a.id) && isAgendaMeetingReady(a, allAgendas)");
 });
});
