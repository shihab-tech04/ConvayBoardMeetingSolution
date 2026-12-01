// Chromium drives actual React components over genuine loopback Auth/REST.
// The browser network guard prohibits all hosted access.
const assert=require("node:assert/strict");
const {chromium}=require("playwright");
async function run(){
 const fixture=JSON.parse(process.env.CONVAY_PHASE_BROWSER_FIXTURE||"null");
 assert.ok(fixture&&fixture.meeting&&fixture.actorId);
 const browser=await chromium.launch({headless:true,args:["--no-sandbox"]});
 try {
  const context=await browser.newContext({viewport:{width:375,height:812}});
  await context.route("**/*",route=>{
   const url=new URL(route.request().url());
   if(url.protocol==="http:"&&url.hostname==="127.0.0.1"&&["4178","54321"].includes(url.port))return route.continue();
   return route.abort();
  });
  await context.addInitScript(data=>{window.__convayPhaseFixture=data;},fixture);
  const page=await context.newPage(),errors=[];
  page.on("pageerror",()=>errors.push("browser runtime error"));
  const url="http://127.0.0.1:4178/supabase/tests/v3_template_definition_validation/phase_answer_browser.html";
  await page.goto(url,{waitUntil:"domcontentloaded"});
  const edit=page.getByRole("button",{name:"Edit recorded answers",exact:true});
  await edit.waitFor({state:"visible",timeout:90000});
  await edit.click();
  const dialog=page.getByRole("dialog");
  await dialog.waitFor();
  if(fixture.phase==="during_meeting"){
   await dialog.getByRole("textbox",{name:/Live note/}).fill("Browser verified live note");
   await dialog.getByRole("spinbutton",{name:/Live count/}).fill("0");
   const flag=dialog.getByRole("checkbox",{name:/Live flag/});
   const detail=dialog.getByRole("textbox",{name:/Live detail/});
   await flag.check();await detail.fill("Must not be saved while hidden");
   await flag.uncheck();await detail.waitFor({state:"hidden"});
  }else{
   await dialog.getByRole("textbox",{name:/Post note/}).fill("Browser verified post note");
  }
  const width=await page.evaluate(()=>({inner:innerWidth,scroll:document.documentElement.scrollWidth}));
  assert.ok(width.scroll<=width.inner+1,"Mobile horizontal overflow");
  await dialog.getByRole("button",{name:"Save answers",exact:true}).click();
  await page.getByText("Answers saved and verified.",{exact:true}).waitFor({timeout:30000});
  await dialog.waitFor({state:"hidden"});
  const note=fixture.phase==="during_meeting"?"Browser verified live note":"Browser verified post note";
  await page.getByText(note,{exact:true}).waitFor();
  await page.reload({waitUntil:"domcontentloaded"});
  await page.getByText(note,{exact:true}).waitFor({timeout:30000});
  await page.getByRole("button",{name:"Open historical record"}).click();
  await page.getByText(note,{exact:true}).waitFor({timeout:30000});
  assert.equal(await edit.count(),0,"Historical record must not offer editing");
  assert.equal(await page.getByText("Must not be saved while hidden",{exact:true}).count(),0);
  assert.deepEqual(errors,[]);
  await page.setViewportSize({width:1366,height:850});
  const desktop=await page.evaluate(()=>({inner:innerWidth,scroll:document.documentElement.scrollWidth}));
  assert.ok(desktop.scroll<=desktop.inner+1,"Desktop horizontal overflow");
  console.log("PHASE_ANSWERS_ACTUAL_BROWSER_SAVE_RELOAD_HISTORY_PASS",fixture.phase);
 }finally{await browser.close();}
}
run().catch(error=>{console.error("PHASE_ANSWERS_ACTUAL_BROWSER_FAILED",error.name);process.exitCode=1;});
