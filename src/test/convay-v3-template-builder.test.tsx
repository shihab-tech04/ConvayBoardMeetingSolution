import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Provider } from "react-redux";
import { store } from "../app/store/store";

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
import { EditFieldModal } from "../app/pages/meetings/template-builder/EditFieldModal";
import { cloneStepFromCatalog } from "../app/pages/meetings/templateEngine/meetingStepCatalog";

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

  it("loads an earlier template revision on demand from Advanced revision history", async () => {
    const initialVersion = {
      id: "11111111-1111-4111-8111-111111111111",
      tenant_id: null,
      template_key: "board_governance",
      title: "Board Governance v2",
      description: "Current draft",
      source_template_id: null,
      revision: 2,
      current_revision: 2,
      published_revision: 1,
      published_at: "2026-11-28T00:00:00Z",
      state: "draft" as const,
      definition: {
        steps: [{ id: "step_v2", title: "Step v2", fields: [] }],
      },
    };
    apiMocks.readManagedTemplate.mockResolvedValue({
      ...initialVersion,
      title: "Board Governance v1",
      revision: 1,
      state: "published",
      definition: {
        steps: [{ id: "step_v1", title: "Original Step v1", fields: [] }],
      },
    });

    render(
      <TemplateBuilderModal
        open
        mode="edit"
        initialTemplate={initialVersion}
        ownerScopeTenantId={null}
        scopeOptions={[{ value: "__global__", label: "Global Starter Templates" }]}
        availableTemplates={[]}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
    fireEvent.mouseDown(screen.getByLabelText(/Revision History/i));
    fireEvent.click(screen.getByRole("option", { name: /^v1\b/i }));
    fireEvent.click(screen.getByRole("button", { name: "Load Revision" }));

    await waitFor(() =>
      expect(apiMocks.readManagedTemplate).toHaveBeenCalledWith(initialVersion.id, 1),
    );
    await waitFor(() => expect(screen.getByLabelText(/Step 1 Title/i)).toHaveValue("Original Step v1"));
  });

  it("EditFieldModal emits numeric equals condition values for numeric parents, blocks cycles, and prevents required unbacked file fields", () => {
    const step = cloneStepFromCatalog("MT-41", [], { title: "Rules" });
    step.sections[0].fields = [
      {
        id: "count_fld",
        key: "tier_count",
        label: "Tier Count",
        uiType: "number",
        sqlType: "number",
        width: "half",
        required: false,
        condition: { fieldKey: "follow_up_note", operator: "truthy" },
      },
      {
        id: "follow_fld",
        key: "follow_up_note",
        label: "Follow-up Note",
        uiType: "text",
        sqlType: "text",
        width: "half",
        required: false,
      },
    ];
    const onSave = vi.fn();

    const { unmount } = render(
      <EditFieldModal
        open
        mode="edit"
        steps={[step]}
        sourceStepId={step.id}
        sourceSectionId={step.sections[0].id}
        initialField={step.sections[0].fields[1]}
        onClose={vi.fn()}
        onSave={onSave}
      />,
    );

    // Numeric parent "tier_count" while tier_count already depends on follow_up_note must reject the cycle
    fireEvent.mouseDown(screen.getByLabelText(/Show Only When Field/i));
    fireEvent.click(screen.getByRole("option", { name: /Tier Count \(tier_count\)/i }));
    fireEvent.click(screen.getByRole("button", { name: "Save Field" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/circular dependency/i);
    expect(onSave).not.toHaveBeenCalled();
    unmount();

    // Remove cycle on parent and verify numeric "0" -> number 0 (matches SQL JSONB equality)
    const nonCyclicStep = {
      ...step,
      sections: [
        {
          ...step.sections[0],
          fields: [
            { ...step.sections[0].fields[0], condition: undefined },
            step.sections[0].fields[1],
          ],
        },
      ],
    };
    render(
      <EditFieldModal
        open
        mode="edit"
        steps={[nonCyclicStep]}
        sourceStepId={nonCyclicStep.id}
        sourceSectionId={nonCyclicStep.sections[0].id}
        initialField={nonCyclicStep.sections[0].fields[1]}
        onClose={vi.fn()}
        onSave={onSave}
      />,
    );
    fireEvent.mouseDown(screen.getByLabelText(/Show Only When Field/i));
    fireEvent.click(screen.getByRole("option", { name: /Tier Count \(tier_count\)/i }));
    fireEvent.change(screen.getByLabelText(/Matches Value/i), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Field" }));
    expect(onSave).toHaveBeenCalledOnce();
    expect(onSave.mock.calls[0][0].field.condition).toEqual({
      fieldKey: "tier_count",
      operator: "equals",
      value: 0,
    });

    // Custom file widget enables Requirement toggle and shows verified 5-file / 2 MiB storage status
    fireEvent.mouseDown(screen.getByLabelText(/Field Type/i));
    fireEvent.click(screen.getByRole("option", { name: "File Attachment" }));
    expect(screen.getByLabelText(/Requirement/i)).not.toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("status")).toHaveTextContent(/5 verified files \(2 MiB max each\)/i);
  });

  it("opens read-only Preview from TemplateBuilderModal reflecting unsaved steps, field layouts, and all-steps overview", () => {
    render(
      <Provider store={store}>
        <TemplateBuilderModal
          open
          mode="create"
          initialTemplate={null}
          ownerScopeTenantId={null}
          scopeOptions={[{ value: "__global__", label: "Global Starter Templates" }]}
          availableTemplates={[]}
          onClose={vi.fn()}
          onSaved={vi.fn()}
        />
      </Provider>,
    );

    fireEvent.change(screen.getByLabelText(/Template Name/i), {
      target: { value: "Executive Preview Board" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Templates" }));
    fireEvent.click(screen.getByRole("button", { name: "Board Meeting (5-Step Classic)" }));

    // Make an unsaved edit to Step 1 title before opening Preview
    fireEvent.change(screen.getByLabelText(/Step 1 Title/i), {
      target: { value: "Executive Overview" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Preview" }));

    const previewHeading = screen.getByRole("heading", { name: /Preview: Executive Preview Board/i });
    const previewDialog = previewHeading.closest('[role="dialog"]') as HTMLElement;
    expect(previewDialog).toBeInTheDocument();

    const preview = within(previewDialog);
    expect(preview.getByRole("status")).toHaveTextContent(/Preview Mode \(Read-Only\)/i);

    // Reflects unsaved Step 1 title and keeps form controls strictly read-only
    expect(preview.getByRole("button", { name: "Executive Overview" })).toHaveAttribute(
      "aria-current",
      "step",
    );
    const titleInput = preview.getByLabelText(/Meeting Title/i);
    expect(titleInput).toBeDisabled();
    expect(titleInput.closest(".entry-form__field--span")).not.toBeNull();
    expect(preview.getByLabelText(/Meeting Type/i).closest(".entry-form__field")).not.toBeNull();

    // Stepping forward does not block on required empty inputs
    fireEvent.click(preview.getByRole("button", { name: "Continue" }));
    expect(preview.getByRole("button", { name: "Participants" })).toHaveAttribute(
      "aria-current",
      "step",
    );

    // Switch to All Steps Layout to inspect all steps together, then jump into a specific step
    fireEvent.click(preview.getByRole("button", { name: "All Steps Layout" }));
    expect(preview.getByLabelText("Template full structure preview")).toBeInTheDocument();
    expect(preview.getByText(/Step 1 of 5: Executive Overview/i)).toBeInTheDocument();
    expect(preview.getByText(/Step 5 of 5: Review/i)).toBeInTheDocument();

    fireEvent.click(preview.getByRole("button", { name: "Inspect Step 3" }));
    expect(preview.getByRole("button", { name: "Agendas" })).toHaveAttribute(
      "aria-current",
      "step",
    );

    // Zero writes occurred during preview
    expect(apiMocks.saveTemplateVersion).not.toHaveBeenCalled();

    fireEvent.click(preview.getByRole("button", { name: "Exit Preview" }));
    expect(screen.queryByRole("heading", { name: /Preview: Executive Preview Board/i })).not.toBeInTheDocument();
  });
});

