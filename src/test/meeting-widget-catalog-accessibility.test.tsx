import React from "react";
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AddStepModal } from "../app/pages/meetings/template-builder/AddStepModal";
import { cloneStepFromCatalog } from "../app/pages/meetings/templateEngine/meetingStepCatalog";

describe("Meeting template step catalog accessibility", () => {
  it("exposes all 41 choices, selects a phase filter and announces the matching count", () => {
    render(<AddStepModal open existingSteps={[]} onClose={vi.fn()} onAddStep={vi.fn()} />);
    const filters = screen.getByRole("group", { name: /filter step catalog/i });
    const all = within(filters).getByRole("button", { name: /^All/ });
    const during = within(filters).getByRole("button", { name: /^During meeting/ });
    expect(all).toHaveAttribute("aria-pressed", "true");
    expect(during).toHaveAttribute("aria-pressed", "false");
    expect(screen.getAllByTestId(/^catalog-option-MT-/)).toHaveLength(41);
    fireEvent.click(during);
    expect(during).toHaveAttribute("aria-pressed", "true");
    expect(all).toHaveAttribute("aria-pressed", "false");
    expect(screen.getAllByTestId(/^catalog-option-MT-/)).toHaveLength(8);
    expect(screen.getByRole("status")).toHaveTextContent("Showing 8 of 41 step options");
    fireEvent.click(all);
    expect(screen.getAllByTestId(/^catalog-option-MT-/)).toHaveLength(41);
  });

  it("uses distinguishable action names and retains the duplicate-step guard", () => {
    const add = vi.fn();
    const close = vi.fn();
    const existing = [cloneStepFromCatalog("MT-01", [])];
    render(<AddStepModal open existingSteps={existing} onClose={close} onAddStep={add} />);
    expect(screen.getByRole("button", { name: "Added: Details" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Add Step: Participants" }));
    expect(add).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ catalogId: "MT-06" }), 1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("opens the custom step configuration without creating a step before confirmation", () => {
    const add = vi.fn();
    render(<AddStepModal open existingSteps={[]} onClose={vi.fn()} onAddStep={add} />);
    fireEvent.click(screen.getByRole("button", { name: "Configure Custom: Create Custom Step" }));
    expect(screen.getByRole("dialog", { name: /configure custom step/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add Custom Step" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/step title must be between/i);
    expect(add).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Back to Step Library" }));
    expect(screen.getAllByTestId(/^catalog-option-MT-/)).toHaveLength(41);
  });
});
