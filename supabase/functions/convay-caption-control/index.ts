import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { AgentDispatchClient, RoomServiceClient } from "npm:livekit-server-sdk@2.19.2";
import { createCaptionControlHandler, type CaptionCommand, type ProviderProof } from "./control.ts";
import { createCaptionDispatchPollHandler,verifyCaptionWorkerJob,type CaptionDispatchDeps,type DispatchEvidence } from "./dispatch.ts";
const supabaseUrl=Deno.env.get("SUPABASE_URL")??"";
const serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??"";
const workerToken=Deno.env.get("CONVAY_CAPTION_WORKER_TOKEN")??"";
const url=Deno.env.get("LIVEKIT_URL")??"";
const key=Deno.env.get("LIVEKIT_API_KEY")??"";
const secret=Deno.env.get("LIVEKIT_API_SECRET")??"";
/** Explicitly disabled until reviewed SQL, authorized credentials, actual
 * entitlement/consent, installed scheduler and provider acceptance. */
const enabled=Deno.env.get("CONVAY_CAPTION_CONTROL_ENABLED")==="true" && /^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(supabaseUrl)
  && /^wss:\/\/[a-z0-9.-]+(?::\d+)?\/?$/i.test(url) && !!serviceKey && !!key && !!secret;
const host=url.replace(/^wss:/i,"https:");
async function rpc(name:string,payload:Record<string,unknown>):Promise<unknown>{
  const result=await fetch(supabaseUrl+"/rest/v1/rpc/"+name,{
    method:"POST",cache:"no-store",redirect:"error",signal:AbortSignal.timeout(3000),
    headers:{apikey:serviceKey,Authorization:"Bearer "+serviceKey,"Content-Type":"application/json"},body:JSON.stringify(payload)
  });
  if(!result.ok)throw new Error("Caption SQL proof unavailable.");
  return await result.json();
}
// LiveKit protobuf: TrackType AUDIO=0; TrackSource MICROPHONE=2; ParticipantKind AGENT=4.
const mic=(t:{type:number;source:number})=>t.type===0&&t.source===2;
async function loadMembers(roomName:string){
  const client=new RoomServiceClient(host,key,secret);
  const rooms=await client.listRooms([roomName]);
  if(rooms.length!==1||rooms[0].name!==roomName)throw new Error("Caption room unavailable.");
  const participants=await client.listParticipants(roomName);
  return participants.filter(p=>{
    if(/^cv-user-[0-9a-f]{40}$/.test(p.identity))return true;
    if(p.kind!==4||p.tracks.some(mic))throw new Error("Unrecognized room participant.");
    return false;
  });
}
type ActualDispatch=Awaited<ReturnType<AgentDispatchClient["createDispatch"]>>;
function providerEvidence(d:ActualDispatch):DispatchEvidence{
  return {id:d.id,room:d.room,agentName:d.agentName,metadata:d.metadata,deleted:!!d.state&&d.state.deletedAt>0n,
    jobs:(d.state?.jobs??[]).map(j=>({id:j.id,dispatchId:j.dispatchId,room:j.room?.name??"",agentName:j.agentName,metadata:j.metadata}))};
}
const dispatchDeps:CaptionDispatchDeps={
  workerToken,enabled,
  pending:limit=>rpc("convay_caption_pending",{p_limit:limit}),
  purge:limit=>rpc("convay_caption_purge_expired",{p_limit:limit}),
  async roster(roomName){return (await loadMembers(roomName)).map(p=>p.identity);},
  claim:(w,identities)=>rpc("convay_caption_claim_dispatch",{p_id:w.captureId,p_room:w.roomName,p_session:w.sessionId,p_language:w.language,p_identities:identities}),
  bind:(s,id,job)=>rpc("convay_caption_bind_dispatch",{p_id:s.captureId,p_room:s.roomName,p_session:s.sessionId,p_dispatch:id,p_job:job}),
  close:(w,id)=>rpc("convay_caption_close_dispatch",{p_id:w.captureId,p_room:w.roomName,p_session:w.sessionId,p_dispatch:id}),
  async list(roomName){return (await new AgentDispatchClient(host,key,secret).listDispatch(roomName)).map(providerEvidence);},
  async create(roomName,metadata){return providerEvidence(await new AgentDispatchClient(host,key,secret).createDispatch(roomName,"convay-captions",{metadata}));},
  async remove(roomName,id){await new AgentDispatchClient(host,key,secret).deleteDispatch(id,roomName);},
};
async function providerProof(command:CaptionCommand):Promise<ProviderProof>{
  // The actual provider identifies the exact named dispatch and assigned job.
  // This is not a job ID taken on faith from the worker request.
  await verifyCaptionWorkerJob(dispatchDeps,command);
  const members=await loadMembers(command.roomName);
  const matched=members.filter(p=>p.identity===command.speakerIdentity);
  const trackConfirmed=!!command.trackSid&&matched.length===1&&matched[0].tracks.filter(t=>t.sid===command.trackSid&&mic(t)).length===1;
  return {identities:members.map(p=>p.identity),trackConfirmed};
}
const control=createCaptionControlHandler({
  workerToken,enabled,providerProof,
  sqlControl:(command,proof)=>rpc("convay_caption_control",{p_command:command,p_provider_identities:proof.identities,p_provider_track_confirmed:proof.trackConfirmed}),
});
const poll=createCaptionDispatchPollHandler(dispatchDeps);
Deno.serve(request=>new URL(request.url).pathname.endsWith("/poll")?poll(request):control(request));
