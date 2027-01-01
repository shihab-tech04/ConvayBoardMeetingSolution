import type { CaptionCommand } from "./control.ts";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const room=/^cv-room-[0-9a-f]{40}$/;
const session=/^SES-[A-Za-z0-9_-]{1,176}$/;
const opaque=/^[A-Za-z0-9_-]{1,180}$/;
const human=/^cv-user-[0-9a-f]{40}$/;
const AGENT="convay-captions";
type Scope={captureId:string;roomName:string;sessionId:string;language:"en"|"bn"};
export type CaptionWork=Scope & {action:"dispatch"|"reconcile"|"stop";dispatchId:string|null;jobId:string|null};
export type DispatchEvidence={id:string;room:string;agentName:string;metadata:string;deleted:boolean; jobs:readonly {id:string;dispatchId:string;room:string;agentName:string;metadata:string}[]};
type Claim=Scope & {dispatchAllowed:boolean;leaseSeconds:number;dispatchId:string|null;jobId:string|null};
type Bound=Scope & {dispatchId:string;jobId:string|null};
export interface CaptionDispatchDeps {
  enabled:boolean;workerToken:string;
  pending(limit:number):Promise<unknown>;
  purge(limit:number):Promise<unknown>;
  roster(roomName:string):Promise<string[]>;
  claim(work:CaptionWork,identities:string[]):Promise<unknown>;
  bind(scope:Scope,dispatchId:string,jobId:string|null):Promise<unknown>;
  close(work:CaptionWork,dispatchId:string):Promise<unknown>;
  list(roomName:string):Promise<DispatchEvidence[]>;
  create(roomName:string,metadata:string):Promise<DispatchEvidence>;
  remove(roomName:string,dispatchId:string):Promise<void>;
  now?:()=>number;
}
function obj(v:unknown):v is Record<string,unknown>{return !!v&&typeof v==="object"&&!Array.isArray(v);}
function match(v:unknown,re:RegExp):v is string{return typeof v==="string"&&re.test(v);}
function opaqueOrNull(v:unknown):v is string|null{return v===null||match(v,opaque);}
function scope(v:unknown):Scope {
  if(!obj(v)||!match(v.captureId,uuid)||!match(v.roomName,room)||!match(v.sessionId,session)||(v.language!=="en"&&v.language!=="bn"))throw Error("Invalid caption dispatch scope");
  return {captureId:v.captureId,roomName:v.roomName,sessionId:v.sessionId,language:v.language};
}
function same(a:Scope,b:Scope){return a.captureId===b.captureId&&a.roomName===b.roomName&&a.sessionId===b.sessionId&&a.language===b.language;}
function metadata(s:Scope){return JSON.stringify({captureId:s.captureId,roomName:s.roomName,sessionId:s.sessionId,language:s.language});}
function matchesMetadata(raw:unknown,s:Scope):boolean{
  if(typeof raw!=="string"||raw.length>2048)return false;
  try{const data=JSON.parse(raw);return obj(data)&&Object.keys(data).length===4&&same(scope(data),s);}catch{return false;}
}
export function parseCaptionWork(v:unknown):CaptionWork{
  const s=scope(v);
  if(!obj(v)||!["dispatch","reconcile","stop"].includes(String(v.action))||typeof v.action!=="string"
    ||!opaqueOrNull(v.dispatchId)||!opaqueOrNull(v.jobId)||(v.jobId!==null&&v.dispatchId===null)
    ||Object.keys(v).some(k=>!["captureId","roomName","sessionId","language","action","dispatchId","jobId"].includes(k))
    ||(v.action==="dispatch"&&(v.dispatchId!==null||v.jobId!==null)))throw Error("Invalid caption work");
  return {...s,action:v.action as CaptionWork["action"],dispatchId:v.dispatchId,jobId:v.jobId};
}
function verifyClaim(w:CaptionWork,raw:unknown):Claim{
  if(!obj(raw)||!same(scope(raw),w)||typeof raw.dispatchAllowed!=="boolean"||typeof raw.leaseSeconds!=="number"
    ||!Number.isFinite(raw.leaseSeconds)||raw.leaseSeconds<=0||raw.leaseSeconds>5||!opaqueOrNull(raw.dispatchId)||!opaqueOrNull(raw.jobId)
    ||(raw.jobId!==null&&raw.dispatchId===null)||(w.dispatchId!==null&&raw.dispatchId!==w.dispatchId)||(w.jobId!==null&&raw.jobId!==w.jobId)
    ||(raw.dispatchAllowed&&(w.action!=="dispatch"||raw.dispatchId!==null||raw.jobId!==null)))throw Error("Caption dispatch claim mismatch");
  return {...scope(raw),dispatchAllowed:raw.dispatchAllowed,leaseSeconds:raw.leaseSeconds,dispatchId:raw.dispatchId,jobId:raw.jobId};
}
export function verifyDispatchEvidence(value:DispatchEvidence,s:Scope):Bound & {deleted:boolean}{
  if(!obj(value)||!match(value.id,opaque)||value.room!==s.roomName||value.agentName!==AGENT||!matchesMetadata(value.metadata,s)
    ||typeof value.deleted!=="boolean"||!Array.isArray(value.jobs)||value.jobs.length>1)throw Error("Caption provider dispatch mismatch");
  const j=value.jobs[0];
  if(j&&(!obj(j)||!match(j.id,opaque)||j.dispatchId!==value.id||j.room!==s.roomName||j.agentName!==AGENT||!matchesMetadata(j.metadata,s)))
    throw Error("Caption provider job mismatch");
  return {...s,dispatchId:value.id,jobId:j?.id??null,deleted:value.deleted};
}
export function selectExactCaptionDispatch(values:DispatchEvidence[],s:Scope,expectedId:string|null,requireVacant:boolean):DispatchEvidence|undefined{
  if(!Array.isArray(values)||values.length>256)throw Error("Invalid caption dispatch list");
  const named=values.filter(v=>v.agentName===AGENT);
  const exact=named.filter(v=>matchesMetadata(v.metadata,s));
  // Unexpected named dispatch on the same room is a hard start denial, never
  // silently treated as recoverable or deleted.
  if(exact.length>1||(requireVacant&&named.some(v=>!matchesMetadata(v.metadata,s)&&!v.deleted)))
    throw Error("Ambiguous caption dispatch");
  const found=exact[0];
  if(found&&(expectedId!==null&&found.id!==expectedId))throw Error("Caption dispatch identity changed");
  if(found)verifyDispatchEvidence(found,s);
  return found;
}
async function verifyBind(deps:CaptionDispatchDeps,s:Scope,evidence:DispatchEvidence):Promise<Bound>{
  const e=verifyDispatchEvidence(evidence,s);
  const raw=await deps.bind(scope(s),e.dispatchId,e.jobId);
  if(!obj(raw)||!same(scope(raw),s)||raw.dispatchId!==e.dispatchId||!opaqueOrNull(raw.jobId)
    ||(e.jobId!==null&&raw.jobId!==e.jobId))throw Error("Caption dispatch bind mismatch");
  return {...scope(s),dispatchId:e.dispatchId,jobId:raw.jobId};
}
/** Worker job identity comes from an independent current provider dispatch
 * readback, not the opaque worker command or browser. */
export async function verifyCaptionWorkerJob(deps:CaptionDispatchDeps,command:CaptionCommand):Promise<void>{
  const s=scope(command);
  const exact=selectExactCaptionDispatch(await deps.list(s.roomName),s,null,false);
  if(!exact)throw Error("Caption dispatch unavailable");
  const e=verifyDispatchEvidence(exact,s);
  if(e.deleted||e.jobId===null||e.jobId!==command.jobId)throw Error("Caption job not assigned to this exact dispatch");
  const bound=await verifyBind(deps,s,exact);
  if(bound.jobId!==command.jobId)throw Error("Caption job bind mismatch");
}
async function validToken(header:string|null,expected:string):Promise<boolean>{
  if(expected.length<32||!header?.startsWith("Bearer ")||header.length>1024)return false;
  const enc=new TextEncoder(),[a,b]=await Promise.all([crypto.subtle.digest("SHA-256",enc.encode(header.slice(7))),crypto.subtle.digest("SHA-256",enc.encode(expected))]);
  let diff=0;const x=new Uint8Array(a),y=new Uint8Array(b);for(let i=0;i<x.length;i++)diff|=x[i]^y[i];return diff===0;
}
function reply(status:number,body:Record<string,unknown>){return new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});}
export function createCaptionDispatchPollHandler(deps:CaptionDispatchDeps){
  const now=deps.now??(()=>performance.now()),limit=4;
  async function stop(w:CaptionWork,existing:DispatchEvidence):Promise<boolean>{
    const e=verifyDispatchEvidence(existing,w);
    if(w.dispatchId!==null&&e.dispatchId!==w.dispatchId)return false;
    await verifyBind(deps,w,existing);
    if(!e.deleted){
      await deps.remove(w.roomName,e.dispatchId);
      const after=await deps.list(w.roomName);
      // Delete ACK alone is insufficient. Exact subsequent provider readback.
      const matched=selectExactCaptionDispatch(after,w,e.dispatchId,false);
      if(matched&&!verifyDispatchEvidence(matched,w).deleted)return false;
      if(after.some(a=>a.id===e.dispatchId&&!a.deleted))return false;
    }
    const closed=await deps.close(w,e.dispatchId);
    return obj(closed)&&closed.captureId===w.captureId&&closed.dispatchId===e.dispatchId&&closed.closed===true;
  }
  async function process(w:CaptionWork):Promise<boolean>{
    let exact=selectExactCaptionDispatch(await deps.list(w.roomName),w,w.dispatchId,w.action==="dispatch");
    if(w.action==="stop")return exact?stop(w,exact):false; // missing ACK stays unresolved
    const started=now();let claim:Claim;
    try{
      const roster=await deps.roster(w.roomName);
      if(!Array.isArray(roster)||roster.length<1||roster.length>4||new Set(roster).size!==roster.length||roster.some(i=>!match(i,human)))
        throw Error("Caption roster unavailable");
      claim=verifyClaim(w,await deps.claim(w,roster));
    }catch{
      // No ongoing speech after a denied/expired proof; stop only exact,
      // previously claimed provider work, not another room or external agent.
      return w.action==="reconcile"&&exact?stop(w,exact):false;
    }
    if(exact){
      if(claim.dispatchId!==null&&claim.dispatchId!==exact.id)return false;
      if(exact.deleted)return stop(w,exact);
      if(claim.jobId!==null&&verifyDispatchEvidence(exact,w).jobId!==claim.jobId)return false;
      if(now()>=started+claim.leaseSeconds*1000)return stop(w,exact);
      await verifyBind(deps,w,exact);return true;
    }
    if(!claim.dispatchAllowed||w.action!=="dispatch"||now()>=started+claim.leaseSeconds*1000)return false;
    // Durable claim was committed before provider call. A failed/ambiguous
    // create is reconciled by metadata on a later poll; never retried blindly.
    let ack:DispatchEvidence;
    try{ack=await deps.create(w.roomName,metadata(w));verifyDispatchEvidence(ack,w);}catch{return false;}
    exact=selectExactCaptionDispatch(await deps.list(w.roomName),w,ack.id,false);
    if(!exact)return false;
    await verifyBind(deps,w,exact);
    if(now()>=started+claim.leaseSeconds*1000)return stop(w,exact);
    return !exact.deleted;
  }
  return async(request:Request):Promise<Response>=>{
    if(request.method!=="POST")return reply(405,{error:"Method not allowed"});
    if(!deps.enabled||deps.workerToken.length<32)return reply(503,{error:"Caption dispatch unavailable"});
    if(request.headers.has("Origin")||!await validToken(request.headers.get("Authorization"),deps.workerToken))return reply(403,{error:"Caption dispatch denied"});
    if(request.body!==null||(request.headers.get("Content-Length")!==null&&request.headers.get("Content-Length")!=="0"))return reply(400,{error:"Invalid caption poll"});
    let commands:CaptionWork[];
    try{const raw=await deps.pending(limit);if(!Array.isArray(raw)||raw.length>limit)throw Error("Invalid caption work");
      commands=raw.map(parseCaptionWork);if(new Set(commands.map(c=>c.captureId)).size!==commands.length)throw Error("Duplicate caption work");
    }catch{return reply(409,{error:"Caption work feed unavailable"});}
    const reports=await Promise.allSettled(commands.map(process));
    const verified=reports.filter(r=>r.status==="fulfilled"&&r.value===true).length;
    let purged:number|null=null;
    try{const raw=await deps.purge(100);if(typeof raw==="number"&&Number.isInteger(raw)&&raw>=0&&raw<=100)purged=raw;}catch{/* report unverified */}
    return reply(verified===commands.length&&purged!==null?200:207,{attempted:commands.length,verified,unverified:commands.length-verified,purged});
  };
}
