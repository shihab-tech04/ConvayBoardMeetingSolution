import {AgendaRendererError,createRemoteAgendaRenderer} from "../../functions/_shared/agenda_studio_submission_renderer_transport.ts";
const h="a".repeat(64),claim={render_sha256:h,presentation:{renderer_revision:"fixture"}};
const bytes=new TextEncoder().encode("%PDF-1.7\nfixture\n%%EOF");
const token="fixture-token-00000000000000000000000";
function assert(ok:unknown,msg:string){if(!ok)throw Error(msg);}
for(const mode of ["exact","wrong-hash","wrong-revision","wrong-type","failure","oversize"])Deno.test("C07 remote certified renderer "+mode,async()=>{
 let called=0;
 const f:typeof fetch=async(url,init)=>{
  called++;assert(String(url)==="https://renderer.example/render-agenda","wrong fixed origin");
  assert(init?.redirect==="error","redirect enabled");
  assert(new Headers(init?.headers).get("authorization")==="Bearer "+token,"incorrect service auth");
  assert(JSON.parse(String(init?.body)).render_sha256===h,"claim changed");
  return new Response(mode==="oversize"?new Uint8Array(15728641):bytes,{status:mode==="failure"?401:200,headers:{"Content-Type":mode==="wrong-type"?"text/plain":"application/pdf","x-convay-render-sha256":mode==="wrong-hash"?"b".repeat(64):h,"x-convay-renderer-revision":mode==="wrong-revision"?"other":"fixture"}});
 };
 const render=createRemoteAgendaRenderer({origin:"https://renderer.example",token,fetcher:f});
 let result;try{result=await render(claim);}catch{/* denial */}
 assert(called===1,"dispatch count");
 assert(mode==="exact"?result?.bytes.length===bytes.length:result===undefined,"incorrect proof acceptance");
});
Deno.test("C07 refuses untrusted origin and absent secret",()=>{
 for(const config of [{origin:"http://renderer.example",token},{origin:"https://renderer.example/path",token},{origin:"https://renderer.example",token:"short"}]){
  let rejected=false;try{createRemoteAgendaRenderer(config);}catch{rejected=true;}assert(rejected,"unsafe configuration accepted");
 }
});
Deno.test("C07 reports only safe renderer failure categories",async()=>{
 for(const [expected,fetcher] of [
  ["network",async()=>{throw Error("private upstream detail");}],
  ["http_401",async()=>new Response("private upstream detail",{status:401})],
  ["headers",async()=>new Response(bytes,{headers:{"Content-Type":"text/plain"}})]
 ] as [string,typeof fetch][]){
  const render=createRemoteAgendaRenderer({origin:"https://renderer.example",token,fetcher});
  let category="";try{await render(claim);}catch(e){if(e instanceof AgendaRendererError)category=e.category;}
  assert(category===expected,"unsafe or incorrect diagnostic");
 }
});
Deno.test("C07 retries transient rendering once before any artifact write",async()=>{
 const headers={"Content-Type":"application/pdf","x-convay-render-sha256":h,"x-convay-renderer-revision":"fixture"};
 for(const failure of ["network","http"]){
  let called=0;
  const fetcher:typeof fetch=async(url)=>{
   if(String(url).endsWith("/readyz"))return Response.json({status:"ready"});
   called++;
   if(called===1){if(failure==="network")throw Error("upstream unavailable");return new Response(null,{status:503});}
   return new Response(bytes,{headers});
  };
  const result=await createRemoteAgendaRenderer({origin:"https://renderer.example",token,fetcher})(claim);
  assert(called===2&&result.bytes.length===bytes.length,"transient retry failed");
 }
 let called=0,category="";
 const fetcher:typeof fetch=async()=>{called++;return new Response(null,{status:502});};
 try{await createRemoteAgendaRenderer({origin:"https://renderer.example",token,fetcher})(claim);}
 catch(e){if(e instanceof AgendaRendererError)category=e.category;}
 assert(called===2&&category==="http_502","retry must stop after two attempts");
});
Deno.test("C07 waits for cold renderer certification without sending credentials",async()=>{
 const headers={"Content-Type":"application/pdf","x-convay-render-sha256":h,"x-convay-renderer-revision":"fixture"};
 let clock=0,posts=0,probes=0;
 const fetcher:typeof fetch=async(url,init)=>{
  if(String(url)==="https://renderer.example/readyz"){
   probes++;assert(!new Headers(init?.headers).has("authorization")&&!init?.body,"private data in readiness probe");
   return Response.json({status:probes<4?"checking":"ready"},{status:probes<4?503:200});
  }
  posts++;return posts===1?new Response(null,{status:503}):new Response(bytes,{headers});
 };
 const result=await createRemoteAgendaRenderer({origin:"https://renderer.example",token,fetcher,now:()=>clock,sleep:async(ms)=>{clock+=ms;}})(claim);
 assert(posts===2&&probes===4&&clock>0&&result.bytes.length===bytes.length,"cold start did not recover");
});
Deno.test("C07 stops cold-start polling at the deadline and on failed certification",async()=>{
 for(const state of ["checking","certification_failed"]){
  let clock=0,posts=0,category="";
  const fetcher:typeof fetch=async(url)=>{
   if(String(url).endsWith("/readyz"))return Response.json({status:state},{status:503});
   posts++;return new Response(null,{status:503});
  };
  try{await createRemoteAgendaRenderer({origin:"https://renderer.example",token,fetcher,now:()=>clock,sleep:async(ms)=>{clock+=ms;}})(claim);}
  catch(e){if(e instanceof AgendaRendererError)category=e.category;}
  assert(posts===1&&category===(state==="checking"?"renderer_starting":"configuration"),"unsafe or unbounded cold-start retry");
 }
});

import {createAgendaRendererReadiness} from "../../functions/_shared/agenda_studio_renderer_readiness.ts";
Deno.test("C07 readiness probe is fixed-origin, bounded, and credential-free",async()=>{
 for(const [status,http,expected] of [
  ["ready",200,"ready"],["checking",503,"starting"],["certification_failed",503,"unavailable"],
  ["configuration_required",503,"unavailable"],["ready",503,"starting"],
 ] as const){
  const fetcher:typeof fetch=async(url,init)=>{
   assert(String(url)==="https://renderer.example/readyz","untrusted readiness URL");
   assert(init?.method==="GET"&&init.redirect==="error"&&!init?.body&&!new Headers(init?.headers).has("authorization"),"private data sent");
   return Response.json({status},{status:http});
  };
  assert(await createAgendaRendererReadiness({origin:"https://renderer.example",fetcher})()===expected,"incorrect readiness");
 }
 let rejected=false;
 try{createAgendaRendererReadiness({origin:"https://renderer.example/path"});}catch{rejected=true;}
 assert(rejected,"unsafe origin accepted");
 const fetcher:typeof fetch=async()=>new Response("x".repeat(4097),{headers:{"Content-Type":"application/json"}});
 assert(await createAgendaRendererReadiness({origin:"https://renderer.example",fetcher})()==="unavailable","oversized response accepted");
});
