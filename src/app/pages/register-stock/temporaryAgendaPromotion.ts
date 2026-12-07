import type { AgendaSubmission } from "../../data/boardMeetingData";
import { convayAuth } from "../../services/supabase/convayAuth";
type PromotionReceipt={agenda_id:string;source_agenda_id:string;replayed:boolean};
export function verifyPromotionReceipt(receipt:unknown,sourceId:string,rows:readonly AgendaSubmission[]):string {
  const r=receipt as Partial<PromotionReceipt>|null;
  if(!r || typeof r.agenda_id!=="string" || !r.agenda_id.trim() || r.agenda_id===sourceId ||
     r.source_agenda_id!==sourceId || typeof r.replayed!=="boolean") throw new Error("Promotion receipt was not confirmed.");
  const matches=rows.filter(row=>row.source_temporary_agenda_id===sourceId);
  if(matches.length!==1 || matches[0].id!==r.agenda_id || matches[0].is_temporary ||
    (!r.replayed && (matches[0].approval_status!=="Draft" || !!matches[0].meeting_id))) {
    throw new Error("Permanent agenda promotion readback is inconsistent. Refresh before retrying.");
  }
  return r.agenda_id;
}
export async function promoteApprovedTemporaryAgenda(sourceId:string,revision:number):Promise<string>{
  if(!sourceId.trim() || !Number.isSafeInteger(revision) || revision<1) throw new Error("Refresh the source agenda before promotion.");
  const res=await convayAuth.authenticatedRequest("/rest/v1/rpc/convay_promote_temporary_agenda",{
    method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({p_agenda_id:sourceId,p_expected_revision:revision}),
  });
  if(!res.ok) throw new Error("Temporary agenda promotion was rejected by SQL.");
  const receipt:unknown=await res.json();
  const rows=await convayAuth.registry<AgendaSubmission>("bms.agenda","list");
  return verifyPromotionReceipt(receipt,sourceId,rows.records.map(r=>r.payload));
}
