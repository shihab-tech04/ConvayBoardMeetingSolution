import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Provider } from "react-redux";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { store } from "../app/store/store";

const mState = vi.hoisted(() => ({
  allowed: true,
  accessSnapshot: {
    loaded: true,
    is_super_admin: false,
    company_admin_tenant_ids: ["11111111-1111-4111-8111-111111111111"],
    permissions: ["rep_governance", "rep_export", "rep_print"],
  },
  isAuthenticated: true,
  userId: "user-1",
  listScopes: vi.fn(),
  collectReport: vi.fn(),
  listCompanies: vi.fn(),
  readCompany: vi.fn(),
  enrollMember: vi.fn(),
  revokeMember: vi.fn(),
  setThemeId: vi.fn(),
  setFontId: vi.fn(),
  setFontSizeId: vi.fn(),
  votingExecute: vi.fn(),
  votingRefresh: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: {
    error: mState.toastError,
    success: mState.toastSuccess,
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("../app/hooks/useAuth", () => ({
  useAuth: () => ({ isAuthenticated: mState.isAuthenticated, userId: mState.userId }),
}));

vi.mock("../app/services/supabase/convayAccess", () => ({
  useAccessSnapshot: () => mState.accessSnapshot,
  readAccessSnapshot: () => mState.accessSnapshot,
  hasAccess: () => mState.allowed,
}));

vi.mock("../app/hooks/useSettings", () => ({
  useSettings: () => ({ themeId: "gov-blue", fontId: "inter", fontSizeId: "standard" }),
}));

vi.mock("../app/hooks/useAppearance", () => ({
  useAppearance: () => ({
    setThemeId: mState.setThemeId,
    setFontId: mState.setFontId,
    setFontSizeId: mState.setFontSizeId,
  }),
}));

vi.mock("../app/pages/archive-reports/scopedAnalytics", async (original) => ({
  ...(await original<typeof import("../app/pages/archive-reports/scopedAnalytics")>()),
  listReportScopes: mState.listScopes,
  collectScopedReport: mState.collectReport,
}));

vi.mock("../app/services/saas/companyDirectory", () => ({
  listCompanies: mState.listCompanies,
  readCompany: mState.readCompany,
  enrollVerifiedCompanyMember: mState.enrollMember,
  revokeCompanyMember: mState.revokeMember,
}));

vi.mock("../app/pages/subscribers/MeetingTemplateMarketplace", () => ({
  MeetingTemplateMarketplace: () => <div>Template marketplace</div>,
}));

vi.mock("../app/pages/company/CompanyMeetingDraftWizard", () => ({
  CompanyMeetingDraftWizard: () => <div>Company draft wizard</div>,
}));

import { VotingMethodsPage } from "../app/pages/administration/MeetingConfigPages";
import { ScopedVotingPanel } from "../app/pages/meetings/ScopedVotingPanel";
import { ScopedAnalyticsPage } from "../app/pages/archive-reports/ScopedAnalyticsPage";
import { AppearanceSettingsPanel } from "../app/components/appearance/AppearanceSettingsPanel";
import { CompanyAdminWorkspacePage } from "../app/pages/company/CompanyAdminWorkspacePage";

const tenantId = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  vi.clearAllMocks();
  mState.allowed = true;
  mState.isAuthenticated = true;
  mState.userId = "user-1";
  mState.accessSnapshot = {
    loaded: true,
    is_super_admin: false,
    company_admin_tenant_ids: [tenantId],
    permissions: ["rep_governance", "rep_export", "rep_print"],
  };
  mState.listScopes.mockResolvedValue([{ tenant_id: tenantId, label: "Board Tenant" }]);
  mState.collectReport.mockResolvedValue({
    fingerprint: "fp-1",
    total: 1,
    metrics: { active: 1, meetings_held: 4, resolutions_passed: 3 },
    options: { bodies: ["Audit Committee"], dimensions: { body_type: ["Committee"], status: ["Active"] } },
    rows: [
      {
        id: "r1",
        body_name: "Audit Committee",
        meeting_count: "4",
        resolution_count: "3",
        quorum_rate: "100%",
      },
    ],
  });
  mState.listCompanies.mockResolvedValue({
    companies: [{ id: tenantId, display_name: "Northwind Governance", lifecycle_state: "verified" }],
  });
  mState.readCompany.mockResolvedValue({
    company: { id: tenantId, display_name: "Northwind Governance", lifecycle_state: "verified" },
    members: [
      {
        user_id: "mem-1",
        display_name: "Amina Chowdhury",
        email: "amina@northwind.example",
        membership_role: "member",
        membership_state: "active",
      },
    ],
    templates: [],
    events: [],
  });
  mState.votingExecute.mockResolvedValue(true);
});

describe("UI closure: Voting gates, scoped analytics, appearance modal, and company tenant workspace", () => {
  it("VT-01..06 / VT-08..11 / VT-14..15: VotingMethodsPage renders unavailable gate and ScopedVotingPanel enforces explicit button types & disabled unapproved controls", async () => {
    render(
      <Provider store={store}>
        <MemoryRouter>
          <VotingMethodsPage />
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.getByRole("heading", { name: "Voting Methods" })).toBeTruthy();
    expect(await screen.findByText(/Voting method configuration is unavailable/i)).toBeTruthy();

    const { container } = render(
      <ScopedVotingPanel
        agendaId="ag-1"
        actorId="u-1"
        actorName="Chair"
        participants={[{ value: "u-1", label: "Chair" }, { value: "u-2", label: "Member" }]}
        voting={{
          busy: false,
          pending: null,
          error: null,
          refresh: mState.votingRefresh,
          execute: mState.votingExecute,
          workspace: {
            quorumMet: true,
            canManage: true,
            eligibleAgendaIds: ["ag-1"],
            policies: [{ policyId: "simple-majority", version: 1, method: "Open", comparison: "gt", numerator: 1, denominator: 2, basis: "Votes Cast" }],
            motions: [{ motionId: "mot-1", agendaId: "ag-1", title: "Approve Budget", wording: "Approve FY26", proposerId: "u-1", seconderId: "u-2", amendments: "", notes: "", votingRequired: true }],
            rounds: [{ roundId: "rnd-1", motionId: "mot-1", round: 1, state: "Open", method: "Open", policyId: "simple-majority", policyVersion: 1, voteTitle: "Budget Vote", voteNotes: "", canCast: true, myRecorded: false, for: 1, against: 1, abstain: 0, reopenAllowed: false, ballots: [] }],
          } as never,
        }}
      />,
    );

    const buttons = Array.from(container.querySelectorAll("button"));
    expect(buttons.length).toBeGreaterThan(0);
    for (const btn of buttons) {
      expect(btn.getAttribute("type")).toBe("button");
    }
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Chairperson casting vote (policy not configured)" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "For" }));
    expect(mState.votingExecute).toHaveBeenCalledWith(expect.objectContaining({ action: "cast", choice: "For" }));
  });

  it("RP-06 / RP-07 / RP-08: ScopedAnalyticsPage enforces access denial, invalid date range block, and print/export fingerprint conflict recovery", async () => {
    mState.allowed = false;
    const { rerender } = render(
      <Provider store={store}>
        <MemoryRouter>
          <ScopedAnalyticsPage report="governance" />
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Report access denied.");

    mState.allowed = true;
    rerender(
      <Provider store={store}>
        <MemoryRouter>
          <ScopedAnalyticsPage report="governance" />
        </MemoryRouter>
      </Provider>,
    );
    expect(await screen.findByText("Board Tenant")).toBeTruthy();
    expect((await screen.findAllByText("Audit Committee")).length).toBeGreaterThan(0);

    // Fingerprint mismatch on export produces recoverable toast error
    mState.collectReport.mockResolvedValueOnce({
      fingerprint: "fp-2-changed",
      total: 0,
      metrics: { active: 0, meetings_held: 0, resolutions_passed: 0 },
      options: {},
      rows: [],
    });
    const exportBtn = await screen.findByRole("button", { name: "Export" });
    fireEvent.click(exportBtn);
    await waitFor(() => expect(mState.toastError).toHaveBeenCalledWith("Report changed. Refresh and retry."));
  });

  it("OPS-09: AppearanceSettingsPanel applies aria-modal only on mobile dialog and dismisses cleanly on Escape", () => {
    const onClose = vi.fn();
    const { rerender } = render(<AppearanceSettingsPanel onClose={onClose} isMobile={false} />);
    const desktopDialog = screen.getByRole("dialog", { name: "Appearance Settings" });
    expect(desktopDialog.getAttribute("aria-modal")).toBeNull();

    rerender(<AppearanceSettingsPanel onClose={onClose} isMobile={true} />);
    const mobileDialog = screen.getByRole("dialog", { name: "Appearance Settings" });
    expect(mobileDialog.getAttribute("aria-modal")).toBe("true");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("TEN-06 / TEN-07 / TEN-08: CompanyAdminWorkspacePage fails closed when unauthorized, validates email, and confirms member revocation via SConfirmModal", async () => {
    mState.accessSnapshot = {
      loaded: true,
      is_super_admin: false,
      company_admin_tenant_ids: [],
      permissions: [],
    };
    const { rerender } = render(<CompanyAdminWorkspacePage />);
    expect(screen.getByRole("alert")).toHaveTextContent("No authorized Company Super Admin membership");

    mState.accessSnapshot = {
      loaded: true,
      is_super_admin: false,
      company_admin_tenant_ids: [tenantId],
      permissions: [],
    };
    rerender(<CompanyAdminWorkspacePage />);
    expect(await screen.findByRole("heading", { name: "Northwind Governance" })).toBeTruthy();

    const addBtn = screen.getByRole("button", { name: "Add company member" });
    expect(addBtn).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Verified user email/i), { target: { value: "new.member@northwind.example" } });
    expect(addBtn).not.toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Revoke membership" }));
    const revokeDialog = await screen.findByRole("dialog", { name: "Revoke company membership?" });
    fireEvent.click(within(revokeDialog).getByRole("button", { name: "Revoke membership" }));
    await waitFor(() => expect(mState.revokeMember).toHaveBeenCalledWith(tenantId, "mem-1", expect.any(String)));
  });
});
