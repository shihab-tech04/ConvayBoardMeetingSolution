import assert from "node:assert/strict";
import {test} from "node:test";
import {loadAgendaRendererToken} from "../../supabase/functions/_shared/agenda_studio_scoped_runtime.ts";
import {createAgendaPublicationServer} from "../../supabase/functions/_shared/agenda_studio_publication.ts";

const token="a".repeat(64), service="fixture-service-role";
test("renderer credential is loaded only from the fixed service-role RPC",async()=>{
 let calls=0;
 const fetcher:typeof fetch=async(url,init)=>{
  calls++;
  assert.equal(String(url),"https://project.supabase.co/rest/v1/rpc/convay_agenda_renderer_token_v1");
  assert.equal(init?.redirect,"error");
  assert.equal(new Headers(init?.headers).get("authorization"),"Bearer "+service);
  return Response.json(token);
 };
 assert.equal(await loadAgendaRendererToken({origin:"https://project.supabase.co",serviceKey:service,fetcher}),token);
 assert.equal(calls,1);
});
test("renderer credential fails closed on malformed or unavailable responses",async()=>{
 for(const response of [Response.json("short"),Response.json({token}),new Response(null,{status:503})]){
  await assert.rejects(loadAgendaRendererToken({origin:"https://project.supabase.co",serviceKey:service,fetcher:async()=>response}));
 }
 await assert.rejects(loadAgendaRendererToken({origin:"http://project.supabase.co",serviceKey:service}));
});
test("scoped worker can drain bounded queues but cannot select a publication",async()=>{
 const calls:string[]=[];
 const fetcher:typeof fetch=async(url,init)=>{
  const name=String(url).split("/").at(-1)!; calls.push(name);
  const args=JSON.parse(String(init?.body));
  assert.equal(new Headers(init?.headers).get("authorization"),"Bearer "+service);
  if(name==="convay_agenda_worker_authorized_v1")return Response.json(args.p_token===token);
  if(name==="convay_agenda_publication_due")return Response.json([]);
  if(name==="convay_agenda_notification_retry")return Response.json({attempted:0,sent:0,retry:0,suppressed:0});
  throw Error("Unexpected RPC "+name);
 };
 const handle=createAgendaPublicationServer({origin:"https://project.supabase.co",serviceKey:service,fetcher});
 const request=(body:unknown,credential=token)=>new Request("https://project.supabase.co/functions/v1/convay-agenda-publication",{
  method:"POST",headers:{authorization:"Bearer "+credential,"content-type":"application/json"},body:JSON.stringify(body)
 });
 assert.equal((await handle(request({limit:1}))).status,200);
 assert.equal((await handle(request({notification_limit:100}))).status,200);
 assert.equal((await handle(request({limit:4}))).status,400);
 assert.equal((await handle(request({tenant_id:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",upload_id:"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"}))).status,403);
 assert.equal((await handle(request({limit:1},"b".repeat(64)))).status,403);
 assert.equal((await handle(request({limit:1},"user-jwt"))).status,403);
 assert.equal(calls.filter(n=>n==="convay_agenda_publication_due").length,1);
 assert.equal(calls.filter(n=>n==="convay_agenda_notification_retry").length,1);
});
