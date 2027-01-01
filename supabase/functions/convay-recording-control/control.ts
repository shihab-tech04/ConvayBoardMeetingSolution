import { recordingObjectKey, projectRecordingEvidence, type RecordingReservation, type RecordingEgressTransport, type EgressEvidence, type PrivateObjectEvidence } from "../convay-livekit/recordingProvider.ts";

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const room=/^cv-room-[0-9a-f]{40}$/;
const session=/^SES-[A-Za-z0-9_-]{1,176}$/;
const provider=/^EG_[A-Za-z0-9_-]{1,180}$/;
const identity=/^cv-user-[0-9a-f]{40}$/;
const states=new Set(["not_started","issued","starting","recording","processing","ready","failed","unknown"]);
export type RecordingCommand={action:"start"|"reconcile"|"stop";reservationId:string;roomName:string;sessionId:string};
type Authorization=RecordingReservation & {sessionId:string;state:string;captureAllowed:boolean;dispatchAllowed:boolean;leaseSeconds:number};
export interface RecordingControlDeps {
  enabled:boolean;workerToken:string;transport:RecordingEgressTransport;
  providerIdentities(roomName:string):Promise<string[]>;
  authorize(command:RecordingCommand,identities:string[]):Promise<unknown>;
  bind(command:RecordingCommand,providerId:string):Promise<unknown>;
  observe(command:RecordingCommand,evidence:EgressEvidence,storage:PrivateObjectEvidence|null):Promise<unknown>;
  verifyPrivateObject(objectKey:string):Promise<PrivateObjectEvidence|null>;
  privateBucket():Promise<boolean>;
  now?:()=>number;
}
function obj(v:unknown):v is Record<string,unknown>{return !!v&&typeof v==="object"&&!Array.isArray(v);}
function match(v:unknown,re:RegExp):v is string{return typeof v==="string"&&re.test(v);}
export function parseRecordingCommand(v:unknown):RecordingCommand {
  if(!obj(v)||!["start","reconcile","stop"].includes(String(v.action))||typeof v.action!=="string"
    ||!match(v.reservationId,uuid)||!match(v.roomName,room)||!match(v.sessionId,session)
    ||Object.keys(v).some(k=>!["action","reservationId","roomName","sessionId"].includes(k)))throw Error("Invalid recording command");
  return {action:v.action as RecordingCommand["action"],reservationId:v.reservationId,roomName:v.roomName,sessionId:v.sessionId};
}
async function bounded(request:Request):Promise<RecordingCommand>{
  const cap=4096,length=request.headers.get("Content-Length");
  if(length!==null&&(!/^\d+$/.test(length)||Number(length)>cap))throw Error("Oversized command");
  if(!request.body)throw Error("Missing command");
  const reader=request.body.getReader(),buf=new Uint8Array(cap);let len=0;
  try{while(true){const {done,value}=await reader.read();if(done)break;if(len+value.byteLength>cap){await reader.cancel();throw Error("Oversized command");}buf.set(value,len);len+=value.byteLength;}}
  finally{reader.releaseLock();}
  return parseRecordingCommand(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(buf.subarray(0,len))));
}
export function verifyRecordingAuthorization(command:RecordingCommand,raw:unknown):Authorization {
  if(!obj(raw)||raw.reservationId!==command.reservationId||raw.roomName!==command.roomName||raw.sessionId!==command.sessionId
    ||(raw.tenantId!==null&&!match(raw.tenantId,uuid))||(raw.providerId!==null&&!match(raw.providerId,provider))
    ||typeof raw.state!=="string"||!states.has(raw.state)||typeof raw.captureAllowed!=="boolean"||typeof raw.dispatchAllowed!=="boolean"
    ||typeof raw.leaseSeconds!=="number"||!Number.isFinite(raw.leaseSeconds)||raw.leaseSeconds<0||raw.leaseSeconds>5
    ||raw.captureAllowed!==(raw.leaseSeconds>0)
    ||((raw.state==="issued"||raw.state==="not_started")!==(raw.providerId===null))
    ||(raw.dispatchAllowed&&(!raw.captureAllowed||raw.state!=="issued"||command.action!=="start")))throw Error("Invalid recording SQL authorization");
  return raw as unknown as Authorization;
}
function verifyReceipt(cmd:RecordingCommand,id:string,raw:unknown):string {
  if(!obj(raw)||raw.reservationId!==cmd.reservationId||raw.roomName!==cmd.roomName||raw.sessionId!==cmd.sessionId
    ||raw.providerId!==id||typeof raw.state!=="string"||!states.has(raw.state)||["issued","not_started"].includes(raw.state))throw Error("Recording SQL receipt mismatch");
  return raw.state;
}
async function sameToken(header:string|null,expected:string):Promise<boolean>{
  if(expected.length<32||!header?.startsWith("Bearer ")||header.length>1024)return false;
  const enc=new TextEncoder();const [a,b]=await Promise.all([crypto.subtle.digest("SHA-256",enc.encode(header.slice(7))),crypto.subtle.digest("SHA-256",enc.encode(expected))]);
  const left=new Uint8Array(a),right=new Uint8Array(b);let diff=0;for(let i=0;i<left.length;i++)diff|=left[i]^right[i];return diff===0;
}
function reply(status:number,body:Record<string,unknown>){return new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});}
function responseIdentity(cmd:RecordingCommand){return {reservationId:cmd.reservationId,roomName:cmd.roomName,sessionId:cmd.sessionId};}
export function createRecordingControlHandler(deps:RecordingControlDeps){
  const now=deps.now??(()=>performance.now());
  async function proof(cmd:RecordingCommand):Promise<string[]>{
    if(cmd.action==="stop")return [];
    try{
      const identities=await deps.providerIdentities(cmd.roomName);
      return Array.isArray(identities)&&identities.length<=256&&identities.length>0&&new Set(identities).size===identities.length&&identities.every(i=>match(i,identity))?identities:[];
    }catch{return [];}
  }
  async function authorize(cmd:RecordingCommand):Promise<Authorization & {deadline:number}>{
    const began=now();
    const verified=verifyRecordingAuthorization(cmd,await deps.authorize(cmd,await proof(cmd)));
    return {...verified,deadline:began+verified.leaseSeconds*1000};
  }
  async function exact(r:RecordingReservation):Promise<EgressEvidence>{
    if(!r.providerId)throw Error("No bound provider identity");
    const list=(await deps.transport.list(r.roomName)).filter(e=>e.egressId===r.providerId);
    if(list.length!==1)throw Error("Recording provider readback unavailable");
    projectRecordingEvidence(r,list[0]);return list[0];
  }
  async function cleanupBound(r:RecordingReservation):Promise<EgressEvidence>{
    let e=await exact(r);
    if(e.status===0||e.status===1){
      const stopped=await deps.transport.stop(e.egressId);
      projectRecordingEvidence(r,stopped); // stop ACK is not terminal readback
      e=await exact(r);
    }
    return e;
  }
  async function reconcile(cmd:RecordingCommand,auth:Authorization & {deadline:number}){
    if(auth.providerId===null){
      if(auth.state==="not_started")return {...responseIdentity(cmd),state:"not_started",captureAllowed:false,stopPending:false};
      // A lost start ACK is never another start. The original provider
      // request must independently prove this exact reservation output.
      const key=recordingObjectKey(auth);
      const found=(await deps.transport.list(auth.roomName)).filter(e=>
        e.roomName===auth.roomName&&e.privateRequestedOutputKey===key);
      if(found.length!==1)return {...responseIdentity(cmd),state:"unknown",captureAllowed:false,stopPending:true};
      const e=found[0];projectRecordingEvidence(auth,e);
      const state=verifyReceipt(cmd,e.egressId,await deps.bind(cmd,e.egressId));
      if(state!=="starting"&&!["recording","processing","ready","failed"].includes(state))throw Error("Unverified recording recovery");
      const next:RecordingCommand={...cmd,action:cmd.action==="stop"?"stop":"reconcile"};
      const fresh=await authorize(next);
      if(fresh.providerId!==e.egressId)throw Error("Recovered provider binding unavailable");
      return reconcile(next,fresh);
    }
    const r:RecordingReservation=auth;
    let stopRequired=cmd.action==="stop"||!auth.captureAllowed||now()>=auth.deadline;
    let e=stopRequired?await cleanupBound(r):await exact(r);
    if(!stopRequired&&now()>=auth.deadline){stopRequired=true;e=await cleanupBound(r);}
    const projected=projectRecordingEvidence(r,e);
    const storage=e.status===3&&e.backupStorageUsed===false?await deps.verifyPrivateObject(projected.objectKey):null;
    const state=verifyReceipt(cmd,e.egressId,await deps.observe(cmd,e,storage));
    // Never report a ready result without exact private object proof or claim a
    // provider state that contradicts the actual fresh readback.
    const independentlyProjected=projectRecordingEvidence(r,e,storage).state;
    if(state!==independentlyProjected && state!=="unknown")throw Error("Provider and SQL state disagree");
    return {...responseIdentity(cmd),providerId:e.egressId,state,captureAllowed:!stopRequired&&auth.captureAllowed,
      stopPending:stopRequired&&(e.status===0||e.status===1||e.status===2||independentlyProjected==="unknown")};
  }
  return async (request:Request):Promise<Response>=>{
    if(request.method!=="POST")return reply(405,{error:"Method not allowed"});
    if(!deps.enabled||deps.workerToken.length<32)return reply(503,{error:"Recording control unavailable"});
    if(!await sameToken(request.headers.get("Authorization"),deps.workerToken))return reply(401,{error:"Recording worker authorization required"});
    if(request.headers.get("Origin")!==null)return reply(403,{error:"Service-only operation"});
    let cmd:RecordingCommand;try{cmd=await bounded(request);}catch{return reply(400,{error:"Invalid recording command"});}
    const began=now();let started:RecordingReservation|null=null;
    try {
      // Do not consume a single-use reservation before the configured private
      // bucket is independently confirmed. Reconcile/stop must still work.
      if(cmd.action==="start"&&!await deps.privateBucket())throw Error("Private recording bucket unavailable");
      const auth=await authorize(cmd);
      if(cmd.action!=="start"||!auth.dispatchAllowed)return reply(200,await reconcile(cmd,auth));
      // An SQL start replay/timeout is never a second provider start.
      const existing=await deps.transport.list(auth.roomName);
      if(existing.some(e=>e.roomName!==auth.roomName||![3,4,5,6].includes(e.status)))throw Error("Existing recording requires reconciliation");
      if(now()-began>=auth.leaseSeconds*1000||now()>=auth.deadline)throw Error("Recording start lease expired");
      const ack=await deps.transport.start(auth.roomName,recordingObjectKey(auth));
      projectRecordingEvidence(auth,ack);
      started={...auth,providerId:ack.egressId};
      const state=verifyReceipt(cmd,ack.egressId,await deps.bind(cmd,ack.egressId));
      if(state!=="starting")throw Error("Recording start acknowledgement invalid");
      // Immediate independent provider readback and refreshed consent after ACK.
      const next={...cmd,action:"reconcile"} as const;
      const fresh=await authorize(next);
      if(fresh.providerId!==ack.egressId)throw Error("Persisted provider binding unavailable");
      return reply(200,await reconcile(next,fresh));
    } catch {
      // If the start ACK was verified but persistence/readback failed, make a
      // best-effort exact provider stop. An unresolved issued reservation stays
      // closed to duplicate starts; never infer successful cleanup.
      if(started)try{await cleanupBound(started);}catch{/* retained for trusted reconciliation */}
      return reply(409,{...responseIdentity(cmd),state:"unknown",error:"Recording operation not verified; reconcile before retry"});
    }
  };
}

// An explicitly installed trusted scheduler invokes POST /poll with no body.
// This does not create jobs or assert provider state. The bounded feed comes
// from SQL and every exact command still passes the existing control handler.
export function createRecordingPollHandler(deps:RecordingControlDeps,pending:(limit:number)=>Promise<unknown>){
  const control=createRecordingControlHandler(deps), limit=4;
  return async(request:Request):Promise<Response>=>{
    if(request.method!=="POST")return reply(405,{error:"Method not allowed"});
    if(!deps.enabled||deps.workerToken.length<32)return reply(503,{error:"Recording control unavailable"});
    if(request.headers.has("Origin")||!await sameToken(request.headers.get("Authorization"),deps.workerToken))
      return reply(403,{error:"Recording control denied"});
    if(request.body!==null || (request.headers.get("Content-Length")!==null&&request.headers.get("Content-Length")!=="0"))
      return reply(400,{error:"Invalid recording poll"});
    let commands:RecordingCommand[];
    try{
      const raw=await pending(limit);
      if(!Array.isArray(raw)||raw.length>limit)throw Error("Invalid work feed");
      commands=raw.map(parseRecordingCommand);
      if(new Set(commands.map(c=>c.reservationId)).size!==commands.length)throw Error("Duplicate recording work");
    }catch{return reply(409,{error:"Recording work feed unavailable"});}
    const reports=await Promise.allSettled(commands.map(c=>control(new Request("https://convay.internal/recording-control",{
      method:"POST",headers:{Authorization:"Bearer "+deps.workerToken},body:JSON.stringify(c),
    }))));
    // A receipt marked unknown is not a verified operation. Never present
    // queued work or an accepted HTTP response as active capture.
    let verified=0;
    for(const report of reports){
      if(report.status!=="fulfilled"||!report.value.ok)continue;
      try{
        const result=await report.value.json();
        if(obj(result)&&typeof result.state==="string"&&states.has(result.state)&&result.state!=="unknown")verified++;
      }catch{/* no success without a verified receipt */}
    }
    return reply(verified===commands.length?200:207,{attempted:commands.length,verified,unverified:commands.length-verified});
  };
}

// Service-only, explicitly configured non-versioned-object expiry worker.
// Unknown, active and unscoped objects never enter this feed. No caller
// chooses an object. Neither a DELETE ACK nor a public-bucket 404 is proof.
type ExpiryWork=RecordingReservation & {sessionId:string;objectKey:string};
export interface RecordingRetentionDeps {
 enabled:boolean;workerToken:string;privateBucket():Promise<boolean>;
 expired(limit:number):Promise<unknown>;
 eraseAndVerifyAbsent(objectKey:string):Promise<boolean>;
 confirm(work:ExpiryWork):Promise<unknown>;
}
export function createRecordingRetentionHandler(deps:RecordingRetentionDeps){
 return async(request:Request):Promise<Response>=>{
  if(request.method!=="POST")return reply(405,{error:"Method not allowed"});
  if(!deps.enabled||deps.workerToken.length<32)return reply(503,{error:"Recording retention unavailable"});
  if(request.headers.has("Origin")||!await sameToken(request.headers.get("Authorization"),deps.workerToken))return reply(403,{error:"Recording retention denied"});
  if(request.body!==null||(request.headers.get("Content-Length")!==null&&request.headers.get("Content-Length")!=="0"))return reply(400,{error:"Invalid retention poll"});
  let work:ExpiryWork[];
  try{
   if(!await deps.privateBucket())throw Error("Private bucket unavailable");
   const raw=await deps.expired(4);
   if(!Array.isArray(raw)||raw.length>4)throw Error("Invalid expiry feed");
   work=raw.map(v=>{
    if(!obj(v)||!match(v.reservationId,uuid)||!match(v.roomName,room)||!match(v.sessionId,session)
      ||(v.tenantId!==null&&!match(v.tenantId,uuid))||Object.keys(v).some(k=>!["reservationId","tenantId","roomName","sessionId","objectKey"].includes(k)))throw Error("Invalid expiry work");
    const r={reservationId:v.reservationId,tenantId:v.tenantId,roomName:v.roomName,providerId:null,sessionId:v.sessionId} as const;
    const key=recordingObjectKey(r);if(v.objectKey!==key)throw Error("Object scope mismatch");
    return {...r,objectKey:key};
   });
   if(new Set(work.map(w=>w.reservationId)).size!==work.length)throw Error("Duplicate expiry work");
  }catch{return reply(409,{error:"Recording expiry feed unavailable"});}
  const results=await Promise.allSettled(work.map(async w=>{
   if(!await deps.privateBucket()||!await deps.eraseAndVerifyAbsent(w.objectKey)||!await deps.privateBucket())return false;
   const r=await deps.confirm(w);
   return obj(r)&&r.reservationId===w.reservationId&&r.roomName===w.roomName&&r.sessionId===w.sessionId&&r.objectKey===w.objectKey&&r.absent===true;
  }));
  const verified=results.filter(r=>r.status==="fulfilled"&&r.value===true).length;
  return reply(verified===work.length?200:207,{attempted:work.length,verifiedAbsent:verified,unverified:work.length-verified});
 };
}
