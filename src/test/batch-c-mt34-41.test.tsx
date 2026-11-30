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
  STEP_PHASES,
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
import {
  PrepareMinutesModal,
  MinutesReviewModal,
  PublishMinutesModal,
  ActionFollowUpModal,
  MeetingFeedbackModal,
  ArchiveMeetingModal,
} from "../app/pages/meetings/MeetingContextualModals";
import type { ActionContext } from "../app/actions/types";

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

const registryMocks = vi.hoisted(() => ({
  minutesItems: [] as Array<Record<string, unknown>>,
  minutesAdd: vi.fn(),
  minutesUpdate: vi.fn(),
  minutesRefresh: vi.fn(),
  reviewAdd: vi.fn(),
  reviewRefresh: vi.fn(),
  deliveryAdd: vi.fn(),
  deliveryRefresh: vi.fn(),
  meetingUpdate: vi.fn(),
  meetingRefresh: vi.fn(),
  actionItems: [
    {
      id: "ACT-C-01",
      action_id: "ACT-C-01",
      action_title: "Finalize Q4 stress-test memo",
      source_meeting: "MTG-C-01",
      assigned_to: "Chief Risk Officer",
      action_owner: "Chief Risk Officer",
      due_date: "2026-12-20",
      progress: "25%",
      implementation_status: "Open",
      action_status: "Open",
      approval_status: "Approved",
    },
  ],
  actionUpdate: vi.fn(),
  actionRefresh: vi.fn(),
  progressAdd: vi.fn(),
  progressRefresh: vi.fn(),
  auditAdd: vi.fn(),
  auditRefresh: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: toastMock }));

vi.mock("../app/data/boardMeetingData", async () => {
  const actual = await vi.importActual<typeof import("../app/data/boardMeetingData")>(
    "../app/data/boardMeetingData",
  );
  return {
    ...actual,
    useMinutesRegistry: () => ({
      items: registryMocks.minutesItems,
      add: registryMocks.minutesAdd,
      update: registryMocks.minutesUpdate,
      refresh: registryMocks.minutesRefresh,
    }),
    useReviewRegistry: () => ({
      items: [],
      add: registryMocks.reviewAdd,
      refresh: registryMocks.reviewRefresh,
    }),
    useDeliveryRegistry: () => ({
      items: [],
      add: registryMocks.deliveryAdd,
      refresh: registryMocks.deliveryRefresh,
    }),
    useMeetingRegistry: () => ({
      items: [],
      update: registryMocks.meetingUpdate,
      refresh: registryMocks.meetingRefresh,
    }),
    useParticipantRegistry: () => ({
      items: [
        {
          id: "PRT-C-1",
          participant_id: "PRT-C-1",
          meeting_id: "MTG-C-01",
          name: "Director Farhana",
          role: "Committee Member",
        },
      ],
    }),
    useActionItemRegistry: () => ({
      items: registryMocks.actionItems,
      update: registryMocks.actionUpdate,
      refresh: registryMocks.actionRefresh,
    }),
    useProgressUpdateRegistry: () => ({
      items: [],
      add: registryMocks.progressAdd,
      refresh: registryMocks.progressRefresh,
    }),
    useAuditEventRegistry: () => ({
      items: [],
      add: registryMocks.auditAdd,
      refresh: registryMocks.auditRefresh,
    }),
  };
});

const BATCH_C_POST_IDS = ["MT-34", "MT-35", "MT-36", "MT-37", "MT-38", "MT-39", "MT-40"] as const;

describe("Batch C (MT-34..41) Post-Meeting Workflows, Custom Steps & SQL Modals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    registryMocks.minutesItems = [];
    registryMocks.minutesAdd.mockResolvedValue(true);
    registryMocks.minutesUpdate.mockResolvedValue(true);
    registryMocks.minutesRefresh.mockResolvedValue(undefined);
    registryMocks.reviewAdd.mockResolvedValue(true);
    registryMocks.reviewRefresh.mockResolvedValue(undefined);
    registryMocks.deliveryAdd.mockResolvedValue(true);
    registryMocks.deliveryRefresh.mockResolvedValue(undefined);
    registryMocks.meetingUpdate.mockResolvedValue(true);
    registryMocks.meetingRefresh.mockResolvedValue(undefined);
    registryMocks.actionUpdate.mockResolvedValue(true);
    registryMocks.actionRefresh.mockResolvedValue(undefined);
    registryMocks.progressAdd.mockResolvedValue(true);
    registryMocks.progressRefresh.mockResolvedValue(undefined);
    registryMocks.auditAdd.mockResolvedValue(true);
    registryMocks.auditRefresh.mockResolvedValue(undefined);

    store.dispatch(
      setCurrentUser({
        id: "usr-sec",
        name: "Company Secretary",
        shortName: "CS",
        designation: "Company Secretary",
        email: "secretary@convay.com",
        circle: "HQ",
        zone: "HQ",
        employeeId: "EMP-200",
        role: "admin",
      }),
    );
  });

  it("unlocks MT-34..40 as supported post_meeting steps and supports MT-41 multi-phase custom steps across all 4 phases", () => {
    for (const id of BATCH_C_POST_IDS) {
      const opt = getCatalogOption(id);
      expect(opt).toBeDefined();
      expect(opt?.phase).toBe("post_meeting");
      expect(opt?.capabilityStatus).toBe("supported");
      expect(canAddCatalogStep(opt!, []).allowed).toBe(true);

      const cloned = cloneStepFromCatalog(id, []);
      expect(cloned.sections.length).toBeGreaterThanOrEqual(1);
      expect(collectStepFields(cloned).length).toBeGreaterThanOrEqual(3);
      expect(validateTemplatePublishReadiness({ steps: [cloned] })).toEqual([]);

      const sqlDef = serializeToSqlDefinition({ steps: [cloned] });
      const hydrated = hydrateFromSqlDefinition(sqlDef);
      expect(hydrated.steps[0].catalogId).toBe(id);
      expect(collectStepFields(hydrated.steps[0]).map((f) => f.key)).toEqual(
        collectStepFields(cloned).map((f) => f.key),
      );
    }

    // MT-41 supports multiple custom steps across every lifecycle phase
    const customSteps = STEP_PHASES.map((phase, idx) => {
      const step = cloneStepFromCatalog("MT-41", [], {
        title: `Custom ${phase} Gate`,
        shortTitle: `Gate ${idx + 1}`,
        phase,
      });
      step.sections[0].fields.push({
        id: `fld_${phase}`,
        key: `custom_${phase}_note`,
        label: `Note for ${phase}`,
        uiType: "text",
        sqlType: "text",
        width: "full",
        required: false,
      });
      return step;
    });
    const sqlCustom = serializeToSqlDefinition({ steps: customSteps });
    const hydratedCustom = hydrateFromSqlDefinition(sqlCustom);
    expect(hydratedCustom.steps.map((s) => s.phase)).toEqual([...STEP_PHASES]);
    expect(validateTemplatePublishReadiness(hydratedCustom)).toEqual([]);

    render(<AddStepModal open existingSteps={[]} onClose={vi.fn()} onAddStep={vi.fn()} />);
    for (const id of [...BATCH_C_POST_IDS, "MT-41"]) {
      const card = screen.getByTestId(`catalog-option-${id}`);
      expect(card).not.toHaveTextContent(/Backend integration required/i);
      expect(card.querySelector("button")).not.toBeDisabled();
    }
  });

  it("enforces order-independent Batch C validations and renders post-meeting policy banner in DynamicMeetingWizard", () => {
    const steps = BATCH_C_POST_IDS.map((id) => cloneStepFromCatalog(id, []));
    const def = { steps };

    const blockers = validateTemplateWorkflowDependencies(def, {
      minutes_draft_due_days: 90,
      minutes_review_window_days: 0,
      followup_overdue_escalation_days: 120,
      feedback_enabled: true,
      feedback_window_days: 0,
      archive_retention_years: 150,
    });
    expect(blockers.some((b) => /Minutes draft turnaround/i.test(b.label))).toBe(true);
    expect(blockers.some((b) => /Minutes review window/i.test(b.label))).toBe(true);
    expect(blockers.some((b) => /Overdue action escalation/i.test(b.label))).toBe(true);
    expect(blockers.some((b) => /Feedback collection window/i.test(b.label))).toBe(true);
    expect(blockers.some((b) => /Archival retention period/i.test(b.label))).toBe(true);

    const cleanBlockers = validateTemplateWorkflowDependencies(def, {
      minutes_draft_due_days: 5,
      minutes_review_window_days: 5,
      followup_overdue_escalation_days: 3,
      feedback_enabled: true,
      feedback_window_days: 7,
      archive_retention_years: 7,
    });
    expect(cleanBlockers).toEqual([]);

    render(
      <Provider store={store}>
        <DynamicMeetingWizard
          open
          mode="create"
          definition={{ steps: [cloneStepFromCatalog("MT-34", [])] }}
          onClose={vi.fn()}
          onSubmitMeeting={vi.fn().mockResolvedValue(true)}
        />
      </Provider>,
    );
    expect(screen.getByRole("status")).toHaveTextContent(/post-meeting workflow settings save with the meeting/i);
  });

  it("exposes Batch C post-meeting actions for Awaiting Minutes & Completed meetings with canonical PERM_GROUPS mappings", () => {
    const baseCtx: ActionContext = {
      entity: "meeting",
      record: { id: "MTG-C-01", meeting_id: "MTG-C-01", approval_status: "Awaiting Minutes" },
      currentUser: { id: "usr-sec", name: "Company Secretary" },
      userRole: "Secretary",
      meetingRoles: ["secretary"],
      permissions: ALL_PERM_IDS,
    };

    const awaitingIds = resolveMeetingActions(baseCtx).filter((a) => a.visible).map((a) => a.id);
    for (const expected of ["prepare_minutes", "review_minutes", "publish_minutes", "action_followup", "meeting_feedback"]) {
      expect(awaitingIds).toContain(expected);
      const perm = permissionForAction("meeting", expected);
      expect(perm).not.toBeNull();
      expect(ALL_PERM_IDS).toContain(perm!);
    }

    const completedIds = resolveMeetingActions({
      ...baseCtx,
      record: { ...baseCtx.record, approval_status: "Completed" },
    })
      .filter((a) => a.visible)
      .map((a) => a.id);
    for (const expected of ["view_record", "create_next_meeting", "review_minutes", "publish_minutes", "action_followup", "meeting_feedback", "archive_meeting"]) {
      expect(completedIds).toContain(expected);
      const perm = permissionForAction("meeting", expected);
      expect(perm).not.toBeNull();
      expect(ALL_PERM_IDS).toContain(perm!);
    }
  });

  it("executes PrepareMinutes, MinutesReview, PublishMinutes, ActionFollowUp, MeetingFeedback, and ArchiveMeeting modals with real SQL ACK and prerequisite guards", async () => {
    const meeting = {
      id: "MTG-C-01",
      meeting_id: "MTG-C-01",
      meeting_title: "Annual Governance Review",
      secretary: "Company Secretary",
      approval_status: "Awaiting Minutes",
      minutes_default_template: "Condensed",
      archive_retention_years: 10,
      archive_require_approved_minutes: true,
    };

    // 1. PrepareMinutesModal honors saved template default and writes Draft to SQL
    const onClosePrep = vi.fn();
    const { unmount: unmountPrep } = render(
      <Provider store={store}>
        <PrepareMinutesModal meeting={meeting} onClose={onClosePrep} />
      </Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Create Minutes/i }));
    await waitFor(() =>
      expect(registryMocks.minutesAdd).toHaveBeenCalledWith(
        expect.objectContaining({ minutes_template: "Condensed", approval_status: "Draft" }),
      ),
    );
    expect(onClosePrep).toHaveBeenCalledTimes(1);
    unmountPrep();

    // 2. MinutesReviewModal approves draft minutes and persists review audit
    registryMocks.minutesItems = [
      { id: "MIN-001", minutes_id: "MIN-001", meeting_id: "MTG-C-01", version: "1.0", approval_status: "Draft" },
    ];
    const onCloseRev = vi.fn();
    const { unmount: unmountRev } = render(
      <Provider store={store}>
        <MinutesReviewModal meeting={meeting} onClose={onCloseRev} />
      </Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Approve & Sign Off/i }));
    await waitFor(() => expect(registryMocks.reviewAdd).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(registryMocks.minutesUpdate).toHaveBeenCalledWith(
        "MIN-001",
        expect.objectContaining({ approval_status: "Approved" }),
      ),
    );
    expect(onCloseRev).toHaveBeenCalledTimes(1);
    unmountRev();

    // 3. PublishMinutesModal publishes Approved minutes, logs delivery, and completes meeting
    registryMocks.minutesItems = [
      { id: "MIN-001", minutes_id: "MIN-001", meeting_id: "MTG-C-01", version: "1.0", approval_status: "Approved" },
    ];
    const onClosePub = vi.fn();
    const { unmount: unmountPub } = render(
      <Provider store={store}>
        <PublishMinutesModal meeting={meeting} onClose={onClosePub} />
      </Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Publish & Distribute/i }));
    await waitFor(() => expect(registryMocks.deliveryAdd).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(registryMocks.meetingUpdate).toHaveBeenCalledWith(
        "MTG-C-01",
        expect.objectContaining({ approval_status: "Completed" }),
      ),
    );
    expect(onClosePub).toHaveBeenCalledTimes(1);
    unmountPub();

    // 4. ActionFollowUpModal persists progress update and updates action item
    const onCloseFup = vi.fn();
    const { unmount: unmountFup } = render(
      <Provider store={store}>
        <ActionFollowUpModal meeting={meeting} onClose={onCloseFup} />
      </Provider>,
    );
    fireEvent.change(screen.getByLabelText(/Follow-up Progress Note/i), {
      target: { value: "Drafted memo and circulated for CFO sign-off" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Log Progress Update/i }));
    await waitFor(() => expect(registryMocks.progressAdd).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(registryMocks.actionUpdate).toHaveBeenCalledTimes(1));
    unmountFup();

    // 5. MeetingFeedbackModal persists director effectiveness feedback
    const onCloseFb = vi.fn();
    const { unmount: unmountFb } = render(
      <Provider store={store}>
        <MeetingFeedbackModal meeting={meeting} onClose={onCloseFb} />
      </Provider>,
    );
    fireEvent.change(screen.getByLabelText(/Feedback Comments/i), {
      target: { value: "Board pack was concise and well structured." },
    });
    fireEvent.click(screen.getByRole("button", { name: /Submit Feedback/i }));
    await waitFor(() => expect(registryMocks.reviewAdd).toHaveBeenCalledTimes(2));
    expect(onCloseFb).toHaveBeenCalledTimes(1);
    unmountFb();

    // 6. ArchiveMeetingModal blocks when minutes are only Draft, then seals & archives once Published
    registryMocks.minutesItems = [
      { id: "MIN-001", minutes_id: "MIN-001", meeting_id: "MTG-C-01", version: "1.0", approval_status: "Draft" },
    ];
    const onCloseArcBlocked = vi.fn();
    const { unmount: unmountArcBlocked } = render(
      <Provider store={store}>
        <ArchiveMeetingModal meeting={{ ...meeting, approval_status: "Completed" }} onClose={onCloseArcBlocked} />
      </Provider>,
    );
    expect(screen.getByRole("button", { name: /Seal & Archive Meeting/i })).toBeDisabled();
    unmountArcBlocked();

    registryMocks.minutesItems = [
      { id: "MIN-001", minutes_id: "MIN-001", meeting_id: "MTG-C-01", version: "1.0", approval_status: "Published" },
    ];
    const onCloseArc = vi.fn();
    render(
      <Provider store={store}>
        <ArchiveMeetingModal meeting={{ ...meeting, approval_status: "Completed" }} onClose={onCloseArc} />
      </Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Seal & Archive Meeting/i }));
    await waitFor(() =>
      expect(registryMocks.meetingUpdate).toHaveBeenCalledWith(
        "MTG-C-01",
        expect.objectContaining({ approval_status: "Archived", archive_retention_years: 10 }),
      ),
    );
    expect(registryMocks.auditAdd).toHaveBeenCalledTimes(1);
    expect(onCloseArc).toHaveBeenCalledTimes(1);
  });

  it("maintains full 41-step catalog integrity with zero occurrences of excluded names", () => {
    expect(MEETING_STEP_CATALOG).toHaveLength(41);
    const catalogSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/app/pages/meetings/templateEngine/meetingStepCatalog.ts"),
      "utf8",
    );
    const registerSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/app/pages/return-register/OnlineReturnRegisterPage.tsx"),
      "utf8",
    );
    expect(catalogSrc).not.toMatch(/\bnadia\b/i);
    expect(registerSrc).not.toMatch(/\bnadia\b/i);
  });
});
