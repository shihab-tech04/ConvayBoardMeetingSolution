import { beforeEach, describe, expect, it, vi } from "vitest";
import { validatePinnedOriginal } from "../app/services/repositories/documentOriginalIdentity";
import { supabaseDocumentContentStore } from "../app/services/repositories/supabaseDocumentContentStore";
import { convayAuth } from "../app/services/supabase/convayAuth";

vi.mock("../app/services/supabase/convayAuth", () => ({
  convayAuth: { authenticatedRequest: vi.fn() },
}));
const row = {
  id:"file:DOC-001:DV-001", document_id:"DOC-001", version_id:"DV-001", content_type:"original_file",
  storage_path:"DOC-001/DV-001/original/12345678-1234-4234-8234-123456789abc", size:3,
  file_name:"historic.pdf", mime_type:"application/pdf",
};
const file = new File(["old"], "historic.pdf", {type:"application/pdf"});
const request = vi.mocked(convayAuth.authenticatedRequest);
const metadata = (records: unknown[]) => ({ok:true,json:async()=>records} as Response);
const bytes = (value: Blob) => ({ok:true,blob:async()=>value} as Response);
beforeEach(()=>vi.resetAllMocks());

describe("DC-12 pinned original REST/Storage contract",()=>{
  it("validates exact metadata and fetches only its version-specific object",async()=>{
    expect(()=>validatePinnedOriginal(row,"DOC-001","DV-001")).not.toThrow();
    request.mockResolvedValueOnce(metadata([row])).mockResolvedValueOnce(bytes(file));
    const result=await supabaseDocumentContentStore.getOriginalFile("DOC-001","DV-001");
    expect(result?.size).toBe(3);expect(result?.name).toBe("historic.pdf");
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenLastCalledWith("/storage/v1/object/authenticated/convay-documents/"+row.storage_path);
  });
  it.each([
    {...row,document_id:"DOC-OTHER"}, {...row,version_id:"DV-OTHER"}, {...row,content_type:"editor_json"},
    {...row,storage_path:"DOC-001/latest/original/12345678-1234-4234-8234-123456789abc"},
    {...row,storage_path:row.storage_path+"/../other"}, {...row,size:-1},
  ])("rejects mismatched metadata before fetching Storage",async corrupt=>{
    request.mockResolvedValueOnce(metadata([corrupt]));
    await expect(supabaseDocumentContentStore.getOriginalFile("DOC-001","DV-001")).rejects.toThrow(/metadata/);
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("rejects different byte count without falling back",async()=>{
    request.mockResolvedValueOnce(metadata([row])).mockResolvedValueOnce(bytes(new Blob(["different"])));
    await expect(supabaseDocumentContentStore.getOriginalFile("DOC-001","DV-001")).rejects.toThrow(/size/);
    expect(request).toHaveBeenCalledTimes(2);
  });
  it("preserves HTTP denial handling without dispatching Storage",async()=>{
    request.mockResolvedValueOnce({ok:false,status:403} as Response);
    await expect(supabaseDocumentContentStore.getOriginalFile("DOC-001","DV-001")).rejects.toThrow(/403/);
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("preserves existing unpinned original download",async()=>{
    request.mockResolvedValueOnce(metadata([{...row,id:"file:DOC-001:latest",version_id:null,storage_path:"DOC-001/latest/original/12345678-1234-4234-8234-123456789abc"}])).mockResolvedValueOnce(bytes(file));
    expect((await supabaseDocumentContentStore.getOriginalFile("DOC-001"))?.size).toBe(3);
    expect(request).toHaveBeenCalledTimes(2);
  });
  it("returns missing version as missing, not latest",async()=>{
    request.mockResolvedValueOnce(metadata([]));
    await expect(supabaseDocumentContentStore.getOriginalFile("DOC-001","DV-001")).resolves.toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
  });
});
