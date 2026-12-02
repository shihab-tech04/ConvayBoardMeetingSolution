// Actual frontend transport against the disposable Auth/PostgREST stack only.
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { JSDOM } from "jsdom";
import { convayAuth, resolveConvaySupabaseUrl } from "../../../src/app/services/supabase/convayAuth";
import { resolvePhaseScope,readPhaseAnswers,savePhaseAnswers } from "../../../src/app/services/meetings/phaseAnswerService";

const e=process.env;
assert.equal(resolveConvaySupabaseUrl(),"http://127.0.0.1:54321");
assert.ok(e.CONVAY_DISPOSABLE_SUPABASE_ANON_KEY&&e.CONVAY_SQL10_EMAIL&&e.CONVAY_SQL10_PASSWORD);
const dom=new JSDOM("",{url:"http://127.0.0.1:54321/"});
Object.defineProperty(globalThis,"window",{value:dom.window,configurable:true});
Object.defineProperty(globalThis,"localStorage",{value:dom.window.localStorage,configurable:true});
Object.defineProperty(globalThis,"sessionStorage",{value:dom.window.sessionStorage,configurable:true});
const fixture=JSON.parse(e.CONVAY_PHASE_FIXTURE!);
async function run(){
 const profile=await convayAuth.signIn(e.CONVAY_SQL10_EMAIL!,e.CONVAY_SQL10_PASSWORD!,false);
 assert.equal(profile.user_id,fixture.actorId);
 const common={recordId:fixture.recordId,meetingId:fixture.recordId,templateId:fixture.templateId,templateRevision:1,actorId:fixture.actorId};
 const live=await resolvePhaseScope({...common,stepId:"custom_live",phase:"during_meeting"});
 const post=await resolvePhaseScope({...common,stepId:"custom_post",phase:"post_meeting"});
 assert.equal(post.tenantId,fixture.tenantId);
 const old=await readPhaseAnswers(live);
 assert.equal(old.canWrite,false);
 assert.equal(old.answers.live_count,0);
 assert.equal(old.answers.live_flag,false);
 const initial=await readPhaseAnswers(post);
 assert.equal(initial.canWrite,true);
 assert.equal(initial.phaseRevision,2);
 const intent={snapshot:initial,requestId:fixture.requestId,answers:{post_note:"Real client saved post-meeting answer"}};
 const saved=await savePhaseAnswers(intent);
 assert.equal(saved.phaseRevision,3);
 assert.deepEqual(saved.answers,intent.answers);
 const repeated=await savePhaseAnswers(intent);
 assert.equal(repeated.phaseRevision,3);
 assert.deepEqual(repeated.answers,saved.answers);
 const after=await readPhaseAnswers(live);
 assert.deepEqual(after.answers,old.answers);
 await assert.rejects(savePhaseAnswers({...intent,requestId:randomUUID()}));
 await assert.rejects(savePhaseAnswers({...intent,answers:{post_note:"Different replay"}}));
 const restored=await convayAuth.restore();
 assert.equal(restored?.user_id,fixture.actorId);
 assert.deepEqual((await readPhaseAnswers(post)).answers,intent.answers);
 console.log("PHASE_ANSWERS_REAL_CLIENT_SAVE_REPLAY_RESTORE_PASS");
}
run().catch(()=>{console.error("PHASE_ANSWERS_REAL_CLIENT_FAILED");process.exitCode=1;});
