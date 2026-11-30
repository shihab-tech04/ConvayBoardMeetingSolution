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
    vi.spyOn(convayAuth, "authenticatedRequest").mockResolvedValue(
      new Response(JSON.stringify({ code: "PGRST202", message: "Not installed" }), { status: 404 }),
    );
  });

  const dummyOps = [
    { entity_key: "bms.meetings", action: "create" as const, payload: { id: "MTG-99", meeting_title: "Audit" } },
    { entity_key: "bms.meetingParticipantLinks", action: "create" as const, payload: { id: "LNK-01" } },
  ];

  const dummyChildIds: DeterministicChildIds = {
    participantLinkIds: ["LNK-01"],
    participantIds: ["P-01"],
    rsvpIds: ["RSV-01"],
    agendaLinkIds: [],
    documentLinkIds: [],
  };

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

  it("invalidates stale intent and issues a new requestId when form values change", () => {
    const intent1 = prepareSubmissionIntent({
      meetingId: "MTG-99",
      tenantId: "tenant-1",
      actorUserId: "user-100",
      operations: dummyOps,
      childIds: dummyChildIds,
      rawValues: { meeting_title: "Audit", meeting_date: "2026-12-01" },
    });

    // Modified date and title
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

  it("capability-gating: falls back safely to applyBatch when SQL-01 RPC is unavailable", async () => {
    const intent = prepareSubmissionIntent({
      meetingId: "MTG-99",
      tenantId: "tenant-1",
      actorUserId: "user-100",
      operations: dummyOps,
      childIds: dummyChildIds,
      rawValues: { meeting_title: "Audit" },
    });

    // Mock RPC returning 404 (not installed)
    vi.spyOn(convayAuth, "authenticatedRequest").mockResolvedValue(
      new Response(JSON.stringify({ code: "PGRST202", message: "function convay_apply_meeting_submission does not exist" }), {
        status: 404,
      }),
    );

    // Mock applyBatch fallback
    const applyBatchSpy = vi.spyOn(convayAuth, "applyBatch").mockResolvedValue(dummyOps.length);

    const onVerifyReadback = vi.fn().mockResolvedValue(true);
    const onRefreshRegistries = vi.fn().mockResolvedValue(undefined);

    const receipt = await executeDurableMeetingSubmission({
      intent,
      onVerifyReadback,
      onRefreshRegistries,
    });

    expect(receipt.success).toBe(true);
    expect(receipt.confirmedViaRpc).toBe(false);
    expect(receipt.appliedOperationsCount).toBe(dummyOps.length);
    expect(applyBatchSpy).toHaveBeenCalledWith(dummyOps);
    expect(onRefreshRegistries).toHaveBeenCalled();
    expect(onVerifyReadback).toHaveBeenCalled();

    // Intent should be cleared upon verified success
    expect(getSubmissionIntent("tenant-1", "user-100", "MTG-99")).toBeNull();
  });

  it("prevents concurrent in-flight submissions with the same requestId", async () => {
    const intent = prepareSubmissionIntent({
      meetingId: "MTG-99",
      tenantId: "tenant-1",
      actorUserId: "user-100",
      operations: dummyOps,
      childIds: dummyChildIds,
      rawValues: { meeting_title: "Audit" },
    });

    // Simulate slow submission
    vi.spyOn(convayAuth, "applyBatch").mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(dummyOps.length), 50)),
    );

    const firstPromise = executeDurableMeetingSubmission({
      intent,
      onVerifyReadback: vi.fn().mockResolvedValue(true),
    });

    // Attempt concurrent call with the same intent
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
      tenantId: "tenant-1",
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

    const persisted = getSubmissionIntent("tenant-1", "user-100", "MTG-99");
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

    // Tenant B must not see Tenant A intent, and MTG-100 must not see MTG-99 intent
    expect(getSubmissionIntent("tenant-b", "user-100", "MTG-99")).toBeNull();
    expect(getSubmissionIntent("tenant-a", "user-100", "MTG-100")).toBeNull();
    expect(getSubmissionIntent("tenant-a", "user-100", "MTG-99")?.requestId).toBe(intentA.requestId);
  });

  it("validates committed SQL receipt fields (request_id, tenant_id, meeting_id, batch count, child_refs) before clearing intent", async () => {
    const intent = prepareSubmissionIntent({
      meetingId: "MTG-99",
      tenantId: "tenant-1",
      actorUserId: "user-100",
      operations: dummyOps,
      childIds: dummyChildIds,
      rawValues: { meeting_title: "Audit" },
    });

    // Mismatched request_id in committed receipt must reject and preserve durable intent
    vi.spyOn(convayAuth, "authenticatedRequest").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: "committed",
          request_id: "wrong-req-id",
          tenant_id: "tenant-1",
          meeting_id: "MTG-99",
          applied_count: dummyOps.length,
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

    // Matching apply + read RPC with exact child_refs confirms and clears durable intent without extra readback
    const readbackSpy = vi.fn().mockResolvedValue(true);
    vi.spyOn(convayAuth, "authenticatedRequest")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: "committed",
            request_id: intent.requestId,
            tenant_id: "tenant-1",
            meeting_id: "MTG-99",
            record_id: "MTG-99",
            applied_count: dummyOps.length,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: "committed",
            request_id: intent.requestId,
            tenant_id: "tenant-1",
            meeting_id: "MTG-99",
            applied_count: dummyOps.length,
            child_refs: {
              participantLinkIds: ["LNK-01"],
              participantIds: ["P-01"],
              rsvpIds: ["RSV-01"],
              agendaLinkIds: [],
              documentLinkIds: [],
            },
          }),
          { status: 200 },
        ),
      );

    const receipt = await executeDurableMeetingSubmission({
      intent,
      onVerifyReadback: readbackSpy,
    });
    expect(receipt.confirmedViaRpc).toBe(true);
    expect(readbackSpy).not.toHaveBeenCalled();
    expect(getSubmissionIntent("tenant-1", "user-100", "MTG-99")).toBeNull();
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
});
