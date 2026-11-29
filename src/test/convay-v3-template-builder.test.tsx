import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const apiMocks = vi.hoisted(() => ({
  saveTemplateVersion: vi.fn(),
  readManagedTemplate: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

vi.mock("../app/services/saas/meetingTemplateControl", async () => {
  const original = await vi.importActual<typeof import("../app/services/saas/meetingTemplateControl")>(
    "../app/services/saas/meetingTemplateControl",
  );
  return {
    ...original,
    saveTemplateVersion: apiMocks.saveTemplateVersion,
    readManagedTemplate: apiMocks.readManagedTemplate,
  };
});

import { TemplateBuilderModal } from "../app/pages/meetings/template-builder/TemplateBuilderModal";

describe("V3 Meeting Template Builder restored UI & shared journeys", () => {
  beforeEach(() => {
    apiMocks.saveTemplateVersion.mockReset();
    apiMocks.readManagedTemplate.mockReset();
  });

  it("renders simplified header, collapses technical metadata into Advanced, and saves draft via fixed footer", async () => {
    apiMocks.saveTemplateVersion.mockResolvedValue({
      id: "11111111-1111-4111-8111-111111111111",
      tenant_id: null,
      template_key: "board_governance",
      title: "Board Governance",
      description: "",
      source_template_id: null,
      revision: 1,
      current_revision: 1,
      published_revision: null,
      published_at: null,
      state: "draft",
      definition: {
        steps: [{ id: "details", title: "Details", fields: [] }],
      },
    });

    const onSaved = vi.fn();
    render(
      <TemplateBuilderModal
        open
        mode="create"
        initialTemplate={null}
        ownerScopeTenantId={null}
        scopeOptions={[{ value: "__global__", label: "Global Starter Templates" }]}
        availableTemplates={[]}
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    );

    // Simplified header exposes Template Name, Templates, Preview, and Advanced toggle
    expect(screen.getByLabelText(/Template Name/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Templates" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Preview" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Advanced" })).toBeInTheDocument();

    // Technical metadata is tucked inside Advanced Configuration by default
    expect(screen.queryByLabelText(/Template Key/i)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Template Name/i), {
      target: { value: "Board Governance" },
    });

    // Opening Advanced reveals auto-derived Template Key and Description
    fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
    expect(screen.getByLabelText(/Template Key/i)).toHaveValue("board_governance");
    expect(screen.getByLabelText(/Description/i)).toBeInTheDocument();

    // Empty state has no redundant starter/add-step buttons duplicating header/stepper controls
    expect(screen.getAllByRole("button", { name: "Add Step" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Load 5-Step Board Starter" })).not.toBeInTheDocument();

    // Load 5-step starter via Templates button
    fireEvent.click(screen.getByRole("button", { name: "Templates" }));
    fireEvent.click(screen.getByRole("button", { name: "Board Meeting (5-Step Classic)" }));

    // Horizontal stepper shows readable titles; only the selected step is displayed
    expect(screen.getByRole("button", { name: "Step 1: Details" })).toHaveAttribute("aria-current", "step");
    expect(screen.getByRole("button", { name: "Step 2: Participants" })).toBeInTheDocument();
    expect(screen.getByLabelText(/Step 1 Title/i)).toHaveValue("Details");
    expect(screen.queryByLabelText(/Step 2 Title/i)).not.toBeInTheDocument();

    // Clean field cards preserve full/half-width layout without raw SQL key badges
    expect(screen.getByText("Meeting Title").closest(".tpl-builder__field-card")).toHaveClass(
      "entry-form__field--span",
    );
    expect(screen.getByText("Meeting Type").closest(".tpl-builder__field-card")).toHaveClass(
      "entry-form__field",
    );
    expect(screen.queryByText(/Key:/i)).not.toBeInTheDocument();

    // Switching stepper step renders only the newly selected step
    fireEvent.click(screen.getByRole("button", { name: "Step 2: Participants" }));
    expect(screen.getByLabelText(/Step 2 Title/i)).toHaveValue("Participants");
    expect(screen.queryByLabelText(/Step 1 Title/i)).not.toBeInTheDocument();

    // Fixed footer has Cancel, Save Draft, and Publish Template
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publish Template" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));

    await waitFor(() => expect(apiMocks.saveTemplateVersion).toHaveBeenCalledOnce());
    expect(apiMocks.saveTemplateVersion.mock.calls[0][0]).toBe("create");
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it("opens separate Add Step and Reorder Steps modals cleanly", () => {
    render(
      <TemplateBuilderModal
        open
        mode="create"
        initialTemplate={null}
        ownerScopeTenantId={null}
        scopeOptions={[{ value: "__global__", label: "Global Starter Templates" }]}
        availableTemplates={[]}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Add Step" }));
    expect(screen.getByRole("heading", { name: "Add Meeting Step" })).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Add Step" })[1]);
    expect(screen.getByRole("button", { name: "Step 1: Details" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Add Step" }));
    const catalogButtons = screen.getAllByRole("button", { name: "Add Step" });
    // Add a non-overlapping supported step (e.g. Participants)
    const participantsCard = screen.getByTestId("catalog-option-MT-06");
    const addParticipantsBtn = participantsCard.querySelector("button");
    expect(addParticipantsBtn).not.toBeNull();
    fireEvent.click(addParticipantsBtn!);

    // Reorder Steps modal is now enabled and opens independently
    const reorderBtn = screen.getByRole("button", { name: "Reorder Steps" });
    expect(reorderBtn).toBeEnabled();
    fireEvent.click(reorderBtn);
    expect(screen.getByRole("heading", { name: "Reorder Meeting Steps" })).toBeInTheDocument();
    expect(catalogButtons.length).toBeGreaterThan(0);
  });
});
