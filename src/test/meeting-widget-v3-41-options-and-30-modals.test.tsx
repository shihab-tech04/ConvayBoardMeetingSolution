import React from "react";
import "@testing-library/jest-dom/vitest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { store } from "../app/store/store";
import { setCurrentUser } from "../app/store/currentUserSlice";
import {
  MEETING_STEP_CATALOG,
  cloneStepFromCatalog,
} from "../app/pages/meetings/templateEngine/meetingStepCatalog";
import {
  collectStepFields,
  hydrateFromSqlDefinition,
  serializeToSqlDefinition,
  type TemplateBuilderStep,
} from "../app/pages/meetings/templateEngine/templateSchema";
import { validateTemplatePublishReadiness } from "../app/pages/meetings/templateEngine/templateDependencies";
import { DynamicMeetingWizard } from "../app/pages/return-register/DynamicMeetingWizard";
import { SavedMeetingTemplatePanel } from "../app/pages/meetings/templateEngine/SavedMeetingTemplatePanel";
import { MeetingContextualModals } from "../app/pages/meetings/MeetingContextualModals";
import {
  meetingApprovalSchedulingBlocker,
  isMeetingApprovalReviewReached,
  assertMeetingApprovalConfiguration,
} from "../app/pages/return-register/meetingApprovalPrerequisite";
import {
  beginDurableActionIntent,
  clearDurableActionIntent,
  readDurableActionIntent,
  markDurableActionFailed,
} from "../app/services/meetings/durableActionRecovery";

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

const asyncControl = vi.hoisted(() => ({
  pollsAdd: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: toastMock }));

vi.mock("../app/services/meetings/meetingLifecycleService", async () => {
  const actual = await vi.importActual<typeof import("../app/services/meetings/meetingLifecycleService")>(
    "../app/services/meetings/meetingLifecycleService",
  );
  return {
    ...actual,
    readPreMeetingInvitations: vi.fn().mockResolvedValue([]),
    readMyPreMeetingRsvp: vi.fn().mockResolvedValue(null),
    readPreMeetingRoster: vi.fn().mockResolvedValue(null),
    readRosterFinalization: vi.fn().mockResolvedValue(null),
    readPreMeetingReadiness: vi.fn().mockResolvedValue(null),
    readPreMeetingReminders: vi.fn().mockResolvedValue([]),
    readPreMeetingAcknowledgements: vi.fn().mockResolvedValue([]),
  };
});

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
    useParticipantRegistry: () => ({
      ...emptyReg(),
      items: [
        {
          id: "PRT-1",
          participant_id: "PRT-1",
          meeting_id: "MTG-FULL-01",
          name: "Dr. Farhana Ahmed",
          role: "Chairperson",
          designation: "Chair",
          email: "chair@convay.com",
          rsvp_status: "Accepted",
          attendance_status: "Present",
          user_id: "usr-chair",
        },
      ],
    }),
    useMeetingRegistry: () => ({
      ...emptyReg(),
      items: [
        {
          id: "MTG-FULL-01",
          meeting_id: "MTG-FULL-01",
          meeting_title: "Annual Board Governance Session",
          committee: "Board of Directors",
          approval_status: "In Progress",
        },
      ],
    }),
    useRSVPRegistry: () => ({
      ...emptyReg(),
      items: [
        {
          id: "RSVP-1",
          meeting_id: "MTG-FULL-01",
          participant_id: "PRT-1",
          participant_name: "Dr. Farhana Ahmed",
          response: "Accepted",
          response_date: "2026-12-01",
        },
      ],
    }),
    useGovernanceRegistry: () => ({
      ...emptyReg(),
      items: [{ id: "GOV-1", name: "Board of Directors", quorum_rule: "Majority" }],
    }),
    useMeetingParticipantLinkRegistry: () => ({
      ...emptyReg(),
      items: [
        {
          id: "LNK-1",
          meeting_id: "MTG-FULL-01",
          user_id: "usr-chair",
          participant_type: "Chairperson",
          is_required: true,
          quorum_eligible: true,
          voting_eligible: true,
          invitation_status: "Sent",
        },
      ],
    }),
    useQuorumRuleRegistry: () => emptyReg(),
    useDeliveryRegistry: () => emptyReg(),
    useAvailabilityPollRegistry: () => ({
      ...emptyReg(),
      add: asyncControl.pollsAdd,
    }),
    useDocumentRegistry: () => ({
      ...emptyReg(),
      items: [
        {
          id: "DOC-1",
          document_id: "DOC-1",
          meeting_id: "MTG-FULL-01",
          document_title: "FY26 Financial Pack",
          category: "Board Paper",
          version: "1.0",
          confidentiality: "Confidential",
        },
      ],
    }),
    useBoardPackRegistry: () => ({
      ...emptyReg(),
      items: [
        {
          id: "BP-1",
          pack_id: "BP-1",
          meeting_id: "MTG-FULL-01",
          pack_title: "Q4 Board Pack",
          status: "Draft",
          version: "1.0",
        },
      ],
    }),
    useAgendaRegistry: () => ({
      ...emptyReg(),
      items: [
        {
          id: "AG-1",
          agenda_id: "AG-1",
          meeting_id: "MTG-FULL-01",
          agenda_title: "FY26 Budget Sign-Off",
        },
      ],
    }),
    useDocumentAcknowledgementRegistry: () => emptyReg(),
    useReminderRegistry: () => emptyReg(),
    useConflictRegistry: () => emptyReg(),
    useAttendanceRegistry: () => ({
      ...emptyReg(),
      items: [
        {
          id: "ATT-1",
          meeting_id: "MTG-FULL-01",
          participant_id: "PRT-1",
          participant_name: "Dr. Farhana Ahmed",
          role: "Chairperson",
          attendance_mode: "Present",
          quorum_eligible: "Yes",
        },
      ],
    }),
    useQuorumEventRegistry: () => emptyReg(),
    useLiveMeetingSessionRegistry: () => ({
      ...emptyReg(),
      items: [{ id: "LVS-1", meeting_id: "MTG-FULL-01", session_status: "active" }],
    }),
    useMinutesRegistry: () => ({
      ...emptyReg(),
      items: [
        {
          id: "MIN-1",
          minutes_id: "MIN-1",
          meeting_id: "MTG-FULL-01",
          meeting_title: "Annual Board Governance Session",
          approval_status: "Signed",
          version: "1.0",
          minute_taker: "Company Secretary",
        },
      ],
    }),
    useDecisionRegistry: () => emptyReg(),
    useResolutionRegistry: () => emptyReg(),
    useActionItemRegistry: () => ({
      ...emptyReg(),
      items: [
        {
          id: "ACT-1",
          action_id: "ACT-1",
          source_meeting: "MTG-FULL-01",
          meeting_id: "MTG-FULL-01",
          action_title: "Submit quarterly filing",
          action_owner: "Dr. Farhana Ahmed",
          due_date: "2026-12-20",
          completion_status: "Open",
          progress: "20%",
        },
      ],
    }),
    useProgressUpdateRegistry: () => emptyReg(),
    useReviewRegistry: () => emptyReg(),
    useAuditEventRegistry: () => emptyReg(),
  };
});

const ALL_30_MODAL_ACTIONS = [
  "manage_participants",
  "send_invitations",
  "manage_rsvp",
  "confirm_participants",
  "add_external_invitee",
  "assign_alternate",
  "add_conflict_declaration",
  "create_availability_poll",
  "reschedule_meeting",
  "review_quorum",
  "resolve_readiness",
  "add_document",
  "create_board_pack",
  "publish_board_pack",
  "upload_new_version",
  "track_acknowledgements",
  "send_reminders",
  "view_decisions",
  "view_resolutions",
  "view_actions",
  "prepare_minutes",
  "record_attendance",
  "verify_quorum",
  "assign_action_item",
  "end_meeting",
  "review_minutes",
  "publish_minutes",
  "action_followup",
  "meeting_feedback",
  "archive_meeting",
] as const;

const FULL_MEETING = {
  id: "MTG-FULL-01",
  meeting_id: "MTG-FULL-01",
  meeting_title: "Annual Board Governance Session",
  committee: "Board of Directors",
  meeting_date: "2026-12-15",
  start_time: "10:00",
  end_time: "12:00",
  time_zone: "Asia/Dhaka (GMT+6)",
  approval_status: "In Progress",
  feedback_allow_anonymous: true,
};

describe("Convay Meeting Widget V3 — All 41 Options (MT-01..MT-41), All 30 Modals (MOD-01..MOD-30), and Lifecycle Safety", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    document.body.style.overflow = "";
    asyncControl.pollsAdd.mockResolvedValue(true);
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
  });

  it("validates all 41 catalog options (MT-01..MT-41) across SQL round-trip, publish readiness, DynamicMeetingWizard preview, and SavedMeetingTemplatePanel readback", () => {
    expect(MEETING_STEP_CATALOG).toHaveLength(41);

    const expectedCodes = Array.from(
      { length: 41 },
      (_, idx) => `MT-${String(idx + 1).padStart(2, "0")}`,
    );
    expect(MEETING_STEP_CATALOG.map((o) => o.catalogId)).toEqual(expectedCodes);

    // Clone every single option and verify individual publish readiness + SQL round-trip
    const allCloned: TemplateBuilderStep[] = [];
    for (const opt of MEETING_STEP_CATALOG) {
      const cloned = cloneStepFromCatalog(
        opt.catalogId,
        [],
        opt.catalogId === "MT-41"
          ? { title: "Custom Governance Gate", shortTitle: "Custom Gate", phase: "planning" }
          : undefined,
      );
      expect(cloned.catalogId).toBe(opt.catalogId);
      expect(validateTemplatePublishReadiness({ steps: [cloned] })).toEqual([]);
      const sqlDef = serializeToSqlDefinition({ steps: [cloned] });
      const hydrated = hydrateFromSqlDefinition(sqlDef);
      expect(hydrated.steps[0].catalogId).toBe(opt.catalogId);
      expect(collectStepFields(hydrated.steps[0]).map((f) => f.key)).toEqual(
        collectStepFields(cloned).map((f) => f.key),
      );
      allCloned.push(cloned);
    }

    const byCode = new Map(allCloned.map((s) => [s.catalogId, s]));
    const pick = (...codes: string[]) => codes.map((c) => byCode.get(c)!);

    // Group all 41 options into valid non-overlapping publishable templates (respecting MT-01 vs MT-02/03/04/09 key boundaries)
    const phaseBatches: Array<{ title: string; steps: TemplateBuilderStep[] }> = [
      {
        title: "Planning Composite Pack (MT-01, MT-05..08, MT-10..16)",
        steps: pick("MT-01", "MT-05", "MT-06", "MT-07", "MT-08", "MT-10", "MT-11", "MT-12", "MT-13", "MT-14", "MT-15", "MT-16"),
      },
      {
        title: "Planning Modular Pack (MT-02, MT-03, MT-04, MT-09)",
        steps: pick("MT-02", "MT-03", "MT-04", "MT-09"),
      },
      { title: "Pre-Meeting Pack (MT-17..25)", steps: allCloned.slice(16, 25) },
      { title: "During-Meeting Pack (MT-26..33)", steps: allCloned.slice(25, 33) },
      { title: "Post-Meeting & Custom Pack (MT-34..41)", steps: allCloned.slice(33, 41) },
    ];
    // Confirm union of all batch steps covers every single catalog option MT-01..MT-41
    const coveredCodes = new Set(phaseBatches.flatMap((b) => b.steps.map((s) => s.catalogId)));
    expect(coveredCodes.size).toBe(41);

    for (const batch of phaseBatches) {
      const def = { steps: batch.steps };
      expect(validateTemplatePublishReadiness(def)).toEqual([]);
      const sqlDef = serializeToSqlDefinition(def);
      const hydrated = hydrateFromSqlDefinition(sqlDef);

      const { unmount } = render(
        <Provider store={store}>
          <DynamicMeetingWizard
            open
            mode="preview"
            title={batch.title}
            definition={hydrated}
            onClose={vi.fn()}
            onSubmitMeeting={vi.fn()}
          />
        </Provider>,
      );
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      unmount();

      const { unmount: unmountPanel } = render(
        <SavedMeetingTemplatePanel
          phases={["planning", "pre_meeting", "during_meeting", "post_meeting"]}
          meeting={{
            id: "MTG-READBACK-1",
            template_id: "tpl-readback",
            template_key: "tpl_readback",
            template_title: batch.title,
            template_revision: 1,
            template_snapshot_json: JSON.stringify(hydrated),
            custom_fields_json: JSON.stringify({ meeting_title: "Board Review" }),
          }}
        />,
      );
      expect(screen.getByText(new RegExp(batch.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))).toBeInTheDocument();
      unmountPanel();
    }
  });

  it("renders all 30 contextual modals (MOD-01..MOD-30) via MeetingContextualModals with accessible dialogs, zero orphan/nested labels, and Escape dismissal", () => {
    expect(ALL_30_MODAL_ACTIONS).toHaveLength(30);

    for (const actionId of ALL_30_MODAL_ACTIONS) {
      const onClose = vi.fn();
      const { unmount } = render(
        <Provider store={store}>
          <MeetingContextualModals
            meeting={FULL_MEETING}
            actionId={actionId}
            onClose={onClose}
            onMeetingUpdate={vi.fn().mockResolvedValue(FULL_MEETING)}
          />
        </Provider>,
      );

      const dialog = screen.getByRole("dialog");
      expect(dialog).toBeInTheDocument();
      expect(dialog).toHaveAttribute("aria-modal", "true");
      expect(dialog).toHaveAttribute("aria-labelledby");

      // Zero nested <label> inside <label>, and every <label> is bound via htmlFor or wraps a control
      expect(dialog.querySelectorAll("label label")).toHaveLength(0);
      dialog.querySelectorAll("label").forEach((lbl) => {
        const forId = lbl.getAttribute("for");
        const hasNested = Boolean(lbl.querySelector("input, select, textarea"));
        if (forId) {
          expect(dialog.querySelector(`#${CSS.escape(forId)}`)).not.toBeNull();
        } else {
          expect(hasNested).toBe(true);
        }
      });

      // Escape dismisses the modal cleanly
      fireEvent.keyDown(window, { key: "Escape" });
      expect(onClose).toHaveBeenCalledTimes(1);
      unmount();
    }
  });

  it("UX-G09: enforces single-flight submission lock and reuses exact request_id across retry after failure", async () => {
    let rejectFirst: ((err: Error) => void) | null = null;
    const seenRequestIds: string[] = [];

    asyncControl.pollsAdd.mockImplementationOnce(
      (record: { request_id: string }) =>
        new Promise<boolean>((_resolve, reject) => {
          seenRequestIds.push(record.request_id);
          rejectFirst = reject;
        }),
    );
    asyncControl.pollsAdd.mockImplementationOnce(async (record: { request_id: string }) => {
      seenRequestIds.push(record.request_id);
      return true;
    });

    const onClose = vi.fn();
    render(
      <Provider store={store}>
        <MeetingContextualModals
          meeting={FULL_MEETING}
          actionId="create_availability_poll"
          onClose={onClose}
          onMeetingUpdate={vi.fn().mockResolvedValue(FULL_MEETING)}
        />
      </Provider>,
    );

    fireEvent.change(screen.getByLabelText("Proposed Date 1"), { target: { value: "2026-12-20" } });
    const createBtn = screen.getByRole("button", { name: /Create Poll/i });

    // Rapid double-click must only dispatch 1 single-flight call
    fireEvent.click(createBtn);
    fireEvent.click(createBtn);
    expect(asyncControl.pollsAdd).toHaveBeenCalledTimes(1);

    // Reject first attempt -> modal stays open, shows error, retains request_id
    rejectFirst?.(new Error("Transient gateway timeout"));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Transient gateway timeout/i));
    expect(onClose).not.toHaveBeenCalled();

    // Retry reuses the EXACT same request_id and closes on confirmed success
    fireEvent.click(screen.getByRole("button", { name: /Create Poll/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(seenRequestIds).toHaveLength(2);
    expect(seenRequestIds[1]).toBe(seenRequestIds[0]);
  });

  it("B04: enforces MT-17 approval prerequisite rules and tenant-scoped durable recovery isolation", () => {
    // 1. Approval-required draft cannot bypass approval
    expect(
      meetingApprovalSchedulingBlocker({ require_pre_schedule_signoff: true }),
    ).toMatch(/approval is required/i);

    // 2. Resumed approval-required draft cannot bypass by toggling field false before saving
    expect(
      meetingApprovalSchedulingBlocker(
        { require_pre_schedule_signoff: false },
        { require_pre_schedule_signoff: true },
      ),
    ).toMatch(/saved draft requires approval/i);

    // 3. Direct scheduling allowed when approval is not required
    expect(
      meetingApprovalSchedulingBlocker({ require_pre_schedule_signoff: false }),
    ).toBeUndefined();

    // 4. Review step check respects dynamic template step length
    expect(
      isMeetingApprovalReviewReached({
        draft_current_step: 2,
        template_snapshot_json: { steps: [{}, {}, {}] },
      }),
    ).toBe(true);
    expect(
      isMeetingApprovalReviewReached({
        draft_current_step: 1,
        template_snapshot_json: { steps: [{}, {}, {}] },
      }),
    ).toBe(false);

    // 5. Readback configuration verification catches mismatched writebacks
    expect(() =>
      assertMeetingApprovalConfiguration(
        { require_pre_schedule_signoff: false },
        { require_pre_schedule_signoff: true },
      ),
    ).toThrow(/readback did not match/i);

    // 6. Strict tenant isolation in durable recovery storage (tenant-A vs tenant-B)
    const scopeA = { tenantId: "tenant-A", actorUserId: "usr-1", recordId: "MTG-1", actionKey: "approve" };
    const scopeB = { tenantId: "tenant-B", actorUserId: "usr-1", recordId: "MTG-1", actionKey: "approve" };
    const intentA = beginDurableActionIntent(scopeA, { payloadFingerprint: "fp-a" });
    markDurableActionFailed(scopeA, new Error("Network dropped"));
    expect(readDurableActionIntent(scopeA)?.requestId).toBe(intentA.requestId);
    expect(readDurableActionIntent(scopeB)).toBeNull();
    clearDurableActionIntent(scopeA);
    expect(readDurableActionIntent(scopeA)).toBeNull();
  });
});
