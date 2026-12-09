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
export async function verifyAgendaOfficePackage(bytes: Uint8Array, fileName: string, mime: string) {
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
  return { format: fmt.ext, bytes: bytes.length, sha256: Array.from(digest, b => b.toString(16).padStart(2, "0")).join(""), verifier: "convay-ooxml-v1" };
}
