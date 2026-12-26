import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { agendaDurationPayload } from "../app/components/agenda/agendaSchedulingFields";
import { AgendaItemContextPanel } from "../app/components/agenda/studio/AgendaItemContextPanel";
import { AgendaComposerWorkspace } from "../app/components/agenda/studio/AgendaComposerWorkspace";
import { AgendaThreeColumnBuilder } from "../app/components/agenda/studio/AgendaThreeColumnBuilder";
import {
  buildGovernanceBodySelectOptions,
  buildUserSelectOptions,
  isHostedRecipientEligibleClassification,
  LEGACY_UNLINKED_BODY_VALUE,
} from "../app/components/agenda/studio/agendaGovernanceOptions";
import { ScopedComposerStateManager } from "../app/components/agenda/studio/agendaComposerStore";
import { createDefaultStudioMetadata } from "../app/components/agenda/studio/agendaStudioTypes";
import { validateBuilderStage } from "../app/components/agenda/studio/agendaValidationAndReadiness";
import type { AgendaAiCapabilityStatus, AgendaAiTransport } from "../app/components/agenda/studio/agendaAiAdapter";
import type { AgendaSubmission } from "../app/data/boardMeetingData";
import type { BmsUser } from "../app/data/bmsUsers";

const DUPLICATE_USERS = [
  {
    id: "u-alex-1",
    name: "Alex",
    employee_id: "EMP-101",
    designation: "Company Secretary",
    role: "admin",
    email: "alex1@internal.example",
  },
  {
    id: "u-alex-2",
    name: "Alex",
    employee_id: "EMP-202",
    designation: "Finance Director",
    role: "board_member",
    email: "alex2@internal.example",
  },
] as unknown as BmsUser[];

const DUPLICATE_BODIES = [
  { id: "body-board-1", name: "Board" },
  { id: "body-board-2", name: "Board" },
];

function makeRoot(overrides: Record<string, unknown> = {}): AgendaSubmission {
  return {
    id: "AGD-R04-1",
    agenda_id: "AGD-R04-1",
    agenda_title: "Rev04 Governance Test Agenda",
    agenda_reference: "AGD-R04-1",
    committee: "Board",
    governance_body_id: "body-board-1",
    meeting_type: "Board Meeting",
    agenda_category: "Governance",
    submitting_division: "Corporate Secretariat",
    submitted_by: "Alex",
    owner_user_id: "u-alex-1",
    presenter_user_id: "u-alex-1",
    purpose: "For Discussion",
    priority: "Normal",
    confidentiality: "Internal",
    voting_required: "No",
    estimated_duration: "30 min",
    approval_status: "Draft",
    description: "<p>Valid agenda description content for testing.</p>",
    created_at: "2026-12-21T08:00:00.000Z",
    updated_at: "2026-12-21T09:00:00.000Z",
    ...overrides,
  } as unknown as AgendaSubmission;
}

describe("Rev04 Governance & AI closure acceptance", () => {
  it("disambiguates duplicate user names by stable ID and non-PII org metadata and flags unavailable users", () => {
    const res = buildUserSelectOptions(DUPLICATE_USERS, "u-inactive-99", "— Select User —", "en");
    expect(res.isCurrentUnavailable).toBe(true);
    const alex1 = res.options.find((o) => o.value === "u-alex-1");
    const alex2 = res.options.find((o) => o.value === "u-alex-2");
    expect(alex1?.label).toContain("EMP-101");
    expect(alex1?.label).toContain("Company Secretary");
    expect(alex1?.label).not.toContain("@");
    expect(alex2?.label).toContain("EMP-202");
    expect(alex2?.label).toContain("Finance Director");
    const inactive = res.options.find((o) => o.value === "u-inactive-99");
    expect(inactive?.disabled).toBe(true);
    expect(inactive?.label).toMatch(/unavailable|inactive/i);
  });

  it("preserves duplicate governance body labels distinctly and flags stale IDs and legacy unlinked labels", () => {
    const dup = buildGovernanceBodySelectOptions(
      DUPLICATE_BODIES,
      "body-board-2",
      "Board",
      "— Select Governance Body —",
      "en",
    );
    expect(dup.status).toBe("valid");
    expect(dup.selectedValue).toBe("body-board-2");
    expect(dup.options.filter((o) => o.value.startsWith("body-board-"))).toHaveLength(2);

    const stale = buildGovernanceBodySelectOptions(
      DUPLICATE_BODIES,
      "body-removed",
      "Old Committee",
      "— Select Governance Body —",
      "en",
    );
    expect(stale.status).toBe("stale_id");
    expect(stale.selectedValue).toBe("body-removed");

    const legacy = buildGovernanceBodySelectOptions(
      DUPLICATE_BODIES,
      "",
      "Board",
      "— Select Governance Body —",
      "en",
    );
    expect(legacy.status).toBe("legacy_unlinked");
    expect(legacy.selectedValue).toBe(LEGACY_UNLINKED_BODY_VALUE);
  });

  it("blocks missing/inactive, ambiguous, and unlinked legacy governance body labels during validation while keeping optional empty root valid", () => {
    const optionalEmpty = validateBuilderStage({
      root: makeRoot({ governance_body_id: "", committee: "" }),
      activeChildren: [],
      businessVersion: 1,
      docLinks: [],
      documents: [],
      governanceBodies: [{ id: "body-1", name: "Board" }],
    });
    expect(optionalEmpty.issues.some((i) => i.fieldKey === "committee")).toBe(false);

    const missing = validateBuilderStage({
      root: makeRoot({ governance_body_id: "", committee: "Retired Committee" }),
      activeChildren: [],
      businessVersion: 1,
      docLinks: [],
      documents: [],
      governanceBodies: [{ id: "body-1", name: "Board" }],
    });
    expect(missing.valid).toBe(false);
    expect(missing.issues.some((i) => i.fieldKey === "committee" && /missing|no longer active/i.test(i.reason))).toBe(true);

    const ambiguous = validateBuilderStage({
      root: makeRoot({ governance_body_id: "", committee: "Board" }),
      activeChildren: [],
      businessVersion: 1,
      docLinks: [],
      documents: [],
      governanceBodies: DUPLICATE_BODIES,
    });
    expect(ambiguous.valid).toBe(false);
    expect(ambiguous.issues.some((i) => i.fieldKey === "committee" && /multiple/i.test(i.reason))).toBe(true);

    const unlinkedSingle = validateBuilderStage({
      root: makeRoot({ governance_body_id: "", committee: "Board" }),
      activeChildren: [],
      businessVersion: 1,
      docLinks: [],
      documents: [],
      governanceBodies: [{ id: "body-1", name: "Board" }],
    });
    expect(unlinkedSingle.valid).toBe(false);
    expect(unlinkedSingle.issues.some((i) => i.fieldKey === "committee" && /stable ID/i.test(i.reason))).toBe(true);

    const validLinked = validateBuilderStage({
      root: makeRoot({ governance_body_id: "body-1", committee: "Board" }),
      activeChildren: [],
      businessVersion: 1,
      docLinks: [],
      documents: [],
      governanceBodies: [{ id: "body-1", name: "Board" }],
    });
    expect(validLinked.issues.some((i) => i.fieldKey === "committee")).toBe(false);
  });

  it("never serializes invalid duration text into NaN min or fractional/out-of-range strings", () => {
    for (const bad of ["abc", "0", "-5", "1.5", "481", "30 minutes"]) {
      expect(agendaDurationPayload(bad)).toBe("");
    }
    expect(agendaDurationPayload("")).toBe("");
    expect(agendaDurationPayload("1")).toBe("1 min");
    expect(agendaDurationPayload("480")).toBe("480 min");
  });

  it("keeps duplicate person/body selections by stable ID, rejects invalid duration without corrupting pending patch, and surfaces classification notice in inline AgendaItemContextPanel", async () => {
    const composerManager = new ScopedComposerStateManager();
    const onSaveItemFields = vi.fn().mockResolvedValue(true);
    const root = makeRoot({ confidentiality: "Confidential" });

    render(
      <AgendaItemContextPanel
        agendaId={root.id}
        businessVersion={1}
        selectedItem={root}
        selectedSerial="1"
        isRootSelected
        editable
        locale="en"
        activeUsers={DUPLICATE_USERS}
        governanceBodyOptions={["Board"]}
        governanceBodies={DUPLICATE_BODIES}
        itemLinks={[]}
        documents={[]}
        versions={[]}
        saving={false}
        docBusy={false}
        composerManager={composerManager}
        composerScope={{ userId: "u-alex-1", tenantId: "t-1" }}
        onSaveItemFields={onSaveItemFields}
        onUploadDocument={vi.fn()}
        onToggleDocumentLink={vi.fn()}
        onUnlinkDocument={vi.fn()}
        onPreviewDocument={vi.fn()}
      />,
    );

    expect(isHostedRecipientEligibleClassification("Confidential")).toBe(false);
    expect(isHostedRecipientEligibleClassification("Strictly Confidential")).toBe(false);
    expect(isHostedRecipientEligibleClassification("Restricted")).toBe(false);
    expect(isHostedRecipientEligibleClassification("Public")).toBe(true);
    expect(isHostedRecipientEligibleClassification("Internal")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Item details" }));
    expect(screen.getByTestId("panel-classification-eligibility-warning")).toBeTruthy();

    const bodySelect = document.querySelector<HTMLSelectElement>('[data-field-key="committee"]')!;
    fireEvent.change(bodySelect, { target: { value: "body-board-2" } });

    const ownerSelect = document.querySelector<HTMLSelectElement>('[data-field-key="owner_user_id"]')!;
    fireEvent.change(ownerSelect, { target: { value: "u-alex-2" } });

    const divInput = document.querySelector<HTMLInputElement>('[data-field-key="submitting_division"]')!;
    fireEvent.change(divInput, { target: { value: "Strategy Division" } });

    const durInput = document.querySelector<HTMLInputElement>('[data-field-key="duration_mins"]')!;
    fireEvent.change(durInput, { target: { value: "abc" } });

    expect(durInput.value).toBe("abc");
    expect(screen.getByText(/1 to 480 minutes/i)).toBeTruthy();
    const queued = composerManager.getPendingMetaPatch(root.id, 1, root.id, { userId: "u-alex-1", tenantId: "t-1" });
    expect(queued?.estimated_duration).toBeUndefined();
    expect(queued?.submitting_division).toBe("Strategy Division");
    expect(queued?.governance_body_id).toBe("body-board-2");
    expect(queued?.owner_user_id).toBe("u-alex-2");

    fireEvent.click(screen.getByRole("button", { name: "Save Item Metadata" }));
    expect(onSaveItemFields).not.toHaveBeenCalled();

    fireEvent.change(durInput, { target: { value: "45" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Item Metadata" }));
    await waitFor(() =>
      expect(onSaveItemFields).toHaveBeenCalledWith(
        root.id,
        expect.objectContaining({
          governance_body_id: "body-board-2",
          committee: "Board",
          owner_user_id: "u-alex-2",
          submitting_division: "Strategy Division",
          estimated_duration: "45 min",
        }),
      ),
    );
  });

  it("blocks fractional invalid duration queuing in AgendaItemContextPanel", () => {
    const composerManager = new ScopedComposerStateManager();
    const onSaveItemFields = vi.fn().mockResolvedValue(true);
    const root = makeRoot({ confidentiality: "Restricted" });

    render(
      <AgendaItemContextPanel
        agendaId={root.id}
        businessVersion={1}
        selectedItem={root}
        selectedSerial="1"
        isRootSelected
        editable
        locale="en"
        activeUsers={DUPLICATE_USERS}
        governanceBodyOptions={["Board"]}
        governanceBodies={DUPLICATE_BODIES}
        itemLinks={[]}
        documents={[]}
        versions={[]}
        saving={false}
        docBusy={false}
        composerManager={composerManager}
        composerScope={{ userId: "u-alex-1", tenantId: "t-1" }}
        onSaveItemFields={onSaveItemFields}
        onUploadDocument={vi.fn()}
        onToggleDocumentLink={vi.fn()}
        onUnlinkDocument={vi.fn()}
        onPreviewDocument={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Item details" }));
    expect(screen.getByTestId("panel-classification-eligibility-warning")).toBeTruthy();

    const durInput = document.querySelector<HTMLInputElement>('[data-field-key="duration_mins"]')!;
    fireEvent.change(durInput, { target: { value: "1.5" } });
    const queued = composerManager.getPendingMetaPatch(root.id, 1, root.id, { userId: "u-alex-1", tenantId: "t-1" });
    expect(queued?.estimated_duration).toBeUndefined();

    fireEvent.click(screen.getByRole("button", { name: "Save Item Metadata" }));
    expect(onSaveItemFields).not.toHaveBeenCalled();
  });

  it("refuses to silently fall back to another AI model when the user-selected model is revoked", async () => {
    const composerManager = new ScopedComposerStateManager();
    let currentCap: AgendaAiCapabilityStatus = {
      available: true,
      models: [
        { provider: "gemini", model: "gemini-2.5-flash", label: "Gemini Flash", isDefault: true },
        { provider: "openai", model: "gpt-4.1-mini", label: "GPT Mini" },
      ],
      attachmentAnalysisEnabled: false,
      allowedActions: ["draft_description", "summarize", "ask"],
      allowedContextScopes: ["current_item", "full_agenda"],
    };
    const generate = vi.fn().mockResolvedValue({
      requestId: "r-1",
      provider: "gemini",
      model: "gemini-2.5-flash",
      text: "Draft output",
      html: "<p>Draft output</p>",
    });
    const transport: AgendaAiTransport = {
      getCapabilities: vi.fn().mockImplementation(async () => currentCap),
      generate,
    };

    const root = makeRoot({ confidentiality: "Internal" });
    const { rerender } = render(
      <AgendaComposerWorkspace
        agendaId={root.id}
        businessVersion={1}
        selectedItem={root}
        authoritativeRevision="12"
        selectedSerial="1"
        isRootSelected={false}
        editable
        locale="en"
        allOutlineText="ROOT: Rev04 Governance Test Agenda"
        activeUsers={DUPLICATE_USERS}
        governanceBodyOptions={["Board"]}
        governanceBodies={DUPLICATE_BODIES}
        docLinks={[]}
        documents={[]}
        versions={[]}
        saving={false}
        docBusy={false}
        composerScope={{ userId: "u-alex-1", tenantId: "t-1" }}
        capabilityScopeKey="scope-v1"
        composerManager={composerManager}
        aiTransport={transport}
        onDirtyChange={vi.fn()}
        onSaveItemFields={vi.fn().mockResolvedValue(true)}
        onSaveDescription={vi.fn().mockResolvedValue(true)}
        onUploadDocument={vi.fn()}
        onToggleDocumentLink={vi.fn()}
        onUnlinkDocument={vi.fn()}
        onPreviewDocument={vi.fn()}
      />,
    );

    await waitFor(() => expect(screen.getByTestId("ai-settings-toggle")).toBeTruthy());
    fireEvent.click(screen.getByTestId("ai-settings-toggle"));
    fireEvent.change(screen.getByLabelText("AI model"), { target: { value: "openai:gpt-4.1-mini" } });

    currentCap = {
      ...currentCap,
      models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini Flash", isDefault: true }],
    };
    rerender(
      <AgendaComposerWorkspace
        agendaId={root.id}
        businessVersion={1}
        selectedItem={root}
        authoritativeRevision="12"
        selectedSerial="1"
        isRootSelected={false}
        editable
        locale="en"
        allOutlineText="ROOT: Rev04 Governance Test Agenda"
        activeUsers={DUPLICATE_USERS}
        governanceBodyOptions={["Board"]}
        governanceBodies={DUPLICATE_BODIES}
        docLinks={[]}
        documents={[]}
        versions={[]}
        saving={false}
        docBusy={false}
        composerScope={{ userId: "u-alex-1", tenantId: "t-1" }}
        capabilityScopeKey="scope-v2"
        composerManager={composerManager}
        aiTransport={transport}
        onDirtyChange={vi.fn()}
        onSaveItemFields={vi.fn().mockResolvedValue(true)}
        onSaveDescription={vi.fn().mockResolvedValue(true)}
        onUploadDocument={vi.fn()}
        onToggleDocumentLink={vi.fn()}
        onUnlinkDocument={vi.fn()}
        onPreviewDocument={vi.fn()}
      />,
    );

    await waitFor(() => expect(screen.getByTestId("ai-model-unavailable-notice")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Summarize" }));
    expect(generate).not.toHaveBeenCalled();
  });

  it("blocks full_agenda AI context when root and active item are Internal but a sibling item is Confidential", async () => {
    const composerManager = new ScopedComposerStateManager();
    const generate = vi.fn();
    const transport: AgendaAiTransport = {
      getCapabilities: vi.fn().mockResolvedValue({
        available: true,
        models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini Flash", isDefault: true }],
        attachmentAnalysisEnabled: false,
        allowedActions: ["draft_description", "summarize", "ask"],
        allowedContextScopes: ["current_item", "full_agenda"],
      }),
      generate,
    };

    const root = makeRoot({ confidentiality: "Internal" });
    const internalChild = makeRoot({
      id: "AGD-R04-CHILD-1",
      agenda_id: "AGD-R04-CHILD-1",
      parent_agenda_id: root.id,
      agenda_title: "General Operations",
      confidentiality: "Internal",
      estimated_duration: "15 min",
    });
    const confidentialChild = makeRoot({
      id: "AGD-R04-CHILD-2",
      agenda_id: "AGD-R04-CHILD-2",
      parent_agenda_id: root.id,
      agenda_title: "Executive Compensation",
      confidentiality: "Confidential",
      estimated_duration: "15 min",
    });
    const meta = createDefaultStudioMetadata({ business_version: 1, studio_managed: true });

    render(
      <AgendaThreeColumnBuilder
        root={root}
        childItems={[internalChild, confidentialChild]}
        studioMeta={meta}
        docLinks={[]}
        documents={[]}
        versions={[]}
        activeUsers={DUPLICATE_USERS}
        governanceBodyOptions={["Board"]}
        governanceBodies={DUPLICATE_BODIES}
        locale="en"
        selectedItemId={internalChild.id}
        saving={false}
        docBusy={false}
        saveStatusText="Saved"
        composerScope={{ userId: "u-alex-1", tenantId: "t-1" }}
        composerManager={composerManager}
        getItemRevision={() => "10"}
        aiTransport={transport}
        resolveUserName={(id) => id}
        onSelectItem={vi.fn()}
        onBackToSetup={vi.fn()}
        onBackToRegister={vi.fn()}
        onSaveDraft={vi.fn()}
        onGoToTemplates={vi.fn()}
        onAddItem={vi.fn().mockResolvedValue(true)}
        onRenameItem={vi.fn()}
        onDuplicateItem={vi.fn()}
        onMoveDrop={vi.fn()}
        onMoveDirection={vi.fn()}
        onMoveToParent={vi.fn()}
        onRequestRemoveItem={vi.fn()}
        onSaveItemFields={vi.fn().mockResolvedValue(true)}
        onSaveDescription={vi.fn().mockResolvedValue(true)}
        onUploadDocument={vi.fn()}
        onToggleDocumentLink={vi.fn()}
        onUnlinkDocument={vi.fn()}
        onPreviewDocument={vi.fn()}
        onDirtyChange={vi.fn()}
      />,
    );

    await waitFor(() => expect(screen.getByTestId("ai-settings-toggle")).toBeTruthy());
    fireEvent.click(screen.getByTestId("ai-settings-toggle"));
    await waitFor(() => expect(screen.getByTestId("ai-full-agenda-blocked-notice")).toBeTruthy());

    const scopeSelect = screen.getByLabelText("AI context scope") as HTMLSelectElement;
    const fullAgendaOption = Array.from(scopeSelect.options).find((o) => o.value === "full_agenda");
    expect(fullAgendaOption?.disabled).toBe(true);
    expect(screen.queryByTestId("ai-context-consent-confirm")).toBeNull();
    expect(generate).not.toHaveBeenCalled();
  });

  it("blocks active full_agenda scope without falling back when fullAgendaAiEligible becomes false", async () => {
    const composerManager = new ScopedComposerStateManager();
    const generate = vi.fn();
    const transport: AgendaAiTransport = {
      getCapabilities: vi.fn().mockResolvedValue({
        available: true,
        models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini Flash", isDefault: true }],
        attachmentAnalysisEnabled: false,
        allowedActions: ["draft_description", "summarize", "ask"],
        allowedContextScopes: ["current_item", "full_agenda"],
      }),
      generate,
    };

    const item = makeRoot({ id: "AGD-R04-CHILD-LIVE", agenda_id: "AGD-R04-CHILD-LIVE", confidentiality: "Internal" });
    const baseProps = {
      agendaId: "AGD-R04-1",
      businessVersion: 1,
      selectedItem: item,
      authoritativeRevision: "12",
      selectedSerial: "1",
      isRootSelected: false,
      editable: true,
      locale: "en" as const,
      allOutlineText: "1: Budget",
      rootConfidentiality: "Internal",
      activeUsers: DUPLICATE_USERS,
      governanceBodyOptions: ["Board"],
      governanceBodies: DUPLICATE_BODIES,
      docLinks: [],
      documents: [],
      versions: [],
      saving: false,
      docBusy: false,
      composerScope: { userId: "u-alex-1", tenantId: "t-1" },
      composerManager,
      aiTransport: transport,
      onDirtyChange: vi.fn(),
      onSaveItemFields: vi.fn().mockResolvedValue(true),
      onSaveDescription: vi.fn().mockResolvedValue(true),
      onUploadDocument: vi.fn(),
      onToggleDocumentLink: vi.fn(),
      onUnlinkDocument: vi.fn(),
      onPreviewDocument: vi.fn(),
    };

    const { rerender } = render(<AgendaComposerWorkspace {...baseProps} fullAgendaAiEligible />);
    await waitFor(() => expect(screen.getByTestId("ai-settings-toggle")).toBeTruthy());
    fireEvent.click(screen.getByTestId("ai-settings-toggle"));
    fireEvent.change(screen.getByLabelText("AI context scope"), { target: { value: "full_agenda" } });

    rerender(<AgendaComposerWorkspace {...baseProps} fullAgendaAiEligible={false} />);
    await waitFor(() => expect(screen.getByTestId("ai-full-agenda-blocked-notice")).toBeTruthy());
    expect(screen.queryByTestId("ai-context-consent-confirm")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Summarize" }));
    expect(generate).not.toHaveBeenCalled();
  });

  it("refuses to silently fall back when user-selected AI scope is revoked on capability refresh", async () => {
    const composerManager = new ScopedComposerStateManager();
    let currentCap: AgendaAiCapabilityStatus = {
      available: true,
      models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini Flash", isDefault: true }],
      attachmentAnalysisEnabled: false,
      allowedActions: ["draft_description", "summarize", "ask"],
      allowedContextScopes: ["current_item", "full_agenda"],
    };
    const generate = vi.fn();
    const transport: AgendaAiTransport = {
      getCapabilities: vi.fn().mockImplementation(async () => currentCap),
      generate,
    };
    const root = makeRoot({ confidentiality: "Internal" });
    const { rerender } = render(
      <AgendaComposerWorkspace
        agendaId={root.id}
        businessVersion={1}
        selectedItem={root}
        authoritativeRevision="12"
        selectedSerial="1"
        isRootSelected={false}
        editable
        locale="en"
        allOutlineText="ROOT: Rev04 Governance Test Agenda"
        activeUsers={DUPLICATE_USERS}
        governanceBodyOptions={["Board"]}
        governanceBodies={DUPLICATE_BODIES}
        docLinks={[]}
        documents={[]}
        versions={[]}
        saving={false}
        docBusy={false}
        composerScope={{ userId: "u-alex-1", tenantId: "t-1" }}
        capabilityScopeKey="scope-a"
        composerManager={composerManager}
        aiTransport={transport}
        onDirtyChange={vi.fn()}
        onSaveItemFields={vi.fn().mockResolvedValue(true)}
        onSaveDescription={vi.fn().mockResolvedValue(true)}
        onUploadDocument={vi.fn()}
        onToggleDocumentLink={vi.fn()}
        onUnlinkDocument={vi.fn()}
        onPreviewDocument={vi.fn()}
      />,
    );

    await waitFor(() => expect(screen.getByTestId("ai-settings-toggle")).toBeTruthy());
    fireEvent.click(screen.getByTestId("ai-settings-toggle"));
    fireEvent.change(screen.getByLabelText("AI context scope"), { target: { value: "full_agenda" } });

    currentCap = {
      ...currentCap,
      allowedContextScopes: ["current_item"],
    };
    rerender(
      <AgendaComposerWorkspace
        agendaId={root.id}
        businessVersion={1}
        selectedItem={root}
        authoritativeRevision="12"
        selectedSerial="1"
        isRootSelected={false}
        editable
        locale="en"
        allOutlineText="ROOT: Rev04 Governance Test Agenda"
        activeUsers={DUPLICATE_USERS}
        governanceBodyOptions={["Board"]}
        governanceBodies={DUPLICATE_BODIES}
        docLinks={[]}
        documents={[]}
        versions={[]}
        saving={false}
        docBusy={false}
        composerScope={{ userId: "u-alex-1", tenantId: "t-1" }}
        capabilityScopeKey="scope-b"
        composerManager={composerManager}
        aiTransport={transport}
        onDirtyChange={vi.fn()}
        onSaveItemFields={vi.fn().mockResolvedValue(true)}
        onSaveDescription={vi.fn().mockResolvedValue(true)}
        onUploadDocument={vi.fn()}
        onToggleDocumentLink={vi.fn()}
        onUnlinkDocument={vi.fn()}
        onPreviewDocument={vi.fn()}
      />,
    );

    await waitFor(() => expect(screen.getByTestId("ai-scope-unavailable-notice")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Summarize" }));
    expect(generate).not.toHaveBeenCalled();
  });
});
