import { bindApprovedAgendaVersionSetToMeeting, type ApprovedAgendaSetPin } from "../../components/agenda/studio/agendaLifecycleIntegration";
import type { AgendaStudioBackendCapabilities, AgendaStudioRpcTransport } from "../../components/agenda/studio/agendaStudioApi";
import {
  acquireDurableActionLease, beginDurableActionIntent, clearDurableActionIntent, readDurableActionIntent, releaseDurableActionLease,
  type DurableActionScope,
} from "../../services/meetings/durableActionRecovery";
import type { DraftAgendaEntry } from "./draftRelationshipPayload";

export const STUDIO_SCHEDULE_ACTION = "studio_schedule_approved_set";
export function studioScheduleScope(tenantId:string,actorUserId:string,recordId:string):DurableActionScope {
  return {tenantId,actorUserId,recordId,actionKey:STUDIO_SCHEDULE_ACTION};
}
export function exactStudioSchedulePins(entries:readonly DraftAgendaEntry[]):ApprovedAgendaSetPin[]{
  if(!entries.length || new Set(entries.map(e=>e.agenda_id)).size!==entries.length)throw Error("Select a unique exact approved Studio agenda set.");
  return entries.map((e,i)=>{
    if(e.display_order!==i+1||!e.agenda_id||!Number.isSafeInteger(e.approved_version_no)||Number(e.approved_version_no)<1||
       typeof e.approved_content_sha256!=="string"||!/^[a-f0-9]{64}$/i.test(e.approved_content_sha256))throw Error("Every selected agenda must have its exact approved version and checksum in order. Mixed legacy and Studio sets are not supported by this transaction.");
    return {agenda_root_id:e.agenda_id,approved_version_no:e.approved_version_no!,approved_content_sha256:e.approved_content_sha256.toLowerCase()};
  });
}
type Snapshot={tenantId:string|null;revision:number;meeting:{id:string;meeting_id?:string;approval_status?:string;status?:string};agendas:readonly {id:string;meeting_id:string;agenda_id:string;display_order?:number;approved_version_no?:number;approved_content_sha256?:string;snapshot_sha256?:string}[]};
export function assertExactScheduledStudioSnapshot(s:Snapshot,scope:DurableActionScope,pins:readonly ApprovedAgendaSetPin[],revision:string){
  if(s.tenantId!==scope.tenantId||s.meeting.id!==scope.recordId||s.meeting.meeting_id!==scope.recordId||
     s.meeting.approval_status!=="Scheduled"||s.meeting.status!=="Scheduled"||String(s.revision)!==revision||
     s.agendas.length!==pins.length)throw Error("Exact scheduled meeting readback is unavailable. Recover the original request before retrying.");
  const ordered=[...s.agendas].sort((a,b)=>(a.display_order??0)-(b.display_order??0));
  for(let i=0;i<pins.length;i++){
    const row=ordered[i],pin=pins[i];
    if(row.meeting_id!==scope.recordId||row.display_order!==i+1||row.agenda_id!==pin.agenda_root_id||
      row.approved_version_no!==pin.approved_version_no||row.approved_content_sha256!==pin.approved_content_sha256||row.snapshot_sha256!==pin.approved_content_sha256)
      throw Error("Scheduled meeting has a different frozen agenda set. Do not resubmit.");
  }
}
/** Persist only the scoped receipt UUID, original revision and SHA-256 of
 * the ordered pin manifest, never agenda content. The server is authoritative.
 * On ambiguous outcomes the same request and original revision are reused. */
export async function finalizeStudioSchedule(p:{
 scope:DurableActionScope;pins:readonly ApprovedAgendaSetPin[];
 rpcClient:AgendaStudioRpcTransport;capabilities:AgendaStudioBackendCapabilities;
 readDraft:()=>Promise<Snapshot>;readScheduled:()=>Promise<Snapshot>;refresh:()=>Promise<void>;
}){
  if(!p.scope.tenantId||!p.scope.actorUserId||!p.scope.recordId||!p.capabilities.rpcAvailable||!p.capabilities.c15MeetingScheduleAvailable||!p.capabilities.c15MeetingBindSetAvailable)throw Error("Authorized tenant-scoped scheduling is unavailable.");
  const fp=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(p.pins)))),x=>x.toString(16).padStart(2,"0")).join("");
  if(!acquireDurableActionLease(p.scope))throw Error("A meeting scheduling request is already active in another tab.");
  try{
    const prior=readDurableActionIntent(p.scope);
    if(prior&&prior.payloadFingerprint!==fp)throw Error("The original scheduling request has unresolved results. Recover the exact selected agenda set first.");
    let revision=prior?.expectedRevision;
    if(!prior){
      const d=await p.readDraft();
      if(d.tenantId!==p.scope.tenantId||d.meeting.id!==p.scope.recordId||d.meeting.meeting_id!==p.scope.recordId||d.meeting.approval_status!=="Draft"||
         (d.meeting.status!==undefined&&d.meeting.status!=="Draft")||d.agendas.length!==0)throw Error("An exact empty tenant-owned planning draft is required.");
      revision=d.revision;
    }
    if(!Number.isSafeInteger(revision)||Number(revision)<1)throw Error("Original planning revision is unavailable.");
    const intent=beginDurableActionIntent(p.scope,{payloadFingerprint:fp,expectedRevision:revision!});
    const result=await bindApprovedAgendaVersionSetToMeeting({rpcClient:p.rpcClient,capabilities:p.capabilities,tenantId:p.scope.tenantId,
      meetingId:p.scope.recordId,expectedMeetingRevision:String(revision),requestId:intent.requestId,pins:p.pins,scheduleNow:true});
    if(!result.ok||!result.bindingSet?.scheduled){
      if(!prior&&result.uncertain===false)clearDurableActionIntent(p.scope);
      throw Error(result.error??"Scheduling outcome remains unconfirmed; recover the same request.");
    }
    assertExactScheduledStudioSnapshot(await p.readScheduled(),p.scope,p.pins,result.bindingSet.meetingRevision);
    await p.refresh();
    clearDurableActionIntent(p.scope);
    return result.bindingSet;
  }finally{releaseDurableActionLease(p.scope);}
}
