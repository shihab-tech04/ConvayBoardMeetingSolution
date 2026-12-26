import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { AgendaThreeColumnBuilder, type AgendaThreeColumnBuilderProps } from "../app/components/agenda/studio/AgendaThreeColumnBuilder";
import { createDefaultStudioMetadata } from "../app/components/agenda/studio/agendaStudioTypes";
import { ScopedComposerStateManager } from "../app/components/agenda/studio/agendaComposerStore";
import type { AgendaSubmission } from "../app/data/boardMeetingData";

vi.mock("../app/components/agenda/studio/AgendaComposerWorkspace", () => ({
  AgendaComposerWorkspace: ({ selectedItem }: { selectedItem: AgendaSubmission }) =>
    <div data-testid="item-composer">{selectedItem.agenda_title}</div>,
}));
vi.mock("../app/components/agenda/studio/AgendaDocumentRenderer", () => ({
  AgendaDocumentRenderer: () => <div>Document preview</div>,
}));

const root = { id: "root", agenda_id: "AGD-1", agenda_title: "Board meeting", parent_agenda_id: null,
  approval_status: "Draft", confidentiality: "Internal", purpose: "For Discussion" } as unknown as AgendaSubmission;
const child = { ...root, id: "child", agenda_id: "AGD-1-1", agenda_title: "Budget", parent_agenda_id: "root" };

function props(children: AgendaSubmission[]): AgendaThreeColumnBuilderProps {
  return {
    root, childItems: children, studioMeta: createDefaultStudioMetadata(),
    docLinks: [], documents: [], versions: [], activeUsers: [], governanceBodyOptions: [],
    locale: "en", selectedItemId: "root", saving: false, docBusy: false, saveStatusText: "Saved",
    composerManager: new ScopedComposerStateManager(), aiTransport: {} as never,
    resolveUserName: (id) => id, onSelectItem: vi.fn(), onBackToSetup: vi.fn(), onBackToRegister: vi.fn(),
    onSaveDraft: vi.fn(), onGoToTemplates: vi.fn(), onAddItem: vi.fn().mockResolvedValue(true),
    onRenameItem: vi.fn(), onDuplicateItem: vi.fn(), onMoveDrop: vi.fn(), onMoveDirection: vi.fn(),
    onMoveToParent: vi.fn(), onRequestRemoveItem: vi.fn(), onSaveItemFields: vi.fn().mockResolvedValue(true),
    onSaveDescription: vi.fn().mockResolvedValue(true), onUploadDocument: vi.fn(), onToggleDocumentLink: vi.fn(),
    onUnlinkDocument: vi.fn(), onPreviewDocument: vi.fn(), onDirtyChange: vi.fn(),
  };
}

describe("Direct agenda preparation", () => {
  it("opens the first item and proceeds directly to templates", () => {
    const p = props([child]);
    render(<AgendaThreeColumnBuilder {...p} />);
    expect(screen.getByTestId("item-composer").textContent).toBe("Budget");
    expect(p.onSelectItem).toHaveBeenCalledWith("child");
    fireEvent.click(screen.getByRole("button", { name: "Save and proceed to next" }));
    expect(p.onGoToTemplates).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("open-governance-stage-link")).toBeNull();
  });

  it("offers an item action for an empty agenda without a root composer", () => {
    const p = props([]);
    render(<AgendaThreeColumnBuilder {...p} />);
    expect(screen.queryByTestId("item-composer")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add item" }));
    expect(p.onAddItem).toHaveBeenCalledWith("root");
  });
});
