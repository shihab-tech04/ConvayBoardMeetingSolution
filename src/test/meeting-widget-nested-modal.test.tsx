import React, { useState } from "react";
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AppModal } from "../app/components/modals/AppModal";

function NestedModalHarness({ closeParent }: { closeParent: () => void }) {
  const [childOpen, setChildOpen] = useState(false);
  return (
    <>
      <AppModal open title="Meeting Template Builder" onClose={closeParent}>
        <button onClick={() => setChildOpen(true)}>Add Step</button>
      </AppModal>
      <AppModal open={childOpen} title="Add Meeting Step" layer="top" onClose={() => setChildOpen(false)}>
        <button>Choose step</button>
      </AppModal>
    </>
  );
}

describe("Meeting Widget stacked modal accessibility", () => {
  it("gives each dialog a distinct accessible title and Escape dismisses only the top dialog", async () => {
    const closeParent = vi.fn();
    render(<NestedModalHarness closeParent={closeParent} />);
    const parent = screen.getByRole("dialog", { name: "Meeting Template Builder" });
    const addStep = within(parent).getByRole("button", { name: "Add Step" });
    addStep.focus();
    fireEvent.click(addStep);
    const child = screen.getByRole("dialog", { name: "Add Meeting Step" });
    expect(parent.getAttribute("aria-labelledby")).not.toBe(child.getAttribute("aria-labelledby"));
    expect(child).toBeInTheDocument();
    await waitFor(() => expect(within(child).getByRole("button", { name: "Close modal" })).toHaveFocus());
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Add Meeting Step" })).not.toBeInTheDocument();
    expect(parent).toBeInTheDocument();
    expect(closeParent).not.toHaveBeenCalled();
    await waitFor(() => expect(addStep).toHaveFocus());
    fireEvent.keyDown(window, { key: "Escape" });
    expect(closeParent).toHaveBeenCalledTimes(1);
  });
});
