/** LM-05 trusted worker ingress. No browser, user JWT, provider dispatch, or
 * commercial activation. A real server-side SQL authorization/append receipt
 * and provider-confirmed room/track are required for every lease. */
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const room = /^cv-room-[0-9a-f]{40}$/;
const session = /^SES-[A-Za-z0-9_-]{1,176}$/;
const speaker = /^cv-user-[0-9a-f]{40}$/;
const track = /^TR_[A-Za-z0-9_-]{1,180}$/;
const job = /^[A-Za-z0-9_-]{1,180}$/;
const MAX_REQUEST_BYTES = 16384;
export type CaptionCommand = {
  action: "authorize" | "append-final";
  captureId: string; roomName: string; sessionId: string; language: "en" | "bn"; jobId: string;
  speakerIdentity?: string; trackSid?: string; segmentId?: string; text?: string;
};
export type ProviderProof = { identities: string[]; trackConfirmed: boolean };
export interface CaptionControlDependencies {
  workerToken: string;
  enabled: boolean;
  providerProof(command: CaptionCommand): Promise<ProviderProof>;
  sqlControl(command: CaptionCommand, proof: ProviderProof): Promise<unknown>;
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function matches(value: unknown, re: RegExp): value is string { return typeof value === "string" && re.test(value); }
export function parseCaptionCommand(value: unknown): CaptionCommand {
  if (!object(value)) throw new Error("Invalid caption command.");
  const { action, captureId, roomName, sessionId, language, jobId, speakerIdentity, trackSid, segmentId, text } = value;
  if ((action !== "authorize" && action !== "append-final") || !matches(captureId,uuid)
    || !matches(roomName,room) || !matches(sessionId,session) || !["en","bn"].includes(String(language))
    || typeof language !== "string" || !matches(jobId,job)) throw new Error("Invalid caption scope.");
  const hasTrack = speakerIdentity !== undefined || trackSid !== undefined;
  if (hasTrack && (!matches(speakerIdentity,speaker) || !matches(trackSid,track))) throw new Error("Invalid caption track.");
  if (action === "append-final" && (!hasTrack || !matches(segmentId,uuid) || typeof text !== "string" || !text.trim()
    || new TextEncoder().encode(text).length > 8192)) throw new Error("Invalid transcript segment.");
  const allowed = new Set(["action","captureId","roomName","sessionId","language","jobId", ...(hasTrack ? ["speakerIdentity","trackSid"] : []), ...(action === "append-final" ? ["segmentId","text"] : [])]);
  if (Object.keys(value).some(k => !allowed.has(k))) throw new Error("Unexpected caption command field.");
  return {action,captureId,roomName,sessionId,language:language as "en"|"bn",jobId,
    ...(hasTrack ? {speakerIdentity:speakerIdentity as string,trackSid:trackSid as string} : {}),
    ...(action === "append-final" ? {segmentId:segmentId as string,text:(text as string).trim()} : {})};
}
export async function readBoundedCaptionCommand(request: Request): Promise<CaptionCommand> {
  const length = request.headers.get("Content-Length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length)>MAX_REQUEST_BYTES)) throw new Error("Oversized caption command.");
  if (!request.body) throw new Error("Missing caption command.");
  const reader=request.body.getReader(); const chunks: Uint8Array[]=[]; let size=0;
  try {
    while (true) {
      const {done,value}=await reader.read(); if(done) break;
      size+=value.byteLength; if(size>MAX_REQUEST_BYTES) { await reader.cancel(); throw new Error("Oversized caption command."); }
      chunks.push(value);
    }
  } finally {reader.releaseLock();}
  const bytes=new Uint8Array(size); let offset=0; for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  return parseCaptionCommand(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)));
}
/** Exact provider snapshot and SQL proof independently bind the worker's room,
 * job, language, and selected microphone track. No provider ID or recipient
 * can be requested by a browser. */
export function verifyCaptionControlReceipt(command: CaptionCommand, proof: ProviderProof, raw: unknown): Record<string, unknown> {
  if (!object(raw) || raw.allowed !== true) throw new Error("Caption authorization denied.");
  const identity = {captureId:command.captureId,roomName:command.roomName,sessionId:command.sessionId,language:command.language,jobId:command.jobId,
    ...(command.trackSid ? {speakerIdentity:command.speakerIdentity,trackSid:command.trackSid} : {})};
  if (Object.entries(identity).some(([key,val])=>raw[key]!==val) || typeof raw.leaseSeconds!=="number"
      || !Number.isFinite(raw.leaseSeconds) || raw.leaseSeconds<=0 || raw.leaseSeconds>5) throw new Error("Caption receipt scope or lease mismatch.");
  const result: Record<string,unknown>={...identity,allowed:true,leaseSeconds:raw.leaseSeconds};
  if(command.action==="append-final"){
    const recipients=raw.recipientIdentities;
    if(raw.persisted!==true || raw.segmentId!==command.segmentId || !Array.isArray(recipients)
      || recipients.length>4 || new Set(recipients).size!==recipients.length
      || recipients.some(id=>!matches(id,speaker)||!proof.identities.includes(id))) throw new Error("Caption persistence or recipients not verified.");
    Object.assign(result,{persisted:true,segmentId:command.segmentId,recipientIdentities:recipients});
  }
  return result;
}
async function validToken(header: string | null, expected: string): Promise<boolean> {
  if (expected.length<32 || !header?.startsWith("Bearer ") || header.length>1024) return false;
  const enc=new TextEncoder(); const [a,b]=await Promise.all([crypto.subtle.digest("SHA-256",enc.encode(header.slice(7))),crypto.subtle.digest("SHA-256",enc.encode(expected))]);
  let diff=0;const left=new Uint8Array(a),right=new Uint8Array(b);for(let i=0;i<left.length;i++)diff|=left[i]^right[i];return diff===0;
}
function reply(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
}
export function createCaptionControlHandler(deps: CaptionControlDependencies) {
  return async (request: Request): Promise<Response> => {
    if(request.method!=="POST")return reply(405,{error:"Method not allowed."});
    if(!deps.enabled || deps.workerToken.length<32)return reply(503,{error:"Caption control unavailable."});
    if(!await validToken(request.headers.get("Authorization"),deps.workerToken))return reply(401,{error:"Caption worker authorization required."});
    if(request.headers.get("Origin")!==null)return reply(403,{error:"Service-only operation."});
    let command: CaptionCommand;
    try { command=await readBoundedCaptionCommand(request); } catch {return reply(400,{error:"Invalid caption command."});}
    try {
      const proof=await deps.providerProof(command);
      if(!Array.isArray(proof.identities)||proof.identities.length<1||proof.identities.length>4
        ||new Set(proof.identities).size!==proof.identities.length||proof.identities.some(id=>!matches(id,speaker))
        ||(command.trackSid && (!proof.trackConfirmed || !proof.identities.includes(command.speakerIdentity!))))throw new Error("Provider proof unavailable.");
      return reply(200,verifyCaptionControlReceipt(command,proof,await deps.sqlControl(command,proof)));
    } catch {return reply(403,{error:"Caption operation not authorized."});}
  };
}
