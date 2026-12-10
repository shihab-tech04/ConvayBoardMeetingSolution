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
