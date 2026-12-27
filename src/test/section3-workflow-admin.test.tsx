import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { PageCfg, RowAction } from "../app/pages/modulePageUtils";
import { bindEntityWorkspace } from "../app/hooks/entityRecordScope";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const DEF_ID = "22222222-2222-4222-8222-222222222222";
const USER_1 = "33333333-3333-4333-8333-333333333333";
const USER_2 = "44444444-4444-4444-8444-444444444444";

const {
  mockAuthenticatedRequest,
  mockListCompanies,
  mockReadCompany,
  toastSuccess,
  toastError,
} = vi.hoisted(() => ({
  mockAuthenticatedRequest: vi.fn(),
  mockListCompanies: vi.fn(),
  mockReadCompany: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: {
    success: toastSuccess,
    error: toastError,
  },
}));

vi.mock("../app/services/supabase/convayAuth", () => ({
  convayAuth: {
    authenticatedRequest: mockAuthenticatedRequest,
  },
}));

vi.mock("../app/services/saas/companyDirectory", () => ({
  listCompanies: mockListCompanies,
  readCompany: mockReadCompany,
}));

vi.mock("../app/services/supabase/convayAccess", () => {
  const snapshot = {
    loaded: true,
    error: null,
    is_super_admin: false,
    effective_permissions: ["admin_workflows", "admin_approvals"],
  };
  return {
    useAccessSnapshot: () => snapshot,
    readAccessSnapshot: () => snapshot,
    hasAccess: (perm: string, snap: { effective_permissions: string[]; is_super_admin: boolean }) =>
      snap.is_super_admin || snap.effective_permissions.includes(perm),
  };
});

vi.mock("../app/components/pages/GeneratedTablePage", () => ({
  GenPage: ({ cfg }: { cfg: PageCfg }) => (
    <div>
      <h1>{cfg.title}</h1>
      {cfg.entryBtn && (
        <button type="button" onClick={() => cfg.onEntryBtnClick?.()}>
          {cfg.entryBtn}
        </button>
      )}
      {cfg.rows.map((row) => {
        const actions: RowAction[] = cfg.drawerActionsResolver ? cfg.drawerActionsResolver(row) : [];
        return (
          <div key={String(row.id)} data-testid={`wf-row-${row.id}`}>
            <span>{String(row.workflow_name)}</span>
            <span>{String(row.status)}</span>
            {actions.map((action) => (
              <button
                key={`${row.id}-${action.id}`}
                data-testid={`wf-action-${row.id}-${action.id}`}
                disabled={action.enabled === false}
                onClick={() => cfg.onCustomAction?.(action.id, row)}
              >
                {action.label}
              </button>
            ))}
          </div>
        );
      })}
    </div>
  ),
}));

import { meetingWorkflowAdminService } from "../app/services/administration/meetingWorkflowAdminService";
import { WorkflowDefinitionsPage } from "../app/pages/administration/WorkflowPages";
import { ScopedMeetingWorkflowStatusPanel } from "../app/pages/return-register/ScopedMeetingWorkflowStatusPanel";

describe("Section 3: Meeting Workflow Administration & Runtime Status", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListCompanies.mockResolvedValue({
      companies: [
        {
          id: TENANT_ID,
          display_name: "Acme Holdings Ltd.",
          lifecycle_state: "active",
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
          active_member_count: 2,
          published_template_count: 1,
        },
      ],
      tenant_isolation_certified: false,
      workspace_activation_enabled: false,
    });
    mockReadCompany.mockResolvedValue({
      company: { id: TENANT_ID, display_name: "Acme Holdings Ltd.", lifecycle_state: "active", created_at: "", updated_at: "" },
      members: [
        { user_id: USER_1, membership_role: "tenant_admin", membership_state: "active", revision: 1, changed_at: "", revoked_at: null, display_name: "Chair Alice", email: "alice@acme.test", account_status: "active" },
        { user_id: USER_2, membership_role: "member", membership_state: "active", revision: 1, changed_at: "", revoked_at: null, display_name: "Director Bob", email: "bob@acme.test", account_status: "active" },
      ],
      templates: [],
      events: [],
      tenant_isolation_certified: false,
      workspace_activation_enabled: false,
      subscription_activated: false,
      subscription_note: "",
    });
  });

  it("validates step config and saves/activates via convay_meeting_workflow_admin", async () => {
    await expect(
      meetingWorkflowAdminService.saveDefinition({
        tenantId: TENANT_ID,
        definitionId: null,
        expectedRevision: 0,
        config: {
          name: "A",
          allow_self_approval: false,
          allow_revision: true,
          steps: [{ name: "Step 1", approver_ids: [USER_1] }],
        },
      }),
    ).rejects.toThrow(/between 3 and 160/i);

    mockAuthenticatedRequest.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: DEF_ID,
          current_version: 1,
          revision: 1,
          active_version: null,
          archived: false,
          replayed: false,
        }),
        { status: 200 },
      ),
    );

    const saved = await meetingWorkflowAdminService.saveDefinition({
      tenantId: TENANT_ID,
      definitionId: null,
      expectedRevision: 0,
      requestId: "55555555-5555-4555-8555-555555555555",
      config: {
        name: "Two-Stage Board Approval",
        allow_self_approval: false,
        allow_revision: true,
        steps: [
          { name: "Company Secretary Check", approver_ids: [USER_1] },
          { name: "Board Chair Sign-Off", approver_ids: [USER_2] },
        ],
      },
    });

    expect(saved.id).toBe(DEF_ID);
    const [url, init] = mockAuthenticatedRequest.mock.calls[0];
    expect(url).toBe("/rest/v1/rpc/convay_meeting_workflow_admin");
    expect(JSON.parse(String(init.body))).toMatchObject({
      p_tenant: TENANT_ID,
      p_action: "save",
      p_expected: 0,
    });
  });

  it("renders scoped WorkflowDefinitionsPage, creates a workflow, and activates it", async () => {
    mockAuthenticatedRequest
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            definitions: [
              {
                id: DEF_ID,
                current_version: 1,
                revision: 1,
                active_version: null,
                archived: false,
                config: {
                  name: "Executive Committee Review",
                  allow_self_approval: false,
                  allow_revision: true,
                  steps: [{ name: "Chair Review", approver_ids: [USER_1] }],
                },
              },
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: DEF_ID,
            current_version: 1,
            revision: 2,
            active_version: 1,
            archived: false,
            replayed: false,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            definitions: [
              {
                id: DEF_ID,
                current_version: 1,
                revision: 2,
                active_version: 1,
                archived: false,
                config: {
                  name: "Executive Committee Review",
                  allow_self_approval: false,
                  allow_revision: true,
                  steps: [{ name: "Chair Review", approver_ids: [USER_1] }],
                },
              },
            ],
          }),
          { status: 200 },
        ),
      );

    render(<WorkflowDefinitionsPage />);

    await waitFor(() => {
      expect(screen.getByText("Executive Committee Review")).toBeTruthy();
    });
    expect(screen.getByTestId(`wf-action-${DEF_ID}-archive`).hasAttribute("disabled")).toBe(false);

    fireEvent.click(screen.getByTestId(`wf-action-${DEF_ID}-activate`));
    fireEvent.click(screen.getByRole("button", { name: "Activate Workflow" }));

    await waitFor(() => {
      expect(toastSuccess).toHaveBeenCalledWith('Workflow "Executive Committee Review" activated.');
    });
  });

  it("renders ScopedMeetingWorkflowStatusPanel progress for governed scoped meetings and handles 42501 gracefully", async () => {
    mockAuthenticatedRequest.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          configured: true,
          definition_id: DEF_ID,
          version: 2,
          attempt: 1,
          state: "Pending Approval",
          next_step: 2,
          steps: [
            { name: "Secretary Verification", approver_ids: [USER_1] },
            { name: "Chair Approval", approver_ids: [USER_2] },
          ],
          events: [
            { attempt: 1, step: 0, action: "submit", actor_id: USER_1, reason: null, occurred_at: "2026-12-27T08:00:00Z" },
            { attempt: 1, step: 1, action: "approve", actor_id: USER_1, reason: "Verified", occurred_at: "2026-12-27T09:00:00Z" },
          ],
        }),
        { status: 200 },
      ),
    );

    const meetingRow = bindEntityWorkspace(
      { id: "mtg-scoped-1", meeting_id: "MTG-001", approval_status: "Pending Approval" },
      TENANT_ID,
    );

    render(<ScopedMeetingWorkflowStatusPanel meeting={meetingRow} />);

    await waitFor(() => {
      expect(screen.getByText(/Approval Workflow \(V2 · Attempt #1\)/i)).toBeTruthy();
    });
    expect(screen.getByText(/Step 2 of 2/i)).toBeTruthy();
    expect(screen.getByText(/Secretary Verification ✓/i)).toBeTruthy();
    expect(screen.getByText(/Chair Approval \(Current\)/i)).toBeTruthy();

    // Verify 42501 returns restricted status cleanly without throwing
    mockAuthenticatedRequest.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: "42501", message: "Workflow history unavailable" }), { status: 403 }),
    );
    const res = await meetingWorkflowAdminService.readMeetingStatus(TENANT_ID, "mtg-scoped-2");
    expect(res).toEqual({ configured: false, restricted: true });
  });
});
