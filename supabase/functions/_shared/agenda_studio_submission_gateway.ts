// C07 transport; deployment requires the independently certified renderer.
// No browser PDF, user-selected storage URL, or client-supplied actor.
import {submitCertifiedAgenda} from "./agenda_studio_submission.ts";
import {AgendaRendererError} from "./agenda_studio_submission_renderer_transport.ts";
import type {AgendaRendererReadiness} from "./agenda_studio_renderer_readiness.ts";
type Json=Record<string,unknown>;
type Deps=Parameters<typeof submitCertifiedAgenda>[0];
type Config={origin:string;serviceKey:string;allowedOrigin:string;render:Deps["render"];readiness?:()=>Promise<AgendaRendererReadiness>;fetcher?:typeof fetch};
const object=(x:unknown):x is Json=>!!x&&typeof x==="object"&&!Array.isArray(x);
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const artifact=/^[0-9a-f-]{36}\/(?:[0-9a-f]{2}){1,720}\/[1-9][0-9]{0,8}\/[0-9a-f]{64}\/print\.pdf$/;
const maxPdf=15728640;
async function bounded(response:Request|Response,limit:number):Promise<Uint8Array>{
 const reader=response.body?.getReader();if(!reader)throw Error("Missing body");
 const chunks:Uint8Array[]=[];let size=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>limit){await reader.cancel();throw Error("Body exceeds limit");}chunks.push(value);}}
 finally{reader.releaseLock();}
 const result=new Uint8Array(size);let offset=0;for(const c of chunks){result.set(c,offset);offset+=c.length;}return result;
}
const json=async(r:Request|Response,limit:number)=>JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(await bounded(r,limit))) as unknown;
export function createAgendaSubmissionServer(config:Config):(request:Request)=>Promise<Response>{
 const base=new URL(config.origin),allowed=new URL(config.allowedOrigin);
 if(base.protocol!=="https:"||base.origin!==config.origin||allowed.protocol!=="https:"||allowed.origin!==config.allowedOrigin||!config.serviceKey||typeof config.render!=="function")throw Error("Invalid trusted submission configuration");
 const send=config.fetcher??fetch;
 const upstream=(path:string,init:RequestInit)=>send(base.origin+path,{...init,redirect:"error",signal:AbortSignal.timeout(30000)});
 const service={apikey:config.serviceKey,Authorization:"Bearer "+config.serviceKey};
 const deps:Deps={
  render:config.render,
  rpc:async(name,args)=>{
   if(name!=="convay_agenda_submit_verified"&&name!=="convay_agenda_submit_artifact_version")throw Error("RPC unavailable");
   const r=await upstream("/rest/v1/rpc/"+name,{method:"POST",headers:{...service,"Content-Type":"application/json"},body:JSON.stringify(args)});
   if(!r.ok){await r.body?.cancel();throw Error("Submission RPC unavailable");}return json(r,24*1024*1024);
  },
  read:async(path,size)=>{
   if(!artifact.test(path)||!uuid.test(path.split("/")[0])||!Number.isInteger(size)||size<12||size>maxPdf)throw Error("Invalid artifact path or size");
   const r=await upstream("/storage/v1/object/authenticated/agenda-artifacts/"+path,{method:"GET",headers:service});
   if(!r.ok||r.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()!=="application/pdf"){await r.body?.cancel();throw Error("Private PDF unavailable");}
   const bytes=await bounded(r,size);if(bytes.length!==size)throw Error("Artifact length changed");return bytes;
  },
  write:async(path,bytes)=>{
   if(!artifact.test(path)||!uuid.test(path.split("/")[0])||bytes.length<12||bytes.length>maxPdf)throw Error("Invalid artifact path or size");
   const r=await upstream("/storage/v1/object/agenda-artifacts/"+path,{method:"POST",headers:{...service,"Content-Type":"application/pdf","x-upsert":"false"},body:new Uint8Array(bytes)});
   await r.body?.cancel();if(!r.ok)throw Error("Artifact create not confirmed");
  }
 };
 return async(req)=>{
  const origin=req.headers.get("origin");
  const headers:Record<string,string>={"Cache-Control":"no-store","Content-Type":"application/json","Vary":"Origin"};
  if(origin===allowed.origin){headers["Access-Control-Allow-Origin"]=origin;headers["Access-Control-Allow-Headers"]="authorization,apikey,content-type,x-client-info";headers["Access-Control-Allow-Methods"]="GET,POST,OPTIONS";}
  const reply=(status:number,body:Json)=>new Response(JSON.stringify(body),{status,headers});
  if(origin&&origin!==allowed.origin)return reply(403,{ok:false,code:"ORIGIN_DENIED"});
  if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
  const readinessRequest=req.method==="GET"&&new URL(req.url).searchParams.get("action")==="renderer_readiness";
  if(req.method!=="POST"&&!readinessRequest)return reply(405,{ok:false,code:"METHOD_NOT_ALLOWED"});
  const bearer=req.headers.get("authorization");
  if(!bearer||!/^Bearer [^\s]+$/i.test(bearer)||bearer.length>16384)return reply(401,{ok:false,code:"AUTH_REQUIRED"});
  let actor:string;
  try{
   const u=await upstream("/auth/v1/user",{method:"GET",headers:{apikey:config.serviceKey,Authorization:bearer}});
   if(!u.ok){await u.body?.cancel();return reply(401,{ok:false,code:"AUTH_REQUIRED"});}
   const data=await json(u,65536);if(!object(data)||typeof data.id!=="string"||!uuid.test(data.id))return reply(401,{ok:false,code:"AUTH_REQUIRED"});actor=data.id;
  }catch{return reply(503,{ok:false,code:"AUTH_UNAVAILABLE"});}
  if(readinessRequest){
   const status=config.readiness?await config.readiness().catch(()=>"starting" as const):"unavailable";
   return reply(200,{status});
  }
  let input:unknown;
  try{input=await json(req,262144);}catch{return reply(400,{ok:false,code:"INVALID_REQUEST"});}
  if(!object(input)||Object.keys(input).some(k=>!["p_operation","p_request","p_locale"].includes(k))||input.p_operation!=="send_submit"||!object(input.p_request)||!(input.p_locale==="en"||input.p_locale==="bn")||Object.keys(input.p_request).some(k=>!["request_id","root_id","version_no","expected_revision","tenant_id","args"].includes(k)))return reply(400,{ok:false,code:"INVALID_REQUEST"});
  let stage="request_validation";
  try{return reply(200,await submitCertifiedAgenda(deps,actor,input.p_request,input.p_locale,s=>{stage=s;}));}
  catch(e){console.error(JSON.stringify({event:"convay_agenda_submit_failure",stage,...(e instanceof AgendaRendererError?{renderer:e.category}:{})}));return reply(409,{ok:false,code:"SUBMISSION_NOT_CONFIRMED",retryable:true});}
 };
}
