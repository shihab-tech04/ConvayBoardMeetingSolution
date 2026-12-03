import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { retrieveVersionOriginalForDownload } from "../app/components/documents/documentOriginalDownload";

const version = {document_id:"DOC-001",version_id:"DV-001",version_number:"1.0"};
const file = new File(["old"], "historic.pdf", {type:"application/pdf"});

describe("DC-12 exact historical version download",()=>{
  it("dispatches the exact saved version, never latest",async()=>{
    const load=vi.fn(async()=>file), dispatch=vi.fn();
    await retrieveVersionOriginalForDownload("DOC-001",version,"fallback.pdf",load,()=>{},dispatch);
    expect(load).toHaveBeenCalledExactlyOnceWith("DOC-001","DV-001");
    expect(dispatch).toHaveBeenCalledExactlyOnceWith(file,"historic.pdf");
  });
  it.each(["latest","LIVE","1.0"," DV-001","", "DV-\n001"])("rejects non-exact version %s before loading",async versionId=>{
    const load=vi.fn(), dispatch=vi.fn();
    await expect(retrieveVersionOriginalForDownload("DOC-001",{...version,version_id:versionId},"file",load,()=>{},dispatch)).rejects.toThrow(/exact historical/);
    expect(load).not.toHaveBeenCalled(); expect(dispatch).not.toHaveBeenCalled();
  });
  it("rejects a different document without loading",async()=>{
    const load=vi.fn(), dispatch=vi.fn();
    await expect(retrieveVersionOriginalForDownload("DOC-OTHER",version,"file",load,()=>{},dispatch)).rejects.toThrow();
    expect(load).not.toHaveBeenCalled(); expect(dispatch).not.toHaveBeenCalled();
  });
  it("rejects an unavailable historical file without a second request",async()=>{
    const load=vi.fn(async()=>null), dispatch=vi.fn();
    await expect(retrieveVersionOriginalForDownload("DOC-001",version,"file",load,()=>{},dispatch)).rejects.toThrow(/unavailable/);
    expect(load).toHaveBeenCalledExactlyOnceWith("DOC-001","DV-001"); expect(dispatch).not.toHaveBeenCalled();
  });
  it("withholds original bytes if selection or permission changes during retrieval",async()=>{
    let allowed=true; const dispatch=vi.fn();
    const assertCurrent=()=>{if(!allowed)throw new Error("scope changed")};
    await expect(retrieveVersionOriginalForDownload("DOC-001",version,"file",async()=>{allowed=false;return file},assertCurrent,dispatch)).rejects.toThrow(/scope changed/);
    expect(dispatch).not.toHaveBeenCalled();
  });
  it("wires the existing drawer control to the exact version handler",()=>{
    const source=readFileSync("src/app/components/documents/DocumentDetailsDrawer.tsx","utf8");
    expect(source).toContain("onClick={() => void handleVersionDownload(v)}");
    expect(source).toContain("retrieveVersionOriginalForDownload(docId, v,");
    expect(source).toContain("documentContentStore.getOriginalFile(id, versionId)");
    expect(source).toContain('documentActionSessionUnchanged("doc_download", accessAtStart, readAccessSnapshot())');
  });
});

