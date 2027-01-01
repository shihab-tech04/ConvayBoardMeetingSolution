import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { RoomServiceClient } from "npm:livekit-server-sdk@2.19.2";
import { createLiveKitRecordingTransport, type RecordingProviderConfig } from "../convay-livekit/livekitRecordingEgress.ts";
import { createRecordingControlHandler,createRecordingPollHandler,createRecordingRetentionHandler,type RecordingControlDeps } from "./control.ts";
import type { RecordingEgressTransport, PrivateObjectEvidence } from "../convay-livekit/recordingProvider.ts";

const env=(name:string)=>Deno.env.get(name)??"";
const origin=env("SUPABASE_URL"),serviceKey=env("SUPABASE_SERVICE_ROLE_KEY"),token=env("CONVAY_RECORDING_WORKER_TOKEN");
const config:RecordingProviderConfig={
  livekitUrl:env("LIVEKIT_URL"),livekitApiKey:env("LIVEKIT_API_KEY"),livekitApiSecret:env("LIVEKIT_API_SECRET"),
  storageEndpoint:env("CONVAY_RECORDING_S3_ENDPOINT"),storageRegion:env("CONVAY_RECORDING_S3_REGION"),
  storageAccessKey:env("CONVAY_RECORDING_S3_ACCESS_KEY"),storageSecretKey:env("CONVAY_RECORDING_S3_SECRET_KEY"),
  supabaseProjectRef:/^https:\/\/([a-z0-9]{20})\.supabase\.co$/.exec(origin)?.[1]??"",
};
let transport:RecordingEgressTransport={async list(){throw Error("Disabled");},async start(){throw Error("Disabled");},async stop(){throw Error("Disabled");}};
let configured=false;
if(env("CONVAY_RECORDING_CONTROL_ENABLED")==="true"&&config.supabaseProjectRef&&serviceKey&&token.length>=32){
  try{transport=createLiveKitRecordingTransport(config);configured=true;}catch{/* disabled */}
}
const headers={apikey:serviceKey,Authorization:"Bearer "+serviceKey};
async function rpc(name:string,payload:Record<string,unknown>):Promise<unknown>{
  const res=await fetch(origin+"/rest/v1/rpc/"+name,{method:"POST",headers:{...headers,"Content-Type":"application/json"},
    redirect:"error",cache:"no-store",signal:AbortSignal.timeout(3000),body:JSON.stringify(payload)});
  if(!res.ok)throw Error("Recording SQL proof unavailable");
  return await res.json();
}
async function privateBucket():Promise<boolean>{
  const res=await fetch(origin+"/storage/v1/bucket/convay-recordings",{headers,redirect:"error",cache:"no-store",signal:AbortSignal.timeout(3000)});
  if(!res.ok)return false;
  const body=await res.json();return body?.id==="convay-recordings"&&body.public===false;
}
async function verifyPrivateObject(objectKey:string):Promise<PrivateObjectEvidence|null>{
  if(!await privateBucket()||!/^(?:legacy|tenant\/[0-9a-f-]{36})\/cv-room-[0-9a-f]{40}\/[0-9a-f-]{36}\.mp4$/.test(objectKey))return null;
  const path=objectKey.split("/").map(encodeURIComponent).join("/");
  const res=await fetch(origin+"/storage/v1/object/authenticated/convay-recordings/"+path,{method:"HEAD",headers,redirect:"error",cache:"no-store",signal:AbortSignal.timeout(3000)});
  const size=Number(res.headers.get("Content-Length")),contentType=res.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
  if(!res.ok||contentType!=="video/mp4"||!Number.isSafeInteger(size)||size<=0)return null;
  return {objectKey,contentType,sizeBytes:size,privateBucket:true};
}
// This endpoint is service-only, disabled by default, and is not a new
// client-side meeting panel. Do not activate without real admission/consent
// enforcement, configured entitlement, trusted dispatch/watchdog and retention.
const deps:RecordingControlDeps={
  enabled:configured,workerToken:token,transport,privateBucket,verifyPrivateObject,
  async providerIdentities(roomName){
    const client=new RoomServiceClient(config.livekitUrl.replace(/^wss:/i,"https:"),config.livekitApiKey,config.livekitApiSecret);
    const rooms=await client.listRooms([roomName]);if(rooms.length!==1||rooms[0].name!==roomName)throw Error("Room unavailable");
    const members=await client.listParticipants(roomName);
    if(members.some(p=>!/^cv-user-[0-9a-f]{40}$/.test(p.identity)))throw Error("Unrecognized recording participant");
    return members.map(p=>p.identity);
  },
  authorize:(c,ids)=>rpc("convay_recording_authorize",{p_id:c.reservationId,p_room:c.roomName,p_session:c.sessionId,p_action:c.action,p_identities:ids}),
  bind:(c,id)=>rpc("convay_recording_bind",{p_id:c.reservationId,p_room:c.roomName,p_session:c.sessionId,p_provider:id}),
  observe:(c,e,s)=>rpc("convay_recording_observe",{p_id:c.reservationId,p_room:c.roomName,p_session:c.sessionId,p_provider:e.egressId,p_status:e.status,
    p_backup:e.backupStorageUsed??null,p_object_key:s?.objectKey??null,p_content_type:s?.contentType??null,p_size:s?.sizeBytes??null,p_private:s?.privateBucket??null}),
};
const control=createRecordingControlHandler(deps);
const poll=createRecordingPollHandler(deps,limit=>rpc("convay_recording_pending",{p_limit:limit}));
const retention=createRecordingRetentionHandler({
  // A separate explicit release gate: the provisioned storage must be
  // verified private, non-versioned, with actual contractual expiry and no
  // unhandled backup copies or hold obligations. Never enable by default.
  enabled:configured&&env("CONVAY_RECORDING_ERASURE_ENABLED")==="true",
  workerToken:token,privateBucket,
  expired:limit=>rpc("convay_recording_expired_objects",{p_limit:limit}),
  async eraseAndVerifyAbsent(key){
    if(!await privateBucket())return false;
    const path=key.split("/").map(encodeURIComponent).join("/");
    const exists=()=>fetch(origin+"/storage/v1/object/authenticated/convay-recordings/"+path,{method:"HEAD",headers,redirect:"error",cache:"no-store",signal:AbortSignal.timeout(3000)});
    const before=await exists();
    if(before.status===404)return await privateBucket();
    if(!before.ok)return false;
    const result=await fetch(origin+"/storage/v1/object/convay-recordings",{method:"DELETE",headers:{...headers,"Content-Type":"application/json"},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(3000),body:JSON.stringify({prefixes:[key]})});
    // A lost/failed DELETE receipt leaves the work unresolved; the next
    // attempt independently proves absence without guessing. No prefixes
    // are supplied other than the exact immutable MP4 object name.
    if(!result.ok)return false;
    return (await exists()).status===404&&await privateBucket();
  },
  confirm:w=>rpc("convay_recording_confirm_absent",{p_id:w.reservationId,p_room:w.roomName,p_session:w.sessionId,p_object_key:w.objectKey,p_absent:true}),
});
Deno.serve(request=>{
 const path=new URL(request.url).pathname;
 return path.endsWith("/erasure-poll")?retention(request):path.endsWith("/poll")?poll(request):control(request);
});
