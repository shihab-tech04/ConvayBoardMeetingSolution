import type { AgendaSubmission, Meeting, MeetingInteraction, LiveMeetingSession } from "../../data/boardMeetingData";
import { convayAuth } from "../../services/supabase/convayAuth";
import { readEntityRecordMeta } from "../../services/meetings/preMeetingRpcService";
import {
  acquireDurableActionLease, releaseDurableActionLease, readDurableActionIntent,
  beginDurableActionIntent, markDurableActionFailed, clearDurableActionIntent,
  computeActionFingerprint, stableRecordId, type AtomicBatchOp,
} from "../../services/meetings/durableActionRecovery";

type Actor = { id: string; name: string; designation: string };
export function isAssignedTemporaryAgendaLeader(meeting: Meeting | undefined | null, actorId:string):boolean {
  if (!meeting || !actorId.trim()) return false;
  const saved=meeting as unknown as Record<string,unknown>;
  return [saved.chairperson_user_id || saved.chairperson, saved.secretary_user_id || saved.secretary].includes(actorId);
}

type TempInput = { meeting: Meeting; meetingId: string; actor: Actor; title: string; description: string; authorized: boolean };
export function buildTemporaryAgendaOperations(input: TempInput, sessionId: string, requestId: string, at: string): AtomicBatchOp[] {
  if (!input.authorized || !input.actor.id.trim() || !input.actor.name.trim() ||
      !input.meetingId.trim() || input.meeting.meeting_id !== input.meetingId ||
      !input.title.trim() || !sessionId.trim() || !requestId.trim()) {
    throw new Error("An authorized active meeting, actor and agenda title are required.");
  }
  const scope = input.meetingId + ":" + input.actor.id;
  const agendaId = stableRecordId("TAGD",scope,requestId);
  const eventId = stableRecordId("IA",scope,requestId);
  const title = input.title.trim(), description = input.description.trim();
  return [
    {entity_key:"bms.agenda",action:"create",record_id:agendaId,payload:{
      id:agendaId,agenda_id:agendaId,agenda_title:title,agenda_reference:agendaId,
      meeting_id:input.meetingId,meeting_title:input.meeting.meeting_title,
      committee:input.meeting.committee,meeting_type:input.meeting.meeting_type,
      agenda_category:"For Discussion",submitted_by:input.actor.name,submitting_division:"",
      owner_user_id:input.actor.id,purpose:"For Discussion",proposed_decision:"",priority:"Normal",
      confidentiality:"Confidential",estimated_duration:"15 min",voting_required:"No",financial_impact:"None",
      submission_date:at.slice(0,10),approval_status:"Draft",meeting_readiness:"In Review",
      description,is_temporary:true,agenda_level:1,created_at:at,approval_history:[],
      source_session_id:sessionId,source_interaction_id:eventId,
    }},
    {entity_key:"bms.agenda",action:"update",record_id:agendaId,payload:{
      approval_status:"Pending Approval",updated_at:at,updated_by:input.actor.name,
      approval_history:[{status:"Pending Approval",prev_status:"Draft",action:"submit",
        by:input.actor.name,actor_role:input.actor.designation,at,note:"Temporary agenda — post-meeting review",reason:""}],
    }},
    {entity_key:"bms.meetingInteractions",action:"create",record_id:eventId,payload:{
      id:eventId,meeting_id:input.meetingId,agenda_id:agendaId,user_id:input.actor.id,
      interaction_type:"agenda_change",content:`Temporary agenda created: ${title}`,
      metadata:{agenda_id:agendaId,is_temporary:true,session_id:sessionId},created_at:at,
    }},
  ];
}
export function appendMeetingTemporaryAgendas<T extends Pick<AgendaSubmission,"id"|"agenda_id"|"meeting_id"|"is_temporary"|"archived_at">>(
  linked: readonly T[], rows: readonly T[], meetingId: string,
): T[] {
  const seen = new Set(linked.flatMap(row=>[row.id,row.agenda_id]));
  const result = [...linked];
  for(const row of rows) {
    if(row.meeting_id!==meetingId || !row.is_temporary || row.archived_at || seen.has(row.id)||seen.has(row.agenda_id)) continue;
    seen.add(row.id);seen.add(row.agenda_id);result.push(row);
  }
  return result;
}
export function confirmTemporaryAgendaPair(
  agenda: AgendaSubmission | undefined, event: MeetingInteraction | undefined,
  input: TempInput, agendaId: string, eventId: string,
): boolean {
  if(!agenda && !event) return false;
  if(!agenda || !event || agenda.id!==agendaId || agenda.meeting_id!==input.meetingId ||
     agenda.agenda_title!==input.title.trim() || (agenda.description??"")!==input.description.trim() ||
     agenda.owner_user_id!==input.actor.id || !agenda.is_temporary ||
     agenda.approval_status!=="Pending Approval" ||
     event.id!==eventId || event.meeting_id!==input.meetingId || event.agenda_id!==agendaId ||
     event.user_id!==input.actor.id || event.interaction_type!=="agenda_change" ||
     agenda.source_interaction_id!==eventId || !agenda.source_session_id ||
     event.metadata?.is_temporary!==true || event.metadata?.session_id!==agenda.source_session_id) {
    throw new Error("Temporary agenda recovery is incomplete or inconsistent. Refresh before another attempt.");
  }
  return true;
}
export async function createTemporaryAgendaAtomic(input: TempInput): Promise<string> {
  if (!input.authorized || !input.actor.id.trim() || !input.title.trim()) {
    throw new Error("An authorized meeting manager and title are required.");
  }
  const meta = await readEntityRecordMeta("bms.meetings",input.meeting.id);
  if (!meta || meta.payload.meeting_id !== input.meetingId) {
    throw new Error("Meeting identity or access could not be verified.");
  }
  const scope = {tenantId:meta.tenant_id,actorUserId:input.actor.id,recordId:input.meeting.id,actionKey:"temporary_agenda"};
  if (!acquireDurableActionLease(scope)) throw new Error("Another tab is saving a temporary agenda. Retry after it finishes.");
  try {
    const fingerprint=computeActionFingerprint({title:input.title.trim(),description:input.description.trim()});
    const prior=readDurableActionIntent(scope);
    if (prior && prior.status!=="rejected" && prior.payloadFingerprint!==fingerprint) {
      throw new Error("Retry the original temporary agenda details before creating another item.");
    }
    const checkPair = async(requestId:string) => {
      const id=stableRecordId("TAGD",input.meetingId+":"+input.actor.id,requestId);
      const eventId=stableRecordId("IA",input.meetingId+":"+input.actor.id,requestId);
      const [agendas,events]=await Promise.all([
        convayAuth.registry<AgendaSubmission>("bms.agenda","list"),
        convayAuth.registry<MeetingInteraction>("bms.meetingInteractions","list"),
      ]);
      return confirmTemporaryAgendaPair(agendas.records.find(r=>r.payload.id===id)?.payload,
        events.records.find(r=>r.payload.id===eventId)?.payload,input,id,eventId) ? id : null;
    };
    if (prior && prior.status!=="rejected") {
      const recovered=await checkPair(prior.requestId);
      if(recovered){ clearDurableActionIntent(scope);return recovered; }
    }
    const sessions=await convayAuth.registry<LiveMeetingSession>("bms.liveSessions","list");
    const active=sessions.records.filter(r=>r.payload.meeting_id===input.meetingId && r.payload.session_status==="active");
    if(meta.payload.approval_status!=="In Progress" || active.length!==1) {
      throw new Error("The meeting is not in one confirmed active session. Refresh before adding an agenda.");
    }
    const session=await readEntityRecordMeta("bms.liveSessions",active[0].payload.id,meta.tenant_id);
    if(!session || session.payload.meeting_id!==input.meetingId || session.payload.session_status!=="active") {
      throw new Error("The active session is no longer available.");
    }
    const intent=beginDurableActionIntent(scope,{payloadFingerprint:fingerprint});
    const ops=buildTemporaryAgendaOperations(input,session.record_id,intent.requestId,intent.createdAt);
    try {
      if(meta.tenant_id) {
        await convayAuth.createTenantTemporaryAgenda({
          meetingId:input.meetingId,sessionId:session.record_id,
          agendaId:ops[0].record_id!,interactionId:ops[2].record_id!,
          title:input.title.trim(),description:input.description.trim(),
        });
      } else {
        await convayAuth.applyBatch(ops);
      }
      const confirmed=await checkPair(intent.requestId);
      if(!confirmed) throw new Error("Temporary agenda has not been confirmed by readback.");
      clearDurableActionIntent(scope);return confirmed;
    } catch(error) {
      // A lost response may occur after the transaction committed. Never mint a
      // replacement identity; retry/read back this exact durable request.
      markDurableActionFailed(scope,error);
      throw error;
    }
  } finally {releaseDurableActionLease(scope);}
}
