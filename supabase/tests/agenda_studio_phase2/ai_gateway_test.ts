import { createAgendaAiHandler, configuredGeminiModels } from "../../functions/_shared/agenda_studio_ai_gateway.ts";
import { computeContentDigest } from "../../functions/_shared/agenda_studio_ai_fingerprint.ts";
function assert(x:unknown,message="assertion failed"):asserts x{if(!x)throw new Error(message);}
const actor="11111111-1111-4111-8111-111111111111";
const saved="<p>Saved content</p>";
const payload={requestId:"req-123-abc",agendaId:"root",versionNumber:1,itemId:"item",action:"improve_writing",message:"Improve",contextScope:"current_item",provider:"gemini",model:"fixture",expectedRevision:"2",contentFingerprint:computeContentDigest(saved),itemContext:{currentDescription:saved,title:"UNTRUSTED TITLE"},maxOutputTokens:100};

Deno.test("Flash-Lite is preferred only with configured Gemini credentials and uses minimal thinking",async()=>{
 assert(configuredGeminiModels("gemini-3.8-flash","").length===0);
 const models=configuredGeminiModels("gemini-3.8-flash","test");
 assert(models.length===2&&models[0].model==="gemini-3.5-flash-lite"&&models[1].model==="gemini-3.8-flash");
 let called=false;
 const handler=createAgendaAiHandler({models,authenticate:async()=>actor,
  rpc:async(name)=>name==="convay_agenda_ai_models"?[{provider:"gemini",model:"gemini-3.5-flash-lite"}]:name==="convay_agenda_ai_begin"?{item_revision:"2",context:{currentDescription:saved}}:true,
  providerFetch:async(url,options)=>{called=true;const body=JSON.parse(String(options?.body));
   assert(String(url).includes("gemini-3.5-flash-lite"));assert(body.generationConfig.thinkingConfig.thinkingLevel==="MINIMAL");
   return Response.json({candidates:[{finishReason:"STOP",content:{parts:[{text:"Suggestion"}]}}]});}});
 const response=await handler(new Request("https://local/ai",{method:"POST",headers:{authorization:"Bearer test"},body:JSON.stringify({...payload,model:"gemini-3.5-flash-lite"})}));
 assert(response.status===200&&called);
});

Deno.test("Gemini 3.8 uses the supported low thinking level and requested output limit",async()=>{
 let called=false;
 const handler=createAgendaAiHandler({models:[{provider:"gemini",model:"gemini-3.8-flash",key:"test"}],authenticate:async()=>actor,
  rpc:async(name)=>name==="convay_agenda_ai_models"?[{provider:"gemini",model:"gemini-3.8-flash"}]:name==="convay_agenda_ai_begin"?{item_revision:"2",context:{currentDescription:saved}}:true,
  providerFetch:async(_url,options)=>{called=true;const body=JSON.parse(String(options?.body));
   assert(body.generationConfig.maxOutputTokens===100);assert(body.generationConfig.thinkingConfig.thinkingLevel==="LOW");
   return Response.json({candidates:[{finishReason:"STOP",content:{parts:[{text:"Suggestion"}]}}]});}});
 const response=await handler(new Request("https://local/ai",{method:"POST",headers:{authorization:"Bearer test"},body:JSON.stringify({...payload,model:"gemini-3.8-flash"})}));
 assert(response.status===200&&called);
});
function fixture({authorized=true,verified=true,providerComplete=true,authorizedRevision="2",description="Saved content"}={}){
 let calls=0,finish=0;const leases:string[]=[];
 const handler=createAgendaAiHandler({models:[{provider:"gemini",model:"fixture",key:"test"},{provider:"openai",model:"fixture",key:"test"}],
 authenticate:async b=>b==="test"?actor:null,
 rpc:async(name,args)=>{
  assert(args.p_actor===actor);
  if(name==="convay_agenda_ai_models")return authorized?[{provider:"gemini",model:"fixture"},{provider:"openai",model:"fixture"}]:[];
  if(name==="convay_agenda_ai_begin"){leases.push(String(args.p_request));return {item_revision:authorizedRevision,context:{title:"Authorized title",currentDescription:saved}};}
  if(name==="convay_agenda_ai_finish"){finish++;return args.p_verify===true&&verified;}
  throw Error("unexpected rpc");
 },
 providerFetch:async(url,options)=>{calls++;const body=String(options?.body);assert(!body.includes("UNTRUSTED TITLE"));assert(!body.includes("UNTRUSTED OUTLINE"));assert(body.includes("Authorized title"));assert(body.includes(description));
  if(String(url).includes("openai.com"))return Response.json({choices:[{finish_reason:providerComplete?"stop":"length",message:{content:"<safe>"}}]});
  return Response.json({candidates:[{finishReason:providerComplete?"STOP":"MAX_TOKENS",content:{parts:[{text:"<safe>"}]}}]});
 }
 });
 const post=(p:unknown=payload,token="test")=>handler(new Request("https://local/convay-agenda-ai",{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify(p)}));
 return {handler,post,counts:()=>({calls,finish,leases})};
}
Deno.test("both providers: exact response identity, trusted context and safe HTML",async()=>{
 for(const provider of ["gemini","openai"]){const x=fixture();const r=await x.post({...payload,provider});assert(r.status===200);const d=await r.json();assert(d.requestId===payload.requestId&&d.provider===provider&&d.html==="<p>&lt;safe&gt;</p>");assert(x.counts().calls===1&&x.counts().finish===1);}
});
Deno.test("authorization, consent, dirty content, truncated response and stale return",async()=>{
 let x=fixture({authorized:false});assert((await x.post()).status===403&&x.counts().calls===0);
 x=fixture();assert((await x.post(payload,"wrong")).status===401);
 assert((await x.post({...payload,contextScope:"full_agenda"})).status===400);
 assert((await x.post({...payload,itemContext:{currentDescription:"dirty"}})).status===409&&x.counts().calls===0&&x.counts().finish===1);
 x=fixture({providerComplete:false});assert((await x.post()).status===503&&x.counts().finish===1);
 x=fixture({verified:false});assert((await x.post()).status===409);
 x=fixture();const a=await x.handler(new Request("https://local/convay-agenda-ai?action=capabilities",{headers:{authorization:"Bearer test"}}));const c=await a.json();assert(c.models.length===2&&c.attachmentAnalysisEnabled===false);
});
Deno.test("consented working description is bound to its content and the authorized saved item revision",async()=>{
 const dirty="<p>Working description with unsaved edits</p>";
 const request={...payload,contentFingerprint:computeContentDigest(dirty),contextDisclosureConfirmed:true,
  itemContext:{currentDescription:dirty,title:"UNTRUSTED TITLE",fullAgendaOutlineText:"UNTRUSTED OUTLINE"}};

 const allowed=fixture({description:"Working description with unsaved edits"});
 const response=await allowed.post(request);
 assert(response.status===200&&(await response.json()).requestId===payload.requestId);
 assert(allowed.counts().calls===1&&allowed.counts().finish===1);

 const denied=fixture();
 assert((await denied.post({...request,contextDisclosureConfirmed:false})).status===409);
 assert((await denied.post({...request,contentFingerprint:payload.contentFingerprint})).status===409);
 assert(denied.counts().calls===0&&denied.counts().finish===2);

 const stale=fixture({authorizedRevision:"3"});
 assert((await stale.post(request)).status===409);
 assert(stale.counts().calls===0&&stale.counts().finish===1);
});

Deno.test("stable lease identity, no caller-supplied actor, and canonical fingerprint",async()=>{
 const x=fixture();await x.post();await x.post({...payload,p_actor:"other"});assert(x.counts().leases[0]===x.counts().leases[1]);
 const ui=await Deno.readTextFile("src/app/components/agenda/studio/agendaComposerStore.ts");const edge=await Deno.readTextFile("supabase/functions/_shared/agenda_studio_ai_fingerprint.ts");
 assert(edge.endsWith(ui.slice(ui.indexOf("const BLOCK_BOUNDARY_TAGS"),ui.indexOf("export function composerDraftKey"))),"Browser and Edge fingerprint differ");
});

Deno.test("attachment analysis requires explicit consent and verified server claims; no client paths or content",async()=>{
 const claim={actor_id:actor,root_id:"root",version_no:1,item_id:"item",mime_type:"text/plain",bytes:8};
 let calls=0,reads=0,finish=0,changed=false,invalidUtf8=false;
 const handler=createAgendaAiHandler({models:[{provider:"gemini",model:"fixture",key:"test"}],authenticate:async()=>actor,
 rpc:async(name,args)=>{if(name==="convay_agenda_ai_models")return [{provider:"gemini",model:"fixture",attachment_analysis_enabled:true}];
  if(name==="convay_agenda_ai_begin")return {item_revision:"2",context:{currentDescription:saved}};
  if(name==="convay_agenda_ai_attachment_claims"){assert(JSON.stringify(args.p_ids)==='["exact"]');return [changed?{...claim,root_id:"other"}:claim];}
  if(name==="convay_agenda_ai_finish"){finish++;return args.p_verify===true;}throw Error("unexpected");},
 readAttachment:async resolve=>{await resolve();reads++;return {bytes:invalidUtf8?Uint8Array.of(0xc3,0x28):new TextEncoder().encode("verified")};},
 providerFetch:async(_url,options)=>{calls++;const body=String(options?.body);assert(body.includes("verified"));assert(!body.includes("UNTRUSTED"));return Response.json({candidates:[{finishReason:"STOP",content:{parts:[{text:"result"}]}}]});}});
 const post=(consent:boolean)=>handler(new Request("https://local/ai",{method:"POST",headers:{authorization:"Bearer test"},body:JSON.stringify({...payload,contextScope:"attachments_authorized",contextDisclosureConfirmed:consent,itemContext:{currentDescription:saved,authorizedAttachmentIds:["exact"],attachmentText:"UNTRUSTED"}})}));
 assert((await post(false)).status===400&&calls===0&&reads===0);
 assert((await post(true)).status===200&&Number(calls)===1&&Number(reads)===1&&Number(finish)===1);
 changed=true;assert((await post(true)).status===403&&Number(calls)===1&&Number(finish)===2);
 changed=false;invalidUtf8=true;
 const unsupported=await post(true);
 assert(unsupported.status===400&&(await unsupported.json()).message==="Attachment is not valid UTF-8 text.");
 assert(Number(calls)===1&&Number(finish)===3);
});
