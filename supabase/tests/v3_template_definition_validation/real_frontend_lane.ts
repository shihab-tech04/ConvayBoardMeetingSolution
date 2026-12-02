// Real frontend service serialization against a disposable Auth/PostgREST stack.
// jsdom supplies browser session storage only; native fetch makes every HTTP request.
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { JSDOM } from "jsdom";
import { convayAuth, resolveConvaySupabaseUrl } from "../../../src/app/services/supabase/convayAuth";
import { preMeetingRpcService } from "../../../src/app/services/meetings/preMeetingRpcService";
import { queueMeetingInvitationsAtomic, updateParticipantRsvpAtomic, queueMeetingReminderAtomic,
 publishBoardPackAtomic } from "../../../src/app/services/meetings/preMeetingLifecycleService";
import { logActionFollowUpAtomically, submitMinutesReviewAtomically, endMeetingAtomically,
 publishMinutesAtomically, archiveMeetingAtomically } from "../../../src/app/services/meetings/postMeetingLifecycleService";
const e=process.env;
assert.equal(resolveConvaySupabaseUrl(),"http://127.0.0.1:54321");
assert.ok(e.CONVAY_DISPOSABLE_SUPABASE_ANON_KEY && e.CONVAY_SQL10_EMAIL && e.CONVAY_SQL10_PASSWORD);
const dom=new JSDOM("",{url:"http://127.0.0.1:54321/"});
Object.defineProperty(globalThis,"window",{value:dom.window,configurable:true});
Object.defineProperty(globalThis,"localStorage",{value:dom.window.localStorage,configurable:true});
Object.defineProperty(globalThis,"sessionStorage",{value:dom.window.sessionStorage,configurable:true});
const fixtures=JSON.parse(e.CONVAY_SQL10_FIXTURES!);
let failures=0;
async function probe(label:string,fn:()=>Promise<unknown>){
 try {
  await fn();
  // Successful transport is not a durable receipt. Python checks SQL readback
  // independently for every request (including after failed probes).
  console.log("SQL10_FRONTEND_TRANSPORT_OK",label);
 } catch(error){
  failures++;
  const f=error as {sqlState?:string;code?:string;message?:string};
  console.error("SQL10_FRONTEND_TRANSPORT_FAIL",label,f.sqlState||f.code||"unknown",(f.message||"unknown").slice(0,240));
 }
}
async function run(){
 const profile=await convayAuth.signIn(e.CONVAY_SQL10_EMAIL!,e.CONVAY_SQL10_PASSWORD!,false);
 const recordId=e.CONVAY_SQL10_RECORD!, userId=e.CONVAY_SQL10_USER!, participantId=e.CONVAY_SQL10_PARTICIPANT!;
 assert.equal(profile.user_id,userId);
 const restored=await convayAuth.restore();
 assert.equal(restored?.user_id,userId);
 console.log("SQL10_REAL_CLIENT_SESSION_PASS");
 const roster=await preMeetingRpcService.readRoster({tenantId:null,recordId});
 assert.equal(roster.status,"ok");
 if(roster.status!=="ok") throw new Error("Roster unavailable");
 assert.ok(roster.data.participants.some(p=>p.user_id===userId));
 assert.ok(roster.data.revision);
 const correct=await preMeetingRpcService.managePreMeeting({action:"queue",tenantId:null,recordId,requestId:randomUUID(),
  payload:{meeting_revision:roster.data.revision,user_ids:[userId]}});
 assert.equal(correct.status,"ok");
 if(correct.status!=="ok") throw new Error("Queue unavailable");
 assert.equal(correct.data.raw.provider_configured,false);
 const read=await preMeetingRpcService.managePreMeeting({action:"read_invitations",tenantId:null,recordId,payload:{}});
 assert.equal(read.status,"ok");
 if(read.status!=="ok") throw new Error("Read unavailable");
 assert.ok(read.data.items?.some(x=>x.user_id===userId));
 console.log("SQL10_REAL_CLIENT_AUTH_ROSTER_QUEUE_READBACK_PASS");
 await probe("invitation_queue",async()=>{
  const result=await queueMeetingInvitationsAtomic({tenantId:null,recordId,meetingId:recordId,meetingTitle:"Local SQL10",
    requestId:fixtures.requests.invitation,channel:"Email",note:"SQL10",actorName:"Local fixture",
    participants:[{id:participantId,participant_id:participantId,name:"Local fixture"}],
    participantLinks:[],existingRsvps:[],hasMeetingRecord:true});
  assert.equal(result.viaRpc,true);
 });
 await probe("rsvp_response",async()=>{
  const result=await updateParticipantRsvpAtomic({tenantId:null,recordId,meetingId:recordId,
   requestId:fixtures.requests.rsvp,rsvpId:fixtures.rsvp,participantId,response:"Accepted",declineReason:"",proxyNominee:""});
  assert.equal(result.viaRpc,true);
 });
 await probe("reminder_queue",async()=>{
  const result=await queueMeetingReminderAtomic({tenantId:null,recordId,meetingId:recordId,meetingTitle:"Local SQL10",
   requestId:fixtures.requests.reminder,hoursBefore:24,channel:"Email",targetScope:"All Meeting Participants",
   targetCount:1,message:"SQL10 reminder",actorName:"Local fixture"});
  assert.equal(result.viaRpc,true);
 });
 await probe("pack_freeze",async()=>{
  const result=await publishBoardPackAtomic({tenantId:fixtures.pack_tenant,meetingId:fixtures.pack_meeting,
   meetingTitle:"Local SQL10",packId:fixtures.pack,requestId:fixtures.requests.pack,
   attachedCount:1,accessPolicy:"Meeting Participants",notifyRecipients:false,distributionNote:"",actorName:"Local fixture"});
  assert.equal(result.viaRpc,true);
 });
 await probe("action_progress",()=>logActionFollowUpAtomically({meetingId:fixtures.progress_meeting,
  actionRecordId:fixtures.action,actionId:fixtures.action,nextStatus:"In Progress",progressPct:60,
  note:"SQL10 progress",actorName:"Local fixture",requestId:fixtures.requests.progress}));
 await probe("minutes_review",()=>submitMinutesReviewAtomically({meetingId:fixtures.review_meeting,
  minutesRecordId:fixtures.review_minutes,minutesId:fixtures.review_minutes,currentStatus:"Draft",currentVersion:"1.0",
  decision:"advance",comment:"",attestation:"SQL10 review",actorName:"Local fixture",requestId:fixtures.requests.review}));
 await probe("physical_adjourn",()=>endMeetingAtomically({recordId:fixtures.adjourn_meeting,actorUserId:userId,
  closingNote:"SQL10 closure",sealAttendance:true,openAttendanceIds:[fixtures.adjourn_attendance],
  activeSessionIds:[fixtures.adjourn_session]}));
 await probe("minutes_publication",()=>publishMinutesAtomically({recordId:fixtures.publish_meeting,meetingId:fixtures.publish_meeting,
  meetingTitle:"SQL10 publication",meetingApprovalStatus:"Awaiting Minutes",minutesRecordId:fixtures.publish_minutes,
  minutesId:fixtures.publish_minutes,minutesStatus:"Signed",audience:"All Meeting Participants",recipientCount:1,
  note:"SQL10 publication",actorName:"Local fixture",requestId:fixtures.requests.publish}));
 await probe("archive",()=>archiveMeetingAtomically({recordId:fixtures.archive_meeting,meetingId:fixtures.archive_meeting,
  signedMinutesIds:[fixtures.archive_minutes],retentionYears:7,legalHoldNote:"Preserve retention",
  actorName:"Local fixture",requestId:fixtures.requests.archive}));
 // Negative selection probes: a failed or empty mapping must never widen
 // the recipient set to every saved participant. Real queue is local-only.
 async function rejectRecipientIntent(label:string,fn:()=>Promise<unknown>) {
  try { await fn(); failures++; console.error("SQL10_RECIPIENT_SCOPE_FAIL",label,"unexpected mutation"); }
  catch { console.log("SQL10_RECIPIENT_SCOPE_REJECTED",label); }
 }
 await rejectRecipientIntent("unknown_invitation_recipient",()=>queueMeetingInvitationsAtomic({
  tenantId:null,recordId,meetingId:recordId,meetingTitle:"Local SQL10",
  requestId:fixtures.requests.invitation_unknown,channel:"Email",note:"SQL10 invalid recipient",
  actorName:"Local fixture",participants:[{id:"UNKNOWN-LOCAL-PARTICIPANT",participant_id:"UNKNOWN-LOCAL-PARTICIPANT",name:"Unknown fixture"}],
  participantLinks:[],existingRsvps:[],hasMeetingRecord:true
 }));
 await rejectRecipientIntent("empty_pending_rsvp_reminder",()=>queueMeetingReminderAtomic({
  tenantId:null,recordId,meetingId:recordId,meetingTitle:"Local SQL10",
  requestId:fixtures.requests.reminder_no_pending,hoursBefore:24,channel:"Email",
  targetScope:"Pending RSVPs",targetCount:0,message:"SQL10 invalid empty scope",actorName:"Local fixture"
 }));
 // Additive journey: two real actors, two frozen packs, one outstanding recipient.
 const doc=fixtures.document_reminder;
 assert.ok(doc && doc.request_id);
 await probe("multi_actor_document_reminder",async()=>{
  const result=await queueMeetingReminderAtomic({tenantId:doc.tenant_id,recordId:doc.record_id,
    meetingId:doc.record_id,meetingTitle:"Local SQL10 document acknowledgement",requestId:doc.request_id,
    hoursBefore:24,channel:"Email",targetScope:"Unacknowledged Documents",
    targetCount:1,message:"SQL10 exact document reminder",actorName:"Local fixture"});
  assert.equal(result.viaRpc,true);
  assert.equal(result.queuedCount,1);
 });
 if(failures) process.exitCode=1;
}
run().catch(error=>{console.error("SQL10_REAL_CLIENT_FAIL",error instanceof Error?error.message:"unknown");process.exitCode=1;})
 .finally(()=>dom.window.close());
