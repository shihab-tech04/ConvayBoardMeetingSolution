import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import * as accessModule from "../app/services/supabase/convayAccess";
import * as companyDirectory from "../app/services/saas/companyDirectory";
import { convayAuth } from "../app/services/supabase/convayAuth";
import {
  createDefaultVotingPolicyParameters,
  issueVotingPolicy,
  readApprovedVotingPolicy,
} from "../app/pages/administration/votingPolicyDrafts";
import { VotingPolicyDraftPanel } from "../app/pages/administration/VotingPolicyDraftPanel";
import { QUICK_MEETINGS_RELEASED } from "../app/services/liveMeetingReleaseGate";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const REQUEST_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("Section 5: Approved voting policy issuance & live gates", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(toast, "success").mockImplementation(() => "");
    vi.spyOn(toast, "error").mockImplementation(() => "");
  });

  it("keeps Quick Meetings safely gated OFF", () => {
    expect(QUICK_MEETINGS_RELEASED).toBe(false);
  });

  it("calls convay_issue_voting_policy with present_eligible_nonrecused and verifies SQL readback", async () => {
    const params = {
      ...createDefaultVotingPolicyParameters(),
      applicable_to: "Board resolutions",
      eligible_voters: "Voting directors",
    };

    const spy = vi.spyOn(convayAuth, "authenticatedRequest")
      .mockResolvedValueOnce(
        jsonResponse({
          tenantId: TENANT_ID,
          policyId: "ordinary_board",
          version: 1,
          proposalRevision: 2,
          bodyRecordId: "GOV-001",
          status: "Approved",
          replayed: false,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          tenantId: TENANT_ID,
          policyId: "ordinary_board",
          version: 1,
          proposalRevision: 2,
          bodyRecordId: "GOV-001",
          eligibilityRule: "present_eligible_nonrecused",
          status: "Approved",
          approvedBy: "admin-1",
          approvedAt: "2026-12-27T08:00:00Z",
          parameters: params,
          parametersSha256: "abcdef1234567890",
        }),
      );

    const { receipt, record } = await issueVotingPolicy({
      tenantId: TENANT_ID,
      policyId: "ordinary_board",
      proposalRevision: 2,
      expectedVersion: 0,
      requestId: REQUEST_ID,
      bodyRecordId: "GOV-001",
    });

    expect(receipt.version).toBe(1);
    expect(record.eligibilityRule).toBe("present_eligible_nonrecused");
    expect(spy).toHaveBeenNthCalledWith(
      1,
      "/rest/v1/rpc/convay_issue_voting_policy",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          p_tenant: TENANT_ID,
          p_policy: "ordinary_board",
          p_proposal_revision: 2,
          p_expected_version: 0,
          p_request: REQUEST_ID,
          p_body_record: "GOV-001",
          p_eligibility_rule: "present_eligible_nonrecused",
        }),
      }),
    );
    expect(spy).toHaveBeenNthCalledWith(
      2,
      "/rest/v1/rpc/convay_read_approved_voting_policy",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("handles null readback cleanly when no approved policy version exists yet", async () => {
    vi.spyOn(convayAuth, "authenticatedRequest").mockResolvedValueOnce(jsonResponse(null));
    const result = await readApprovedVotingPolicy(TENANT_ID, "unapproved_policy");
    expect(result).toBeNull();
  });

  it("allows super_admin to load active governance bodies and issue an approved voting policy from a loaded Draft", async () => {
    vi.spyOn(accessModule, "useAccessSnapshot").mockReturnValue({
      loaded: true,
      is_super_admin: true,
      authenticated: true,
      account_status: "active",
      account_role: "super_admin",
      permissions: [],
      memberships: [],
      error: null,
    } as unknown as ReturnType<typeof accessModule.useAccessSnapshot>);

    vi.spyOn(companyDirectory, "listCompanies").mockResolvedValue({
      companies: [
        {
          id: TENANT_ID,
          display_name: "Acme Active Corp",
          lifecycle_state: "active",
          created_at: "2026-12-01T00:00:00Z",
          updated_at: "2026-12-01T00:00:00Z",
          active_member_count: 3,
          published_template_count: 1,
        },
      ],
      tenant_isolation_certified: false,
      workspace_activation_enabled: false,
    });

    const registrySpy = vi.spyOn(convayAuth, "registry").mockResolvedValue({
      records: [
        { record_id: "GOV-OTHER", tenant_id: "22222222-2222-4222-8222-222222222222", revision: 1,
          payload: { id: "GOV-OTHER", body_name: "Other company board", status: "Active" } },
        { record_id: "GOV-LEGACY", tenant_id: null, revision: 1,
          payload: { id: "GOV-LEGACY", body_name: "Legacy board", status: "Active" } },
        { record_id: "GOV-UNKNOWN", revision: 1,
          payload: { id: "GOV-UNKNOWN", body_name: "Unknown workspace board", status: "Active" } },
        { record_id: "GOV-INACTIVE", tenant_id: TENANT_ID, revision: 1,
          payload: { id: "GOV-INACTIVE", body_name: "Inactive board", status: "Inactive" } },
        { record_id: "GOV-MISMATCH", tenant_id: TENANT_ID, revision: 1,
          payload: { id: "WRONG-ID", body_name: "Mismatched body", status: "Active" } },
        {
          record_id: "GOV-001",
          tenant_id: TENANT_ID,
          revision: 1,
          payload: { id: "GOV-001", body_id: "GOV-001", body_name: "Main Board", status: "Active" },
        },
      ],
    } as never);

    const draftParams = {
      ...createDefaultVotingPolicyParameters(),
      applicable_to: "Board resolutions",
      eligible_voters: "Voting directors",
    };

    const authSpy = vi.spyOn(convayAuth, "authenticatedRequest")
      // 1. Load Draft
      .mockResolvedValueOnce(
        jsonResponse({
          tenantId: TENANT_ID,
          policyId: "board_policy_1",
          revision: 1,
          status: "Draft",
          createdAt: "2026-12-27T07:00:00Z",
          parameters: draftParams,
        }),
      )
      // 2. Check Approved Policy -> null
      .mockResolvedValueOnce(jsonResponse(null))
      // 3. Issue Approved Version -> v1
      .mockResolvedValueOnce(
        jsonResponse({
          tenantId: TENANT_ID,
          policyId: "board_policy_1",
          version: 1,
          proposalRevision: 1,
          bodyRecordId: "GOV-001",
          status: "Approved",
          replayed: false,
        }),
      )
      // 4. Readback Approved Policy
      .mockResolvedValueOnce(
        jsonResponse({
          tenantId: TENANT_ID,
          policyId: "board_policy_1",
          version: 1,
          proposalRevision: 1,
          bodyRecordId: "GOV-001",
          eligibilityRule: "present_eligible_nonrecused",
          status: "Approved",
          approvedBy: "admin-1",
          approvedAt: "2026-12-27T08:00:00Z",
          parameters: draftParams,
          parametersSha256: "fedcba9876543210",
        }),
      );

    render(<VotingPolicyDraftPanel />);

    await waitFor(() => {
      expect(screen.getByLabelText(/Policy ID/i)).toBeTruthy();
    });

    fireEvent.change(screen.getByLabelText(/Policy ID/i), { target: { value: "board_policy_1" } });
    fireEvent.click(screen.getByRole("button", { name: "Load Draft" }));
    await waitFor(() => {
      expect(screen.getByText(/Loaded immutable Draft v1/i)).toBeTruthy();
    });

    // No write may use a stale or unverified governance-body list.
    expect(screen.getByRole("button", { name: "Issue Approved Version" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Check Approved Policy" }));
    await waitFor(() => {
      expect(screen.getByText(/No approved voting policy version issued yet/i)).toBeTruthy();
    });
    const bodySelect = screen.getByRole("combobox", { name: /Active Governance Body/i });
    expect(bodySelect).toHaveTextContent("Main Board (GOV-001)");
    fireEvent.mouseDown(bodySelect);
    expect(await screen.findByRole("option", { name: "Main Board (GOV-001)" })).toBeTruthy();
    for (const name of [/Other company board/i, /Legacy board/i, /Unknown workspace board/i, /Inactive board/i, /Mismatched body/i])
      expect(screen.queryByRole("option", { name })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "Main Board (GOV-001)" }));

    fireEvent.click(screen.getByRole("button", { name: "Issue Approved Version" }));
    const confirmButtons = screen.getAllByRole("button", { name: "Issue Approved Version" });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);

    await waitFor(() => {
      expect(screen.getByText(/Issued Approved Voting Policy v1/i)).toBeTruthy();
    });
    expect(authSpy).toHaveBeenCalledTimes(4);

    // A policy change must clear the prior approved receipt and body selection.
    fireEvent.change(screen.getByLabelText(/Policy ID/i), { target: { value: "other_policy" } });
    expect(screen.queryByText(/Issued Approved Voting Policy v1/i)).toBeNull();
    expect(screen.queryByText("Approved v1")).toBeNull();
    expect(screen.getByRole("button", { name: "Issue Approved Version" })).toBeDisabled();
    expect(screen.getByLabelText(/Active Governance Body Record ID/i)).toHaveValue("");
    // A directory failure is not an empty successful read and cannot enable issuance.
    registrySpy.mockRejectedValueOnce(new Error("Governance body directory unavailable"));
    authSpy.mockResolvedValueOnce(jsonResponse(null));
    fireEvent.click(screen.getByRole("button", { name: "Check Approved Policy" }));
    expect(await screen.findByText("Governance body directory unavailable")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Issue Approved Version" })).toBeDisabled();
    expect(authSpy).toHaveBeenCalledTimes(5);
  });
});
