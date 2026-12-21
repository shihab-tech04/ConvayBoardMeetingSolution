import { describe,it,expect } from "vitest";
import type { AgendaSubmission,Meeting,MeetingInteraction } from "../app/data/boardMeetingData";
import { buildTemporaryAgendaOperations,appendMeetingTemporaryAgendas,confirmTemporaryAgendaPair,isAssignedTemporaryAgendaLeader } from "../app/pages/meetings/temporaryAgendaPersistence";
const input={meeting:{id:"m",meeting_id:"MTG-1",meeting_title:"Board",committee:"Board",meeting_type:"Regular"} as Meeting,
  meetingId:"MTG-1",actor:{id:"u1",name:"Chair",designation:"Chairperson"},title:"Urgent item",description:"Context",authorized:true};
describe("AG-18 temporary agenda confirmed atomic creation",()=>{
  const ops=buildTemporaryAgendaOperations(input,"s1","req","2026-12-03T05:00:00Z");
  it("creates Draft first, then submits with history and creates the interaction in one batch",()=>{
    expect(ops.map(x=>[x.entity_key,x.action])).toEqual([["bms.agenda","create"],["bms.agenda","update"],["bms.meetingInteractions","create"]]);
    expect(ops[0].payload?.approval_status).toBe("Draft");
    expect(ops[1].payload?.approval_status).toBe("Pending Approval");
    expect(ops[1].payload?.approval_history).toMatchObject([{action:"submit",prev_status:"Draft",status:"Pending Approval"}]);
    expect(ops[2].payload?.agenda_id).toBe(ops[0].record_id);
    expect(ops[2].payload?.metadata).toMatchObject({session_id:"s1",is_temporary:true});
  });
  it("uses stable identity for retries and rejects unapproved actions",()=>{
    expect(buildTemporaryAgendaOperations(input,"s1","req","2026-12-03T05:00:00Z")).toEqual(ops);
    expect(()=>buildTemporaryAgendaOperations({...input,authorized:false},"s1","req","now")).toThrow();
    expect(()=>buildTemporaryAgendaOperations({...input,meetingId:"other"},"s1","req","now")).toThrow();
  });
  it("requires exact agenda and interaction readback, never a partial pair",()=>{
    const agenda={...ops[0].payload,...ops[1].payload} as unknown as AgendaSubmission;
    const event=ops[2].payload as unknown as MeetingInteraction;
    expect(confirmTemporaryAgendaPair(agenda,event,input,ops[0].record_id!,ops[2].record_id!)).toBe(true);
    expect(confirmTemporaryAgendaPair(undefined,undefined,input,ops[0].record_id!,ops[2].record_id!)).toBe(false);
    expect(()=>confirmTemporaryAgendaPair(agenda,undefined,input,ops[0].record_id!,ops[2].record_id!)).toThrow();
    expect(()=>confirmTemporaryAgendaPair(agenda,{...event,user_id:"other"},input,ops[0].record_id!,ops[2].record_id!)).toThrow();
    expect(()=>confirmTemporaryAgendaPair(agenda,{...event,metadata:{...event.metadata,session_id:"other"}},input,ops[0].record_id!,ops[2].record_id!)).toThrow();
    expect(()=>confirmTemporaryAgendaPair({...agenda,source_interaction_id:"other"},event,input,ops[0].record_id!,ops[2].record_id!)).toThrow();
  });
  it("shows persisted temporary agendas alongside scheduled agendas without duplicates or cross-meeting leakage",()=>{
    const formal={id:"a",agenda_id:"a",meeting_id:"MTG-1"};
    const temporary={id:"t",agenda_id:"t",meeting_id:"MTG-1",is_temporary:true};
    expect(appendMeetingTemporaryAgendas([formal],[formal,temporary,temporary,{...temporary,id:"wrong",agenda_id:"wrong",meeting_id:"other"},{...temporary,id:"arch",agenda_id:"arch",archived_at:"x"}],"MTG-1").map(x=>x.id)).toEqual(["a","t"]);
  });
});

it("binds the live request to the canonical source session and interaction",()=>{
 const ops=buildTemporaryAgendaOperations(input,"s1","req","2026-12-03T05:00:00Z");
 expect(ops[0].payload).toMatchObject({source_session_id:"s1",source_interaction_id:ops[2].record_id});
 expect(isAssignedTemporaryAgendaLeader({...input.meeting,chairperson:"u1"},"u1")).toBe(true);
 expect(isAssignedTemporaryAgendaLeader({...input.meeting,chairperson:"Chair"},"u1")).toBe(false);
 expect(isAssignedTemporaryAgendaLeader({...input.meeting,organizer:"u1"},"u1")).toBe(false);
});
