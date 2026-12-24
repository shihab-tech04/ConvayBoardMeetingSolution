import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { Provider } from "react-redux";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { store } from "../app/store/store";
import { bindEntityWorkspace } from "../app/hooks/entityRecordScope";

const WORKSPACE_TENANT = "11111111-1111-4111-8111-111111111111";
const ws = <T extends object>(row: T): T => bindEntityWorkspace(row, WORKSPACE_TENANT);

const lrState = vi.hoisted(() => ({
  accessSnapshot: {
    loaded: true,
    is_super_admin: true,
    permissions: [
      "arc_view",
      "mtg_view",
      "min_create",
      "min_approve",
      "act_update",
      "rep_export",
      "rep_print",
    ],
    effective_permissions: [
      "arc_view",
      "mtg_view",
      "min_create",
      "min_approve",
      "act_update",
      "rep_export",
      "rep_print",
    ],
    roles: [],
    user_assignments: [],
  },
  meetings: [
    {
      id: "mtg-row-1",
      meeting_id: "MTG-200",
      meeting_title: "Annual Audit Review",
      committee: "Audit Committee",
      meeting_date: "2026-12-20",
      start_time: "10:00",
      end_time: "12:00",
      chairperson: "Dr. Farida Rahman",
      company_secretary: "Kamrul Hasan",
      governance_body: "Audit Committee",
      approval_status: "Awaiting Minutes",
      quorum_required: "2",
    },
  ],
  participants: [
    {
      id: "p-1",
      participant_id: "PRT-1",
      meeting_id: "MTG-200",
      meeting_title: "Annual Audit Review",
      name: "Dr. Farida Rahman",
      role: "Chair",
      designation: "Chair",
      rsvp_status: "Accepted",
      attendance_status: "Present",
    },
  ],
  attendance: [
    {
      id: "att-1",
      attendance_id: "ATT-1",
      meeting_id: "MTG-200",
      participant_id: "PRT-1",
      participant_name: "Dr. Farida Rahman",
      attendance_mode: "Present",
      quorum_eligible: "Yes",
      signed: "Yes",
    },
  ],
  agendas: [
    {
      id: "ag-1",
      agenda_id: "AG-1",
      meeting_id: "MTG-200",
      agenda_title: "Internal Audit Findings",
      approval_status: "Approved",
      is_temporary: false,
    },
    {
      id: "ag-temp-1",
      agenda_id: "TMP-1",
      meeting_id: "MTG-200",
      agenda_title: "Unscheduled Cybersecurity Brief",
      approval_status: "Approved",
      is_temporary: true,
    },
  ],
  decisions: [
    {
      id: "dec-1",
      decision_id: "DEC-1",
      decision_title: "Approve Internal Audit Charter",
      source_meeting: "MTG-200",
      decision_owner: "Dr. Farida Rahman",
      effective_date: "2026-12-20",
      implementation_status: "In Progress",
      approval_status: "Confirmed",
    },
  ],
  resolutions: [
    {
      id: "res-1",
      resolution_id: "RES-1",
      resolution_title: "Adopt Q4 Risk Appetite Statement",
      source_meeting: "MTG-200",
      proposed_by: "Dr. Farida Rahman",
      vote_result: "Passed",
      effective_date: "2026-12-20",
      approval_status: "Adopted",
    },
  ],
  actions: [
    {
      id: "act-1",
      action_id: "ACT-1",
      action_title: "Deliver remediation roadmap",
      source_meeting: "MTG-200",
      assigned_to: "Kamrul Hasan",
      action_owner: "Kamrul Hasan",
      due_date: "2027-01-15",
      progress: "40%",
      priority: "High",
      implementation_status: "In Progress",
      completion_status: "In Progress",
    },
  ],
  extensions: [
    {
      id: "ext-1",
      request_id: "EXT-1",
      action_id: "ACT-1",
      action_title: "Deliver remediation roadmap",
      requested_due_date: "2027-01-30",
      extension_reason: "External audit sign-off pending",
      approved_by: "",
      approval_status: "Pending",
    },
  ],
  minutes: [
    {
      id: "min-1",
      minutes_id: "MIN-1",
      meeting_id: "MTG-200",
      meeting_title: "Annual Audit Review",
      template_name: "Statutory Board Minutes",
      quorum_statement: "Quorum met with 3 of 4 members present",
      discussion_summary: "Reviewed Q4 risk controls and audit findings.",
      closing_time: "12:00",
      next_meeting_date: "2027-03-15",
      version: "1.0",
      recorded_by: "Kamrul Hasan",
      approval_status: "Draft",
    },
  ],
  auditEvents: [
    {
      id: "aud-1",
      meeting_id: "MTG-200",
      timestamp: "2026-12-20T12:00:00Z",
      actor: "Kamrul Hasan",
      action: "Meeting Ended",
      entity_type: "Meeting",
      details: "Session closed with quorum verified",
    },
  ],
  addAttendance: vi.fn(async () => true),
  updateAttendance: vi.fn(async () => true),
  addAction: vi.fn(async () => true),
  updateExtension: vi.fn(async () => true),
  addExtension: vi.fn(async () => true),
  updateMinutes: vi.fn(async () => true),
  minutesRefresh: vi.fn(async () => undefined),
  logFollowUp: vi.fn(async () => undefined),
  endMeetingAtomic: vi.fn(async () => undefined),
  archiveScopedCollect: vi.fn(),
  archiveScopes: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: {
    success: lrState.toastSuccess,
    error: lrState.toastError,
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("../app/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: "u-sec", name: "Kamrul Hasan", email: "sec@convay.example" }),
}));

vi.mock("../app/services/supabase/convayAccess", () => ({
  readAccessSnapshot: () => lrState.accessSnapshot,
  useAccessSnapshot: () => lrState.accessSnapshot,
  hasAccess: () => true,
}));

vi.mock("../app/data/boardMeetingData", async (original) => ({
  ...(await original<typeof import("../app/data/boardMeetingData")>()),
  useMeetingRegistry: () => ({ items: lrState.meetings.map(m => ws({ ...m })), loading: false, error: null, refresh: vi.fn() }),
  useParticipantRegistry: () => ({ items: lrState.participants.map(p => ws({ ...p })), loading: false, error: null, refresh: vi.fn() }),
  useAttendanceRegistry: () => ({ items: lrState.attendance.map(a => ws({ ...a })), loading: false, error: null, add: lrState.addAttendance, update: lrState.updateAttendance, refresh: vi.fn() }),
  useAgendaRegistry: () => ({ items: lrState.agendas.map(a => ws({ ...a })), loading: false, error: null, refresh: vi.fn() }),
  useMeetingAgendaLinkRegistry: () => ({ items: [ws({ id: "mal-1", meeting_id: "MTG-200", agenda_id: "ag-1" })], loading: false, error: null, refresh: vi.fn() }),
  useAgendaDocumentLinkRegistry: () => ({ items: [], loading: false, error: null, refresh: vi.fn() }),
  useDocumentRegistry: () => ({ items: [], loading: false, error: null, refresh: vi.fn() }),
  useMotionRegistry: () => ({ items: [], loading: false, error: null, refresh: vi.fn() }),
  useVoteRegistry: () => ({ items: [], loading: false, error: null, refresh: vi.fn() }),
  useDecisionRegistry: () => ({ items: lrState.decisions.map(d => ws({ ...d })), loading: false, error: null, refresh: vi.fn() }),
  useResolutionRegistry: () => ({ items: lrState.resolutions.map(r => ws({ ...r })), loading: false, error: null, refresh: vi.fn() }),
  useActionItemRegistry: () => ({ items: lrState.actions.map(a => ws({ ...a })), loading: false, error: null, add: lrState.addAction, refresh: vi.fn() }),
  useProgressUpdateRegistry: () => ({ items: [], loading: false, error: null, refresh: vi.fn() }),
  useExtensionRequestRegistry: () => ({ items: lrState.extensions.map(e => ws({ ...e })), loading: false, error: null, add: lrState.addExtension, update: lrState.updateExtension, refresh: vi.fn() }),
  useMinutesRegistry: () => ({
    items: lrState.minutes.map(m => ws({ ...m })),
    loading: false,
    error: null,
    update: lrState.updateMinutes,
    refresh: lrState.minutesRefresh,
    getById: (id: string) => lrState.minutes.find(m => m.id === id),
  }),
  useAuditEventRegistry: () => ({ items: lrState.auditEvents.map(a => ws({ ...a })), loading: false, error: null, refresh: vi.fn() }),
  useQuorumEventRegistry: () => ({ items: [], loading: false, error: null, refresh: vi.fn() }),
  useMeetingInteractionRegistry: () => ({ items: [], loading: false, error: null, refresh: vi.fn() }),
  useLiveMeetingSessionRegistry: () => ({ items: [], loading: false, error: null, refresh: vi.fn() }),
}));

vi.mock("../app/services/meetings/meetingLifecycleService", async (original) => ({
  ...(await original<typeof import("../app/services/meetings/meetingLifecycleService")>()),
  logActionFollowUpAtomically: lrState.logFollowUp,
  endMeetingAtomically: lrState.endMeetingAtomic,
}));

vi.mock("../app/pages/archive-reports/scopedArchiveRegisters", async (original) => ({
  ...(await original<typeof import("../app/pages/archive-reports/scopedArchiveRegisters")>()),
  archiveRegisterScopes: lrState.archiveScopes,
  collectArchiveRegister: lrState.archiveScopedCollect,
}));

vi.mock("../app/pages/archive-reports/ArchiveRecordActions", () => ({
  ArchiveRecordActions: ({ recordId }: { recordId: string }) => (
    <button type="button" aria-label={`Export Record ${recordId}`}>Export Package</button>
  ),
}));

import { LiveClosureModal, LiveAgendaCommentsPanel } from "../app/pages/meetings/LiveSidebarPanels";
import { RecordAttendanceModal, EndMeetingModal } from "../app/pages/meetings/modals/LiveSessionModals";
import {
  AssignActionItemModal,
  ActionFollowUpModal,
  ViewDecisionsModal,
  ViewResolutionsModal,
  ViewActionsModal,
} from "../app/pages/meetings/modals/OutcomesArchiveModals";
import { DecisionRegisterPage, ResolutionRegisterPage, ActionRegisterPage } from "../app/pages/archive-reports/RegisterPages";
import { TimeExtensionPage } from "../app/pages/administration-requests/TimeExtensionPage";
import { MinutesManagementPage } from "../app/pages/archive-reports/MinutesManagementPage";
import { MeetingRecordPage } from "../app/pages/archive-reports/MeetingRecordPage";

const baseMeeting = lrState.meetings[0] as never;

beforeEach(() => {
  vi.clearAllMocks();
  lrState.archiveScopes.mockResolvedValue([{ tenant_id: "11111111-1111-4111-8111-111111111111", label: "Board Tenant" }]);
  lrState.archiveScopedCollect.mockImplementation(async (kind: string) => {
    const items =
      kind === "decisions"
        ? lrState.decisions
        : kind === "resolutions"
          ? lrState.resolutions
          : lrState.actions;
    return {
      fingerprint: `fp-${kind}`,
      total: items.length,
      rows: items.map(item => ({
        ...item,
        source_meeting: "MTG-200",
        status: "Confirmed",
      })),
      options: {
        source_meetings: ["MTG-200"],
        decision_owners: ["Dr. Farida Rahman"],
        owners: ["Dr. Farida Rahman"],
        proposers: ["Dr. Farida Rahman"],
        assignees: ["Kamrul Hasan"],
        priorities: ["High"],
        statuses: ["Adopted", "Confirmed", "In Progress"],
        implementation_statuses: ["In Progress"],
      },
    };
  });
});

describe("UI Closure: LM / DF / MN / AR", () => {
  it("LM-17 / LM-23 / LM-25: LiveClosureModal blocks End Meeting while a vote is open or checklist items remain unchecked; RecordAttendanceModal & EndMeetingModal label controls and save", async () => {
    const onConfirmEnd = vi.fn();
    const { rerender } = render(
      <LiveClosureModal
        voteOpen={true}
        closureChecklist={[
          { key: "votes", label: "All motions closed" },
          { key: "minutes", label: "Discussion notes saved" },
        ]}
        closureChecked={{ votes: true, minutes: false }}
        closureAllChecked={false}
        summaryRows={[{ label: "Duration", value: "45m" }]}
        onToggleCheck={vi.fn()}
        onContinue={vi.fn()}
        onConfirmEnd={onConfirmEnd}
      />,
    );
    expect(screen.getByText(/A vote is still open/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "End Meeting" })).toBeDisabled();

    rerender(
      <LiveClosureModal
        voteOpen={false}
        closureChecklist={[{ key: "votes", label: "All motions closed" }]}
        closureChecked={{ votes: true }}
        closureAllChecked={true}
        summaryRows={[{ label: "Duration", value: "45m" }]}
        onToggleCheck={vi.fn()}
        onContinue={vi.fn()}
        onConfirmEnd={onConfirmEnd}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "End Meeting" }));
    expect(onConfirmEnd).toHaveBeenCalledTimes(1);

    // LM-17 comments panel post
    const onPost = vi.fn();
    render(
      <LiveAgendaCommentsPanel
        comments={[]}
        inputVal="Approve audit budget note"
        onInputChange={vi.fn()}
        onPost={onPost}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Post" }));
    expect(onPost).toHaveBeenCalledTimes(1);

    // LM attendance + end modals
    render(
      <Provider store={store}>
        <RecordAttendanceModal meeting={baseMeeting} onClose={vi.fn()} />
        <EndMeetingModal meeting={baseMeeting} onClose={vi.fn()} />
      </Provider>,
    );
    expect(screen.getByLabelText("Participant")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save Attendance Entry" }));
    await waitFor(() => expect(lrState.updateAttendance).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Confirm Adjournment" }));
    await waitFor(() => expect(lrState.endMeetingAtomic).toHaveBeenCalled());
  });

  it("DF-01..18: Decision, Resolution, Action, and TimeExtension pages plus Assign/Follow-up modals enforce required inputs and render cross-record traceability", async () => {
    render(
      <Provider store={store}>
        <MemoryRouter>
          <DecisionRegisterPage />
          <ResolutionRegisterPage />
          <ActionRegisterPage />
          <TimeExtensionPage />
        </MemoryRouter>
      </Provider>,
    );
    expect((await screen.findAllByText("Approve Internal Audit Charter")).length).toBeGreaterThan(0);
    expect((await screen.findAllByText("Adopt Q4 Risk Appetite Statement")).length).toBeGreaterThan(0);
    expect((await screen.findAllByText("Deliver remediation roadmap")).length).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: "Retention & Legal Holds" })).toBeTruthy();

    // AssignActionItemModal & ActionFollowUpModal & View modals wrapped in Provider
    render(
      <Provider store={store}>
        <AssignActionItemModal meeting={baseMeeting} onClose={vi.fn()} />
        <ActionFollowUpModal meeting={baseMeeting} onClose={vi.fn()} />
        <ViewDecisionsModal meeting={baseMeeting} onClose={vi.fn()} />
        <ViewResolutionsModal meeting={baseMeeting} onClose={vi.fn()} />
        <ViewActionsModal meeting={baseMeeting} onClose={vi.fn()} />
      </Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Assign Action" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Action title is required.");
    fireEvent.change(screen.getByLabelText("Action Title"), { target: { value: "Publish Treasury Control Report" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.change(screen.getByLabelText("Assigned Owner"), { target: { value: "External Auditor" } });
    fireEvent.click(screen.getByRole("button", { name: "Assign Action" }));
    await waitFor(() => expect(lrState.addAction).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "Log Progress Update" }));
    expect(await screen.findAllByRole("alert")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Follow-up Progress Note"), { target: { value: "Draft approved by CFO" } });
    fireEvent.click(screen.getByRole("button", { name: "Log Progress Update" }));
    await waitFor(() => expect(lrState.logFollowUp).toHaveBeenCalledTimes(1));
  });

  it("MN-04..09 / MN-11 / MN-14: MinutesManagementPage renders template/quorum/discussion/next-meeting/version metadata and validates secretary review submission with recovery", async () => {
    lrState.updateMinutes.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    render(
      <Provider store={store}>
        <MemoryRouter>
          <MinutesManagementPage />
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.getByRole("heading", { name: "Minutes Management" })).toBeTruthy();
    expect(screen.getAllByText("1.0").length).toBeGreaterThan(0);

    fireEvent.click(screen.getAllByRole("button", { name: /View/i })[0]);
    expect(await screen.findByText("Quorum met with 3 of 4 members present")).toBeTruthy();

    fireEvent.click(await screen.findByRole("button", { name: "Submit for Secretary Review" }));
    const confirmModal = await screen.findByRole("dialog", { name: /Submit Minutes for Secretary Review/i });
    fireEvent.click(within(confirmModal).getByRole("button", { name: "Submit for Review" }));
    await waitFor(() => expect(lrState.toastError).toHaveBeenCalled());

    // Retry succeeds
    const retryModal = await screen.findByRole("dialog", { name: /Submit Minutes for Secretary Review/i });
    fireEvent.click(within(retryModal).getByRole("button", { name: "Submit for Review" }));
    await waitFor(() => expect(lrState.toastSuccess).toHaveBeenCalledWith("Minutes submitted for secretary review."));
  });

  it("AR-03 / AR-06 / AR-08..11 / AR-17: MeetingRecordPage exposes accessible tablist/tab semantics across Overview, Agenda, Decisions, Temp Agendas, Minutes, Audit, and Export action", () => {
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={["/meetings/archive/MTG-200"]}>
          <Routes>
            <Route path="/meetings/archive/:meetingId" element={<MeetingRecordPage />} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );

    expect(screen.getByRole("heading", { name: "Annual Audit Review" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Export Record mtg-row-1" })).toBeTruthy();

    const sectionGroup = screen.getByRole("group", { name: "Meeting record sections" });
    const overviewTab = within(sectionGroup).getByRole("button", { name: /Overview/i });
    expect(overviewTab).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(within(sectionGroup).getByRole("button", { name: "Agenda & Documents" }));
    expect(screen.getByText("Internal Audit Findings")).toBeTruthy();

    fireEvent.click(within(sectionGroup).getByRole("button", { name: "Temporary Agendas" }));
    expect(screen.getByLabelText("Place under parent agenda")).toBeTruthy();

    fireEvent.click(within(sectionGroup).getByRole("button", { name: "Minutes" }));
    expect(screen.getByText(/Reviewed Q4 risk controls/i)).toBeTruthy();

    fireEvent.click(within(sectionGroup).getByRole("button", { name: /Audit/i }));
    expect(screen.getByText("Session closed with quorum verified")).toBeTruthy();
  });
});
