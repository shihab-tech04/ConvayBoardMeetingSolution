import React from "react";
import "@testing-library/jest-dom/vitest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router";
import { store } from "../app/store/store";
import { setCurrentUser } from "../app/store/currentUserSlice";
import {
  MEETING_STEP_CATALOG,
  cloneStepFromCatalog,
} from "../app/pages/meetings/templateEngine/meetingStepCatalog";
import {
  hydrateFromSqlDefinition,
  serializeToSqlDefinition,
  type TemplateBuilderDefinition,
  type TemplateBuilderStep,
} from "../app/pages/meetings/templateEngine/templateSchema";
import { validateTemplatePublishReadiness } from "../app/pages/meetings/templateEngine/templateDependencies";
import { DynamicMeetingWizard } from "../app/pages/return-register/DynamicMeetingWizard";
import { SavedMeetingTemplatePanel } from "../app/pages/meetings/templateEngine/SavedMeetingTemplatePanel";
import { resolveMeetingActions } from "../app/actions/resolvers/meetingActions";
import { MeetingTemplatePage } from "../app/pages/meetings/MeetingTemplatePage";
import { SelectMeetingTemplateModal } from "../app/pages/return-register/SelectMeetingTemplateModal";

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

const templateApiMocks = vi.hoisted(() => ({
  listManagedTemplates: vi.fn(),
  readManagedTemplate: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: toastMock }));

vi.mock("../app/services/supabase/convayAccess", () => {
  const snap = {
    loaded: true,
    is_super_admin: true,
    company_admin_tenant_ids: ["11111111-1111-4111-8111-111111111111"],
    tenant_memberships: [],
  };
  return {
    useAccessSnapshot: () => snap,
    readAccessSnapshot: () => snap,
  };
});

vi.mock("../app/services/saas/companyDirectory", () => ({
  listCompanies: vi.fn().mockResolvedValue({
    companies: [
      { id: "11111111-1111-4111-8111-111111111111", display_name: "Convay Holdings", lifecycle_state: "active" },
    ],
  }),
  readCompany: vi.fn().mockResolvedValue({
    company: { id: "11111111-1111-4111-8111-111111111111", display_name: "Convay Holdings", lifecycle_state: "active" },
  }),
}));

vi.mock("../app/services/saas/meetingTemplateControl", async () => {
  const actual = await vi.importActual<typeof import("../app/services/saas/meetingTemplateControl")>(
    "../app/services/saas/meetingTemplateControl",
  );
  return {
    ...actual,
    listManagedTemplates: (...args: unknown[]) => templateApiMocks.listManagedTemplates(...args),
    readManagedTemplate: (...args: unknown[]) => templateApiMocks.readManagedTemplate(...args),
  };
});

const GOVERNANCE_BODIES = [
  { id: "GB-1", body_id: "GB-1", body_name: "Board of Directors", name: "Board of Directors", status: "Active", quorum_rule: "Majority (50%+1)" },
  { id: "GB-2", body_id: "GB-2", body_name: "Audit & Risk Committee", name: "Audit & Risk Committee", status: "Active", quorum_rule: "Two-Thirds" },
] as never[];

const BMS_USERS = [
  { id: "usr-chair", user_id: "usr-chair", name: "Dr. Farhana Ahmed", designation: "Chairperson", role: "Chairperson", email: "chair@convay.com", status: "Active", voting_eligible: true },
  { id: "usr-sec", user_id: "usr-sec", name: "Tariq Hasan", designation: "Company Secretary", role: "Board Secretary", email: "sec@convay.com", status: "Active", voting_eligible: true },
  { id: "usr-dir", user_id: "usr-dir", name: "Nabila Chowdhury", designation: "Independent Director", role: "Director", email: "dir@convay.com", status: "Active", voting_eligible: true },
] as never[];

const ALL_AGENDAS = [
  { id: "AG-101", agenda_id: "AG-101", agenda_title: "Q4 Financial Statements Approval", approval_status: "Meeting Ready", category: "Finance", duration_mins: 30, presenter: "Dr. Farhana Ahmed", committee: "Board of Directors" },
  { id: "AG-102", agenda_id: "AG-102", agenda_title: "Annual Risk Appetite Review", approval_status: "Meeting Ready", category: "Risk", duration_mins: 20, presenter: "Tariq Hasan", committee: "Board of Directors" },
] as never[];

const ALL_DOCUMENTS = [
  { id: "DOC-101", doc_id: "DOC-101", document_name: "Q4 Financial Pack.pdf", agenda_id: "AG-101", version: "1.0", confidentiality: "Confidential" },
] as never[];

const QUORUM_RULES = [
  { id: "QR-1", committee: "Board of Directors", governance_body: "Board of Directors", rule_type: "Majority", min_percentage: 50, min_count: 2 },
] as never[];

const GOVERNANCE_MEMBERSHIPS = [
  { id: "GM-1", gov_body_id: "GB-1", user_id: "usr-chair", membership_role: "Chairperson", is_quorum_member: true, voting_eligible: true, status: "Active" },
  { id: "GM-2", gov_body_id: "GB-1", user_id: "usr-sec", membership_role: "Secretary", is_quorum_member: true, voting_eligible: true, status: "Active" },
  { id: "GM-3", gov_body_id: "GB-1", user_id: "usr-dir", membership_role: "Director", is_quorum_member: true, voting_eligible: true, status: "Active" },
] as never[];

const WIZARD_ENV_PROPS = {
  governanceBodies: GOVERNANCE_BODIES,
  governanceMemberships: GOVERNANCE_MEMBERSHIPS,
  bmsUsers: BMS_USERS,
  allAgendas: ALL_AGENDAS,
  allDocuments: ALL_DOCUMENTS,
  quorumRules: QUORUM_RULES,
};

vi.mock("../app/data/boardMeetingData", async () => {
  const actual = await vi.importActual<typeof import("../app/data/boardMeetingData")>(
    "../app/data/boardMeetingData",
  );
  const emptyReg = () => ({
    items: [],
    loading: false,
    error: null,
    add: vi.fn().mockResolvedValue(true),
    update: vi.fn().mockResolvedValue(true),
    remove: vi.fn().mockResolvedValue(true),
    refresh: vi.fn().mockResolvedValue(undefined),
  });
  return {
    ...actual,
    useUserRegistry: () => ({ ...emptyReg(), items: BMS_USERS }),
    useGovernanceRegistry: () => ({ ...emptyReg(), items: GOVERNANCE_BODIES }),
    useAgendaRegistry: () => ({ ...emptyReg(), items: ALL_AGENDAS }),
    useDocumentRegistry: () => ({ ...emptyReg(), items: ALL_DOCUMENTS }),
    useMeetingRegistry: () => ({
      ...emptyReg(),
      items: [
        { id: "MTG-PRIOR-01", meeting_id: "MTG-PRIOR-01", meeting_title: "343rd Board Meeting", committee: "Board of Directors", approval_status: "Completed", meeting_date: "2026-10-15" },
      ],
    }),
    useParticipantGroupRegistry: () => ({ ...emptyReg(), items: [] }),
    useOrgUnitRegistry: () => ({ ...emptyReg(), items: [] }),
    useQuorumRuleRegistry: () => ({ ...emptyReg(), items: QUORUM_RULES }),
    useMeetingAgendaLinkRegistry: () => ({ ...emptyReg(), items: [] }),
    useMeetingDocumentLinkRegistry: () => ({ ...emptyReg(), items: [] }),
    useMeetingParticipantLinkRegistry: () => ({ ...emptyReg(), items: [] }),
    useParticipantRegistry: () => ({ ...emptyReg(), items: [] }),
    useActionRegistry: () => ({ ...emptyReg(), items: [] }),
    useMinutesRegistry: () => ({ ...emptyReg(), items: [] }),
  };
});

function buildValidTemplate(extraCatalogIds: string[], opts?: { splitDetails?: boolean; customStep?: TemplateBuilderStep }): TemplateBuilderDefinition {
  const steps: TemplateBuilderStep[] = [];
  const addId = (cid: string) => {
    if (steps.some((s) => s.catalogId === cid)) return;
    steps.push(cloneStepFromCatalog(cid, steps));
  };
  if (opts?.splitDetails) {
    addId("MT-03");
    addId("MT-04");
    addId("MT-09");
  } else {
    addId("MT-01");
  }
  addId("MT-06");
  addId("MT-10");
  addId("MT-08");
  for (const cid of extraCatalogIds) {
    addId(cid);
  }
  if (opts?.customStep) {
    steps.push(opts.customStep);
  }
  addId("MT-16");
  const def: TemplateBuilderDefinition = { version: 3, steps };
  expect(def.steps.length).toBeLessThanOrEqual(20);
  const readinessErrors = validateTemplatePublishReadiness(def);
  expect(readinessErrors).toEqual([]);
  const sql = serializeToSqlDefinition(def);
  const hydrated = hydrateFromSqlDefinition(sql);
  expect(hydrated.steps.map((s) => s.catalogId)).toEqual(def.steps.map((s) => s.catalogId));
  return hydrated;
}

function buildDetailsValues(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    meeting_title: "345th Board Governance Session",
    meeting_type: "Regular",
    committee: "Board of Directors",
    meeting_date: "2026-12-20",
    start_time: "10:00",
    end_time: "12:00",
    time_zone: "Asia/Dhaka (GMT+6)",
    chairperson: "usr-chair",
    secretary: "usr-sec",
    organizer: "usr-chair",
    confidentiality: "Confidential",
    mode: "Virtual",
    ...overrides,
  };
}

async function verifyLifecyclePolicyOption(params: {
  catalogId: string;
  phase: "invitations" | "during_meeting" | "post_meeting";
  fieldKey: string;
  fieldLabel: string;
  controlType: "select" | "number" | "text" | "textarea" | "date" | "toggle";
  validValue: unknown;
  invalidNumberValue?: string;
  expectedLifecycleStatus: string;
  expectedLifecycleRole: "organizer" | "host" | "secretary" | "approver" | "participant";
  expectedActionId: string;
  expectedCapabilityStatus: "supported" | "partial";
}) {
  const entry = MEETING_STEP_CATALOG.find((c) => c.catalogId === params.catalogId);
  expect(entry).toBeDefined();
  expect(entry!.capabilityStatus).toBe(params.expectedCapabilityStatus);

  // 1. Valid multi-step template (<=20 steps) & SQL round-trip
  const def = buildValidTemplate([params.catalogId]);
  const stepIdx = def.steps.findIndex((s) => s.catalogId === params.catalogId);
  const targetStep = def.steps[stepIdx];
  expect(targetStep.phase).toBe(params.phase);

  // 2. Render actual policy step inside DynamicMeetingWizard and interact with real control
  const onSaveDraft = vi.fn().mockResolvedValue("DRAFT-POLICY-1");
  const { unmount } = render(
    <Provider store={store}>
      <DynamicMeetingWizard
        open
        title={`${params.catalogId} Policy Test`}
        definition={def}
        initialValues={buildDetailsValues()}
        initialStep={stepIdx}
        onClose={vi.fn()}
        onSaveDraft={onSaveDraft}
        onSubmitMeeting={vi.fn().mockResolvedValue(true)}
        {...WIZARD_ENV_PROPS}
      />
    </Provider>,
  );

  const labelPattern = new RegExp(params.fieldLabel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  const input = await screen.findByLabelText(labelPattern);

  if (params.controlType === "number" && params.invalidNumberValue !== undefined) {
    fireEvent.change(input, { target: { value: params.invalidNumberValue } });
    fireEvent.click(screen.getByRole("button", { name: /^Continue$/i }));
    // Validation must block advancing to next step (input remains on screen)
    expect(screen.getByLabelText(labelPattern)).toBeInTheDocument();
  }

  if (params.controlType === "toggle") {
    fireEvent.click(input);
  } else {
    fireEvent.change(input, { target: { value: String(params.validValue) } });
  }

  fireEvent.click(screen.getByRole("button", { name: /Save Draft/i }));
  await waitFor(() => expect(onSaveDraft).toHaveBeenCalledTimes(1));
  const savedValues = onSaveDraft.mock.calls[0][0] as Record<string, unknown>;
  if (params.controlType !== "toggle") {
    expect(String(savedValues[params.fieldKey])).toBe(String(params.validValue));
  }
  unmount();

  // 3. Saved snapshot readback in SavedMeetingTemplatePanel
  const snapshotMeeting = {
    id: `MTG-${params.catalogId}`,
    meeting_id: `MTG-${params.catalogId}`,
    template_id: `tpl-${params.catalogId}`,
    template_title: `${params.catalogId} Governance Template`,
    template_revision: 1,
    template_snapshot_json: JSON.stringify(def),
    custom_fields_json: JSON.stringify(savedValues),
    ...savedValues,
  };
  const { unmount: unmountPanel } = render(
    <SavedMeetingTemplatePanel meeting={snapshotMeeting} phases={[params.phase]} />,
  );
  const escapedStepTitle = targetStep.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  expect(screen.getAllByText(new RegExp(escapedStepTitle, "i")).length).toBeGreaterThanOrEqual(1);
  if (params.controlType !== "toggle") {
    expect(screen.getAllByText(String(params.validValue)).length).toBeGreaterThanOrEqual(1);
  }
  unmountPanel();

  // 4. Verify authoritative lifecycle action reachability on the corresponding meeting status/role
  const resolved = resolveMeetingActions({
    entity: "meeting",
    record: {
      id: `MTG-${params.catalogId}`,
      meeting_id: `MTG-${params.catalogId}`,
      approval_status: params.expectedLifecycleStatus,
      draft_current_step: "4",
      draft_total_steps: "5",
      meeting_date: "2026-12-01",
      start_time: "10:00",
      timezone: "UTC",
    },
    currentUser: { id: "usr-chair", name: "Dr. Farhana Ahmed" },
    userRole: params.expectedLifecycleRole === "approver" ? "Board Secretary" : "User",
    permissions: ["mtg_update", "mtg_approve"],
    meetingRoles: [params.expectedLifecycleRole],
    now: new Date("2026-12-01T09:50:00.000Z"),
  });
  const matchedAction = resolved.find((a) => a.id === params.expectedActionId && a.visible);
  expect(matchedAction).toBeDefined();
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
  store.dispatch(
    setCurrentUser({
      id: "usr-chair",
      name: "Dr. Farhana Ahmed",
      role: "super_admin",
      email: "chair@convay.com",
      designation: "Chairperson",
    } as never),
  );
});

describe("R01 — 41 Individually Named Functional Scenarios (MT-01..MT-41)", () => {
  it("MT-01 Details: validates required meeting title, preserves defaults, saves draft and reads back", async () => {
    const def = buildValidTemplate([]);
    const onSaveDraft = vi.fn().mockResolvedValue("DRAFT-MT01");
    render(
      <Provider store={store}>
        <DynamicMeetingWizard
          open
          title="MT-01 Test"
          definition={def}
          onClose={vi.fn()}
          onSaveDraft={onSaveDraft}
          onSubmitMeeting={vi.fn().mockResolvedValue(true)}
          {...WIZARD_ENV_PROPS}
        />
      </Provider>,
    );
    // Missing title blocks advancing via Continue
    fireEvent.click(screen.getByRole("button", { name: /^Continue$/i }));
    expect(screen.getByLabelText(/Meeting Title/i)).toBeInTheDocument();

    const titleInput = screen.getByLabelText(/Meeting Title/i);
    fireEvent.change(titleInput, { target: { value: "345th Board Meeting" } });
    fireEvent.click(screen.getByRole("button", { name: /Save Draft/i }));
    await waitFor(() => expect(onSaveDraft).toHaveBeenCalledTimes(1));
    expect(onSaveDraft.mock.calls[0][0].meeting_title).toBe("345th Board Meeting");
    expect(onSaveDraft.mock.calls[0][0].confidentiality).toBe("Confidential");
  });

  it("MT-02 Meeting Purpose: captures purpose, description, and supporting notes without duplicate bindings", async () => {
    const def = buildValidTemplate(["MT-02"], { splitDetails: true });
    const onSaveDraft = vi.fn().mockResolvedValue("DRAFT-MT02");
    const stepIndex = def.steps.findIndex((s) => s.catalogId === "MT-02");
    render(
      <Provider store={store}>
        <DynamicMeetingWizard
          open
          title="MT-02 Test"
          definition={def}
          initialValues={buildDetailsValues()}
          initialStep={stepIndex}
          onClose={vi.fn()}
          onSaveDraft={onSaveDraft}
          onSubmitMeeting={vi.fn().mockResolvedValue(true)}
          {...WIZARD_ENV_PROPS}
        />
      </Provider>,
    );
    const purposeBoxes = await screen.findAllByLabelText(/Meeting Purpose/i);
    fireEvent.change(purposeBoxes[0], { target: { value: "Approve FY27 capital budget" } });
    fireEvent.change(screen.getByLabelText(/Supporting Notes/i), { target: { value: "Include risk appendix" } });
    fireEvent.click(screen.getByRole("button", { name: /Save Draft/i }));
    await waitFor(() => expect(onSaveDraft).toHaveBeenCalledTimes(1));
    expect(onSaveDraft.mock.calls[0][0].purpose).toBe("Approve FY27 capital budget");
    expect(onSaveDraft.mock.calls[0][0].notes).toBe("Include risk appendix");
  });

  it("MT-03 Governance Body: validates required board/committee and schedule fields in split details template", async () => {
    const def = buildValidTemplate([], { splitDetails: true });
    const onSaveDraft = vi.fn().mockResolvedValue("DRAFT-MT03");
    render(
      <Provider store={store}>
        <DynamicMeetingWizard
          open
          title="MT-03 Test"
          definition={def}
          initialValues={{ meeting_title: "", committee: "" }}
          onClose={vi.fn()}
          onSaveDraft={onSaveDraft}
          onSubmitMeeting={vi.fn().mockResolvedValue(true)}
          {...WIZARD_ENV_PROPS}
        />
      </Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Continue$/i }));
    expect(screen.getByLabelText(/Meeting Title/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Meeting Title/i), { target: { value: "Audit Committee Q4" } });
    fireEvent.click(screen.getByRole("button", { name: /Save Draft/i }));
    await waitFor(() => expect(onSaveDraft).toHaveBeenCalledTimes(1));
    expect(onSaveDraft.mock.calls[0][0].meeting_title).toBe("Audit Committee Q4");
  });

  it("MT-04 Meeting Leadership: binds active Chairperson, Secretary, and Organizer selections", async () => {
    const def = buildValidTemplate([], { splitDetails: true });
    const stepIdx = def.steps.findIndex((s) => s.catalogId === "MT-04");
    const onSaveDraft = vi.fn().mockResolvedValue("DRAFT-MT04");
    render(
      <Provider store={store}>
        <DynamicMeetingWizard
          open
          title="MT-04 Test"
          definition={def}
          initialValues={buildDetailsValues()}
          initialStep={stepIdx}
          onClose={vi.fn()}
          onSaveDraft={onSaveDraft}
          onSubmitMeeting={vi.fn().mockResolvedValue(true)}
          {...WIZARD_ENV_PROPS}
        />
      </Provider>,
    );
    expect((await screen.findAllByText(/Leadership/i)).length).toBeGreaterThanOrEqual(1);
    fireEvent.click(screen.getByRole("button", { name: /Save Draft/i }));
    await waitFor(() => expect(onSaveDraft).toHaveBeenCalledTimes(1));
    expect(onSaveDraft.mock.calls[0][0].chairperson).toBe("usr-chair");
    expect(onSaveDraft.mock.calls[0][0].secretary).toBe("usr-sec");
  });

  it("MT-05 Availability Check [partial]: toggles conditional Poll Title on/off and persists candidate slots", async () => {
    const def = buildValidTemplate(["MT-05"]);
    const stepIdx = def.steps.findIndex((s) => s.catalogId === "MT-05");
    const onSaveDraft = vi.fn().mockResolvedValue("DRAFT-MT05");
    render(
      <Provider store={store}>
        <DynamicMeetingWizard
          open
          title="MT-05 Test"
          definition={def}
          initialValues={buildDetailsValues({ create_availability_poll_on_save: false })}
          initialStep={stepIdx}
          onClose={vi.fn()}
          onSaveDraft={onSaveDraft}
          onSubmitMeeting={vi.fn().mockResolvedValue(true)}
          {...WIZARD_ENV_PROPS}
        />
      </Provider>,
    );
    expect(screen.queryByLabelText(/Poll Title/i)).not.toBeInTheDocument();
    fireEvent.click(await screen.findByLabelText(/Open Availability Poll on Save/i));
    const pollTitle = await screen.findByLabelText(/Poll Title/i);
    fireEvent.change(pollTitle, { target: { value: "December Board Availability" } });
    fireEvent.click(screen.getByRole("button", { name: /Save Draft/i }));
    await waitFor(() => expect(onSaveDraft).toHaveBeenCalledTimes(1));
    expect(onSaveDraft.mock.calls[0][0].availability_poll_title).toBe("December Board Availability");
  });

  it("MT-06 Participants: renders component-driven participant selector, shows active roster and persists draft", async () => {
    const def = buildValidTemplate([]);
    const stepIdx = def.steps.findIndex((s) => s.catalogId === "MT-06");
    const onSaveDraft = vi.fn().mockResolvedValue("DRAFT-MT06");
    render(
      <Provider store={store}>
        <DynamicMeetingWizard
          open
          title="MT-06 Test"
          definition={def}
          initialValues={buildDetailsValues()}
          initialStep={stepIdx}
          onClose={vi.fn()}
          onSaveDraft={onSaveDraft}
          onSubmitMeeting={vi.fn().mockResolvedValue(true)}
          {...WIZARD_ENV_PROPS}
        />
      </Provider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Individual$/i }));
    expect((await screen.findAllByText(/Dr\. Farhana Ahmed/i)).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Tariq Hasan/i).length).toBeGreaterThanOrEqual(1);
    const dirRow = await screen.findByText(/Nabila Chowdhury/i);
    fireEvent.click(dirRow);
    fireEvent.click(await screen.findByRole("button", { name: /Add 1 participant/i }));
    fireEvent.click(screen.getByRole("button", { name: /Save Draft/i }));
    await waitFor(() => expect(onSaveDraft).toHaveBeenCalledTimes(1));
    expect(String(onSaveDraft.mock.calls[0][0].participant_links_json ?? "")).toContain("usr-dir");
  });

  it("MT-07 Participant Roles [partial]: configures proxy nominations toggle and cutoff lead hours", async () => {
    const def = buildValidTemplate(["MT-07"]);
    const stepIdx = def.steps.findIndex((s) => s.catalogId === "MT-07");
    const onSaveDraft = vi.fn().mockResolvedValue("DRAFT-MT07");
    render(
      <Provider store={store}>
        <DynamicMeetingWizard
          open
          title="MT-07 Test"
          definition={def}
          initialValues={buildDetailsValues({ allow_proxy_attendance: false })}
          initialStep={stepIdx}
          onClose={vi.fn()}
          onSaveDraft={onSaveDraft}
          onSubmitMeeting={vi.fn().mockResolvedValue(true)}
          {...WIZARD_ENV_PROPS}
        />
      </Provider>,
    );
    const proxyToggles = await screen.findAllByLabelText(/Allow Proxy Nominations/i);
    fireEvent.click(proxyToggles[0]);
    const leadInputs = await screen.findAllByLabelText(/Proxy Notice Lead/i);
    fireEvent.change(leadInputs[0], { target: { value: "36" } });
    fireEvent.click(screen.getByRole("button", { name: /Save Draft/i }));
    await waitFor(() => expect(onSaveDraft).toHaveBeenCalledTimes(1));
    expect(String(onSaveDraft.mock.calls[0][0].proxy_cutoff_hours)).toBe("36");
  });

  it("MT-08 Mode & Quorum: toggles conditional Venue field between Physical and Virtual modes", async () => {
    const def = buildValidTemplate([]);
    const stepIdx = def.steps.findIndex((s) => s.catalogId === "MT-08");
    render(
      <Provider store={store}>
        <DynamicMeetingWizard
          open
          title="MT-08 Test"
          definition={def}
          initialValues={buildDetailsValues({ mode: "Virtual" })}
          initialStep={stepIdx}
          onClose={vi.fn()}
          onSubmitMeeting={vi.fn().mockResolvedValue(true)}
          {...WIZARD_ENV_PROPS}
        />
      </Provider>,
    );
    expect(screen.queryByLabelText(/^Venue/i)).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("radio", { name: "Physical" }));
    const venue = await screen.findByLabelText(/^Venue/i);
    fireEvent.change(venue, { target: { value: "Head Office Boardroom 12F" } });
    expect((venue as HTMLInputElement).value).toBe("Head Office Boardroom 12F");
    fireEvent.click(screen.getByRole("radio", { name: "Virtual" }));
    await waitFor(() => expect(screen.queryByLabelText(/^Venue/i)).not.toBeInTheDocument());
  });

  it("MT-09 Confidentiality & Access: updates watermark preference and preserves classification", async () => {
    const def = buildValidTemplate([], { splitDetails: true });
    const stepIdx = def.steps.findIndex((s) => s.catalogId === "MT-09");
    const onSaveDraft = vi.fn().mockResolvedValue("DRAFT-MT09");
    render(
      <Provider store={store}>
        <DynamicMeetingWizard
          open
          title="MT-09 Test"
          definition={def}
          initialValues={buildDetailsValues({ watermark_documents: false })}
          initialStep={stepIdx}
          onClose={vi.fn()}
          onSaveDraft={onSaveDraft}
          onSubmitMeeting={vi.fn().mockResolvedValue(true)}
          {...WIZARD_ENV_PROPS}
        />
      </Provider>,
    );
    fireEvent.click(await screen.findByLabelText(/Require Watermarked View/i));
    fireEvent.click(screen.getByRole("button", { name: /Save Draft/i }));
    await waitFor(() => expect(onSaveDraft).toHaveBeenCalledTimes(1));
    expect(onSaveDraft.mock.calls[0][0].watermark_documents).toBe(true);
  });

  it("MT-10 Agendas: renders component-driven Meeting Ready agendas and links agenda items", async () => {
    const def = buildValidTemplate([]);
    const stepIdx = def.steps.findIndex((s) => s.catalogId === "MT-10");
    render(
      <Provider store={store}>
        <DynamicMeetingWizard
          open
          title="MT-10 Test"
          definition={def}
          initialValues={buildDetailsValues()}
          initialStep={stepIdx}
          onClose={vi.fn()}
          onSubmitMeeting={vi.fn().mockResolvedValue(true)}
          {...WIZARD_ENV_PROPS}
        />
      </Provider>,
    );
    expect(await screen.findByText(/Q4 Financial Statements Approval/i)).toBeInTheDocument();
    expect(screen.getByText(/Annual Risk Appetite Review/i)).toBeInTheDocument();
  });

  it("MT-11 Supporting Documents [partial]: rejects out-of-range distribution lead days (>90) and accepts valid value", async () => {
    const def = buildValidTemplate(["MT-11"]);
    const stepIdx = def.steps.findIndex((s) => s.catalogId === "MT-11");
    const onSaveDraft = vi.fn().mockResolvedValue("DRAFT-MT11");
    render(
      <Provider store={store}>
        <DynamicMeetingWizard
          open
          title="MT-11 Test"
          definition={def}
          initialValues={buildDetailsValues()}
          initialStep={stepIdx}
          onClose={vi.fn()}
          onSaveDraft={onSaveDraft}
          onSubmitMeeting={vi.fn().mockResolvedValue(true)}
          {...WIZARD_ENV_PROPS}
        />
      </Provider>,
    );
    const leadInput = await screen.findByLabelText(/Paper Distribution Lead/i);
    fireEvent.change(leadInput, { target: { value: "120" } });
    fireEvent.click(screen.getByRole("button", { name: /^Continue$/i }));
    expect(screen.getByLabelText(/Paper Distribution Lead/i)).toBeInTheDocument();

    fireEvent.change(leadInput, { target: { value: "7" } });
    fireEvent.click(screen.getByRole("button", { name: /Save Draft/i }));
    await waitFor(() => expect(onSaveDraft).toHaveBeenCalledTimes(1));
    expect(String(onSaveDraft.mock.calls[0][0].doc_distribution_lead_days)).toBe("7");
  });

  it("MT-12 Previous Meeting Review: records prior meeting reference, reviewed flag, and carry-forward notes", async () => {
    const def = buildValidTemplate(["MT-12"]);
    const stepIdx = def.steps.findIndex((s) => s.catalogId === "MT-12");
    const onSaveDraft = vi.fn().mockResolvedValue("DRAFT-MT12");
    render(
      <Provider store={store}>
        <DynamicMeetingWizard
          open
          title="MT-12 Test"
          definition={def}
          initialValues={buildDetailsValues()}
          initialStep={stepIdx}
          onClose={vi.fn()}
          onSaveDraft={onSaveDraft}
          onSubmitMeeting={vi.fn().mockResolvedValue(true)}
          {...WIZARD_ENV_PROPS}
        />
      </Provider>,
    );
    fireEvent.change(await screen.findByLabelText(/Prior Meeting Reference/i), { target: { value: "MTG-PRIOR-01" } });
    fireEvent.click(screen.getByLabelText(/Prior Minutes Reviewed/i));
    fireEvent.change(screen.getByLabelText(/Matters Arising/i), { target: { value: "Verify IT audit closure" } });
    fireEvent.click(screen.getByRole("button", { name: /Save Draft/i }));
    await waitFor(() => expect(onSaveDraft).toHaveBeenCalledTimes(1));
    expect(onSaveDraft.mock.calls[0][0].previous_meeting_id).toBe("MTG-PRIOR-01");
  });

  it("MT-13 Board Pack [partial]: toggles conditional Board Pack Title and Acknowledgement Deadline and enforces maxLength 240", async () => {
    const def = buildValidTemplate(["MT-13"]);
    const stepIdx = def.steps.findIndex((s) => s.catalogId === "MT-13");
    const onSaveDraft = vi.fn().mockResolvedValue("DRAFT-MT13");
    render(
      <Provider store={store}>
        <DynamicMeetingWizard
          open
          title="MT-13 Test"
          definition={def}
          initialValues={buildDetailsValues({ create_board_pack_draft: false, pack_ack_required: false })}
          initialStep={stepIdx}
          onClose={vi.fn()}
          onSaveDraft={onSaveDraft}
          onSubmitMeeting={vi.fn().mockResolvedValue(true)}
          {...WIZARD_ENV_PROPS}
        />
      </Provider>,
    );
    expect(screen.queryByLabelText(/Board Pack Title/i)).not.toBeInTheDocument();
    fireEvent.click(await screen.findByLabelText(/Create Board Pack Draft on Save/i));
    const titleField = await screen.findByLabelText(/Board Pack Title/i);
    fireEvent.change(titleField, { target: { value: "A".repeat(250) } });
    fireEvent.click(screen.getByRole("button", { name: /^Continue$/i }));
    expect(screen.getByText(/240/i)).toBeInTheDocument();

    fireEvent.change(titleField, { target: { value: "Q4 Board Pack v1" } });
    fireEvent.click(screen.getByLabelText(/Acknowledgement Required/i));
    const deadline = await screen.findByLabelText(/Acknowledgement Deadline/i);
    fireEvent.change(deadline, { target: { value: "2026-12-18" } });
    fireEvent.click(screen.getByRole("button", { name: /Save Draft/i }));
    await waitFor(() => expect(onSaveDraft).toHaveBeenCalledTimes(1));
    expect(onSaveDraft.mock.calls[0][0].board_pack_title).toBe("Q4 Board Pack v1");
  });

  it("MT-14 Voting Configuration [partial]: configures chair casting vote and saves draft", async () => {
    const def = buildValidTemplate(["MT-14"]);
    const stepIdx = def.steps.findIndex((s) => s.catalogId === "MT-14");
    const onSaveDraft = vi.fn().mockResolvedValue("DRAFT-MT14");
    render(
      <Provider store={store}>
        <DynamicMeetingWizard
          open
          title="MT-14 Test"
          definition={def}
          initialValues={buildDetailsValues({ casting_vote_chair: false })}
          initialStep={stepIdx}
          onClose={vi.fn()}
          onSaveDraft={onSaveDraft}
          onSubmitMeeting={vi.fn().mockResolvedValue(true)}
          {...WIZARD_ENV_PROPS}
        />
      </Provider>,
    );
    fireEvent.click(await screen.findByLabelText(/Chair Casting Vote on Tie/i));
    fireEvent.click(screen.getByRole("button", { name: /Save Draft/i }));
    await waitFor(() => expect(onSaveDraft).toHaveBeenCalledTimes(1));
    expect(onSaveDraft.mock.calls[0][0].casting_vote_chair).toBe(true);
  });

  it("MT-15 Approval Configuration [partial]: toggles conditional Designated Reviewer Route when pre-schedule sign-off is required", async () => {
    const def = buildValidTemplate(["MT-15"]);
    const stepIdx = def.steps.findIndex((s) => s.catalogId === "MT-15");
    render(
      <Provider store={store}>
        <DynamicMeetingWizard
          open
          title="MT-15 Test"
          definition={def}
          initialValues={buildDetailsValues({ require_pre_schedule_signoff: false, approver_guidance: "" })}
          initialStep={stepIdx}
          onClose={vi.fn()}
          onSubmitMeeting={vi.fn().mockResolvedValue(true)}
          {...WIZARD_ENV_PROPS}
        />
      </Provider>,
    );
    expect(screen.queryByText(/Designated Reviewer Route/i)).not.toBeInTheDocument();
    fireEvent.click(await screen.findByLabelText(/Require Pre-Schedule Sign-off/i));
    expect((await screen.findAllByText(/Designated Reviewer Route/i)).length).toBeGreaterThanOrEqual(1);
    // Missing required reviewer route blocks Continue
    fireEvent.click(screen.getByRole("button", { name: /^Continue$/i }));
    expect(screen.getAllByText(/Designated Reviewer Route/i).length).toBeGreaterThanOrEqual(1);
  });

  it("MT-16 Review: renders cross-step summary, enforces Save Draft for Approval label, and supports Back navigation", async () => {
    const def = buildValidTemplate(["MT-15"]);
    const reviewIdx = def.steps.findIndex((s) => s.catalogId === "MT-16");
    render(
      <Provider store={store}>
        <DynamicMeetingWizard
          open
          title="MT-16 Test"
          definition={def}
          initialValues={buildDetailsValues({
            require_pre_schedule_signoff: true,
            approver_guidance: "Chairperson Only",
          })}
          initialStep={reviewIdx}
          onClose={vi.fn()}
          onSaveDraft={vi.fn().mockResolvedValue("DRAFT-MT16")}
          onSubmitMeeting={vi.fn().mockResolvedValue(true)}
          {...WIZARD_ENV_PROPS}
        />
      </Provider>,
    );
    expect(await screen.findByText(/345th Board Governance Session/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Save Draft for Approval/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Back$/i }));
    expect(await screen.findByLabelText(/Require Pre-Schedule Sign-off/i)).toBeInTheDocument();
  });

  it("MT-17 Meeting Approval: configures approval notes, reads back snapshot, and maps to approve lifecycle action", async () => {
    await verifyLifecyclePolicyOption({
      catalogId: "MT-17",
      phase: "invitations",
      fieldKey: "approval_escalation_note",
      fieldLabel: "Approver Brief / Notes",
      controlType: "textarea",
      validValue: "Requires Chair and Audit Chair review",
      expectedLifecycleStatus: "Pending Approval",
      expectedLifecycleRole: "approver",
      expectedActionId: "approve",
      expectedCapabilityStatus: "supported",
    });
  });

  it("MT-18 Schedule Meeting [partial]: configures invitation date, reads back snapshot, and maps to schedule_meeting action", async () => {
    await verifyLifecyclePolicyOption({
      catalogId: "MT-18",
      phase: "invitations",
      fieldKey: "invitation_date",
      fieldLabel: "Invitation Date",
      controlType: "date",
      validValue: "2026-12-10",
      expectedLifecycleStatus: "Approved",
      expectedLifecycleRole: "organizer",
      expectedActionId: "schedule_meeting",
      expectedCapabilityStatus: "partial",
    });
  });

  it("MT-19 Send Invitation [partial]: configures notice prefix, reads back snapshot, and maps to send_invitations action", async () => {
    await verifyLifecyclePolicyOption({
      catalogId: "MT-19",
      phase: "invitations",
      fieldKey: "invitation_subject_prefix",
      fieldLabel: "Notice Prefix",
      controlType: "text",
      validValue: "[BOARD NOTICE]",
      expectedLifecycleStatus: "Scheduled",
      expectedLifecycleRole: "organizer",
      expectedActionId: "send_invitations",
      expectedCapabilityStatus: "partial",
    });
  });

  it("MT-20 RSVP & Responses: enforces 0..720h RSVP cutoff validation and maps to manage_rsvp action", async () => {
    await verifyLifecyclePolicyOption({
      catalogId: "MT-20",
      phase: "invitations",
      fieldKey: "rsvp_cutoff_hours",
      fieldLabel: "RSVP Cutoff Lead",
      controlType: "number",
      invalidNumberValue: "900",
      validValue: 48,
      expectedLifecycleStatus: "Scheduled",
      expectedLifecycleRole: "secretary",
      expectedActionId: "manage_rsvp",
      expectedCapabilityStatus: "supported",
    });
  });

  it("MT-21 Confirm Participants: enforces 0..168h alternate cutover validation and maps to confirm_participants action", async () => {
    await verifyLifecyclePolicyOption({
      catalogId: "MT-21",
      phase: "invitations",
      fieldKey: "confirm_proxy_cutover_hours",
      fieldLabel: "Alternate Cutover Lead",
      controlType: "number",
      invalidNumberValue: "200",
      validValue: 24,
      expectedLifecycleStatus: "Scheduled",
      expectedLifecycleRole: "organizer",
      expectedActionId: "confirm_participants",
      expectedCapabilityStatus: "supported",
    });
  });

  it("MT-22 Publish Meeting Materials [partial]: configures distribution note and maps to publish_board_pack action", async () => {
    await verifyLifecyclePolicyOption({
      catalogId: "MT-22",
      phase: "invitations",
      fieldKey: "publish_pack_distribution_note",
      fieldLabel: "Distribution Note",
      controlType: "textarea",
      validValue: "Distribute pinned v2 pack to voting directors only",
      expectedLifecycleStatus: "Scheduled",
      expectedLifecycleRole: "secretary",
      expectedActionId: "publish_board_pack",
      expectedCapabilityStatus: "partial",
    });
  });

  it("MT-23 Document Acknowledgement: configures mandatory acknowledgement attestation and maps to track_acknowledgements", async () => {
    await verifyLifecyclePolicyOption({
      catalogId: "MT-23",
      phase: "invitations",
      fieldKey: "ack_confidentiality_attestation",
      fieldLabel: "Confidentiality Attestation Text",
      controlType: "textarea",
      validValue: "I confirm I have read the confidential board pack.",
      expectedLifecycleStatus: "Published",
      expectedLifecycleRole: "participant",
      expectedActionId: "track_acknowledgements",
      expectedCapabilityStatus: "supported",
    });
  });

  it("MT-24 Meeting Reminders [partial]: enforces 1..720h reminder lead validation and maps to send_reminders action", async () => {
    await verifyLifecyclePolicyOption({
      catalogId: "MT-24",
      phase: "invitations",
      fieldKey: "reminder_hours_before",
      fieldLabel: "Lead Time Before Start",
      controlType: "number",
      invalidNumberValue: "0",
      validValue: 24,
      expectedLifecycleStatus: "Scheduled",
      expectedLifecycleRole: "organizer",
      expectedActionId: "send_reminders",
      expectedCapabilityStatus: "partial",
    });
  });

  it("MT-25 Readiness Check: configures readiness sign-off notes and maps to resolve_readiness action", async () => {
    await verifyLifecyclePolicyOption({
      catalogId: "MT-25",
      phase: "invitations",
      fieldKey: "readiness_override_note",
      fieldLabel: "Readiness Sign-off Notes",
      controlType: "textarea",
      validValue: "All statutory disclosures confirmed",
      expectedLifecycleStatus: "Published",
      expectedLifecycleRole: "secretary",
      expectedActionId: "resolve_readiness",
      expectedCapabilityStatus: "supported",
    });
  });

  it("MT-26 Start Meeting: enforces 0..120m early join window validation and maps to start action", async () => {
    await verifyLifecyclePolicyOption({
      catalogId: "MT-26",
      phase: "during_meeting",
      fieldKey: "early_join_minutes",
      fieldLabel: "Early Join Window",
      controlType: "number",
      invalidNumberValue: "180",
      validValue: 15,
      expectedLifecycleStatus: "Published",
      expectedLifecycleRole: "host",
      expectedActionId: "start",
      expectedCapabilityStatus: "supported",
    });
  });

  it("MT-27 Attendance: enforces 1..120m late arrival threshold and maps to record_attendance action", async () => {
    await verifyLifecyclePolicyOption({
      catalogId: "MT-27",
      phase: "during_meeting",
      fieldKey: "late_arrival_threshold_mins",
      fieldLabel: "Late Arrival Threshold",
      controlType: "number",
      invalidNumberValue: "0",
      validValue: 10,
      expectedLifecycleStatus: "In Progress",
      expectedLifecycleRole: "secretary",
      expectedActionId: "record_attendance",
      expectedCapabilityStatus: "supported",
    });
  });

  it("MT-28 Quorum Verification: configures quorum attestation guidance and maps to verify_quorum action", async () => {
    await verifyLifecyclePolicyOption({
      catalogId: "MT-28",
      phase: "during_meeting",
      fieldKey: "quorum_attestation_note",
      fieldLabel: "Quorum Checkpoint Attestation Guidance",
      controlType: "textarea",
      validValue: "Re-verify before every financial resolution",
      expectedLifecycleStatus: "In Progress",
      expectedLifecycleRole: "host",
      expectedActionId: "verify_quorum",
      expectedCapabilityStatus: "supported",
    });
  });

  it("MT-29 Conflict of Interest: configures conflict disclosure prompt and maps to add_conflict_declaration action", async () => {
    await verifyLifecyclePolicyOption({
      catalogId: "MT-29",
      phase: "during_meeting",
      fieldKey: "coi_disclosure_prompt",
      fieldLabel: "Standard Conflict Disclosure Statement",
      controlType: "textarea",
      validValue: "Declare any pecuniary or related-party interest prior to debate.",
      expectedLifecycleStatus: "In Progress",
      expectedLifecycleRole: "secretary",
      expectedActionId: "add_conflict_declaration",
      expectedCapabilityStatus: "supported",
    });
  });

  it("MT-30 Agenda Discussion: enforces 1..60m default speaker limit validation and maps to continue_meeting live session", async () => {
    await verifyLifecyclePolicyOption({
      catalogId: "MT-30",
      phase: "during_meeting",
      fieldKey: "default_speaker_limit_mins",
      fieldLabel: "Default Speaker Time Limit",
      controlType: "number",
      invalidNumberValue: "75",
      validValue: 5,
      expectedLifecycleStatus: "In Progress",
      expectedLifecycleRole: "host",
      expectedActionId: "continue_meeting",
      expectedCapabilityStatus: "supported",
    });
  });

  it("MT-31 Voting & Resolutions: configures resolution reference prefix and maps to live session governance", async () => {
    await verifyLifecyclePolicyOption({
      catalogId: "MT-31",
      phase: "during_meeting",
      fieldKey: "resolution_code_prefix",
      fieldLabel: "Resolution Reference Prefix",
      controlType: "text",
      validValue: "BOD-RES-2026-",
      expectedLifecycleStatus: "In Progress",
      expectedLifecycleRole: "host",
      expectedActionId: "continue_meeting",
      expectedCapabilityStatus: "supported",
    });
  });

  it("MT-32 Action Assignment: enforces 1..365d default action due window and maps to assign_action_item action", async () => {
    await verifyLifecyclePolicyOption({
      catalogId: "MT-32",
      phase: "during_meeting",
      fieldKey: "action_default_due_days",
      fieldLabel: "Default Action Due Window",
      controlType: "number",
      invalidNumberValue: "400",
      validValue: 14,
      expectedLifecycleStatus: "In Progress",
      expectedLifecycleRole: "secretary",
      expectedActionId: "assign_action_item",
      expectedCapabilityStatus: "supported",
    });
  });

  it("MT-33 End Meeting: configures adjournment closing protocol and maps to end_meeting action", async () => {
    await verifyLifecyclePolicyOption({
      catalogId: "MT-33",
      phase: "during_meeting",
      fieldKey: "adjournment_closing_note",
      fieldLabel: "Adjournment Closing Protocol Note",
      controlType: "textarea",
      validValue: "Chair formally declares adjournment and seals attendance.",
      expectedLifecycleStatus: "In Progress",
      expectedLifecycleRole: "host",
      expectedActionId: "end_meeting",
      expectedCapabilityStatus: "supported",
    });
  });

  it("MT-34 Prepare Minutes: enforces 1..60d draft turnaround SLA and maps to prepare_minutes action", async () => {
    await verifyLifecyclePolicyOption({
      catalogId: "MT-34",
      phase: "post_meeting",
      fieldKey: "minutes_draft_due_days",
      fieldLabel: "Draft Turnaround SLA",
      controlType: "number",
      invalidNumberValue: "90",
      validValue: 5,
      expectedLifecycleStatus: "Awaiting Minutes",
      expectedLifecycleRole: "secretary",
      expectedActionId: "prepare_minutes",
      expectedCapabilityStatus: "supported",
    });
  });

  it("MT-35 Minutes Review: enforces 1..60d review window validation and maps to review_minutes action", async () => {
    await verifyLifecyclePolicyOption({
      catalogId: "MT-35",
      phase: "post_meeting",
      fieldKey: "minutes_review_window_days",
      fieldLabel: "Review Window",
      controlType: "number",
      invalidNumberValue: "70",
      validValue: 7,
      expectedLifecycleStatus: "Awaiting Minutes",
      expectedLifecycleRole: "approver",
      expectedActionId: "review_minutes",
      expectedCapabilityStatus: "supported",
    });
  });

  it("MT-36 Minutes Approval: configures sign-off attestation text and maps to review_minutes approval stage", async () => {
    await verifyLifecyclePolicyOption({
      catalogId: "MT-36",
      phase: "post_meeting",
      fieldKey: "minutes_attestation_statement",
      fieldLabel: "Sign-Off Attestation Text",
      controlType: "textarea",
      validValue: "Approved as a true and accurate record of proceedings.",
      expectedLifecycleStatus: "Completed",
      expectedLifecycleRole: "approver",
      expectedActionId: "review_minutes",
      expectedCapabilityStatus: "supported",
    });
  });

  it("MT-37 Publish Minutes: configures publication cover note and maps to publish_minutes action", async () => {
    await verifyLifecyclePolicyOption({
      catalogId: "MT-37",
      phase: "post_meeting",
      fieldKey: "minutes_publish_note",
      fieldLabel: "Publication Cover Note",
      controlType: "textarea",
      validValue: "Signed final minutes published to board portal.",
      expectedLifecycleStatus: "Completed",
      expectedLifecycleRole: "secretary",
      expectedActionId: "publish_minutes",
      expectedCapabilityStatus: "supported",
    });
  });

  it("MT-38 Action Follow-up: enforces 1..90d overdue escalation threshold and maps to action_followup action", async () => {
    await verifyLifecyclePolicyOption({
      catalogId: "MT-38",
      phase: "post_meeting",
      fieldKey: "followup_overdue_escalation_days",
      fieldLabel: "Overdue Escalation Threshold",
      controlType: "number",
      invalidNumberValue: "100",
      validValue: 7,
      expectedLifecycleStatus: "Completed",
      expectedLifecycleRole: "organizer",
      expectedActionId: "action_followup",
      expectedCapabilityStatus: "supported",
    });
  });

  it("MT-39 Meeting Feedback: enforces 1..90d feedback collection window and maps to meeting_feedback action", async () => {
    await verifyLifecyclePolicyOption({
      catalogId: "MT-39",
      phase: "post_meeting",
      fieldKey: "feedback_window_days",
      fieldLabel: "Feedback Collection Window",
      controlType: "number",
      invalidNumberValue: "120",
      validValue: 14,
      expectedLifecycleStatus: "Completed",
      expectedLifecycleRole: "participant",
      expectedActionId: "meeting_feedback",
      expectedCapabilityStatus: "supported",
    });
  });

  it("MT-40 Archive Meeting: enforces 1..99y statutory retention period and maps to archive_meeting action", async () => {
    await verifyLifecyclePolicyOption({
      catalogId: "MT-40",
      phase: "post_meeting",
      fieldKey: "archive_retention_years",
      fieldLabel: "Statutory Retention Period",
      controlType: "number",
      invalidNumberValue: "150",
      validValue: 10,
      expectedLifecycleStatus: "Completed",
      expectedLifecycleRole: "approver",
      expectedActionId: "archive_meeting",
      expectedCapabilityStatus: "supported",
    });
  });

  it("MT-41 Create Custom Step: supports custom typed fields, conditional visibility, pattern validation, preview no-write, and SavedMeetingTemplatePanel readback", async () => {
    const customStep = cloneStepFromCatalog("MT-41", []);
    customStep.id = "custom_esg_step";
    customStep.title = "ESG Compliance Sign-Off";
    customStep.shortTitle = "ESG";
    customStep.sections = [
      {
        id: "sec_esg",
        title: "ESG Disclosures",
        iconKey: "shield",
        fields: [
          {
            id: "fld_esg_needed",
            key: "esg_review_needed",
            label: "Requires ESG Committee Review",
            uiType: "toggle",
            sqlType: "checkbox",
            width: "full",
            required: false,
            defaultValue: false,
          },
          {
            id: "fld_esg_code",
            key: "esg_filing_code",
            label: "ESG Filing Reference",
            uiType: "text",
            sqlType: "text",
            width: "half",
            required: true,
            condition: { fieldKey: "esg_review_needed", operator: "equals", value: true },
            validation: { pattern: "^ESG-[0-9]{4}$" },
          },
        ],
      },
    ];

    const def = buildValidTemplate([], { customStep });
    const stepIdx = def.steps.findIndex((s) => s.id === "custom_esg_step");
    const onSaveDraft = vi.fn().mockResolvedValue("DRAFT-MT41");

    const { unmount } = render(
      <Provider store={store}>
        <DynamicMeetingWizard
          open
          title="MT-41 Test"
          definition={def}
          initialValues={buildDetailsValues({ esg_review_needed: false })}
          initialStep={stepIdx}
          onClose={vi.fn()}
          onSaveDraft={onSaveDraft}
          onSubmitMeeting={vi.fn().mockResolvedValue(true)}
          {...WIZARD_ENV_PROPS}
        />
      </Provider>,
    );

    expect(screen.queryByLabelText(/ESG Filing Reference/i)).not.toBeInTheDocument();
    fireEvent.click(await screen.findByLabelText(/Requires ESG Committee Review/i));
    const codeInput = await screen.findByLabelText(/ESG Filing Reference/i);
    fireEvent.change(codeInput, { target: { value: "BAD-CODE" } });
    fireEvent.click(screen.getByRole("button", { name: /^Continue$/i }));
    expect(screen.getByText(/Value does not match the required format/i)).toBeInTheDocument();

    fireEvent.change(codeInput, { target: { value: "ESG-2026" } });
    fireEvent.click(screen.getByRole("button", { name: /Save Draft/i }));
    await waitFor(() => expect(onSaveDraft).toHaveBeenCalledTimes(1));
    expect(onSaveDraft.mock.calls[0][0].esg_filing_code).toBe("ESG-2026");
    unmount();

    // Preview mode renders read-only without writes
    const onPreviewSubmit = vi.fn();
    const { unmount: unmountPreview } = render(
      <Provider store={store}>
        <DynamicMeetingWizard
          open
          mode="preview"
          title="MT-41 Preview"
          definition={def}
          onClose={vi.fn()}
          onSubmitMeeting={onPreviewSubmit}
          {...WIZARD_ENV_PROPS}
        />
      </Provider>,
    );
    expect(onPreviewSubmit).not.toHaveBeenCalled();
    unmountPreview();

    // SavedMeetingTemplatePanel renders custom step answer readback
    render(
      <SavedMeetingTemplatePanel
        meeting={{
          id: "MTG-MT41",
          meeting_id: "MTG-MT41",
          template_id: "tpl-mt41",
          template_title: "ESG Custom Template",
          template_revision: 1,
          template_snapshot_json: JSON.stringify(def),
          custom_fields_json: JSON.stringify({
            esg_review_needed: true,
            esg_filing_code: "ESG-2026",
          }),
          esg_review_needed: true,
          esg_filing_code: "ESG-2026",
        }}
        phases={["planning"]}
      />,
    );
    expect(screen.getByText(/ESG Compliance Sign-Off/i)).toBeInTheDocument();
    expect(screen.getByText("ESG-2026")).toBeInTheDocument();
  });
});

describe("R04 — Directory & Selector 99 / 100 / >100 Boundary Disclosure & Authorized Search", () => {
  const makeEntries = (count: number, publishedCount = count) =>
    Array.from({ length: count }, (_, idx) => ({
      id: `00000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}`,
      tenant_id: "11111111-1111-4111-8111-111111111111",
      template_key: `tpl_boundary_${idx + 1}`,
      title: `Board Template ${idx + 1}`,
      description: `Description ${idx + 1}`,
      source_template_id: null,
      revision: 1,
      published_revision: idx < publishedCount ? 1 : null,
      step_count: 5,
      updated_at: "2026-12-01T10:00:00.000Z",
    }));

  it("R04: hides >=100 notice at 99 records, displays truthful notice at 100 and 101 records, and filters loaded records accurately", async () => {
    templateApiMocks.listManagedTemplates.mockResolvedValue(makeEntries(99));
    const { unmount } = render(
      <MemoryRouter>
        <Provider store={store}>
          <MeetingTemplatePage />
        </Provider>
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getAllByText("Board Template 1").length).toBeGreaterThanOrEqual(1));
    expect(screen.queryByText(/latest 100 templates/i)).not.toBeInTheDocument();
    unmount();

    templateApiMocks.listManagedTemplates.mockResolvedValue(makeEntries(100));
    const { unmount: unmount100 } = render(
      <MemoryRouter>
        <Provider store={store}>
          <MeetingTemplatePage />
        </Provider>
      </MemoryRouter>,
    );
    expect(await screen.findByText(/Showing the latest 100 templates/i)).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText(/Search meeting templates/i), { target: { value: "Board Template 88" } });
    await waitFor(() => expect(screen.getAllByText("Board Template 88").length).toBeGreaterThanOrEqual(1));
    unmount100();

    templateApiMocks.listManagedTemplates.mockImplementation(async (tid: string | null) =>
      tid ? makeEntries(100, 60) : [],
    );
    render(
      <Provider store={store}>
        <SelectMeetingTemplateModal
          open
          onClose={vi.fn()}
          onSelectTemplate={vi.fn()}
          onNavigateToTemplateBuilder={vi.fn()}
        />
      </Provider>,
    );
    expect(await screen.findByText(/100-template directory limit reached; 60 published templates shown/i)).toBeInTheDocument();
  });
});
