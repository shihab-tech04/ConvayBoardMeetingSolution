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

import {createCaptionDispatchPollHandler,parseCaptionWork,selectExactCaptionDispatch,verifyCaptionWorkerJob,type CaptionDispatchDeps,type CaptionWork,type DispatchEvidence} from "../../supabase/functions/convay-caption-control/dispatch";
describe("caption trusted dispatch and cleanup watchdog",()=>{
 const token="synthetic-caption-dispatch-test-secret-not-real";
 const scope={captureId:"11111111-1111-4111-8111-111111111111",roomName:"cv-room-"+"a".repeat(40),sessionId:"SES-CAPTION",language:"bn" as const};
 const md=JSON.stringify(scope),work={...scope,action:"dispatch" as const,dispatchId:null,jobId:null};
 const provider=(job=true):DispatchEvidence=>({id:"AD_exact",room:scope.roomName,agentName:"convay-captions",metadata:md,deleted:false,
  jobs:job?[{id:"AJ_exact",dispatchId:"AD_exact",room:scope.roomName,agentName:"convay-captions",metadata:md}]:[]});
 const headers={Authorization:"Bearer "+token};
 const req=(init:RequestInit={})=>new Request("https://unit.test/caption/poll",{method:"POST",headers,...init});
 function fixture(overrides:Partial<CaptionDispatchDeps>={}){
  let dispatch:DispatchEvidence|undefined;let created=false;
  const deps:CaptionDispatchDeps={
    enabled:true,workerToken:token,
    pending:vi.fn(async()=>[work]),purge:vi.fn(async()=>0),
    roster:vi.fn(async()=>["cv-user-"+"b".repeat(40)]),
    claim:vi.fn(async w=>({...scope,dispatchAllowed:w.action==="dispatch"&&!created,leaseSeconds:5,dispatchId:w.dispatchId,jobId:w.jobId})),
    bind:vi.fn(async(s,id,job)=>({...s,dispatchId:id,jobId:job})),
    close:vi.fn(async(w,id)=>({captureId:w.captureId,dispatchId:id,closed:true})),
    list:vi.fn(async()=>dispatch?[dispatch]:[]),
    create:vi.fn(async()=>{created=true;dispatch=provider();return dispatch}),
    remove:vi.fn(async()=>{dispatch=undefined}),
    now:()=>0,...overrides
  };
  return {deps,handler:createCaptionDispatchPollHandler(deps),set:(d:DispatchEvidence|undefined)=>{dispatch=d}};
 }
 it("denies malformed, browser and disabled poll before querying work",async()=>{
  const f=fixture();
  expect((await f.handler(req({headers:{Authorization:"Bearer wrong"}}))).status).toBe(403);
  expect((await f.handler(req({headers:{...headers,Origin:"https://app.test"}}))).status).toBe(403);
  expect((await f.handler(req({body:"{}"}))).status).toBe(400);
  expect((await createCaptionDispatchPollHandler({...f.deps,enabled:false})(req())).status).toBe(503);
  expect(f.deps.pending).not.toHaveBeenCalled();
  expect(()=>parseCaptionWork({...work,providerKey:"fake"})).toThrow();
 });
 it("uses durable SQL claim, actual exact provider metadata and assigned job readback",async()=>{
  const f=fixture();const res=await f.handler(req());
  expect(res.status).toBe(200);expect(await res.json()).toEqual({attempted:1,verified:1,unverified:0,purged:0});
  expect(f.deps.create).toHaveBeenCalledExactlyOnceWith(scope.roomName,md);
  expect(f.deps.bind).toHaveBeenCalledWith(scope,"AD_exact","AJ_exact");
 });
 it("denies missing consent/roster and duplicate or foreign active dispatch before paid creation",async()=>{
  const denied=fixture({claim:async()=>{throw Error("Denied")}});expect((await denied.handler(req())).status).toBe(207);expect(denied.deps.create).not.toHaveBeenCalled();
  const unknown=fixture({roster:async()=>["unknown"]});expect((await unknown.handler(req())).status).toBe(207);expect(unknown.deps.create).not.toHaveBeenCalled();
  const foreign=fixture();foreign.set({...provider(),metadata:JSON.stringify({...scope,captureId:"22222222-2222-4222-8222-222222222222"})});
  expect((await foreign.handler(req())).status).toBe(207);expect(foreign.deps.create).not.toHaveBeenCalled();expect(foreign.deps.remove).not.toHaveBeenCalled();
  expect(()=>selectExactCaptionDispatch([provider(),provider()],scope,null,true)).toThrow();
 });
 it("reconciles an uncertain claimed dispatch without sending another create",async()=>{
  const existing:CaptionWork={...work,action:"reconcile"};
  const f=fixture({pending:async()=>[existing],claim:async()=>({...scope,dispatchAllowed:false,leaseSeconds:5,dispatchId:null,jobId:null})});
  f.set(provider());
  expect((await f.handler(req())).status).toBe(200);expect(f.deps.create).not.toHaveBeenCalled();
  expect(f.deps.bind).toHaveBeenCalledWith(scope,"AD_exact","AJ_exact");
  f.set(undefined);expect((await f.handler(req())).status).toBe(207);expect(f.deps.create).not.toHaveBeenCalled();
 });
 it("worker identity needs exact provider job assignment and never trusts a requested job alias",async()=>{
  const f=fixture();f.set(provider());
  const command={...scope,action:"authorize" as const,jobId:"AJ_exact"};
  await expect(verifyCaptionWorkerJob(f.deps,command)).resolves.toBeUndefined();
  await expect(verifyCaptionWorkerJob(f.deps,{...command,jobId:"AJ_other"})).rejects.toThrow();
  f.set(provider(false));await expect(verifyCaptionWorkerJob(f.deps,command)).rejects.toThrow();
  f.set({...provider(),jobs:[{...provider().jobs[0],dispatchId:"AD_wrong"}]});
  await expect(verifyCaptionWorkerJob(f.deps,command)).rejects.toThrow();
 });
 it("revocation or explicit stop deletes only exact bound dispatch and requires fresh deletion readback",async()=>{
  const w:CaptionWork={...work,action:"reconcile",dispatchId:"AD_exact",jobId:"AJ_exact"};
  const f=fixture({pending:async()=>[w],claim:async()=>{throw Error("Revoked")}});
  f.set(provider());expect((await f.handler(req())).status).toBe(200);
  expect(f.deps.remove).toHaveBeenCalledExactlyOnceWith(scope.roomName,"AD_exact");expect(f.deps.close).toHaveBeenCalledTimes(1);
  const unchanged=fixture({pending:async()=>[{...w,action:"stop"}],remove:async()=>{}});unchanged.set(provider());
  expect((await unchanged.handler(req())).status).toBe(207);expect(unchanged.deps.close).not.toHaveBeenCalled();
  unchanged.set({...provider(),id:"AD_wrong",jobs:[]});expect((await unchanged.handler(req())).status).toBe(207);
 });
 it("a failed purge is unverified, and no provider start is inferred",async()=>{
  const f=fixture({pending:async()=>[],purge:async()=>{throw Error("Offline")}});
  const response=await f.handler(req());expect(response.status).toBe(207);
  expect(await response.json()).toEqual({attempted:0,verified:0,unverified:0,purged:null});
 });
});
