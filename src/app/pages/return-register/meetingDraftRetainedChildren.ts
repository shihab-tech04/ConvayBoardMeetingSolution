import type { BatchOperation } from "../../services/meetings/submissionIntentRecovery";

type Existing = { entity_key: string; record_id: string; payload: Record<string, unknown> };
const lifecycleFields: Record<string, string[]> = {
  "bms.meetingParticipantLinks": ["created_at", "invitation_status"],
  "bms.participants": ["created_at", "rsvp_status", "attendance_status", "joined_at", "left_at", "proxy_for", "conflict_declared", "email", "phone"],
  "bms.rsvp": ["created_at", "response", "response_date", "decline_reason", "proxy_nominee", "notes"],
  "bms.meetingAgendaLinks": ["added_at", "added_by"],
  "bms.meetingDocumentLinks": ["added_at", "added_by"],
};
const stableIdentity: Record<string, string[]> = {
  "bms.meetingParticipantLinks": ["meeting_id", "user_id"],
  "bms.participants": ["meeting_id", "user_id"],
  "bms.rsvp": ["meeting_id", "participant_id"],
  "bms.meetingAgendaLinks": ["meeting_id", "agenda_id"],
  "bms.meetingDocumentLinks": ["meeting_id", "document_id"],
};
const key=(entity:string,id:string)=>entity+":"+id;
const idOf=(operation:BatchOperation)=>String(operation.record_id??operation.payload?.id??"");

/** Existing retained planning children are not disposable. Turn a same-record,
 * same-relationship delete/recreate pair into one exact update, preserving
 * created-at, invitation/attendance/RSVP lifecycle and all unrelated fields.
 * Actual removals remain subject to the existing authorized retention workflow. */
export function reconcileSavedDraftChildren(operations: readonly BatchOperation[], existing: readonly Existing[]): BatchOperation[] {
  const byKey=new Map(existing.map(row=>[key(row.entity_key,row.record_id),row]));
  const deletes=new Set(operations.filter(op=>op.action==="delete").map(op=>key(op.entity_key,idOf(op))));
  const replacements=new Map<string,BatchOperation>();
  for(const op of operations){
    if(op.action!=="create" || !op.payload || !stableIdentity[op.entity_key])continue;
    const k=key(op.entity_key,idOf(op));
    const saved=byKey.get(k);
    if(!saved || !deletes.has(k))continue;
    if(!stableIdentity[op.entity_key].every(field=>typeof op.payload?.[field]==="string" && op.payload?.[field]===saved.payload[field]))continue;
    const payload=Object.fromEntries(Object.entries(op.payload).filter(([field])=>field!=="id" && !lifecycleFields[op.entity_key].includes(field)));
    replacements.set(k,{entity_key:op.entity_key,action:"update",record_id:idOf(op),payload});
  }
  return operations.flatMap(op=>{
    const replacement=replacements.get(key(op.entity_key,idOf(op)));
    if(!replacement)return [op];
    return op.action==="delete"?[]:op.action==="create"?[replacement]:[op];
  });
}
