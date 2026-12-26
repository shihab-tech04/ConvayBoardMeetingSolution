import React from "react";
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AgendaSubmission } from "../app/data/boardMeetingData";
import { AgendaOutlinePanel } from "../app/components/agenda/studio/AgendaOutlinePanel";

const root = {
  id: "AGD-QA-ROOT",
  agenda_id: "AGD-QA-ROOT",
  agenda_title: "QA agenda",
  agenda_level: 1,
  display_order: 1,
  parent_agenda_id: null,
  approval_status: "Draft",
} as AgendaSubmission;

function renderOutline(onAddItem: (parentId: string) => Promise<boolean>) {
  const view = render(
    <AgendaOutlinePanel
      rootId={root.id}
      nodes={[{ item: root, serial: "1", level: 1, parentId: null, hasChildren: false, editable: true }]}
      allItems={[root]}
      selectedItemId={root.id}
      locale="en"
      busy={false}
      onSelectItem={vi.fn()}
      onAddItem={onAddItem}
      onRenameItem={vi.fn()}
      onDuplicateItem={vi.fn()}
      onMoveDrop={vi.fn()}
      onMoveDirection={vi.fn()}
      onMoveToParent={vi.fn()}
      onRequestRemoveItem={vi.fn()}
    />,
  );
  return view.container.querySelector('[aria-live="polite"]') as HTMLElement;
}

describe("Agenda outline Add feedback", () => {
  it("does not announce a child while the server write is pending or rejected", async () => {
    let resolveSave!: (saved: boolean) => void;
    const pendingSave = new Promise<boolean>((resolve) => { resolveSave = resolve; });
    const announcement = renderOutline(vi.fn().mockReturnValue(pendingSave));
    fireEvent.click(screen.getByRole("button", { name: "Add Agenda Item" }));
    expect(announcement.textContent).toBe("");
    await act(async () => { resolveSave(false); await pendingSave; });
    expect(announcement.textContent).toBe("");
  });

  it("announces a child only after authoritative verification succeeds", async () => {
    const announcement = renderOutline(vi.fn().mockResolvedValue(true));
    fireEvent.click(screen.getByRole("button", { name: "Add Agenda Item" }));
    await waitFor(() => expect(announcement.textContent).toBe("Added new agenda item"));
  });
});
