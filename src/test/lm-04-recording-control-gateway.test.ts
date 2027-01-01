import { describe, expect, it, vi } from "vitest";
import { createRecordingControlHandler, parseRecordingCommand, verifyRecordingAuthorization, type RecordingControlDeps, type RecordingCommand } from "../../supabase/functions/convay-recording-control/control";
import type { EgressEvidence } from "../../supabase/functions/convay-livekit/recordingProvider";
const token="synthetic-test-worker-token-that-is-not-a-real-secret";
const id="10000000-0000-4000-8000-000000000001",tenant="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",roomName="cv-room-"+"1".repeat(40),sessionId="SES-RECORD",providerId="EG_exact";
const base={reservationId:id,roomName,sessionId},identities=["cv-user-"+"2".repeat(40)];
const evidence=(status:number):EgressEvidence=>({egressId:providerId,roomName,status,backupStorageUsed:false});
const req=(action:RecordingCommand["action"],opts:RequestInit={},override:Record<string,unknown>={})=>new Request("https://unit.test/control",{method:"POST",headers:{Authorization:"Bearer "+token,...opts.headers},body:JSON.stringify({...base,action,...override}),...opts});
const authorization=(c:RecordingCommand,extra:Record<string,unknown>={})=>({...base,tenantId:tenant,providerId:c.action==="start"?null:providerId,state:c.action==="start"?"issued":"recording",captureAllowed:c.action!=="stop",dispatchAllowed:c.action==="start",leaseSeconds:c.action==="stop"?0:5,...extra});
function fixture(overrides:Partial<RecordingControlDeps>={}){
 let current=0;let t=0;
 const transport={list:vi.fn(async()=>current?[evidence(current)]:[]),start:vi.fn(async()=>{current=1;return evidence(1)}),stop:vi.fn(async()=>{current=2;return evidence(2)})};
 const deps:RecordingControlDeps={enabled:true,workerToken:token,transport,providerIdentities:vi.fn(async()=>identities),
  authorize:vi.fn(async(c)=>authorization(c)),bind:vi.fn(async()=>({...base,providerId,state:"starting"})),
  observe:vi.fn(async(_c,e,s)=>({...base,providerId,state:e.status===1?"recording":e.status===2?"processing":e.status===3&&s?"ready":"processing"})),
  privateBucket:vi.fn(async()=>true),verifyPrivateObject:vi.fn(async()=>null),now:()=>t,...overrides};
 const setTime=(v:number)=>{t=v};const setStatus=(v:number)=>{current=v};
 return {deps,transport,handler:createRecordingControlHandler(deps),setTime,setStatus};
}
describe("LM-04 service-only recording controller",()=>{
 it("guards disabled, wrong credential, browser origin and method",async()=>{
   const f=fixture();expect((await f.handler(req("start",{headers:{Origin:"https://web.test",Authorization:"Bearer "+token}}))).status).toBe(403);
   expect((await f.handler(req("start",{headers:{Authorization:"Bearer wrong"}}))).status).toBe(401);
   expect((await f.handler(new Request("https://unit.test/control"))).status).toBe(405);
   expect((await fixture({enabled:false}).handler(req("start"))).status).toBe(503);
   expect(f.transport.start).not.toHaveBeenCalled();
 });
 it.each([{providerId:"EG_untrusted"},{sessionId:"bad"},{roomName:"room"},{actor:"user"},{reservationId:"bad"},{action:"pause"}])("rejects untrusted or malformed fields %j",async override=>{
   const f=fixture();expect((await f.handler(req("start",{},override))).status).toBe(400);expect(f.deps.authorize).not.toHaveBeenCalled();
 });
 it("requires independently private bucket before consuming start reservation",async()=>{
   const f=fixture({privateBucket:vi.fn(async()=>false)});
   expect((await f.handler(req("start"))).status).toBe(409);expect(f.deps.authorize).not.toHaveBeenCalled();expect(f.transport.start).not.toHaveBeenCalled();
 });
 it("binds one exact start, then refreshes SQL consent and observes actual provider",async()=>{
   const f=fixture();const result=await f.handler(req("start"));expect(result.status).toBe(200);expect(await result.json()).toMatchObject({state:"recording",providerId,captureAllowed:true});
   expect(f.transport.start).toHaveBeenCalledTimes(1);expect(f.transport.start).toHaveBeenCalledWith(roomName,"tenant/"+tenant+"/"+roomName+"/"+id+".mp4");
   expect(f.deps.bind).toHaveBeenCalledWith({...base,action:"start"},providerId);expect(f.deps.authorize).toHaveBeenCalledTimes(2);
   expect(f.deps.observe).toHaveBeenCalledTimes(1);
 });
 it("does not start an unresolved issued replay",async()=>{
   const f=fixture({authorize:vi.fn(async c=>authorization(c,{dispatchAllowed:false}))});
   expect(await (await f.handler(req("start"))).json()).toMatchObject({state:"unknown",stopPending:true});
   expect(f.transport.start).not.toHaveBeenCalled();
 });
 it("denies changed SQL receipt, unknown roster, lease expiry and preexisting recording without start",async()=>{
   const wrong=fixture({authorize:vi.fn(async c=>authorization(c,{roomName:"cv-room-"+"7".repeat(40)}))});
   expect((await wrong.handler(req("start"))).status).toBe(409);expect(wrong.transport.start).not.toHaveBeenCalled();
   const unknown=fixture({providerIdentities:async()=>["guest"],authorize:vi.fn(async(_c,ids)=>{expect(ids).toEqual([]);throw Error("Denied")})});
   expect((await unknown.handler(req("start"))).status).toBe(409);
   const existing=fixture();existing.setStatus(1);expect((await existing.handler(req("start"))).status).toBe(409);expect(existing.transport.start).not.toHaveBeenCalled();
   const expired=fixture();vi.mocked(expired.deps.authorize).mockImplementation(async c=>{expired.setTime(6000);return authorization(c)});
   expect((await expired.handler(req("start"))).status).toBe(409);expect(expired.transport.start).not.toHaveBeenCalled();
 });
 it("on revoked consent after a verified start, stops only the exact provider and reads back",async()=>{
   const f=fixture({authorize:vi.fn(async c=>authorization(c,c.action==="reconcile"?{captureAllowed:false,leaseSeconds:0}:{}))});
   const res=await f.handler(req("start"));expect(res.status).toBe(200);expect(await res.json()).toMatchObject({state:"processing",captureAllowed:false,stopPending:true});
   expect(f.transport.stop).toHaveBeenCalledExactlyOnceWith(providerId);
 });
 it("a failed SQL binding triggers best-effort exact stop, and not a second start",async()=>{
   const f=fixture({bind:async()=>{throw Error("Network")}});
   expect((await f.handler(req("start"))).status).toBe(409);
   expect(f.transport.start).toHaveBeenCalledTimes(1);expect(f.transport.stop).toHaveBeenCalledExactlyOnceWith(providerId);
 });
 it("explicit stop never needs roster permission but does need bound exact provider",async()=>{
   const f=fixture();f.setStatus(1);
   const res=await f.handler(req("stop"));expect(res.status).toBe(200);expect(f.deps.providerIdentities).not.toHaveBeenCalled();expect(f.transport.stop).toHaveBeenCalledWith(providerId);
   const wrong=fixture();vi.mocked(wrong.transport.list).mockResolvedValue([{...evidence(1),roomName:"foreign"}]);expect((await wrong.handler(req("stop"))).status).toBe(409);expect(wrong.transport.stop).not.toHaveBeenCalled();
 });
 it("rejects phantom ready receipt; requires private exact MP4 evidence",async()=>{
   const bad=fixture({observe:async()=>({...base,providerId,state:"ready"})});bad.setStatus(3);expect((await bad.handler(req("reconcile"))).status).toBe(409);
   const good=fixture({verifyPrivateObject:async key=>({objectKey:key,contentType:"video/mp4",sizeBytes:100,privateBucket:true})});good.setStatus(3);
   expect(await (await good.handler(req("reconcile"))).json()).toMatchObject({state:"ready"});
 });
 it("rejects a fake dispatch lease on a stop request",()=>{
   expect(()=>verifyRecordingAuthorization({...base,action:"stop"},authorization({...base,action:"start"}))).toThrow();
   expect(()=>parseRecordingCommand({...base,action:"start",consented:true})).toThrow();
 });
});

import { createRecordingPollHandler } from "../../supabase/functions/convay-recording-control/control";
describe("trusted bounded recording dispatch/watchdog poll",()=>{
  const pollReq=(headers:Record<string,string>={Authorization:"Bearer "+token},options:RequestInit={})=>new Request("https://unit.test/control/poll",{method:"POST",headers,...options});
  it("rejects browser, wrong token, payload and disabled scheduler before querying work",async()=>{
    const f=fixture();const pending=vi.fn(async()=>[]);
    const handler=createRecordingPollHandler(f.deps,pending);
    expect((await handler(pollReq({Authorization:"Bearer wrong"}))).status).toBe(403);
    expect((await handler(pollReq({Authorization:"Bearer "+token,Origin:"https://app.test"}))).status).toBe(403);
    expect((await handler(pollReq(undefined,{body:"{}"}))).status).toBe(400);
    expect((await createRecordingPollHandler({...f.deps,enabled:false},pending)(pollReq())).status).toBe(503);
    expect(pending).not.toHaveBeenCalled();
  });
  it("never dispatches malformed, oversized or duplicate feed",async()=>{
    const f=fixture();
    for(const result of [[{...base,action:"start",tenantId:tenant}],[{...base,action:"start"},{...base,action:"stop"}],Array(5).fill({...base,action:"start"})]){
      expect((await createRecordingPollHandler(f.deps,async()=>result)(pollReq())).status).toBe(409);
    }
    expect(f.transport.start).not.toHaveBeenCalled();expect(f.transport.stop).not.toHaveBeenCalled();
  });
  it("uses exact SQL start work through the existing controller, not a bypass",async()=>{
    const f=fixture();const pending=vi.fn(async()=>[{...base,action:"start"}]);
    const res=await createRecordingPollHandler(f.deps,pending)(pollReq());
    expect(pending).toHaveBeenCalledExactlyOnceWith(4);
    expect(res.status).toBe(200);expect(await res.json()).toEqual({attempted:1,verified:1,unverified:0});
    expect(f.transport.start).toHaveBeenCalledTimes(1);
  });
  it("failed/ambiguous reservation readback is explicitly unverified, never counted as active",async()=>{
    const f=fixture({authorize:vi.fn(async c=>authorization(c,{state:"issued",providerId:null,dispatchAllowed:false,captureAllowed:false,leaseSeconds:0}))});
    const res=await createRecordingPollHandler(f.deps,async()=>[{...base,action:"reconcile"}])(pollReq());
    expect(res.status).toBe(207);expect(await res.json()).toEqual({attempted:1,verified:0,unverified:1});
    expect(f.transport.start).not.toHaveBeenCalled();
  });
});


describe("lost start acknowledgment exact recovery",()=>{
  const output="tenant/"+tenant+"/"+roomName+"/"+id+".mp4";
  it("binds exactly one independently proven output, reauthorizes and stops after revocation",async()=>{
    const f=fixture();let bound=false;
    vi.mocked(f.deps.authorize).mockImplementation(async c=>authorization(c,{providerId:bound?providerId:null,state:bound?"recording":"issued",dispatchAllowed:false,captureAllowed:false,leaseSeconds:0}));
    vi.mocked(f.deps.bind).mockImplementation(async()=>{bound=true;return {...base,providerId,state:"starting"}});
    f.setStatus(1);
    vi.mocked(f.transport.list).mockImplementation(async()=>[ {...evidence(f.transport.stop.mock.calls.length?2:1),privateRequestedOutputKey:output} ]);
    const r=await f.handler(req("stop"));
    expect(r.status).toBe(200);expect(await r.json()).toMatchObject({state:"processing",providerId,captureAllowed:false});
    expect(f.deps.bind).toHaveBeenCalledExactlyOnceWith({...base,action:"stop"},providerId);
    expect(f.transport.start).not.toHaveBeenCalled();expect(f.transport.stop).toHaveBeenCalledExactlyOnceWith(providerId);
  });
  it.each([ {jobs:[]}, {jobs:[{...evidence(1),privateRequestedOutputKey:"wrong"}]}, {jobs:[{...evidence(1),roomName:"foreign",privateRequestedOutputKey:output}]}, {jobs:[{...evidence(1),privateRequestedOutputKey:output},{...evidence(1),egressId:"EG_duplicate",privateRequestedOutputKey:output}]} ])("rejects absent, foreign or ambiguous output proof",async({jobs})=>{
    const f=fixture({authorize:vi.fn(async c=>authorization(c,{state:"issued",providerId:null,dispatchAllowed:false,captureAllowed:false,leaseSeconds:0}))});
    vi.mocked(f.transport.list).mockResolvedValue(jobs as EgressEvidence[]);
    const res=await f.handler(req("stop"));expect(await res.json()).toMatchObject({state:"unknown",stopPending:true});
    expect(f.deps.bind).not.toHaveBeenCalled();expect(f.transport.stop).not.toHaveBeenCalled();expect(f.transport.start).not.toHaveBeenCalled();
  });
});


import { createRecordingRetentionHandler } from "../../supabase/functions/convay-recording-control/control";
describe("recording expiration exact-object worker",()=>{
 const key="tenant/"+tenant+"/"+roomName+"/"+id+".mp4",work={...base,tenantId:tenant,objectKey:key};
 const request=(options:RequestInit={})=>new Request("https://unit.test/erasure-poll",{method:"POST",headers:{Authorization:"Bearer "+token},...options});
 function fixtureRetention(){
  const deps={enabled:true,workerToken:token,privateBucket:vi.fn(async()=>true),expired:vi.fn(async():Promise<unknown>=>[work]),eraseAndVerifyAbsent:vi.fn(async()=>true),confirm:vi.fn(async()=>({...work,absent:true}))};
  return {deps,handler:createRecordingRetentionHandler(deps)};
 }
 it("rejects wrong worker, browser, user body, disabled flag and public bucket before deleting",async()=>{
  const f=fixtureRetention();
  expect((await f.handler(request({headers:{Authorization:"Bearer wrong"}}))).status).toBe(403);
  expect((await f.handler(request({headers:{Authorization:"Bearer "+token,Origin:"https://app.test"}}))).status).toBe(403);
  expect((await f.handler(request({body:"{}"}))).status).toBe(400);
  expect((await createRecordingRetentionHandler({...f.deps,enabled:false})(request())).status).toBe(503);
  f.deps.privateBucket.mockResolvedValue(false);expect((await f.handler(request())).status).toBe(409);
  expect(f.deps.expired).not.toHaveBeenCalled();expect(f.deps.eraseAndVerifyAbsent).not.toHaveBeenCalled();
 });
 it("does not delete mismatched, caller-controlled or duplicate work",async()=>{
  const f=fixtureRetention();
  for(const items of [[{...work,objectKey:key+"other"}],[{...work,providerId:"EG_other"}],[work,work],Array(5).fill(work)]){
   f.deps.expired.mockResolvedValue(items);expect((await f.handler(request())).status).toBe(409);
  }
  expect(f.deps.eraseAndVerifyAbsent).not.toHaveBeenCalled();
 });
 it("requires independent absence before persisting exact receipt",async()=>{
  const f=fixtureRetention();f.deps.eraseAndVerifyAbsent.mockResolvedValueOnce(false);
  expect(await (await f.handler(request())).json()).toEqual({attempted:1,verifiedAbsent:0,unverified:1});
  expect(f.deps.confirm).not.toHaveBeenCalled();
  expect(await (await f.handler(request())).json()).toEqual({attempted:1,verifiedAbsent:1,unverified:0});
  expect(f.deps.expired).toHaveBeenCalledWith(4);expect(f.deps.eraseAndVerifyAbsent).toHaveBeenCalledWith(key);
  expect(f.deps.confirm).toHaveBeenCalledWith({...work,providerId:null});
 });
});
