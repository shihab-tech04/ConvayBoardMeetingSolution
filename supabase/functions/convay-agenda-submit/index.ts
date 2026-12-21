import {createAgendaSubmissionServer} from "../_shared/agenda_studio_submission_gateway.ts";
import {createRemoteAgendaRenderer} from "../_shared/agenda_studio_submission_renderer_transport.ts";
import {createAgendaRendererReadiness} from "../_shared/agenda_studio_renderer_readiness.ts";
import {loadAgendaRendererToken} from "../_shared/agenda_studio_scoped_runtime.ts";
const origin=Deno.env.get("SUPABASE_URL")??"";
const serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??"";
const appOrigin=Deno.env.get("CONVAY_AGENDA_APP_ORIGIN")??"";
const rendererOrigin=Deno.env.get("CONVAY_AGENDA_RENDER_ORIGIN")??"";
type Claim=Parameters<ReturnType<typeof createRemoteAgendaRenderer>>[0];
Deno.serve(async(req)=>{
 try{
  const readiness=createAgendaRendererReadiness({origin:rendererOrigin});
  const render=async(claim:Claim)=>{
   const token=await loadAgendaRendererToken({origin,serviceKey});
   return await createRemoteAgendaRenderer({origin:rendererOrigin,token})(claim);
  };
  return await createAgendaSubmissionServer({origin,serviceKey,allowedOrigin:appOrigin,render,readiness})(req);
 }catch{
  const headers:Record<string,string>={"Cache-Control":"no-store"};
  if(req.headers.get("origin")===appOrigin&&appOrigin)headers["Access-Control-Allow-Origin"]=appOrigin;
  return Response.json({ok:false,code:"CERTIFIED_RENDERER_UNAVAILABLE"},{status:503,headers});
 }
});
