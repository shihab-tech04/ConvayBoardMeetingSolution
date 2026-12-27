import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Provider } from "react-redux";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { store } from "../app/store/store";

const ptState = vi.hoisted(() => ({
  accessSnapshot: {
    loaded: true,
    is_super_admin: true,
    permissions: [
      "mtg_view",
      "mtg_create",
      "arc_view",
      "admin_config",
      "pack_create",
      "doc_create",
      "doc_view",
    ],
    effective_permissions: [
      "mtg_view",
      "mtg_create",
      "arc_view",
      "admin_config",
      "pack_create",
      "doc_create",
      "doc_view",
    ],
    roles: [],
    user_assignments: [],
  },
  participants: [
    {
      id: "p-1",
      participant_id: "PRT-1",
      meeting_id: "MTG-100",
      meeting_title: "Q4 Board Meeting",
      name: "Dr. Farida Rahman",
      role: "Member",
      user_id: "u-1",
      organization: "Main Board",
      rsvp_status: "Accepted",
      attendance_requirement: "Mandatory",
    },
  ],
  rsvps: [
    {
      id: "rsvp-1",
      rsvp_id: "RSVP-1",
      meeting_id: "MTG-100",
      participant_id: "PRT-1",
      participant_name: "Dr. Farida Rahman",
      response: "Pending",
      response_date: "",
      decline_reason: "",
      proxy_nominee: "",
    },
  ],
  links: [
    {
      id: "lnk-1",
      meeting_id: "MTG-100",
      user_id: "u-1",
      participant_type: "Board Member",
      quorum_eligible: true,
      member_category: "quorum",
      is_required: true,
      voting_eligible: true,
      invitation_status: "pending",
    },
  ],
  agendas: [
    {
      id: "ag-1",
      agenda_id: "AG-1",
      meeting_id: "MTG-100",
      agenda_title: "Q4 Capital Adequacy Review",
      approval_status: "Approved",
    },
  ],
  meetings: [
    {
      id: "mtg-row-1",
      meeting_id: "MTG-100",
      meeting_title: "Q4 Board Meeting",
      committee: "Main Board",
      meeting_date: "2026-12-28",
      start_time: "10:00",
      end_time: "12:00",
      chairperson: "Dr. Farida Rahman",
      secretary: "Kamrul Hasan",
      venue: "Boardroom A",
      approval_status: "Scheduled",
    },
  ],
  govBodies: [
    { id: "gb-1", body_id: "GB-1", body_name: "Main Board", status: "Active", category: "Board" },
  ],
  quorumRules: [
    {
      id: "qr-1",
      rule_id: "QR-1",
      rule_name: "Board Majority",
      governance_body_id: "gb-1",
      body_name: "Main Board",
      rule_type: "percentage",
      minimum_members: "2",
      quorum_percent: "50",
      policy_version: "v1",
      status: "Active",
      created_at: "2026-11-01",
    },
  ],
  documents: [
    {
      id: "doc-1",
      doc_id: "DOC-1",
      doc_name: "Treasury Brief",
      file_name: "treasury.pdf",
      related_meeting: "MTG-100",
      version: "1.0",
      approval_status: "Draft",
    },
  ],
  boardPacks: [
    {
      id: "bp-1",
      pack_id: "BP-1",
      pack_title: "Q4 Board Pack",
      committee: "Main Board",
      related_meeting: "MTG-100",
      meeting_title: "Q4 Board Meeting",
      meeting_date: "2026-12-28",
      version: "v1.0",
      document_count: 1,
      review_completion: "50%",
      publication_date: "",
      approval_status: "Draft",
      access_policy: "Confirmed Participants Only",
      change_summary: "Initial draft pack",
      created_by: "Kamrul Hasan",
      created_at: "2026-12-01",
    },
  ],
  addParticipant: vi.fn(async () => true),
  removeParticipant: vi.fn(async () => true),
  addPoll: vi.fn(async () => true),
  addQuorumEvent: vi.fn(async () => true),
  updateMeeting: vi.fn(async () => true),
  queueInvites: vi.fn(),
  updateRsvp: vi.fn(),
  addExternal: vi.fn(),
  assignAlt: vi.fn(),
  recordConflict: vi.fn(),
  publishPack: vi.fn(),
  uploadVersion: vi.fn(),
  collectConflicts: vi.fn(),
  conflictScopes: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: {
    success: ptState.toastSuccess,
    error: ptState.toastError,
    warning: ptState.toastWarning,
    info: vi.fn(),
  },
}));

vi.mock("../app/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: "u-sec", name: "Kamrul Hasan", email: "sec@convay.example" }),
}));

vi.mock("../app/services/supabase/convayAccess", () => ({
  readAccessSnapshot: () => ptState.accessSnapshot,
  useAccessSnapshot: () => ptState.accessSnapshot,
  reloadAccessSnapshot: vi.fn(async () => ptState.accessSnapshot),
  hasAccess: () => true,
}));

vi.mock("../app/services/supabase/convayAuth", () => ({
  convayAuth: {
    restore: vi.fn(async () => ({ user_id: "u-sec", display_name: "Kamrul Hasan", username: "kamrul" })),
    registry: vi.fn(async () => ({ records: [] })),
    authenticatedRequest: vi.fn(async () => ({})),
  },
}));

vi.mock("../app/data/bmsUsers", () => ({
  useBmsUserRegistry: () => ({
    items: [
      { id: "u-1", user_id: "u-1", name: "Dr. Farida Rahman", email: "farida@convay.example", status: "Active", unit_id: "unit-div" },
      { id: "u-2", user_id: "u-2", name: "Nadia Karim", email: "nadia@convay.example", status: "Active", unit_id: "unit-dept" },
    ],
    loading: false,
    error: null,
    refresh: vi.fn(),
  }),
}));

vi.mock("../app/data/boardMeetingData", async (original) => ({
  ...(await original<typeof import("../app/data/boardMeetingData")>()),
  useParticipantRegistry: () => ({
    items: ptState.participants,
    loading: false,
    error: null,
    add: ptState.addParticipant,
    remove: ptState.removeParticipant,
    getById: (id: string) => ptState.participants.find(p => p.id === id),
    refresh: vi.fn(),
  }),
  useRSVPRegistry: () => ({ items: ptState.rsvps, loading: false, error: null, refresh: vi.fn() }),
  useMeetingParticipantLinkRegistry: () => ({ items: ptState.links, loading: false, error: null, refresh: vi.fn() }),
  useAgendaRegistry: () => ({ items: ptState.agendas, loading: false, error: null, refresh: vi.fn() }),
  useMeetingAgendaLinkRegistry: () => ({ items: [], loading: false, error: null, refresh: vi.fn() }),
  useAgendaDocumentLinkRegistry: () => ({ items: [], loading: false, error: null, refresh: vi.fn() }),
  useMeetingDocumentLinkRegistry: () => ({ items: [], loading: false, error: null, refresh: vi.fn() }),
  useDocumentRegistry: () => ({ items: ptState.documents, loading: false, error: null, refresh: vi.fn(), getById: (id: string) => ptState.documents.find(d => d.id === id) }),
  useDocumentVersionRegistry: () => ({ items: [], loading: false, error: null, refresh: vi.fn() }),
  useBoardPackRegistry: () => ({ items: ptState.boardPacks, loading: false, error: null, add: vi.fn(async () => true), update: vi.fn(async () => true), getById: (id: string) => ptState.boardPacks.find(b => b.id === id), refresh: vi.fn() }),
  useGovernanceRegistry: () => ({ items: ptState.govBodies, loading: false, error: null, refresh: vi.fn() }),
  useQuorumRuleRegistry: () => ({ items: ptState.quorumRules, loading: false, error: null, add: vi.fn(async () => true), update: vi.fn(async () => true), refresh: vi.fn() }),
  useQuorumEventRegistry: () => ({ items: [], loading: false, error: null, add: ptState.addQuorumEvent, refresh: vi.fn() }),
  useAttendanceRegistry: () => ({ items: [], loading: false, error: null, refresh: vi.fn() }),
  useConflictRegistry: () => ({ items: [], loading: false, error: null, refresh: vi.fn() }),
  useDeliveryRegistry: () => ({ items: [], loading: false, error: null, refresh: vi.fn() }),
  useAvailabilityPollRegistry: () => ({ items: [], loading: false, error: null, add: ptState.addPoll, refresh: vi.fn() }),
  useMeetingRegistry: () => ({
    items: ptState.meetings,
    loading: false,
    error: null,
    update: ptState.updateMeeting,
    getById: (id: string) => ptState.meetings.find(m => m.id === id),
    refresh: vi.fn(),
  }),
}));

vi.mock("../app/data/documentWorkspaceData", async (original) => ({
  ...(await original<typeof import("../app/data/documentWorkspaceData")>()),
  useBoardPackDocumentLinkRegistry: () => ({ items: [{ id: "bpl-1", board_pack_id: "bp-1", document_id: "doc-1", link_status: "active" }], loading: false, error: null, refresh: vi.fn() }),
  useDocumentAcknowledgementRegistry: () => ({ items: [], loading: false, error: null, refresh: vi.fn() }),
}));

vi.mock("../app/services/meetings/meetingLifecycleService", async (original) => ({
  ...(await original<typeof import("../app/services/meetings/meetingLifecycleService")>()),
  queueMeetingInvitationsAtomic: ptState.queueInvites,
  updateParticipantRsvpAtomic: ptState.updateRsvp,
  addExternalInviteeAtomic: ptState.addExternal,
  assignAlternateAtomic: ptState.assignAlt,
  recordConflictDeclarationAtomic: ptState.recordConflict,
  publishBoardPackAtomic: ptState.publishPack,
  uploadDocumentVersionAtomic: ptState.uploadVersion,
  readPreMeetingInvitations: vi.fn(async () => ({ items: [] })),
  readMyPreMeetingRsvp: vi.fn(async () => null),
  readMeetingReadiness: vi.fn(async () => null),
}));

vi.mock("../app/pages/archive-reports/scopedConflicts", async (original) => ({
  ...(await original<typeof import("../app/pages/archive-reports/scopedConflicts")>()),
  conflictScopes: ptState.conflictScopes,
  collectConflicts: ptState.collectConflicts,
}));

import { ParticipantSelectorStep } from "../app/components/forms/ParticipantSelectorStep";
import {
  ManageParticipantsModal,
  SendInvitationsModal,
  ManageRSVPModal,
  AddExternalInviteeModal,
  AssignAlternateModal,
} from "../app/pages/meetings/modals/ParticipantModals";
import { CreateAvailabilityPollModal } from "../app/pages/meetings/modals/SchedulingModals";
import { AddConflictDeclarationModal } from "../app/pages/meetings/modals/LiveSessionModals";
import {
  ReviewQuorumModal,
  ResolveReadinessModal,
  PublishBoardPackModal,
  UploadNewVersionModal,
} from "../app/pages/meetings/modals/DocumentPackReadinessModals";
import { VerifyQuorumModal } from "../app/pages/meetings/modals/LiveSessionModals";
import { QuorumRulesPage } from "../app/pages/administration/MeetingConfigPages";
import { ScopedConflictRegisterPage } from "../app/pages/archive-reports/ScopedConflictRegisterPage";
import { BoardPacksPage } from "../app/pages/agenda-documents/BoardPacksPage";
import { DocumentComposerModal } from "../app/components/documents/DocumentComposerModal";

const baseMeeting = ptState.meetings[0] as never;

beforeEach(() => {
  vi.clearAllMocks();
  ptState.queueInvites.mockResolvedValue({ queuedCount: 1, deliveryStatus: "Queued" });
  ptState.updateRsvp.mockResolvedValue(undefined);
  ptState.addExternal.mockResolvedValue(undefined);
  ptState.assignAlt.mockResolvedValue(undefined);
  ptState.recordConflict.mockResolvedValue(undefined);
  ptState.publishPack.mockResolvedValue(undefined);
  ptState.uploadVersion.mockResolvedValue(undefined);
  ptState.conflictScopes.mockResolvedValue([{ tenant_id: "11111111-1111-4111-8111-111111111111", label: "Board Tenant" }]);
  ptState.collectConflicts.mockResolvedValue({
    fingerprint: "fp-conf-1",
    total: 1,
    metrics: { pending: 1, confirmed: 0, dismissed: 0 },
    options: { conflict_type: ["Financial Interest"], review_status: ["Pending Review"] },
    rows: [
      {
        id: "c-1",
        conflict_id: "CNF-1",
        declared_by: "Dr. Farida Rahman",
        meeting_id: "MTG-100",
        conflict_type: "Financial Interest",
        action_taken: "Abstained from vote",
        created_at: "2026-12-20",
        review_status: "Pending Review",
      },
    ],
  });
});

describe("UI Closure: PT / QR / DC", () => {
  it("PT-02..06 / PT-08: ParticipantSelectorStep provides accessible tablist switching across multi-source Governance, OrgUnit, and Individual sources", () => {
    const onChange = vi.fn();
    render(
      <ParticipantSelectorStep
        values={{ committee: "Main Board", meeting_date: "2026-12-28", participant_links_json: "[]" }}
        onValuesChange={onChange}
        bmsUsers={[
          { id: "u-1", user_id: "u-1", name: "Dr. Farida Rahman", email: "farida@convay.example", status: "Active", unit_id: "unit-div" } as never,
          { id: "u-2", user_id: "u-2", name: "Nadia Karim", email: "nadia@convay.example", status: "Active", unit_id: "unit-dept" } as never,
        ]}
        orgUnits={[
          { id: "unit-div", unit_code: "FIN", unit_name: "Finance Division", unit_type: "Division", status: "Active" } as never,
          { id: "unit-dept", unit_code: "TRE", unit_name: "Treasury Dept", unit_type: "Department", status: "Active" } as never,
        ]}
        governanceBodies={ptState.govBodies as never}
        governanceMemberships={[
          { id: "gm-1", gov_body_id: "gb-1", user_id: "u-1", membership_role: "member", counts_for_quorum: true, voting_eligible: true, is_required: true, status: "active", start_date: "2026-01-01" } as never,
          { id: "gm-2", gov_body_id: "gb-1", user_id: "u-2", membership_role: "observer", counts_for_quorum: false, voting_eligible: false, is_required: false, status: "active", start_date: "2026-01-01" } as never,
        ]}
      />,
    );

    const tabGroup = screen.getByRole("group", { name: "Participant sources" });
    const tabs = within(tabGroup).getAllByRole("button");
    expect(tabs).toHaveLength(5);
    expect(tabs[0]).toHaveAttribute("aria-pressed", "true");
    expect(screen.getAllByText("Dr. Farida Rahman").length).toBeGreaterThan(0);

    // Select quorum members via Add all & verify emission of quorum-eligible link
    fireEvent.click(screen.getByRole("button", { name: "Add all" }));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        participant_links_json: expect.stringContaining('"quorum_eligible":true'),
      }),
    );

    // Switch through General Members -> Division -> Department -> Individual
    fireEvent.click(within(tabGroup).getByRole("button", { name: /General Members/i }));
    expect(within(tabGroup).getByRole("button", { name: /General Members/i })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getAllByText("Nadia Karim").length).toBeGreaterThan(0);

    fireEvent.click(within(tabGroup).getByRole("button", { name: /Division/i }));
    expect(screen.getByText("Finance Division")).toBeTruthy();

    fireEvent.click(within(tabGroup).getByRole("button", { name: /Department/i }));
    expect(screen.getByText("Treasury Dept")).toBeTruthy();

    fireEvent.click(within(tabGroup).getByRole("button", { name: /Individual/i }));
    expect(within(tabGroup).getByRole("button", { name: /Individual/i })).toHaveAttribute("aria-pressed", "true");
  });

  it("PT-11..19: Participant roster, RSVP decline validation, in-flight Close lock, Alternate, External Invitee, Poll, Conflict declaration, and Conflict review render and enforce validations", async () => {
    // 1. ManageParticipantsModal: blank name produces accessible alert inside modal
    const onClosePart = vi.fn();
    render(
      <Provider store={store}>
        <ManageParticipantsModal meeting={baseMeeting} onClose={onClosePart} />
      </Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Name is required.");
    cleanup();

    // 2. ManageRSVPModal: decline reason required + in-flight Close button lock
    let resolveRsvp: () => void = () => {};
    ptState.updateRsvp.mockImplementationOnce(
      () => new Promise<void>(resolve => { resolveRsvp = resolve; }),
    );
    const rsvpClose = vi.fn();
    render(
      <Provider store={store}>
        <ManageRSVPModal meeting={{ ...baseMeeting, rsvp_require_decline_reason: true } as never} onClose={rsvpClose} />
      </Provider>,
    );
    const rsvpDialog = screen.getByRole("dialog", { name: "Manage RSVP" });
    fireEvent.change(within(rsvpDialog).getByLabelText("RSVP response for Dr. Farida Rahman"), { target: { value: "Declined" } });
    const confirmDecline = await within(rsvpDialog).findByRole("button", { name: "Confirm Decline" });
    expect(confirmDecline).toBeDisabled();

    fireEvent.change(within(rsvpDialog).getByLabelText("Reason for Declining"), { target: { value: "Board duty conflict" } });
    expect(confirmDecline).toBeEnabled();
    fireEvent.click(confirmDecline);

    await waitFor(() => expect(within(rsvpDialog).getByRole("button", { name: "Close" })).toBeDisabled());
    expect(within(rsvpDialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
    resolveRsvp();
    await waitFor(() => expect(ptState.toastSuccess).toHaveBeenCalled());
    cleanup();

    // 3. SendInvitationsModal
    const invClose = vi.fn();
    render(<SendInvitationsModal meeting={baseMeeting} onClose={invClose} />);
    fireEvent.click(screen.getByRole("button", { name: /Queue for 1 Participant/i }));
    await waitFor(() => expect(ptState.queueInvites).toHaveBeenCalledTimes(1));

    // 4. AddExternalInviteeModal (PT-15)
    const extClose = vi.fn();
    render(<AddExternalInviteeModal meeting={baseMeeting} onClose={extClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Add Invitee" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Name is required.");
    fireEvent.change(screen.getByPlaceholderText("Full name"), { target: { value: "External Counsel" } });
    fireEvent.click(screen.getByRole("button", { name: "Add Invitee" }));
    await waitFor(() => expect(ptState.addExternal).toHaveBeenCalled());

    // 5. AssignAlternateModal (PT-14)
    const altClose = vi.fn();
    render(<AssignAlternateModal meeting={baseMeeting} onClose={altClose} />);
    fireEvent.change(screen.getByPlaceholderText("Exact active member name or email"), { target: { value: "Alt Director" } });
    fireEvent.click(screen.getByRole("button", { name: "Assign" }));
    await waitFor(() => expect(ptState.assignAlt).toHaveBeenCalled());

    // 6. CreateAvailabilityPollModal (PT-16)
    const pollClose = vi.fn();
    render(<CreateAvailabilityPollModal meeting={baseMeeting} onClose={pollClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Create Poll" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Add at least one proposed date.");
    fireEvent.change(screen.getByLabelText("Proposed Date 1"), { target: { value: "2026-12-30" } });
    fireEvent.click(screen.getByRole("button", { name: "Create Poll" }));
    await waitFor(() => expect(ptState.addPoll).toHaveBeenCalled());

    // 7. AddConflictDeclarationModal (PT-17) with labeled Declared By + Agenda Item selects
    render(<AddConflictDeclarationModal meeting={baseMeeting} onClose={vi.fn()} />);
    expect(screen.getByLabelText("Declared By")).toBeTruthy();
    expect(screen.getByLabelText("Agenda Item")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Record Declaration" }));
    await waitFor(() => expect(ptState.recordConflict).toHaveBeenCalled());

    // 8. ScopedConflictRegisterPage (PT-18 / PT-19)
    render(
      <Provider store={store}>
        <MemoryRouter>
          <ScopedConflictRegisterPage />
        </MemoryRouter>
      </Provider>,
    );
    expect(await screen.findByRole("heading", { name: "Conflict of Interest Register" })).toBeTruthy();
    expect((await screen.findAllByText("Financial Interest")).length).toBeGreaterThan(0);
  });

  it("QR-01 / QR-02 / QR-04 / QR-07..15: QuorumRulesPage, ReviewQuorumModal, ResolveReadinessModal, and VerifyQuorumModal evaluate quorum and readiness blockers", async () => {
    render(
      <Provider store={store}>
        <MemoryRouter>
          <QuorumRulesPage />
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.getByRole("heading", { name: "Quorum Rules" })).toBeTruthy();
    expect(screen.getAllByText("QR-1").length).toBeGreaterThan(0);

    render(<ReviewQuorumModal meeting={baseMeeting} onClose={vi.fn()} />);
    expect(screen.getByRole("dialog", { name: "Review Quorum" })).toBeTruthy();

    render(<ResolveReadinessModal meeting={baseMeeting} onClose={vi.fn()} />);
    expect(screen.getByRole("dialog", { name: "Readiness Checklist" })).toBeTruthy();

    render(<VerifyQuorumModal meeting={baseMeeting} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Log Quorum Checkpoint" }));
    await waitFor(() => expect(ptState.addQuorumEvent).toHaveBeenCalledTimes(1));
  });

  it("DC-03..05 / DC-08..11 / DC-23 / DC-24: DocumentComposerModal captures metadata/linking, PublishBoardPackModal & UploadNewVersionModal use labeled selectors, and BoardPacksPage preserves versioning + disabled Publish gate", async () => {
    render(
      <MemoryRouter>
        <DocumentComposerModal open={true} onClose={vi.fn()} onSuccess={vi.fn()} />
      </MemoryRouter>,
    );
    const docDialog = screen.getByRole("dialog", { name: /Add Document/i });
    expect(docDialog).toBeTruthy();
    fireEvent.click(within(docDialog).getByRole("button", { name: /More Details/i }));
    fireEvent.mouseDown(within(docDialog).getByRole("combobox", { name: /Related Meeting/i }));
    fireEvent.click(await screen.findByRole("option", { name: /MTG-100/i }));
    fireEvent.mouseDown(within(docDialog).getByRole("combobox", { name: /Related Agenda Item/i }));
    fireEvent.click(await screen.findByRole("option", { name: /AG-1/i }));
    const ackToggle = within(docDialog).getByRole("switch", { name: /Acknowledgement Required/i });
    fireEvent.click(ackToggle);
    expect(ackToggle).toHaveAttribute("aria-checked", "true");
    cleanup();

    render(<PublishBoardPackModal meeting={baseMeeting} onClose={vi.fn()} />);
    expect(screen.getByLabelText("Board Pack")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(ptState.publishPack).toHaveBeenCalledTimes(1));
    cleanup();

    render(<UploadNewVersionModal meeting={baseMeeting} onClose={vi.fn()} />);
    expect(screen.getByLabelText("Document")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Upload Version" }));
    await waitFor(() => expect(ptState.uploadVersion).toHaveBeenCalledTimes(1));
    cleanup();

    // DC-23 / DC-24: BoardPacksPage renders version column and keeps Publish/Download/Archive disabled
    render(
      <Provider store={store}>
        <MemoryRouter>
          <BoardPacksPage />
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.getByRole("heading", { name: "Board Packs" })).toBeTruthy();
    expect(screen.getAllByText("v1.0").length).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByRole("button", { name: /View/i })[0]);
    expect(await screen.findByRole("button", { name: "Publish" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Download Pack" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Archive" })).toBeDisabled();
  });
});
