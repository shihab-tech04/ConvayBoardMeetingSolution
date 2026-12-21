import { createAgendaAiServer, configuredGeminiModels } from "../_shared/agenda_studio_ai_gateway.ts";
const models:Parameters<typeof createAgendaAiServer>[0]["models"]=[];
for(const provider of ["gemini","openai"] as const){
 const prefix=provider==="gemini"?"GEMINI":"OPENAI";
 const model=Deno.env.get("CONVAY_AGENDA_AI_"+prefix+"_MODEL")??"";
 const key=Deno.env.get("CONVAY_AGENDA_AI_"+prefix+"_KEY")??"";
 if(provider==="gemini")models.push(...configuredGeminiModels(model,key));
 else if(model&&key)models.push({provider,model,key});
}
Deno.serve(createAgendaAiServer({origin:Deno.env.get("SUPABASE_URL")??"",serviceKey:Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??"",models}));
