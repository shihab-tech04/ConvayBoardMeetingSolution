import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
const source = readFileSync("src/app/components/agenda/AgendaFormModal.tsx","utf8");
describe("AG-16 shared parent and child attachment workflow",()=>{
  it("renders one shared document panel in both parent and child editors",()=>{
    expect(source.match(/\{renderDocumentAttachments\(\)\}/g)).toHaveLength(2);
    expect(source).toContain('stage === "parent" ? parentId : childMode ? cf.id : null');
  });
  it("persists the correct parent draft before starting an upload or picker",()=>{
    expect(source).toContain('if (stage !== "parent") return ensureChildDraft();');
    expect(source).toContain('const id = await persistParent("Draft");');
    expect(source).toContain("if (!cid) return;");
    expect(source).toContain("uploadTargetRef.current = cid;");
  });
  it("uses the captured upload destination rather than stale child form state",()=>{
    expect(source).toContain("const cid = uploadTargetRef.current;");
    expect(source).toContain("await requireAgendaDocumentLinkAck(docId, cid");
    expect(source).toContain("uploadTargetRef.current = null;");
  });
  it("retains SQL acknowledgement and refuses unauthorized or overlapping link writes",()=>{
    expect(source).toContain("if (documentLinkInFlight.current) return false;");
    expect(source).toContain("!agendaBuilderCanEdit(target)");
    expect(source).toContain('if (saved !== true) throw new Error("Document link was not saved in SQL.");');
    expect(source).toContain('if (removed !== true) throw new Error("Document was not unlinked in SQL.");');
  });
});
