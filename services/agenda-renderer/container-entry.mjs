// HTTPS terminates at the hosting provider. Only the existing private renderer
// is exposed, through a restricted loopback proxy. No agenda data is logged.
import {createHash,randomBytes,timingSafeEqual} from "node:crypto";
import {createServer,request as httpRequest} from "node:http";
import {readFile,writeFile} from "node:fs/promises";
import {createRequire} from "node:module";
import {spawn} from "node:child_process";
import {connect} from "node:net";
import {resolve} from "node:path";
import {verifyDeployedRenderer} from "../../scripts/agenda-renderer/deployed-certification.mjs";
import {productionAuthorizationVerifier} from "./production-verifier.mjs";

const require=createRequire(import.meta.url);
const {chromium}=require("playwright");
const assetDir=process.env.CONVAY_RENDER_ASSET_DIR??"/app/.convay-renderer";
const bundlePath=resolve(assetDir,"assets/renderer.js");
const cssPath=resolve(assetDir,"assets/renderer.css");
const fontCssPath=resolve(assetDir,"fonts.css");
const hash=x=>createHash("sha256").update(x).digest("hex");
const [bundle,css,fontCss]=await Promise.all([bundlePath,cssPath,fontCssPath].map(p=>readFile(p,"utf8")));
const browser=await chromium.launch({headless:true});
const chromiumVersion=browser.version();
await browser.close();
const assets={bundle_sha256:hash(bundle),css_sha256:hash(css),font_css_sha256:hash(fontCss),chromium_version:chromiumVersion};
if(process.argv.includes("--describe")){
  process.stdout.write(JSON.stringify(assets)+"\n");
  process.exit(0);
}

// These fingerprints are public release metadata, never a credential.
console.log("CONVAY_RENDER_ASSETS "+JSON.stringify(assets));
// The child uses an ephemeral credential. The public ingress accepts only
// the separately scoped Vault credential matching this one-way verifier.
const token=randomBytes(32).toString("hex");
const verifier=process.env.CONVAY_AGENDA_RENDER_VERIFIER_SHA256??productionAuthorizationVerifier;
if(!/^[a-f0-9]{64}$/.test(verifier))throw Error("Invalid renderer verifier");
const expectedAuthorization=Buffer.from(verifier,"hex");
let certifications=[];
try{
  const input=JSON.parse(process.env.CONVAY_AGENDA_RENDER_CERTIFICATIONS??"[]");
  if(!Array.isArray(input))throw Error();
  const seen=new Set();
  for(const c of input){
    const id=c?.tenant_id+":"+c?.locale;
    if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(c?.tenant_id??"")||
       !["en","bn"].includes(c.locale)||seen.has(id)||typeof c.rendererRevision!=="string"||
       !c.rendererRevision||c.rendererRevision.length>180||!c.organization||
       typeof c.organization!=="object"||Array.isArray(c.organization))throw Error();
    seen.add(id);
  }
  certifications=input;
}catch{throw Error("Invalid renderer certification configuration");}
const publicPort=Number(process.env.PORT??10000),privatePort=8787;
if(!Number.isSafeInteger(publicPort)||publicPort<1024||publicPort>65535||publicPort===privatePort)throw Error("Invalid public port");
let ready=false,privateReady=false,certificationFailed=false,stopping=false,child;
if(token&&certifications.length){
  const manifestPath="/tmp/convay-render-manifest.json";
  await writeFile(manifestPath,JSON.stringify({bundlePath,cssPath,fontCssPath,certifications}),{mode:0o600});
  child=spawn(process.execPath,["scripts/agenda-renderer/serve-private.mjs"],{
    env:{...process.env,PORT:String(privatePort),CONVAY_AGENDA_RENDER_TOKEN:token,CONVAY_AGENDA_RENDER_MANIFEST:manifestPath},
    stdio:["ignore","inherit","inherit"]
  });
  child.once("exit",()=>{ready=false;process.exit(stopping?0:1);});
  for(let i=0;i<100&&!privateReady;i++){
    privateReady=await new Promise(resolveReady=>{
      const socket=connect(privatePort,"127.0.0.1");
      socket.once("connect",()=>{socket.destroy();resolveReady(true);});
      socket.once("error",()=>resolveReady(false));
    });
    if(!privateReady)await new Promise(r=>setTimeout(r,100));
  }
  if(!privateReady)throw Error("Private renderer did not start");
}

const server=createServer((req,res)=>{
  const path=(req.url??"/").split("?")[0];
  if(req.method==="GET"&&(path==="/healthz"||path==="/readyz")){
    res.writeHead(path==="/readyz"&&!ready?503:200,{"Content-Type":"application/json","Cache-Control":"no-store"});
    res.end(JSON.stringify({status:ready?"ready":certificationFailed?"certification_failed":privateReady?"checking":"configuration_required"}));
    return;
  }
  if(req.method!=="POST"||path!=="/render-agenda"){res.writeHead(404);res.end();return;}
  if(!ready){res.writeHead(503);res.end();return;}
  const authorization=req.headers.authorization??"";
  const actual=createHash("sha256").update(authorization).digest();
  if(authorization.length>4096||!timingSafeEqual(actual,expectedAuthorization)){
    res.writeHead(401,{"Cache-Control":"no-store"});res.end();return;
  }
  const length=req.headers["content-length"];
  if(length&&(!/^\d+$/.test(length)||Number(length)>24*1024*1024)){res.writeHead(413);res.end();return;}
  const headers={authorization:"Bearer "+token};
  for(const key of ["content-type","content-length"])if(req.headers[key])headers[key]=req.headers[key];
  const upstream=httpRequest({host:"127.0.0.1",port:privatePort,path:"/render-agenda",method:"POST",headers},reply=>{
    const safeHeaders={};
    for(const key of ["content-type","cache-control","x-convay-render-sha256","x-convay-renderer-revision"])
      if(reply.headers[key])safeHeaders[key]=reply.headers[key];
    res.writeHead(reply.statusCode??502,safeHeaders);
    reply.pipe(res);
  });
  upstream.setTimeout(65000,()=>upstream.destroy());
  upstream.on("error",()=>{if(!res.headersSent)res.writeHead(503);res.end();});
  req.on("aborted",()=>upstream.destroy());
  req.pipe(upstream);
});
server.requestTimeout=65000;
server.headersTimeout=10000;
server.listen(publicPort,"0.0.0.0",async()=>{
  if(!privateReady)return;
  try{
    const result=await verifyDeployedRenderer({origin:"http://127.0.0.1:"+privatePort,token,certifications,assets});
    ready=true;
    console.log("CONVAY_RENDER_CERTIFICATION_PASSED "+JSON.stringify(result));
  }catch{
    certificationFailed=true;
    console.error("CONVAY_RENDER_CERTIFICATION_FAILED");
  }
});
for(const signal of ["SIGTERM","SIGINT"])process.on(signal,()=>{
  stopping=true;
  server.close();
  if(child)child.kill();
  else process.exit(0);
});
