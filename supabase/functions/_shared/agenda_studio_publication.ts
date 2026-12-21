// C07/C08 service-only publication transport; no browser path, overwrite or fake receipt.
type Json=Record<string,unknown>;
const object=(x:unknown):x is Json=>!!x&&typeof x==="object"&&!Array.isArray(x);
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sha=/^[0-9a-f]{64}$/;
const id=/^[A-Za-z0-9_-]{1,160}$/;
const max=15*1024*1024;
const hex=(x:Uint8Array)=>Array.from(x,v=>v.toString(16).padStart(2,"0")).join("");
const digest=async(x:Uint8Array)=>hex(new Uint8Array(await crypto.subtle.digest("SHA-256",new Uint8Array(x))));
function b64(x:Uint8Array){let s="";for(let i=0;i<x.length;i+=32768)s+=String.fromCharCode(...x.subarray(i,i+32768));return btoa(s);}
type Claim={tenant_id:string;upload_id:string;root_id:string;version_no:number;document_id:string;document_version_id:string;source_bucket:"agenda-staging";destination_bucket:"convay-documents";source_path:string;destination_path:string;source_version:string;sha256:string;bytes:number;mime_type:string;claim_sha256:string};
type Deps={rpc:(name:string,args:Json)=>Promise<unknown>;read:(bucket:string,path:string,bytes:number,mime:string)=>Promise<Uint8Array>;write:(bucket:string,path:string,bytes:Uint8Array,mime:string)=>Promise<void>};
function claim(x:unknown,t:string,u:string):Claim{
 if(!object(x)||x.tenant_id!==t||x.upload_id!==u||typeof x.root_id!=="string"||!x.root_id||x.root_id.length>180||!Number.isSafeInteger(x.version_no)||Number(x.version_no)<1||
 typeof x.document_id!=="string"||!id.test(x.document_id)||typeof x.document_version_id!=="string"||!id.test(x.document_version_id)||
 x.source_bucket!=="agenda-staging"||x.destination_bucket!=="convay-documents"||x.source_path!==t+"/"+hex(new TextEncoder().encode(x.root_id))+"/"+u+"/original"||
 x.destination_path!==x.document_id+"/"+x.document_version_id+"/original/"+u||typeof x.source_version!=="string"||!x.source_version||
 typeof x.sha256!=="string"||!sha.test(x.sha256)||typeof x.claim_sha256!=="string"||!sha.test(x.claim_sha256)||!Number.isSafeInteger(x.bytes)||Number(x.bytes)<1||Number(x.bytes)>max||
 typeof x.mime_type!=="string"||!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(x.mime_type))throw Error("Invalid trusted publication claim");
 return x as unknown as Claim;
}
function receipt(x:unknown,t:string,u:string,c?:Claim,version?:string):Json{
 if(!object(x)||x.state!=="registered"||x.tenant_id!==t||x.upload_id!==u||typeof x.document_id!=="string"||!id.test(x.document_id)||typeof x.document_version_id!=="string"||!id.test(x.document_version_id)||typeof x.sha256!=="string"||!sha.test(x.sha256)||typeof x.destination_version!=="string"||!x.destination_version||
 (c&&(x.root_id!==c.root_id||x.version_no!==c.version_no||x.document_id!==c.document_id||x.document_version_id!==c.document_version_id||x.sha256!==c.sha256||x.destination_path!==c.destination_path||x.destination_version!==version)))throw Error("Invalid registration receipt");
 return x;
}
export async function publishAgendaAttachment(deps:Deps,t:string,u:string):Promise<Json>{
 if(!uuid.test(t)||!uuid.test(u))throw Error("Invalid publication identity");
 const args={p_tenant:t,p_upload:u};
 const resolve=()=>deps.rpc("convay_agenda_publication_verified",{...args,p_stage:"resolve"});
 const first=await resolve();if(!object(first))throw Error("Invalid publication response");
 if("receipt" in first)return receipt(first.receipt,t,u);
 const c=claim(first.claim,t,u), proof={...args,p_claim_sha256:c.claim_sha256};
 const inspect=()=>deps.rpc("convay_agenda_publication_destination_version",proof);
 const verify=async(b:Uint8Array)=>{if(b.length!==c.bytes||await digest(b)!==c.sha256)throw Error("Publication bytes differ");};
 try{
  const source=await deps.read(c.source_bucket,c.source_path,c.bytes,c.mime_type);await verify(source);
  const fresh=await resolve();if(!object(fresh))throw Error("Invalid refreshed claim");
  if("receipt" in fresh)return receipt(fresh.receipt,t,u);
  if(claim(fresh.claim,t,u).claim_sha256!==c.claim_sha256)throw Error("Publication claim changed");
  let version=await inspect();
  if(version===null){
   // A write may have succeeded despite an error. Recover only by exact readback.
   try{await deps.write(c.destination_bucket,c.destination_path,source,c.mime_type);}catch{/* inspect below */}
   version=await inspect();
  }
  if(typeof version!=="string"||!version||version.length>180)throw Error("Destination version unavailable");
  const copied=await deps.read(c.destination_bucket,c.destination_path,c.bytes,c.mime_type);await verify(copied);
  if(await inspect()!==version)throw Error("Destination version changed");
  const result=await deps.rpc("convay_agenda_publication_verified",{...proof,p_stage:"commit",p_destination_version:version,p_bytes_b64:b64(copied)});
  if(!object(result))throw Error("Unknown registration outcome");
  return receipt(result.receipt,t,u,c,version);
 }catch(e){
  // A lost commit response is recovered by the same claim; never overwrite/delete.
  try{const r=await deps.rpc("convay_agenda_publication_verified",{...proof,p_stage:"retry"});if(object(r)&&"receipt" in r)return receipt(r.receipt,t,u);}catch{/* caller may recover via resolve */}
  throw e;
 }
}
export async function publishDueAgendaAttachments(deps:Deps,limit:number):Promise<Json>{
 if(!Number.isInteger(limit)||limit<1||limit>3)throw Error("Invalid batch limit");
 const rows=await deps.rpc("convay_agenda_publication_due",{p_limit:limit});
 if(!Array.isArray(rows)||rows.length>limit||rows.some(r=>!object(r)||typeof r.tenant_id!=="string"||!uuid.test(r.tenant_id)||typeof r.upload_id!=="string"||!uuid.test(r.upload_id)))throw Error("Invalid due queue");
 const keys=rows.map(r=>r.tenant_id+"/"+r.upload_id);if(new Set(keys).size!==keys.length)throw Error("Duplicate due claim");
 const outcomes=await Promise.allSettled(rows.map(r=>publishAgendaAttachment(deps,r.tenant_id,r.upload_id)));
 return {selected:rows.length,registered:outcomes.filter(r=>r.status==="fulfilled").length,pending:outcomes.filter(r=>r.status==="rejected").length};
}
// C14: reuse the existing service-only worker transport for bounded in-app
// notification recovery. The SQL RPC rechecks activation and recipient access.
// No caller-supplied recipient, tenant, message, provider or destination.
export async function retryAgendaNotifications(rpc:Deps["rpc"],limit:number):Promise<Json>{
 if(!Number.isInteger(limit)||limit<1||limit>100)throw Error("Invalid notification retry limit");
 const result=await rpc("convay_agenda_notification_retry",{p_limit:limit});
 if(!object(result))throw Error("Invalid notification recovery receipt");
 const fields=["attempted","sent","retry","suppressed"] as const;
 if(fields.some(k=>typeof result[k]!=="number"||!Number.isSafeInteger(result[k])||Number(result[k])<0||Number(result[k])>limit)||
    Number(result.attempted)!==Number(result.sent)+Number(result.retry)+Number(result.suppressed))
  throw Error("Inconsistent notification recovery receipt");
 return {attempted:result.attempted,sent:result.sent,retry:result.retry,suppressed:result.suppressed};
}
export function createAgendaPublicationServer(config:{origin:string;serviceKey:string;fetcher?:typeof fetch}){
 const url=new URL(config.origin);if(url.protocol!=="https:"||url.pathname!=="/"||url.username||url.password||url.search||url.hash||!config.serviceKey)throw Error("Invalid publication configuration");
 const origin=url.origin,key=config.serviceKey,send=config.fetcher??fetch;
 const headers=()=>new Headers({apikey:key,Authorization:"Bearer "+key});
 const path=(bucket:string,p:string)=>origin+"/storage/v1/object/"+bucket+"/"+p.split("/").map(encodeURIComponent).join("/");
 const deps:Deps={
  async rpc(name,args){const h=headers();h.set("Content-Type","application/json");const r=await send(origin+"/rest/v1/rpc/"+name,{method:"POST",headers:h,body:JSON.stringify(args),redirect:"error",signal:AbortSignal.timeout(30000)});if(!r.ok){await r.body?.cancel();throw Error("Publication RPC unavailable");}return r.json();},
  async read(bucket,p,n,mime){const r=await send(path("authenticated/"+bucket,p),{headers:headers(),redirect:"error",cache:"no-store",signal:AbortSignal.timeout(30000)});if(!r.ok||r.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!==mime||!r.body){await r.body?.cancel();throw Error("Private object unavailable");}
   const out=new Uint8Array(n);const reader=r.body.getReader();let at=0;try{for(;;){const {done,value}=await reader.read();if(done)break;if(at+value.length>n){await reader.cancel();throw Error("Object size changed");}out.set(value,at);at+=value.length;}}finally{reader.releaseLock();}if(at!==n)throw Error("Object size changed");return out;},
  async write(bucket,p,bytes,mime){const h=headers();h.set("Content-Type",mime);h.set("x-upsert","false");const r=await send(path(bucket,p),{method:"POST",headers:h,body:new Uint8Array(bytes),redirect:"error",signal:AbortSignal.timeout(30000)});await r.body?.cancel();if(!r.ok)throw Error("Unknown object write");}
 };
 return async(req:Request)=>{
  const reply=(status:number,data:unknown)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
  if(req.method!=="POST")return reply(405,{code:"METHOD_NOT_ALLOWED"});
  const bearer=req.headers.get("authorization")?.match(/^Bearer ([^\s]+)$/i)?.[1]??"";
  // The scheduler has a scoped credential. It may drain bounded queues only.
  const x=await digest(new TextEncoder().encode(bearer)),y=await digest(new TextEncoder().encode(key));let diff=0;for(let i=0;i<x.length;i++)diff|=x.charCodeAt(i)^y.charCodeAt(i);
  let scoped=false;
  if(diff!==0){
   if(!/^[a-f0-9]{64}$/.test(bearer))return reply(403,{code:"FORBIDDEN"});
   try{scoped=(await deps.rpc("convay_agenda_worker_authorized_v1",{p_token:bearer}))===true;}
   catch{return reply(403,{code:"FORBIDDEN"});}
   if(!scoped)return reply(403,{code:"FORBIDDEN"});
  }
  try{
   if(!req.body)return reply(400,{code:"VALIDATION"});
   const reader=req.body.getReader();const buf=new Uint8Array(1024);let at=0;
   try{for(;;){const {done,value}=await reader.read();if(done)break;if(at+value.length>buf.length){await reader.cancel();return reply(400,{code:"VALIDATION"});}buf.set(value,at);at+=value.length;}}finally{reader.releaseLock();}
   let input:unknown;try{input=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(buf.subarray(0,at)));}catch{return reply(400,{code:"VALIDATION"});}
   if(object(input)&&Object.keys(input).length===1&&"notification_limit" in input){
    if(typeof input.notification_limit!=="number"||!Number.isInteger(input.notification_limit)||input.notification_limit<1||input.notification_limit>100)return reply(400,{code:"VALIDATION"});
    try{return reply(200,await retryAgendaNotifications(deps.rpc,input.notification_limit));}
    catch{return reply(503,{code:"NOTIFICATION_RECOVERY_PENDING"});}
   }
   if(object(input)&&Object.keys(input).length===1&&"limit" in input){
    if(typeof input.limit!=="number"||!Number.isInteger(input.limit)||input.limit<1||input.limit>3)return reply(400,{code:"VALIDATION"});
    return reply(200,await publishDueAgendaAttachments(deps,input.limit));
   }
   if(scoped)return reply(403,{code:"FORBIDDEN"});
   if(!object(input)||Object.keys(input).length!==2||typeof input.tenant_id!=="string"||!uuid.test(input.tenant_id)||typeof input.upload_id!=="string"||!uuid.test(input.upload_id))return reply(400,{code:"VALIDATION"});
   return reply(200,await publishAgendaAttachment(deps,input.tenant_id,input.upload_id));
  }catch{return reply(503,{code:"PUBLICATION_PENDING"});}
 };
}
