import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { PDFDocument } from "pdf-lib";
import { createTrustedAgendaPdfRenderer } from "./renderer.mjs";
import { createPrivateRenderService } from "./render-service.mjs";
const require=createRequire(import.meta.url);
const {chromium}=require("playwright");
const dir=process.argv[2],fonts=process.argv[3];
const [bundle,css,fontCss]=await Promise.all([readFile(dir+"/renderer.js","utf8"),readFile(dir+"/renderer.css","utf8"),readFile(fonts,"utf8")]);
const digest=v=>createHash("sha256").update(v).digest("hex");
const b=await chromium.launch({headless:true});const version=b.version();await b.close();
const organization={name:"Disposable fixture organization"},rendererRevision="fixture-renderer-v1";
const render=createTrustedAgendaPdfRenderer({chromium,bundle,css,fontCss,rendererRevision,organization});
const tenant="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",rootId="AGD-render-fixture",owner="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const hash="a".repeat(64);
const serviceToken="fixture-token-00000000000000000000000";
const service=createPrivateRenderService({token:serviceToken,certifications:new Map([ [tenant+":en",render],[tenant+":bn",render] ])});
const call=(claim,token=serviceToken)=>service(new Request("https://fixture.invalid/render-agenda",{method:"POST",headers:{Authorization:"Bearer "+token},body:JSON.stringify(claim)}));
const assets={bundle_sha256:digest(bundle),css_sha256:digest(css),font_css_sha256:digest(fontCss),chromium_version:version};
for(const locale of ["en","bn"])for(const template_key of ["classic_board","modern_corporate","formal_governance","compact_agenda"]){
 const title=locale==="bn"?"পর্ষদ সভার আলোচ্যসূচি":"Board governance agenda";
 const root={id:rootId,agenda_id:rootId,tenant_id:tenant,agenda_title:title,agenda_reference:rootId,committee:"Board",approval_status:"Draft",confidentiality:"Internal",owner_user_id:owner,description:"<p>Verified text <strong>and bold</strong></p>",background_summary:title,agenda_studio:{business_version:1,template_key,template_revision:1,recipients_to:[{name:"Reviewer"}],recipients_cc:[]}};
 const child={id:"child",agenda_id:"child",tenant_id:tenant,parent_agenda_id:rootId,agenda_level:2,display_order:1,agenda_title:title+" 2",description:"<p>Child body</p>",confidentiality:"Internal"};
 const grand={...child,id:"grand",agenda_id:"grand",parent_agenda_id:"child",agenda_level:3,agenda_title:title+" 3"};
 const c={tenant_id:tenant,root_id:rootId,version_no:1,render_sha256:hash,content:{tenant_id:tenant,version_no:1,root,items:[child,grand],links:[{id:"lib",tenant_id:tenant,agenda_id:rootId,origin:"library",document_id:"doc",document_version_id:"v1",version_label:"v1",file_name:"Library.pdf",mime_type:"application/pdf",sha256:hash,bytes:10}],staged_attachments:[{id:"stage",tenant_id:tenant,agenda_id:"grand",origin:"staged",upload_id:"upload",file_name:"Staged.txt",mime_type:"text/plain",sha256:hash,bytes:10}]},presentation:{locale,renderer_revision:rendererRevision,organization,assets,content_sha256:hash,resolved_user_names:{[owner]:"Owner"}}};
 const first=await render(c),second=await render(c);
 if(template_key==="classic_board"){
  const claim={...c,actor_id:owner};
  const response=await call(claim);assert.equal(response.status,200);assert.equal(response.headers.get("x-convay-render-sha256"),hash);
  assert.equal(digest(Buffer.from(await response.arrayBuffer())),digest(first.bytes));
  assert.equal((await call(claim,"wrong")).status,401);
  assert.equal((await call({...claim,tenant_id:owner})).status,403);
  if(process.env.CONVAY_RENDER_TEST_ORIGIN){
   const origin=process.env.CONVAY_RENDER_TEST_ORIGIN;
   const remote=await fetch(origin+"/render-agenda",{method:"POST",headers:{Authorization:"Bearer "+serviceToken,"Content-Type":"application/json"},body:JSON.stringify(claim)});
   assert.equal(remote.status,200);
   assert.equal(remote.headers.get("x-convay-render-sha256"),hash);
   assert.equal(digest(Buffer.from(await remote.arrayBuffer())),digest(first.bytes));
   const denied=await fetch(origin+"/render-agenda",{method:"POST",headers:{Authorization:"Bearer "+serviceToken,"Content-Type":"application/json"},body:JSON.stringify({...claim,tenant_id:owner})});
   assert.equal(denied.status,403);
  }
  console.log("C07_PRIVATE_RENDER_SERVICE_PASS",locale);
 }
 const pdf=await PDFDocument.load(first.bytes);
 assert.ok(pdf.getPageCount()>0);assert.equal(first.renderSha256,hash);
 assert.equal(digest(first.bytes),digest(second.bytes),"exact retry PDF bytes differ");
 await assert.rejects(()=>render({...c,presentation:{...c.presentation,assets:{...assets,bundle_sha256:"b".repeat(64)}}}));
 console.log("C07_REAL_CHROMIUM_PDF_PASS",locale,template_key,pdf.getPageCount(),first.bytes.length);
}
