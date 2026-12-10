import {createAgendaTransferHandler} from "../../functions/_shared/agenda_studio_transfer_gateway.ts";
import {StudioStorageFailure,type StudioStorageClaim,type createStudioStorageTransport} from "../../functions/_shared/agenda_studio_storage_transport.ts";
function assert(x:unknown){if(!x)throw Error("assertion failed");}
const token="a".repeat(64);
const claim={tenant_id:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",root_id:"draft",kind:"upload",bucket:"agenda-staging",storage_path:"fixture",bytes:3,mime_type:"text/plain",sha256:"b".repeat(64),expires_at:"2027-01-01T00:00:00Z"} as StudioStorageClaim;
function fixture(){
 let calls=0,writes=0,reads=0,denied=false;
 const handler=createAgendaTransferHandler({claim:async(t,m)=>{calls++;assert(t===token);if(denied)throw new StudioStorageFailure("FORBIDDEN");return {...claim,kind:m==="GET"?"download":"upload"};},
 transport:{writeReserved:async(c,b)=>{assert(c.kind==="upload"&&b.length===3);writes++;return {stored:true,storage_path:c.storage_path};},readPinned:async(c,check)=>{reads++;assert(c.kind==="download");if(!await check())throw new StudioStorageFailure("FORBIDDEN");return new Uint8Array([1,2,3]);},readForVerification:async()=>{throw Error("not in scope");}} as ReturnType<typeof createStudioStorageTransport>});
 return {handler,stats:()=>({calls,writes,reads}),deny:()=>{denied=true;}};
}
Deno.test("ticket-only bounded upload and method enforcement",async()=>{
 const f=fixture(),base="https://example.test/transfer?ticket="+token;
 for(const url of ["https://example.test/transfer",base+"&path=other",base+"&ticket="+token])assert((await f.handler(new Request(url))).status===403);
 assert((await f.handler(new Request(base,{method:"POST"}))).status===405);
 assert((await f.handler(new Request(base,{method:"PUT",headers:{"Content-Type":"text/plain"},body:"1234"}))).status===400);
 assert((await f.handler(new Request(base,{method:"PUT",headers:{"Content-Type":"text/plain"},body:"12"}))).status===400);
 assert((await f.handler(new Request(base,{method:"PUT",headers:{"Content-Type":"application/pdf"},body:"123"}))).status===400);
 const r=await f.handler(new Request(base,{method:"PUT",headers:{"Content-Type":"text/plain"},body:"123"}));assert(r.status===200&&(await r.json()).stored===true&&f.stats().writes===1);
});
Deno.test("read checks exact ticket and returns no-store bytes; denied claims never reach provider",async()=>{
 const f=fixture(),base="https://example.test/transfer?ticket="+token;
 const r=await f.handler(new Request(base));assert(r.status===200&&r.headers.get("cache-control")==="no-store"&&new Uint8Array(await r.arrayBuffer()).join(",")==="1,2,3"&&f.stats().calls===2);
 f.deny();assert((await f.handler(new Request(base))).status===403&&f.stats().reads===1);
});

Deno.test("lost upload response recovers exact bytes without writing again",async()=>{
 let writes=0;const c={...claim,kind:"verify",upload_id:"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",storage_version:"v1"} as StudioStorageClaim;
 const handler=createAgendaTransferHandler({claim:async()=>c,transport:{writeReserved:async()=>{writes++;throw Error("unexpected overwrite");},readForVerification:async(resolve)=>({claim:await resolve(),bytes:new Uint8Array([49,50,51])}),readPinned:async()=>{throw Error("unexpected read");}} as ReturnType<typeof createStudioStorageTransport>});
 const call=(body:string)=>handler(new Request("https://example.test/transfer?ticket="+token,{method:"PUT",headers:{"Content-Type":"text/plain"},body}));
 assert((await call("123")).status===200);assert((await call("124")).status===409);assert(writes===0);
});
