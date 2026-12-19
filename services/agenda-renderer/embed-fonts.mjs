import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";

const destination=process.argv[2];
if(!destination)throw Error("Font CSS output path required");
const faces=[];
for(const family of ["Inter","Noto Sans Bengali","Noto Sans"]){
  for(const [style,weight] of [["Regular",400],["Bold",700]]){
    const match=execFileSync("fc-match",["-f","%{family}\\n%{file}",family+":style="+style],{encoding:"utf8"}).split("\n");
    if(!match[0].split(",").map(x=>x.trim()).includes(family)||!match[1])throw Error("Required print font unavailable: "+family);
    const bytes=readFileSync(match[1]);
    const mime=match[1].toLowerCase().endsWith(".otf")?"font/otf":"font/ttf";
    faces.push("@font-face{font-family:"+JSON.stringify(family)+";font-style:normal;font-weight:"+weight+
      ";font-display:block;src:url(data:"+mime+";base64,"+bytes.toString("base64")+")}");
  }
}
writeFileSync(destination,faces.join("\n")+"\n",{mode:0o644});
