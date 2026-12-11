import { deflateRawSync } from "node:zlib";
const enc=new TextEncoder();
const ns="http://schemas.openxmlformats.org/";
const mime={docx:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",xlsx:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",pptx:"application/vnd.openxmlformats-officedocument.presentationml.presentation"} as const;
type Kind=keyof typeof mime;
function check(ok: unknown, message: string) { if (!ok) throw new Error(message); }
function crc(bytes: Uint8Array){let c=0xffffffff;for(const b of bytes){c^=b;for(let j=0;j<8;j++)c=c&1?(c>>>1)^0xedb88320:c>>>1;}return(c^0xffffffff)>>>0;}
function join(parts: Uint8Array[]){let off=0;const out=new Uint8Array(parts.reduce((n,x)=>n+x.length,0));for(const p of parts){out.set(p,off);off+=p.length;}return out;}
function zip(parts: [string,string][], deflate=false,flags=0,trailing=false){
 const locals:Uint8Array[]=[],centrals:Uint8Array[]=[];let offset=0;
 for(const [name,raw] of parts){
  const n=enc.encode(name),b=enc.encode(raw),compressed=deflate?new Uint8Array(deflateRawSync(b)):b,c=trailing?join([compressed,new Uint8Array([0x33,0x44])]):compressed;
  const lh=new Uint8Array(30),l=new DataView(lh.buffer);l.setUint32(0,0x04034b50,true);l.setUint16(4,20,true);l.setUint16(6,flags,true);l.setUint16(8,deflate?8:0,true);
  l.setUint32(14,crc(b),true);l.setUint32(18,c.length,true);l.setUint32(22,b.length,true);l.setUint16(26,n.length,true);
  const ch=new Uint8Array(46),v=new DataView(ch.buffer);v.setUint32(0,0x02014b50,true);v.setUint16(4,20,true);v.setUint16(6,20,true);v.setUint16(8,flags,true);v.setUint16(10,deflate?8:0,true);v.setUint32(16,crc(b),true);v.setUint32(20,c.length,true);v.setUint32(24,b.length,true);v.setUint16(28,n.length,true);v.setUint32(42,offset,true);
  locals.push(lh,n,c);centrals.push(ch,n);offset+=lh.length+n.length+c.length;
 }
 const cd=join(centrals),end=new Uint8Array(22),e=new DataView(end.buffer);e.setUint32(0,0x06054b50,true);e.setUint16(8,parts.length,true);e.setUint16(10,parts.length,true);e.setUint32(12,cd.length,true);e.setUint32(16,offset,true);
 return join([...locals,cd,end]);
}
function parts(k:Kind):[string,string][]{
 const x={docx:["word/document.xml","wordprocessingml","document",mime.docx+".main+xml"],xlsx:["xl/workbook.xml","spreadsheetml","workbook",mime.xlsx+".main+xml"],pptx:["ppt/presentation.xml","presentationml","presentation",mime.pptx+".main+xml"]}[k];
 return [
  ["[Content_Types].xml",'<Types xmlns="'+ns+'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/'+x[0]+'" ContentType="'+x[3]+'"/></Types>'],
  ["_rels/.rels",'<Relationships xmlns="'+ns+'package/2006/relationships"><Relationship Id="r1" Type="'+ns+'officeDocument/2006/relationships/officeDocument" Target="'+x[0]+'"/></Relationships>'],
  [x[0],'<'+x[2]+' xmlns="'+ns+x[1]+'/2006/main"/>'],
 ];
}

import {createStudioStorageTransport,StudioStorageFailure,type StudioStorageClaim} from "../../functions/_shared/agenda_studio_storage_transport.ts";
import {prepareStudioStoredEvidence} from "../../functions/_shared/agenda_studio_verification_bridge.ts";
const env:Record<string,string>={};
for(const line of (await Deno.readTextFile(Deno.args[0])).split("\n")){
 const m=line.match(/^([A-Z_][A-Z0-9_]*)=(?:"([^"]*)"|'([^']*)'|([^\s]+))$/);if(m)env[m[1]]=m[2]??m[3]??m[4];
}
const origin=env.API_URL?.replace(/\/$/,""),service=env.SERVICE_ROLE_KEY??env.SECRET_KEY;
if(!/^http:\/\/(127\.0\.0\.1|localhost):54321$/.test(origin??"")||!service)throw Error("Disposable local Storage required");
const transport=createStudioStorageTransport({origin,serviceKey:service,allowLocalTest:true});
const hex=(b:Uint8Array)=>Array.from(b,x=>x.toString(16).padStart(2,"0")).join("");
// Test-only administrator access to the disposable runner container, not a production adapter.
async function sql(q:string){
 const proc=await new Deno.Command("docker",{args:["exec","-i","supabase_db_convay-sql03-auth","psql","-X","-v","ON_ERROR_STOP=1","-U","postgres","-d","postgres","-At","-c",q],stdout:"piped",stderr:"piped"}).output();
 if(!proc.success)throw Error("Isolated SQL assertion failed: "+new TextDecoder().decode(proc.stderr).slice(-400));
 return new TextDecoder().decode(proc.stdout).trim();
}
async function rejectBridge(f:()=>Promise<unknown>,code:string){
 let denied=false;try{await f()}catch(e){if(!(e instanceof StudioStorageFailure)||e.code!==code)throw e;denied=true;}check(denied,"Expected bridge denial "+code);
}
const root="AGD-LOCAL-OFFICE-TEST",tenant=crypto.randomUUID(),actor=crypto.randomUUID();
function literal(s:string){return "'"+s.replaceAll("'","''")+"'";}
async function prepare(k:Kind,bytes:Uint8Array){
 const id=crypto.randomUUID(),path=tenant+"/"+hex(enc.encode(root))+"/"+id+"/original";
 const sha=hex(new Uint8Array(await crypto.subtle.digest("SHA-256",new Uint8Array(bytes))));
 const upload:StudioStorageClaim={tenant_id:tenant,root_id:root,kind:"upload",upload_id:id,bucket:"agenda-staging",storage_path:path,bytes:bytes.length,mime_type:mime[k],sha256:sha,expires_at:new Date(Date.now()+270000).toISOString()};
 await transport.writeReserved(upload,bytes);
 const resolve=async():Promise<StudioStorageClaim>=>{
  const actual=JSON.parse(await sql("select jsonb_build_object('version',o.version,'bytes',o.metadata->>'size','mime_type',o.metadata->>'mimetype','private',not b.public)::text from storage.objects o join storage.buckets b on b.id=o.bucket_id where o.bucket_id='agenda-staging' and o.name="+literal(path)));
  check(typeof actual.version==="string"&&actual.version&&Number(actual.bytes)===bytes.length&&actual.mime_type===mime[k]&&actual.private,"Actual provider object metadata differs");
  return {...upload,kind:"verify",actor_id:actor,item_id:root,version_no:1,file_name:"fixture."+k,storage_version:actual.version,expires_at:new Date(Date.now()+270000).toISOString()};
 };
 return {resolve,sha};
}
for(const k of ["docx","xlsx","pptx"] as const){
 Deno.test("actual private provider "+k+" bytes -> trusted parser -> SQL byte verifier",async()=>{
  const bytes=zip(parts(k),true),{resolve,sha}=await prepare(k,bytes);
  const verified=await prepareStudioStoredEvidence(transport,resolve);
  check(verified.officeProof?.format===k&&verified.officeProof?.sha256===sha&&hex(verified.storedBytes)===hex(bytes),"Invalid stored-byte evidence");
  const arg="decode("+literal(hex(verified.storedBytes))+",'hex'),"+literal("fixture."+k)+","+literal(mime[k])+","+bytes.length+","+literal(sha);
  const proof=literal(JSON.stringify(verified.officeProof))+"::jsonb";
  const wrong=literal(JSON.stringify({...verified.officeProof,sha256:"0".repeat(64)}))+"::jsonb";
  // Require the actual parser proof, and independently recompute hash/size in SQL.
  await sql("SELECT convay_private.studio_verify_file_bytes("+arg+","+proof+");");
  await sql("DO $verify$ BEGIN BEGIN PERFORM convay_private.studio_verify_file_bytes("+arg+"); RAISE EXCEPTION 'Missing Office proof was accepted'; EXCEPTION WHEN SQLSTATE '23503' THEN NULL; END; BEGIN PERFORM convay_private.studio_verify_file_bytes("+arg+","+wrong+"); RAISE EXCEPTION 'Incorrect Office proof accepted'; EXCEPTION WHEN SQLSTATE '23514' THEN NULL; END; END $verify$;");
  let calls=0;await rejectBridge(()=>prepareStudioStoredEvidence(transport,async()=>{const claim=await resolve();return ++calls===1?claim:{...claim,storage_version:"changed-version"};}),"INVALID_STATE");
 });
}
Deno.test("unsafe stored Office package cannot yield verification proof",async()=>{
 const bytes=zip([...parts("docx"),["word/vbaProject.bin","unsafe"]],true);
 const {resolve}=await prepare("docx",bytes);
 await rejectBridge(()=>prepareStudioStoredEvidence(transport,resolve),"INVALID_STATE");
});
