import {createStudioStorageTransport,StudioStorageFailure,type StudioStorageClaim} from "../../functions/_shared/agenda_studio_storage_transport.ts";
const env:Record<string,string>={};
for(const line of (await Deno.readTextFile(Deno.args[0])).split("\n")){
 const m=line.match(/^([A-Z_][A-Z0-9_]*)=(?:"([^"]*)"|'([^']*)'|([^\s]+))$/);if(m)env[m[1]]=m[2]??m[3]??m[4];
}
const origin=env.API_URL?.replace(/\/$/,""),service=env.SERVICE_ROLE_KEY??env.SECRET_KEY,anon=env.ANON_KEY??env.PUBLISHABLE_KEY;
if(!/^http:\/\/(127\.0\.0\.1|localhost):54321$/.test(origin??"")||!service||!anon)throw Error("Disposable local Storage required");
const h=(key:string)=>({apikey:key,Authorization:"Bearer "+key});
const hex=(b:Uint8Array)=>Array.from(b,x=>x.toString(16).padStart(2,"0")).join("");
const assert=(v:unknown,m:string)=>{if(!v)throw Error(m)};
async function denied(f:()=>Promise<unknown>,code:string){
 try{await f()}catch(e){if(e instanceof StudioStorageFailure&&e.code===code)return;throw e}throw Error("Expected "+code)
}
Deno.test("real private local Storage: immutable write, provider bytes, denials and no publication",async()=>{
 const bucket="agenda-staging";
 const create=await fetch(origin+"/storage/v1/bucket",{method:"POST",headers:{...h(service),"Content-Type":"application/json"},body:JSON.stringify({id:bucket,name:bucket,public:false,file_size_limit:15728640})});
 const created=create.ok;await create.body?.cancel();
 assert(created,"Private disposable staging bucket creation failed");
 const info=await fetch(origin+"/storage/v1/bucket/"+bucket,{headers:h(service)});
 assert(info.ok&&(await info.json()).public===false,"Staging bucket not private");
 const id=crypto.randomUUID(),tenant=crypto.randomUUID(),root="AGD-LOCAL-TEST",p=tenant+"/"+hex(new TextEncoder().encode(root))+"/"+id+"/original";
 const bytes=new TextEncoder().encode("Synthetic local private attachment.");
 const sha=hex(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)));
 const c:StudioStorageClaim={tenant_id:tenant,root_id:root,kind:"upload",upload_id:id,bucket,storage_path:p,bytes:bytes.length,mime_type:"text/plain",sha256:sha,expires_at:new Date(Date.now()+270000).toISOString()};
 const transport=createStudioStorageTransport({origin,serviceKey:service,allowLocalTest:true});
 await denied(()=>transport.writeReserved({...c,tenant_id:crypto.randomUUID()},bytes),"FORBIDDEN");
 await denied(()=>transport.writeReserved({...c,expires_at:new Date(Date.now()-1000).toISOString()},bytes),"FORBIDDEN");
 await denied(()=>transport.writeReserved(c,new Uint8Array(bytes.length)),"VALIDATION");
 assert((await transport.writeReserved(c,bytes)).stored,"Stored write failed");
 await denied(()=>transport.writeReserved(c,bytes),"UNKNOWN_COMMIT");
 const d:StudioStorageClaim={...c,kind:"download",upload_id:null,link_id:crypto.randomUUID(),storage_version:"local-provider-transport-fixture"};
 let checks=0;
 const got=await transport.readPinned(d,async()=>{checks++;return true});
 assert(hex(got)===hex(bytes)&&checks===2,"Provider byte read or pin recheck failed");
 await denied(()=>transport.readPinned({...d,sha256:"0".repeat(64)},async()=>true),"INVALID_STATE");
 await denied(()=>transport.readPinned(d,async()=>false),"FORBIDDEN");
 let n=0;await denied(()=>transport.readPinned(d,async()=>++n===1),"FORBIDDEN");
 const publicRead=await fetch(origin+"/storage/v1/object/public/"+bucket+"/"+p,{headers:h(anon)});
 assert(!publicRead.ok,"Public object leakage");
 await publicRead.body?.cancel();
 const anonRead=await fetch(origin+"/storage/v1/object/authenticated/"+bucket+"/"+p,{headers:h(anon)});
 assert(!anonRead.ok,"Anonymous private object leakage");
 await anonRead.body?.cancel();
 console.log("C05_REAL_LOCAL_STORAGE_TRANSPORT_PASS");
});
