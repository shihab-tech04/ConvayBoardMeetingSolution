import React from "react";
import "@testing-library/jest-dom/vitest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { act } from "@testing-library/react";
import { store } from "../app/store/store";
import { setCurrentUser } from "../app/store/currentUserSlice";
import {
  getPendingNewMeetingIdentity,
  prepareSubmissionIntent,
  saveSubmissionIntent,
} from "../app/services/meetings/submissionIntentRecovery";

const renderWithStore = (ui: React.ReactElement) => {
  const result = render(<Provider store={store}>{ui}</Provider>);
  return {
    ...result,
    rerender: (nextUi: React.ReactElement) => result.rerender(<Provider store={store}>{nextUi}</Provider>),
  };
};

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: toastMock,
}));

import { DynamicMeetingWizard } from "../app/pages/return-register/DynamicMeetingWizard";
import { MeetingReviewPanel } from "../app/components/forms/MeetingReviewPanel";
import { AddStepModal } from "../app/pages/meetings/template-builder/AddStepModal";
import {
  MEETING_STEP_CATALOG,
  buildClassicBoardMeetingDefinition,
  canAddCatalogStep,
  cloneStepFromCatalog,
} from "../app/pages/meetings/templateEngine/meetingStepCatalog";
import { validateTemplatePublishReadiness } from "../app/pages/meetings/templateEngine/templateDependencies";

function makeTwoStepCustomDefinition() {
  const step1 = cloneStepFromCatalog("MT-41", [], { title: "Governance Intake" });
  step1.sections[0].fields = [
    {
      id: "sponsor_code_fld",
      key: "sponsor_code",
      label: "Sponsor Code",
      uiType: "text",
      sqlType: "text",
      width: "half",
      required: true,
      validation: { minLength: 3, pattern: "^[A-Z]{2}-[0-9]+$" },
    },
  ];
  const step2 = cloneStepFromCatalog("MT-41", [step1], { title: "Resolution Note" });
  step2.sections[0].fields = [
    {
      id: "exec_summary_fld",
      key: "exec_summary",
      label: "Executive Summary",
      uiType: "textarea",
      sqlType: "textarea",
      width: "full",
      required: false,
    },
  ];
  return { steps: [step1, step2] };
}

describe("DynamicMeetingWizard confirmation, retry, validation, and preview guarantees", () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    store.dispatch(
      setCurrentUser({
        id: "",
        name: "",
        shortName: "",
        designation: "",
        email: "",
        circle: "",
        zone: "",
        employeeId: "",
        role: "",
      }),
    );
    toastMock.success.mockReset();
    toastMock.error.mockReset();
    toastMock.warning.mockReset();
    toastMock.info.mockReset();
  });

  it("never displays success or closes when handleSubmitForm receives false, undefined, or rejected receipt, and reuses request ID on retry", async () => {
    const def = makeTwoStepCustomDefinition();
    def.steps = [def.steps[0]];
    const onClose = vi.fn();
    const onSubmitMeeting = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("SQL readback timed out"))
      .mockResolvedValueOnce(true);

    renderWithStore(
      <DynamicMeetingWizard
        open
        mode="create"
        templateMeta={{
          templateId: "aaaaaaaa-aaaa-4aaa-8aaa-000000000001",
          templateKey: "sponsor_flow",
          templateTitle: "Sponsor Flow",
          templateRevision: 3,
        }}
        definition={def}
        onClose={onClose}
        onSubmitMeeting={onSubmitMeeting}
      />,
    );

    fireEvent.change(screen.getByLabelText(/Sponsor Code/i), {
      target: { value: "BD-901" },
    });

    // 1. Receipt === false
    fireEvent.click(screen.getByRole("button", { name: "Schedule Meeting" }));
    await waitFor(() => expect(onSubmitMeeting).toHaveBeenCalledTimes(1));
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(toastMock.error).toHaveBeenCalledTimes(1);
    const firstReqId = onSubmitMeeting.mock.calls[0][0]._request_id;
    expect(typeof firstReqId).toBe("string");

    // 2. Receipt === undefined (missing receipt)
    fireEvent.click(screen.getByRole("button", { name: "Schedule Meeting" }));
    await waitFor(() => expect(onSubmitMeeting).toHaveBeenCalledTimes(2));
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(onSubmitMeeting.mock.calls[1][0]._request_id).toBe(firstReqId);

    // 3. Rejected promise
    fireEvent.click(screen.getByRole("button", { name: "Schedule Meeting" }));
    await waitFor(() => expect(onSubmitMeeting).toHaveBeenCalledTimes(3));
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(toastMock.error).toHaveBeenCalledWith("SQL readback timed out");
    expect(onSubmitMeeting.mock.calls[2][0]._request_id).toBe(firstReqId);

    // User input stays intact without needing re-entry
    expect(screen.getByLabelText(/Sponsor Code/i)).toHaveValue("BD-901");

    // 4. Explicit confirmed true receipt
    fireEvent.click(screen.getByRole("button", { name: "Schedule Meeting" }));
    await waitFor(() => expect(onSubmitMeeting).toHaveBeenCalledTimes(4));
    expect(onSubmitMeeting.mock.calls[3][0]._request_id).toBe(firstReqId);
    expect(onSubmitMeeting.mock.calls[3][1]).toMatchObject({
      template_id: "aaaaaaaa-aaaa-4aaa-8aaa-000000000001",
      template_key: "sponsor_flow",
      template_revision: 3,
    });
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(toastMock.success).toHaveBeenCalledWith("Meeting scheduled.");
  });

  it("saves a configured sign-off meeting as a draft and never invokes direct scheduling", async () => {
    const def = makeTwoStepCustomDefinition();
    def.steps = [def.steps[0]];
    def.steps[0].sections[0].fields.push({
      id: "require_signoff",
      key: "require_pre_schedule_signoff",
      label: "Require Pre-Schedule Sign-off",
      uiType: "toggle",
      sqlType: "checkbox",
      width: "half",
      required: false,
      defaultValue: false,
    });
    const onClose = vi.fn();
    const onSaveDraft = vi.fn().mockResolvedValue("MTG-SIGNOFF");
    const onSubmitMeeting = vi.fn().mockResolvedValue(true);
    renderWithStore(
      <DynamicMeetingWizard
        open
        mode="create"
        definition={def}
        initialValues={{ require_pre_schedule_signoff: false }}
        onClose={onClose}
        onSaveDraft={onSaveDraft}
        onSubmitMeeting={onSubmitMeeting}
      />,
    );
    expect(screen.getByRole("button", { name: "Schedule Meeting" })).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Require Pre-Schedule Sign-off"));
    expect(screen.getByRole("button", { name: "Save Draft for Approval" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Sponsor Code/i), { target: { value: "BD-901" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Draft for Approval" }));
    await waitFor(() => expect(onSaveDraft).toHaveBeenCalledOnce());
    expect(onSaveDraft.mock.calls[0][0]).toMatchObject({
      require_pre_schedule_signoff: true,
      sponsor_code: "BD-901",
    });
    expect(onSubmitMeeting).not.toHaveBeenCalled();
    expect(toastMock.success).not.toHaveBeenCalledWith("Meeting scheduled.");
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it("enforces chained conditional visibility and does not block submit on hidden descendants with stale values", async () => {
    const step = cloneStepFromCatalog("MT-41", [], { title: "Conditional Intake" });
    step.sections[0].fields = [
      {
        id: "enable_extra",
        key: "enable_extra",
        label: "Enable Extra",
        uiType: "toggle",
        sqlType: "checkbox",
        width: "half",
        required: false,
        defaultValue: false,
      },
      {
        id: "tier_count",
        key: "tier_count",
        label: "Tier Count",
        uiType: "number",
        sqlType: "number",
        width: "half",
        required: true,
        condition: { fieldKey: "enable_extra", operator: "equals", value: true },
      },
      {
        id: "zero_tier_note",
        key: "zero_tier_note",
        label: "Zero Tier Note",
        uiType: "text",
        sqlType: "text",
        width: "full",
        required: true,
        condition: { fieldKey: "tier_count", operator: "equals", value: "0" },
      },
    ];
    const onSubmitMeeting = vi.fn().mockResolvedValue(true);
    renderWithStore(
      <DynamicMeetingWizard
        open
        mode="create"
        definition={{ steps: [step] }}
        initialValues={{ enable_extra: "false" as unknown as boolean }}
        onClose={vi.fn()}
        onSubmitMeeting={onSubmitMeeting}
      />,
    );

    const toggleEl = screen.getByLabelText("Enable Extra") as HTMLInputElement;
    expect(toggleEl.checked).toBe(false);
    expect(screen.queryByLabelText(/Tier Count/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Zero Tier Note/i)).not.toBeInTheDocument();

    // Activate parent -> numeric 0 condition activates grandchild -> deactivate parent hides both cleanly
    fireEvent.click(toggleEl);
    const tierInput = await screen.findByLabelText(/Tier Count/i);
    fireEvent.change(tierInput, { target: { value: "0" } });
    expect(await screen.findByLabelText(/Zero Tier Note/i)).toBeInTheDocument();

    fireEvent.click(toggleEl);
    await waitFor(() => {
      expect(screen.queryByLabelText(/Tier Count/i)).not.toBeInTheDocument();
      expect(screen.queryByLabelText(/Zero Tier Note/i)).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Schedule Meeting" }));
    await waitFor(() => expect(onSubmitMeeting).toHaveBeenCalledOnce());
  });

  it("prevents concurrent duplicate submit requests while a confirmation is in flight", async () => {
    const def = makeTwoStepCustomDefinition();
    def.steps = [def.steps[0]];
    let resolveSubmit!: (ok: boolean) => void;
    const onSubmitMeeting = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveSubmit = resolve;
        }),
    );
    const onClose = vi.fn();

    renderWithStore(
      <DynamicMeetingWizard
        open
        mode="create"
        definition={def}
        onClose={onClose}
        onSubmitMeeting={onSubmitMeeting}
      />,
    );

    fireEvent.change(screen.getByLabelText(/Sponsor Code/i), {
      target: { value: "BD-42" },
    });

    const submitBtn = screen.getByRole("button", { name: "Schedule Meeting" });
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn);
    expect(onSubmitMeeting).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();

    resolveSubmit(true);
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it("validates all applicable earlier steps on submit and navigates to the failing step without losing entries", async () => {
    const def = makeTwoStepCustomDefinition();
    const onSubmitMeeting = vi.fn().mockResolvedValue(true);

    renderWithStore(
      <DynamicMeetingWizard
        open
        mode="create"
        initialStep={1}
        draftId="MTG-DRAFT-RESUMED"
        definition={def}
        onClose={vi.fn()}
        onSubmitMeeting={onSubmitMeeting}
      />,
    );

    // Resumed on Step 2 while required Step 1 Sponsor Code is empty
    fireEvent.change(screen.getByLabelText(/Executive Summary/i), {
      target: { value: "Preserve this summary across validation jump" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Schedule Meeting" }));
    expect(onSubmitMeeting).not.toHaveBeenCalled();
    expect(toastMock.error).toHaveBeenCalledWith("Sponsor Code is required.");
    expect(await screen.findByLabelText(/Sponsor Code/i)).toBeInTheDocument();

    // Fix Step 1 and verify Step 2 preserved input on submit
    fireEvent.change(screen.getByLabelText(/Sponsor Code/i), {
      target: { value: "BD-77" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByLabelText(/Executive Summary/i)).toHaveValue(
      "Preserve this summary across validation jump",
    );

    fireEvent.click(screen.getByRole("button", { name: "Schedule Meeting" }));
    await waitFor(() => expect(onSubmitMeeting).toHaveBeenCalledOnce());
    expect(onSubmitMeeting.mock.calls[0][0]).toMatchObject({
      sponsor_code: "BD-77",
      exec_summary: "Preserve this summary across validation jump",
    });
  });

  it("preserves user entries across parent re-renders and Back/Next/Save Draft transitions", async () => {
    const def = makeTwoStepCustomDefinition();
    const onSaveDraft = vi.fn().mockResolvedValue("MTG-DRAFT-100");
    const onClose = vi.fn();

    const { rerender } = renderWithStore(
      <DynamicMeetingWizard
        open
        mode="create"
        templateMeta={{
          templateId: "aaaaaaaa-aaaa-4aaa-8aaa-000000000001",
          templateKey: "sponsor_flow",
          templateTitle: "Sponsor Flow",
          templateRevision: 2,
        }}
        definition={def}
        initialValues={{}}
        onClose={onClose}
        onSaveDraft={onSaveDraft}
      />,
    );

    fireEvent.change(screen.getByLabelText(/Sponsor Code/i), {
      target: { value: "BD-55" },
    });

    // Re-render parent with new inline references while wizard stays open
    rerender(
      <DynamicMeetingWizard
        open
        mode="create"
        templateMeta={{
          templateId: "aaaaaaaa-aaaa-4aaa-8aaa-000000000001",
          templateKey: "sponsor_flow",
          templateTitle: "Sponsor Flow",
          templateRevision: 2,
        }}
        definition={{ steps: [...def.steps] }}
        initialValues={{}}
        onClose={onClose}
        onSaveDraft={onSaveDraft}
      />,
    );

    expect(screen.getByLabelText(/Sponsor Code/i)).toHaveValue("BD-55");

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.change(screen.getByLabelText(/Executive Summary/i), {
      target: { value: "Draft note preserved" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByLabelText(/Sponsor Code/i)).toHaveValue("BD-55");

    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    await waitFor(() => expect(onSaveDraft).toHaveBeenCalledOnce());
    expect(onSaveDraft.mock.calls[0][0]).toMatchObject({
      sponsor_code: "BD-55",
      exec_summary: "Draft note preserved",
      _current_step: 0,
    });
    expect(onSaveDraft.mock.calls[0][2]).toMatchObject({
      template_id: "aaaaaaaa-aaaa-4aaa-8aaa-000000000001",
      template_revision: 2,
    });
  });

  it("performs zero writes or invitations in preview mode", async () => {
    const onSubmitMeeting = vi.fn();
    const onSaveDraft = vi.fn();
    const onClose = vi.fn();

    renderWithStore(
      <DynamicMeetingWizard
        open
        mode="preview"
        templateMeta={{
          templateTitle: "Classic Board Preview",
          templateRevision: 4,
        }}
        definition={buildClassicBoardMeetingDefinition()}
        onClose={onClose}
        onSubmitMeeting={onSubmitMeeting}
        onSaveDraft={onSaveDraft}
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent(/Preview Mode/i);
    expect(screen.queryByRole("button", { name: "Save Draft" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Finish Preview" }));

    expect(onSubmitMeeting).not.toHaveBeenCalled();
    expect(onSaveDraft).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
    expect(toastMock.success).toHaveBeenCalledWith(
      "Preview completed — no meeting records were saved or invitations sent.",
    );
  });

  it("verifies read-only field layouts, conditional visibility rules, and All Steps Layout in preview mode", () => {
    const def = makeTwoStepCustomDefinition();
    def.steps[0].sections[0].fields.push({
      id: "conditional_note_fld",
      key: "conditional_note",
      label: "Conditional Justification",
      uiType: "text",
      sqlType: "text",
      width: "full",
      required: true,
      placeholder: "Provided when sponsor code is set",
      condition: { fieldKey: "sponsor_code", operator: "truthy" },
    });

    renderWithStore(
      <DynamicMeetingWizard
        open
        mode="preview"
        templateMeta={{
          templateTitle: "Conditional Layout Preview",
          templateRevision: 2,
        }}
        definition={def}
        onClose={vi.fn()}
      />,
    );

    const sponsorInput = screen.getByLabelText(/Sponsor Code/i);
    expect(sponsorInput).toBeDisabled();
    expect(sponsorInput.closest(".entry-form__field")).not.toBeNull();

    // Conditional field is shown by default in preview with its trigger rule helper
    const condInput = screen.getByLabelText(/Conditional Justification/i);
    expect(condInput).toBeDisabled();
    expect(condInput.closest(".entry-form__field--span")).not.toBeNull();
    expect(screen.getByText(/Shown when sponsor_code is set/i)).toBeInTheDocument();

    // Unchecking "Show conditional fields" reflects live conditional evaluation (sponsor_code is empty -> hidden)
    const condToggle = screen.getByRole("checkbox", { name: /Show conditional fields \(1\)/i });
    expect(condToggle).toBeChecked();
    fireEvent.click(condToggle);
    expect(screen.queryByLabelText(/Conditional Justification/i)).not.toBeInTheDocument();

    // Re-enable conditional fields and switch to All Steps Layout
    fireEvent.click(condToggle);
    expect(screen.getByLabelText(/Conditional Justification/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "All Steps Layout" }));
    expect(screen.getByText(/Step 1 of 2: Governance Intake/i)).toBeInTheDocument();
    expect(screen.getByText(/Step 2 of 2: Resolution Note/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Executive Summary/i)).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Inspect Step 2" }));
    expect(screen.getByRole("button", { name: "Resolution Note" })).toHaveAttribute(
      "aria-current",
      "step",
    );
  });

  it("consumes and passes _request_id through to onSubmitMeeting for atomic deduplication", async () => {
    const def = makeTwoStepCustomDefinition();
    def.steps = [def.steps[0]];
    const onSubmitMeeting = vi.fn().mockResolvedValue(true);

    renderWithStore(
      <DynamicMeetingWizard
        open
        mode="create"
        definition={def}
        onClose={vi.fn()}
        onSubmitMeeting={onSubmitMeeting}
      />,
    );

    fireEvent.change(screen.getByLabelText(/Sponsor Code/i), {
      target: { value: "BD-777" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Schedule Meeting" }));

    await waitFor(() => expect(onSubmitMeeting).toHaveBeenCalledOnce());
    const submittedPayload = onSubmitMeeting.mock.calls[0][0] as Record<string, unknown>;
    expect(typeof submittedPayload._request_id).toBe("string");
    expect((submittedPayload._request_id as string).length).toBeGreaterThan(5);
  });

  it("resumes on step >5 without clamping and preserves cleared optional selections instead of reverting to defaults", async () => {
    const details = cloneStepFromCatalog("MT-01", []);
    const participants = cloneStepFromCatalog("MT-06", [details]);
    const roles = cloneStepFromCatalog("MT-07", [details, participants]);
    const docs = cloneStepFromCatalog("MT-11", [details, participants, roles]);
    const pack = cloneStepFromCatalog("MT-13", [details, participants, roles, docs]);
    const voting = cloneStepFromCatalog("MT-14", [details, participants, roles, docs, pack]);
    const approval = cloneStepFromCatalog("MT-15", [details, participants, roles, docs, pack, voting]);
    const review = cloneStepFromCatalog("MT-16", [details, participants, roles, docs, pack, voting, approval]);
    const eightStepDef = { steps: [details, participants, roles, docs, pack, voting, approval, review] };
    const onSaveDraft = vi.fn().mockResolvedValue("MTG-88");

    renderWithStore(
      <DynamicMeetingWizard
        open
        mode="create"
        draftId="MTG-88"
        templateMeta={{
          templateId: "aaaaaaaa-aaaa-4aaa-8aaa-000000000001",
          templateKey: "board_v3_eight",
          templateTitle: "Eight-Step Board Flow",
          templateRevision: 3,
          tenantId: "tenant-alpha",
        }}
        definition={eightStepDef}
        initialStep={5}
        initialValues={{
          meeting_id: "MTG-88",
          tenant_id: "tenant-alpha",
          allow_abstentions: false,
          pack_include_notice: false,
          purpose: "",
        }}
        onClose={vi.fn()}
        onSaveDraft={onSaveDraft}
      />,
    );

    // Step index 5 is MT-14 Voting Configuration (> 5 classic steps)
    expect(screen.getByLabelText("Default Voting Method")).toBeInTheDocument();
    const abstainCheckbox = screen.getByLabelText("Allow Abstentions") as HTMLInputElement;
    expect(abstainCheckbox.checked).toBe(false);

    // Navigate forward to step index 6 (Approval Configuration) and Save Draft
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByLabelText("Submission Remarks")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    await waitFor(() => expect(onSaveDraft).toHaveBeenCalledOnce());
    expect(onSaveDraft.mock.calls[0][0]).toMatchObject({
      _current_step: 6,
      allow_abstentions: false,
      pack_include_notice: false,
      purpose: "",
    });
    expect(onSaveDraft.mock.calls[0][2]).toMatchObject({
      tenant_id: "tenant-alpha",
      template_revision: 3,
    });
  });
});

describe("Gate 4 planning and lifecycle catalog readiness", () => {
  it("distinguishes partial planning metadata steps from backend actions cleanly in the wizard", () => {
    const scheduleStep = cloneStepFromCatalog("MT-18", []);
    renderWithStore(
      <DynamicMeetingWizard
        open
        mode="create"
        definition={{ steps: [scheduleStep] }}
        onClose={vi.fn()}
        onSubmitMeeting={vi.fn().mockResolvedValue(true)}
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent(
      /saved as template planning metadata with the meeting record/i,
    );
    expect(screen.getByLabelText(/Invitation Date/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/RSVP Deadline/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Board Pack Release Date/i)).toBeInTheDocument();
  });

  it("unlocks all 41 canonical steps across Batches A, B (MT-26..33), and C (MT-34..41) while still blocking any synthetic backend_required step", () => {
    const backendSteps = MEETING_STEP_CATALOG.filter(
      (item) => item.capabilityStatus === "backend_required",
    );
    expect(backendSteps).toEqual([]);
    expect(MEETING_STEP_CATALOG).toHaveLength(41);

    const batchBCIds = [
      "MT-26", "MT-27", "MT-28", "MT-29", "MT-30", "MT-31", "MT-32", "MT-33",
      "MT-34", "MT-35", "MT-36", "MT-37", "MT-38", "MT-39", "MT-40",
    ];
    for (const id of batchBCIds) {
      const opt = MEETING_STEP_CATALOG.find((s) => s.catalogId === id);
      expect(opt?.capabilityStatus).toBe("supported");
      expect(canAddCatalogStep(opt!, []).allowed).toBe(true);
    }

    // Synthetic backend_required steps must still fail closed on publish readiness
    const fakeStep = {
      ...cloneStepFromCatalog("MT-41", []),
      catalogId: "MT-99",
      title: "Unreleased Step",
      capabilityStatus: "backend_required" as const,
    };
    expect(
      validateTemplatePublishReadiness({ steps: [fakeStep] }).some((msg) =>
        /requires backend integration/i.test(msg),
      ),
    ).toBe(true);

    render(
      <AddStepModal
        open
        existingSteps={[]}
        onClose={vi.fn()}
        onAddStep={vi.fn()}
      />,
    );

    const mt19Card = screen.getByTestId("catalog-option-MT-19");
    expect(mt19Card).not.toHaveTextContent("Backend integration required");
    expect(mt19Card.querySelector("button")).not.toBeDisabled();

    const mt33Card = screen.getByTestId("catalog-option-MT-33");
    expect(mt33Card).not.toHaveTextContent("Backend integration required");
    expect(mt33Card.querySelector("button")).not.toBeDisabled();
  });
});

describe("DynamicMeetingWizard actor/tenant session scoping and new unsaved meeting refresh stability", () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    toastMock.success.mockReset();
    toastMock.error.mockReset();
    toastMock.warning.mockReset();
    toastMock.info.mockReset();
    store.dispatch(
      setCurrentUser({
        id: "user-alpha",
        name: "Alpha User",
        shortName: "AU",
        designation: "Secretary",
        email: "alpha@example.com",
        circle: "HQ",
        zone: "HQ",
        employeeId: "EMP-A",
        role: "admin",
      }),
    );
  });

  it("re-initializes session, form state, and request/meeting identity when authenticated actor or authorized tenant changes", async () => {
    const def = makeTwoStepCustomDefinition();
    def.steps = [def.steps[0]];
    const onSubmitMeeting = vi.fn().mockResolvedValue(true);
    let nextAllocatedId = "MTG-TEN1-A";

    const { rerender } = renderWithStore(
      <DynamicMeetingWizard
        open
        mode="create"
        templateMeta={{
          templateId: "tpl-scope",
          templateKey: "scope_flow",
          templateTitle: "Scope Flow",
          templateRevision: 1,
          tenantId: "tenant-1",
        }}
        allocateNewMeetingId={() => nextAllocatedId}
        definition={def}
        onClose={vi.fn()}
        onSubmitMeeting={onSubmitMeeting}
      />,
    );

    const firstPending = getPendingNewMeetingIdentity("tenant-1", "user-alpha", {
      templateId: "tpl-scope",
      templateRevision: 1,
    });
    expect(firstPending?.meetingId).toBe("MTG-TEN1-A");

    fireEvent.change(screen.getByLabelText(/Sponsor Code/i), {
      target: { value: "BD-101" },
    });

    // Switching authorized tenant while wizard remains open resets form & issues tenant-2 identity
    nextAllocatedId = "MTG-TEN2-B";
    rerender(
      <DynamicMeetingWizard
        open
        mode="create"
        templateMeta={{
          templateId: "tpl-scope",
          templateKey: "scope_flow",
          templateTitle: "Scope Flow",
          templateRevision: 1,
          tenantId: "tenant-2",
        }}
        allocateNewMeetingId={() => nextAllocatedId}
        definition={def}
        onClose={vi.fn()}
        onSubmitMeeting={onSubmitMeeting}
      />,
    );

    await waitFor(() => {
      expect(screen.getByLabelText(/Sponsor Code/i)).toHaveValue("");
    });
    const secondPending = getPendingNewMeetingIdentity("tenant-2", "user-alpha", {
      templateId: "tpl-scope",
      templateRevision: 1,
    });
    expect(secondPending?.meetingId).toBe("MTG-TEN2-B");
    expect(secondPending?.requestId).not.toBe(firstPending?.requestId);

    fireEvent.change(screen.getByLabelText(/Sponsor Code/i), {
      target: { value: "BD-202" },
    });

    // Switching authenticated actor while wizard remains open resets form & issues actor-beta identity
    nextAllocatedId = "MTG-BETA-C";
    act(() => {
      store.dispatch(
        setCurrentUser({
          id: "user-beta",
          name: "Beta User",
          shortName: "BU",
          designation: "Director",
          email: "beta@example.com",
          circle: "HQ",
          zone: "HQ",
          employeeId: "EMP-B",
          role: "user",
        }),
      );
    });

    await waitFor(() => {
      expect(screen.getByLabelText(/Sponsor Code/i)).toHaveValue("");
    });
    const thirdPending = getPendingNewMeetingIdentity("tenant-2", "user-beta", {
      templateId: "tpl-scope",
      templateRevision: 1,
    });
    expect(thirdPending?.meetingId).toBe("MTG-BETA-C");
    expect(thirdPending?.requestId).not.toBe(secondPending?.requestId);

    fireEvent.change(screen.getByLabelText(/Sponsor Code/i), {
      target: { value: "BD-303" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Schedule Meeting" }));

    await waitFor(() => expect(onSubmitMeeting).toHaveBeenCalledTimes(1));
    expect(onSubmitMeeting.mock.calls[0][0]).toMatchObject({
      _pending_meeting_id: "MTG-BETA-C",
      _request_id: thirdPending?.requestId,
    });
  });

  it("preserves stable meetingId and requestId across browser refresh for new unsaved meetings even after failed submit", async () => {
    const def = makeTwoStepCustomDefinition();
    def.steps = [def.steps[0]];
    const allocator = vi
      .fn()
      .mockReturnValueOnce("MTG-NEW-001")
      .mockReturnValueOnce("MTG-SHOULD-NOT-USE-002");

    const onSubmitAttempt1 = vi.fn(async (values: Record<string, unknown>) => {
      const intent = prepareSubmissionIntent({
        meetingId: String(values._pending_meeting_id),
        tenantId: "tenant-1",
        actorUserId: "user-alpha",
        requestId: String(values._request_id),
        operations: [
          {
            entity_key: "bms.meetings",
            action: "create",
            payload: { id: String(values._pending_meeting_id), meeting_id: String(values._pending_meeting_id) },
          },
        ],
        childIds: {
          participantLinkIds: [],
          participantIds: [],
          rsvpIds: [],
          agendaLinkIds: [],
          documentLinkIds: [],
        },
        rawValues: values,
      });
      saveSubmissionIntent({ ...intent, status: "failed", ambiguous: true, errorMessage: "Lost HTTP response" });
      throw new Error("Lost HTTP response");
    });

    const { unmount } = renderWithStore(
      <DynamicMeetingWizard
        open
        mode="create"
        templateMeta={{
          templateId: "tpl-refresh",
          templateKey: "refresh_flow",
          templateTitle: "Refresh Flow",
          templateRevision: 1,
          tenantId: "tenant-1",
        }}
        allocateNewMeetingId={allocator}
        definition={def}
        onClose={vi.fn()}
        onSubmitMeeting={onSubmitAttempt1}
      />,
    );

    fireEvent.change(screen.getByLabelText(/Sponsor Code/i), {
      target: { value: "BD-888" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Schedule Meeting" }));
    await waitFor(() => expect(onSubmitAttempt1).toHaveBeenCalledTimes(1));

    const firstSubmittedId = onSubmitAttempt1.mock.calls[0][0]._pending_meeting_id;
    const firstSubmittedReqId = onSubmitAttempt1.mock.calls[0][0]._request_id;
    expect(firstSubmittedId).toBe("MTG-NEW-001");

    // Simulate full browser page refresh by unmounting without clearing storage
    unmount();

    const onSubmitAfterRefresh = vi.fn().mockResolvedValue(true);
    const onCloseAfterRefresh = vi.fn();
    renderWithStore(
      <DynamicMeetingWizard
        open
        mode="create"
        templateMeta={{
          templateId: "tpl-refresh",
          templateKey: "refresh_flow",
          templateTitle: "Refresh Flow",
          templateRevision: 1,
          tenantId: "tenant-1",
        }}
        allocateNewMeetingId={allocator}
        definition={def}
        onClose={onCloseAfterRefresh}
        onSubmitMeeting={onSubmitAfterRefresh}
      />,
    );

    expect(toastMock.info).toHaveBeenCalledWith(
      expect.stringContaining("Recovered submission attempt for MTG-NEW-001"),
    );

    fireEvent.change(screen.getByLabelText(/Sponsor Code/i), {
      target: { value: "BD-888" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Schedule Meeting" }));

    await waitFor(() => expect(onSubmitAfterRefresh).toHaveBeenCalledTimes(1));
    expect(allocator).toHaveBeenCalledTimes(1);
    expect(onSubmitAfterRefresh.mock.calls[0][0]._pending_meeting_id).toBe("MTG-NEW-001");
    expect(onSubmitAfterRefresh.mock.calls[0][0]._request_id).toBe(firstSubmittedReqId);
    await waitFor(() => expect(onCloseAfterRefresh).toHaveBeenCalledOnce());
    expect(getPendingNewMeetingIdentity("tenant-1", "user-alpha")).toBeNull();
  });

  it("suppresses hidden multi-hop custom fields and resolves dynamic optionsSource labels in MeetingReviewPanel", () => {
    const customStep = cloneStepFromCatalog("MT-41", [], { title: "Governance Intake" });
    customStep.sections[0].fields = [
      {
        id: "enable_sponsor",
        key: "enable_sponsor",
        label: "Require Sponsor",
        uiType: "toggle",
        sqlType: "checkbox",
        width: "half",
        required: false,
      },
      {
        id: "sponsor_user",
        key: "sponsor_user",
        label: "Executive Sponsor",
        uiType: "select",
        sqlType: "select",
        width: "half",
        required: false,
        optionsSource: "bms_users",
      },
      {
        id: "sponsor_tier",
        key: "sponsor_tier",
        label: "Sponsor Tier",
        uiType: "number",
        sqlType: "number",
        width: "half",
        required: true,
        condition: { fieldKey: "enable_sponsor", operator: "equals", value: true },
      },
      {
        id: "hidden_descendant_note",
        key: "hidden_descendant_note",
        label: "Hidden Descendant Note",
        uiType: "text",
        sqlType: "text",
        width: "full",
        required: true,
        condition: { fieldKey: "sponsor_tier", operator: "equals", value: 0 },
      },
    ];
    const reviewStep = cloneStepFromCatalog("MT-16", [customStep]);
    render(
      <MeetingReviewPanel
        template={{ steps: [customStep, reviewStep] }}
        values={{
          enable_sponsor: false,
          sponsor_tier: 0,
          hidden_descendant_note: "Stale hidden leak",
          sponsor_user: "USR-42",
        }}
        bmsUsers={[
          {
            id: "USR-42",
            name: "Ayesha Rahman",
            designation: "Company Secretary",
            email: "ayesha@convay.example",
            role: "admin",
            circle: "HQ",
            zone: "HQ",
            employeeId: "EMP-42",
            shortName: "AR",
            status: "Active",
          },
        ]}
        onGoToStep={vi.fn()}
      />,
    );

    expect(screen.getByText(/Ayesha Rahman — Company Secretary/)).toBeInTheDocument();
    expect(screen.queryByText("Stale hidden leak")).not.toBeInTheDocument();
    expect(screen.queryByText(/Hidden Descendant Note is required/i)).not.toBeInTheDocument();
  });

  it("renders custom file fields enabled with validated 2 MiB max-5 upload rules", () => {
    const fileStep = cloneStepFromCatalog("MT-41", [], { title: "Document Request" });
    fileStep.sections[0].fields = [
      {
        id: "custom_doc",
        key: "custom_doc",
        label: "Supplemental Brief",
        uiType: "file",
        sqlType: "file",
        width: "full",
        required: true,
      },
    ];

    renderWithStore(
      <DynamicMeetingWizard
        open
        mode="create"
        definition={{ steps: [fileStep] }}
        onClose={vi.fn()}
        onSubmitMeeting={vi.fn().mockResolvedValue(true)}
      />,
    );

    expect(
      screen.getByText(/max 5 files/i),
    ).toBeInTheDocument();
    const input = document.getElementById("custom_doc") as HTMLInputElement;
    expect(input).not.toBeDisabled();
  });
});
