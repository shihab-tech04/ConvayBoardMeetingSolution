import { describe, expect, it } from "vitest";
import type { AgendaSubmission } from "../app/data/boardMeetingData";
import { agendaBuilderPath, agendaBuilderOutline, agendaBuilderSiblings, agendaBuilderCanEdit, agendaBuilderHasChildren } from "../app/components/agenda/agendaBuilderHierarchy";
const row = (id:string,parent:string|null,display_order=1,extra={}) =>
  ({id,agenda_id:id,parent_agenda_id:parent,display_order,approval_status:"Draft",...extra}) as unknown as AgendaSubmission;
describe("AG-06 three-level agenda builder hierarchy",()=>{
  const root=row("r",null,1,{agenda_id:"AGD-R"});
  const a=row("a","AGD-R",1), b=row("b","r",2), c=row("c","a",1), d=row("d","a",2);
  const rows=[d,b,c,a,root];
  it("uses exact depth-first numbering across all three levels",()=>{
    expect(agendaBuilderOutline("r","7",rows).map(x=>[x.item.id,x.outline,x.level])).toEqual([
      ["a","7.1",2],["c","7.1.1",3],["d","7.1.2",3],["b","7.2",2]]);
  });
  it("resolves existing L3 edits to the root and keeps sibling reorders local",()=>{
    expect(agendaBuilderPath("d",rows)?.map(x=>x.id)).toEqual(["r","a","d"]);
    expect(agendaBuilderSiblings("a",rows).map(x=>x.id)).toEqual(["c","d"]);
    expect(agendaBuilderSiblings("r",rows).map(x=>x.id)).toEqual(["a","b"]);
  });
  it("rejects fourth level, missing ancestors, cycles and ambiguous identities",()=>{
    const e=row("e","d");
    expect(agendaBuilderPath("e",[...rows,e])).toBeNull();
    expect(agendaBuilderPath("orphan",[...rows,row("orphan","missing")])).toBeNull();
    expect(agendaBuilderPath("x",[row("x","y"),row("y","x")])).toBeNull();
    expect(agendaBuilderPath("a",[...rows,a])).toBeNull();
  });
  it("prevents mutations through approved or archived ancestors and distinguishes leaves",()=>{
    expect(agendaBuilderCanEdit(agendaBuilderPath("d",rows)!)).toBe(true);
    expect(agendaBuilderCanEdit([root,{...a,approval_status:"Approved"}])).toBe(false);
    expect(agendaBuilderCanEdit([root,{...a,archived_at:"2026-12-03"}])).toBe(false);
    expect(agendaBuilderHasChildren("a",rows)).toBe(true);
    expect(agendaBuilderHasChildren("d",rows)).toBe(false);
  });
});
