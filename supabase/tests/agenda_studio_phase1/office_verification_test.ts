import { deflateRawSync } from "node:zlib";
import { verifyAgendaOfficePackage,extractAgendaOfficeText } from "../../functions/_shared/agenda_studio_office_verification.ts";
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

Deno.test("C13 DOCX extracts main text only, denies deletion/field instruction and invalid archive",async()=>{
 const p=parts("docx");p[2][1]='<w:document xmlns:w="'+ns+'wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Board agenda বাংলা</w:t></w:r><w:del><w:r><w:t>deleted</w:t></w:r></w:del><w:r><w:instrText>hidden field</w:instrText></w:r></w:p><w:p><w:r><w:t>Next item</w:t></w:r></w:p></w:body></w:document>';
 const result=await extractAgendaOfficeText(zip(p,true),"board.docx",mime.docx);check(result==="Board agenda বাংলা\nNext item","Unexpected DOCX extraction: "+result);
 let denied=false;try{await extractAgendaOfficeText(zip([...p,["word/vbaProject.bin","x"]]),"board.docx",mime.docx);}catch{denied=true;}check(denied,"Unsafe archive extracted");
});
Deno.test("C13 XLSX extracts visible sheets and cached values in workbook order",async()=>{
 const p=parts("xlsx");p[2][1]='<workbook xmlns="'+ns+'spreadsheetml/2006/main" xmlns:r="'+ns+'officeDocument/2006/relationships"><sheets><sheet name="Plan" sheetId="1" r:id="r2"/></sheets></workbook>';
 p.push(["xl/_rels/workbook.xml.rels",'<Relationships xmlns="'+ns+'package/2006/relationships"><Relationship Id="r2" Type="'+ns+'officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="r3" Type="'+ns+'officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>'],["xl/worksheets/sheet1.xml",'<worksheet xmlns="'+ns+'spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><f>2+3</f><v>5</v></c></row></sheetData></worksheet>'],["xl/sharedStrings.xml",'<sst xmlns="'+ns+'spreadsheetml/2006/main"><si><t>Approved budget</t></si></sst>']);
 const result=await extractAgendaOfficeText(zip(p,true),"board.xlsx",mime.xlsx);check(result==="Sheet: Plan\nA1: Approved budget\nB1: 5","Unexpected XLSX extraction: "+result);
});
Deno.test("C13 PPTX extracts ordered visible slide text",async()=>{
 const p=parts("pptx");p[2][1]='<p:presentation xmlns:p="'+ns+'presentationml/2006/main" xmlns:r="'+ns+'officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="r2"/></p:sldIdLst></p:presentation>';
 p.push(["ppt/_rels/presentation.xml.rels",'<Relationships xmlns="'+ns+'package/2006/relationships"><Relationship Id="r2" Type="'+ns+'officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>'],["ppt/slides/slide1.xml",'<p:sld xmlns:p="'+ns+'presentationml/2006/main" xmlns:a="'+ns+'drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Board resolution</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>']);
 const result=await extractAgendaOfficeText(zip(p,true),"board.pptx",mime.pptx);check(result==="Slide 1\nBoard resolution","Unexpected PPTX extraction: "+result);
});
