import React from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ParticipantRolesPanel } from "../app/components/forms/ParticipantRolesPanel";
import {
  prepareSubmissionIntent,
  executeDurableMeetingSubmission,
  getSubmissionIntent,
  clearSubmissionIntent,
  saveSubmissionIntent,
  resetSubmissionCapabilityCache,
  ensurePendingNewMeetingIdentity,
  getPendingNewMeetingIdentity,
  clearPendingNewMeetingIdentity,
  type FrozenSubmissionIntent,
  type DeterministicChildIds,
} from "../app/services/meetings/submissionIntentRecovery";
import { convayAuth } from "../app/services/supabase/convayAuth";
import type { BmsUser } from "../app/data/bmsUsers";
import type { DraftParticipantLink } from "../app/components/forms/ParticipantSelectorStep";
import { cloneStepFromCatalog } from "../app/pages/meetings/templateEngine/meetingStepCatalog";
import { DynamicMeetingWizard } from "../app/pages/return-register/DynamicMeetingWizard";

const mockUsers: BmsUser[] = [
  { id: "user-1", name: "Alice Chair", employee_id: "EMP-001", email: "alice@example.com", designation: "Chairperson", status: "Active" },
  { id: "user-2", name: "Bob Secretary", employee_id: "EMP-002", email: "bob@example.com", designation: "Company Secretary", status: "Active" },
  { id: "user-3", name: "Charlie Member", employee_id: "EMP-003", email: "charlie@example.com", designation: "Director", status: "Active" },
  { id: "user-4", name: "David Observer", employee_id: "EMP-004", email: "david@example.com", designation: "Observer", status: "Active" },
];

const mockRoster: DraftParticipantLink[] = [
  {
    id: "draft-user-1",
    user_id: "user-1",
    user_name: "Alice Chair",
    user_designation: "Chairperson",
    org_path: "Executive Board",
    member_category: "quorum",
    participant_type: "Chairperson",
    is_required: true,
    attendance_requirement: "Mandatory",
    voting_eligible: true,
    quorum_eligible: true,
    selection_sources: [{ type: "individual", source_id: "user-1", source_label: "Direct" }],
  },
  {
    id: "draft-user-2",
    user_id: "user-2",
    user_name: "Bob Secretary",
    user_designation: "Company Secretary",
    org_path: "Secretariat",
    member_category: "quorum",
    participant_type: "Meeting Secretary",
    is_required: true,
    attendance_requirement: "Mandatory",
    voting_eligible: false,
    quorum_eligible: true,
    selection_sources: [{ type: "individual", source_id: "user-2", source_label: "Direct" }],
  },
  {
    id: "draft-user-3",
    user_id: "user-3",
    user_name: "Charlie Member",
    user_designation: "Director",
    org_path: "Audit Committee",
    member_category: "quorum",
    participant_type: "Member",
    is_required: false,
    attendance_requirement: "Optional",
    voting_eligible: true,
    quorum_eligible: true,
    selection_sources: [{ type: "individual", source_id: "user-3", source_label: "Audit" }],
  },
];

describe("MT-07 Participant Roles & Matrix UI Component", () => {
  it("renders status banner, summary metrics, and participant cards", () => {
    const onValuesChange = vi.fn();
    render(
      <ParticipantRolesPanel
        values={{
          chairperson: "user-1",
          secretary: "user-2",
          participant_links_json: JSON.stringify(mockRoster),
          allow_proxy_attendance: false,
        }}
        onValuesChange={onValuesChange}
        bmsUsers={mockUsers}
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent(
      /saved as template planning metadata with the meeting record/i,
    );
    expect(screen.getByText("Alice Chair")).toBeInTheDocument();
    expect(screen.getByText("Bob Secretary")).toBeInTheDocument();
    expect(screen.getByText("Charlie Member")).toBeInTheDocument();

    // Summary counts
    expect(screen.getByText("Total Roster")).toBeInTheDocument();
    expect(screen.getByText("Quorum Eligible")).toBeInTheDocument();
    expect(screen.getByText("Voting Rights")).toBeInTheDocument();
  });

  it("toggles allow_proxy_attendance and updates proxy lead hours", () => {
    const onValuesChange = vi.fn();
    const { rerender } = render(
      <ParticipantRolesPanel
        values={{
          chairperson: "user-1",
          secretary: "user-2",
          participant_links_json: JSON.stringify(mockRoster),
          allow_proxy_attendance: false,
        }}
        onValuesChange={onValuesChange}
        bmsUsers={mockUsers}
      />,
    );

    const toggle = screen.getByLabelText("Allow Proxy Nominations");
    fireEvent.click(toggle);

    expect(onValuesChange).toHaveBeenCalledWith(
      expect.objectContaining({ allow_proxy_attendance: true }),
    );

    // Re-render with proxy enabled to verify lead hours input
    rerender(
      <ParticipantRolesPanel
        values={{
          chairperson: "user-1",
          secretary: "user-2",
          participant_links_json: JSON.stringify(mockRoster),
          allow_proxy_attendance: true,
          proxy_cutoff_hours: 24,
        }}
        onValuesChange={onValuesChange}
        bmsUsers={mockUsers}
      />,
    );

    const hoursInput = screen.getByLabelText("Proxy Notice Lead (Hours)");
    expect(hoursInput).toBeInTheDocument();
    fireEvent.change(hoursInput, { target: { value: "48" } });
    expect(onValuesChange).toHaveBeenCalledWith(
      expect.objectContaining({ proxy_cutoff_hours: 48 }),
    );
  });

  it("allows modifying participant role, voting, and quorum eligibility for non-leaders", () => {
    const onValuesChange = vi.fn();
    render(
      <ParticipantRolesPanel
        values={{
          chairperson: "user-1",
          secretary: "user-2",
          participant_links_json: JSON.stringify(mockRoster),
        }}
        onValuesChange={onValuesChange}
        bmsUsers={mockUsers}
      />,
    );

    // Expand Charlie Member
    const expandBtn = screen.getByLabelText("Configure roles for Charlie Member");
    fireEvent.click(expandBtn);

    // Role select for Charlie Member
    const roleSelect = screen.getByLabelText("Meeting Role for Charlie Member");
    expect(roleSelect).toBeInTheDocument();
    fireEvent.change(roleSelect, { target: { value: "Presenter" } });

    expect(onValuesChange).toHaveBeenCalled();
    const lastCall = onValuesChange.mock.calls.at(-1)![0];
    const updated = JSON.parse(lastCall.participant_links_json);
    expect(updated.find((p: any) => p.user_id === "user-3").participant_type).toBe("Presenter");
  });

  it("protects leadership assignments from demotion", () => {
    const onValuesChange = vi.fn();
    render(
      <ParticipantRolesPanel
        values={{
          chairperson: "user-1",
          secretary: "user-2",
          participant_links_json: JSON.stringify(mockRoster),
        }}
        onValuesChange={onValuesChange}
        bmsUsers={mockUsers}
      />,
    );

    // Expand Alice Chair
    const expandBtn = screen.getByLabelText("Configure roles for Alice Chair");
    fireEvent.click(expandBtn);

    const chairRoleSelect = screen.getByLabelText("Meeting Role for Alice Chair");
    expect(chairRoleSelect).toBeDisabled();
  });

  it("applies bulk helper to enable quorum voting", () => {
    const onValuesChange = vi.fn();
    render(
      <ParticipantRolesPanel
        values={{
          chairperson: "user-1",
          secretary: "user-2",
          participant_links_json: JSON.stringify(mockRoster),
        }}
        onValuesChange={onValuesChange}
        bmsUsers={mockUsers}
      />,
    );

    const bulkBtn = screen.getByRole("button", { name: "Enable Quorum Voting" });
    fireEvent.click(bulkBtn);

    expect(onValuesChange).toHaveBeenCalled();
    const lastCall = onValuesChange.mock.calls.at(-1)![0];
    const updated = JSON.parse(lastCall.participant_links_json);
    // Bob Secretary was voting_eligible: false, but is quorum category -> now true
    expect(updated.find((p: any) => p.user_id === "user-2").voting_eligible).toBe(true);
  });
});

describe("Durable Actor-Scoped Meeting Submission Intent & SQL-01 Integration", () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    resetSubmissionCapabilityCache();
    vi.restoreAllMocks();
    vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async () =>
      new Response(JSON.stringify({ code: "PGRST202", message: "Not installed" }), { status: 404 }),
    );
  });

  const dummyOps = [
    { entity_key: "bms.meetings", action: "create" as const, payload: { id: "MTG-99", meeting_id: "MTG-99", meeting_title: "Audit" } },
    { entity_key: "bms.meetingParticipantLinks", action: "create" as const, payload: { id: "LNK-01", meeting_id: "MTG-99" } },
    { entity_key: "bms.participants", action: "create" as const, payload: { id: "P-01", meeting_id: "MTG-99" } },
    { entity_key: "bms.rsvp", action: "create" as const, payload: { id: "RSV-01", meeting_id: "MTG-99" } },
  ];

  const dummyChildIds: DeterministicChildIds = {
    participantLinkIds: ["LNK-01"],
    participantIds: ["P-01"],
    rsvpIds: ["RSV-01"],
    agendaLinkIds: [],
    documentLinkIds: [],
  };

  function makeSql01ChildRefs(ops: typeof dummyOps) {
    const refs: Record<string, { entity_key: string; record_id: string; created_at: string; action: string }> = {};
    for (const op of ops.slice(1)) {
      const recId = op.payload?.id ?? "";
      refs[`${op.entity_key}:${recId}`] = {
        entity_key: op.entity_key,
        record_id: recId,
        created_at: "2026-11-30T00:00:00Z",
        action: op.action,
      };
    }
    return refs;
  }

  it("freezes submission intent and persists across actor-scoped storage", () => {
    const intent = prepareSubmissionIntent({
      meetingId: "MTG-99",
      tenantId: "tenant-1",
      actorUserId: "user-100",
      operations: dummyOps,
      childIds: dummyChildIds,
      rawValues: { meeting_title: "Audit", meeting_date: "2026-12-01" },
    });

    expect(intent.requestId).toBeDefined();
    expect(intent.meetingId).toBe("MTG-99");
    expect(intent.status).toBe("frozen");
    expect(intent.operations[0].payload?.request_id).toBe(intent.requestId);

    const retrieved = getSubmissionIntent("tenant-1", "user-100", "MTG-99");
    expect(retrieved).not.toBeNull();
    expect(retrieved?.requestId).toBe(intent.requestId);
    expect(retrieved?.childIds.participantLinkIds).toEqual(["LNK-01"]);
  });

  it("reuses frozen requestId on identical retry to ensure idempotency", () => {
    const intent1 = prepareSubmissionIntent({
      meetingId: "MTG-99",
      tenantId: "tenant-1",
      actorUserId: "user-100",
      operations: dummyOps,
      childIds: dummyChildIds,
      rawValues: { meeting_title: "Audit", meeting_date: "2026-12-01" },
    });

    const intent2 = prepareSubmissionIntent({
      meetingId: "MTG-99",
      tenantId: "tenant-1",
      actorUserId: "user-100",
      operations: dummyOps,
      childIds: dummyChildIds,
      rawValues: { meeting_title: "Audit", meeting_date: "2026-12-01" },
    });

    expect(intent2.requestId).toBe(intent1.requestId);
    expect(intent2.retryCount).toBe(1);
  });

  it("invalidates unsubmitted frozen intent and issues a new requestId when form values change before send", () => {
    const intent1 = prepareSubmissionIntent({
      meetingId: "MTG-99",
      tenantId: "tenant-1",
      actorUserId: "user-100",
      operations: dummyOps,
      childIds: dummyChildIds,
      rawValues: { meeting_title: "Audit", meeting_date: "2026-12-01" },
    });

    const intent2 = prepareSubmissionIntent({
      meetingId: "MTG-99",
      tenantId: "tenant-1",
      actorUserId: "user-100",
      operations: dummyOps,
      childIds: dummyChildIds,
      rawValues: { meeting_title: "Audit Updated", meeting_date: "2026-12-05" },
    });

    expect(intent2.requestId).not.toBe(intent1.requestId);
  });

  it("never discards unresolved intent or generates another request after ambiguous submission", async () => {
    const intent1 = prepareSubmissionIntent({
      meetingId: "MTG-99",
      tenantId: "tenant-1",
      actorUserId: "user-100",
      operations: dummyOps,
      childIds: dummyChildIds,
      rawValues: { meeting_title: "Audit", meeting_date: "2026-12-01" },
    });

    vi.spyOn(convayAuth, "authenticatedRequest").mockRejectedValueOnce(
      new Error("Gateway timeout"),
    );

    await expect(
      executeDurableMeetingSubmission({
        intent: intent1,
        onVerifyReadback: vi.fn().mockResolvedValue(true),
      }),
    ).rejects.toThrow(/Gateway timeout/i);

    const unresolved = getSubmissionIntent("tenant-1", "user-100", "MTG-99");
    expect(unresolved?.requestId).toBe(intent1.requestId);
    expect(unresolved?.status).toBe("failed");
    expect(unresolved?.ambiguous).toBe(true);

    // Changing form values while unresolved/ambiguous must FAIL CLOSED and keep original intent
    expect(() =>
      prepareSubmissionIntent({
        meetingId: "MTG-99",
        tenantId: "tenant-1",
        actorUserId: "user-100",
        operations: dummyOps,
        childIds: dummyChildIds,
        rawValues: { meeting_title: "Audit Changed", meeting_date: "2026-12-09" },
      }),
    ).toThrow(/unresolved meeting submission/i);

    expect(getSubmissionIntent("tenant-1", "user-100", "MTG-99")?.requestId).toBe(intent1.requestId);

    // Exact retry reuses original requestId and succeeds when SQL-01 confirms replayed: true
    const retryIntent = prepareSubmissionIntent({
      meetingId: "MTG-99",
      tenantId: "tenant-1",
      actorUserId: "user-100",
      operations: dummyOps,
      childIds: dummyChildIds,
      rawValues: { meeting_title: "Audit", meeting_date: "2026-12-01" },
    });
    expect(retryIntent.requestId).toBe(intent1.requestId);

    const childRefs = makeSql01ChildRefs(dummyOps);
    vi.spyOn(convayAuth, "authenticatedRequest")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            request_id: intent1.requestId,
            state: "committed",
            record_id: "MTG-99",
            tenant_id: "tenant-1",
            operation: "create",
            recorded_at: "2026-11-30T00:00:00Z",
            batch_size: dummyOps.length,
            meeting_id: "MTG-99",
            child_refs: childRefs,
            replayed: true,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            request_id: intent1.requestId,
            state: "committed",
            record_id: "MTG-99",
            tenant_id: "tenant-1",
            operation: "create",
            recorded_at: "2026-11-30T00:00:00Z",
            batch_size: dummyOps.length,
            meeting_id: "MTG-99",
            child_refs: childRefs,
          }),
          { status: 200 },
        ),
      );

    const receipt = await executeDurableMeetingSubmission({
      intent: retryIntent,
      onVerifyReadback: vi.fn(),
    });
    expect(receipt.confirmedViaRpc).toBe(true);
    expect(getSubmissionIntent("tenant-1", "user-100", "MTG-99")).toBeNull();
  });

  it("fails closed on storage write or read failure instead of returning null or dropping intent", () => {
    const intent = prepareSubmissionIntent({
      meetingId: "MTG-99",
      tenantId: "tenant-1",
      actorUserId: "user-100",
      operations: dummyOps,
      childIds: dummyChildIds,
      rawValues: { meeting_title: "Audit" },
    });

    const setItemSpy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("QuotaExceededError");
    });
    expect(() => saveSubmissionIntent(intent)).toThrow(/storage/i);
    setItemSpy.mockRestore();

    // Corrupt stored record must fail closed instead of returning null and issuing a new requestId
    localStorage.setItem(
      "convay:meeting_submission_intent:tenant-1:user-100:MTG-99",
      "{not-valid-json",
    );
    expect(() => getSubmissionIntent("tenant-1", "user-100", "MTG-99")).toThrow();

    const getItemSpy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("SecurityError");
    });
    expect(() => getSubmissionIntent("tenant-1", "user-100", "MTG-99")).toThrow(/storage/i);
    getItemSpy.mockRestore();
  });

  it("preserves structured PGRST202 and SQLSTATE in convayAuth.authenticatedRequest over real fetch transport", async () => {
    vi.restoreAllMocks();
    sessionStorage.setItem(
      "convay.supabase.session.v1",
      JSON.stringify({
        accessToken: "tok-1",
        refreshToken: "ref-1",
        userId: "user-100",
        expiresAt: Date.now() + 300_000,
      }),
    );

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: "PGRST202",
            message: "Could not find the function public.convay_apply_meeting_submission without parameters in the schema cache",
          }),
          { status: 404, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: "42501",
            message: "Submission scope denied",
          }),
          { status: 403, headers: { "Content-Type": "application/json" } },
        ),
      );

    await expect(
      convayAuth.authenticatedRequest("/rest/v1/rpc/convay_apply_meeting_submission", {
        method: "POST",
        body: "{}",
      }),
    ).rejects.toMatchObject({
      httpStatus: 404,
      code: "PGRST202",
      sqlState: undefined,
    });

    await expect(
      convayAuth.authenticatedRequest("/rest/v1/rpc/convay_apply_meeting_submission", {
        method: "POST",
        body: "{}",
      }),
    ).rejects.toMatchObject({
      httpStatus: 403,
      sqlState: "42501",
      code: "42501",
    });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("capability-gating: falls back safely to applyBatch ONLY on structured PGRST202, never on generic 404", async () => {
    const intent = prepareSubmissionIntent({
      meetingId: "MTG-99",
      tenantId: null,
      actorUserId: "user-100",
      operations: dummyOps,
      childIds: dummyChildIds,
      rawValues: { meeting_title: "Audit" },
    });

    const applyBatchSpy = vi.spyOn(convayAuth, "applyBatch").mockResolvedValue(dummyOps.length);

    // Generic HTTP 404 WITHOUT structured PGRST202 must NOT fall back to applyBatch
    vi.spyOn(convayAuth, "authenticatedRequest").mockResolvedValueOnce(
      new Response(JSON.stringify({ message: "Not found" }), { status: 404 }),
    );
    await expect(
      executeDurableMeetingSubmission({
        intent,
        onVerifyReadback: vi.fn().mockResolvedValue(true),
      }),
    ).rejects.toThrow(/Not found/i);
    expect(applyBatchSpy).not.toHaveBeenCalled();

    // Structured PGRST202 falls back safely before any write (fresh un-attempted intent)
    resetSubmissionCapabilityCache();
    const freshFallbackIntent = prepareSubmissionIntent({
      meetingId: "MTG-99-FRESH",
      tenantId: null,
      actorUserId: "user-100",
      operations: dummyOps,
      childIds: dummyChildIds,
      rawValues: { meeting_title: "Audit Fresh Fallback" },
    });
    vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async () =>
      new Response(
        JSON.stringify({ code: "PGRST202", message: "function convay_apply_meeting_submission does not exist" }),
        { status: 404 },
      ),
    );

    const onVerifyReadback = vi.fn().mockResolvedValue(true);
    const onRefreshRegistries = vi.fn().mockResolvedValue(undefined);

    const receipt = await executeDurableMeetingSubmission({
      intent: freshFallbackIntent,
      onVerifyReadback,
      onRefreshRegistries,
    });

    expect(receipt.success).toBe(true);
    expect(receipt.confirmedViaRpc).toBe(false);
    expect(receipt.appliedOperationsCount).toBe(dummyOps.length);
    expect(applyBatchSpy).toHaveBeenCalledWith(freshFallbackIntent.operations);
    expect(onRefreshRegistries).toHaveBeenCalled();
    expect(onVerifyReadback).toHaveBeenCalled();
    expect(getSubmissionIntent(null, "user-100", "MTG-99-FRESH")).toBeNull();
  });

  it("never falls back to a global batch for a company-scoped submission", async () => {
    const intent = prepareSubmissionIntent({
      meetingId: "MTG-SCOPED", tenantId: "tenant-1", actorUserId: "user-100",
      operations: dummyOps, childIds: dummyChildIds, rawValues: { meeting_title: "Scoped" },
    });
    const applyBatch = vi.spyOn(convayAuth, "applyBatch");
    await expect(executeDurableMeetingSubmission({
      intent, onVerifyReadback: vi.fn().mockResolvedValue(true),
    })).rejects.toThrow(/No legacy batch was sent/i);
    expect(convayAuth.authenticatedRequest).toHaveBeenCalledWith(
      "/rest/v1/rpc/convay_apply_scoped_meeting_submission", expect.objectContaining({method:"POST"}),
    );
    expect(applyBatch).not.toHaveBeenCalled();
  });

  it("prevents concurrent in-flight submissions with the same requestId", async () => {
    const intent = prepareSubmissionIntent({
      meetingId: "MTG-99",
      tenantId: null,
      actorUserId: "user-100",
      operations: dummyOps,
      childIds: dummyChildIds,
      rawValues: { meeting_title: "Audit" },
    });

    vi.spyOn(convayAuth, "applyBatch").mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(dummyOps.length), 50)),
    );

    const firstPromise = executeDurableMeetingSubmission({
      intent,
      onVerifyReadback: vi.fn().mockResolvedValue(true),
    });

    await expect(
      executeDurableMeetingSubmission({
        intent,
        onVerifyReadback: vi.fn().mockResolvedValue(true),
      }),
    ).rejects.toThrow(/already in progress/i);

    await firstPromise;
  });

  it("persists failed status and error message on network failure for retry recovery", async () => {
    const intent = prepareSubmissionIntent({
      meetingId: "MTG-99",
      tenantId: null,
      actorUserId: "user-100",
      operations: dummyOps,
      childIds: dummyChildIds,
      rawValues: { meeting_title: "Audit" },
    });

    vi.spyOn(convayAuth, "applyBatch").mockRejectedValue(new Error("Network connection dropped"));

    await expect(
      executeDurableMeetingSubmission({
        intent,
        onVerifyReadback: vi.fn().mockResolvedValue(true),
      }),
    ).rejects.toThrow(/Network connection dropped/i);

    const persisted = getSubmissionIntent(null, "user-100", "MTG-99");
    expect(persisted).not.toBeNull();
    expect(persisted?.status).toBe("failed");
    expect(persisted?.errorMessage).toBe("Network connection dropped");
  });

  it("never falls back to applyBatch on Postgres SQLSTATE errors or HTTP 401/403/409/422/500", async () => {
    const applyBatchSpy = vi.spyOn(convayAuth, "applyBatch").mockResolvedValue(dummyOps.length);

    for (const errCase of [
      { status: 400, body: { code: "23514", message: "check_violation" } },
      { status: 409, body: { code: "23505", message: "duplicate key" } },
      { status: 403, body: { code: "42501", message: "permission denied" } },
      { status: 404, body: { code: "P0002", message: "no_data_found" } },
      { status: 400, body: { code: "40001", message: "serialization_failure" } },
      { status: 500, body: { message: "Internal Server Error" } },
    ]) {
      resetSubmissionCapabilityCache();
      clearSubmissionIntent("tenant-1", "user-100", "MTG-99");
      const intent = prepareSubmissionIntent({
        meetingId: "MTG-99",
        tenantId: "tenant-1",
        actorUserId: "user-100",
        operations: dummyOps,
        childIds: dummyChildIds,
        rawValues: { meeting_title: "Audit" },
      });

      vi.spyOn(convayAuth, "authenticatedRequest").mockResolvedValueOnce(
        new Response(JSON.stringify(errCase.body), { status: errCase.status }),
      );

      await expect(
        executeDurableMeetingSubmission({
          intent,
          onVerifyReadback: vi.fn().mockResolvedValue(true),
        }),
      ).rejects.toThrow();

      expect(applyBatchSpy).not.toHaveBeenCalled();
    }
  });

  it("rejects guessed default_tenant / current_user and prevents cross-tenant or cross-meeting recovery", () => {
    expect(() =>
      prepareSubmissionIntent({
        meetingId: "MTG-99",
        tenantId: "default_tenant",
        actorUserId: "user-100",
        operations: dummyOps,
        childIds: dummyChildIds,
        rawValues: { meeting_title: "Audit" },
      }),
    ).toThrow(/guessed tenant/i);

    expect(() =>
      prepareSubmissionIntent({
        meetingId: "MTG-99",
        tenantId: "tenant-1",
        actorUserId: "current_user",
        operations: dummyOps,
        childIds: dummyChildIds,
        rawValues: { meeting_title: "Audit" },
      }),
    ).toThrow(/Authenticated actor/i);

    const intentA = prepareSubmissionIntent({
      meetingId: "MTG-99",
      tenantId: "tenant-a",
      actorUserId: "user-100",
      operations: dummyOps,
      childIds: dummyChildIds,
      rawValues: { meeting_title: "Audit" },
    });

    expect(getSubmissionIntent("tenant-b", "user-100", "MTG-99")).toBeNull();
    expect(getSubmissionIntent("tenant-a", "user-100", "MTG-100")).toBeNull();
    expect(getSubmissionIntent("tenant-a", "user-100", "MTG-99")?.requestId).toBe(intentA.requestId);
  });

  it("sends exact PR #331 RPC arguments and validates state=committed, batch_size, operation, identities, and child_refs", async () => {
    const intent = prepareSubmissionIntent({
      meetingId: "MTG-99",
      tenantId: "tenant-1",
      actorUserId: "user-100",
      operations: dummyOps,
      childIds: dummyChildIds,
      rawValues: { meeting_title: "Audit" },
    });

    const childRefs = makeSql01ChildRefs(dummyOps);

    // 1. Mismatched request_id or non-committed state (e.g. unavailable) must reject and preserve durable intent
    vi.spyOn(convayAuth, "authenticatedRequest").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          state: "committed",
          request_id: "wrong-req-id",
          tenant_id: "tenant-1",
          meeting_id: "MTG-99",
          record_id: "MTG-99",
          operation: "create",
          batch_size: dummyOps.length,
          child_refs: childRefs,
          replayed: false,
        }),
        { status: 200 },
      ),
    );

    await expect(
      executeDurableMeetingSubmission({
        intent,
        onVerifyReadback: vi.fn().mockResolvedValue(true),
      }),
    ).rejects.toThrow(/request_id mismatch/i);
    expect(getSubmissionIntent("tenant-1", "user-100", "MTG-99")?.status).toBe("failed");

    // 2. Read RPC returning state="unavailable" must reject and preserve intent
    vi.spyOn(convayAuth, "authenticatedRequest")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            state: "committed",
            request_id: intent.requestId,
            tenant_id: "tenant-1",
            meeting_id: "MTG-99",
            record_id: "MTG-99",
            operation: "create",
            batch_size: dummyOps.length,
            child_refs: childRefs,
            replayed: false,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            request_id: intent.requestId,
            state: "unavailable",
          }),
          { status: 200 },
        ),
      );

    await expect(
      executeDurableMeetingSubmission({
        intent,
        onVerifyReadback: vi.fn().mockResolvedValue(true),
      }),
    ).rejects.toThrow(/state="committed"/i);
    expect(getSubmissionIntent("tenant-1", "user-100", "MTG-99")?.status).toBe("failed");

    // 3. Matching PR #331 apply + read RPC confirms exact arguments, state=committed, batch_size, operation & child_refs
    const readbackSpy = vi.fn().mockResolvedValue(true);
    const authReqSpy = vi.spyOn(convayAuth, "authenticatedRequest");
    authReqSpy.mockReset();
    authReqSpy
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            state: "committed",
            request_id: intent.requestId,
            tenant_id: "tenant-1",
            meeting_id: "MTG-99",
            record_id: "MTG-99",
            operation: "create",
            recorded_at: "2026-11-30T00:00:00Z",
            batch_size: dummyOps.length,
            child_refs: childRefs,
            replayed: false,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            state: "committed",
            request_id: intent.requestId,
            tenant_id: "tenant-1",
            meeting_id: "MTG-99",
            record_id: "MTG-99",
            operation: "create",
            recorded_at: "2026-11-30T00:00:00Z",
            batch_size: dummyOps.length,
            child_refs: childRefs,
          }),
          { status: 200 },
        ),
      );

    const receipt = await executeDurableMeetingSubmission({
      intent,
      onVerifyReadback: readbackSpy,
    });

    // Verify exact RPC signatures sent to PostgREST
    expect(authReqSpy).toHaveBeenNthCalledWith(
      1,
      "/rest/v1/rpc/convay_apply_scoped_meeting_submission",
      expect.objectContaining({ method: "POST" }),
    );
    const applySentBody = JSON.parse(String((authReqSpy.mock.calls[0][1] as RequestInit).body));
    expect(Object.keys(applySentBody).sort()).toEqual(["p_ops", "p_request_id", "p_tenant_id"]);
    expect(applySentBody.p_request_id).toBe(intent.requestId);
    expect(applySentBody.p_tenant_id).toBe("tenant-1");

    expect(authReqSpy).toHaveBeenNthCalledWith(
      2,
      "/rest/v1/rpc/convay_read_meeting_submission_batch",
      expect.objectContaining({ method: "POST" }),
    );
    const readSentBody = JSON.parse(String((authReqSpy.mock.calls[1][1] as RequestInit).body));
    expect(Object.keys(readSentBody)).toEqual(["p_request_id"]);
    expect(readSentBody.p_request_id).toBe(intent.requestId);

    expect(receipt.confirmedViaRpc).toBe(true);
    expect(receipt.appliedOperationsCount).toBe(dummyOps.length);
    expect(readbackSpy).not.toHaveBeenCalled();
    expect(getSubmissionIntent("tenant-1", "user-100", "MTG-99")).toBeNull();
  });

  it("verifies full real fetch transport for PGRST202 capability fallback, generic 404 rejection, and update delete-recreate child_refs", async () => {
    vi.restoreAllMocks();
    sessionStorage.setItem(
      "convay.supabase.session.v1",
      JSON.stringify({
        accessToken: "tok-real",
        refreshToken: "ref-real",
        userId: "user-100",
        expiresAt: Date.now() + 300_000,
      }),
    );

    const intent = prepareSubmissionIntent({
      meetingId: "MTG-99",
      tenantId: null,
      actorUserId: "user-100",
      operations: dummyOps,
      childIds: dummyChildIds,
      rawValues: { meeting_title: "Real Transport" },
    });

    // 1. Generic 404 via real fetch transport must NOT fall back to convay_apply_entity_batch
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ message: "Not Found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await expect(
      executeDurableMeetingSubmission({
        intent,
        onVerifyReadback: vi.fn().mockResolvedValue(true),
      }),
    ).rejects.toThrow(/Not Found/i);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // 2. Structured PGRST202 via real fetch transport falls back cleanly to convay_apply_entity_batch + readback on fresh intent
    resetSubmissionCapabilityCache();
    const freshRealFallbackIntent = prepareSubmissionIntent({
      meetingId: "MTG-99-REAL-FRESH",
      tenantId: null,
      actorUserId: "user-100",
      operations: dummyOps,
      childIds: dummyChildIds,
      rawValues: { meeting_title: "Real Transport Fresh" },
    });
    fetchSpy.mockReset();
    fetchSpy
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: "PGRST202", message: "Could not find the function public.convay_apply_meeting_submission" }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(dummyOps.length), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: "PGRST202", message: "Could not find the function public.convay_read_meeting_submission_batch" }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        }),
      );

    const readbackSpy = vi.fn().mockResolvedValue(true);
    const fallbackReceipt = await executeDurableMeetingSubmission({
      intent: freshRealFallbackIntent,
      onVerifyReadback: readbackSpy,
    });
    expect(fallbackReceipt.confirmedViaRpc).toBe(false);
    expect(readbackSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[1][0])).toContain("/rest/v1/rpc/convay_apply_entity_batch");

    // 3. Update batch with delete + recreate on same child record_id matches PR #331 child_refs trigger semantics
    resetSubmissionCapabilityCache();
    const updateOps = [
      { entity_key: "bms.meetings", action: "update" as const, record_id: "MTG-200", payload: { id: "MTG-200", meeting_id: "MTG-200", meeting_title: "Updated" } },
      { entity_key: "bms.meetingParticipantLinks", action: "delete" as const, record_id: "MTG-200-L01" },
      { entity_key: "bms.meetingParticipantLinks", action: "create" as const, payload: { id: "MTG-200-L01", meeting_id: "MTG-200", user_id: "user-2" } },
    ];
    const updateIntent = prepareSubmissionIntent({
      meetingId: "MTG-200",
      tenantId: null,
      actorUserId: "user-100",
      operations: updateOps,
      childIds: {
        participantLinkIds: ["MTG-200-L01"],
        participantIds: [],
        rsvpIds: [],
        agendaLinkIds: [],
        documentLinkIds: [],
      },
      rawValues: { meeting_title: "Updated" },
    });

    const updateChildRefs = {
      "bms.meetingParticipantLinks:MTG-200-L01": {
        entity_key: "bms.meetingParticipantLinks",
        record_id: "MTG-200-L01",
        created_at: "2026-11-30T00:00:00Z",
        action: "create",
      },
    };

    fetchSpy.mockReset();
    fetchSpy
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            request_id: updateIntent.requestId,
            state: "committed",
            record_id: "MTG-200",
            tenant_id: null,
            operation: "update",
            recorded_at: "2026-11-30T00:00:00Z",
            batch_size: 3,
            meeting_id: "MTG-200",
            child_refs: updateChildRefs,
            replayed: false,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            request_id: updateIntent.requestId,
            state: "committed",
            record_id: "MTG-200",
            tenant_id: null,
            operation: "update",
            recorded_at: "2026-11-30T00:00:00Z",
            batch_size: 3,
            meeting_id: "MTG-200",
            child_refs: updateChildRefs,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

    const updateReceipt = await executeDurableMeetingSubmission({
      intent: updateIntent,
      onVerifyReadback: vi.fn(),
    });
    expect(updateReceipt.confirmedViaRpc).toBe(true);
    expect(updateReceipt.appliedOperationsCount).toBe(3);
    expect(getSubmissionIntent(null, "user-100", "MTG-200")).toBeNull();
  });

  it("persists per-participant allow_proxy toggle inside ParticipantRolesPanel", () => {
    const onValuesChange = vi.fn();
    render(
      <ParticipantRolesPanel
        values={{
          chairperson: "user-1",
          secretary: "user-2",
          participant_links_json: JSON.stringify(mockRoster),
          allow_proxy_attendance: true,
        }}
        onValuesChange={onValuesChange}
        bmsUsers={mockUsers}
      />,
    );

    fireEvent.click(screen.getByLabelText("Configure roles for Charlie Member"));
    const proxyCheckbox = screen.getByLabelText(/Proxy Nomination Allowed/i);
    fireEvent.click(proxyCheckbox);
    const updated = JSON.parse(onValuesChange.mock.calls.at(-1)![0].participant_links_json);
    expect(updated.find((p: any) => p.user_id === "user-3").allow_proxy).toBe(false);
  });

  it("releases in-flight lock inside try/finally when storage persistence fails before dispatch", async () => {
    const intent = prepareSubmissionIntent({
      meetingId: "MTG-LOCK-1",
      tenantId: null,
      actorUserId: "user-100",
      operations: dummyOps,
      childIds: dummyChildIds,
      rawValues: { meeting_title: "Lock Release Test" },
    });

    const authReqSpy = vi.spyOn(convayAuth, "authenticatedRequest");
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("QuotaExceededError");
    });

    await expect(
      executeDurableMeetingSubmission({
        intent,
        onVerifyReadback: vi.fn().mockResolvedValue(true),
      }),
    ).rejects.toThrow(/storage|lease/i);

    expect(authReqSpy).not.toHaveBeenCalled();
    expect(intent.status).toBe("frozen");
    expect(intent.ambiguous).toBe(false);
    setItemSpy.mockRestore();

    // Immediately retrying with the same requestId MUST NOT be blocked by a stale in-flight lock
    const applyBatchSpy = vi.spyOn(convayAuth, "applyBatch").mockResolvedValue(dummyOps.length);
    const receipt = await executeDurableMeetingSubmission({
      intent,
      onVerifyReadback: vi.fn().mockResolvedValue(true),
    });
    expect(receipt.success).toBe(true);
    expect(applyBatchSpy).toHaveBeenCalledTimes(1);
    expect(getSubmissionIntent(null, "user-100", "MTG-LOCK-1")).toBeNull();
  });

  it("blocks legacy applyBatch fallback after any previously ambiguous submission even on PGRST202", async () => {
    const intent = prepareSubmissionIntent({
      meetingId: "MTG-AMB-2",
      tenantId: "tenant-1",
      actorUserId: "user-100",
      operations: dummyOps,
      childIds: dummyChildIds,
      rawValues: { meeting_title: "Ambiguous Fallback Guard" },
    });

    const applyBatchSpy = vi.spyOn(convayAuth, "applyBatch").mockResolvedValue(dummyOps.length);

    // Attempt 1 fails ambiguously with a dropped response / network timeout
    vi.spyOn(convayAuth, "authenticatedRequest").mockRejectedValueOnce(new Error("Socket hang up"));
    await expect(
      executeDurableMeetingSubmission({
        intent,
        onVerifyReadback: vi.fn().mockResolvedValue(true),
      }),
    ).rejects.toThrow(/Socket hang up/i);

    const persisted = getSubmissionIntent("tenant-1", "user-100", "MTG-AMB-2");
    expect(persisted?.status).toBe("failed");
    expect(persisted?.ambiguous).toBe(true);

    // Even if subsequent retry encounters PGRST202 (missing RPC) on apply, legacy applyBatch MUST NEVER run
    const retriedIntent = prepareSubmissionIntent({
      meetingId: "MTG-AMB-2",
      tenantId: "tenant-1",
      actorUserId: "user-100",
      operations: dummyOps,
      childIds: dummyChildIds,
      rawValues: { meeting_title: "Ambiguous Fallback Guard" },
    });
    expect(retriedIntent.ambiguous).toBe(true);
    expect(retriedIntent.requestId).toBe(intent.requestId);

    vi.spyOn(convayAuth, "authenticatedRequest").mockResolvedValueOnce(
      new Response(
        JSON.stringify({ code: "PGRST202", message: "function convay_apply_meeting_submission not found" }),
        { status: 404 },
      ),
    );

    await expect(
      executeDurableMeetingSubmission({
        intent: retriedIntent,
        onVerifyReadback: vi.fn().mockResolvedValue(true),
      }),
    ).rejects.toThrow(/legacy batch retry is blocked/i);

    expect(applyBatchSpy).not.toHaveBeenCalled();

    // Also test a stored intent interrupted mid-flight ("submitting") when applyRpcAvailable is already false
    resetSubmissionCapabilityCache();
    saveSubmissionIntent({
      ...retriedIntent,
      status: "submitting",
      ambiguous: false,
    });
    vi.spyOn(convayAuth, "authenticatedRequest").mockResolvedValueOnce(
      new Response(
        JSON.stringify({ code: "PGRST202", message: "function convay_apply_meeting_submission not found" }),
        { status: 404 },
      ),
    );
    await expect(
      executeDurableMeetingSubmission({
        intent: getSubmissionIntent("tenant-1", "user-100", "MTG-AMB-2")!,
        onVerifyReadback: vi.fn().mockResolvedValue(true),
      }),
    ).rejects.toThrow(/legacy batch retry is blocked/i);
    expect(applyBatchSpy).not.toHaveBeenCalled();
  });

  it("isolates and preserves pending new-meeting identity by actor and tenant across refresh", () => {
    const allocator = vi.fn().mockReturnValueOnce("MTG-011").mockReturnValueOnce("MTG-012");
    const created = ensurePendingNewMeetingIdentity({
      tenantId: "tenant-a",
      actorUserId: "user-1",
      allocateMeetingId: allocator,
      templateId: "tpl-1",
      templateRevision: 2,
    });
    expect(created.meetingId).toBe("MTG-011");

    // Re-reading after refresh preserves exact meetingId + requestId without calling allocator again
    const recovered = ensurePendingNewMeetingIdentity({
      tenantId: "tenant-a",
      actorUserId: "user-1",
      allocateMeetingId: allocator,
      templateId: "tpl-1",
      templateRevision: 2,
    });
    expect(allocator).toHaveBeenCalledTimes(1);
    expect(recovered.meetingId).toBe("MTG-011");
    expect(recovered.requestId).toBe(created.requestId);

    // Other tenant or other actor receives completely isolated identity
    expect(getPendingNewMeetingIdentity("tenant-b", "user-1")).toBeNull();
    expect(getPendingNewMeetingIdentity("tenant-a", "user-2")).toBeNull();

    const otherTenant = ensurePendingNewMeetingIdentity({
      tenantId: "tenant-b",
      actorUserId: "user-1",
      allocateMeetingId: allocator,
    });
    expect(otherTenant.meetingId).toBe("MTG-012");
    expect(otherTenant.requestId).not.toBe(created.requestId);

    clearPendingNewMeetingIdentity("tenant-a", "user-1");
    expect(getPendingNewMeetingIdentity("tenant-a", "user-1")).toBeNull();
    expect(getPendingNewMeetingIdentity("tenant-b", "user-1")?.meetingId).toBe("MTG-012");
  });
});
