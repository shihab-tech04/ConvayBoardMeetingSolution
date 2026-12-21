import { describe, expect, it } from "vitest";
import { buildAgendaStudioHierarchyMutationArgs } from "../app/components/agenda/studio/agendaHierarchyRpc";

describe("Agenda Studio hierarchy RPC contract", () => {
  it("serializes an add with exact SQL v2.0 field names and authoritative revisions", () => {
    expect(buildAgendaStudioHierarchyMutationArgs({
      action: "add",
      targetParentId: "AGD-ROOT",
      targetOrder: 2,
      title: "Topic 2",
      revisions: { "AGD-CHILD": "3", "AGD-ROOT": "8" },
    })).toEqual({
      action: "add",
      target_parent_id: "AGD-ROOT",
      target_order: 2,
      title: "Topic 2",
      revisions: { "AGD-CHILD": "3", "AGD-ROOT": "8" },
    });
  });

  it("serializes rename without client-only payload fields", () => {
    expect(buildAgendaStudioHierarchyMutationArgs({
      action: "rename",
      sourceId: "AGD-CHILD",
      title: "Updated title",
      revisions: { "AGD-ROOT": "8", "AGD-CHILD": "3" },
    })).toEqual({
      action: "rename",
      source_id: "AGD-CHILD",
      title: "Updated title",
      revisions: { "AGD-CHILD": "3", "AGD-ROOT": "8" },
    });
  });

  it("rejects missing or malformed authoritative revisions before dispatch", () => {
    expect(() => buildAgendaStudioHierarchyMutationArgs({
      action: "add",
      targetParentId: "AGD-ROOT",
      title: "Topic 1",
      revisions: {},
    })).toThrow(/authoritative revision/i);

    expect(() => buildAgendaStudioHierarchyMutationArgs({
      action: "add",
      targetParentId: "AGD-ROOT",
      title: "Topic 1",
      revisions: { "AGD-ROOT": "0" },
    })).toThrow(/authoritative revision/i);
  });
});
