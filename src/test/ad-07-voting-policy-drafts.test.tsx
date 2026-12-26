import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import * as accessModule from "../app/services/supabase/convayAccess";
import * as companyDirectory from "../app/services/saas/companyDirectory";
import { convayAuth } from "../app/services/supabase/convayAuth";
import {
  createDefaultVotingPolicyParameters,
  prepareVotingPolicyProposal,
  validateVotingPolicyDraft,
  type VotingPolicyParameters,
} from "../app/pages/administration/votingPolicyDrafts";
import { VotingPolicyDraftPanel } from "../app/pages/administration/VotingPolicyDraftPanel";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const INACTIVE_TENANT_ID = "99999999-9999-4999-8999-999999999999";
const VALID_REQUEST_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function makeValidParams(overrides: Partial<VotingPolicyParameters> = {}): VotingPolicyParameters {
  return {
    ...createDefaultVotingPolicyParameters(),
    applicable_to: "Ordinary board resolutions",
    eligible_voters: "Active voting directors",
    ...overrides,
  };
}

function mockAccess(isSuperAdmin: boolean) {
  vi.spyOn(accessModule, "useAccessSnapshot").mockReturnValue({
    loaded: true,
    is_super_admin: isSuperAdmin,
    authenticated: true,
    account_status: "active",
    account_role: isSuperAdmin ? "super_admin" : "member",
    permissions: [],
    memberships: [],
    error: null,
  } as unknown as ReturnType<typeof accessModule.useAccessSnapshot>);
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("AD-07 voting policy draft validation and RPC verification", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(toast, "success").mockImplementation(() => "");
    vi.spyOn(toast, "error").mockImplementation(() => "");
  });

  it("validates exact SQL parameter limits, key set, and Secret Ballot visibility lock", () => {
    expect(
      validateVotingPolicyDraft({
        tenantId: TENANT_ID,
        policyId: "board_ordinary_1",
        expectedRevision: 0,
        requestId: VALID_REQUEST_ID,
        parameters: makeValidParams(),
      }),
    ).toBeNull();

    // Numerator > denominator
    expect(
      validateVotingPolicyDraft({
        tenantId: TENANT_ID,
        policyId: "board_ordinary_1",
        expectedRevision: 0,
        requestId: VALID_REQUEST_ID,
        parameters: makeValidParams({ numerator: 3, denominator: 2 }),
      }),
    ).toMatch(/Numerator cannot exceed denominator/i);

    // Out-of-range integer
    expect(
      validateVotingPolicyDraft({
        tenantId: TENANT_ID,
        policyId: "board_ordinary_1",
        expectedRevision: 0,
        requestId: VALID_REQUEST_ID,
        parameters: makeValidParams({ min_cast: 10001 }),
      }),
    ).toMatch(/between 1 and 10,000/i);

    // Secret Ballot cannot show live tally or named ballots
    expect(
      validateVotingPolicyDraft({
        tenantId: TENANT_ID,
        policyId: "secret_res",
        expectedRevision: 0,
        requestId: VALID_REQUEST_ID,
        parameters: makeValidParams({ method: "Secret Ballot", visible_live_tally: true }),
      }),
    ).toMatch(/Secret Ballot proposals cannot show/i);

    // Empty / oversized review text
    expect(
      validateVotingPolicyDraft({
        tenantId: TENANT_ID,
        policyId: "board_ordinary_1",
        expectedRevision: 0,
        requestId: VALID_REQUEST_ID,
        parameters: makeValidParams({ applicable_to: "   " }),
      }),
    ).toMatch(/between 1 and 500/i);

    // Extra unexpected parameter key rejected
    const withExtra = {
      ...makeValidParams(),
      extra_key: true,
    } as unknown as VotingPolicyParameters;
    expect(
      validateVotingPolicyDraft({
        tenantId: TENANT_ID,
        policyId: "board_ordinary_1",
        expectedRevision: 0,
        requestId: VALID_REQUEST_ID,
        parameters: withExtra,
      }),
    ).toMatch(/exact 13 required fields/i);
  });

  it("rejects mismatched SQL readback parameters after prepare", async () => {
    const params = makeValidParams();
    vi.spyOn(convayAuth, "authenticatedRequest")
      .mockResolvedValueOnce(
        jsonResponse({
          tenantId: TENANT_ID,
          policyId: "ordinary_1",
          revision: 1,
          status: "Draft",
          replayed: false,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          tenantId: TENANT_ID,
          policyId: "ordinary_1",
          revision: 1,
          status: "Draft",
          createdAt: "2026-12-22T10:00:00Z",
          parameters: { ...params, numerator: 2 },
        }),
      );

    await expect(
      prepareVotingPolicyProposal({
        tenantId: TENANT_ID,
        policyId: "ordinary_1",
        expectedRevision: 0,
        requestId: VALID_REQUEST_ID,
        parameters: params,
      }),
    ).rejects.toThrow(/did not confirm the saved parameters/i);
  });

  it("renders nothing and makes zero RPC calls for non-super-admin users", () => {
    mockAccess(false);
    const listSpy = vi.spyOn(companyDirectory, "listCompanies");
    const authSpy = vi.spyOn(convayAuth, "authenticatedRequest");

    const { container } = render(<VotingPolicyDraftPanel />);
    expect(container.firstChild).toBeNull();
    expect(listSpy).not.toHaveBeenCalled();
    expect(authSpy).not.toHaveBeenCalled();
  });

  it("filters to active companies, loads drafts, saves revisions with readback, reuses request_id on uncertain failure, and handles stale 40001", async () => {
    mockAccess(true);
    vi.spyOn(companyDirectory, "listCompanies").mockResolvedValue({
      companies: [
        {
          id: INACTIVE_TENANT_ID,
          display_name: "Suspended Corp",
          lifecycle_state: "suspended",
          created_at: "2026-12-01T00:00:00Z",
          updated_at: "2026-12-01T00:00:00Z",
          active_member_count: 1,
          published_template_count: 0,
        },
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

    const loadedParams = makeValidParams({ numerator: 2, denominator: 3, applicable_to: "Special resolutions" });
    const authSpy = vi.spyOn(convayAuth, "authenticatedRequest");

    render(<VotingPolicyDraftPanel />);

    await waitFor(() => {
      expect(screen.getByText(/Draft Voting Policy Proposals \(Review Only\)/i)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Save Draft Revision" })).not.toBeDisabled();
    });

    // Load Draft v1
    authSpy.mockResolvedValueOnce(
      jsonResponse({
        tenantId: TENANT_ID,
        policyId: "special_res",
        revision: 1,
        status: "Draft",
        createdAt: "2026-12-22T08:00:00Z",
        parameters: loadedParams,
      }),
    );

    fireEvent.change(screen.getByLabelText(/Policy ID/i), { target: { value: "special_res" } });
    fireEvent.click(screen.getByRole("button", { name: "Load Draft" }));

    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent(/Loaded immutable Draft v1/i);
    });
    expect(screen.getByLabelText(/Applicable To/i)).toHaveValue("Special resolutions");

    // Edit note & fail first save with network 502 -> retains edits & request_id
    fireEvent.change(screen.getByLabelText(/Applicable To/i), {
      target: { value: "Special charter resolutions" },
    });
    authSpy.mockResolvedValueOnce(jsonResponse({ message: "Gateway unavailable" }, 502));
    fireEvent.click(screen.getByRole("button", { name: "Save Draft Revision" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("Gateway unavailable");
    });
    expect(screen.getByLabelText(/Applicable To/i)).toHaveValue("Special charter resolutions");
    const firstPrepareBody = JSON.parse(String(authSpy.mock.calls[1][1]?.body));

    // Retry same payload -> reuses exact request_id and succeeds via readback
    const savedParams = { ...loadedParams, applicable_to: "Special charter resolutions" };
    authSpy
      .mockResolvedValueOnce(
        jsonResponse({
          tenantId: TENANT_ID,
          policyId: "special_res",
          revision: 2,
          status: "Draft",
          replayed: false,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          tenantId: TENANT_ID,
          policyId: "special_res",
          revision: 2,
          status: "Draft",
          createdAt: "2026-12-22T09:00:00Z",
          parameters: savedParams,
        }),
      );

    fireEvent.click(screen.getByRole("button", { name: "Save Draft Revision" }));
    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent(/Draft v2 saved/i);
    });
    const secondPrepareBody = JSON.parse(String(authSpy.mock.calls[2][1]?.body));
    expect(secondPrepareBody.p_request).toBe(firstPrepareBody.p_request);
    expect(secondPrepareBody.p_expected_revision).toBe(1);

    // Stale revision 40001 rejection surfaces cleanly and retains form values
    authSpy.mockResolvedValueOnce(
      jsonResponse({ code: "40001", message: "Policy proposal revision changed" }, 409),
    );
    fireEvent.change(screen.getByLabelText(/Eligible Voters/i), {
      target: { value: "Board directors only" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Draft Revision" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("Policy proposal revision changed");
    });
    expect(screen.getByLabelText(/Eligible Voters/i)).toHaveValue("Board directors only");
  });
});
