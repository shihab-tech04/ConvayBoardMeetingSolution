import {createStudioStorageTransport,StudioStorageFailure,type StudioStorageClaim} from "./agenda_studio_storage_transport.ts";
type Deps={
 claim:(token:string,method:"GET"|"PUT")=>Promise<StudioStorageClaim>;
 transport:ReturnType<typeof createStudioStorageTransport>;
};
const headers={"Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff","Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":"GET,PUT,OPTIONS","Access-Control-Allow-Headers":"content-type","Access-Control-Max-Age":"300"};
const reply=(code:number,data:unknown)=>new Response(JSON.stringify(data),{status:code,headers:{...headers,"Content-Type":"application/json"}});
const identity=(c:StudioStorageClaim)=>JSON.stringify([c.tenant_id,c.root_id,c.version_no,c.actor_id,c.item_id,c.kind,c.link_id,c.bucket,c.storage_path,c.storage_version,c.bytes,c.mime_type,c.sha256,c.expires_at]);
async function uploadBytes(r:Request,n:number){
 if(!Number.isSafeInteger(n)||n<1||n>15*1024*1024||!r.body)throw new StudioStorageFailure("VALIDATION");
 const len=r.headers.get("content-length");if(len!==null&&(!/^\d+$/.test(len)||Number(len)!==n))throw new StudioStorageFailure("VALIDATION");
 const reader=r.body.getReader();const out=new Uint8Array(n);let offset=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;if(offset+value.length>n){await reader.cancel();throw new StudioStorageFailure("VALIDATION");}out.set(value,offset);offset+=value.length;}}
 finally{reader.releaseLock();}
 if(offset!==n)throw new StudioStorageFailure("VALIDATION");return out;
}
export function createAgendaTransferHandler(deps:Deps){
 return async (r:Request):Promise<Response>=>{
  if(r.method==="OPTIONS")return new Response(null,{status:204,headers});
  if(r.method!=="GET"&&r.method!=="PUT")return reply(405,{code:"METHOD_NOT_ALLOWED"});
  const url=new URL(r.url);const token=url.searchParams.get("ticket");
  if(!token||!/^[0-9a-f]{64}$/.test(token)||Array.from(url.searchParams.keys()).length!==1)return reply(403,{code:"FORBIDDEN"});
  try{
   const c=await deps.claim(token,r.method);
   if(r.method==="PUT"){
    if((c.kind!=="upload"&&c.kind!=="verify")||r.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!==c.mime_type)throw new StudioStorageFailure("VALIDATION");
    const supplied=await uploadBytes(r,c.bytes);
    if(c.kind==="verify"){
     if(c.bucket!=="agenda-staging"||!c.upload_id)throw new StudioStorageFailure("FORBIDDEN");
     const recovered=await deps.transport.readForVerification(async()=>await deps.claim(token,"PUT"));
     if(identity(recovered.claim)!==identity(c)||recovered.bytes.length!==supplied.length||recovered.bytes.some((v,i)=>v!==supplied[i]))throw new StudioStorageFailure("INVALID_STATE");
     return reply(200,{stored:true});
    }
    const result=await deps.transport.writeReserved(c,supplied);
    if(result.stored!==true)return reply(503,{code:"UNKNOWN_COMMIT"});
    // A provider write is not the attachment-complete business transaction.
    return reply(200,{stored:true});
   }
   if(c.kind!=="download")throw new StudioStorageFailure("FORBIDDEN");
   const bytes=await deps.transport.readPinned(c,async()=>identity(await deps.claim(token,"GET"))===identity(c));
   return new Response(new Uint8Array(bytes),{status:200,headers:{...headers,"Content-Type":c.mime_type,"Content-Disposition":"attachment","Content-Length":String(bytes.length)}});
  }catch(e){
   const code=e instanceof StudioStorageFailure?e.code:"DEPENDENCY_UNAVAILABLE";
   const status=code==="FORBIDDEN"?403:code==="VALIDATION"?400:code==="INVALID_STATE"?409:503;
   return reply(status,{code});
  }
 };
}
