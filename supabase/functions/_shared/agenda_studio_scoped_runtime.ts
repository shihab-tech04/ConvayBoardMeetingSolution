// Read only the scoped renderer credential from the service-only Vault RPC.
// The credential is never returned to the browser or written to logs.
export async function loadAgendaRendererToken(
 config:{origin:string;serviceKey:string;fetcher?:typeof fetch}
):Promise<string>{
 const u=new URL(config.origin);
 if(u.protocol!=="https:"||u.origin!==config.origin||u.username||u.password||!config.serviceKey)
  throw Error("Invalid runtime configuration");
 const r=await (config.fetcher??fetch)(u.origin+"/rest/v1/rpc/convay_agenda_renderer_token_v1",{
  method:"POST",headers:{apikey:config.serviceKey,Authorization:"Bearer "+config.serviceKey,"Content-Type":"application/json"},
  body:"{}",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(15000)
 });
 if(!r.ok){await r.body?.cancel();throw Error("Renderer credential unavailable");}
 const raw=await r.text();
 if(raw.length>128)throw Error("Invalid renderer credential");
 let value:unknown;
 try{value=JSON.parse(raw);}catch{throw Error("Invalid renderer credential");}
 if(typeof value!=="string"||!/^[a-f0-9]{64}$/.test(value))throw Error("Invalid renderer credential");
 return value;
}
