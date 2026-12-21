// Trusted server dependency. No HTTP listener, public page, or provider credentials.
// The caller must supply the certified local assets and Chromium runtime.
import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
const digest=v=>createHash("sha256").update(v).digest("hex");
const hex=/^[0-9a-f]{64}$/;
function canonical(v){if(v===null||typeof v!=="object")return JSON.stringify(v);return Array.isArray(v)?"["+v.map(canonical).join(",")+"]":"{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonical(v[k])).join(",")+"}";}
export function createTrustedAgendaPdfRenderer({chromium,bundle,css,fontCss,rendererRevision,organization}){
 if(!chromium||typeof bundle!=="string"||!bundle||typeof css!=="string"||!css||typeof fontCss!=="string"||!fontCss||typeof rendererRevision!=="string"||!rendererRevision||!organization||typeof organization!=="object")throw Error("Missing certified local renderer assets");
 const localAssets={bundle_sha256:digest(bundle),css_sha256:digest(css),font_css_sha256:digest(fontCss)};
 return async claim=>{
  const p=claim?.presentation;
  if(!p||p.renderer_revision!==rendererRevision||!hex.test(claim.render_sha256)||!hex.test(p.content_sha256)||canonical(p.organization)!==canonical(organization)||!p.assets||Object.keys(localAssets).some(k=>p.assets[k]!==localAssets[k]))throw Error("Certified render asset identity changed");
  if(!["en","bn"].includes(p.locale)||typeof p.assets.chromium_version!=="string")throw Error("Certified locale/runtime required");
  const browser=await chromium.launch({headless:true});
  try{
   if(browser.version()!==p.assets.chromium_version)throw Error("Certified Chromium version changed");
   const context=await browser.newContext({viewport:{width:794,height:1123},locale:p.locale==="bn"?"bn-BD":"en-US",timezoneId:"UTC",colorScheme:"light",serviceWorkers:"block",acceptDownloads:false});
   await context.route("**/*",route=>route.abort());
   const page=await context.newPage();
   const errors=[];page.on("pageerror",err=>errors.push(err.message));
   await page.setContent('<!doctype html><html><head><meta charset="utf-8"></head><body><main id="root"></main></body></html>');
   await page.addStyleTag({content:css});
   await page.addStyleTag({content:fontCss});
   await page.addStyleTag({content:"@page { size: A4; margin: 12mm; } html,body,#root { margin:0!important; padding:0!important; height:auto!important; overflow:visible!important; background:white!important; } article { max-width:100%; } @media print { .agenda-no-print { display:none!important; } }"});
   await page.addScriptTag({content:bundle});
   await page.evaluate(c=>window.__convayRenderAgenda(c),claim);
   await page.evaluate(async()=>{await document.fonts.ready;if(!document.querySelector('[data-testid="agenda-document-renderer"]'))throw Error("Missing document");});
   if(errors.length)throw Error("Private render failed");
   const raw=await page.pdf({format:"A4",preferCSSPageSize:true,printBackground:true,displayHeaderFooter:false,tagged:false,outline:false});
   // Remove Chromium clock metadata so exact retry has reproducible bytes.
   const pdf=await PDFDocument.load(raw,{updateMetadata:false});
   const fixed=new Date("2000-01-01T00:00:00.000Z");
   pdf.setCreationDate(fixed);pdf.setModificationDate(fixed);
   pdf.setProducer("Convay trusted agenda renderer");pdf.setCreator("Convay");
   const bytes=await pdf.save({useObjectStreams:false});
   if(bytes.length<12||bytes.length>15728640||pdf.getPageCount()<1)throw Error("Invalid printable artifact size");
   return {bytes,renderSha256:claim.render_sha256,rendererRevision};
  }finally{await browser.close();}
 };
}
