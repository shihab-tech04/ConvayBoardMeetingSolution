// Only the trusted gateway calls this transport, after resolving the SQL claim.
// The renderer origin and credential are deployment configuration, never caller input.
type Json=Record<string,unknown>;
const hash=/^[a-f0-9]{64}$/;
export function createRemoteAgendaRenderer(config:{origin:string;token:string;fetcher?:typeof fetch}){
 const url=new URL(config.origin);
 if(url.protocol!=="https:"||url.origin!==config.origin||url.username||url.password||config.token.length<32||/[\r\n]/.test(config.token))throw Error("Uncertified renderer configuration");
 const send=config.fetcher??fetch;
 return async(claim:Json)=>{
  const p=claim.presentation as Json|undefined;
  if(!p||typeof claim.render_sha256!=="string"||!hash.test(claim.render_sha256)||typeof p.renderer_revision!=="string"||!p.renderer_revision||p.renderer_revision.length>180)throw Error("Invalid render claim");
  const r=await send(url.origin+"/render-agenda",{method:"POST",headers:{Authorization:"Bearer "+config.token,"Content-Type":"application/json"},body:JSON.stringify(claim),redirect:"error",signal:AbortSignal.timeout(60000)});
  if(!r.ok||r.headers.get("content-type")?.split(";")[0]!=="application/pdf"||r.headers.get("x-convay-render-sha256")!==claim.render_sha256||r.headers.get("x-convay-renderer-revision")!==p.renderer_revision){await r.body?.cancel();throw Error("Certified render unavailable");}
  const reader=r.body?.getReader();if(!reader)throw Error("Missing renderer response");
  let length=0;const chunks:Uint8Array[]=[];
  try{while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>15728640){await reader.cancel();throw Error("Renderer artifact too large");}chunks.push(value);}}
  finally{reader.releaseLock();}
  if(length<12)throw Error("Renderer artifact missing");
  const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  return {bytes,renderSha256:claim.render_sha256,rendererRevision:p.renderer_revision};
 };
}
