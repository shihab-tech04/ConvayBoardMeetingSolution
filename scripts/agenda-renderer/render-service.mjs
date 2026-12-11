import {timingSafeEqual,createHash} from "node:crypto";
const sha=s=>createHash("sha256").update(s).digest();
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const hash=/^[a-f0-9]{64}$/;
const maxClaim=24*1024*1024;
export function createPrivateRenderService({token,certifications}){
 if(typeof token!=="string"||token.length<32||/[\r\n]/.test(token)||!(certifications instanceof Map)||certifications.size===0)throw Error("Missing private renderer certification");
 const expected=sha("Bearer "+token);let inFlight=false;
 const reply=(status)=>new Response(null,{status,headers:{"Cache-Control":"no-store"}});
 return async req=>{
  if(req.method!=="POST"||new URL(req.url).pathname!=="/render-agenda")return reply(404);
  const credential=req.headers.get("authorization")??"";
  if(credential.length>4096||!timingSafeEqual(sha(credential),expected))return reply(401);
  if(inFlight)return reply(429);
  inFlight=true;
  try{
   const reader=req.body?.getReader();if(!reader)return reply(400);
   let n=0;const chunks=[];try{while(true){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>maxClaim){await reader.cancel();return reply(413);}chunks.push(value);}}finally{reader.releaseLock();}
   const c=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks.map(x=>Buffer.from(x)))));
   if(!c||!uuid.test(c.tenant_id)||!uuid.test(c.actor_id)||!hash.test(c.render_sha256)||typeof c.root_id!=="string"||!c.root_id.trim()||c.root_id.length>180||!Number.isSafeInteger(c.version_no)||c.version_no<1||!["en","bn"].includes(c.presentation?.locale))return reply(400);
   const render=certifications.get(c.tenant_id+":"+c.presentation.locale);
   if(!render)return reply(403);
   const output=await render(c);
   if(!(output.bytes instanceof Uint8Array)||output.bytes.length<12||output.bytes.length>15728640||output.renderSha256!==c.render_sha256||output.rendererRevision!==c.presentation.renderer_revision)return reply(409);
   return new Response(output.bytes,{headers:{"Content-Type":"application/pdf","Cache-Control":"no-store","x-convay-render-sha256":output.renderSha256,"x-convay-renderer-revision":output.rendererRevision}});
  }catch{return reply(409);}finally{inFlight=false;}
 };
}
