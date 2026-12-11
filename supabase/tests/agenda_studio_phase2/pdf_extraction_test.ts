import {PDFDocument,StandardFonts} from "npm:pdf-lib@1.17.1";
import {extractAgendaPdfText} from "../../functions/_shared/agenda_studio_pdf_extraction.ts";
const signal=()=>new AbortController().signal;
async function fixture(text?:string){
 const d=await PDFDocument.create();const p=d.addPage();
 if(text){const font=await d.embedFont(StandardFonts.Helvetica);p.drawText(text,{x:40,y:500,font,size:12});}
 return await d.save();
}
async function rejects(f:()=>Promise<unknown>){let rejected=false;try{await f();}catch{rejected=true;}if(!rejected)throw Error("Expected rejection");}
Deno.test("extracts actual PDF text from bounded verified bytes",async()=>{
 const bytes=await fixture("Agenda item evidence");
 const result=await extractAgendaPdfText(bytes,signal());
 if(!result.includes("Agenda item evidence"))throw Error("Missing PDF text");
});
Deno.test("rejects empty and malformed PDF and an already aborted request",async()=>{
 await rejects(async()=>extractAgendaPdfText(await fixture(),signal()));
 await rejects(()=>extractAgendaPdfText(new TextEncoder().encode("%PDF-broken"),signal()));
 const a=new AbortController();a.abort();await rejects(async()=>extractAgendaPdfText(await fixture("Not processed"),a.signal));
});
