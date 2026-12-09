import { deflateRawSync } from "node:zlib";
import { verifyAgendaOfficePackage } from "../../functions/_shared/agenda_studio_office_verification.ts";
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
async function reject(data:Uint8Array,k:Kind="docx",name="a."+k){
 let denied=false;try{await verifyAgendaOfficePackage(data,name,mime[k]);}catch{denied=true;}
 check(denied,"Unsafe or unreadable package accepted");
}
for(const k of ["docx","xlsx","pptx"] as const){
 Deno.test(k+" stored and deflated package",async()=>{
  for(const z of [false,true]){
   const b=zip(parts(k),z),r=await verifyAgendaOfficePackage(b,"test."+k,mime[k]);
   check(r.format===k&&r.bytes===b.length&&/^[a-f0-9]{64}$/.test(r.sha256),"Invalid verification proof");
   const expected=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",b)),x=>x.toString(16).padStart(2,"0")).join("");
   check(r.sha256===expected,"Checksum differs from actual stored bytes");
  }
 });
}
Deno.test("reject encrypted flags and mismatched file types",async()=>{await reject(zip(parts("docx"),false,1));await reject(zip(parts("xlsx")));await reject(zip(parts("docx")),"docx","a.docm");});
Deno.test("reject missing, corrupt, truncated and duplicate parts",async()=>{
 const p=parts("docx");await reject(zip(p.slice(0,2)));await reject(zip([...p,p[2]]));
 const b=zip(p);b[30+"[Content_Types].xml".length]^=1;await reject(b);await reject(b.slice(0,b.length-1));
});
Deno.test("reject macro, embedded and traversal parts",async()=>{
 for(const name of ["word/vbaProject.bin","word/embeddings/object.xml","../evil.xml","word/../evil.xml","word/evil.exe"])await reject(zip([...parts("docx"),[name,"x"]]));
 const p=parts("docx");p[0][1]=p[0][1].replace("document.main+xml","document.macroEnabled.main+xml");await reject(zip(p));
});
Deno.test("reject invalid XML, DTD, missing or external main relationship",async()=>{
 let p=parts("docx");p[2][1]="<document>";await reject(zip(p));
 p=parts("docx");p[2][1]='<!DOCTYPE document [<!ENTITY x "secret">]>'+p[2][1];await reject(zip(p));
 p=parts("docx");p[1][1]=p[1][1].replace('Target="word/document.xml"','Target="missing.xml"');await reject(zip(p));
 p=parts("docx");p[1][1]=p[1][1].replace('Target="word/document.xml"','Target="https://example.com/a" TargetMode="External"');await reject(zip(p));
});
Deno.test("reject oversized expansion before inflate and non-ZIP signatures",async()=>{
 const b=zip(parts("docx"),true);const v=new DataView(b.buffer),cd=v.getUint32(b.length-22+16,true);v.setUint32(cd+24,0x10000000,true);await reject(b);
 await reject(enc.encode("%PDF-1.7"));await reject(enc.encode("PK\x03\x04"));
});

Deno.test("reject trailing bytes after a valid deflate stream",async()=>{await reject(zip(parts("docx"),true,0,true));});
