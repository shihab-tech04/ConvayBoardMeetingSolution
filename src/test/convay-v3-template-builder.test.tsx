import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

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
    fireEvent.click(within(screen.getByRole("dialog", { name: "Add Meeting Step" })).getByRole("button", { name: "Add Step: Details" }));
    expect(screen.getByRole("button", { name: "Step 1: Details" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Add Step" }));
    const catalogButtons = within(screen.getByRole("dialog", { name: "Add Meeting Step" })).getAllByRole("button", { name: /^Add Step:/ });
    // Add a non-overlapping supported step (e.g. Participants)
    const participantsCard = screen.getByTestId("catalog-option-MT-06");
    const addParticipantsBtn = within(participantsCard).getByRole("button", { name: "Add Step: Participants" });
    expect(addParticipantsBtn).toBeEnabled();
    fireEvent.click(addParticipantsBtn);

    // Reorder Steps modal is now enabled and opens independently
    const reorderBtn = screen.getByRole("button", { name: "Reorder Steps" });
    expect(reorderBtn).toBeEnabled();
    fireEvent.click(reorderBtn);
    expect(screen.getByRole("heading", { name: "Reorder Meeting Steps" })).toBeInTheDocument();
    expect(catalogButtons.length).toBeGreaterThan(0);
  });

  it("applies Short Stepper Label immediately in the stepper rail and persists it in SQL v3_layout", async () => {
    apiMocks.saveTemplateVersion.mockResolvedValue({
      id: "11111111-1111-4111-8111-111111111111",
      tenant_id: null,
      template_key: "board_meeting",
      title: "Board Meeting",
      description: "",
      source_template_id: null,
      revision: 1,
      current_revision: 1,
      published_revision: null,
      published_at: null,
      state: "draft",
      definition: { steps: [{ id: "mt_01", title: "Details", fields: [] }] },
    });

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

    fireEvent.click(screen.getByRole("button", { name: "Templates" }));
    fireEvent.click(screen.getByRole("button", { name: "Board Meeting (5-Step Classic)" }));

    // Open Step Options and customize Short Stepper Label
    fireEvent.click(screen.getByRole("button", { name: "Step Options" }));
    const shortInput = screen.getByLabelText(/Short Stepper Label/i);
    expect(shortInput).toHaveValue("Details");
    fireEvent.change(shortInput, { target: { value: "Overview" } });

    const step1Button = screen.getByRole("button", { name: "Step 1: Details" });
    expect(step1Button).toHaveTextContent("Overview");
    expect(screen.getByLabelText(/Step 1 Title/i)).toHaveValue("Details");

    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    await waitFor(() => expect(apiMocks.saveTemplateVersion).toHaveBeenCalledOnce());
    const payload = apiMocks.saveTemplateVersion.mock.calls[0][1];
    expect(payload.definition.approvals.v3_layout.steps[0].shortTitle).toBe("Overview");
  });

  it("renders all authorized templates in Starter Templates modal without 6-item truncation and searches them", async () => {
    const companyId = "22222222-2222-4222-8222-222222222222";
    const tenTemplates = Array.from({ length: 10 }, (_, idx) => ({
      id: `aaaaaaaa-aaaa-4aaa-8aaa-00000000000${idx}`,
      tenant_id: idx % 2 === 0 ? null : companyId,
      template_key: `starter_${idx + 1}`,
      title: `Authorized Template ${idx + 1}`,
      description: `Workflow preset ${idx + 1}`,
      source_template_id: null,
      revision: 1,
      published_revision: 1,
      step_count: 5,
      updated_at: "2026-11-29T00:00:00Z",
    }));

    apiMocks.readManagedTemplate.mockResolvedValue({
      id: tenTemplates[8].id,
      tenant_id: null,
      template_key: tenTemplates[8].template_key,
      title: tenTemplates[8].title,
      description: tenTemplates[8].description,
      source_template_id: null,
      revision: 1,
      current_revision: 1,
      published_revision: 1,
      published_at: "2026-11-29T00:00:00Z",
      state: "published",
      definition: {
        steps: [{ id: "step_one", title: "Step Nine Title", fields: [] }],
      },
    });

    render(
      <TemplateBuilderModal
        open
        mode="create"
        initialTemplate={null}
        ownerScopeTenantId={companyId}
        scopeOptions={[{ value: companyId, label: "Acme Corp" }]}
        availableTemplates={tenTemplates}
        templateScopeLabels={{ __global__: "Global Starter", [companyId]: "Acme Corp" }}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Templates" }));
    expect(screen.getByRole("heading", { name: "Starter Templates" })).toBeInTheDocument();

    // All 10 templates are accessible (previously capped at 6)
    expect(screen.getByText("Authorized Template 10")).toBeInTheDocument();
    expect(screen.getByText("10 authorized templates")).toBeInTheDocument();

    // Search narrows down to the 9th template and loads it cleanly
    fireEvent.change(screen.getByPlaceholderText(/Search by template name/i), {
      target: { value: "Template 9" },
    });
    expect(screen.queryByText("Authorized Template 1")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Use template Authorized Template 9" }));

    await waitFor(() => expect(apiMocks.readManagedTemplate).toHaveBeenCalledWith(tenTemplates[8].id, 1));
    await waitFor(() => expect(screen.getByLabelText(/Step 1 Title/i)).toHaveValue("Step Nine Title"));
  });
});
