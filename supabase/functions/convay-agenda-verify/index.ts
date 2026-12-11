import {createAgendaVerifiedTransferServer} from "../_shared/agenda_studio_verified_transfer.ts";
Deno.serve(createAgendaVerifiedTransferServer({origin:Deno.env.get("SUPABASE_URL")??"",serviceKey:Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??""}));
