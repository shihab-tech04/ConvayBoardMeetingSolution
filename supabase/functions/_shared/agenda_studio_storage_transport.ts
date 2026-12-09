/**
 * C05 trusted server-only Storage byte transport. Not an Edge endpoint.
 * Claims must come from studio_claim_transfer_ticket or an authorized private
 * resolution, never from client JSON. This module neither issues a capability
 * nor marks attachments verified. The private SQL transaction must independently
 * recheck the immutable provider version and security scan before complete/link.
 */
export type StudioStorageClaim = {
  tenant_id: string; root_id: string; kind: "upload"|"download"|"verify";
  upload_id?: string|null; link_id?: string|null;
  actor_id?: string; version_no?: number; item_id?: string; document_id?: string|null; document_version_id?: string|null; file_name?: string;
  bucket: "agenda-staging"|"convay-documents"; storage_path: string;
  storage_version?: string|null; bytes: number; mime_type: string;
  sha256: string; expires_at: string;
};
const MAX=15*1024*1024;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MIMES=new Set(["application/pdf","image/png","image/jpeg","text/plain","text/csv","application/csv",
 "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
 "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
 "application/vnd.openxmlformats-officedocument.presentationml.presentation"]);
export class StudioStorageFailure extends Error {
  constructor(readonly code:"FORBIDDEN"|"VALIDATION"|"DEPENDENCY_UNAVAILABLE"|"UNKNOWN_COMMIT"|"INVALID_STATE"){
    super(code); this.name="StudioStorageFailure";
  }
}
function fail(code:StudioStorageFailure["code"]):never{throw new StudioStorageFailure(code)}
const hex=(b:Uint8Array)=>Array.from(b,x=>x.toString(16).padStart(2,"0")).join("");
async function digest(bytes:Uint8Array){return hex(new Uint8Array(await crypto.subtle.digest("SHA-256",new Uint8Array(bytes))))}
function validate(c:StudioStorageClaim,kind:"upload"|"download"|"verify"){
 if(!c||c.kind!==kind||typeof c.tenant_id!=="string"||!UUID.test(c.tenant_id)||
    typeof c.root_id!=="string"||c.root_id.length<1||c.root_id.length>180||c.root_id!==c.root_id.trim()||
    !Number.isSafeInteger(c.bytes)||c.bytes<1||c.bytes>MAX||!MIMES.has(c.mime_type)||
    typeof c.sha256!=="string"||!/^[0-9a-f]{64}$/.test(c.sha256)||
    typeof c.expires_at!=="string"||!Number.isFinite(Date.parse(c.expires_at))||
    Date.parse(c.expires_at)<=Date.now()||Date.parse(c.expires_at)>Date.now()+300000) fail("FORBIDDEN");
 const p=c.storage_path?.split("/");
 if(!p||p.length!==4)fail("FORBIDDEN");
 if(c.bucket==="agenda-staging"){
   if(p[0]!==c.tenant_id||p[1]!==hex(new TextEncoder().encode(c.root_id))||!UUID.test(p[2])||p[3]!=="original")fail("FORBIDDEN");
   if(kind==="upload"&&(p[2]!==c.upload_id||c.link_id!=null||c.storage_version!=null))fail("FORBIDDEN");
 }else if(c.bucket==="convay-documents"){
   if(kind==="upload"||!p.slice(0,2).every(s=>/^[A-Za-z0-9_-]{1,160}$/.test(s))||p[2]!=="original"||!UUID.test(p[3]))fail("FORBIDDEN");
 }else fail("FORBIDDEN");
 if(kind==="download"&&(!c.link_id||!UUID.test(c.link_id)||typeof c.storage_version!=="string"||!c.storage_version||c.upload_id!=null))fail("FORBIDDEN");
 if(kind==="verify"){
  if(!c.actor_id||!UUID.test(c.actor_id)||!Number.isSafeInteger(c.version_no)||c.version_no!<1||typeof c.item_id!=="string"||!c.item_id||
    !c.file_name||typeof c.storage_version!=="string"||!c.storage_version||c.link_id!=null)fail("FORBIDDEN");
  if(c.bucket==="agenda-staging"&&(p[2]!==c.upload_id||c.document_id!=null||c.document_version_id!=null))fail("FORBIDDEN");
  if(c.bucket==="convay-documents"&&(c.upload_id!=null||p[0]!==c.document_id||p[1]!==c.document_version_id))fail("FORBIDDEN");
 }
 return p.map(encodeURIComponent).join("/");
}
async function readBounded(response:Response,expected:number){
 const length=response.headers.get("content-length");
 if(length!==null&&(!/^\d+$/.test(length)||Number(length)!==expected)){await response.body?.cancel();fail("INVALID_STATE")}
 if(!response.body)fail("INVALID_STATE");
 const out=new Uint8Array(expected);let offset=0;
 const reader=response.body!.getReader();
 try{
  while(true){const {done,value}=await reader.read();if(done)break;
   if(offset+value.length>expected){await reader.cancel();fail("INVALID_STATE")}
   out.set(value,offset);offset+=value.length;
  }
 }finally{reader.releaseLock()}
 if(offset!==expected)fail("INVALID_STATE");
 return out;
}
/** Only fixed, server-configured provider origin and private object endpoints. */
export function createStudioStorageTransport(config:{origin:string;serviceKey:string;allowLocalTest?:boolean}){
 const url=new URL(config.origin);
 const local=config.allowLocalTest===true&&url.protocol==="http:"&&["127.0.0.1","localhost"].includes(url.hostname)&&url.port==="54321";
 if((url.protocol!=="https:"&&!local)||url.username||url.password||url.pathname!=="/"||url.search||url.hash||!config.serviceKey)fail("DEPENDENCY_UNAVAILABLE");
 const origin=url.origin;
 const headers=()=>new Headers({apikey:config.serviceKey,Authorization:"Bearer "+config.serviceKey});
 async function read(c:StudioStorageClaim){
  if(c.kind!=="download"&&c.kind!=="verify")fail("FORBIDDEN");
  const p=validate(c,c.kind);
  const h=headers();
  let response:Response;
  try{response=await fetch(origin+"/storage/v1/object/authenticated/"+c.bucket+"/"+p,{headers:h,redirect:"error",cache:"no-store",signal:AbortSignal.timeout(30000)})}
  catch{fail("DEPENDENCY_UNAVAILABLE")}
  if(!response.ok){await response.body?.cancel();fail("DEPENDENCY_UNAVAILABLE")}
  if(response.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!==c.mime_type){await response.body?.cancel();fail("INVALID_STATE")}
  let data:Uint8Array;
  try{data=await readBounded(response,c.bytes)}catch(e){if(e instanceof StudioStorageFailure)throw e;fail("DEPENDENCY_UNAVAILABLE")}
  if(await digest(data)!==c.sha256)fail("INVALID_STATE");
  validate(c,c.kind);
  return data;
 }
 return {
  // The gateway must claim the single-use upload ticket before invoking this.
  // A successful provider write is NOT a successful SQL complete/link operation.
  async writeReserved(c:StudioStorageClaim,bytes:Uint8Array){
   const p=validate(c,"upload");
   if(!(bytes instanceof Uint8Array)||bytes.length!==c.bytes||await digest(bytes)!==c.sha256)fail("VALIDATION");
   validate(c,"upload");
   const h=headers();h.set("Content-Type",c.mime_type);h.set("x-upsert","false");
   let response:Response;
   try{response=await fetch(origin+"/storage/v1/object/"+c.bucket+"/"+p,{method:"POST",headers:h,body:new Uint8Array(bytes),redirect:"error",signal:AbortSignal.timeout(30000)})}
   catch{fail("UNKNOWN_COMMIT")}
   // No delete, overwrite or success inference after a lost response.
   const ok=response.ok;
   await response.body?.cancel();
   if(!ok)fail("UNKNOWN_COMMIT");
   return {stored:true as const,storage_path:c.storage_path};
  },
  // Recheck current pin before and after transport. Callback must query trusted SQL
  // with the actual authenticated principal, not a caller-supplied Boolean.
  async readPinned(c:StudioStorageClaim,checkPin:()=>Promise<boolean>){
   validate(c,"download");
   if(typeof checkPin!=="function"||await checkPin()!==true)fail("FORBIDDEN");
   const bytes=await read(c);
   if(await checkPin()!==true)fail("FORBIDDEN");
   validate(c,"download");
   return bytes;
  },
  // Resolver is a trusted SQL callback, never an object supplied by a browser.
  // Both reads must describe the same actor, draft, object version and digest.
  async readForVerification(resolve:()=>Promise<StudioStorageClaim>){
   if(typeof resolve!=="function")fail("FORBIDDEN");
   const c=await resolve();validate(c,"verify");
   const identity=(x:StudioStorageClaim)=>JSON.stringify([x.tenant_id,x.actor_id,x.root_id,x.version_no,x.item_id,x.upload_id??null,x.document_id??null,x.document_version_id??null,x.bucket,x.storage_path,x.storage_version,x.file_name,x.bytes,x.mime_type,x.sha256]);
   const expected=identity(c),bytes=await read(c);
   const fresh=await resolve();validate(fresh,"verify");
   if(identity(fresh)!==expected)fail("INVALID_STATE");
   validate(c,"verify");
   return {claim:c,bytes};
  }
 };
}
