import { build } from "vite";
import { resolve } from "node:path";
const out=process.argv[2];
if(!out)throw Error("Private output directory required");
await build({configFile:false,publicDir:false,build:{outDir:resolve(out),emptyOutDir:true,minify:true,sourcemap:false,lib:{entry:resolve("scripts/agenda-renderer/entry.tsx"),name:"ConvayTrustedPrint",formats:["iife"],fileName:()=>"renderer.js",cssFileName:"renderer"},rollupOptions:{output:{inlineDynamicImports:true}}},define:{"process.env.NODE_ENV":JSON.stringify("production")}});
