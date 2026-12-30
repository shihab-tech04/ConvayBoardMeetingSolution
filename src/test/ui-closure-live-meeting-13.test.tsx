import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bindEntityWorkspace } from "../app/hooks/entityRecordScope";

const WORKSPACE_TENANT = "11111111-1111-4111-8111-111111111111";
const ws = <T extends object>(row: T): T => bindEntityWorkspace(row, WORKSPACE_TENANT);
// Registries retain their rows between changes. Match that behavior in the test.
const scopedRowsCache = new WeakMap<object, object[]>();
function scopedRows<T extends object>(rows: T[]): T[] {
  let scoped = scopedRowsCache.get(rows);
  if (!scoped) {
    scoped = rows.map(row => ws({ ...row }));
    scopedRowsCache.set(rows, scoped);
  }
  return scoped as T[];
}

const lmState = vi.hoisted(() => ({
  currentUser: { id: "u-chair", name: "Dr. Farida Rahman", email: "chair@convay.example" },
  accessSnapshot: {
    loaded: true,
    is_super_admin: false,
    permissions: [
      "mtg_view",
      "mtg_join",
      "mtg_start",
      "mtg_update",
      "mtg_attendance",
      "min_create",
      "doc_view",
    ],
    effective_permissions: [
      "mtg_view",
      "mtg_join",
      "mtg_start",
      "mtg_update",
      "mtg_attendance",
      "min_create",
      "doc_view",
    ],
    roles: [],
    user_role_ids: [],
    user_assignments: [],
  },
  meetings: [] as Array<Record<string, unknown>>,
  liveSessions: [] as Array<Record<string, unknown>>,
  agendas: [] as Array<Record<string, unknown>>,
  meetingAgendaLinks: [] as Array<Record<string, unknown>>,
  agendaDocLinks: [] as Array<Record<string, unknown>>,
  documents: [] as Array<Record<string, unknown>>,
  participantLinks: [] as Array<Record<string, unknown>>,
  bmsUsers: [] as Array<Record<string, unknown>>,
  participants: [] as Array<Record<string, unknown>>,
  attendance: [] as Array<Record<string, unknown>>,
  decisions: [] as Array<Record<string, unknown>>,
  resolutions: [] as Array<Record<string, unknown>>,
  actions: [] as Array<Record<string, unknown>>,
  motions: [] as Array<Record<string, unknown>>,
  govBodies: [] as Array<Record<string, unknown>>,
  quorumRules: [] as Array<Record<string, unknown>>,
  interactions: [] as Array<Record<string, unknown>>,
  addInteraction: vi.fn(async () => true),
  addAttendance: vi.fn(async () => true),
  updateAttendance: vi.fn(async () => true),
  applyBatch: vi.fn(async (ops: Array<{ entity_key: string; payload: Record<string, unknown> }>) => {
    for (const op of ops) {
      if (op.entity_key === "bms.meetings" && lmState.meetings[0]) {
        Object.assign(scopedRows(lmState.meetings)[0], op.payload);
      }
      if (op.entity_key === "bms.liveSessions" && lmState.liveSessions[0]) {
        Object.assign(scopedRows(lmState.liveSessions)[0], op.payload);
      }
    }
    return { ok: true };
  }),
  refreshMeetings: vi.fn(async () => undefined),
  refreshLiveSessions: vi.fn(async () => undefined),
  refreshInteractions: vi.fn(async () => undefined),
  refreshAttendance: vi.fn(async () => undefined),
  toastInfo: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    info: lmState.toastInfo,
    error: lmState.toastError,
    success: lmState.toastSuccess,
    warning: vi.fn(),
  }),
}));

vi.mock("../app/hooks/useCurrentUser", () => ({
  useCurrentUser: () => lmState.currentUser,
}));

vi.mock("../app/services/supabase/convayAccess", () => ({
  readAccessSnapshot: () => lmState.accessSnapshot,
  useAccessSnapshot: () => lmState.accessSnapshot,
  reloadAccessSnapshot: vi.fn(async () => lmState.accessSnapshot),
  hasAccess: () => true,
}));

vi.mock("../app/services/supabase/convayAuth", () => ({
  convayAuth: {
    applyBatch: lmState.applyBatch,
    forceStartMeeting: vi.fn(async () => ({ ok: true })),
    reopenMeeting: vi.fn(async () => ({ ok: true })),
    registry: vi.fn(async () => ({ records: [] })),
  },
}));

vi.mock("../app/pages/meetings/LiveMeetingMedia", () => ({
  LiveMeetingMedia: () => <div data-testid="mock-live-media" />,
}));

vi.mock("../app/pages/meetings/useRegularMeetingVoting", () => ({
  useRegularMeetingVoting: () => ({
    mode: "legacy",
    workspace: null,
    pending: null,
    execute: vi.fn(),
    busy: false,
    error: null,
    refresh: vi.fn(),
    castVote: vi.fn(),
    createMotion: vi.fn(),
    closeMotion: vi.fn(),
  }),
}));

vi.mock("../app/services/repositories/documentContentStore", () => ({
  documentContentStore: {
    get: vi.fn(async () => null),
    readMetadata: vi.fn(async () => null),
  },
}));

vi.mock("../app/data/bmsUsers", () => ({
  useBmsUserRegistry: () => ({
    items: scopedRows(lmState.bmsUsers),
    loading: false,
    error: null,
    refresh: vi.fn(),
  }),
}));

vi.mock("../app/data/documentWorkspaceData", () => ({
  useDocumentCommentRegistry: () => ({
    items: [],
    loading: false,
    error: null,
    add: vi.fn(async () => true),
    update: vi.fn(async () => true),
    refresh: vi.fn(),
  }),
}));

vi.mock("../app/data/boardMeetingData", async (original) => ({
  ...(await original<typeof import("../app/data/boardMeetingData")>()),
  useMeetingRegistry: () => ({ items: scopedRows(lmState.meetings), loading: false, error: null, refresh: lmState.refreshMeetings }),
  useDecisionRegistry: () => ({ items: scopedRows(lmState.decisions), loading: false, error: null, add: vi.fn(async () => true), refresh: vi.fn() }),
  useActionItemRegistry: () => ({ items: scopedRows(lmState.actions), loading: false, error: null, add: vi.fn(async () => true), refresh: vi.fn() }),
  useMotionRegistry: () => ({ items: scopedRows(lmState.motions), loading: false, error: null, add: vi.fn(async () => true), refresh: vi.fn() }),
  useMinutesRegistry: () => ({ items: [], loading: false, error: null, add: vi.fn(async () => true), refresh: vi.fn() }),
  useResolutionRegistry: () => ({ items: scopedRows(lmState.resolutions), loading: false, error: null, add: vi.fn(async () => true), refresh: vi.fn() }),
  useVoteRegistry: () => ({ items: [], loading: false, error: null, refresh: vi.fn() }),
  useParticipantRegistry: () => ({ items: scopedRows(lmState.participants), loading: false, error: null, refresh: vi.fn() }),
  useAgendaRegistry: () => ({ items: scopedRows(lmState.agendas), loading: false, error: null, refresh: vi.fn() }),
  useMeetingAgendaLinkRegistry: () => ({ items: scopedRows(lmState.meetingAgendaLinks), loading: false, error: null, refresh: vi.fn() }),
  useAgendaDocumentLinkRegistry: () => ({ items: scopedRows(lmState.agendaDocLinks), loading: false, error: null, refresh: vi.fn() }),
  useDocumentRegistry: () => ({ items: scopedRows(lmState.documents), loading: false, error: null, refresh: vi.fn() }),
  useDocumentVersionRegistry: () => ({ items: [], loading: false, error: null, refresh: vi.fn() }),
  useMeetingParticipantLinkRegistry: () => ({ items: scopedRows(lmState.participantLinks), loading: false, error: null, refresh: vi.fn() }),
  useMeetingInteractionRegistry: () => ({ items: scopedRows(lmState.interactions), loading: false, error: null, add: lmState.addInteraction, refresh: lmState.refreshInteractions }),
  useLiveMeetingSessionRegistry: () => ({ items: scopedRows(lmState.liveSessions), loading: false, error: null, refresh: lmState.refreshLiveSessions }),
  useAttendanceRegistry: () => ({ items: scopedRows(lmState.attendance), loading: false, error: null, add: lmState.addAttendance, update: lmState.updateAttendance, refresh: lmState.refreshAttendance }),
  useQuorumEventRegistry: () => ({ items: [], loading: false, error: null, add: vi.fn(async () => true), refresh: vi.fn() }),
  useGovernanceRegistry: () => ({ items: scopedRows(lmState.govBodies), loading: false, error: null, refresh: vi.fn() }),
  useParticipantGroupRegistry: () => ({ items: [], loading: false, error: null, refresh: vi.fn() }),
  useQuorumRuleRegistry: () => ({ items: scopedRows(lmState.quorumRules), loading: false, error: null, refresh: vi.fn() }),
}));

import { LiveMeetingWorkspace } from "../app/pages/meetings/LiveMeetingWorkspace";

const MTG_ID = "MTG-LM13";

function seedInProgress(overrides?: {
  sessionStatus?: "active" | "paused";
  approvalStatus?: string;
  minutesStatus?: "not_started" | "active" | "completed";
  quorumRequired?: string;
  isHost?: boolean;
}) {
  const sessionStatus = overrides?.sessionStatus ?? "active";
  const approvalStatus = overrides?.approvalStatus ?? "In Progress";
  const minutesStatus = overrides?.minutesStatus ?? "active";
  const quorumRequired = overrides?.quorumRequired ?? "2 members";
  const isHost = overrides?.isHost ?? true;

  lmState.currentUser = isHost
    ? { id: "u-chair", name: "Dr. Farida Rahman", email: "chair@convay.example" }
    : { id: "u-obs", name: "Tariq Observer", email: "obs@convay.example" };

  lmState.accessSnapshot = {
    loaded: true,
    is_super_admin: false,
    permissions: isHost
      ? ["mtg_view", "mtg_join", "mtg_start", "mtg_update", "mtg_attendance", "min_create", "doc_view"]
      : ["mtg_view", "mtg_join", "doc_view"],
    effective_permissions: isHost
      ? ["mtg_view", "mtg_join", "mtg_start", "mtg_update", "mtg_attendance", "min_create", "doc_view"]
      : ["mtg_view", "mtg_join", "doc_view"],
    roles: [],
    user_role_ids: [],
    user_assignments: [],
  };

  lmState.meetings = [
    {
      id: "mtg-row-13",
      meeting_id: MTG_ID,
      meeting_title: "Q4 Board Strategy Session",
      committee: "Audit Committee",
      governance_body_id: "gov-audit",
      mode: "Physical",
      chairperson: "u-chair",
      secretary: "u-sec",
      organizer: "u-chair",
      meeting_date: "2026-12-24",
      start_time: "10:00",
      end_time: "12:00",
      approval_status: approvalStatus,
      quorum_required: quorumRequired,
    },
  ];
  lmState.govBodies = [
    { id: "gov-audit", body_id: "gov-audit", body_name: "Audit Committee" },
  ];
  lmState.quorumRules = overrides?.quorumRequired === "5 members"
    ? [{ id: "qr-1", governance_body_id: "gov-audit", body_name: "Audit Committee", quorum_percent: "100%", minimum_members: "5", minimum_members_count: 5, minimum_percentage: 100, status: "Active" }]
    : [{ id: "qr-1", governance_body_id: "gov-audit", body_name: "Audit Committee", quorum_percent: "50%", minimum_members: "1", minimum_members_count: 1, minimum_percentage: 50, status: "Active" }];
  lmState.liveSessions = [
    {
      id: "sess-13",
      meeting_id: MTG_ID,
      session_status: sessionStatus,
      minutes_capture_status: minutesStatus,
    },
  ];
  lmState.bmsUsers = [
    { id: "u-chair", name: "Dr. Farida Rahman", full_name: "Dr. Farida Rahman", email: "chair@convay.example" },
    { id: "u-dir", name: "Kamrul Hasan", full_name: "Kamrul Hasan", email: "dir@convay.example" },
    { id: "u-obs", name: "Tariq Observer", full_name: "Tariq Observer", email: "obs@convay.example" },
  ];
  lmState.participantLinks = [
    { id: "pl-1", meeting_id: MTG_ID, user_id: "u-chair", participant_type: "Chairperson", member_category: "quorum", quorum_eligible: true, voting_eligible: true, is_required: true },
    { id: "pl-2", meeting_id: MTG_ID, user_id: "u-dir", participant_type: "Board Member", member_category: "quorum", quorum_eligible: true, voting_eligible: true, is_required: true },
    { id: "pl-3", meeting_id: MTG_ID, user_id: "u-obs", participant_type: "Observer", member_category: "general", quorum_eligible: false, voting_eligible: false, is_required: false },
  ];
  lmState.participants = [
    { id: "u-chair", meeting_id: MTG_ID, name: "Dr. Farida Rahman", role: "Chairperson", voting_eligible: "Yes", attendance_status: "Present" },
    { id: "u-dir", meeting_id: MTG_ID, name: "Kamrul Hasan", role: "Board Member", voting_eligible: "Yes", attendance_status: "Present" },
  ];
  lmState.attendance = [
    { id: "att-1", meeting_id: MTG_ID, participant_id: "u-chair", participant_name: "Dr. Farida Rahman", attendance_mode: "Present", quorum_eligible: "Yes" },
    { id: "att-2", meeting_id: MTG_ID, participant_id: "u-dir", participant_name: "Kamrul Hasan", attendance_mode: "Present", quorum_eligible: "Yes" },
  ];
  lmState.agendas = [
    { id: "ag-1", agenda_id: "ag-1", meeting_id: MTG_ID, agenda_title: "Annual Budget Approval", title: "Annual Budget Approval", duration: 20, purpose: "Decision", description: "Review FY27 operating budget.", approval_status: "Approved" },
    { id: "ag-2", agenda_id: "ag-2", meeting_id: MTG_ID, agenda_title: "Risk Appetite Review", title: "Risk Appetite Review", duration: 15, purpose: "Discussion", description: "Assess Q4 risk thresholds.", approval_status: "Approved" },
  ];
  lmState.meetingAgendaLinks = [
    { id: "mal-1", meeting_id: MTG_ID, agenda_id: "ag-1", order: 1 },
    { id: "mal-2", meeting_id: MTG_ID, agenda_id: "ag-2", order: 2 },
  ];
  lmState.documents = [
    { id: "doc-1", doc_name: "FY27 Budget Pack.pdf", file_name: "FY27 Budget Pack.pdf", doc_type: "PDF", status: "Approved", meeting_id: MTG_ID },
  ];
  lmState.agendaDocLinks = [
    { id: "adl-1", agenda_id: "ag-1", document_id: "doc-1", meeting_id: MTG_ID },
  ];
  lmState.decisions = [
    { id: "dec-1", decision_id: "DEC-1", decision_title: "FY27 Baseline Approved", source_meeting: MTG_ID, agenda_id: "ag-1", agenda_item: "ag-1", approval_status: "Confirmed" },
  ];
  lmState.resolutions = [];
  lmState.actions = [];
  lmState.motions = [];
  lmState.interactions = [
    {
      id: "msg-prev",
      meeting_id: MTG_ID,
      agenda_id: "ag-1",
      user_id: "u-dir",
      interaction_type: "chat",
      content: "Previous chat from Director",
      metadata: { sender: "Kamrul Hasan", time: "2026-12-24T10:05:00Z" },
      created_at: "2026-12-24T10:05:00Z",
    },
  ];
}

beforeEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.clearAllMocks();
});

describe("UI Closure: LiveMeetingWorkspace 13 remaining LM-* requirements", () => {
  it("LM-08 & LM-15: supports Temporarily Away attendance status and agenda-specific recusal/restore with accessible labels", async () => {
    seedInProgress();
    render(<LiveMeetingWorkspace meetingId={MTG_ID} onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole("tab", { name: /Members/i }));

    const select = await screen.findByLabelText("Attendance status for Dr. Farida Rahman");
    expect(within(select).getByRole("option", { name: "Temporarily Away" })).toBeTruthy();
    fireEvent.change(select, { target: { value: "Temporarily Away" } });
    expect((select as HTMLSelectElement).value).toBe("Temporarily Away");

    const recuseButtons = screen.getAllByRole("button", { name: "Recuse" });
    expect(recuseButtons.length).toBeGreaterThan(0);
    fireEvent.click(recuseButtons[0]);
    expect(await screen.findByText(/Agenda-Recused/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Restore" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(screen.queryByText(/Agenda-Recused/i)).toBeNull());
  });

  it("LM-11: renders quorum-not-met alert banner and enables Adjourn only when quorum is lost", async () => {
    seedInProgress({ quorumRequired: "5 members" });
    render(<LiveMeetingWorkspace meetingId={MTG_ID} onClose={vi.fn()} />);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Quorum not met/i);
    expect(alert.textContent).toMatch(/New votes and formal resolutions remain blocked/i);

    const adjournBtn = screen.getByRole("button", { name: "Adjourn" });
    expect(adjournBtn).not.toBeDisabled();
  });

  it("LM-12, LM-13, LM-14, LM-16 & LM-27: covers agenda navigation, Defer/Skip reason modal, Pause/Resume Notes, Present document mode, and Activity detail tab", async () => {
    seedInProgress({ minutesStatus: "active" });
    render(<LiveMeetingWorkspace meetingId={MTG_ID} onClose={vi.fn()} />);

    // LM-14: Pause / Resume Notes dock control
    const pauseNotesBtn = screen.getByRole("button", { name: "Pause Notes" });
    fireEvent.click(pauseNotesBtn);
    expect(await screen.findByRole("button", { name: "Resume Notes" })).toBeTruthy();
    expect(lmState.toastInfo).toHaveBeenCalledWith(expect.stringMatching(/Local note-taking paused/i));
    fireEvent.click(screen.getByRole("button", { name: "Resume Notes" }));
    expect(await screen.findByRole("button", { name: "Pause Notes" })).toBeTruthy();

    // LM-12: Sidebar agenda navigation
    const nextAgenda = screen.getByRole("button", { name: "Next agenda item" });
    fireEvent.click(nextAgenda);
    expect(screen.getByRole("button", { name: "Previous agenda item" })).not.toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Previous agenda item" }));

    // LM-13: Defer agenda item with reason modal
    fireEvent.click(screen.getByRole("button", { name: "Defer" }));
    const deferDialog = await screen.findByRole("dialog", { name: "Defer Agenda Item" });
    const deferSubmit = within(deferDialog).getByRole("button", { name: "Defer" });
    expect(deferSubmit).toBeDisabled();
    fireEvent.change(within(deferDialog).getByRole("textbox"), { target: { value: "Pending CFO sign-off" } });
    fireEvent.click(deferSubmit);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Defer Agenda Item" })).toBeNull());
    expect(screen.getAllByText(/Deferred/i).length).toBeGreaterThan(0);

    // LM-13: Skip agenda item with reason modal
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    const skipDialog = await screen.findByRole("dialog", { name: "Skip Agenda Item" });
    fireEvent.change(within(skipDialog).getByRole("textbox"), { target: { value: "Covered in pre-read" } });
    fireEvent.click(within(skipDialog).getByRole("button", { name: "Skip" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Skip Agenda Item" })).toBeNull());
    expect(screen.getAllByText(/Skipped/i).length).toBeGreaterThan(0);

    // LM-16 & LM-12 & LM-27: Open agenda detail -> Activity tab & Present mode with accessible prev/next buttons
    fireEvent.click(screen.getAllByText("Annual Budget Approval")[0]);
    const activityTab = await screen.findByRole("button", { name: /Activity/i });
    fireEvent.click(activityTab);
    expect(await screen.findByText("FY27 Baseline Approved")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Details/i }));
    fireEvent.click(await screen.findByRole("button", { name: /▶ Present/i }));
    expect(await screen.findByRole("button", { name: "Previous presented agenda item" })).toBeTruthy();
    const nextPresent = screen.getByRole("button", { name: "Next presented agenda item" });
    fireEvent.click(nextPresent);
    expect(await screen.findByText(/Agenda 2 of 2/i)).toBeTruthy();
  });

  it("LM-18: opens Meeting chat region with accessible input/close controls and persists chat interaction", async () => {
    seedInProgress();
    render(<LiveMeetingWorkspace meetingId={MTG_ID} onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: /chat/i }));
    const chatRegion = await screen.findByRole("region", { name: "Meeting chat" });
    expect(within(chatRegion).getByText("Previous chat from Director")).toBeTruthy();

    const input = within(chatRegion).getByLabelText("Chat message");
    const sendBtn = within(chatRegion).getByRole("button", { name: "Send chat message" });
    expect(sendBtn).toBeDisabled();

    fireEvent.change(input, { target: { value: "Quorum confirmed for Q4 vote." } });
    expect(sendBtn).not.toBeDisabled();
    fireEvent.click(sendBtn);

    await waitFor(() =>
      expect(lmState.addInteraction).toHaveBeenCalledWith(
        expect.objectContaining({
          meeting_id: MTG_ID,
          interaction_type: "chat",
          content: "Quorum confirmed for Q4 vote.",
        }),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Hide workspace panel" }));
    expect(Boolean(screen.queryByRole("region", { name: "Meeting chat" }))).toBe(false);
  });

  it("LM-20, LM-21, LM-22 & LM-24: exposes host lock/fullscreen/pause/break/resume controls and applies canonical SQL transitions", async () => {
    seedInProgress({ sessionStatus: "active", approvalStatus: "In Progress" });
    const { unmount } = render(<LiveMeetingWorkspace meetingId={MTG_ID} onClose={vi.fn()} />);

    // Host Lock / Unlock & Fullscreen accessible labels
    const lockBtn = screen.getByRole("button", { name: "Lock meeting" });
    fireEvent.click(lockBtn);
    expect(await screen.findByRole("button", { name: "Unlock meeting" })).toBeTruthy();

    const fsBtn = screen.getByRole("button", { name: "Enter fullscreen" });
    fireEvent.click(fsBtn);
    expect(await screen.findByRole("button", { name: "Exit fullscreen" })).toBeTruthy();

    // LM-21: Pause meeting
    fireEvent.click(screen.getByRole("button", { name: "Pause meeting" }));
    await waitFor(() =>
      expect(lmState.applyBatch).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ entity_key: "bms.meetings", payload: { approval_status: "Paused" } }),
          expect.objectContaining({ entity_key: "bms.liveSessions", payload: { session_status: "paused" } }),
        ]),
      ),
    );
    // LM-24: Resume returns to In Progress
    const resumeBtn = await screen.findByRole("button", { name: "Resume" });
    fireEvent.click(resumeBtn);
    await waitFor(() =>
      expect(lmState.applyBatch).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ entity_key: "bms.meetings", payload: { approval_status: "In Progress" } }),
          expect.objectContaining({ entity_key: "bms.liveSessions", payload: { session_status: "active" } }),
        ]),
      ),
    );

    // LM-22: Start break
    fireEvent.click(await screen.findByRole("button", { name: "Start break" }));
    await waitFor(() =>
      expect(lmState.applyBatch).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ entity_key: "bms.meetings", payload: { approval_status: "On Break" } }),
          expect.objectContaining({ entity_key: "bms.liveSessions", payload: { session_status: "paused" } }),
        ]),
      ),
    );

    unmount();

    // Non-host observer does not see host control buttons
    seedInProgress({ sessionStatus: "active", approvalStatus: "Not Started", isHost: false });
    window.localStorage.clear();
    render(<LiveMeetingWorkspace meetingId={MTG_ID} onClose={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Pause meeting" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Start break" })).toBeNull();
    expect(screen.queryByRole("button", { name: "End" })).toBeNull();
  });
});
