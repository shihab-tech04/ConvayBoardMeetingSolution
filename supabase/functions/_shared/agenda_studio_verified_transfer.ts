import {prepareStudioStoredEvidence} from "./agenda_studio_verification_bridge.ts";
import {createStudioStorageTransport,StudioStorageFailure,type StudioStorageClaim} from "./agenda_studio_storage_transport.ts";
type Json=Record<string,unknown>;
type Verify=(actor:string,operation:string,request:Json,stage:"resolve"|"commit",evidence?:{storageVersion:string;storedBytes:Uint8Array;officeProof:unknown})=>Promise<unknown>;
type Deps={authenticate:(bearer:string)=>Promise<string|null>;verify:Verify;transport:ReturnType<typeof createStudioStorageTransport>};
const object=(x:unknown):x is Json=>!!x&&typeof x==="object"&&!Array.isArray(x);
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const headers={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization,apikey,content-type,x-client-info","Access-Control-Allow-Methods":"POST,OPTIONS","Cache-Control":"no-store","Content-Type":"application/json"};
const reply=(status:number,data:unknown)=>new Response(JSON.stringify(data),{status,headers});
async function parseBounded(req:Request,limit=65536){
 if(!req.body)return null;
 const r=req.body.getReader();let n=0;const parts:Uint8Array[]=[];
 try{for(;;){const {value,done}=await r.read();if(done)break;n+=value.length;if(n>limit){await r.cancel();return null;}parts.push(value);}}
 finally{r.releaseLock();}
 const bytes=new Uint8Array(n);let at=0;for(const p of parts){bytes.set(p,at);at+=p.length;}
 try{return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));}catch{return null;}
}
function receiptMatches(x:unknown,actor:string,op:string,p:Json){
 return object(x)&&x.request_id===p.request_id&&x.operation===op&&x.root_id===p.root_id&&x.version_no===p.version_no&&x.actor_id===actor
 &&(p.tenant_id==null||x.tenant_id===p.tenant_id)&&typeof x.ok==="boolean"
 &&(x.ok===true?x.status==="committed"&&x.committed===true&&x.outcome==="committed"&&object(x.data):x.committed===false&&x.outcome==="definitive_noncommit");
}
export function createAgendaVerifiedTransferHandler(deps:Deps){
 return async(req:Request):Promise<Response>=>{
  if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
  if(req.method!=="POST")return reply(405,{code:"METHOD_NOT_ALLOWED"});
  try{
   const token=req.headers.get("authorization")?.match(/^Bearer\s+([^\s]+)$/i)?.[1];
   if(!token)return reply(401,{code:"UNAUTHENTICATED"});
   const actor=await deps.authenticate(token);
   if(!actor||!UUID.test(actor))return reply(401,{code:"UNAUTHENTICATED"});
   const input:unknown=await parseBounded(req);
   if(!object(input)||Object.keys(input).some(k=>!["p_operation","p_request"].includes(k))||
    (input.p_operation!=="attachment_complete"&&input.p_operation!=="attachment_link")||!object(input.p_request))return reply(400,{code:"VALIDATION"});
   const p=input.p_request,op=input.p_operation;
   if(typeof p.request_id!=="string"||!UUID.test(p.request_id)||!object(p.args)||(op==="attachment_link"&&p.args.origin!=="library"))return reply(400,{code:"VALIDATION"});
   const first=await deps.verify(actor,op,p,"resolve");
   if(!object(first))return reply(503,{code:"DEPENDENCY_UNAVAILABLE"});
   if("receipt" in first)return receiptMatches(first.receipt,actor,op,p)?reply(200,first.receipt):reply(503,{code:"UNKNOWN_COMMIT"});
   let initial=true;
   const resolve=async()=>{
    const out=initial?first:await deps.verify(actor,op,p,"resolve");initial=false;
    if(!object(out)||!object(out.claim)||out.claim.actor_id!==actor||out.claim.root_id!==p.root_id||out.claim.version_no!==p.version_no
     ||out.claim.item_id!==(p.args as Json).item_id||(p.tenant_id!=null&&out.claim.tenant_id!==p.tenant_id))throw new StudioStorageFailure("FORBIDDEN");
    return out.claim as StudioStorageClaim;
   };
   const evidence=await prepareStudioStoredEvidence(deps.transport,resolve);
   const result=await deps.verify(actor,op,p,"commit",evidence);
   if(!object(result)||!receiptMatches(result.receipt,actor,op,p))return reply(503,{code:"UNKNOWN_COMMIT"});
   return reply(200,result.receipt);
  }catch(e){
   const code=e instanceof StudioStorageFailure?e.code:"DEPENDENCY_UNAVAILABLE";
   return reply(code==="FORBIDDEN"?403:code==="VALIDATION"?400:code==="INVALID_STATE"?409:503,{code});
  }
 };
}
function bytesBase64(bytes:Uint8Array){
 let s="";for(let at=0;at<bytes.length;at+=32768)s+=String.fromCharCode(...bytes.subarray(at,at+32768));return btoa(s);
}
export function createAgendaVerifiedTransferServer(config:{origin:string;serviceKey:string}){
 const url=new URL(config.origin);
 if(url.protocol!=="https:"||url.pathname!=="/"||url.username||url.password||url.search||url.hash||!config.serviceKey)throw new Error("Invalid server config");
 const origin=url.origin,key=config.serviceKey;
 const transport=createStudioStorageTransport(config);
 return createAgendaVerifiedTransferHandler({transport,
  async authenticate(bearer){
   const r=await fetch(origin+"/auth/v1/user",{headers:{apikey:key,Authorization:"Bearer "+bearer},redirect:"error",signal:AbortSignal.timeout(10000)});
   if(!r.ok){await r.body?.cancel();if(r.status===401||r.status===403)return null;throw new StudioStorageFailure("DEPENDENCY_UNAVAILABLE");}
   const data=await r.json();return typeof data?.id==="string"?data.id:null;
  },
  async verify(actor,op,p,stage,evidence){
   const args={p_actor:actor,p_operation:op,p_request:p,p_stage:stage,
    ...(evidence?{p_storage_version:evidence.storageVersion,p_bytes_b64:bytesBase64(evidence.storedBytes),p_office_proof:evidence.officeProof}:{})};
   const r=await fetch(origin+"/rest/v1/rpc/convay_agenda_transfer_verified_operation",{method:"POST",headers:{apikey:key,Authorization:"Bearer "+key,"Content-Type":"application/json"},body:JSON.stringify(args),signal:AbortSignal.timeout(30000),redirect:"error"});
   if(!r.ok){await r.body?.cancel();throw new StudioStorageFailure(r.status===401||r.status===403?"FORBIDDEN":r.status===409?"INVALID_STATE":"DEPENDENCY_UNAVAILABLE");}
   return r.json();
  }
 });
}
