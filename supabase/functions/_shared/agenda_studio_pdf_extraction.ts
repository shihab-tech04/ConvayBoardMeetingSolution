// Extraction only: no rendering, annotation actions, OCR or remote assets.
export async function extractAgendaPdfText(bytes:Uint8Array,signal:AbortSignal):Promise<string>{
 if(bytes.length<5||bytes.length>15728640||new TextDecoder().decode(bytes.subarray(0,5))!=="%PDF-")throw Error("Invalid PDF");
 signal.throwIfAborted();
 const {getResolvedPDFJS}=await import("npm:unpdf@2.2.3");
 const pdfjs=await getResolvedPDFJS();
 signal.throwIfAborted();
 const task=pdfjs.getDocument({data:new Uint8Array(bytes),stopAtErrors:true,disableFontFace:true,useSystemFonts:false,disableAutoFetch:true,disableStream:true,useWorkerFetch:false,enableXfa:false});
 const abort=()=>{void task.destroy().catch(()=>{});};
 signal.addEventListener("abort",abort,{once:true});
 try{
  signal.throwIfAborted();
  const doc=await task.promise;
  if(doc.numPages<1||doc.numPages>150)throw Error("PDF page budget exceeded");
  const parts:string[]=[];let size=0;
  for(let n=1;n<=doc.numPages;n++){
   signal.throwIfAborted();
   const page=await doc.getPage(n);
   try{
    const reader=page.streamTextContent().getReader();
    try{
     while(true){
      signal.throwIfAborted();const {done,value}=await reader.read();if(done)break;
      for(const item of value.items){
       if(!("str" in item))continue;
       const part=item.str+(item.hasEOL?"\n":" ");
       size+=Array.from(part).length;if(size>24000)throw Error("PDF text budget exceeded");
       parts.push(part);
      }
     }
    }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
   }finally{page.cleanup();}
   if(++size>24000)throw Error("PDF text budget exceeded");
   parts.push("\n");
  }
  signal.throwIfAborted();const out=parts.join("").trim();
  if(!out)throw Error("No extractable PDF text");return out;
 }finally{signal.removeEventListener("abort",abort);await task.destroy();}
}
