import {createAgendaPublicationServer} from "../_shared/agenda_studio_publication.ts";
Deno.serve(createAgendaPublicationServer({origin:Deno.env.get("SUPABASE_URL")??"",serviceKey:Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??""}));
