import {createAgendaSubmissionServer} from "../../functions/_shared/agenda_studio_submission_gateway.ts";
import {submitCertifiedAgenda} from "../../functions/_shared/agenda_studio_submission.ts";
const actor="11111111-1111-4111-8111-111111111111",tenant="22222222-2222-4222-8222-222222222222",id="33333333-3333-4333-8333-333333333333";
const hash="a".repeat(64),bytes=new TextEncoder().encode("%PDF-1.7\nfixture\n%%EOF");
const request={request_id:id,root_id:"agenda-1",version_no:1,expected_revision:"2",tenant_id:tenant,args:{content_sha256:hash}};
const receipt={ok:true,committed:true,outcome:"committed",status:"committed",operation:"send_submit",actor_id:actor,root_id:request.root_id,version_no:1,request_id:id,tenant_id:tenant,data:{}};
const claim={actor_id:actor,tenant_id:tenant,root_id:request.root_id,version_no:1,revision:"2",render_sha256:hash,content:{},presentation:{locale:"en",renderer_revision:"cert-fixture",content_sha256:hash}};
function assert(x:unknown,message:string){if(!x)throw Error(message);}
function fixture(mode="normal"){
 let stored=false,committed=false,writes=0,renders=0,reads=0,commits=0;
 const fetcher:typeof fetch=async(input,init)=>{
  const url=String(input),h=new Headers(init?.headers);
  const reply=(x:unknown)=>Response.json(x);
  assert(url.startsWith("https://project.example/"),"unexpected outbound origin");
  assert(init?.redirect==="error","redirects forbidden");
  if(url.endsWith("/auth/v1/user"))return h.get("authorization")==="Bearer user-token"?reply({id:actor}):new Response(null,{status:401});
  assert(h.get("authorization")==="Bearer service-key","missing server credentials");
  if(url.includes("/rest/v1/rpc/")){
   const args=JSON.parse(String(init?.body));
   assert(args.p_actor===actor,"client actor trusted");
   if(url.endsWith("convay_agenda_submit_verified")){
    if(args.p_stage==="resolve")return reply(committed?{receipt}:{claim:mode==="foreign"?{...claim,tenant_id:actor}:claim});
    commits++;assert(args.p_storage_version==="version-1","wrong pin");committed=true;
    return mode==="lost-commit"?new Response(null,{status:503}):reply({receipt});
   }
   return reply({storage_version:stored?(mode==="changed-pin"&&reads>0?"version-2":"version-1"):null});
  }
  assert(url.includes("/agenda-artifacts/"),"incorrect bucket");
  if(init?.method==="POST"){
   writes++;assert(h.get("x-upsert")==="false","overwrite enabled");stored=true;
   return new Response(null,{status:mode==="lost-write"?503:200});
  }
  reads++;return new Response(mode==="corrupt"?new Uint8Array(bytes.length):bytes,{headers:{"Content-Type":"application/pdf"}});
 };
 const handler=createAgendaSubmissionServer({origin:"https://project.example",allowedOrigin:"https://app.example",serviceKey:"service-key",fetcher,render:async()=>{renders++;return{bytes,renderSha256:mode==="wrong-render"?"b".repeat(64):hash,rendererRevision:"cert-fixture"};}});
 const call=(body:unknown={p_operation:"send_submit",p_request:request,p_locale:"en"},token="user-token",origin="https://app.example")=>handler(new Request("https://edge.example/submit",{method:"POST",headers:{authorization:"Bearer "+token,origin,"content-type":"application/json"},body:JSON.stringify(body)}));
 return {call,counts:()=>({writes,renders,reads,commits})};
}
for(const mode of ["normal","lost-write","lost-commit"])Deno.test("C07 exact submit and receipt recovery: "+mode,async()=>{
 const f=fixture(mode);assert((await f.call()).status===200,"submission unconfirmed");assert((await f.call()).status===200,"replay unconfirmed");const c=f.counts();assert(c.writes===1&&c.renders===1&&c.commits===1,"replay side effects");
});
for(const mode of ["foreign","wrong-render","corrupt","changed-pin"])Deno.test("C07 denies invalid proof: "+mode,async()=>{
 const f=fixture(mode);assert((await f.call()).status===409,"invalid proof accepted");assert(f.counts().commits===0,"invalid commit");
});
Deno.test("C07 denies unauthenticated and injected actor/artifact",async()=>{
 const f=fixture();assert((await f.call(undefined,"bad")).status===401,"invalid token");
 assert((await f.call({p_operation:"send_submit",p_request:request,p_locale:"en",p_actor:actor})).status===400,"injected actor");
 assert((await f.call({p_operation:"send_submit",p_request:{...request,p_bytes_b64:"fake"},p_locale:"en"})).status===400,"browser bytes");
 assert((await f.call(undefined,"user-token","https://evil.example")).status===403,"foreign origin");
 assert(f.counts().renders===0&&f.counts().writes===0,"unauthorized side effect");
});
Deno.test("C07 reports only the failed processing stage",async()=>{
 const stages:string[]=[];let failed=false;
 try{
  await submitCertifiedAgenda({
   rpc:async()=>({claim}),render:async()=>{throw Error("private provider detail");},
   write:async()=>{throw Error("unexpected write");},read:async()=>{throw Error("unexpected read");}
  },actor,request,"en",stage=>stages.push(stage));
 }catch{failed=true;}
 assert(failed&&stages.join(",")==="request_validation,resolve,claim_validation,render","unexpected diagnostic stages");
});

Deno.test("C07 readiness requires an authenticated user and cannot mutate an agenda",async()=>{
 let probes=0,other=0;
 const fetcher:typeof fetch=async(url,init)=>{
  assert(String(url)==="https://project.example/auth/v1/user","unexpected upstream");
  return new Headers(init?.headers).get("authorization")==="Bearer user-token"
   ? Response.json({id:actor}) : new Response(null,{status:401});
 };
 const handler=createAgendaSubmissionServer({
  origin:"https://project.example",allowedOrigin:"https://app.example",serviceKey:"service-key",fetcher,
  readiness:async()=>{probes++;return "starting";},render:async()=>{other++;throw Error("unexpected render");}
 });
 const call=(token:string,origin="https://app.example",action="renderer_readiness")=>handler(new Request(
  "https://edge.example/submit?action="+action,{method:"GET",headers:{authorization:"Bearer "+token,origin}}
 ));
 assert((await call("bad")).status===401,"unauthorized probe");
 assert((await call("user-token","https://evil.example")).status===403,"foreign origin");
 assert((await call("user-token","https://app.example","other")).status===405,"unexpected GET");
 const result=await call("user-token");
 assert(result.status===200&&(await result.json()).status==="starting","readiness missing");
 assert(probes===1&&other===0,"readiness caused a side effect");
});
