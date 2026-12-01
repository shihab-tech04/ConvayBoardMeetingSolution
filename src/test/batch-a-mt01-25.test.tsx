import React from "react";
import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { store } from "../app/store/store";
import { setCurrentUser } from "../app/store/currentUserSlice";
import {
  MEETING_STEP_CATALOG,
  canAddCatalogStep,
  cloneStepFromCatalog,
  getCatalogOption,
} from "../app/pages/meetings/templateEngine/meetingStepCatalog";
import {
  hydrateFromSqlDefinition,
  serializeToSqlDefinition,
} from "../app/pages/meetings/templateEngine/templateSchema";
import { validateSingleTemplateStep } from "../app/pages/meetings/templateEngine/templateDependencies";
import { resolveMeetingActions } from "../app/actions/resolvers/meetingActions";
import { permissionForAction } from "../app/services/supabase/actionPermissions";
import { PERM_GROUPS } from "../app/data/permissions";
import { AvailabilityCheckPanel } from "../app/components/forms/AvailabilityCheckPanel";
import { PreviousMeetingReviewPanel } from "../app/components/forms/PreviousMeetingReviewPanel";

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: toastMock }));

const mockRegistries = vi.hoisted(() => ({
  participants: [] as Record<string, unknown>[],
  participantLinks: [] as Record<string, unknown>[],
  rsvps: [] as Record<string, unknown>[],
  deliveries: [] as Record<string, unknown>[],
  meetings: [] as Record<string, unknown>[],
  agendas: [] as Record<string, unknown>[],
  agendaLinks: [] as Record<string, unknown>[],
  agendaDocLinks: [] as Record<string, unknown>[],
  meetingDocLinks: [] as Record<string, unknown>[],
  documents: [] as Record<string, unknown>[],
  docVersions: [] as Record<string, unknown>[],
  boardPacks: [] as Record<string, unknown>[],
  packLinks: [] as Record<string, unknown>[],
  acks: [] as Record<string, unknown>[],
  govBodies: [] as Record<string, unknown>[],
  quorumRules: [] as Record<string, unknown>[],
  polls: [] as Record<string, unknown>[],
  minutes: [] as Record<string, unknown>[],
  actions: [] as Record<string, unknown>[],
  addParticipant: vi.fn(),
  updateParticipant: vi.fn(),
  removeParticipant: vi.fn(),
  updateLink: vi.fn(),
  addRsvp: vi.fn(),
  updateRsvp: vi.fn(),
  addDelivery: vi.fn(),
  updateMeeting: vi.fn(),
  addDoc: vi.fn(),
  updateDoc: vi.fn(),
  addMeetingDocLink: vi.fn(),
  addDocVersion: vi.fn(),
  addBoardPack: vi.fn(),
  updateBoardPack: vi.fn(),
  addAck: vi.fn(),
  refreshAck: vi.fn(),
  getAckById: vi.fn(),
  addPoll: vi.fn(),
  refreshGeneric: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../app/data/boardMeetingData", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../app/data/boardMeetingData")>();
  return {
    ...actual,
    useParticipantRegistry: () => ({
      items: mockRegistries.participants,
      add: mockRegistries.addParticipant,
      update: mockRegistries.updateParticipant,
      remove: mockRegistries.removeParticipant,
      getById: (id: string) => mockRegistries.participants.find((p) => p.id === id),
      refresh: mockRegistries.refreshGeneric,
    }),
    useMeetingParticipantLinkRegistry: () => ({
      items: mockRegistries.participantLinks,
      add: vi.fn(),
      update: mockRegistries.updateLink,
      remove: vi.fn(),
      getById: (id: string) => mockRegistries.participantLinks.find((l) => l.id === id),
      refresh: mockRegistries.refreshGeneric,
    }),
    useRSVPRegistry: () => ({
      items: mockRegistries.rsvps,
      add: mockRegistries.addRsvp,
      update: mockRegistries.updateRsvp,
      remove: vi.fn(),
      getById: (id: string) => mockRegistries.rsvps.find((r) => r.id === id),
      refresh: mockRegistries.refreshGeneric,
    }),
    useDeliveryRegistry: () => ({
      items: mockRegistries.deliveries,
      add: mockRegistries.addDelivery,
      update: vi.fn(),
      remove: vi.fn(),
      getById: (id: string) => mockRegistries.deliveries.find((d) => d.id === id),
      refresh: mockRegistries.refreshGeneric,
    }),
    useMeetingRegistry: () => ({
      items: mockRegistries.meetings,
      add: vi.fn(),
      update: mockRegistries.updateMeeting,
      remove: vi.fn(),
      getById: (id: string) => mockRegistries.meetings.find((m) => m.id === id),
      refresh: mockRegistries.refreshGeneric,
    }),
    useAgendaRegistry: () => ({
      items: mockRegistries.agendas,
      add: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      getById: (id: string) => mockRegistries.agendas.find((a) => a.id === id),
      refresh: mockRegistries.refreshGeneric,
    }),
    useMeetingAgendaLinkRegistry: () => ({
      items: mockRegistries.agendaLinks,
      add: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      getById: () => undefined,
      refresh: mockRegistries.refreshGeneric,
    }),
    useAgendaDocumentLinkRegistry: () => ({
      items: mockRegistries.agendaDocLinks,
      add: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      getById: () => undefined,
      refresh: mockRegistries.refreshGeneric,
    }),
    useMeetingDocumentLinkRegistry: () => ({
      items: mockRegistries.meetingDocLinks,
      add: mockRegistries.addMeetingDocLink,
      update: vi.fn(),
      remove: vi.fn(),
      getById: () => undefined,
      refresh: mockRegistries.refreshGeneric,
    }),
    useDocumentRegistry: () => ({
      items: mockRegistries.documents,
      add: mockRegistries.addDoc,
      update: mockRegistries.updateDoc,
      remove: vi.fn(),
      getById: (id: string) => mockRegistries.documents.find((d) => d.id === id),
      refresh: mockRegistries.refreshGeneric,
    }),
    useDocumentVersionRegistry: () => ({
      items: mockRegistries.docVersions,
      add: mockRegistries.addDocVersion,
      update: vi.fn(),
      remove: vi.fn(),
      getById: () => undefined,
      refresh: mockRegistries.refreshGeneric,
    }),
    useBoardPackRegistry: () => ({
      items: mockRegistries.boardPacks,
      add: mockRegistries.addBoardPack,
      update: mockRegistries.updateBoardPack,
      remove: vi.fn(),
      getById: (id: string) => mockRegistries.boardPacks.find((b) => b.id === id),
      refresh: mockRegistries.refreshGeneric,
    }),
    useGovernanceRegistry: () => ({
      items: mockRegistries.govBodies,
      add: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      getById: () => undefined,
      refresh: mockRegistries.refreshGeneric,
    }),
    useQuorumRuleRegistry: () => ({
      items: mockRegistries.quorumRules,
      add: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      getById: () => undefined,
      refresh: mockRegistries.refreshGeneric,
    }),
    useAvailabilityPollRegistry: () => ({
      items: mockRegistries.polls,
      add: mockRegistries.addPoll,
      update: vi.fn(),
      remove: vi.fn(),
      getById: () => undefined,
      refresh: mockRegistries.refreshGeneric,
    }),
    useMinutesRegistry: () => ({
      items: mockRegistries.minutes,
      add: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      getById: () => undefined,
      refresh: mockRegistries.refreshGeneric,
    }),
    useActionItemRegistry: () => ({
      items: mockRegistries.actions,
      add: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      getById: () => undefined,
      refresh: mockRegistries.refreshGeneric,
    }),
  };
});

vi.mock("../app/data/documentWorkspaceData", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../app/data/documentWorkspaceData")>();
  return {
    ...actual,
    useBoardPackDocumentLinkRegistry: () => ({
      items: mockRegistries.packLinks,
      add: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      getById: () => undefined,
      refresh: mockRegistries.refreshGeneric,
    }),
    useDocumentAcknowledgementRegistry: () => ({
      items: mockRegistries.acks,
      add: mockRegistries.addAck,
      update: vi.fn(),
      remove: vi.fn(),
      getById: mockRegistries.getAckById,
      refresh: mockRegistries.refreshAck,
    }),
  };
});

import {
  SendInvitationsModal,
  ConfirmParticipantsModal,
  PublishBoardPackModal,
  UploadNewVersionModal,
  DocumentAcknowledgementsModal,
  MeetingRemindersModal,
  ResolveReadinessModal,
  ReviewQuorumModal,
} from "../app/pages/meetings/MeetingContextualModals";

const renderWithStore = (ui: React.ReactElement) => render(<Provider store={store}>{ui}</Provider>);

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  store.dispatch(
    setCurrentUser({
      id: "usr-sec",
      name: "Karim Ahmed",
      shortName: "KA",
      designation: "Company Secretary",
      email: "karim@meridian.org",
      circle: "HQ",
      zone: "HQ",
      employeeId: "EMP-1",
      role: "admin",
    }),
  );
  mockRegistries.participants = [];
  mockRegistries.participantLinks = [];
  mockRegistries.rsvps = [];
  mockRegistries.deliveries = [];
  mockRegistries.meetings = [];
  mockRegistries.agendas = [];
  mockRegistries.agendaLinks = [];
  mockRegistries.agendaDocLinks = [];
  mockRegistries.meetingDocLinks = [];
  mockRegistries.documents = [];
  mockRegistries.docVersions = [];
  mockRegistries.boardPacks = [];
  mockRegistries.packLinks = [];
  mockRegistries.acks = [];
  mockRegistries.govBodies = [];
  mockRegistries.quorumRules = [];
  mockRegistries.polls = [];
  mockRegistries.minutes = [];
  mockRegistries.actions = [];
  mockRegistries.addParticipant.mockResolvedValue(true);
  mockRegistries.updateParticipant.mockResolvedValue(true);
  mockRegistries.updateLink.mockResolvedValue(true);
  mockRegistries.addRsvp.mockResolvedValue(true);
  mockRegistries.updateRsvp.mockResolvedValue(true);
  mockRegistries.addDelivery.mockResolvedValue(true);
  mockRegistries.updateMeeting.mockResolvedValue(true);
  mockRegistries.addDocVersion.mockResolvedValue(true);
  mockRegistries.updateDoc.mockResolvedValue(true);
  mockRegistries.updateBoardPack.mockResolvedValue(true);
  mockRegistries.addAck.mockImplementation(async (rec: Record<string, unknown>) => {
    mockRegistries.acks.push(rec);
    return true;
  });
  mockRegistries.refreshAck.mockResolvedValue(undefined);
  mockRegistries.getAckById.mockImplementation((id: string) =>
    mockRegistries.acks.find((a) => a.id === id),
  );
});

describe("Batch A (MT-01–25) catalog, permissions, and validation", () => {
  it("unlocks all MT-01–25 steps for template composition and round-trips via SQL serializer", () => {
    const batchACatalogIds = Array.from({ length: 25 }, (_, i) => `MT-${String(i + 1).padStart(2, "0")}`);
    for (const id of batchACatalogIds) {
      const opt = getCatalogOption(id);
      expect(opt, `${id} missing`).toBeTruthy();
      expect(opt!.capabilityStatus).not.toBe("backend_required");
      expect(canAddCatalogStep(opt!, []).allowed).toBe(true);
    }

    const step1 = cloneStepFromCatalog("MT-01", []);
    const mt05 = cloneStepFromCatalog("MT-05", [step1]);
    const mt12 = cloneStepFromCatalog("MT-12", [step1, mt05]);
    const mt19 = cloneStepFromCatalog("MT-19", [step1, mt05, mt12]);
    const mt24 = cloneStepFromCatalog("MT-24", [step1, mt05, mt12, mt19]);
    const hydrated = hydrateFromSqlDefinition(
      serializeToSqlDefinition({ steps: [step1, mt05, mt12, mt19, mt24] }),
    );
    expect(hydrated.steps.map((s) => s.catalogId)).toEqual(["MT-01", "MT-05", "MT-12", "MT-19", "MT-24"]);
  });

  it("maps all meeting action permissions to canonical PERM_GROUPS keys", () => {
    const validKeys = new Set(PERM_GROUPS.flatMap((g) => g.permissions.map((p) => p.id)));
    const statuses = [
      "Draft", "Pending Approval", "Approved", "Scheduled", "Published",
      "In Progress", "Paused", "On Break", "Adjourned", "Awaiting Minutes",
      "Completed", "Archived", "Cancelled", "Revision Requested", "Postponed",
    ];
    for (const status of statuses) {
      const actions = resolveMeetingActions({
        entity: "meeting",
        record: { id: "MTG-PERM", meeting_id: "MTG-PERM", approval_status: status },
        currentUser: { id: "u1", name: "User" },
        userRole: "Super Admin",
        permissions: [...validKeys],
        meetingRoles: ["organizer", "host", "secretary", "participant", "approver"],
        now: new Date("2026-11-30T10:00:00Z"),
      });
      for (const action of actions) {
        const perm = permissionForAction("meeting", action.id);
        expect(perm, `Missing permission mapping for meeting.${action.id}`).toBeTruthy();
        expect(validKeys.has(perm!)).toBe(true);
      }
    }
  });

  it("validates MT-05 availability deadline and candidate slot when opening poll, plus MT-12 self-reference", () => {
    const step1 = cloneStepFromCatalog("MT-01", []);
    const mt05 = cloneStepFromCatalog("MT-05", [step1]);
    const mt12 = cloneStepFromCatalog("MT-12", [step1, mt05]);
    const def = { steps: [step1, mt05, mt12] };

    expect(
      validateSingleTemplateStep(mt05, 1, def, {
        meeting_date: "2026-12-10",
        availability_deadline: "2026-12-15",
      }),
    ).toMatch(/cannot be after the meeting date/i);

    expect(
      validateSingleTemplateStep(mt05, 1, def, {
        create_availability_poll_on_save: true,
      }),
    ).toMatch(/at least one candidate slot/i);

    expect(
      validateSingleTemplateStep(mt12, 2, def, {
        meeting_id: "MTG-2026-099",
        previous_meeting_id: "MTG-2026-099",
      }),
    ).toMatch(/cannot reference itself as the previous meeting/i);
  });

  it("exposes Batch A pre-meeting actions on Scheduled & Published meetings for authorized roles", () => {
    const actions = resolveMeetingActions({
      entity: "meeting",
      record: { id: "MTG-1", meeting_id: "MTG-1", approval_status: "Scheduled" },
      currentUser: { id: "u1", name: "Secretary" },
      userRole: "User",
      permissions: ["mtg_rsvp", "mtg_participants", "doc_view", "pack_publish", "mtg_update", "mtg_view"],
      meetingRoles: ["secretary"],
      now: new Date("2026-11-30T10:00:00Z"),
    });
    const ids = new Set(actions.filter((a) => a.visible && a.enabled).map((a) => a.id));
    expect(ids.has("send_invitations")).toBe(true);
    expect(ids.has("confirm_participants")).toBe(true);
    expect(ids.has("track_acknowledgements")).toBe(true);
    expect(ids.has("send_reminders")).toBe(true);
    expect(ids.has("publish_board_pack")).toBe(true);
    expect(ids.has("review_quorum")).toBe(true);
    expect(ids.has("resolve_readiness")).toBe(true);
  });
});

describe("Batch A MT-05 AvailabilityCheckPanel & MT-12 PreviousMeetingReviewPanel", () => {
  it("applies candidate slot to meeting date and time in AvailabilityCheckPanel", () => {
    const onValuesChange = vi.fn();
    renderWithStore(
      <AvailabilityCheckPanel
        values={{
          meeting_id: "MTG-500",
          candidate_slot_1: "2027-03-18T14:30",
        }}
        onValuesChange={onValuesChange}
        polls={[
          {
            id: "POL-1",
            poll_id: "POL-1",
            poll_title: "Q1 Availability",
            related_meeting_id: "MTG-500",
            related_meeting_title: "Q1 Board",
            time_zone: "Asia/Dhaka (GMT+6)",
            response_deadline: "2027-03-10",
            allow_multiple: "Yes",
            allow_comments: "Yes",
            proposed_dates: "2027-03-18",
            participants: "4",
            best_option: "2027-03-18",
            total_responses: "3",
            approval_status: "Open",
            created_by: "Secretary",
            created_at: "2027-03-01",
          },
        ]}
      />,
    );

    expect(screen.getByText(/Linked Poll: POL-1 \(Open\)/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Use/i }));
    expect(onValuesChange).toHaveBeenCalledWith({
      meeting_date: "2027-03-18",
      start_time: "14:30",
    });
  });

  it("links prior completed meeting, displays minutes status, and populates carry-forward action notes", () => {
    const onValuesChange = vi.fn();
    renderWithStore(
      <PreviousMeetingReviewPanel
        values={{
          meeting_id: "MTG-NEW",
          committee: "Board of Directors",
          previous_meeting_id: "MTG-OLD",
          carry_forward_action_ids_json: JSON.stringify(["ACT-1"]),
        }}
        onValuesChange={onValuesChange}
        meetings={[
          {
            id: "MTG-OLD",
            meeting_id: "MTG-OLD",
            meeting_title: "Prior Q4 Board",
            committee: "Board of Directors",
            meeting_date: "2026-09-15",
            approval_status: "Completed",
          } as never,
        ]}
        minutes={[
          {
            id: "MIN-9",
            minutes_id: "MIN-9",
            meeting_id: "MTG-OLD",
            meeting_title: "Prior Q4 Board",
            minutes_template: "Standard",
            minute_taker: "Company Secretary",
            co_authors: "",
            quorum_statement: "Met",
            discussion_summary: "",
            next_meeting_date: "",
            closing_time: "",
            version: "1.0",
            approval_status: "Approved",
            created_at: "2026-09-16",
          },
        ]}
        actionItems={[
          {
            id: "ACT-1",
            action_id: "ACT-1",
            action_title: "Finalize Capital Plan",
            source_meeting: "MTG-OLD",
            action_owner: "CFO",
            priority: "High",
            due_date: "2026-10-30",
            completion_status: "In Progress",
            approval_status: "Active",
            created_at: "2026-09-16",
          } as never,
        ]}
      />,
    );

    expect(screen.getByText("MIN-9")).toBeInTheDocument();
    expect(screen.getByText(/Finalize Capital Plan/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Add 1 to Carry-Forward Notes/i }));
    expect(onValuesChange).toHaveBeenCalledWith({
      carry_forward_action_notes: expect.stringContaining("[ACT-1] Finalize Capital Plan"),
    });
  });
});

describe("Batch A pre-meeting modals (atomic SQL batches, truthful queued delivery, stable retry IDs)", () => {
  const baseMeeting = {
    id: "MTG-100",
    meeting_id: "MTG-100",
    meeting_title: "Annual Board Session",
    committee: "Board of Directors",
    meeting_date: "2027-02-15",
    start_time: "10:00",
    end_time: "12:00",
    chairperson: "Fatima Begum",
    secretary: "Karim Ahmed",
    venue: "Board Room A",
    approval_status: "Scheduled",
  };

  it("SendInvitationsModal atomically queues invitations via convay_premeeting_manage(queue) with meeting_revision and user_ids and preserves requestId across retries", async () => {
    const { convayAuth } = await import("../app/services/supabase/convayAuth");
    const { resetPreMeetingRpcCapabilityCache } = await import("../app/services/meetings/preMeetingRpcService");
    resetPreMeetingRpcCapabilityCache();

    const queueCalls: Array<Record<string, unknown>> = [];
    let shouldDropQueueOnce = true;

    const authReqSpy = vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(
      async (path, init) => {
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (path.endsWith("/rest/v1/rpc/convay_read_premeeting_roster")) {
          return new Response(
            JSON.stringify({
              tenant_id: null,
              record_id: "MTG-100",
              revision: 3,
              participants: [
                { user_id: "u-1", participant_id: "P1", link_id: "L1", rsvp_id: "RSV-1", response: "Pending" },
              ],
            }),
            { status: 200 },
          );
        }
        if (path.endsWith("/rest/v1/rpc/convay_premeeting_manage")) {
          if (body.p_action === "read_invitations") {
            return new Response(JSON.stringify({ provider_configured: false, items: [] }), { status: 200 });
          }
          if (body.p_action === "queue") {
            queueCalls.push(body);
            if (shouldDropQueueOnce) {
              shouldDropQueueOnce = false;
              throw new Error("Simulated transient network drop");
            }
            return new Response(
              JSON.stringify({
                meeting_revision: 3,
                provider_configured: false,
                items: [{ id: "outbox-1", user_id: "u-1", state: "queued", revision: 1 }],
                replayed: false,
              }),
              { status: 200 },
            );
          }
        }
        return new Response(JSON.stringify([]), { status: 200 });
      },
    );

    mockRegistries.participants = [
      { id: "P1", participant_id: "P1", meeting_id: "MTG-100", name: "Fatima Begum", role: "Chairperson", user_id: "u-1" },
    ];
    mockRegistries.participantLinks = [
      { id: "L1", meeting_id: "MTG-100", user_id: "u-1", invitation_status: "pending" },
    ];
    mockRegistries.meetings = [baseMeeting];

    const onClose = vi.fn();
    renderWithStore(<SendInvitationsModal meeting={baseMeeting} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: /Queue for 1 Participant/i }));

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Simulated transient network drop"));
    expect(onClose).not.toHaveBeenCalled();

    // Retry must reuse the exact same requestId and authoritative SQL payload
    fireEvent.click(screen.getByRole("button", { name: /Queue for 1 Participant/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());

    expect(queueCalls).toHaveLength(2);
    expect(queueCalls[1].p_request_id).toBe(queueCalls[0].p_request_id);
    expect(queueCalls[1].p_payload).toEqual({
      meeting_revision: 3,
      user_ids: ["u-1"],
    });

    authReqSpy.mockRestore();
  });

  it("ConfirmParticipantsModal (MT-21) validates quorum/override and commits via convay_confirm_premeeting_roster", async () => {
    const { convayAuth } = await import("../app/services/supabase/convayAuth");
    const { resetPreMeetingRpcCapabilityCache } = await import("../app/services/meetings/preMeetingRpcService");
    resetPreMeetingRpcCapabilityCache();

    const confirmCalls: Array<Record<string, unknown>> = [];
    const authReqSpy = vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(
      async (path, init) => {
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (path.endsWith("/rest/v1/rpc/convay_read_premeeting_roster")) {
          return new Response(
            JSON.stringify({
              tenant_id: null,
              record_id: "MTG-100",
              revision: 2,
              roster_hash: "hash-100",
              participants: [],
            }),
            { status: 200 },
          );
        }
        if (path.endsWith("/rest/v1/rpc/convay_finalize_premeeting_roster")) {
          return new Response(
            JSON.stringify({ state: "open", meeting_revision: 2, confirmation_id: "CNF-100" }),
            { status: 200 },
          );
        }
        if (path.endsWith("/rest/v1/rpc/convay_confirm_premeeting_roster")) {
          confirmCalls.push(body);
          return new Response(
            JSON.stringify({
              state: "confirmed",
              confirmation_id: "CNF-100",
              confirmed_at: "2026-12-01T10:00:00Z",
              meeting_revision: 2,
              roster_hash: "hash-100",
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify([]), { status: 200 });
      },
    );

    mockRegistries.participants = [
      { id: "P1", participant_id: "P1", meeting_id: "MTG-100", name: "Fatima Begum", role: "Chairperson", rsvp_status: "Accepted" },
    ];
    const onClose = vi.fn();
    renderWithStore(<ConfirmParticipantsModal meeting={baseMeeting} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: /Confirm & Lock Roster/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(confirmCalls.some((c) => c.p_write === true && c.p_record_id === "MTG-100")).toBe(true);

    authReqSpy.mockRestore();
  });

  it("PublishBoardPackModal (convay_manage_meeting_pack freeze) & UploadNewVersionModal (MT-22) commit changes atomically", async () => {
    const { convayAuth } = await import("../app/services/supabase/convayAuth");
    const { resetPreMeetingRpcCapabilityCache } = await import("../app/services/meetings/preMeetingRpcService");
    resetPreMeetingRpcCapabilityCache();

    const freezeCalls: Array<Record<string, unknown>> = [];
    const authReqSpy = vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(
      async (path, init) => {
        if (path.startsWith("/rest/v1/convay_entity_records")) {
          return new Response(
            JSON.stringify([
              {
                record_id: "BPK-1",
                revision: 1,
                tenant_id: null,
                payload: { id: "BPK-1", approval_status: "Approved", review_deadline: "2027-02-14" },
              },
            ]),
            { status: 200 },
          );
        }
        if (path.endsWith("/rest/v1/rpc/convay_manage_meeting_pack")) {
          const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
          freezeCalls.push(body);
          return new Response(
            JSON.stringify({
              packId: "BPK-1",
              freezeId: "FRZ-1",
              frozenRevision: 2,
              approvalStatus: "Published",
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify([]), { status: 200 });
      },
    );
    const applyBatchSpy = vi.spyOn(convayAuth, "applyBatch").mockImplementation(async (ops) => ops.length);

    mockRegistries.boardPacks = [
      { id: "BPK-1", pack_id: "BPK-1", pack_title: "Board Pack", related_meeting: "MTG-100", version: "V1", approval_status: "Approved" },
    ];
    mockRegistries.documents = [
      { id: "DOC-1", doc_id: "DOC-1", doc_name: "Annual Report", related_meeting: "MTG-100", version: "1.0", approval_status: "Approved" },
    ];
    const onClosePack = vi.fn();
    renderWithStore(<PublishBoardPackModal meeting={baseMeeting} onClose={onClosePack} />);
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(onClosePack).toHaveBeenCalledOnce());
    expect(freezeCalls).toHaveLength(1);
    expect(freezeCalls[0]).toMatchObject({
      p_action: "freeze",
      p_pack_id: "BPK-1",
      p_payload: {
        expected_revision: 1,
        review_deadline: "2027-02-14",
      },
    });

    const onCloseVer = vi.fn();
    renderWithStore(<UploadNewVersionModal meeting={baseMeeting} onClose={onCloseVer} />);
    fireEvent.click(screen.getByRole("button", { name: "Upload Version" }));
    await waitFor(() => expect(applyBatchSpy).toHaveBeenCalledTimes(1));
    expect(applyBatchSpy.mock.calls[0][0].map((o) => o.entity_key)).toEqual([
      "bms.documentVersions",
      "bms.documents",
    ]);
    expect(applyBatchSpy.mock.calls[0][0][1].payload).toMatchObject({ version: "1.1", approval_status: "Draft" });
    expect(onCloseVer).toHaveBeenCalledOnce();

    authReqSpy.mockRestore();
    applyBatchSpy.mockRestore();
  });

  it("DocumentAcknowledgementsModal (MT-23) records versioned acknowledgement with SQL readback", async () => {
    mockRegistries.meetingDocLinks = [
      { id: "MDL-1", meeting_id: "MTG-100", document_id: "DOC-1", version: "1.0", source: "additional", display_order: 1 },
    ];
    mockRegistries.documents = [
      { id: "DOC-1", doc_id: "DOC-1", doc_name: "Financial Summary", version: "1.0", related_meeting: "MTG-100", related_agenda: "", original_file_ref: "doc.pdf" },
    ];
    renderWithStore(<DocumentAcknowledgementsModal meeting={baseMeeting} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Acknowledge" }));
    await waitFor(() => expect(mockRegistries.addAck).toHaveBeenCalledWith(
      expect.objectContaining({ document_id: "DOC-1", acknowledged_by: "Karim Ahmed", version_id: "1.0" }),
    ));
    expect(toastMock.success).toHaveBeenCalledWith('Acknowledged "Financial Summary" (v1.0).');
  });

  it("MeetingRemindersModal (MT-24) validates lead hours and queues reminders via convay_manage_meeting_reminders(queue) with exact UTC scheduled_for", async () => {
    const { convayAuth } = await import("../app/services/supabase/convayAuth");
    const { resetPreMeetingRpcCapabilityCache } = await import("../app/services/meetings/preMeetingRpcService");
    resetPreMeetingRpcCapabilityCache();

    const reminderCalls: Array<Record<string, unknown>> = [];
    const authReqSpy = vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(
      async (path, init) => {
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (path.startsWith("/rest/v1/convay_entity_records")) {
          return new Response(
            JSON.stringify([
              {
                record_id: "MTG-100",
                revision: 4,
                tenant_id: null,
                payload: { id: "MTG-100", meeting_date: "2027-02-15", start_time: "10:00" },
              },
            ]),
            { status: 200 },
          );
        }
        if (path.endsWith("/rest/v1/rpc/convay_read_premeeting_roster")) {
          return new Response(
            JSON.stringify({
              tenant_id: null,
              record_id: "MTG-100",
              revision: 4,
              participants: [{ user_id: "u-1", participant_id: "P1", link_id: "L1", response: "Pending" }],
            }),
            { status: 200 },
          );
        }
        if (path.endsWith("/rest/v1/rpc/convay_manage_meeting_reminders")) {
          if (body.p_action === "read") {
            const intent = body.p_payload as Record<string, unknown>;
            if (intent.target_scope) return new Response(JSON.stringify({
              tenant_id: null, record_id: "MTG-100", meeting_revision: 4, target_scope: intent.target_scope,
              hours_before: intent.hours_before, user_ids: ["u-1"], scheduled_for: "2027-02-14T04:00:00Z",
            }), { status: 200 });
            return new Response(JSON.stringify({ provider_configured: false, items: [] }), { status: 200 });
          }
          reminderCalls.push(body);
          return new Response(
            JSON.stringify({
              meeting_revision: 4,
              provider_configured: false,
              items: [{ id: "rem-1", user_id: "u-1", state: "queued", revision: 1 }],
              replayed: false,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify([]), { status: 200 });
      },
    );

    const onClose = vi.fn();
    renderWithStore(<MeetingRemindersModal meeting={baseMeeting} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: /Save & Queue Reminder/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());

    expect(reminderCalls).toHaveLength(1);
    const payload = reminderCalls[0].p_payload as Record<string, unknown>;
    expect(payload.meeting_revision).toBe(4);
    expect(payload.user_ids).toEqual(["u-1"]);
    expect(payload.scheduled_for).toBe("2027-02-14T04:00:00Z");
    expect(String(payload.scheduled_for)).toMatch(
      /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/,
    );

    authReqSpy.mockRestore();
  });

  it("ReviewQuorumModal & ResolveReadinessModal (MT-25) distinguish queued vs delivered invitations and persist readiness", async () => {
    mockRegistries.govBodies = [{ id: "GB-1", body_id: "GB-1", body_name: "Board of Directors" }];
    mockRegistries.quorumRules = [{ id: "QR-1", status: "Active", governance_body_id: "GB-1", minimum_members: "1", quorum_percent: "50" }];
    mockRegistries.participantLinks = [
      { id: "L1", meeting_id: "MTG-100", user_id: "u1", quorum_eligible: true, participant_type: "Chairperson", invitation_status: "queued" },
    ];
    mockRegistries.deliveries = [
      { id: "DLV-1", meeting_id: "MTG-100", delivery_type: "invitation", delivery_status: "Queued" },
    ];
    renderWithStore(<ReviewQuorumModal meeting={baseMeeting} onClose={vi.fn()} />);
    expect(screen.getByText(/Met \(1\/1\)/)).toBeInTheDocument();

    const onCloseReady = vi.fn();
    renderWithStore(<ResolveReadinessModal meeting={baseMeeting} onClose={onCloseReady} />);
    // Queued invitation must NOT show as confirmed delivered!
    expect(screen.getByText(/Invitations queued \(awaiting confirmed delivery\)/i)).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText(/Explain why the meeting is ready/i), {
      target: { value: "Chair authorized pre-read override" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Override & Mark Ready/i }));
    await waitFor(() => expect(mockRegistries.updateMeeting).toHaveBeenCalledWith(
      "MTG-100",
      expect.objectContaining({ readiness: "Ready" }),
    ));
    expect(onCloseReady).toHaveBeenCalledOnce();
  });

  it("has zero simulated setTimeout delays, zero Date.now() ID generation, and zero excluded personal names", () => {
    const files = [
      "src/app/pages/meetings/MeetingContextualModals.tsx",
      "src/app/pages/meetings/modals/ParticipantModals.tsx",
      "src/app/pages/meetings/modals/SchedulingModals.tsx",
      "src/app/pages/meetings/modals/DocumentPackReadinessModals.tsx",
      "src/app/pages/meetings/modals/LiveSessionModals.tsx",
      "src/app/pages/meetings/modals/MinutesModals.tsx",
      "src/app/pages/meetings/modals/OutcomesArchiveModals.tsx",
      "src/app/services/meetings/meetingLifecycleService.ts",
      "src/app/services/meetings/durableActionRecovery.ts",
      "src/app/services/meetings/preMeetingLifecycleService.ts",
      "src/app/services/meetings/postMeetingLifecycleService.ts",
      "src/app/services/meetings/preMeetingRpcService.ts",
      "src/app/pages/return-register/RSVPManagementPage.tsx",
      "src/app/pages/return-register/OnlineReturnRegisterPage.tsx",
    ];
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      expect(src).not.toMatch(/setTimeout\s*\(/);
      expect(src).not.toMatch(/\bnadia\b/i);
    }
    for (const svcFile of [
      "src/app/services/meetings/meetingLifecycleService.ts",
      "src/app/services/meetings/durableActionRecovery.ts",
      "src/app/services/meetings/preMeetingLifecycleService.ts",
      "src/app/services/meetings/postMeetingLifecycleService.ts",
    ]) {
      expect(readFileSync(svcFile, "utf8")).not.toMatch(/Date\.now\s*\(/);
    }
  });
});
