import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { RoomServiceClient } from "npm:livekit-server-sdk@2.19.2";
import { createCaptionControlHandler, type CaptionCommand, type ProviderProof } from "./control.ts";

const supabaseUrl=Deno.env.get("SUPABASE_URL")??"";
const serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??"";
const workerToken=Deno.env.get("CONVAY_CAPTION_WORKER_TOKEN")??"";
const url=Deno.env.get("LIVEKIT_URL")??"";
const key=Deno.env.get("LIVEKIT_API_KEY")??"";
const secret=Deno.env.get("LIVEKIT_API_SECRET")??"";
/** Explicitly disabled until the reviewed SQL stage, authorized credentials,
 * entitlement/consent and actual provider acceptance are complete. */
const enabled=Deno.env.get("CONVAY_CAPTION_CONTROL_ENABLED")==="true" && /^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(supabaseUrl)
  && /^wss:\/\/[a-z0-9.-]+(?::\d+)?\/?$/i.test(url) && !!serviceKey && !!key && !!secret;
async function providerProof(command: CaptionCommand): Promise<ProviderProof> {
  const client=new RoomServiceClient(url.replace(/^wss:/i,"https:"),key,secret);
  const rooms=await client.listRooms([command.roomName]);
  if(rooms.length!==1||rooms[0].name!==command.roomName)throw new Error("Caption room unavailable.");
  const participants=await client.listParticipants(command.roomName);
  // LiveKit protobuf: TrackType AUDIO=0; TrackSource MICROPHONE=2; ParticipantKind AGENT=4.
  // Never subscribe to a provider agent or an unknown human identity.
  const mic=(t:{type:number;source:number})=>t.type===0&&t.source===2;
  const members=participants.filter(p=>{
    if(/^cv-user-[0-9a-f]{40}$/.test(p.identity))return true;
    if(p.kind!==4||p.tracks.some(mic))throw new Error("Unrecognized room participant.");
    return false;
  });
  const matched=members.filter(p=>p.identity===command.speakerIdentity);
  const trackConfirmed=!!command.trackSid&&matched.length===1&&matched[0].tracks.filter(t=>t.sid===command.trackSid&&mic(t)).length===1;
  return {identities:members.map(p=>p.identity),trackConfirmed};
}
Deno.serve(createCaptionControlHandler({
  workerToken,enabled,providerProof,
  async sqlControl(command,proof) {
    const result=await fetch(supabaseUrl+"/rest/v1/rpc/convay_caption_control",{
      method:"POST",cache:"no-store",redirect:"error",signal:AbortSignal.timeout(3000),
      headers:{apikey:serviceKey,Authorization:"Bearer "+serviceKey,"Content-Type":"application/json"},
      body:JSON.stringify({p_command:command,p_provider_identities:proof.identities,p_provider_track_confirmed:proof.trackConfirmed}),
    });
    if(!result.ok)throw new Error("Caption SQL proof unavailable.");
    return await result.json();
  },
}));
