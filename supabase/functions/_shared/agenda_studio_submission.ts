// C07 trusted orchestration. The renderer is a server-side dependency that
// must be independently certified against the approved EN/BN templates.
// This module does not advertise capabilities or accept browser PDF bytes.
type Json=Record<string,unknown>;
const obj=(x:unknown):x is Json=>!!x&&typeof x==="object"&&!Array.isArray(x);
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const hash=/^[0-9a-f]{64}$/;
const hex=(x:Uint8Array)=>Array.from(x,b=>b.toString(16).padStart(2,"0")).join("");
const digest=async(b:Uint8Array)=>hex(new Uint8Array(await crypto.subtle.digest("SHA-256",new Uint8Array(b))));
function b64(b:Uint8Array){let s="";for(let i=0;i<b.length;i+=32768)s+=String.fromCharCode(...b.subarray(i,i+32768));return btoa(s);}
type Claim=Json&{tenant_id:string;actor_id:string;root_id:string;version_no:number;render_sha256:string;content:Json;presentation:Json};
type Deps={rpc:(name:string,args:Json)=>Promise<unknown>;render:(claim:Claim)=>Promise<{bytes:Uint8Array;renderSha256:string;rendererRevision:string}>;read:(path:string,size:number)=>Promise<Uint8Array>;write:(path:string,bytes:Uint8Array)=>Promise<void>};
export async function submitCertifiedAgenda(deps:Deps,actor:string,request:Json,locale:"en"|"bn",trace:(stage:string)=>void=()=>{}):Promise<Json>{
 trace("request_validation");
 if(!uuid.test(actor)||!obj(request)||typeof request.request_id!=="string"||!uuid.test(request.request_id)||typeof request.root_id!=="string"||request.root_id.length<1||request.root_id.length>180||!Number.isSafeInteger(request.version_no)||Number(request.version_no)<1||!obj(request.args)||!(locale==="en"||locale==="bn"))throw Error("Invalid submission identity");
 const args={p_actor:actor,p_request:request,p_locale:locale};
 const receipt=(x:unknown):Json=>{
  if(!obj(x)||x.ok!==true||x.committed!==true||x.outcome!=="committed"||x.status!=="committed"||x.operation!=="send_submit"||x.actor_id!==actor||x.root_id!==request.root_id||x.version_no!==request.version_no||x.request_id!==request.request_id||typeof x.tenant_id!=="string"||!uuid.test(x.tenant_id)||(request.tenant_id!=null&&x.tenant_id!==request.tenant_id)||!obj(x.data))throw Error("Unconfirmed submission receipt");
  return x;
 };
 const resolve=()=>deps.rpc("convay_agenda_submit_verified",{...args,p_stage:"resolve"});
 trace("resolve");const first=await resolve();trace("claim_validation");if(!obj(first))throw Error("Invalid render response");
 if("receipt" in first)return receipt(first.receipt);
 const c=first.claim;
 if(!obj(c)||c.actor_id!==actor||c.root_id!==request.root_id||c.version_no!==request.version_no||typeof c.tenant_id!=="string"||!uuid.test(c.tenant_id)||(request.tenant_id!=null&&c.tenant_id!==request.tenant_id)||c.revision!==request.expected_revision||typeof c.render_sha256!=="string"||!hash.test(c.render_sha256)||!obj(c.content)||!obj(c.presentation)||c.presentation.locale!==locale||typeof c.presentation.renderer_revision!=="string"||!c.presentation.renderer_revision||c.presentation.content_sha256!==request.args.content_sha256)throw Error("Invalid certified render claim");
 trace("render");const rendered=await deps.render(c as Claim),bytes=rendered.bytes;
 trace("pdf_validation");
 if(!(bytes instanceof Uint8Array)||bytes.length<12||bytes.length>15728640||rendered.renderSha256!==c.render_sha256||rendered.rendererRevision!==c.presentation.renderer_revision||new TextDecoder().decode(bytes.subarray(0,5))!=="%PDF-"||!new TextDecoder().decode(bytes.subarray(Math.max(0,bytes.length-64))).trimEnd().endsWith("%%EOF"))throw Error("Certified renderer returned invalid artifact");
 const h=await digest(bytes),path=c.tenant_id+"/"+hex(new TextEncoder().encode(c.root_id as string))+"/"+c.version_no+"/"+h+"/print.pdf";
 const proof={...args,p_render_sha256:c.render_sha256,p_artifact_sha256:h,p_bytes:bytes.length};
 const inspect=()=>deps.rpc("convay_agenda_submit_artifact_version",proof);
 trace("artifact_inspect");let pin=await inspect();if(!obj(pin))throw Error("Artifact identity unavailable");if("receipt" in pin)return receipt(pin.receipt);
 if(pin.storage_version===null){
  trace("artifact_write");try{await deps.write(path,bytes);}catch{/* recover exact persisted bytes only */}
  trace("artifact_inspect_after_write");pin=await inspect();
 }
 if(!obj(pin))throw Error("Artifact identity unavailable");if("receipt" in pin)return receipt(pin.receipt);
 const version=pin.storage_version;
 if(typeof version!=="string"||!version||version.length>180)throw Error("Artifact version unavailable");
 trace("artifact_read");const stored=await deps.read(path,bytes.length);
 if(stored.length!==bytes.length||await digest(stored)!==h)throw Error("Artifact readback checksum mismatch");
 trace("artifact_recheck");const fresh=await inspect();if(!obj(fresh))throw Error("Artifact identity unavailable");if("receipt" in fresh)return receipt(fresh.receipt);
 if(fresh.storage_version!==version)throw Error("Artifact version changed");
 trace("commit");try{
  const result=await deps.rpc("convay_agenda_submit_verified",{...args,p_stage:"commit",p_render_sha256:c.render_sha256,p_storage_version:version,p_bytes_b64:b64(stored)});
  if(!obj(result))throw Error("Unknown submission outcome");return receipt(result.receipt);
 }catch(e){
  trace("commit_recovery");const recovered=await resolve();if(obj(recovered)&&"receipt" in recovered)return receipt(recovered.receipt);trace("commit");throw e;
 }
}
