// Real frontend service serialization against the same disposable Auth/PostgREST stack.
// No HTTP mocking, no hosted credentials, no production URL fallback.
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { convayAuth, resolveConvaySupabaseUrl } from "../../../src/app/services/supabase/convayAuth";
import { preMeetingRpcService } from "../../../src/app/services/meetings/preMeetingRpcService";
import { queueMeetingInvitationsAtomic } from "../../../src/app/services/meetings/preMeetingLifecycleService";
const e=process.env;
assert.equal(resolveConvaySupabaseUrl(),"http://127.0.0.1:54321");
assert.ok(e.CONVAY_DISPOSABLE_SUPABASE_ANON_KEY && e.CONVAY_SQL10_EMAIL && e.CONVAY_SQL10_PASSWORD);
function storage(){const m=new Map<string,string>();return {getItem:(k:string)=>m.get(k)??null,setItem:(k:string,v:string)=>m.set(k,v),removeItem:(k:string)=>m.delete(k),clear:()=>m.clear()};}
Object.defineProperty(globalThis,"localStorage",{value:storage(),configurable:true});
Object.defineProperty(globalThis,"sessionStorage",{value:storage(),configurable:true});
async function run(){
 await convayAuth.signIn(e.CONVAY_SQL10_EMAIL!,e.CONVAY_SQL10_PASSWORD!,false);
 const recordId=e.CONVAY_SQL10_RECORD!, userId=e.CONVAY_SQL10_USER!, participantId=e.CONVAY_SQL10_PARTICIPANT!;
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
 try {
  const result=await queueMeetingInvitationsAtomic({tenantId:null,recordId,meetingId:recordId,meetingTitle:"Local SQL10",
    requestId:randomUUID(),channel:"Email",note:"SQL10",actorName:"Local fixture",
    participants:[{id:participantId,participant_id:participantId,name:"Local fixture"}],
    participantLinks:[],existingRsvps:[],hasMeetingRecord:true});
  assert.equal(result.viaRpc,true);
  console.log("SQL10_HIGH_LEVEL_INVITATION_QUEUE_PASS");
 } catch (error) {
  const failure=error as {sqlState?:string;code?:string;message?:string};
  console.error("SQL10_HIGH_LEVEL_INVITATION_QUEUE_FAIL",failure.sqlState||failure.code||"unknown",failure.message);
  process.exitCode=1;
 }
}
run().catch(error=>{console.error("SQL10_REAL_CLIENT_FAIL",error instanceof Error?error.message:"unknown");process.exitCode=1;});
