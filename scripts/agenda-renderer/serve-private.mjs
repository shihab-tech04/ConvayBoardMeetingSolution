// Private loopback service for the existing authorized HTTPS runtime.
// Never bind to a public interface; TLS ingress, secret and tenant certification
// are deployment prerequisites. No Supabase service-role key is needed here.
import {createServer} from "node:http";
import {Readable} from "node:stream";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import {createPrivateRenderService} from "./render-service.mjs";
import {createTrustedAgendaPdfRenderer} from "./renderer.mjs";
const require=createRequire(import.meta.url);
const {chromium}=require("playwright");
const manifest=JSON.parse(await readFile(process.env.CONVAY_AGENDA_RENDER_MANIFEST??"","utf8"));
const bundle=await readFile(manifest.bundlePath,"utf8"),css=await readFile(manifest.cssPath,"utf8"),fontCss=await readFile(manifest.fontCssPath,"utf8");
const certifications=new Map();
for(const c of manifest.certifications??[]){
 if(typeof c.tenant_id!=="string"||!["en","bn"].includes(c.locale)||certifications.has(c.tenant_id+":"+c.locale))throw Error("Invalid certification identity");
 certifications.set(c.tenant_id+":"+c.locale,createTrustedAgendaPdfRenderer({chromium,bundle,css,fontCss,rendererRevision:c.rendererRevision,organization:c.organization}));
}
const handler=createPrivateRenderService({token:process.env.CONVAY_AGENDA_RENDER_TOKEN,certifications});
const port=Number(process.env.PORT??8787);if(!Number.isSafeInteger(port)||port<1024||port>65535)throw Error("Invalid private listener port");
const app=createServer(async(req,res)=>{
 try{
  const request=new Request("http://127.0.0.1:"+port+(req.url??"/"),{method:req.method,headers:req.headers,...(req.method==="POST"?{body:Readable.toWeb(req),duplex:"half"}:{})});
  const response=await handler(request);res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
 }catch{if(!res.headersSent)res.writeHead(400,{"Cache-Control":"no-store"});res.end();}
});
app.requestTimeout=65000;app.headersTimeout=10000;app.listen(port,"127.0.0.1");
