import {createAgendaSubmissionServer} from "../_shared/agenda_studio_submission_gateway.ts";
import {createRemoteAgendaRenderer} from "../_shared/agenda_studio_submission_renderer_transport.ts";
// Fail closed until the existing authorized private renderer is certified and configured.
// Do not activate SQL capability flags merely because this endpoint exists.
try {
 const render=createRemoteAgendaRenderer({origin:Deno.env.get("CONVAY_AGENDA_RENDER_ORIGIN")??"",token:Deno.env.get("CONVAY_AGENDA_RENDER_TOKEN")??""});
 Deno.serve(createAgendaSubmissionServer({origin:Deno.env.get("SUPABASE_URL")??"",serviceKey:Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??"",allowedOrigin:Deno.env.get("CONVAY_AGENDA_APP_ORIGIN")??"",render}));
} catch {
 Deno.serve(()=>Response.json({ok:false,code:"CERTIFIED_RENDERER_UNAVAILABLE"},{status:503,headers:{"Cache-Control":"no-store"}}));
}
