import { describe, it, expect, vi } from "vitest";
import { resolveAgendaAttachmentVersion, resolvePinnedAgendaPreview, persistInitialAgendaEditor, persistInitialAgendaOriginal } from "../app/components/agenda/agendaAttachmentVersions";

const doc = {id:"d",doc_id:"DOC-D",version:"2.0",current_version_id:"v2"};
const old={id:"v1",version_id:"v1",document_id:"d",version_number:"1.0"};
const current={id:"v2",version_id:"v2",document_id:"DOC-D",version_number:"2.0"};
describe("AG-16 exact agenda document version",()=>{
  it("pins the current authoritative version and keeps an old attachment pinned after a newer version",()=>{
    expect(resolveAgendaAttachmentVersion("d",[doc],[old,current]).versionId).toBe("v2");
    expect(resolvePinnedAgendaPreview(doc,"v1",[old,current])?.version_number).toBe("1.0");
  });
  it("never guesses a missing, mismatched or foreign current version",()=>{
    expect(()=>resolveAgendaAttachmentVersion("d",[doc],[old])).toThrow();
    expect(()=>resolveAgendaAttachmentVersion("d",[doc],[{...current,document_id:"foreign"}])).toThrow();
    expect(()=>resolveAgendaAttachmentVersion("d",[{...doc,current_version_id:"v1"}],[old,current])).toThrow();
    expect(resolvePinnedAgendaPreview(doc,"v1",[{...old,document_id:"other"}])).toBeUndefined();
  });
  it("accepts a unique legacy current version number, rejecting duplicates",()=>{
    const legacy={...doc,current_version_id:undefined};
    expect(resolveAgendaAttachmentVersion("d",[legacy],[old,current]).versionId).toBe("v2");
    expect(()=>resolveAgendaAttachmentVersion("d",[legacy],[current,{...current,id:"x",version_id:"x"}])).toThrow();
  });
  it("creates an editor snapshot only from exact creation content and validates readback",async()=>{
    const get=vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce("exact");
    const put=vi.fn().mockResolvedValue("editor:d:v2");
    await persistInitialAgendaEditor("d","v2","exact",{getEditorContent:get,putEditorContent:put});
    expect(put).toHaveBeenCalledWith("d","exact","v2");
    expect(get).toHaveBeenCalledTimes(2);
  });
  it("never overwrites an existing different editor version",async()=>{
    const put=vi.fn();
    await expect(persistInitialAgendaEditor("d","v2","new",{getEditorContent:async()=>"old",putEditorContent:put})).rejects.toThrow();
    expect(put).not.toHaveBeenCalled();
  });
  it("verifies exact binary content and never overwrites a differing pinned file",async()=>{
    const fake=(bytes:number[])=>({name:"a.pdf",size:bytes.length,type:"application/pdf",arrayBuffer:async()=>new Uint8Array(bytes).buffer}) as File;
    const file=fake([1,2,3]), other=fake([1,2,4]);
    const put=vi.fn().mockResolvedValue("file:d:v2");
    await persistInitialAgendaOriginal("d","v2",file,{getOriginalFile:vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(file),putOriginalFile:put});
    expect(put).toHaveBeenCalledWith("d",file,"v2");
    put.mockClear();
    await expect(persistInitialAgendaOriginal("d","v2",file,{getOriginalFile:async()=>other,putOriginalFile:put})).rejects.toThrow();
    expect(put).not.toHaveBeenCalled();
  });
});
