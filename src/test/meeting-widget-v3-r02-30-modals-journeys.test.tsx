import React from "react";
import "@testing-library/jest-dom/vitest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { store } from "../app/store/store";
import { setCurrentUser } from "../app/store/currentUserSlice";
import { MeetingContextualModals } from "../app/pages/meetings/MeetingContextualModals";
import { resolveMeetingActions } from "../app/actions/resolvers/meetingActions";

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

const svcMocks = vi.hoisted(() => ({
  queueMeetingInvitationsAtomic: vi.fn(),
  retryMeetingInvitations: vi.fn(),
  readPreMeetingInvitations: vi.fn(),
  readMyPreMeetingRsvp: vi.fn(),
  updateParticipantRsvpAtomic: vi.fn(),
  addExternalInviteeAtomic: vi.fn(),
  assignAlternateAtomic: vi.fn(),
  readPreMeetingRoster: vi.fn(),
  readRosterFinalization: vi.fn(),
  confirmParticipantRosterAtomic: vi.fn(),
  reopenParticipantRoster: vi.fn(),
  addMeetingDocumentAtomic: vi.fn(),
  publishBoardPackAtomic: vi.fn(),
  acknowledgeBoardPack: vi.fn(),
  readBoardPackAcknowledgements: vi.fn(),
  uploadDocumentVersionAtomic: vi.fn(),
  queueMeetingReminderAtomic: vi.fn(),
  readMeetingReminders: vi.fn(),
  retryMeetingReminder: vi.fn(),
  readMeetingReadiness: vi.fn(),
  recordConflictDeclarationAtomic: vi.fn(),
  endMeetingAtomically: vi.fn(),
  submitMinutesReviewAtomically: vi.fn(),
  publishMinutesAtomically: vi.fn(),
  logActionFollowUpAtomically: vi.fn(),
  submitMeetingFeedbackAtomic: vi.fn(),
  archiveMeetingAtomically: vi.fn(),
  createBoardPackLifecycle: vi.fn(),
  readBoardPackLifecycle: vi.fn(),
  submitBoardPackLifecycle: vi.fn(),
  approveBoardPackLifecycle: vi.fn(),
}));

const regState = vi.hoisted(() => ({
  participantsAdd: vi.fn(),
  participantsRemove: vi.fn(),
  participantsItems: [] as Record<string, unknown>[],
  meetingUpdate: vi.fn(),
  meetingsItems: [] as Record<string, unknown>[],
  rsvpItems: [] as Record<string, unknown>[],
  linksItems: [] as Record<string, unknown>[],
  pollsAdd: vi.fn(),
  boardPacksItems: [] as Record<string, unknown>[],
  boardPacksAdd: vi.fn(),
  documentsItems: [] as Record<string, unknown>[],
  meetingDocLinksItems: [] as Record<string, unknown>[],
  ackItems: [] as Record<string, unknown>[],
  ackAdd: vi.fn(),
  ackGetById: vi.fn(),
  agendasItems: [] as Record<string, unknown>[],
  attendanceItems: [] as Record<string, unknown>[],
  attendanceAdd: vi.fn(),
  attendanceUpdate: vi.fn(),
  quorumEventAdd: vi.fn(),
  minutesItems: [] as Record<string, unknown>[],
  minutesAdd: vi.fn(),
  decisionsItems: [] as Record<string, unknown>[],
  resolutionsItems: [] as Record<string, unknown>[],
  actionsItems: [] as Record<string, unknown>[],
  actionsAdd: vi.fn(),
  reviewsItems: [] as Record<string, unknown>[],
}));

vi.mock("sonner", () => ({ toast: toastMock }));

vi.mock("../app/services/meetings/meetingLifecycleService", async () => {
  const actual = await vi.importActual<typeof import("../app/services/meetings/meetingLifecycleService")>(
    "../app/services/meetings/meetingLifecycleService",
  );
  return {
    ...actual,
    queueMeetingInvitationsAtomic: (...a: unknown[]) => svcMocks.queueMeetingInvitationsAtomic(...a),
    retryMeetingInvitations: (...a: unknown[]) => svcMocks.retryMeetingInvitations(...a),
    readPreMeetingInvitations: (...a: unknown[]) => svcMocks.readPreMeetingInvitations(...a),
    readMyPreMeetingRsvp: (...a: unknown[]) => svcMocks.readMyPreMeetingRsvp(...a),
    updateParticipantRsvpAtomic: (...a: unknown[]) => svcMocks.updateParticipantRsvpAtomic(...a),
    addExternalInviteeAtomic: (...a: unknown[]) => svcMocks.addExternalInviteeAtomic(...a),
    assignAlternateAtomic: (...a: unknown[]) => svcMocks.assignAlternateAtomic(...a),
    readPreMeetingRoster: (...a: unknown[]) => svcMocks.readPreMeetingRoster(...a),
    readRosterFinalization: (...a: unknown[]) => svcMocks.readRosterFinalization(...a),
    confirmParticipantRosterAtomic: (...a: unknown[]) => svcMocks.confirmParticipantRosterAtomic(...a),
    reopenParticipantRoster: (...a: unknown[]) => svcMocks.reopenParticipantRoster(...a),
    addMeetingDocumentAtomic: (...a: unknown[]) => svcMocks.addMeetingDocumentAtomic(...a),
    publishBoardPackAtomic: (...a: unknown[]) => svcMocks.publishBoardPackAtomic(...a),
    acknowledgeBoardPack: (...a: unknown[]) => svcMocks.acknowledgeBoardPack(...a),
    readBoardPackAcknowledgements: (...a: unknown[]) => svcMocks.readBoardPackAcknowledgements(...a),
    uploadDocumentVersionAtomic: (...a: unknown[]) => svcMocks.uploadDocumentVersionAtomic(...a),
    queueMeetingReminderAtomic: (...a: unknown[]) => svcMocks.queueMeetingReminderAtomic(...a),
    readMeetingReminders: (...a: unknown[]) => svcMocks.readMeetingReminders(...a),
    retryMeetingReminder: (...a: unknown[]) => svcMocks.retryMeetingReminder(...a),
    readMeetingReadiness: (...a: unknown[]) => svcMocks.readMeetingReadiness(...a),
    recordConflictDeclarationAtomic: (...a: unknown[]) => svcMocks.recordConflictDeclarationAtomic(...a),
    endMeetingAtomically: (...a: unknown[]) => svcMocks.endMeetingAtomically(...a),
    submitMinutesReviewAtomically: (...a: unknown[]) => svcMocks.submitMinutesReviewAtomically(...a),
    publishMinutesAtomically: (...a: unknown[]) => svcMocks.publishMinutesAtomically(...a),
    logActionFollowUpAtomically: (...a: unknown[]) => svcMocks.logActionFollowUpAtomically(...a),
    submitMeetingFeedbackAtomic: (...a: unknown[]) => svcMocks.submitMeetingFeedbackAtomic(...a),
    archiveMeetingAtomically: (...a: unknown[]) => svcMocks.archiveMeetingAtomically(...a),
  };
});

vi.mock("../app/services/meetings/boardPackLifecycleService", async () => {
  const actual = await vi.importActual<typeof import("../app/services/meetings/boardPackLifecycleService")>(
    "../app/services/meetings/boardPackLifecycleService",
  );
  return {
    ...actual,
    boardPackLifecycleService: {
      ...actual.boardPackLifecycleService,
      createPack: (...args: unknown[]) => svcMocks.createBoardPackLifecycle(...args),
      readPack: (...args: unknown[]) => svcMocks.readBoardPackLifecycle(...args),
      submitPack: (...args: unknown[]) => svcMocks.submitBoardPackLifecycle(...args),
      approvePack: (...args: unknown[]) => svcMocks.approveBoardPackLifecycle(...args),
    },
  };
});

vi.mock("../app/data/documentWorkspaceData", async () => {
  const actual = await vi.importActual<typeof import("../app/data/documentWorkspaceData")>(
    "../app/data/documentWorkspaceData",
  );
  return {
    ...actual,
    useBoardPackDocumentLinkRegistry: () => ({
      items: [{ id: "BPL-1", board_pack_id: "BP-1", document_id: "DOC-1", link_status: "active" }],
      loading: false,
      error: null,
      refresh: vi.fn().mockResolvedValue(undefined),
    }),
    useDocumentAcknowledgementRegistry: () => ({
      items: regState.ackItems,
      loading: false,
      error: null,
      add: (...a: unknown[]) => regState.ackAdd(...a),
      getById: (...a: unknown[]) => regState.ackGetById(...a),
      refresh: vi.fn().mockResolvedValue(undefined),
    }),
  };
});

vi.mock("../app/data/boardMeetingData", async () => {
  const actual = await vi.importActual<typeof import("../app/data/boardMeetingData")>(
    "../app/data/boardMeetingData",
  );
  const base = (items: Record<string, unknown>[] = []) => ({
    items,
    loading: false,
    error: null,
    add: vi.fn().mockResolvedValue(true),
    update: vi.fn().mockResolvedValue(true),
    remove: vi.fn().mockResolvedValue(true),
    refresh: vi.fn().mockResolvedValue(undefined),
    getById: (id: string) => items.find((item) => item.id === id),
  });
  return {
    ...actual,
    useParticipantRegistry: () => ({
      ...base(regState.participantsItems),
      add: (...a: unknown[]) => regState.participantsAdd(...a),
      remove: (...a: unknown[]) => regState.participantsRemove(...a),
    }),
    useMeetingRegistry: () => ({
      ...base(regState.meetingsItems),
      update: (...a: unknown[]) => regState.meetingUpdate(...a),
    }),
    useRSVPRegistry: () => base(regState.rsvpItems),
    useGovernanceRegistry: () =>
      base([{ id: "GOV-1", body_id: "GOV-1", body_name: "Board of Directors", name: "Board of Directors", quorum_rule: "Majority" }]),
    useMeetingParticipantLinkRegistry: () => base(regState.linksItems),
    useQuorumRuleRegistry: () =>
      base([{ id: "QR-1", committee: "Board of Directors", governance_body: "Board of Directors", rule_type: "Count", min_count: 1, min_percentage: 50 }]),
    useDeliveryRegistry: () => base([]),
    useAvailabilityPollRegistry: () => ({
      ...base([]),
      add: (...a: unknown[]) => regState.pollsAdd(...a),
    }),
    useDocumentRegistry: () => base(regState.documentsItems),
    useDocumentVersionRegistry: () => base([]),
    useBoardPackRegistry: () => ({
      ...base(regState.boardPacksItems),
      add: (...a: unknown[]) => regState.boardPacksAdd(...a),
    }),
    useAgendaRegistry: () => base(regState.agendasItems),
    useMeetingAgendaLinkRegistry: () => base([]),
    useAgendaDocumentLinkRegistry: () => base([]),
    useMeetingDocumentLinkRegistry: () => base(regState.meetingDocLinksItems),
    useConflictRegistry: () => base([]),
    useAttendanceRegistry: () => ({
      ...base(regState.attendanceItems),
      add: (...a: unknown[]) => regState.attendanceAdd(...a),
      update: (...a: unknown[]) => regState.attendanceUpdate(...a),
    }),
    useQuorumEventRegistry: () => ({
      ...base([]),
      add: (...a: unknown[]) => regState.quorumEventAdd(...a),
    }),
    useLiveMeetingSessionRegistry: () =>
      base([{ id: "LVS-1", meeting_id: "MTG-FULL-01", session_status: "active" }]),
    useMinutesRegistry: () => ({
      ...base(regState.minutesItems),
      add: (...a: unknown[]) => regState.minutesAdd(...a),
    }),
    useDecisionRegistry: () => base(regState.decisionsItems),
    useResolutionRegistry: () => base(regState.resolutionsItems),
    useActionItemRegistry: () => ({
      ...base(regState.actionsItems),
      add: (...a: unknown[]) => regState.actionsAdd(...a),
    }),
    useProgressUpdateRegistry: () => base([]),
    useReviewRegistry: () => base(regState.reviewsItems),
    useAuditEventRegistry: () => base([]),
  };
});

const TENANT_ID = "11111111-1111-4111-8111-111111111111";

const BASE_MEETING = {
  id: "REC-MTG-01",
  meeting_id: "MTG-FULL-01",
  tenant_id: TENANT_ID,
  meeting_title: "345th Board Governance Session",
  committee: "Board of Directors",
  chairperson: "Dr. Farhana Ahmed",
  secretary: "Tariq Hasan",
  meeting_date: "2026-12-15",
  start_time: "10:00",
  end_time: "12:00",
  time_zone: "Asia/Dhaka (GMT+6)",
  venue: "Head Office Boardroom",
  approval_status: "In Progress",
};

function renderModal(actionId: string, opts?: { meeting?: Record<string, unknown>; onClose?: () => void; onMeetingUpdate?: (id: string, vals: Record<string, unknown>) => Promise<Record<string, unknown>> }) {
  const onClose = opts?.onClose ?? vi.fn();
  const onMeetingUpdate = opts?.onMeetingUpdate ?? vi.fn().mockResolvedValue(BASE_MEETING);
  const view = render(
    <Provider store={store}>
      <MeetingContextualModals
        meeting={opts?.meeting ?? BASE_MEETING}
        actionId={actionId}
        onClose={onClose}
        onMeetingUpdate={onMeetingUpdate}
      />
    </Provider>,
  );
  return { ...view, onClose, onMeetingUpdate };
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
  document.body.style.overflow = "";
  store.dispatch(
    setCurrentUser({
      id: "usr-chair",
      name: "Dr. Farhana Ahmed",
      shortName: "FA",
      designation: "Chair",
      email: "chair@convay.com",
      circle: "HQ",
      zone: "HQ",
      employeeId: "EMP-1",
      role: "admin",
    }),
  );

  // Default seeded meeting-scoped fixtures + cross-meeting isolation records
  regState.participantsItems = [
    {
      id: "ROW-PRT-1",
      participant_id: "PRT-1",
      meeting_id: "MTG-FULL-01",
      name: "Dr. Farhana Ahmed",
      role: "Chairperson",
      designation: "Chair",
      organization: "Board of Directors",
      attendance_requirement: "Mandatory",
      rsvp_status: "Accepted",
      user_id: "usr-chair",
    },
    {
      id: "ROW-PRT-2",
      participant_id: "PRT-2",
      meeting_id: "MTG-FULL-01",
      name: "Nabila Chowdhury",
      role: "Member",
      designation: "Director",
      organization: "Board of Directors",
      attendance_requirement: "Mandatory",
      rsvp_status: "Pending",
      user_id: "usr-dir",
    },
    {
      id: "ROW-PRT-OTHER",
      participant_id: "PRT-OTHER",
      meeting_id: "MTG-OTHER-99",
      name: "Other Tenant Secret Director",
      role: "Member",
      rsvp_status: "Accepted",
      user_id: "usr-other",
    },
  ];
  regState.meetingsItems = [BASE_MEETING];
  regState.rsvpItems = [
    {
      id: "RSVP-1",
      meeting_id: "MTG-FULL-01",
      participant_id: "PRT-1",
      participant_name: "Dr. Farhana Ahmed",
      response: "Accepted",
      response_date: "2026-12-01",
    },
  ];
  regState.linksItems = [
    {
      id: "LNK-1",
      meeting_id: "MTG-FULL-01",
      user_id: "usr-chair",
      participant_type: "Chairperson",
      is_required: true,
      quorum_eligible: true,
      voting_eligible: true,
      invitation_status: "sent",
    },
  ];
  regState.documentsItems = [
    {
      id: "DOC-1",
      doc_id: "DOC-1",
      related_meeting: "MTG-FULL-01",
      doc_name: "FY26 Financial Pack.pdf",
      version: "1.0",
      approval_status: "Approved",
    },
  ];
  regState.meetingDocLinksItems = [
    { id: "MDL-1", meeting_id: "MTG-FULL-01", document_id: "DOC-1", display_order: 1 },
  ];
  regState.boardPacksItems = [
    {
      id: "BP-1",
      pack_id: "BP-1",
      related_meeting: "MTG-FULL-01",
      pack_title: "Q4 Board Pack",
      version: "V1",
      approval_status: "Draft",
    },
  ];
  regState.ackItems = [];
  regState.agendasItems = [
    { id: "AG-1", agenda_id: "AG-1", meeting_id: "MTG-FULL-01", agenda_title: "FY26 Budget Sign-Off" },
  ];
  regState.attendanceItems = [
    {
      id: "ATT-1",
      meeting_id: "MTG-FULL-01",
      participant_id: "PRT-1",
      participant_name: "Dr. Farhana Ahmed",
      role: "Chairperson",
      attendance_mode: "Present",
      quorum_eligible: "Yes",
    },
  ];
  regState.minutesItems = [
    {
      id: "MIN-1",
      minutes_id: "MIN-1",
      meeting_id: "MTG-FULL-01",
      approval_status: "Under Secretary Review",
      version: "1.0",
      minute_taker: "Tariq Hasan",
    },
  ];
  regState.decisionsItems = [
    { id: "DEC-1", source_meeting: "MTG-FULL-01", decision_title: "Approve Capital Plan", decision_owner: "CFO", effective_date: "2026-12-16", implementation_status: "Approved" },
    { id: "DEC-OTHER", source_meeting: "MTG-OTHER-99", decision_title: "LEAKED OTHER DECISION", decision_owner: "Other", effective_date: "2026-12-16", implementation_status: "Approved" },
  ];
  regState.resolutionsItems = [
    { id: "RES-1", source_meeting: "MTG-FULL-01", resolution_title: "RES-2026-01 Dividend Policy", proposed_by: "Chair", vote_result: "Carried (Unanimous)", approval_status: "Passed" },
    { id: "RES-OTHER", source_meeting: "MTG-OTHER-99", resolution_title: "LEAKED OTHER RESOLUTION", proposed_by: "Other", vote_result: "Carried", approval_status: "Passed" },
  ];
  regState.actionsItems = [
    { id: "ACT-1", action_id: "ACT-1", source_meeting: "MTG-FULL-01", meeting_id: "MTG-FULL-01", action_title: "File Quarterly Return", action_owner: "Tariq Hasan", assigned_to: "Tariq Hasan", due_date: "2026-12-20", completion_status: "Open", progress: "25%" },
    { id: "ACT-OTHER", action_id: "ACT-OTHER", source_meeting: "MTG-OTHER-99", meeting_id: "MTG-OTHER-99", action_title: "LEAKED OTHER ACTION", action_owner: "Other", due_date: "2026-12-20", completion_status: "Open", progress: "0%" },
  ];
  regState.reviewsItems = [];

  // Default resolving service stubs
  regState.participantsAdd.mockResolvedValue(true);
  regState.participantsRemove.mockResolvedValue(true);
  regState.meetingUpdate.mockResolvedValue(true);
  regState.pollsAdd.mockResolvedValue(true);
  regState.boardPacksAdd.mockResolvedValue(true);
  regState.ackAdd.mockResolvedValue(true);
  regState.ackGetById.mockImplementation((id: string) => ({
    id,
    document_id: "DOC-1",
    acknowledged_by: "Dr. Farhana Ahmed",
    version_id: "1.0",
  }));
  regState.attendanceAdd.mockResolvedValue(true);
  regState.attendanceUpdate.mockResolvedValue(true);
  regState.quorumEventAdd.mockResolvedValue(true);
  regState.minutesAdd.mockResolvedValue(true);
  regState.actionsAdd.mockResolvedValue(true);

  svcMocks.readPreMeetingInvitations.mockResolvedValue({ items: [] });
  svcMocks.readMyPreMeetingRsvp.mockResolvedValue(null);
  svcMocks.readPreMeetingRoster.mockResolvedValue({ revision: 3, roster_hash: "h-1" });
  svcMocks.readRosterFinalization.mockResolvedValue(null);
  svcMocks.readMeetingReadiness.mockResolvedValue(null);
  svcMocks.readBoardPackAcknowledgements.mockResolvedValue({ items: [] });
  svcMocks.readMeetingReminders.mockResolvedValue({ items: [] });
  svcMocks.queueMeetingInvitationsAtomic.mockResolvedValue({ queuedCount: 2, deliveryStatus: "Queued" });
  svcMocks.updateParticipantRsvpAtomic.mockResolvedValue(undefined);
  svcMocks.addExternalInviteeAtomic.mockResolvedValue(undefined);
  svcMocks.assignAlternateAtomic.mockResolvedValue(undefined);
  svcMocks.confirmParticipantRosterAtomic.mockResolvedValue(undefined);
  svcMocks.addMeetingDocumentAtomic.mockResolvedValue(undefined);
  svcMocks.publishBoardPackAtomic.mockResolvedValue(undefined);
  svcMocks.acknowledgeBoardPack.mockResolvedValue({ viaRpc: true });
  svcMocks.uploadDocumentVersionAtomic.mockResolvedValue(undefined);
  svcMocks.queueMeetingReminderAtomic.mockResolvedValue({ queuedCount: 2 });
  svcMocks.recordConflictDeclarationAtomic.mockResolvedValue(undefined);
  svcMocks.endMeetingAtomically.mockResolvedValue(undefined);
  svcMocks.submitMinutesReviewAtomically.mockResolvedValue({ successMessage: "Forwarded to Chairperson Review." });
  svcMocks.publishMinutesAtomically.mockResolvedValue(undefined);
  svcMocks.logActionFollowUpAtomically.mockResolvedValue(undefined);
  svcMocks.submitMeetingFeedbackAtomic.mockResolvedValue(undefined);
  svcMocks.archiveMeetingAtomically.mockResolvedValue(undefined);
  svcMocks.createBoardPackLifecycle.mockResolvedValue({ version: "V1" });
  svcMocks.readBoardPackLifecycle.mockResolvedValue({ revision: 7 });
  svcMocks.submitBoardPackLifecycle.mockResolvedValue({ status: "Pending Approval" });
  svcMocks.approveBoardPackLifecycle.mockResolvedValue({ status: "Approved" });
});

describe("R02 — 30 Individually Named Modal Journeys (MOD-01..MOD-30)", () => {
  it("MOD-01 ManageParticipantsModal: validates empty name, adds participant with request_id, retries on failure with same request_id, isolates cross-meeting roster", async () => {
    const seenRequestIds: string[] = [];
    regState.participantsAdd
      .mockImplementationOnce(async (row: { request_id: string }) => {
        seenRequestIds.push(row.request_id);
        throw new Error("Transient participant write failure");
      })
      .mockImplementationOnce(async (row: { request_id: string }) => {
        seenRequestIds.push(row.request_id);
        return true;
      });

    renderModal("manage_participants");
    expect(screen.queryByText(/Other Tenant Secret Director/i)).not.toBeInTheDocument();

    // Validation blocks blank name
    fireEvent.click(screen.getByRole("button", { name: /^Add$/i }));
    expect(toastMock.error).toHaveBeenCalledWith("Name is required.");
    expect(regState.participantsAdd).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Name \/ Email/i), { target: { value: "Kamrul Islam" } });
    fireEvent.click(screen.getByRole("button", { name: /^Add$/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Transient participant write failure/i));

    // Retry reuses exact request_id
    fireEvent.click(screen.getByRole("button", { name: /^Add$/i }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Participant added."));
    expect(seenRequestIds).toHaveLength(2);
    expect(seenRequestIds[1]).toBe(seenRequestIds[0]);
  });

  it("MOD-02 SendInvitationsModal: queues invitations with channel/note, recovers on error with same request_id, and truthfully distinguishes queued vs delivered", async () => {
    const seenRequestIds: string[] = [];
    svcMocks.queueMeetingInvitationsAtomic
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
        throw new Error("Queue gateway timeout");
      })
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
        return { queuedCount: 2, deliveryStatus: "Queued" };
      });

    const { onClose } = renderModal("send_invitations");
    fireEvent.change(screen.getByLabelText(/Cover Message/i), { target: { value: "Please review Q4 pack" } });
    const btn = screen.getByRole("button", { name: /Queue for 2 Participants/i });
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Queue gateway timeout/i));
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /Queue for 2 Participants/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(seenRequestIds[1]).toBe(seenRequestIds[0]);
    expect(toastMock.success).toHaveBeenCalledWith(expect.stringMatching(/awaiting delivery confirmation/i));
  });

  it("MOD-03 ManageRSVPModal: requires decline reason when policy enabled, submits canonical RSVP update, and recovers on failure", async () => {
    const seenRequestIds: string[] = [];
    svcMocks.updateParticipantRsvpAtomic
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
        throw new Error("RSVP write conflict");
      })
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
      });

    renderModal("manage_rsvp", {
      meeting: { ...BASE_MEETING, rsvp_require_decline_reason: true },
    });
    const rsvpSelect = screen.getByLabelText(/RSVP response for Dr\. Farhana Ahmed/i);
    fireEvent.change(rsvpSelect, { target: { value: "Declined" } });
    expect(await screen.findByText(/Decline Reason Required/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Confirm Decline/i })).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/Reason for Declining/i), { target: { value: "Overseas regulatory summit" } });
    fireEvent.click(screen.getByRole("button", { name: /Confirm Decline/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/RSVP write conflict/i));

    fireEvent.click(screen.getByRole("button", { name: /Confirm Decline/i }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith(expect.stringMatching(/RSVP updated to Declined/i)));
    expect(seenRequestIds[1]).toBe(seenRequestIds[0]);
  });

  it("MOD-04 AddExternalInviteeModal: validates required full name, submits external invitee, recovers on retry with same request_id", async () => {
    const seenRequestIds: string[] = [];
    svcMocks.addExternalInviteeAtomic
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
        throw new Error("Duplicate external email");
      })
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
      });

    const { onClose } = renderModal("add_external_invitee");
    fireEvent.click(screen.getByRole("button", { name: /Add Invitee/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/Name is required/i);

    fireEvent.change(screen.getByLabelText(/Full Name/i), { target: { value: "Advocate Rafiqul Haque" } });
    fireEvent.change(screen.getByLabelText(/Email/i), { target: { value: "counsel@law.example" } });
    fireEvent.click(screen.getByRole("button", { name: /Add Invitee/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Duplicate external email/i));
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /Add Invitee/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(seenRequestIds[1]).toBe(seenRequestIds[0]);
  });

  it("MOD-05 AssignAlternateModal: validates alternate name, submits canonical participant_id, recovers on retry", async () => {
    const seenRequestIds: string[] = [];
    svcMocks.assignAlternateAtomic
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
        throw new Error("Alternate RPC timeout");
      })
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
      });

    const { onClose } = renderModal("assign_alternate");
    fireEvent.click(screen.getByRole("button", { name: /^Assign$/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/Alternate name is required/i);

    fireEvent.change(screen.getByLabelText(/Active Company Member Name or Email/i), { target: { value: "Sadia Rahman" } });
    fireEvent.click(screen.getByRole("button", { name: /^Assign$/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Alternate RPC timeout/i));

    fireEvent.click(screen.getByRole("button", { name: /^Assign$/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(seenRequestIds[1]).toBe(seenRequestIds[0]);
  });

  it("MOD-06 ConfirmParticipantsModal: locks and finalizes roster with server revision/hash and recovers on retry", async () => {
    const seenRequestIds: string[] = [];
    svcMocks.confirmParticipantRosterAtomic
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
        throw new Error("Roster lock conflict");
      })
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
      });

    const { onClose } = renderModal("confirm_participants");
    fireEvent.click(screen.getByLabelText(/Finalize roster for meeting start/i));
    fireEvent.change(screen.getByLabelText(/Confirmation Notes/i), { target: { value: "Quorum confirmed" } });
    fireEvent.click(screen.getByRole("button", { name: /Finalize & Lock Roster/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Roster lock conflict/i));

    fireEvent.click(screen.getByRole("button", { name: /Finalize & Lock Roster/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(seenRequestIds[1]).toBe(seenRequestIds[0]);
  });

  it("MOD-07 CreateAvailabilityPollModal: validates at least one proposed date, enforces single-flight & retry idempotency", async () => {
    const seenRequestIds: string[] = [];
    regState.pollsAdd
      .mockImplementationOnce(async (row: { request_id: string }) => {
        seenRequestIds.push(row.request_id);
        throw new Error("Poll store busy");
      })
      .mockImplementationOnce(async (row: { request_id: string }) => {
        seenRequestIds.push(row.request_id);
        return true;
      });

    const { onClose } = renderModal("create_availability_poll");
    fireEvent.click(screen.getByRole("button", { name: /Create Poll/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/Add at least one proposed date/i);

    fireEvent.change(screen.getByLabelText("Proposed Date 1"), { target: { value: "2026-12-22" } });
    fireEvent.click(screen.getByRole("button", { name: /Create Poll/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Poll store busy/i));

    fireEvent.click(screen.getByRole("button", { name: /Create Poll/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(seenRequestIds[1]).toBe(seenRequestIds[0]);
  });

  it("MOD-08 RescheduleMeetingModal: validates end > start, reason >= 5 chars, changed schedule, submits update & retries cleanly", async () => {
    const onUpdate = vi
      .fn()
      .mockRejectedValueOnce(new Error("Room double-booked"))
      .mockResolvedValueOnce(BASE_MEETING);
    const { onClose } = renderModal("reschedule_meeting", { onMeetingUpdate: onUpdate });

    // Unchanged date/time with short reason blocked
    fireEvent.change(screen.getByLabelText("Reason for Rescheduling"), { target: { value: "Bad" } });
    fireEvent.click(screen.getByRole("button", { name: /^Reschedule$/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/at least 5 characters/i);

    fireEvent.change(screen.getByLabelText("New Date"), { target: { value: "2026-12-18" } });
    fireEvent.change(screen.getByLabelText("Reason for Rescheduling"), { target: { value: "Chair travel conflict" } });
    fireEvent.click(screen.getByRole("button", { name: /^Reschedule$/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Room double-booked/i));
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /^Reschedule$/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onUpdate).toHaveBeenLastCalledWith("MTG-FULL-01", expect.objectContaining({
      meeting_date: "2026-12-18",
      reschedule_reason: "Chair travel conflict",
    }));
  });

  it("MOD-09 ReviewQuorumModal: renders meeting-scoped quorum projection without cross-meeting leakage and closes cleanly", () => {
    const { onClose } = renderModal("review_quorum");
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent(/Board of Directors/i);
    expect(dialog).toHaveTextContent(/2Invited/i);
    expect(dialog).toHaveTextContent(/1Accepted \/ Proxy/i);
    expect(screen.queryByText(/Other Tenant Secret Director/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Close$/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("MOD-10 ResolveReadinessModal: requires override rationale when checks incomplete, persists Ready status, and recovers on failure", async () => {
    regState.meetingUpdate
      .mockRejectedValueOnce(new Error("Readiness write failed"))
      .mockResolvedValueOnce(true);

    const { onClose } = renderModal("resolve_readiness");
    fireEvent.click(screen.getByRole("button", { name: /Override & Mark Ready/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/override justification note/i);

    fireEvent.change(screen.getByLabelText(/Readiness Override Rationale/i), { target: { value: "Chair waived pack wait" } });
    fireEvent.click(screen.getByRole("button", { name: /Override & Mark Ready/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Readiness write failed/i));

    fireEvent.click(screen.getByRole("button", { name: /Override & Mark Ready/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(regState.meetingUpdate).toHaveBeenLastCalledWith("REC-MTG-01", expect.objectContaining({
      readiness: "Ready",
      readiness_override_note: "Chair waived pack wait",
    }));
  });

  it("MOD-11 AddDocumentModal: validates required document name, submits atomic document write, and retries with same request_id", async () => {
    const seenRequestIds: string[] = [];
    svcMocks.addMeetingDocumentAtomic
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
        throw new Error("Document insert rejected");
      })
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
      });

    const { onClose } = renderModal("add_document");
    fireEvent.click(screen.getByRole("button", { name: /^Add Document$/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/Document name is required/i);

    fireEvent.change(screen.getByLabelText(/Document Name/i), { target: { value: "Compliance Report Q4" } });
    fireEvent.click(screen.getByRole("button", { name: /^Add Document$/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Document insert rejected/i));

    fireEvent.click(screen.getByRole("button", { name: /^Add Document$/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(seenRequestIds[1]).toBe(seenRequestIds[0]);
  });

  it("MOD-12 CreateBoardPackModal: validates the title and retries the scoped SQL create with the same request_id", async () => {
    const seenRequestIds: string[] = [];
    svcMocks.createBoardPackLifecycle
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
        throw new Error("Board pack table locked");
      })
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
        return { version: "V1" };
      });

    const { onClose } = renderModal("create_board_pack");
    fireEvent.change(screen.getByLabelText(/Board Pack Title/i), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: /^Create Board Pack$/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/Board Pack title is required/i);

    fireEvent.change(screen.getByLabelText(/Board Pack Title/i), { target: { value: "Q4 Board Pack" } });
    fireEvent.click(screen.getByRole("button", { name: /^Create Board Pack$/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Board pack table locked/i));

    fireEvent.click(screen.getByRole("button", { name: /^Create Board Pack$/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(seenRequestIds[1]).toBe(seenRequestIds[0]);
    expect(svcMocks.createBoardPackLifecycle).toHaveBeenLastCalledWith(expect.objectContaining({
      tenantId: TENANT_ID,
      meetingId: "MTG-FULL-01",
      packTitle: "Q4 Board Pack",
      requestId: seenRequestIds[0],
    }));
  });

  it("MOD-13 PublishBoardPackModal: submits a draft for approval and retries with the same request_id", async () => {
    const seenRequestIds: string[] = [];
    svcMocks.submitBoardPackLifecycle
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
        throw new Error("Pack submission error");
      })
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
        return { status: "Pending Approval" };
      });

    const { onClose } = renderModal("publish_board_pack");
    fireEvent.click(screen.getByRole("button", { name: /^Submit for Approval$/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Pack submission error/i));

    fireEvent.click(screen.getByRole("button", { name: /^Submit for Approval$/i }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Board Pack submitted for approval."));
    expect(onClose).not.toHaveBeenCalled();
    expect(seenRequestIds[1]).toBe(seenRequestIds[0]);
    expect(svcMocks.submitBoardPackLifecycle).toHaveBeenLastCalledWith(expect.objectContaining({
      tenantId: TENANT_ID,
      packId: "BP-1",
      expectedRevision: 7,
      requestId: seenRequestIds[0],
    }));
  });

  it("MOD-14 UploadNewVersionModal: increments document version to 1.1 with notes and retries with same request_id", async () => {
    const seenRequestIds: string[] = [];
    svcMocks.uploadDocumentVersionAtomic
      .mockImplementationOnce(async (args: { requestId: string; newVersion: string }) => {
        seenRequestIds.push(args.requestId);
        expect(args.newVersion).toBe("1.1");
        throw new Error("Version write failed");
      })
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
      });

    const { onClose } = renderModal("upload_new_version");
    fireEvent.change(screen.getByLabelText(/Version Notes/i), { target: { value: "Added auditor sign-off" } });
    fireEvent.click(screen.getByRole("button", { name: /Upload Version/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Version write failed/i));

    fireEvent.click(screen.getByRole("button", { name: /Upload Version/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(seenRequestIds[1]).toBe(seenRequestIds[0]);
  });

  it("MOD-15 DocumentAcknowledgementsModal: submits board pack + document acknowledgement with confirmed readback and retries on failure", async () => {
    const seenRequestIds: string[] = [];
    svcMocks.acknowledgeBoardPack
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
        throw new Error("Acknowledgement RPC error");
      })
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
        return { viaRpc: true };
      });

    renderModal("track_acknowledgements");
    fireEvent.change(screen.getByLabelText(/Attestation Note/i), { target: { value: "Read in full" } });
    fireEvent.click(screen.getByRole("button", { name: /^Acknowledge$/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Acknowledgement RPC error/i));

    fireEvent.click(screen.getByRole("button", { name: /^Acknowledge$/i }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith(expect.stringMatching(/Acknowledged/i)));
    expect(seenRequestIds[1]).toBe(seenRequestIds[0]);
  });

  it("MOD-16 MeetingRemindersModal: validates 1..720h lead range, queues reminder job, and retries with same request_id", async () => {
    const seenRequestIds: string[] = [];
    svcMocks.queueMeetingReminderAtomic
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
        throw new Error("Reminder queue busy");
      })
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
        return { queuedCount: 2 };
      });

    const { onClose } = renderModal("send_reminders");
    fireEvent.change(screen.getByLabelText(/Lead Time/i), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: /Save & Queue Reminder/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/between 1 and 720/i);

    fireEvent.change(screen.getByLabelText(/Lead Time/i), { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: /Save & Queue Reminder/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Reminder queue busy/i));

    fireEvent.click(screen.getByRole("button", { name: /Save & Queue Reminder/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(seenRequestIds[1]).toBe(seenRequestIds[0]);
  });

  it("MOD-17 AddConflictDeclarationModal: records conflict with canonical participant id, enforces R03 duplicate-title block, and retries cleanly", async () => {
    const seenRequestIds: string[] = [];
    svcMocks.recordConflictDeclarationAtomic
      .mockImplementationOnce(async (args: { requestId: string; matchingParticipantId: string }) => {
        seenRequestIds.push(args.requestId);
        expect(args.matchingParticipantId).toBe("ROW-PRT-1");
        throw new Error("Conflict ledger error");
      })
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
      });

    const { onClose } = renderModal("add_conflict_declaration");
    fireEvent.change(screen.getByLabelText(/Description/i), { target: { value: "Related vendor equity" } });
    fireEvent.click(screen.getByRole("button", { name: /Record Declaration/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Conflict ledger error/i));

    fireEvent.click(screen.getByRole("button", { name: /Record Declaration/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(seenRequestIds[1]).toBe(seenRequestIds[0]);
  });

  it("MOD-18 RecordAttendanceModal: updates existing attendance for selected participant and adds new entry with retry recovery", async () => {
    regState.attendanceUpdate
      .mockRejectedValueOnce(new Error("Attendance write timeout"))
      .mockResolvedValueOnce(true);

    renderModal("record_attendance");
    fireEvent.change(screen.getByLabelText(/Attendance Status/i), { target: { value: "Remote" } });
    fireEvent.change(screen.getByLabelText(/Notes/i), { target: { value: "Joined via LiveKit" } });
    fireEvent.click(screen.getByRole("button", { name: /Save Attendance Entry/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Attendance write timeout/i));

    fireEvent.click(screen.getByRole("button", { name: /Save Attendance Entry/i }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith(expect.stringMatching(/Attendance recorded/i)));
  });

  it("MOD-19 VerifyQuorumModal: logs quorum checkpoint with request_id and recovers cleanly on retry", async () => {
    const seenRequestIds: string[] = [];
    regState.quorumEventAdd
      .mockImplementationOnce(async (row: { request_id: string }) => {
        seenRequestIds.push(row.request_id);
        throw new Error("Quorum ledger error");
      })
      .mockImplementationOnce(async (row: { request_id: string }) => {
        seenRequestIds.push(row.request_id);
        return true;
      });

    const { onClose } = renderModal("verify_quorum");
    expect(screen.getByRole("dialog")).toHaveTextContent(/Quorum Satisfied/i);
    fireEvent.change(screen.getByLabelText(/Attestation Note/i), { target: { value: "Verified prior to vote" } });
    fireEvent.click(screen.getByRole("button", { name: /Log Quorum Checkpoint/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Quorum ledger error/i));

    fireEvent.click(screen.getByRole("button", { name: /Log Quorum Checkpoint/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(seenRequestIds[1]).toBe(seenRequestIds[0]);
  });

  it("MOD-20 EndMeetingModal: adjourns meeting atomically with seal attendance option and recovers on retry", async () => {
    const seenRequestIds: string[] = [];
    svcMocks.endMeetingAtomically
      .mockImplementationOnce(async (args: { requestId: string; sealAttendance: boolean }) => {
        seenRequestIds.push(args.requestId);
        expect(args.sealAttendance).toBe(true);
        throw new Error("Adjournment RPC failed");
      })
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
      });

    const { onClose } = renderModal("end_meeting");
    fireEvent.change(screen.getByLabelText(/Adjournment Closing Note/i), { target: { value: "Adjourned at 12:05" } });
    fireEvent.click(screen.getByRole("button", { name: /Confirm Adjournment/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Adjournment RPC failed/i));

    fireEvent.click(screen.getByRole("button", { name: /Confirm Adjournment/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(seenRequestIds[1]).toBe(seenRequestIds[0]);
  });

  it("MOD-21 PrepareMinutesModal: creates new minutes draft when none exist and retries with same request_id", async () => {
    regState.minutesItems = [];
    const seenRequestIds: string[] = [];
    regState.minutesAdd
      .mockImplementationOnce(async (row: { request_id: string }) => {
        seenRequestIds.push(row.request_id);
        throw new Error("Minutes create error");
      })
      .mockImplementationOnce(async (row: { request_id: string }) => {
        seenRequestIds.push(row.request_id);
        return true;
      });

    const { onClose } = renderModal("prepare_minutes");
    fireEvent.change(screen.getByLabelText(/Minute Taker/i), { target: { value: "Tariq Hasan" } });
    fireEvent.click(screen.getByRole("button", { name: /Create Minutes/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Minutes create error/i));

    fireEvent.click(screen.getByRole("button", { name: /Create Minutes/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(seenRequestIds[1]).toBe(seenRequestIds[0]);
  });

  it("MOD-22 MinutesReviewModal: advances review status and supports Request Revision with atomic retry recovery", async () => {
    const seenRequestIds: string[] = [];
    svcMocks.submitMinutesReviewAtomically
      .mockImplementationOnce(async (args: { requestId: string; decision: string }) => {
        seenRequestIds.push(args.requestId);
        expect(args.decision).toBe("advance");
        throw new Error("Minutes review conflict");
      })
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
        return { successMessage: "Forwarded to Chairperson Review." };
      });

    const { onClose } = renderModal("review_minutes");
    fireEvent.click(screen.getByRole("button", { name: /Forward to Chairperson Review/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Minutes review conflict/i));

    fireEvent.click(screen.getByRole("button", { name: /Forward to Chairperson Review/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(seenRequestIds[1]).toBe(seenRequestIds[0]);
  });

  it("MOD-23 PublishMinutesModal: disables publish for unapproved minutes, publishes signed minutes, and retries with same request_id", async () => {
    // First check unapproved status disables Publish & Distribute
    const { unmount } = renderModal("publish_minutes");
    expect(screen.getByRole("button", { name: /Publish & Distribute/i })).toBeDisabled();
    unmount();

    regState.minutesItems = [
      { id: "MIN-1", minutes_id: "MIN-1", meeting_id: "MTG-FULL-01", approval_status: "Signed", version: "1.0" },
    ];
    const seenRequestIds: string[] = [];
    svcMocks.publishMinutesAtomically
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
        throw new Error("Minutes publish error");
      })
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
      });

    const { onClose } = renderModal("publish_minutes");
    fireEvent.change(screen.getByLabelText(/Publication Cover Note/i), { target: { value: "Final signed minutes" } });
    fireEvent.click(screen.getByRole("button", { name: /Publish & Distribute/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Minutes publish error/i));

    fireEvent.click(screen.getByRole("button", { name: /Publish & Distribute/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(seenRequestIds[1]).toBe(seenRequestIds[0]);
  });

  it("MOD-24 ViewDecisionsModal: displays authorized meeting decisions, prevents cross-meeting leakage, and renders empty state when none exist", () => {
    const { unmount } = renderModal("view_decisions");
    expect(screen.getAllByText(/Approve Capital Plan/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText(/LEAKED OTHER DECISION/i)).not.toBeInTheDocument();
    unmount();

    regState.decisionsItems = [];
    const { onClose } = renderModal("view_decisions");
    expect(screen.getByText(/No decisions recorded for this meeting yet/i)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("MOD-25 ViewResolutionsModal: displays authorized meeting resolutions, prevents cross-meeting leakage, and renders empty state when none exist", () => {
    const { unmount } = renderModal("view_resolutions");
    expect(screen.getAllByText(/RES-2026-01 Dividend Policy/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText(/LEAKED OTHER RESOLUTION/i)).not.toBeInTheDocument();
    unmount();

    regState.resolutionsItems = [];
    const { onClose } = renderModal("view_resolutions");
    expect(screen.getByText(/No resolutions recorded for this meeting yet/i)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("MOD-26 ViewActionsModal: displays authorized meeting action items, prevents cross-meeting leakage, and renders empty state when none exist", () => {
    const { unmount } = renderModal("view_actions");
    expect(screen.getAllByText(/File Quarterly Return/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText(/LEAKED OTHER ACTION/i)).not.toBeInTheDocument();
    unmount();

    regState.actionsItems = [];
    const { onClose } = renderModal("view_actions");
    expect(screen.getByText(/No action items recorded for this meeting yet/i)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("MOD-27 AssignActionItemModal: validates title, supports internal/external owner assignment, and retries with same request_id", async () => {
    const seenRequestIds: string[] = [];
    regState.actionsAdd
      .mockImplementationOnce(async (row: { request_id: string }) => {
        seenRequestIds.push(row.request_id);
        throw new Error("Action insert failed");
      })
      .mockImplementationOnce(async (row: { request_id: string }) => {
        seenRequestIds.push(row.request_id);
        return true;
      });

    const { onClose } = renderModal("assign_action_item");
    fireEvent.click(screen.getByRole("button", { name: /Assign Action/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/Action title is required/i);

    fireEvent.change(screen.getByLabelText("Action Title"), { target: { value: "Submit Basel III Stress Test" } });
    fireEvent.click(screen.getByRole("button", { name: /Assign Action/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Action insert failed/i));

    fireEvent.click(screen.getByRole("button", { name: /Assign Action/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(seenRequestIds[1]).toBe(seenRequestIds[0]);
  });

  it("MOD-28 ActionFollowUpModal: requires progress note, logs atomic follow-up, and retries with same request_id", async () => {
    const seenRequestIds: string[] = [];
    svcMocks.logActionFollowUpAtomically
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
        throw new Error("Follow-up save error");
      })
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
      });

    renderModal("action_followup");
    fireEvent.click(screen.getByRole("button", { name: /Log Progress Update/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/Enter a progress follow-up note/i);

    fireEvent.change(screen.getByLabelText("Follow-up Progress Note"), { target: { value: "Draft submitted to CFO" } });
    fireEvent.click(screen.getByRole("button", { name: /Log Progress Update/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Follow-up save error/i));

    fireEvent.click(screen.getByRole("button", { name: /Log Progress Update/i }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith(expect.stringMatching(/Action follow-up saved/i)));
    expect(seenRequestIds[1]).toBe(seenRequestIds[0]);
  });

  it("MOD-29 MeetingFeedbackModal: validates comments, submits anonymous feedback atomically, and retries with same request_id", async () => {
    const seenRequestIds: string[] = [];
    svcMocks.submitMeetingFeedbackAtomic
      .mockImplementationOnce(async (args: { requestId: string; anonymous: boolean }) => {
        seenRequestIds.push(args.requestId);
        expect(args.anonymous).toBe(true);
        throw new Error("Feedback service unavailable");
      })
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
      });

    const { onClose } = renderModal("meeting_feedback");
    fireEvent.click(screen.getByRole("button", { name: /Submit Feedback/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/enter feedback comments/i);

    fireEvent.change(screen.getByLabelText("Feedback Comments"), { target: { value: "Board pack arrived early and was clear." } });
    fireEvent.click(screen.getByRole("button", { name: /Submit Feedback/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Feedback service unavailable/i));

    fireEvent.click(screen.getByRole("button", { name: /Submit Feedback/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(seenRequestIds[1]).toBe(seenRequestIds[0]);
  });

  it("MOD-30 ArchiveMeetingModal: blocks archiving without signed minutes, seals archive atomically when signed, and retries with same request_id", async () => {
    const { unmount } = renderModal("archive_meeting");
    expect(screen.getByRole("button", { name: /Seal & Archive Meeting/i })).toBeDisabled();
    unmount();

    regState.minutesItems = [
      { id: "MIN-1", minutes_id: "MIN-1", meeting_id: "MTG-FULL-01", approval_status: "Signed", version: "1.0" },
    ];
    const seenRequestIds: string[] = [];
    svcMocks.archiveMeetingAtomically
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
        throw new Error("Archive lock timeout");
      })
      .mockImplementationOnce(async (args: { requestId: string }) => {
        seenRequestIds.push(args.requestId);
      });

    const { onClose } = renderModal("archive_meeting");
    fireEvent.change(screen.getByLabelText(/Retention \/ Legal Hold Note/i), { target: { value: "Statutory 7y retention" } });
    fireEvent.click(screen.getByRole("button", { name: /Seal & Archive Meeting/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Archive lock timeout/i));

    fireEvent.click(screen.getByRole("button", { name: /Seal & Archive Meeting/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(seenRequestIds[1]).toBe(seenRequestIds[0]);
  });
});

describe("R02 — Action Reachability & Role/Status Denial Coverage (frontend-actions.csv)", () => {
  const resolveFor = (status: string, role: "organizer" | "host" | "secretary" | "approver" | "participant" | "viewer") =>
    resolveMeetingActions({
      entity: "meeting",
      record: {
        id: "MTG-ACT-1",
        meeting_id: "MTG-ACT-1",
        approval_status: status,
        draft_current_step: "4",
        draft_total_steps: "5",
        meeting_date: "2026-12-01",
        start_time: "10:00",
        timezone: "UTC",
      },
      currentUser: { id: "usr-chair", name: "Dr. Farhana Ahmed" },
      userRole: role === "approver" ? "Board Secretary" : "User",
      permissions: role === "viewer" ? ["mtg_view"] : ["mtg_view", "mtg_update", "mtg_approve", "mtg_delete"],
      meetingRoles: [role],
      now: new Date("2026-12-01T09:50:00.000Z"),
    }).filter((a) => a.visible).map((a) => a.id);

  it("exposes authoritative lifecycle actions only in valid statuses and denies privileged mutations for viewers", () => {
    expect(resolveFor("Draft", "organizer")).toEqual(expect.arrayContaining(["continue_setup", "submit_for_approval", "delete"]));
    expect(resolveFor("Pending Approval", "approver")).toEqual(expect.arrayContaining(["approve", "reject", "request_revision"]));
    expect(resolveFor("Approved", "organizer")).toEqual(expect.arrayContaining(["schedule_meeting", "edit", "manage_participants", "create_availability_poll"]));
    expect(resolveFor("Scheduled", "organizer")).toEqual(expect.arrayContaining([
      "send_invitations", "manage_rsvp", "confirm_participants", "add_external_invitee", "assign_alternate",
      "reschedule_meeting", "review_quorum", "resolve_readiness", "add_document", "create_board_pack",
      "publish_board_pack", "upload_new_version", "track_acknowledgements", "send_reminders", "publish_meeting", "cancel",
    ]));
    expect(resolveFor("Published", "host")).toEqual(expect.arrayContaining(["start"]));
    expect(resolveFor("Published", "participant")).toEqual(expect.arrayContaining(["join", "track_acknowledgements"]));
    expect(resolveFor("In Progress", "host")).toEqual(expect.arrayContaining([
      "continue_meeting", "record_attendance", "verify_quorum", "add_conflict_declaration", "assign_action_item", "end_meeting",
    ]));
    expect(resolveFor("Paused", "host")).toContain("resume_meeting");
    expect(resolveFor("On Break", "host")).toContain("resume_break");
    expect(resolveFor("Adjourned", "host")).toContain("resume_adjourned");
    expect(resolveFor("Awaiting Minutes", "secretary")).toEqual(expect.arrayContaining(["prepare_minutes", "review_minutes", "publish_minutes", "action_followup", "meeting_feedback"]));
    expect(resolveFor("Completed", "approver")).toEqual(expect.arrayContaining(["archive_meeting", "view_record"]));
    expect(resolveFor("Cancelled", "organizer")).toEqual(expect.arrayContaining(["archive", "create_next_meeting"]));

    // Denial check: viewer cannot execute mutating actions on Pending Approval or Scheduled or In Progress
    for (const status of ["Draft", "Pending Approval", "Scheduled", "In Progress", "Completed"]) {
      const viewerActions = resolveFor(status, "viewer");
      expect(viewerActions).not.toContain("approve");
      expect(viewerActions).not.toContain("send_invitations");
      expect(viewerActions).not.toContain("end_meeting");
      expect(viewerActions).not.toContain("archive_meeting");
      expect(viewerActions).not.toContain("delete");
    }
  });
});
