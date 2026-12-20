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
  return new Response(mode==="oversize"?new Uint8Array(15728641):bytes,{status:mode==="failure"?503:200,headers:{"Content-Type":mode==="wrong-type"?"text/plain":"application/pdf","x-convay-render-sha256":mode==="wrong-hash"?"b".repeat(64):h,"x-convay-renderer-revision":mode==="wrong-revision"?"other":"fixture"}});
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
  ["http_503",async()=>new Response("private upstream detail",{status:503})],
  ["headers",async()=>new Response(bytes,{headers:{"Content-Type":"text/plain"}})]
 ] as [string,typeof fetch][]){
  const render=createRemoteAgendaRenderer({origin:"https://renderer.example",token,fetcher});
  let category="";try{await render(claim);}catch(e){if(e instanceof AgendaRendererError)category=e.category;}
  assert(category===expected,"unsafe or incorrect diagnostic");
 }
});
