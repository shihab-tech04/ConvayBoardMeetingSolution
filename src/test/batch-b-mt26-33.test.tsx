import React from "react";
import "@testing-library/jest-dom/vitest";
import fs from "node:fs";
import path from "node:path";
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
  collectStepFields,
  hydrateFromSqlDefinition,
  serializeToSqlDefinition,
} from "../app/pages/meetings/templateEngine/templateSchema";
import {
  validateTemplatePublishReadiness,
  validateTemplateWorkflowDependencies,
} from "../app/pages/meetings/templateEngine/templateDependencies";
import { AddStepModal } from "../app/pages/meetings/template-builder/AddStepModal";
import { DynamicMeetingWizard } from "../app/pages/return-register/DynamicMeetingWizard";
import { resolveMeetingActions } from "../app/actions/resolvers/meetingActions";
import { permissionForAction } from "../app/services/supabase/actionPermissions";
import { ALL_PERM_IDS } from "../app/data/permissions";
import { MEETING_FULL_ACTIONS } from "../app/data/modulePageConfigs";
import {
  RecordAttendanceModal,
  VerifyQuorumModal,
  AssignActionItemModal,
  EndMeetingModal,
} from "../app/pages/meetings/MeetingContextualModals";
import type { ActionContext } from "../app/actions/types";

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

const registryMocks = vi.hoisted(() => ({
  attendanceAdd: vi.fn(),
  attendanceUpdate: vi.fn(),
  attendanceRefresh: vi.fn(),
  quorumAdd: vi.fn(),
  quorumRefresh: vi.fn(),
  actionAdd: vi.fn(),
  actionRefresh: vi.fn(),
  meetingUpdate: vi.fn(),
  meetingRefresh: vi.fn(),
  liveSessionUpdate: vi.fn(),
  liveSessionRefresh: vi.fn(),
  attendanceItems: [
    {
      id: "ATT-001",
      attendance_id: "ATT-001",
      meeting_id: "MTG-B-01",
      meeting_title: "Board Session B",
      participant_id: "PRT-1",
      participant_name: "Chairperson A",
      designation: "Chairman",
      role: "Chairperson",
      check_in_time: "2026-12-01T09:00:00Z",
      check_out_time: "",
      attendance_mode: "Present",
      quorum_eligible: "Yes",
      signed: "Yes",
      notes: "",
      created_at: "2026-12-01T09:00:00Z",
    },
  ],
  participants: [
    {
      id: "PRT-1",
      participant_id: "PRT-1",
      meeting_id: "MTG-B-01",
      meeting_title: "Board Session B",
      name: "Chairperson A",
      designation: "Chairman",
      organization: "Convay",
      role: "Chairperson",
      attendance_requirement: "Mandatory",
      email: "chair@convay.com",
      phone: "",
      rsvp_status: "Accepted",
      attendance_status: "Present",
      joined_at: "",
      left_at: "",
      proxy_for: "",
      conflict_declared: "No",
      created_at: "2026-12-01T08:00:00Z",
    },
    {
      id: "PRT-2",
      participant_id: "PRT-2",
      meeting_id: "MTG-B-01",
      meeting_title: "Board Session B",
      name: "Director Farhana",
      designation: "Director",
      organization: "Convay",
      role: "Committee Member",
      attendance_requirement: "Mandatory",
      email: "farhana@convay.com",
      phone: "",
      rsvp_status: "Accepted",
      attendance_status: "Pending",
      joined_at: "",
      left_at: "",
      proxy_for: "",
      conflict_declared: "No",
      created_at: "2026-12-01T08:00:00Z",
    },
  ],
}));

vi.mock("sonner", () => ({ toast: toastMock }));

vi.mock("../app/data/boardMeetingData", async () => {
  const actual = await vi.importActual<typeof import("../app/data/boardMeetingData")>(
    "../app/data/boardMeetingData",
  );
  return {
    ...actual,
    useParticipantRegistry: () => ({
      items: registryMocks.participants,
      add: vi.fn().mockResolvedValue(true),
      update: vi.fn().mockResolvedValue(true),
      remove: vi.fn().mockResolvedValue(true),
      refresh: vi.fn().mockResolvedValue(undefined),
    }),
    useAttendanceRegistry: () => ({
      items: registryMocks.attendanceItems,
      add: registryMocks.attendanceAdd,
      update: registryMocks.attendanceUpdate,
      refresh: registryMocks.attendanceRefresh,
    }),
    useQuorumEventRegistry: () => ({
      items: [],
      add: registryMocks.quorumAdd,
      refresh: registryMocks.quorumRefresh,
    }),
    useActionItemRegistry: () => ({
      items: [],
      add: registryMocks.actionAdd,
      update: vi.fn().mockResolvedValue(true),
      refresh: registryMocks.actionRefresh,
    }),
    useMeetingRegistry: () => ({
      items: [],
      update: registryMocks.meetingUpdate,
      refresh: registryMocks.meetingRefresh,
    }),
    useLiveMeetingSessionRegistry: () => ({
      items: [
        {
          id: "LVS-B-01",
          session_id: "LVS-B-01",
          meeting_id: "MTG-B-01",
          session_status: "active",
        },
      ],
      update: registryMocks.liveSessionUpdate,
      refresh: registryMocks.liveSessionRefresh,
    }),
    useMeetingParticipantLinkRegistry: () => ({
      items: [
        {
          id: "LNK-1",
          meeting_id: "MTG-B-01",
          user_id: "usr-chair",
          participant_type: "Chairperson",
          quorum_eligible: true,
          voting_eligible: true,
          is_required: true,
        },
        {
          id: "LNK-2",
          meeting_id: "MTG-B-01",
          user_id: "usr-dir",
          participant_type: "Committee Member",
          quorum_eligible: true,
          voting_eligible: true,
          is_required: true,
        },
      ],
    }),
    useGovernanceRegistry: () => ({ items: [] }),
    useQuorumRuleRegistry: () => ({ items: [] }),
  };
});

const BATCH_B_IDS = ["MT-26", "MT-27", "MT-28", "MT-29", "MT-30", "MT-31", "MT-32", "MT-33"] as const;

describe("Batch B (MT-26..33) During-Meeting Catalog, Validations, Actions & SQL Modals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    registryMocks.attendanceAdd.mockResolvedValue(true);
    registryMocks.attendanceUpdate.mockResolvedValue(true);
    registryMocks.attendanceRefresh.mockResolvedValue(undefined);
    registryMocks.quorumAdd.mockResolvedValue(true);
    registryMocks.quorumRefresh.mockResolvedValue(undefined);
    registryMocks.actionAdd.mockResolvedValue(true);
    registryMocks.actionRefresh.mockResolvedValue(undefined);
    registryMocks.meetingUpdate.mockResolvedValue(true);
    registryMocks.meetingRefresh.mockResolvedValue(undefined);
    registryMocks.liveSessionUpdate.mockResolvedValue(true);
    registryMocks.liveSessionRefresh.mockResolvedValue(undefined);

    store.dispatch(
      setCurrentUser({
        id: "usr-chair",
        name: "Chairperson A",
        shortName: "CA",
        designation: "Chairman",
        email: "chair@convay.com",
        circle: "HQ",
        zone: "HQ",
        employeeId: "EMP-100",
        role: "admin",
      }),
    );
  });

  it("unlocks MT-26..33 as supported during_meeting steps with canonical fields and SQL round-trip integrity", () => {
    for (const id of BATCH_B_IDS) {
      const opt = getCatalogOption(id);
      expect(opt).toBeDefined();
      expect(opt?.phase).toBe("during_meeting");
      expect(opt?.capabilityStatus).toBe("supported");
      expect(canAddCatalogStep(opt!, []).allowed).toBe(true);

      const cloned = cloneStepFromCatalog(id, []);
      expect(cloned.sections.length).toBeGreaterThanOrEqual(1);
      expect(collectStepFields(cloned).length).toBeGreaterThanOrEqual(3);

      const publishErrors = validateTemplatePublishReadiness({ steps: [cloned] });
      expect(publishErrors).toEqual([]);

      const sqlDef = serializeToSqlDefinition({ steps: [cloned] });
      const hydrated = hydrateFromSqlDefinition(sqlDef);
      expect(hydrated.steps[0].catalogId).toBe(id);
      expect(collectStepFields(hydrated.steps[0]).map((f) => f.key)).toEqual(
        collectStepFields(cloned).map((f) => f.key),
      );
    }

    render(<AddStepModal open existingSteps={[]} onClose={vi.fn()} onAddStep={vi.fn()} />);
    for (const id of BATCH_B_IDS) {
      const card = screen.getByTestId(`catalog-option-${id}`);
      expect(card).not.toHaveTextContent(/Backend integration required/i);
      expect(card.querySelector("button")).not.toBeDisabled();
    }
  });

  it("enforces order-independent Batch B field validations and renders during-meeting policy banner in DynamicMeetingWizard", () => {
    const steps = BATCH_B_IDS.map((id, idx) =>
      cloneStepFromCatalog(id, idx === 0 ? [] : [cloneStepFromCatalog("MT-26", [])]),
    );
    const def = { steps };

    const blockers = validateTemplateWorkflowDependencies(def, {
      early_join_minutes: 180,
      late_arrival_threshold_mins: 0,
      default_speaker_limit_mins: 90,
      resolution_code_prefix: "bad prefix!",
      action_default_due_days: 500,
    });
    expect(blockers.some((b) => /Early join window/i.test(b.label))).toBe(true);
    expect(blockers.some((b) => /Late arrival threshold/i.test(b.label))).toBe(true);
    expect(blockers.some((b) => /Default speaker time limit/i.test(b.label))).toBe(true);
    expect(blockers.some((b) => /Resolution reference prefix/i.test(b.label))).toBe(true);
    expect(blockers.some((b) => /Default action due window/i.test(b.label))).toBe(true);

    const validBlockers = validateTemplateWorkflowDependencies(def, {
      early_join_minutes: 15,
      late_arrival_threshold_mins: 10,
      default_speaker_limit_mins: 5,
      resolution_code_prefix: "BOD-RES",
      action_default_due_days: 14,
    });
    expect(validBlockers).toEqual([]);

    render(
      <Provider store={store}>
        <DynamicMeetingWizard
          open
          mode="create"
          definition={{ steps: [cloneStepFromCatalog("MT-26", [])] }}
          onClose={vi.fn()}
          onSubmitMeeting={vi.fn().mockResolvedValue(true)}
        />
      </Provider>,
    );
    expect(screen.getByRole("status")).toHaveTextContent(/during-meeting policy settings save with the meeting/i);
  });

  it("exposes Batch B during-meeting actions for In Progress meetings with canonical PERM_GROUPS mappings", () => {
    const ctx: ActionContext = {
      entity: "meeting",
      record: {
        id: "MTG-B-01",
        meeting_id: "MTG-B-01",
        approval_status: "In Progress",
      },
      currentUser: { id: "usr-chair", name: "Chairperson A" },
      userRole: "Chairperson",
      meetingRoles: ["host"],
      permissions: ALL_PERM_IDS,
    };

    const actions = resolveMeetingActions(ctx);
    const visibleIds = actions.filter((a) => a.visible).map((a) => a.id);
    for (const expected of [
      "continue_meeting",
      "record_attendance",
      "verify_quorum",
      "add_conflict_declaration",
      "assign_action_item",
      "end_meeting",
    ]) {
      expect(visibleIds).toContain(expected);
      const perm = permissionForAction("meeting", expected);
      expect(perm).not.toBeNull();
      expect(ALL_PERM_IDS).toContain(perm!);
    }

    // Viewers must not see host/secretary during-meeting controls
    const viewerVisible = resolveMeetingActions({ ...ctx, meetingRoles: ["viewer"] })
      .filter((a) => a.visible)
      .map((a) => a.id);
    expect(viewerVisible).toEqual([]);

    // MEETING_FULL_ACTIONS drawer catalog exposes all Batch B actions
    const fullActionIds = MEETING_FULL_ACTIONS.map((a) => a.id);
    for (const id of ["record_attendance", "verify_quorum", "add_conflict_declaration", "assign_action_item", "end_meeting"]) {
      expect(fullActionIds).toContain(id);
    }
  });

  it("executes RecordAttendanceModal, VerifyQuorumModal, AssignActionItemModal, and EndMeetingModal with real SQL ACK and stays open on failure", async () => {
    const meeting = {
      id: "MTG-B-01",
      meeting_id: "MTG-B-01",
      meeting_title: "Board Session B",
      committee: "Board of Directors",
      action_default_due_days: 21,
      seal_attendance_on_end: true,
    };

    // 1. RecordAttendanceModal updates existing attendee and refreshes
    const onCloseAtt = vi.fn();
    const { unmount: unmountAtt } = render(
      <Provider store={store}>
        <RecordAttendanceModal meeting={meeting} onClose={onCloseAtt} />
      </Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Save Attendance Entry/i }));
    await waitFor(() => expect(registryMocks.attendanceUpdate).toHaveBeenCalledTimes(1));
    expect(registryMocks.attendanceRefresh).toHaveBeenCalledTimes(1);
    unmountAtt();

    // 2. VerifyQuorumModal logs SQL quorum checkpoint
    const onCloseQuorum = vi.fn();
    const { unmount: unmountQuorum } = render(
      <Provider store={store}>
        <VerifyQuorumModal meeting={meeting} onClose={onCloseQuorum} />
      </Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Log Quorum Checkpoint/i }));
    await waitFor(() => expect(registryMocks.quorumAdd).toHaveBeenCalledTimes(1));
    expect(onCloseQuorum).toHaveBeenCalledTimes(1);
    unmountQuorum();

    // 3. AssignActionItemModal writes approval_status "Open" (requires act_create, not act_close) and stays open on SQL failure
    registryMocks.actionAdd.mockResolvedValueOnce(false);
    const onCloseAction = vi.fn();
    const { unmount: unmountAction } = render(
      <Provider store={store}>
        <AssignActionItemModal meeting={meeting} onClose={onCloseAction} />
      </Provider>,
    );
    fireEvent.change(screen.getByLabelText(/Action Title/i), {
      target: { value: "Publish revised liquidity framework" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Assign Action/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/could not be persisted to SQL/i));
    expect(registryMocks.actionAdd).toHaveBeenCalledWith(
      expect.objectContaining({ approval_status: "Open", implementation_status: "Open" }),
    );
    expect(onCloseAction).not.toHaveBeenCalled();
    unmountAction();

    // 4. EndMeetingModal atomically seals open attendance, closes active live sessions, and transitions meeting to Awaiting Minutes via convay_commit_lifecycle_action(adjourn)
    const { convayAuth } = await import("../app/services/supabase/convayAuth");
    const { resetPreMeetingRpcCapabilityCache } = await import("../app/services/meetings/preMeetingRpcService");
    resetPreMeetingRpcCapabilityCache();
    const adjournCalls: Array<Record<string, unknown>> = [];
    const authReqSpy = vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(
      async (path, init) => {
        if (path.startsWith("/rest/v1/convay_entity_records")) {
          return new Response(
            JSON.stringify([{ record_id: "MTG-B-01", revision: 1, tenant_id: null, payload: { id: "MTG-B-01", mode: "Physical" } }]),
            { status: 200 },
          );
        }
        if (path.endsWith("/rest/v1/rpc/convay_commit_lifecycle_action")) {
          const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
          adjournCalls.push(body);
          return new Response(
            JSON.stringify({
              state: "committed",
              action: "adjourn",
              request_id: body.p_request_id,
              tenant_id: null,
              record_id: "MTG-B-01",
              meeting_revision: 2,
              attendance_sealed: 1,
              sessions_ended: 1,
              approval_status: "Awaiting Minutes",
              replayed: false,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify([]), { status: 200 });
      },
    );
    const onCloseEnd = vi.fn();
    render(
      <Provider store={store}>
        <EndMeetingModal meeting={meeting} onClose={onCloseEnd} />
      </Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Confirm Adjournment/i }));
    await waitFor(() => expect(adjournCalls).toHaveLength(1));
    expect(adjournCalls[0]).toMatchObject({
      p_action: "adjourn",
      p_tenant_id: null,
      p_record_id: "MTG-B-01",
      p_expected_revision: 1,
      p_payload: {
        note: "",
        seal_attendance: true,
      },
    });
    expect(registryMocks.liveSessionRefresh).toHaveBeenCalledTimes(1);
    expect(onCloseEnd).toHaveBeenCalledTimes(1);
    authReqSpy.mockRestore();
  });

  it("enforces zero setTimeout mocks and zero occurrences of excluded names across Batch B source files", () => {
    const files = [
      path.resolve(process.cwd(), "src/app/pages/meetings/templateEngine/meetingStepCatalog.ts"),
      path.resolve(process.cwd(), "src/app/pages/meetings/MeetingContextualModals.tsx"),
      path.resolve(process.cwd(), "src/app/actions/resolvers/meetingActions.ts"),
      path.resolve(process.cwd(), "src/app/services/supabase/actionPermissions.ts"),
    ];
    for (const file of files) {
      const src = fs.readFileSync(file, "utf8");
      expect(src).not.toMatch(/\bsetTimeout\s*\(/);
      expect(src).not.toMatch(/\bnadia\b/i);
    }
    expect(MEETING_STEP_CATALOG).toHaveLength(41);
  });
});
