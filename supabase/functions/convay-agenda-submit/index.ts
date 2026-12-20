import {createAgendaSubmissionServer} from "../_shared/agenda_studio_submission_gateway.ts";
import {createRemoteAgendaRenderer} from "../_shared/agenda_studio_submission_renderer_transport.ts";
import {loadAgendaRendererToken} from "../_shared/agenda_studio_scoped_runtime.ts";
const origin=Deno.env.get("SUPABASE_URL")??"";
const serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??"";
const appOrigin=Deno.env.get("CONVAY_AGENDA_APP_ORIGIN")??"";
Deno.serve(async(req)=>{
 try{
  const token=await loadAgendaRendererToken({origin,serviceKey});
  const render=createRemoteAgendaRenderer({origin:Deno.env.get("CONVAY_AGENDA_RENDER_ORIGIN")??"",token});
  return await createAgendaSubmissionServer({origin,serviceKey,allowedOrigin:appOrigin,render})(req);
 }catch{
  const headers:Record<string,string>={"Cache-Control":"no-store"};
  if(req.headers.get("origin")===appOrigin&&appOrigin)headers["Access-Control-Allow-Origin"]=appOrigin;
  return Response.json({ok:false,code:"CERTIFIED_RENDERER_UNAVAILABLE"},{status:503,headers});
 }
});
