// @vitest-environment jsdom
import {afterEach,describe,expect,it,vi} from "vitest";
import {assertExactScheduledStudioSnapshot,exactStudioSchedulePins,finalizeStudioSchedule,studioScheduleScope} from "../app/pages/return-register/meetingStudioSchedule";
import {DEFAULT_FAIL_CLOSED_CAPABILITIES,type AgendaStudioRpcTransport} from "../app/components/agenda/studio/agendaStudioApi";
import {readDurableActionIntent} from "../app/services/meetings/durableActionRecovery";
import {webcrypto} from "node:crypto";
const h="a".repeat(64),scope=studioScheduleScope("tenant","actor","MTG-1");
const pins=exactStudioSchedulePins([{agenda_id:"AGD-1",display_order:1,approved_version_no:1,approved_content_sha256:h}]);
const caps={...DEFAULT_FAIL_CLOSED_CAPABILITIES,rpcAvailable:true,c15MeetingBindSetAvailable:true,c15MeetingScheduleAvailable:true};
const draft={tenantId:"tenant",revision:4,meeting:{id:"MTG-1",meeting_id:"MTG-1",approval_status:"Draft",status:"Draft"},agendas:[]};
const scheduled={tenantId:"tenant",revision:6,meeting:{id:"MTG-1",meeting_id:"MTG-1",approval_status:"Scheduled",status:"Scheduled"},
 agendas:[{id:"L-1",meeting_id:"MTG-1",agenda_id:"AGD-1",display_order:1,approved_version_no:1,approved_content_sha256:h,snapshot_sha256:h}]};
const receipt=(id:string)=>({ok:true,request_id:id,tenant_id:"tenant",revision:"6",data:{meeting_id:"MTG-1",meeting_revision:"6",scheduled:true,meeting_status:"Scheduled",bindings:[{agenda_root_id:"AGD-1",bound_version_no:1,bound_content_sha256:h,meeting_revision:"5"}]}});
afterEach(()=>{localStorage.clear();sessionStorage.clear();vi.unstubAllGlobals();});
describe("mounted C15 scheduling recovery",()=>{
 it("requires exact ordered pins and scheduled readback",()=>{
  expect(()=>exactStudioSchedulePins([{agenda_id:"legacy",display_order:1}])).toThrow();
  expect(()=>exactStudioSchedulePins([{agenda_id:"AGD-1",display_order:2,approved_version_no:1,approved_content_sha256:h}])).toThrow();
  expect(()=>assertExactScheduledStudioSnapshot(scheduled,scope,pins,"6")).not.toThrow();
  expect(()=>assertExactScheduledStudioSnapshot({...scheduled,agendas:[{...scheduled.agendas[0],snapshot_sha256:"b".repeat(64)}]},scope,pins,"6")).toThrow();
  expect(()=>assertExactScheduledStudioSnapshot({...scheduled,meeting:{...scheduled.meeting,status:"Draft"}},scope,pins,"6")).toThrow();
 });
 it("preserves exact UUID and revision through lost readback and resumes without another planning write",async()=>{
  vi.stubGlobal("crypto",webcrypto);
  const invoke=vi.fn().mockImplementation(async(_op,req)=>receipt(req.request_id));
  const readDraft=vi.fn().mockResolvedValue(draft),readScheduled=vi.fn().mockRejectedValueOnce(Error("lost readback")).mockResolvedValueOnce(scheduled);
  const refresh=vi.fn().mockResolvedValue(undefined);
  const p={scope,pins,rpcClient:{invoke} as AgendaStudioRpcTransport,capabilities:caps,readDraft,readScheduled,refresh};
  await expect(finalizeStudioSchedule(p)).rejects.toThrow("lost readback");
  const pending=readDurableActionIntent(scope);expect(pending?.expectedRevision).toBe(4);
  await expect(finalizeStudioSchedule(p)).resolves.toMatchObject({scheduled:true,meetingRevision:"6"});
  expect(readDraft).toHaveBeenCalledTimes(1);expect(invoke.mock.calls[1][1]).toEqual(invoke.mock.calls[0][1]);
  expect(readDurableActionIntent(scope)).toBeNull();expect(refresh).toHaveBeenCalledTimes(1);
 });
});

describe("C15 scheduling authorization and durable recovery behavior",()=>{
 it.each(["rpcAvailable","c15MeetingBindSetAvailable","c15MeetingScheduleAvailable"] as const)("denies %s before any planning read or mutation",async(key)=>{
  vi.stubGlobal("crypto",webcrypto);
  const invoke=vi.fn(),readDraft=vi.fn(),readScheduled=vi.fn(),refresh=vi.fn();
  await expect(finalizeStudioSchedule({scope,pins,rpcClient:{invoke} as AgendaStudioRpcTransport,capabilities:{...caps,[key]:false},readDraft,readScheduled,refresh})).rejects.toThrow("unavailable");
  expect(invoke).not.toHaveBeenCalled();expect(readDraft).not.toHaveBeenCalled();
  expect(readScheduled).not.toHaveBeenCalled();expect(refresh).not.toHaveBeenCalled();
  expect(readDurableActionIntent(scope)).toBeNull();
 });
 it.each([
  {...draft,tenantId:"other"},
  {...draft,meeting:{...draft.meeting,approval_status:"Scheduled"}},
  {...draft,agendas:scheduled.agendas},
  {...draft,revision:0},
 ])("rejects an invalid authoritative planning draft without issuing a request",async(bad)=>{
  vi.stubGlobal("crypto",webcrypto);
  const invoke=vi.fn(),readScheduled=vi.fn(),refresh=vi.fn();
  await expect(finalizeStudioSchedule({scope,pins,rpcClient:{invoke} as AgendaStudioRpcTransport,capabilities:caps,readDraft:async()=>bad,readScheduled,refresh})).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();expect(readScheduled).not.toHaveBeenCalled();expect(refresh).not.toHaveBeenCalled();
  expect(readDurableActionIntent(scope)).toBeNull();
 });
 it("keeps the original recovery identity on mismatched pins or scheduled readback",async()=>{
  vi.stubGlobal("crypto",webcrypto);
  const invoke=vi.fn().mockImplementation(async(_op,req)=>receipt(req.request_id));
  const readDraft=vi.fn().mockResolvedValue(draft);
  const readScheduled=vi.fn().mockResolvedValueOnce({...scheduled,agendas:[{...scheduled.agendas[0],snapshot_sha256:"b".repeat(64)}]}).mockResolvedValueOnce(scheduled);
  const refresh=vi.fn().mockResolvedValue(undefined);
  const p={scope,pins,rpcClient:{invoke} as AgendaStudioRpcTransport,capabilities:caps,readDraft,readScheduled,refresh};
  await expect(finalizeStudioSchedule(p)).rejects.toThrow("different frozen agenda set");
  const pending=readDurableActionIntent(scope);expect(pending?.expectedRevision).toBe(4);expect(refresh).not.toHaveBeenCalled();
  await expect(finalizeStudioSchedule({...p,pins:[{...pins[0],approved_version_no:2}]})).rejects.toThrow("unresolved results");
  expect(invoke).toHaveBeenCalledTimes(1);expect(readDurableActionIntent(scope)?.requestId).toBe(pending?.requestId);
  await expect(finalizeStudioSchedule(p)).resolves.toMatchObject({scheduled:true,meetingRevision:"6"});
  expect(invoke.mock.calls[1][1]).toEqual(invoke.mock.calls[0][1]);expect(readDraft).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledTimes(1);expect(readDurableActionIntent(scope)).toBeNull();
 });
});
