import { describe,expect,it,vi } from "vitest";
import { createCaptionControlHandler, parseCaptionCommand } from "../../supabase/functions/convay-caption-control/control";
const token="server-only-worker-credential-1234567890123456789";
const ctx={captureId:"11111111-1111-4111-8111-111111111111",roomName:"cv-room-"+"a".repeat(40),sessionId:"SES-1",language:"bn",jobId:"job-1"};
const speaker="cv-user-"+"b".repeat(40), recipient="cv-user-"+"c".repeat(40);
const track={speakerIdentity:speaker,trackSid:"TR_1"};
const append={...ctx,...track,action:"append-final",segmentId:"22222222-2222-4222-8222-222222222222",text:"সভা শুরু"};
const identity={...ctx,...track};
function req(body:unknown=append,secret=token,origin?:string){
 return new Request("https://test.local",{method:"POST",headers:{Authorization:"Bearer "+secret,"Content-Type":"application/json",...(origin?{Origin:origin}:{})},body:JSON.stringify(body)});
}
function setup(){
 const providerProof=vi.fn(async()=>({identities:[speaker,recipient],trackConfirmed:true}));
 const sqlControl=vi.fn(async()=>({...identity,allowed:true,leaseSeconds:3,persisted:true,segmentId:append.segmentId,recipientIdentities:[recipient]}));
 return {providerProof,sqlControl,handler:createCaptionControlHandler({enabled:true,workerToken:token,providerProof,sqlControl})};
}
describe("LM-05 trusted edge caption ingress",()=>{
 it("returns only exact durable proof and explicit current recipients",async()=>{
  const {handler,sqlControl}=setup();const r=await handler(req());expect(r.status).toBe(200);
  expect(await r.json()).toEqual({...identity,allowed:true,leaseSeconds:3,persisted:true,segmentId:append.segmentId,recipientIdentities:[recipient]});
  expect(sqlControl).toHaveBeenCalledOnce();
 });
 it.each(["wrong","",token+"x"])("denies an invalid service authorization before any provider or SQL work",async bad=>{
  const {handler,providerProof,sqlControl}=setup();expect((await handler(req(append,bad))).status).toBe(401);
  expect(providerProof).not.toHaveBeenCalled();expect(sqlControl).not.toHaveBeenCalled();
 });
 it("denies disabled or browser requests even with a token",async()=>{
  const {handler,providerProof,sqlControl}=setup();
  expect((await handler(req(append,token,"https://evil.invalid"))).status).toBe(403);
  expect((await createCaptionControlHandler({enabled:false,workerToken:token,providerProof,sqlControl})(req())).status).toBe(503);
  expect(providerProof).not.toHaveBeenCalled();
 });
 it.each([{...append,tenantId:"foreign"},{...append,recipientIdentities:[]},{...append,trackSid:"fake"},{...append,text:"x".repeat(20000)},{...append,language:"zz"}])("rejects untrusted/malformed fields",async value=>{
  const {handler,providerProof}=setup();expect((await handler(req(value))).status).toBe(400);expect(providerProof).not.toHaveBeenCalled();
 });
 it("rejects an unverified microphone before persistence",async()=>{
  const {handler,providerProof,sqlControl}=setup();providerProof.mockResolvedValue({identities:[speaker],trackConfirmed:false});
  expect((await handler(req())).status).toBe(403);expect(sqlControl).not.toHaveBeenCalled();
 });
 it.each([{persisted:false},{leaseSeconds:6},{roomName:"foreign"},{segmentId:"foreign"},{recipientIdentities:["cv-user-"+"d".repeat(40)]},{allowed:false}])("never releases incorrect or missing SQL receipts",async patch=>{
  const {handler,sqlControl}=setup();sqlControl.mockResolvedValue({...identity,allowed:true,leaseSeconds:3,persisted:true,segmentId:append.segmentId,recipientIdentities:[recipient],...patch} as never);
  expect((await handler(req())).status).toBe(403);
 });
 it("accepts the worker's authorize-only room request and projects no payload text",async()=>{
  expect(parseCaptionCommand({...ctx,action:"authorize"})).toEqual({...ctx,action:"authorize"});
  const {handler,sqlControl}=setup();sqlControl.mockResolvedValue({...ctx,allowed:true,leaseSeconds:2} as never);
  const result=await handler(req({...ctx,action:"authorize"}));expect(result.status).toBe(200);
  expect(await result.json()).toEqual({...ctx,allowed:true,leaseSeconds:2});
 });
});
