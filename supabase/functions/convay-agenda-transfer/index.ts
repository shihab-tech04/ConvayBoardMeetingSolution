import {createAgendaTransferHandler} from "../_shared/agenda_studio_transfer_gateway.ts";
import {createStudioStorageTransport,StudioStorageFailure,type StudioStorageClaim} from "../_shared/agenda_studio_storage_transport.ts";
const origin=Deno.env.get("SUPABASE_URL")??"";
const serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??"";
const transport=createStudioStorageTransport({origin,serviceKey});
const base=new URL(origin).origin;
Deno.serve(createAgendaTransferHandler({transport,claim:async(token,method)=>{
 const r=await fetch(base+"/rest/v1/rpc/convay_agenda_transfer_claim",{method:"POST",headers:{apikey:serviceKey,Authorization:"Bearer "+serviceKey,"Content-Type":"application/json"},body:JSON.stringify({p_token:token,p_method:method}),redirect:"error",signal:AbortSignal.timeout(10000)});
 if(!r.ok){await r.body?.cancel();throw new StudioStorageFailure(r.status===401||r.status===403?"FORBIDDEN":"DEPENDENCY_UNAVAILABLE");}
 return await r.json() as StudioStorageClaim;
}}));
