import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createServer} from "node:net";
import {once} from "node:events";
import {createHash} from "node:crypto";

const port=await new Promise((ok,fail)=>{
  const s=createServer();s.once("error",fail);
  s.listen(0,"127.0.0.1",()=>{const p=s.address().port;s.close(()=>ok(p));});
});
const token="fixture-token-00000000000000000000000";
const tenant="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const organization={name:"Disposable fixture organization"};
const certifications=["en","bn"].map(locale=>({tenant_id:tenant,locale,rendererRevision:"fixture-renderer-v1",organization}));
const child=spawn(process.execPath,["services/agenda-renderer/container-entry.mjs"],{
  env:{...process.env,PORT:String(port),
    CONVAY_AGENDA_RENDER_VERIFIER_SHA256:createHash("sha256").update("Bearer "+token).digest("hex"),
    CONVAY_AGENDA_RENDER_CERTIFICATIONS:JSON.stringify(certifications)},stdio:"inherit"
});
try{
  const origin="http://127.0.0.1:"+port;
  let ready=false;
  for(let i=0;i<1800&&!ready;i++){
    if(child.exitCode!==null)throw Error("Renderer exited before readiness");
    try{const r=await fetch(origin+"/readyz");ready=r.ok&&((await r.json()).status==="ready");}catch{}
    if(!ready)await new Promise(r=>setTimeout(r,200));
  }
  assert.ok(ready,"Renderer did not become ready");
  assert.equal((await fetch(origin+"/render-agenda",{method:"POST",body:"{}"})).status,401);
  assert.equal((await fetch(origin+"/unknown")).status,404);
  const tests=spawn(process.execPath,["scripts/agenda-renderer/renderer.test.mjs",
    "/app/.convay-renderer/assets","/app/.convay-renderer/fonts.css"],{
    env:{...process.env,CONVAY_RENDER_TEST_ORIGIN:origin},stdio:"inherit"
  });
  const [code]=await once(tests,"exit");
  assert.equal(code,0,"Real Chromium HTTP render test failed");
}finally{
  if(child.exitCode===null&&child.signalCode===null){
    child.kill("SIGTERM");
    await once(child,"exit").catch(()=>{});
  }
}
