import {createAgendaVerifiedTransferHandler} from "../../functions/_shared/agenda_studio_verified_transfer.ts";
import type {createStudioStorageTransport,StudioStorageClaim} from "../../functions/_shared/agenda_studio_storage_transport.ts";
function assert(x:unknown,message="assertion failed"){if(!x)throw Error(message);}
const actor="11111111-1111-4111-8111-111111111111",tenant="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",request="22222222-2222-4222-8222-222222222222",upload="33333333-3333-4333-8333-333333333333";
const p={request_id:request,root_id:"root",version_no:1,tenant_id:tenant,expected_revision:"2",args:{item_id:"item",upload_id:upload}};
const data={ok:true,committed:true,outcome:"committed",status:"committed",request_id:request,actor_id:actor,tenant_id:tenant,root_id:"root",version_no:1,operation:"attachment_complete",revision:"3",data:{upload_id:upload}};
const c={kind:"verify",tenant_id:tenant,actor_id:actor,root_id:"root",version_no:1,item_id:"item",upload_id:upload,bucket:"agenda-staging",storage_path:tenant+"/726f6f74/"+upload+"/original",storage_version:"v1",bytes:3,mime_type:"text/plain",sha256:"a".repeat(64),file_name:"test.txt",expires_at:"2027-01-01T00:00:00Z"} as StudioStorageClaim;
function fixture({replayed=false,wrongClaim=false,wrongReceipt=false}={}){
 let resolves=0,commits=0,reads=0;
 const handler=createAgendaVerifiedTransferHandler({
  authenticate:async token=>token==="user"?actor:null,
  verify:async(a,op,q,stage,e)=>{assert(a===actor&&op==="attachment_complete"&&q.request_id===request);
   if(stage==="resolve"){resolves++;return replayed?{receipt:data}:{claim:wrongClaim?{...c,actor_id:tenant}:c};}
   commits++;assert(e?.storageVersion==="v1"&&e.storedBytes.length===3&&e.officeProof===null);return {receipt:wrongReceipt?{...data,request_id:"bad"}:data};
  },
  transport:{writeReserved:async()=>{throw Error("unexpected");},readPinned:async()=>{throw Error("unexpected");},readForVerification:async resolve=>{reads++;const claim=await resolve();await resolve();return {claim,bytes:new Uint8Array([1,2,3])};}} as ReturnType<typeof createStudioStorageTransport>
 });
 return {send:(body:unknown={p_operation:"attachment_complete",p_request:p},token="user")=>handler(new Request("https://local/verify",{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify(body)})),stats:()=>({resolves,commits,reads})};
}
Deno.test("verified transfer uses trusted byte evidence and exact receipt",async()=>{
 const x=fixture();const r=await x.send();assert(r.status===200&&(await r.json()).data.upload_id===upload);assert(x.stats().resolves===2&&x.stats().commits===1&&x.stats().reads===1);
});
Deno.test("replay avoids reading bytes; untrusted evidence, actor and receipt denied",async()=>{
 let x=fixture({replayed:true});assert((await x.send()).status===200&&x.stats().reads===0&&x.stats().commits===0);
 x=fixture();assert((await x.send({p_operation:"attachment_complete",p_request:p,p_bytes_b64:"AAAA"})).status===400&&x.stats().resolves===0);
 assert((await x.send(undefined,"invalid")).status===401&&x.stats().resolves===0);
 x=fixture({wrongClaim:true});assert((await x.send()).status===403&&x.stats().commits===0);
 x=fixture({wrongReceipt:true});assert((await x.send()).status===503&&x.stats().commits===1);
});

import {publishAgendaAttachment} from "../../functions/_shared/agenda_studio_publication.ts";
Deno.test("publication verifies exact bytes and recovers an existing destination without overwrite",async()=>{
 const bytes=new TextEncoder().encode("abc"),hash="ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
 const claim={tenant_id:tenant,upload_id:upload,root_id:"root",version_no:1,document_id:"doc",document_version_id:"ver",source_bucket:"agenda-staging",destination_bucket:"convay-documents",source_path:tenant+"/726f6f74/"+upload+"/original",destination_path:"doc/ver/original/"+upload,source_version:"source-v1",sha256:hash,bytes:3,mime_type:"text/plain",claim_sha256:"a".repeat(64)};
 const registered={...claim,state:"registered",destination_version:"dest-v1"};let version:string|null=null,writes=0,commits=0,retries=0,wrong=false;
 const deps={rpc:async(name:string,args:Record<string,unknown>)=>{if(name.endsWith("destination_version"))return version;if(args.p_stage==="resolve")return {claim};if(args.p_stage==="retry"){retries++;return {state:"retry"};}commits++;assert(args.p_destination_version==="dest-v1"&&args.p_bytes_b64==="YWJj");return {receipt:registered};},
 read:async(bucket:string)=>bucket==="convay-documents"&&wrong?new TextEncoder().encode("bad"):bytes,
 write:async()=>{writes++;version="dest-v1";throw Error("lost write response");}};
 assert((await publishAgendaAttachment(deps,tenant,upload)).state==="registered"&&writes===1&&commits===1);
 assert((await publishAgendaAttachment(deps,tenant,upload)).state==="registered"&&writes===1&&commits===2);
 wrong=true;let failed=false;try{await publishAgendaAttachment(deps,tenant,upload);}catch{failed=true;}assert(failed&&commits===2&&retries===1&&writes===1);
});

import {submitCertifiedAgenda} from "../../functions/_shared/agenda_studio_submission.ts";
import {publishDueAgendaAttachments} from "../../functions/_shared/agenda_studio_publication.ts";
Deno.test("trusted submission bridge recovers lost write/commit, rejects changed bytes and preserves receipt",async()=>{
 const bytes=new TextEncoder().encode("%PDF-1.7\nfixture bytes\n%%EOF\n"), h="a".repeat(64);
 const q={...p,args:{content_sha256:h}};
 const claim={tenant_id:tenant,actor_id:actor,root_id:q.root_id,version_no:q.version_no,revision:q.expected_revision,render_sha256:h,content:{root:{id:q.root_id}},presentation:{locale:"en",renderer_revision:"test-fixture",content_sha256:h}};
 const receipt={...data,operation:"send_submit",data:{approval_status:"Pending Approval"}};
 let stored=false,committed=false,writes=0,renders=0,commits=0,wrong=false;
 const deps={rpc:async(name:string,args:Record<string,unknown>)=>{
  if(name.endsWith("artifact_version"))return {storage_version:stored?"v1":null};
  if(args.p_stage==="resolve")return committed?{receipt}:{claim};
  commits++;assert(args.p_storage_version==="v1"&&args.p_render_sha256===h);committed=true;throw Error("lost commit response");
 },render:async()=>{renders++;return {bytes,renderSha256:h,rendererRevision:"test-fixture"};},
 write:async()=>{writes++;stored=true;throw Error("lost write response");},
 read:async()=>wrong?new Uint8Array(bytes.length):bytes};
 wrong=true;let failed=false;try{await submitCertifiedAgenda(deps,actor,q,"en");}catch{failed=true;}assert(failed&&commits===0&&writes===1);
 wrong=false;assert((await submitCertifiedAgenda(deps,actor,q,"en")).status==="committed"&&Number(commits)===1&&writes===1);
 assert((await submitCertifiedAgenda(deps,actor,q,"en")).status==="committed"&&Number(renders)===2&&Number(commits)===1);
});
Deno.test("publication queue bounds and duplicate identities fail before storage",async()=>{
 let calls=0;const deps={rpc:async(name:string)=>{calls++;assert(name.endsWith("_due"));return [{tenant_id:tenant,upload_id:upload},{tenant_id:tenant,upload_id:upload}];},read:async()=>{throw Error("unexpected");},write:async()=>{throw Error("unexpected");}};
 let failed=false;try{await publishDueAgendaAttachments(deps,4);}catch{failed=true;}assert(failed&&calls===0);
 failed=false;try{await publishDueAgendaAttachments(deps,2);}catch{failed=true;}assert(failed&&Number(calls)===1);
 const empty=await publishDueAgendaAttachments({...deps,rpc:async()=>[]},1);assert(empty.selected===0&&empty.pending===0);
});

import {createAgendaPublicationServer,retryAgendaNotifications} from "../../functions/_shared/agenda_studio_publication.ts";
Deno.test("C14 bounded service recovery validates the authoritative delivery receipt",async()=>{
 let calls=0;
 const valid={attempted:3,sent:1,retry:1,suppressed:1};
 const rpc=async(name:string,args:Record<string,unknown>)=>{calls++;assert(name==="convay_agenda_notification_retry"&&args.p_limit===3);return valid;};
 assert(JSON.stringify(await retryAgendaNotifications(rpc,3))===JSON.stringify(valid));
 for(const limit of [0,101,1.5,NaN]){let rejected=false;try{await retryAgendaNotifications(rpc,limit);}catch{rejected=true;}assert(rejected);}
 assert(calls===1);
 for(const bad of [null,{attempted:3,sent:3,retry:1,suppressed:0},{...valid,attempted:4},{...valid,sent:"1"},{...valid,retry:-1},{...valid,suppressed:1.5}]){
  let rejected=false;try{await retryAgendaNotifications(async()=>bad,3);}catch{rejected=true;}assert(rejected);
 }
});
Deno.test("C14 worker accepts only an authenticated exact bounded retry request",async()=>{
 const key="service-test-key";let calls=0,available=true;
 const server=createAgendaPublicationServer({origin:"https://fixture.example",serviceKey:key,fetcher:async(url,init)=>{
  calls++;assert(String(url)==="https://fixture.example/rest/v1/rpc/convay_agenda_notification_retry");
  assert(new Headers(init?.headers).get("authorization")==="Bearer "+key);
  assert(new Headers(init?.headers).get("apikey")===key&&init?.redirect==="error");
  assert(JSON.parse(String(init?.body)).p_limit===2);
  return available?Response.json({attempted:2,sent:1,retry:1,suppressed:0}):Response.json({message:"disabled"},{status:403});
 }});
 const post=(body:unknown,bearer=key)=>server(new Request("https://fixture.example/functions/v1/convay-agenda-publication",{method:"POST",headers:{Authorization:"Bearer "+bearer},body:JSON.stringify(body)}));
 assert((await post({notification_limit:2},"user-jwt")).status===403);
 for(const bad of [{notification_limit:0},{notification_limit:101},{notification_limit:"2"},{notification_limit:2,tenant_id:tenant},{notification_limit:2,limit:1}]){
  assert((await post(bad)).status===400);
 }
 assert(calls===0);
 const good=await post({notification_limit:2});assert(good.status===200&&(await good.json()).retry===1);
 available=false;const failed=await post({notification_limit:2});assert(failed.status===503&&(await failed.json()).code==="NOTIFICATION_RECOVERY_PENDING");
 assert(Number(calls)===2);
});
