// Only the trusted gateway calls this transport, after resolving the SQL claim.
// The renderer origin and credential are deployment configuration, never caller input.
type Json=Record<string,unknown>;
const hash=/^[a-f0-9]{64}$/;
// Only fixed, non-sensitive categories may leave the transport in logs.
export class AgendaRendererError extends Error {
 constructor(readonly category:string){super("Certified render unavailable");}
}
const transient = new Set(["network","timeout","body","http_502","http_503","http_504"]);
export function createRemoteAgendaRenderer(config:{origin:string;token:string;fetcher?:typeof fetch}){
 const url=new URL(config.origin);
 if(url.protocol!=="https:"||url.origin!==config.origin||url.username||url.password||config.token.length<32||/[\r\n]/.test(config.token))throw Error("Uncertified renderer configuration");
 const send=config.fetcher??fetch;
 const renderOnce=async(claim:Json,timeoutMs:number)=>{
  const p=claim.presentation as Json|undefined;
  if(!p||typeof claim.render_sha256!=="string"||!hash.test(claim.render_sha256)||typeof p.renderer_revision!=="string"||!p.renderer_revision||p.renderer_revision.length>180)throw Error("Invalid render claim");
  const signal=AbortSignal.timeout(timeoutMs);
  let r:Response;
  try{r=await send(url.origin+"/render-agenda",{method:"POST",headers:{Authorization:"Bearer "+config.token,"Content-Type":"application/json"},body:JSON.stringify(claim),redirect:"error",signal});}
  catch{throw new AgendaRendererError(signal.aborted?"timeout":"network");}
  if(!r.ok){try{await r.body?.cancel();}catch{/* no response body needed */}throw new AgendaRendererError("http_"+r.status);}
  if(r.headers.get("content-type")?.split(";")[0]!=="application/pdf"||r.headers.get("x-convay-render-sha256")!==claim.render_sha256||r.headers.get("x-convay-renderer-revision")!==p.renderer_revision){try{await r.body?.cancel();}catch{/* no response body needed */}throw new AgendaRendererError("headers");}
  const reader=r.body?.getReader();if(!reader)throw new AgendaRendererError("missing_body");
  let length=0;const chunks:Uint8Array[]=[];
  try{while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>15728640){await reader.cancel();throw new AgendaRendererError("size");}chunks.push(value);}}
  catch(e){if(e instanceof AgendaRendererError)throw e;throw new AgendaRendererError(signal.aborted?"timeout":"body");}
  finally{reader.releaseLock();}
  if(length<12)throw new AgendaRendererError("size");
  const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  return {bytes,renderSha256:claim.render_sha256,rendererRevision:p.renderer_revision};
 };
 // Rendering is read-only and precedes every artifact or submission write.
 // Retry only transient transport failures, within the Edge wall-clock budget.
 return async(claim:Json)=>{
  const deadline=Date.now()+115000;
  try{return await renderOnce(claim,Math.min(65000,deadline-Date.now()));}
  catch(e){
   if(!(e instanceof AgendaRendererError)||!transient.has(e.category))throw e;
   await new Promise<void>(resolve=>setTimeout(resolve,500));
   const remaining=deadline-Date.now();
   if(remaining<=0)throw e;
   return await renderOnce(claim,Math.min(65000,remaining));
  }
 };
}
