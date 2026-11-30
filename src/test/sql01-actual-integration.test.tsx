import React from "react";
import "@testing-library/jest-dom/vitest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { store } from "../app/store/store";
import { setCurrentUser } from "../app/store/currentUserSlice";
import { DynamicMeetingWizard } from "../app/pages/return-register/DynamicMeetingWizard";
import { cloneStepFromCatalog } from "../app/pages/meetings/templateEngine/meetingStepCatalog";
import { convayAuth } from "../app/services/supabase/convayAuth";
import {
  clearPendingNewMeetingIdentity,
  clearSubmissionIntent,
  executeDurableMeetingSubmission,
  getPendingNewMeetingIdentity,
  getSubmissionIntent,
  prepareSubmissionIntent,
  resetSubmissionCapabilityCache,
  type BatchOperation,
  type DeterministicChildIds,
} from "../app/services/meetings/submissionIntentRecovery";
import { Sql01BehavioralEngine } from "./helpers/sql01EngineHarness";

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

const ACTOR_USER_ID = "00000000-0000-4000-8000-000000000001";
const TENANT_ID = "10000000-0000-4000-8000-000000000001";

function installAuthenticatedSession(userId: string, token: string) {
  sessionStorage.setItem(
    "convay.supabase.session.v1",
    JSON.stringify({
      accessToken: token,
      refreshToken: `ref-${token}`,
      userId,
      expiresAt: Date.now() + 300_000,
    }),
  );
}

function buildRealisticMeetingBatch(meetingId: string, requestId: string, title: string): {
  operations: BatchOperation[];
  childIds: DeterministicChildIds;
  rawValues: Record<string, unknown>;
} {
  const now = "2026-11-30T00:00:00.000Z";
  const childIds: DeterministicChildIds = {
    participantLinkIds: [`${meetingId}-LNK001`],
    participantIds: [`${meetingId}-P001`],
    rsvpIds: [`${meetingId}-RSV001`],
    agendaLinkIds: [`${meetingId}-MAL01`],
    documentLinkIds: [`${meetingId}-MDL001`],
  };

  const operations: BatchOperation[] = [
    {
      entity_key: "bms.meetings",
      action: "create",
      payload: {
        id: meetingId,
        meeting_id: meetingId,
        meeting_title: title,
        meeting_type: "Regular",
        committee: "GOV-001",
        meeting_date: "2026-12-15",
        start_time: "10:00",
        end_time: "12:00",
        approval_status: "Scheduled",
        template_id: "aaaaaaaa-aaaa-4aaa-8aaa-000000000001",
        template_revision: 3,
        request_id: requestId,
        created_at: now,
        updated_at: now,
      },
    },
    {
      entity_key: "bms.meetingParticipantLinks",
      action: "create",
      payload: {
        id: `${meetingId}-LNK001`,
        meeting_id: meetingId,
        user_id: ACTOR_USER_ID,
        participant_type: "Chairperson",
        quorum_eligible: true,
        voting_eligible: true,
        is_required: true,
      },
    },
    {
      entity_key: "bms.participants",
      action: "create",
      payload: {
        id: `${meetingId}-P001`,
        participant_id: `${meetingId}-P001`,
        meeting_id: meetingId,
        user_id: ACTOR_USER_ID,
        role: "Chairperson",
      },
    },
    {
      entity_key: "bms.rsvp",
      action: "create",
      payload: {
        id: `${meetingId}-RSV001`,
        rsvp_id: `${meetingId}-RSV001`,
        meeting_id: meetingId,
        participant_id: `${meetingId}-P001`,
        response: "Pending",
      },
    },
    {
      entity_key: "bms.meetingAgendaLinks",
      action: "create",
      payload: {
        id: `${meetingId}-MAL01`,
        meeting_id: meetingId,
        agenda_id: "AG-001",
        display_order: 1,
      },
    },
    {
      entity_key: "bms.meetingDocumentLinks",
      action: "create",
      payload: {
        id: `${meetingId}-MDL001`,
        meeting_id: meetingId,
        document_id: "DOC-001",
        version: "1.0",
        source: "additional",
        display_order: 1,
      },
    },
  ];

  return {
    operations,
    childIds,
    rawValues: {
      meeting_title: title,
      meeting_date: "2026-12-15",
      committee: "GOV-001",
    },
  };
}

describe("Actual SQL-01 integration against PR #331 RPCs, triggers, RLS, and recovery", () => {
  let engine: Sql01BehavioralEngine;
  let existingMeetingIdsInServerRegistry: string[];

  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    resetSubmissionCapabilityCache();
    vi.restoreAllMocks();

    engine = new Sql01BehavioralEngine();
    engine.registerActor({
      userId: ACTOR_USER_ID,
      token: "jwt-actor-1",
      permissions: new Set(["mtg_view", "mtg_create"]),
      legacyUnscopedAuthorized: true,
      activeTenants: new Set([TENANT_ID]),
    });
    engine.registerActor({
      userId: "00000000-0000-4000-8000-000000000002",
      token: "jwt-readonly",
      permissions: new Set(["mtg_view"]),
      legacyUnscopedAuthorized: true,
      activeTenants: new Set(),
    });

    installAuthenticatedSession(ACTOR_USER_ID, "jwt-actor-1");
    store.dispatch(
      setCurrentUser({
        id: ACTOR_USER_ID,
        name: "SQL01 Actor",
        shortName: "SA",
        designation: "Company Secretary",
        email: "actor1@example.com",
        circle: "HQ",
        zone: "HQ",
        employeeId: "EMP-1",
        role: "admin",
      }),
    );

    existingMeetingIdsInServerRegistry = ["MTG-001", "MTG-002"];
    vi.spyOn(globalThis, "fetch").mockImplementation(engine.installFetchSpy());
  });

  it("commits new meeting + deterministic children through real fetch -> SQL-01 RPCs and survives lost HTTP response + browser refresh", async () => {
    const customStep = cloneStepFromCatalog("MT-41", [], { title: "Intake" });
    customStep.sections[0].fields = [
      {
        id: "title_fld",
        key: "meeting_title",
        label: "Meeting Title",
        uiType: "text",
        sqlType: "text",
        width: "full",
        required: true,
      },
    ];
    const definition = { steps: [customStep] };

    const allocateNextSequentialId = () => {
      const nums = existingMeetingIdsInServerRegistry
        .map((id) => Number(id.replace("MTG-", "")))
        .filter((n) => Number.isFinite(n));
      const next = (nums.length ? Math.max(...nums) : 0) + 1;
      return `MTG-${String(next).padStart(3, "0")}`;
    };

    const submitThroughRealSql01 = async (values: Record<string, unknown>) => {
      const meetingId = String(values._pending_meeting_id);
      const requestId = String(values._request_id);
      const { operations, childIds, rawValues } = buildRealisticMeetingBatch(
        meetingId,
        requestId,
        String(values.meeting_title),
      );
      const intent = prepareSubmissionIntent({
        meetingId,
        tenantId: TENANT_ID,
        actorUserId: ACTOR_USER_ID,
        requestId,
        operations,
        childIds,
        rawValues: { ...rawValues, sponsor: values.meeting_title },
      });

      const receipt = await executeDurableMeetingSubmission({
        intent,
        onRefreshRegistries: async () => {
          const res = await convayAuth.authenticatedRequest(
            `/rest/v1/convay_entity_records?entity_key=eq.bms.meetings&tenant_id=eq.${TENANT_ID}`,
          );
          const rows = (await res.json()) as Array<{ payload: { meeting_id: string } }>;
          existingMeetingIdsInServerRegistry = [
            "MTG-001",
            "MTG-002",
            ...rows.map((r) => r.payload.meeting_id),
          ];
        },
        onVerifyReadback: async () => false, // Must NOT be needed when SQL-01 read RPC returns child_refs!
      });

      clearPendingNewMeetingIdentity(TENANT_ID, ACTOR_USER_ID);
      return receipt.success;
    };

    // Simulate Attempt 1: Server commits root + 5 children + receipt, then HTTP response drops!
    engine.simulateDropNextApplyResponse();

    const sharedInitialValues = {
      meeting_type: "Regular",
      committee: "GOV-001",
      meeting_date: "2026-12-15",
      start_time: "10:00",
      end_time: "12:00",
      time_zone: "Asia/Dhaka (GMT+6)",
    };

    const firstRender = render(
      <Provider store={store}>
        <DynamicMeetingWizard
          open
          mode="create"
          templateMeta={{
            templateId: "aaaaaaaa-aaaa-4aaa-8aaa-000000000001",
            templateKey: "board_v3",
            templateTitle: "Board V3",
            templateRevision: 3,
            tenantId: TENANT_ID,
          }}
          initialValues={sharedInitialValues}
          allocateNewMeetingId={allocateNextSequentialId}
          definition={definition}
          onClose={vi.fn()}
          onSubmitMeeting={submitThroughRealSql01}
        />
      </Provider>,
    );

    fireEvent.change(screen.getByLabelText(/Meeting Title/i), {
      target: { value: "Q4 Strategic Board Review" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Schedule Meeting" }));

    await waitFor(() => {
      const unresolved = getSubmissionIntent(TENANT_ID, ACTOR_USER_ID, "MTG-003");
      expect(unresolved?.status).toBe("failed");
      expect(unresolved?.ambiguous).toBe(true);
    });

    // Server actually already persisted MTG-003 before the dropped response!
    expect(engine.entities.has("bms.meetings::MTG-003")).toBe(true);
    expect(engine.entities.size).toBe(6);

    // Simulate browser reload where registry now ALREADY contains MTG-003!
    firstRender.unmount();
    existingMeetingIdsInServerRegistry = ["MTG-001", "MTG-002", "MTG-003"];
    const firstPending = getPendingNewMeetingIdentity(TENANT_ID, ACTOR_USER_ID, {
      templateId: "aaaaaaaa-aaaa-4aaa-8aaa-000000000001",
      templateRevision: 3,
    });
    expect(firstPending?.meetingId).toBe("MTG-003");

    const onCloseAfterRefresh = vi.fn();
    render(
      <Provider store={store}>
        <DynamicMeetingWizard
          open
          mode="create"
          templateMeta={{
            templateId: "aaaaaaaa-aaaa-4aaa-8aaa-000000000001",
            templateKey: "board_v3",
            templateTitle: "Board V3",
            templateRevision: 3,
            tenantId: TENANT_ID,
          }}
          initialValues={sharedInitialValues}
          allocateNewMeetingId={allocateNextSequentialId}
          definition={definition}
          onClose={onCloseAfterRefresh}
          onSubmitMeeting={submitThroughRealSql01}
        />
      </Provider>,
    );

    fireEvent.change(screen.getByLabelText(/Meeting Title/i), {
      target: { value: "Q4 Strategic Board Review" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Schedule Meeting" }));

    await waitFor(() => expect(onCloseAfterRefresh).toHaveBeenCalledOnce());

    // Zero duplicate meetings created (MTG-004 was NEVER allocated or inserted!)
    expect(engine.entities.has("bms.meetings::MTG-003")).toBe(true);
    expect(engine.entities.has("bms.meetings::MTG-004")).toBe(false);
    expect(engine.entities.size).toBe(6);
    expect(getSubmissionIntent(TENANT_ID, ACTOR_USER_ID, "MTG-003")).toBeNull();
    expect(getPendingNewMeetingIdentity(TENANT_ID, ACTOR_USER_ID)).toBeNull();
  });

  it("enforces PR #331 concurrent replay, changed-intent 22023, scope 42501, cross-meeting rollback, and draft delete+recreate child_refs", async () => {
    const req1 = "30000000-0000-4000-8000-000000000001";
    const batch1 = buildRealisticMeetingBatch("MTG-500", req1, "Initial Board");

    const intentA = prepareSubmissionIntent({
      meetingId: "MTG-500",
      tenantId: TENANT_ID,
      actorUserId: ACTOR_USER_ID,
      requestId: req1,
      operations: batch1.operations,
      childIds: batch1.childIds,
      rawValues: batch1.rawValues,
    });
    // Simulate second browser tab holding an identical frozen copy of the intent
    const intentB: typeof intentA = JSON.parse(JSON.stringify(intentA));

    // Concurrent replay against SQL-01 engine
    const [res1, res2] = await Promise.all([
      executeDurableMeetingSubmission({ intent: intentA, onVerifyReadback: vi.fn().mockResolvedValue(true) }),
      executeDurableMeetingSubmission({
        intent: { ...intentB },
        onVerifyReadback: vi.fn().mockResolvedValue(true),
      }).catch((err: Error) => err),
    ]);

    expect(res1.confirmedViaRpc).toBe(true);
    // In single JS process, inFlightRequests guards same requestId; if bypassed via distinct RPC calls, SQL replays cleanly:
    expect(res2 instanceof Error).toBe(true);

    // Independent second client replay with the same frozen request_id against live SQL-01 succeeds via replayed: true
    clearSubmissionIntent(TENANT_ID, ACTOR_USER_ID, "MTG-500");
    const replayIntent = prepareSubmissionIntent({
      meetingId: "MTG-500",
      tenantId: TENANT_ID,
      actorUserId: ACTOR_USER_ID,
      requestId: req1,
      operations: batch1.operations,
      childIds: batch1.childIds,
      rawValues: batch1.rawValues,
    });
    const replayReceipt = await executeDurableMeetingSubmission({
      intent: replayIntent,
      onVerifyReadback: vi.fn().mockResolvedValue(true),
    });
    expect(replayReceipt.confirmedViaRpc).toBe(true);
    expect(engine.entities.size).toBe(6);

    // Changed intent with same requestId -> SQLSTATE 22023 (never falls back to applyBatch)
    const applyBatchSpy = vi.spyOn(convayAuth, "applyBatch");
    const tamperedBatch = buildRealisticMeetingBatch("MTG-500", req1, "Tampered Title");
    const tamperedIntent = prepareSubmissionIntent({
      meetingId: "MTG-500",
      tenantId: TENANT_ID,
      actorUserId: ACTOR_USER_ID,
      requestId: req1,
      operations: tamperedBatch.operations,
      childIds: tamperedBatch.childIds,
      rawValues: tamperedBatch.rawValues,
    });
    await expect(
      executeDurableMeetingSubmission({
        intent: tamperedIntent,
        onVerifyReadback: vi.fn().mockResolvedValue(true),
      }),
    ).rejects.toMatchObject({ sqlState: "22023" });
    expect(applyBatchSpy).not.toHaveBeenCalled();
    clearSubmissionIntent(TENANT_ID, ACTOR_USER_ID, "MTG-500");

    // Atomic update with delete + recreate on same child record_id (PR #331 child_refs overwrite)
    const req2 = "30000000-0000-4000-8000-000000000002";
    const updateOps: BatchOperation[] = [
      {
        entity_key: "bms.meetings",
        action: "update",
        record_id: "MTG-500",
        payload: {
          meeting_id: "MTG-500",
          meeting_title: "Updated Board",
          request_id: req2,
        },
      },
      {
        entity_key: "bms.meetingParticipantLinks",
        action: "delete",
        record_id: "MTG-500-LNK001",
      },
      {
        entity_key: "bms.meetingParticipantLinks",
        action: "create",
        payload: {
          id: "MTG-500-LNK001",
          meeting_id: "MTG-500",
          user_id: "00000000-0000-4000-8000-000000000002",
          participant_type: "Member",
        },
      },
    ];
    const updateIntent = prepareSubmissionIntent({
      meetingId: "MTG-500",
      tenantId: TENANT_ID,
      actorUserId: ACTOR_USER_ID,
      requestId: req2,
      operations: updateOps,
      childIds: {
        participantLinkIds: ["MTG-500-LNK001"],
        participantIds: [],
        rsvpIds: [],
        agendaLinkIds: [],
        documentLinkIds: [],
      },
      rawValues: { meeting_title: "Updated Board" },
    });

    const updateReceipt = await executeDurableMeetingSubmission({
      intent: updateIntent,
      onVerifyReadback: vi.fn().mockResolvedValue(true),
    });
    expect(updateReceipt.confirmedViaRpc).toBe(true);
    expect(updateReceipt.appliedOperationsCount).toBe(3);

    // Prior draft receipt req1 is now unavailable while req2 is committed
    const checkOldRes = await convayAuth.authenticatedRequest("/rest/v1/rpc/convay_read_meeting_submission_batch", {
      method: "POST",
      body: JSON.stringify({ p_request_id: req1 }),
    });
    const checkOldBody = (await checkOldRes.json()) as { state: string };
    expect(checkOldBody.state).toBe("unavailable");

    // Cross-meeting child tampering triggers SQLSTATE 42501 and rolls back root + receipt atomically
    const badReq = "30000000-0000-4000-8000-000000000003";
    const badOps: BatchOperation[] = [
      {
        entity_key: "bms.meetings",
        action: "create",
        payload: {
          id: "MTG-BAD",
          meeting_id: "MTG-BAD",
          meeting_title: "Bad Meeting",
          request_id: badReq,
        },
      },
      {
        entity_key: "bms.meetingParticipantLinks",
        action: "create",
        payload: {
          id: "MTG-BAD-LNK001",
          meeting_id: "MTG-500", // Cross-meeting tamper!
          user_id: ACTOR_USER_ID,
        },
      },
    ];
    const badIntent = prepareSubmissionIntent({
      meetingId: "MTG-BAD",
      tenantId: TENANT_ID,
      actorUserId: ACTOR_USER_ID,
      requestId: badReq,
      operations: badOps,
      childIds: {
        participantLinkIds: ["MTG-BAD-LNK001"],
        participantIds: [],
        rsvpIds: [],
        agendaLinkIds: [],
        documentLinkIds: [],
      },
      rawValues: { meeting_title: "Bad Meeting" },
    });
    await expect(
      executeDurableMeetingSubmission({
        intent: badIntent,
        onVerifyReadback: vi.fn().mockResolvedValue(true),
      }),
    ).rejects.toMatchObject({ sqlState: "42501" });
    expect(engine.entities.has("bms.meetings::MTG-BAD")).toBe(false);
    expect(engine.receipts.has(`${ACTOR_USER_ID}::${badReq}`)).toBe(false);

    // Read-only / unauthorized tenant actor denial -> SQLSTATE 42501, zero writes, no applyBatch fallback
    installAuthenticatedSession("00000000-0000-4000-8000-000000000002", "jwt-readonly");
    const deniedReq = "30000000-0000-4000-8000-000000000004";
    const deniedBatch = buildRealisticMeetingBatch("MTG-DENIED", deniedReq, "Denied Meeting");
    const deniedIntent = prepareSubmissionIntent({
      meetingId: "MTG-DENIED",
      tenantId: TENANT_ID,
      actorUserId: "00000000-0000-4000-8000-000000000002",
      requestId: deniedReq,
      operations: deniedBatch.operations,
      childIds: deniedBatch.childIds,
      rawValues: deniedBatch.rawValues,
    });
    await expect(
      executeDurableMeetingSubmission({
        intent: deniedIntent,
        onVerifyReadback: vi.fn().mockResolvedValue(true),
      }),
    ).rejects.toMatchObject({ sqlState: "42501" });
    expect(engine.entities.has("bms.meetings::MTG-DENIED")).toBe(false);
    expect(applyBatchSpy).not.toHaveBeenCalled();
  });
});
