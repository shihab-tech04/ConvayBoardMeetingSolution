import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {readAgendaDecisionContext,agendaDecisionContextPayload,validatePreferredAgendaDate} from "../app/components/agenda/agendaDecisionContext";
describe("AG-04/05 agenda decision context and preferred date",()=>{
  it("keeps context optional and preserves exact saved decision and impact text",()=>{
    expect(readAgendaDecisionContext()).toEqual({proposed_decision:"",financial_impact:"",preferred_meeting_date:""});
    const saved={proposed_decision:"Approve annual budget",financial_impact:"৳50,000,000 estimated",preferred_meeting_date:"2026-12-20"};
    expect(agendaDecisionContextPayload(readAgendaDecisionContext(saved))).toEqual(saved);
  });
  it("keeps a preferred date separate from the authoritative meeting date",()=>{
    const current={proposed_decision:"",financial_impact:"",preferred_meeting_date:"2026-12-20",meeting_date:"2026-12-22",meeting_id:"M-1"};
    const patch=agendaDecisionContextPayload(readAgendaDecisionContext(current));
    expect(patch).not.toHaveProperty("meeting_date");expect(patch).not.toHaveProperty("meeting_id");
    expect({...current,...patch}).toMatchObject({preferred_meeting_date:"2026-12-20",meeting_date:"2026-12-22",meeting_id:"M-1"});
  });
  it("accepts valid calendar dates and rejects impossible dates without changing saved values",()=>{
    for(const date of ["","2028-02-29","2026-12-03"]) expect(validatePreferredAgendaDate(date)).toBeUndefined();
    for(const date of ["2026-02-29","2026-04-31","2026-13-01","0000-01-01","12/03/2026"]) {
      expect(validatePreferredAgendaDate(date)).toBeDefined();
      expect(()=>agendaDecisionContextPayload({...readAgendaDecisionContext(),preferred_meeting_date:date})).toThrow();
    }
  });
  it("wires parent and child create, edit, draft and reload using only agenda metadata",()=>{
    const form=readFileSync("src/app/components/agenda/AgendaFormModal.tsx","utf8");
    for(const id of ["afm-preferred-meeting-date","afm-proposed-decision","afm-financial-impact","afm-child-preferred-meeting-date","afm-child-proposed-decision","afm-child-financial-impact"])expect(form).toContain(id);
    expect(form).toContain("...readAgendaDecisionContext(existing)");
    expect(form.match(/\.\.\.readAgendaDecisionContext\(child\)/g)).toHaveLength(2);
    expect(form).toContain("...agendaDecisionContextPayload(pf)");
    expect(form.match(/\.\.\.decisionContext,/g)).toHaveLength(2);
    expect(form).toContain("validatePreferredAgendaDate(cf.preferred_meeting_date)");
  });
});

it("exposes saved context in both drawer levels and the complete hierarchy preview",()=>{
 const register=readFileSync("src/app/pages/register-stock/Register4ListPage.tsx","utf8");
 const detail=readFileSync("src/app/components/agenda/AgendaDecisionContextDetails.tsx","utf8");
 expect(register.match(/<AgendaDecisionContextDetails item=\{drawerItem\}/g)).toHaveLength(2);
 expect(register).toContain("<AgendaDecisionContextDetails item={pvParent} compact />");
 expect(register).toContain("<AgendaDecisionContextDetails item={child} compact />");
 expect(detail).toContain("item.preferred_meeting_date");
 expect(detail).not.toContain("item.meeting_date");
 expect(detail).not.toContain("dangerouslySetInnerHTML");
});
