/**
 * C05 trusted provider-byte OOXML validation primitive. The caller must first
 * fetch exact private stored bytes under authorized scope; never use caller
 * claimed hashes, package results, or arbitrary URLs. Not an Edge endpoint.
 * Bounded, fail-closed package inspection; no execution, external relationship
 * fetch, XML DTD/entity expansion, extraction to disk or document publication.
 */
import { SaxesParser } from "npm:saxes@6.0.0";

const MAX_FILE = 15 * 1024 * 1024;
const MAX_EXPANDED = 64 * 1024 * 1024;
const MAX_ENTRY = 24 * 1024 * 1024;
const MAX_ENTRIES = 4096;
const utf8 = new TextDecoder("utf-8", { fatal: true });
const TYPES = "http://schemas.openxmlformats.org/package/2006/content-types";
const RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
const OFFICE_REL = new Set([
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument",
  "http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument",
]);
const FORMATS = {
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": {
    ext: "docx", main: "word/document.xml", root: "document", ns: "wordprocessingml",
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
  },
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
    ext: "xlsx", main: "xl/workbook.xml", root: "workbook", ns: "spreadsheetml",
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
  },
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": {
    ext: "pptx", main: "ppt/presentation.xml", root: "presentation", ns: "presentationml",
    type: "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml",
  },
} as const;
type Format = keyof typeof FORMATS;
const deny = (message: string): never => { throw new Error("OOXML_VALIDATION: " + message); };
const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  let c = i;
  for (let j = 0; j < 8; j++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  return c >>> 0;
});
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = (c >>> 8) ^ crcTable[(c ^ b) & 255];
  return (c ^ 0xffffffff) >>> 0;
}
function validName(name: string): boolean {
  const parts = name.replace(/\/$/, "").split("/");
  return name.length > 0 && name.length <= 512 && !/[\x00-\x1f\x7f\\:%?#]/.test(name)
    && !name.startsWith("/") && parts.every(p => p !== "" && p !== "." && p !== "..");
}
const blockedPath = /(?:^|\/)(?:vba[^/]*|activex|embeddings|encryptedpackage|encryptioninfo|customui)(?:\/|$)|\.(?:exe|dll|com|bat|cmd|ps1|vbs|js|jse|mjs|cjs|scr|jar|msi|bin|docm|xlsm|pptm|xlam|dotm|potm|xltm)$/i;
const blockedType = /macroenabled|vbaproject|vbadata|activex|oleobject|embeddedpackage|encryptedpackage|encryptioninfo|x-msdownload|javascript/i;

async function inflateBounded(bytes: Uint8Array, size: number): Promise<Uint8Array> {
  // Native compression streams reject an incomplete stream and additional bytes
  // after its end; never use Node's unsupported Deno zlib info option.
  const reader = new Response(bytes).body!.pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const output = new Uint8Array(size);
  let offset = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > size) {
        await reader.cancel();
        deny("Expanded ZIP part exceeds declared size");
      }
      output.set(value, offset);
      offset += value.length;
    }
  } finally {
    reader.releaseLock();
  }
  if (offset !== size) deny("Expanded ZIP part size mismatch");
  return output;
}
async function zipEntries(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  if (!(bytes instanceof Uint8Array) || bytes.length < 22 || bytes.length > MAX_FILE) deny("Archive size outside limits");
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (p: number) => { if (p < 0 || p + 2 > bytes.length) deny("Truncated ZIP"); return v.getUint16(p, true); };
  const u32 = (p: number) => { if (p < 0 || p + 4 > bytes.length) deny("Truncated ZIP"); return v.getUint32(p, true); };
  const part = (p: number, n: number) => {
    if (p < 0 || n < 0 || p + n > bytes.length) deny("Truncated ZIP part");
    return bytes.subarray(p, p + n);
  };
  const extra = (p: number, n: number) => {
    const end = p + n; part(p, n);
    while (p < end) {
      if (p + 4 > end) deny("Malformed ZIP extra field");
      const id = u16(p), size = u16(p + 2);
      if ([1, 0x17, 0x9901].includes(id) || p + 4 + size > end) deny("ZIP64/encrypted/invalid extra field");
      p += 4 + size;
    }
  };
  let end = -1;
  for (let p = bytes.length - 22; p >= Math.max(0, bytes.length - 65557); p--) {
    if (u32(p) === 0x06054b50 && p + 22 + u16(p + 20) === bytes.length) { end = p; break; }
  }
  if (end < 0 || u16(end + 4) || u16(end + 6) || u16(end + 8) !== u16(end + 10)) deny("Unsupported split/truncated ZIP");
  const count = u16(end + 10), cdSize = u32(end + 12), cd = u32(end + 16);
  if (!count || count > MAX_ENTRIES || cd + cdSize !== end) deny("Invalid central directory");
  let p = cd, expanded = 0;
  const result = new Map<string, Uint8Array>();
  const folded = new Set<string>();
  const ranges: { start: number; end: number }[] = [];
  for (let i = 0; i < count; i++) {
    if (p + 46 > end || u32(p) !== 0x02014b50) deny("Malformed central directory");
    const madeBy = u16(p + 4), flags = u16(p + 8), method = u16(p + 10), crc = u32(p + 16);
    const compressed = u32(p + 20), size = u32(p + 24), nl = u16(p + 28), xl = u16(p + 30), cl = u16(p + 32);
    const disk = u16(p + 34), attr = u32(p + 38), local = u32(p + 42), next = p + 46 + nl + xl + cl;
    if (next > end || disk !== 0 || flags & ~0x080e || ![0, 8].includes(method)) deny("Encrypted or unsupported ZIP method/flags");
    if (method === 0 && compressed !== size) deny("Stored ZIP size mismatch");
    if (size > MAX_ENTRY || (expanded += size) > MAX_EXPANDED) deny("Expanded ZIP exceeds validation limits");
    const name = utf8.decode(part(p + 46, nl)), lower = name.toLowerCase();
    if (!validName(name) || blockedPath.test(name) || folded.has(lower)) deny("Unsafe or duplicate package part");
    if ((madeBy >>> 8) === 3) {
      const kind = (attr >>> 16) & 0xf000;
      if (kind && kind !== 0x8000 && kind !== 0x4000) deny("Nonregular ZIP entry");
    }
    folded.add(lower);
    extra(p + 46 + nl, xl);
    if (local + 30 > cd || u32(local) !== 0x04034b50 || u16(local + 6) !== flags || u16(local + 8) !== method) deny("Local ZIP header mismatch");
    const localNameLen = u16(local + 26), localExtraLen = u16(local + 28);
    const start = local + 30 + localNameLen + localExtraLen;
    if (start + compressed > cd || utf8.decode(part(local + 30, localNameLen)) !== name) deny("Local ZIP identity mismatch");
    extra(local + 30 + localNameLen, localExtraLen);
    let finish = start + compressed;
    if (flags & 8) {
      const lc = u32(local + 14), lz = u32(local + 18), ls = u32(local + 22);
      if ((lc && lc !== crc) || (lz && lz !== compressed) || (ls && ls !== size)) deny("ZIP descriptor header mismatch");
      if (u32(finish) === 0x08074b50) finish += 4;
      if (finish + 12 > cd || u32(finish) !== crc || u32(finish + 4) !== compressed || u32(finish + 8) !== size) deny("ZIP data descriptor mismatch");
      finish += 12;
    } else if (u32(local + 14) !== crc || u32(local + 18) !== compressed || u32(local + 22) !== size) deny("ZIP local size/checksum mismatch");
    ranges.push({ start: local, end: finish });
    let output: Uint8Array;
    if (method === 0) output = part(start, compressed);
    else {
      output = await inflateBounded(part(start, compressed), size);
    }
    if (output.length !== size || crc32(output) !== crc) deny("ZIP CRC or uncompressed size mismatch");
    if (name.endsWith("/")) { if (size !== 0) deny("Directory contains bytes"); }
    else result.set(name, output);
    p = next;
  }
  if (p !== end) deny("Unexpected central directory bytes");
  let previous = 0;
  for (const r of ranges.sort((a, b) => a.start - b.start)) {
    if (r.start !== previous || r.end <= r.start) deny("Overlapping, gapped or prefixed ZIP data");
    previous = r.end;
  }
  if (previous !== cd) deny("Unexpected local ZIP bytes");
  return result;
}
type XmlTag = { local: string; uri: string; attributes: Record<string, { local: string; uri: string; value: string }> };
function attr(tag: XmlTag, name: string): string | undefined {
  return Object.values(tag.attributes).find(a => a.local === name && !a.uri)?.value;
}
function xml(bytes: Uint8Array, visitor?: (tag: XmlTag, depth: number) => void): XmlTag {
  let decoded: string;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) decoded = new TextDecoder("utf-16le", { fatal: true }).decode(bytes);
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) decoded = new TextDecoder("utf-16be", { fatal: true }).decode(bytes);
  else decoded = utf8.decode(bytes);
  const parser = new SaxesParser({ xmlns: true });
  let root: XmlTag | undefined, depth = 0, count = 0;
  parser.on("error", () => deny("Unreadable XML part"));
  parser.on("doctype", () => deny("DTD is prohibited"));
  parser.on("opentag", raw => {
    const tag = raw as XmlTag;
    if (++depth > 128 || ++count > 1_000_000) deny("XML complexity exceeds validation limit");
    if (!root) root = tag;
    visitor?.(tag, depth);
  });
  parser.on("closetag", () => { depth--; });
  parser.write(decoded).close();
  if (!root || depth !== 0) deny("Incomplete XML part");
  return root!;
}
function relSource(name: string): string {
  if (name === "_rels/.rels") return "";
  const match = /^(.*\/)?_rels\/([^/]+)\.rels$/.exec(name);
  if (!match) deny("Malformed relationship part name");
  return (match![1] || "") + match![2];
}
function targetPart(source: string, target: string): string {
  if (!target || /[\x00-\x1f\x7f\\:%?#]/.test(target)) deny("Ambiguous internal relationship target");
  const base = target.startsWith("/") ? [] : source.split("/").slice(0, -1);
  for (const segment of target.replace(/^\//, "").split("/")) {
    if (segment === "..") { if (!base.length) deny("Relationship escapes package"); base.pop(); }
    else if (segment === "." || !segment) deny("Ambiguous relationship path");
    else base.push(segment);
  }
  const path = base.join("/");
  if (!validName(path)) deny("Unsafe relationship target");
  return path;
}
async function inspectAgendaOfficePackage(bytes: Uint8Array, fileName: string, mime: string) {
  if (!Object.hasOwn(FORMATS, mime)) deny("Unsupported Office MIME");
  const fmt = FORMATS[mime as Format];
  if (typeof fileName !== "string" || !fileName.toLowerCase().endsWith("." + fmt.ext) || /[\x00-\x1f\x7f\\/]/.test(fileName)) deny("File name/MIME mismatch");
  const files = await zipEntries(bytes);
  const manifest = files.get("[Content_Types].xml"), rootRels = files.get("_rels/.rels"), main = files.get(fmt.main);
  if (!manifest || !rootRels || !main) deny("Missing required Office package part");
  const defaults = new Map<string, string>(), overrides = new Map<string, string>();
  const mt = xml(manifest!, (tag, depth) => {
    if (depth === 1) return;
    if (depth !== 2 || tag.uri !== TYPES || !["Default", "Override"].includes(tag.local)) deny("Invalid content type manifest");
    const type = attr(tag, "ContentType");
    if (!type || blockedType.test(type)) deny("Macro, executable or unsafe content type");
    if (tag.local === "Default") {
      const key = attr(tag, "Extension")?.toLowerCase();
      if (!key || !/^[a-z0-9]+$/.test(key) || defaults.has(key)) deny("Invalid default content type");
      defaults.set(key!, type!);
    } else {
      const raw = attr(tag, "PartName"), key = raw?.slice(1);
      if (!raw?.startsWith("/") || !key || !validName(key) || overrides.has(key) || !files.has(key)) deny("Invalid override content type");
      overrides.set(key!, type!);
    }
  });
  if (mt.local !== "Types" || mt.uri !== TYPES || overrides.get(fmt.main) !== fmt.type) deny("Office package type mismatch");
  let officeLinks = 0;
  for (const [name, value] of files) {
    if (name === "[Content_Types].xml") continue;
    const ext = name.split(".").pop()?.toLowerCase() || "";
    const type = overrides.get(name) || defaults.get(ext);
    if (!type || blockedType.test(type)) deny("Missing or unsafe declared part type");
    if (name.endsWith(".rels")) {
      const source = relSource(name);
      if (source && !files.has(source)) deny("Orphan relationship part");
      const ids = new Set<string>();
      const rt = xml(value, (tag, depth) => {
        if (depth === 1) return;
        if (depth !== 2 || tag.local !== "Relationship" || tag.uri !== RELS) deny("Malformed relationship XML");
        const id = attr(tag, "Id"), kind = attr(tag, "Type"), target = attr(tag, "Target"), mode = attr(tag, "TargetMode");
        if (!id || ids.has(id) || !kind || !target || (mode && mode !== "External" && mode !== "Internal")
          || blockedType.test(kind) || /\/(?:package|control|attachedTemplate|vbaProject|oleObject)$/i.test(kind)) deny("Unsafe relationship");
        ids.add(id!);
        if (mode === "External") {
          // Ordinary hyperlinks may remain inert; never fetch them.
          if (!/\/hyperlink$/i.test(kind!)) deny("External active content relationship");
          return;
        }
        const resolved = targetPart(source, target!);
        if (!files.has(resolved)) deny("Missing relationship target");
        if (name === "_rels/.rels" && OFFICE_REL.has(kind!)) {
          if (resolved !== fmt.main) deny("Wrong Office main relationship");
          officeLinks++;
        }
      });
      if (rt.local !== "Relationships" || rt.uri !== RELS) deny("Invalid relationship root");
    } else if (ext === "xml" || ext === "vml" || /(?:\+xml|\/xml)$/i.test(type!)) {
      const tag = xml(value);
      if (name === fmt.main && (tag.local !== fmt.root || ![
        "http://schemas.openxmlformats.org/" + fmt.ns + "/2006/main",
        "http://purl.oclc.org/ooxml/" + fmt.ns + "/main",
      ].includes(tag.uri))) deny("Invalid Office main XML root");
    }
  }
  if (officeLinks !== 1) deny("Missing or duplicate Office main relationship");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
  return { files, proof: { format: fmt.ext, bytes: bytes.length, sha256: Array.from(digest, b => b.toString(16).padStart(2, "0")).join(""), verifier: "convay-ooxml-v1" } };
}

export async function verifyAgendaOfficePackage(bytes: Uint8Array, fileName: string, mime: string) {
 return (await inspectAgendaOfficePackage(bytes,fileName,mime)).proof;
}

// C13: semantic text extraction only after the same complete package validation.
// Do not evaluate formulae, follow links, render active content or send archives.
// Reject oversized/unsupported text rather than silently truncating it.
const officeNs=(kind:string)=>new Set(["http://schemas.openxmlformats.org/"+kind+"/2006/main","http://purl.oclc.org/ooxml/"+kind+"/main"]);
const relationshipNs=new Set(["http://schemas.openxmlformats.org/officeDocument/2006/relationships","http://purl.oclc.org/ooxml/officeDocument/relationships"]);
function scanText(bytes:Uint8Array, handlers:{open?:(tag:XmlTag,stack:XmlTag[])=>void;text?:(value:string,stack:XmlTag[])=>void;close?:(tag:XmlTag,stack:XmlTag[])=>void}){
 let decoded:string;
 if(bytes[0]===0xff&&bytes[1]===0xfe)decoded=new TextDecoder("utf-16le",{fatal:true}).decode(bytes);
 else if(bytes[0]===0xfe&&bytes[1]===0xff)decoded=new TextDecoder("utf-16be",{fatal:true}).decode(bytes);
 else decoded=utf8.decode(bytes);
 const parser=new SaxesParser({xmlns:true});const stack:XmlTag[]=[];let count=0;
 parser.on("error",()=>deny("Invalid extractable XML"));
 parser.on("doctype",()=>deny("DTD is prohibited"));
 parser.on("opentag",raw=>{if(++count>1_000_000||stack.length>=128)deny("XML complexity exceeds validation limit");const tag=raw as XmlTag;stack.push(tag);handlers.open?.(tag,stack);});
 parser.on("text",v=>handlers.text?.(v,stack));
 parser.on("cdata",v=>handlers.text?.(v,stack));
 parser.on("closetag",()=>{const tag=stack[stack.length-1];handlers.close?.(tag,stack);stack.pop();});
 parser.write(decoded).close();
}
function required(files:Map<string,Uint8Array>,name:string){const v=files.get(name);if(!v)deny("Missing extractable package part");return v!;}
function relations(files:Map<string,Uint8Array>,source:string,suffix:string){
 const slash=source.lastIndexOf("/"), rel=source.slice(0,slash+1)+"_rels/"+source.slice(slash+1)+".rels", result=new Map<string,string>();
 scanText(required(files,rel),{open(tag){if(tag.uri!==RELS||tag.local!=="Relationship")return;
  const kind=attr(tag,"Type"),key=attr(tag,"Id"),target=attr(tag,"Target");
  if(kind?.endsWith("/"+suffix)&&attr(tag,"TargetMode")!=="External"&&key&&target)result.set(key,targetPart(source,target));
 }});return result;
}
function relationId(tag:XmlTag){return Object.values(tag.attributes).find(a=>a.local==="id"&&relationshipNs.has(a.uri))?.value;}
function textSink(limit=24000){let size=0;const parts:string[]=[];return {add(s:string){size+=Array.from(s).length;if(size>limit)deny("Extracted text exceeds approved limit");parts.push(s);},value(){return parts.join("");}};}
function paragraphText(bytes:Uint8Array,ns:Set<string>,word=false){
 const out=textSink();
 const hidden=(stack:XmlTag[])=>word&&stack.some(t=>ns.has(t.uri)&&["del","moveFrom","instrText"].includes(t.local));
 scanText(bytes,{text(v,stack){const t=stack[stack.length-1];if(t&&ns.has(t.uri)&&t.local==="t"&&!hidden(stack))out.add(v);},
 open(t,stack){if(ns.has(t.uri)&&!hidden(stack)){if(t.local==="tab")out.add("\t");if(t.local==="br")out.add("\n");}},
 close(t,stack){if(ns.has(t.uri)&&t.local==="p"&&!hidden(stack))out.add("\n");}});
 return out.value().trim();
}
export async function extractAgendaOfficeText(bytes:Uint8Array,fileName:string,mime:string):Promise<string>{
 const {files,proof}=await inspectAgendaOfficePackage(bytes,fileName,mime);
 const out=textSink();
 if(proof.format==="docx"){
  out.add(paragraphText(required(files,"word/document.xml"),officeNs("wordprocessingml"),true));
 }else if(proof.format==="pptx"){
  const ns=officeNs("presentationml"), rel=relations(files,"ppt/presentation.xml","slide"), ids:string[]=[];
  scanText(required(files,"ppt/presentation.xml"),{open(t){if(ns.has(t.uri)&&t.local==="sldId"){const id=relationId(t);if(!id||ids.includes(id))deny("Ambiguous slide identity");ids.push(id!);}}});
  for(let i=0;i<ids.length;i++){
   const path=rel.get(ids[i]);if(!path||!/^ppt\/slides\/[^/]+\.xml$/.test(path))deny("Unresolved slide identity");
   const slide=required(files,path!);let hidden=false;scanText(slide,{open(t,stack){if(stack.length===1&&attr(t,"show")==="0")hidden=true;}});
   if(!hidden)out.add("Slide "+(i+1)+"\n"+paragraphText(slide,officeNs("drawingml"))+"\n");
  }
 }else{
  const ns=officeNs("spreadsheetml"), rel=relations(files,"xl/workbook.xml","worksheet"), sheets:{name:string;id:string}[]=[];
  scanText(required(files,"xl/workbook.xml"),{open(t){if(ns.has(t.uri)&&t.local==="sheet"&&(!attr(t,"state")||attr(t,"state")==="visible")){const id=relationId(t),name=attr(t,"name");if(!id||!name||sheets.some(s=>s.id===id))deny("Ambiguous worksheet identity");sheets.push({id:id!,name:name!});}}});
  const shared:string[]=[];let sharedPart:string|undefined;
  // The shared-string relationship is not necessarily named sharedStrings.xml.
  const strings=relations(files,"xl/workbook.xml","sharedStrings");if(strings.size>1)deny("Ambiguous shared strings");for(const p of strings.values())sharedPart=p;
  if(sharedPart){let item:ReturnType<typeof textSink>|null=null;let total=0;
   scanText(required(files,sharedPart),{open(t){if(ns.has(t.uri)&&t.local==="si")item=textSink();},text(v,stack){const t=stack[stack.length-1];if(item&&t&&ns.has(t.uri)&&t.local==="t"&&!stack.some(a=>a.local==="rPh"))item.add(v);},close(t){if(ns.has(t.uri)&&t.local==="si"&&item){const v=item.value();total+=v.length;if(total>240000||shared.length>=100000)deny("Shared strings exceed extraction limits");shared.push(v);item=null;}}});
  }
  for(const sheet of sheets){
   const path=rel.get(sheet.id);if(!path||!/^xl\/worksheets\/[^/]+\.xml$/.test(path))deny("Unresolved worksheet identity");
   out.add("Sheet: "+sheet.name+"\n");
   let cell:{address:string;type:string;raw:ReturnType<typeof textSink>;inline:ReturnType<typeof textSink>}|null=null;
   scanText(required(files,path!),{open(t,stack){if(ns.has(t.uri)&&t.local==="c"&&stack.some(x=>ns.has(x.uri)&&x.local==="sheetData")){const address=attr(t,"r")??"";if(!/^[A-Z]{1,3}[1-9][0-9]{0,6}$/.test(address))deny("Unresolved cell identity");cell={address,type:attr(t,"t")??"n",raw:textSink(),inline:textSink()};}},
    text(v,stack){const t=stack[stack.length-1];if(!cell||!t||!ns.has(t.uri))return;if(t.local==="v")cell.raw.add(v);else if(t.local==="t"&&stack.some(a=>ns.has(a.uri)&&a.local==="is")&&!stack.some(a=>a.local==="rPh"))cell.inline.add(v);},
    close(t){if(!cell||!ns.has(t.uri)||t.local!=="c")return;let v=cell.raw.value();if(cell.type==="s"){if(!/^\d+$/.test(v)||!Number.isSafeInteger(Number(v))||Number(v)>=shared.length)deny("Unresolved shared-string cell");v=shared[Number(v)];}else if(cell.type==="inlineStr")v=cell.inline.value();else if(!["n","str","b","e","d"].includes(cell.type))deny("Unsupported cell value type");
     if(v.trim())out.add(cell.address+": "+v+"\n");cell=null;}});
  }
 }
 const value=out.value().trim();
 // Headings alone are not evidence of extractable content.
 if(!value||!value.split("\n").some(s=>s.trim()&&!/^Slide \d+$|^Sheet: /.test(s)))deny("No extractable attachment text");
 return value;
}
