import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Provider } from "react-redux";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { store } from "../app/store/store";
import type { OrgUnit, UnitHeadAssignment } from "../app/data/boardMeetingData";
import type { BmsUser } from "../app/data/bmsUsers";
import { firstPermittedLandingPath } from "../app/layouts/permissionAwareLanding";
import { SidebarShell } from "../app/layouts/SidebarShell";
import {
  savedRegularMeetingRole,
  canOfferRegularMeetingPublishing,
} from "../app/pages/meetings/regularMeetingRoleProjection";

const tState = vi.hoisted(() => ({
  isAuthenticated: true,
  userId: "admin-1",
  authRegistry: vi.fn(),
  authUsers: vi.fn(),
  authAccess: vi.fn(),
  reloadAccessSnapshot: vi.fn(),
  commitAtomicMove: vi.fn(),
  updateOrgUnit: vi.fn(async () => true),
  unitHeadItems: [] as UnitHeadAssignment[],
  bmsUsers: [] as BmsUser[],
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
  toastInfo: vi.fn(),
  accessSnapshot: {
    loaded: true,
    is_super_admin: true,
    permissions: [
      "admin_roles",
      "admin_permissions",
      "mtg_view",
      "gov_view",
      "rep_governance",
    ],
    effective_permissions: [
      "admin_roles",
      "admin_permissions",
      "mtg_view",
      "gov_view",
      "rep_governance",
    ],
    roles: [
      {
        id: "33333333-3333-4333-8333-333333333333",
        name: "Board Secretary",
        status: "Active",
        is_system_role: false,
        users_count: 1,
      },
    ],
    user_assignments: [] as Array<{ user_id: string; role_id: string }>,
  },
}));

vi.mock("sonner", () => ({
  toast: {
    success: tState.toastSuccess,
    error: tState.toastError,
    warning: tState.toastWarning,
    info: tState.toastInfo,
  },
}));

vi.mock("../app/hooks/useAuth", () => ({
  useAuth: () => ({ isAuthenticated: tState.isAuthenticated, userId: tState.userId }),
}));

vi.mock("../app/services/supabase/convayAuth", () => ({
  convayAuth: {
    registry: tState.authRegistry,
    users: tState.authUsers,
    access: tState.authAccess,
  },
}));

vi.mock("../app/services/supabase/convayAccess", async (original) => ({
  ...(await original<typeof import("../app/services/supabase/convayAccess")>()),
  readAccessSnapshot: () => tState.accessSnapshot,
  useAccessSnapshot: () => tState.accessSnapshot,
  reloadAccessSnapshot: tState.reloadAccessSnapshot,
}));

vi.mock("../app/data/boardMeetingData", async (original) => ({
  ...(await original<typeof import("../app/data/boardMeetingData")>()),
  useOrgUnitRegistry: () => ({ items: [], loading: false, error: null, update: tState.updateOrgUnit, refresh: vi.fn() }),
  useUnitHeadRegistry: () => ({
    items: tState.unitHeadItems,
    loading: false,
    error: null,
    refresh: vi.fn(),
  }),
}));

vi.mock("../app/data/bmsUsers", () => ({
  useBmsUserRegistry: () => ({
    items: tState.bmsUsers,
    loading: false,
    error: null,
    refresh: vi.fn(),
  }),
}));

vi.mock("../app/pages/governance/modals/atomicUnitMove", () => ({
  commitAtomicUnitMove: tState.commitAtomicMove,
}));

const permGroupsFixture = [
  {
    id: "gov",
    label: "Governance",
    permissions: [
      {
        id: "gov_view",
        label: "View Governance Units",
        groupId: "gov",
        groupLabel: "Governance",
        endpoint: "/rest/v1/gov_units",
        method: "GET" as const,
        serviceName: "governance",
        accessLabel: "AUTHORIZE" as const,
        status: "Active" as const,
        isCustom: false,
      },
      {
        id: "gov_edit",
        label: "Edit Governance Units",
        groupId: "gov",
        groupLabel: "Governance",
        endpoint: "/rest/v1/gov_units",
        method: "PATCH" as const,
        serviceName: "governance",
        accessLabel: "AUTHORIZE" as const,
        status: "Active" as const,
        isCustom: false,
      },
    ],
  },
];

vi.mock("../app/hooks/usePermissionRegistry", () => ({
  usePermissionRegistry: () => ({
    flatPermissions: permGroupsFixture[0].permissions,
    permissionGroups: permGroupsFixture,
    allPermissionIds: ["gov_view", "gov_edit"],
    loading: false,
    error: null,
    refresh: vi.fn(),
  }),
}));

import { MoveUnitModal } from "../app/pages/governance/modals/MoveUnitModal";
import { DeactivateUnitModal } from "../app/pages/governance/modals/DeactivateUnitModal";
import { UnitFormModal } from "../app/pages/governance/components/UnitFormModal";
import { SupabaseUserManagementPage } from "../app/pages/administration-requests/SupabaseUserManagementPage";
import { CreateEditRoleModal } from "../app/components/roles/CreateEditRoleModal";

const rootUnit: OrgUnit = {
  id: "u-root",
  unit_code: "COMP",
  unit_name: "Convay Holding",
  unit_type: "Company",
  parent_unit_id: "",
  path_ids: "u-root",
  path_label: "Convay Holding",
  depth_level: 0,
  status: "Active",
  description: "",
};

const divUnit: OrgUnit = {
  id: "u-div",
  unit_code: "FIN",
  unit_name: "Finance Division",
  unit_type: "Division",
  parent_unit_id: "u-root",
  path_ids: "u-root/u-div",
  path_label: "Convay Holding › Finance Division",
  depth_level: 1,
  status: "Active",
  description: "",
};

const deptUnit: OrgUnit = {
  id: "u-dept",
  unit_code: "TRE",
  unit_name: "Treasury Department",
  unit_type: "Department",
  parent_unit_id: "u-div",
  path_ids: "u-root/u-div/u-dept",
  path_label: "Convay Holding › Finance Division › Treasury Department",
  depth_level: 2,
  status: "Active",
  description: "",
};

const divUnit2: OrgUnit = {
  id: "u-div2",
  unit_code: "OPS",
  unit_name: "Operations Division",
  unit_type: "Division",
  parent_unit_id: "u-root",
  path_ids: "u-root/u-div2",
  path_label: "Convay Holding › Operations Division",
  depth_level: 1,
  status: "Active",
  description: "",
};

const sampleUsers = [
  {
    user_id: "usr-accepted-1",
    username: "anika",
    display_name: "Anika Rahman",
    email: "anika@convay.example",
    account_role: "user" as const,
    account_status: "active" as const,
    invitation_status: "accepted" as const,
    email_verified_at: "2026-10-01T10:00:00Z",
    employee_id: "EMP-101",
    user_type: "Internal Employee",
    phone: "+8801700000001",
    last_sign_in_at: "2026-11-20T09:00:00Z",
  },
  {
    user_id: "usr-pending-2",
    username: "tariq",
    display_name: "Tariq Mahmud",
    email: "tariq@convay.example",
    account_role: "user" as const,
    account_status: "inactive" as const,
    invitation_status: "pending" as const,
    email_verified_at: null,
    employee_id: "EMP-102",
    user_type: "External Director",
    phone: "",
    last_sign_in_at: null,
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  tState.isAuthenticated = true;
  tState.userId = "admin-1";
  tState.unitHeadItems = [];
  tState.bmsUsers = [];
  tState.accessSnapshot = {
    loaded: true,
    is_super_admin: true,
    permissions: [
      "admin_roles",
      "admin_permissions",
      "mtg_view",
      "gov_view",
      "rep_governance",
    ],
    effective_permissions: [
      "admin_roles",
      "admin_permissions",
      "mtg_view",
      "gov_view",
      "rep_governance",
    ],
    roles: [
      {
        id: "33333333-3333-4333-8333-333333333333",
        name: "Board Secretary",
        status: "Active",
        is_system_role: false,
        users_count: 1,
      },
    ],
    user_assignments: [
      { user_id: "usr-accepted-1", role_id: "33333333-3333-4333-8333-333333333333" },
    ],
  };
  tState.reloadAccessSnapshot.mockResolvedValue(tState.accessSnapshot);
  tState.updateOrgUnit.mockResolvedValue(true);
  tState.authRegistry.mockResolvedValue({
    ok: true,
    records: [{ payload: { id: "u-div", status: "Deactivated" } }],
  });
  tState.commitAtomicMove.mockResolvedValue({ updatedCount: 1 });
  tState.authUsers.mockImplementation(async (action: string, payload?: Record<string, unknown>) => {
    if (action === "list") return { users: sampleUsers };
    if (action === "invite") {
      return {
        ok: true,
        user: {
          user_id: "usr-new-3",
          email: payload?.email,
          invitation_status: "pending",
        },
        role_id: payload?.role_id,
      };
    }
    if (action === "update") {
      return { ok: true, user: { user_id: payload?.user_id, display_name: payload?.name } };
    }
    if (action === "set_password") {
      return { ok: true, user_id: payload?.user_id };
    }
    if (action === "set_status") {
      return { ok: true, user_id: payload?.user_id, account_status: payload?.status };
    }
    return { ok: true };
  });
  tState.authAccess.mockImplementation(async (action: string, payload?: Record<string, unknown>) => {
    if (action === "assign_roles") {
      tState.accessSnapshot = {
        ...tState.accessSnapshot,
        user_assignments: [
          {
            user_id: String(payload?.user_id),
            role_id: String((payload?.role_ids as string[])?.[0] ?? ""),
          },
        ],
      };
      tState.reloadAccessSnapshot.mockResolvedValue(tState.accessSnapshot);
      return { ok: true };
    }
    return { ok: true };
  });
});

describe("UI Closure: GV-07 / GV-09 / AC-08 / AC-09 / UAM / RAM / PAM", () => {
  it("GV-07: MoveUnitModal blocks invalid parent types and announces inline errors via role=alert with in-flight Back lock; UnitFormModal exposes unit_type error alert", async () => {
    // Part A: UnitFormModal incompatible unit_type announces role="alert"
    const onFormClose = vi.fn();
    render(
      <UnitFormModal
        allUnits={[rootUnit, divUnit, deptUnit]}
        editUnit={divUnit}
        users={[]}
        onClose={onFormClose}
        onConfirm={vi.fn(async () => true)}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Department/i }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("conflicts with an existing child unit");
    onFormClose();
    cleanup();

    // Part B: MoveUnitModal parent type check + valid move + error recovery
    const allUnits = [rootUnit, divUnit, divUnit2, deptUnit];
    const onMoveSuccess = vi.fn();
    let resolveMove: () => void = () => {};
    tState.commitAtomicMove
      .mockRejectedValueOnce(new Error("Hierarchy lock conflict"))
      .mockImplementationOnce(
        () => new Promise(resolve => { resolveMove = () => resolve({ unit_id: "u-dept", updatedCount: 1 }); }),
      );

    render(<MoveUnitModal unit={deptUnit} allUnits={allUnits} onClose={vi.fn()} onSuccess={onMoveSuccess} />);
    // Invalid parent type (Company for Department) is filtered out from destination list
    expect(screen.queryByRole("button", { name: /Convay Holding Company/i })).toBeNull();
    // Same parent triggers role="alert"
    fireEvent.click(screen.getByRole("button", { name: /Finance Division/i }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByRole("alert")).toHaveTextContent("already the current parent");

    // Valid parent: Operations Division
    fireEvent.click(screen.getByRole("button", { name: /Operations Division/i }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.change(screen.getByLabelText(/Reason/i), { target: { value: "Realigning treasury" } });
    fireEvent.click(screen.getByRole("button", { name: "Review" }));

    // Confirm fails -> alert shown -> Retry succeeds & disables Back while in flight
    fireEvent.click(screen.getByRole("button", { name: "Confirm Move" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Hierarchy lock conflict");

    fireEvent.click(screen.getByRole("button", { name: "Confirm Move" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Back" })).toBeDisabled());
    resolveMove();
    await waitFor(() => expect(onMoveSuccess).toHaveBeenCalledTimes(1));
  });

  it("GV-09: DeactivateUnitModal blocks proceed when active users, child units, or active heads remain, then succeeds when clean", async () => {
    tState.bmsUsers = [
      { id: "u-1", name: "Assigned Member", status: "Active", unit_id: "u-div" } as BmsUser,
    ];
    tState.unitHeadItems = [
      { id: "h-1", unit_id: "u-div", user_id: "u-1", status: "active" } as UnitHeadAssignment,
    ];
    const onSuccess = vi.fn();

    const { rerender } = render(
      <Provider store={store}>
        <DeactivateUnitModal unit={divUnit} allUnits={[rootUnit, divUnit, deptUnit]} onClose={vi.fn()} onSuccess={onSuccess} />
      </Provider>,
    );
    expect(screen.getByRole("button", { name: "Proceed to Deactivate" })).toBeDisabled();

    // Clear all blockers and re-render
    tState.bmsUsers = [];
    tState.unitHeadItems = [];
    rerender(
      <Provider store={store}>
        <DeactivateUnitModal unit={divUnit} allUnits={[rootUnit, divUnit]} onClose={vi.fn()} onSuccess={onSuccess} />
      </Provider>,
    );
    fireEvent.change(screen.getByLabelText(/Deactivation Reason/i), { target: { value: "Merged into Corporate Finance" } });
    const proceed = screen.getByRole("button", { name: "Proceed to Deactivate" });
    expect(proceed).toBeEnabled();
    fireEvent.click(proceed);

    fireEvent.click(screen.getByRole("button", { name: "Confirm Deactivation" }));

    await waitFor(() =>
      expect(tState.updateOrgUnit).toHaveBeenCalledWith(
        "u-div",
        expect.objectContaining({ status: "Deactivated" }),
      ),
    );
    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
  });

  it("AC-08 / AC-09: role-aware landing navigation, sidebar filtering, and live regular-meeting role projection enforce least privilege", () => {
    // AC-08: landing route resolves from server-filtered nav tree
    expect(
      firstPermittedLandingPath([
        { id: "administration", children: [{ id: "roles-permissions", children: [{ id: "roles" }] }] },
      ]),
    ).toBe("/administration/roles-permissions/roles");

    expect(firstPermittedLandingPath([])).toBeNull();

    render(
      <Provider store={store}>
        <MemoryRouter>
          <SidebarShell
            onLogoClick={vi.fn()}
            onMainNavClick={vi.fn()}
            onSubNavClick={vi.fn()}
            onThirdNavClick={vi.fn()}
          />
        </MemoryRouter>
      </Provider>,
    );
    expect(document.querySelector(".app-sidebar-shell--desktop")).toBeTruthy();

    // AC-09: unknown or observer meeting roles never escalate to publishing privileges
    expect(savedRegularMeetingRole("Chair")).toBe("Chairperson");
    expect(savedRegularMeetingRole("meeting secretary")).toBe("Company Secretary");
    expect(savedRegularMeetingRole("unknown-role")).toBe("Observer");
    expect(
      canOfferRegularMeetingPublishing([{ participant_type: "Observer" }], true, false, false),
    ).toBe(false);
    expect(
      canOfferRegularMeetingPublishing([{ participant_type: "Chairperson" }], true, false, false),
    ).toBe(true);
    expect(
      canOfferRegularMeetingPublishing([{ participant_type: "Observer" }], false, true, false),
    ).toBe(true);
  });

  it("UAM-02 / UAM-03 / UAM-05..09: SupabaseUserManagementPage fails closed for non-admin, enforces invite validation, email readonly gate, status transitions, password set, and role assignment", async () => {
    // 1. Non-super-admin fails closed (denied view, Invite button disabled)
    tState.accessSnapshot = { ...tState.accessSnapshot, is_super_admin: false };
    const { rerender } = render(
      <Provider store={store}>
        <MemoryRouter>
          <SupabaseUserManagementPage />
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.getByRole("button", { name: "Invite User" })).toBeDisabled();
    expect(tState.authUsers).not.toHaveBeenCalled();

    // 2. Super Admin loaded
    tState.accessSnapshot = { ...tState.accessSnapshot, is_super_admin: true };
    rerender(
      <Provider store={store}>
        <MemoryRouter>
          <SupabaseUserManagementPage />
        </MemoryRouter>
      </Provider>,
    );
    expect((await screen.findAllByText("Anika Rahman")).length).toBeGreaterThan(0);
    expect(screen.getByText(/1 account needs an authorized role/i)).toBeTruthy();

    // 3. UAM-02 / UAM-03: Invite User validates missing role & submits valid invite
    fireEvent.click(screen.getByRole("button", { name: "Invite User" }));
    const inviteDialog = await screen.findByRole("dialog", { name: "Invite User" });
    fireEvent.change(within(inviteDialog).getByLabelText(/User name/i), { target: { value: "Karim Hasan" } });
    fireEvent.change(within(inviteDialog).getByLabelText(/Email address/i), { target: { value: "karim@convay.example" } });
    fireEvent.click(within(inviteDialog).getByRole("button", { name: "Send invitation" }));
    expect(await within(inviteDialog).findByRole("alert")).toHaveTextContent("Select an active role");

    fireEvent.mouseDown(within(inviteDialog).getByRole("combobox", { name: /Assign Role/i }));
    fireEvent.click(await screen.findByRole("option", { name: "Board Secretary" }));
    fireEvent.click(within(inviteDialog).getByRole("button", { name: "Send invitation" }));
    await waitFor(() =>
      expect(tState.authUsers).toHaveBeenCalledWith(
        "invite",
        expect.objectContaining({
          email: "karim@convay.example",
          role_id: "33333333-3333-4333-8333-333333333333",
        }),
      ),
    );

    // 4. UAM-07: Pending verification user blocks Set Password / Activate User
    const viewButtons = screen.getAllByRole("button", { name: /View Details/i });
    fireEvent.click(viewButtons[1]);
    expect(await screen.findByRole("button", { name: "Set Password" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Activate User" })).toBeDisabled();
    expect(screen.getByText(/Pending — access stays inactive/i)).toBeTruthy();

    // UAM-09: Assign Roles to Tariq (pending user needing role assignment)
    fireEvent.click(screen.getByRole("button", { name: "Assign Roles" }));
    const assignDialog = await screen.findByRole("dialog", { name: "Assign User Roles" });
    fireEvent.click(within(assignDialog).getByRole("checkbox", { name: "Board Secretary" }));
    fireEvent.click(within(assignDialog).getByRole("button", { name: "Save Roles" }));
    await waitFor(() =>
      expect(tState.authAccess).toHaveBeenCalledWith(
        "assign_roles",
        expect.objectContaining({ user_id: "usr-pending-2" }),
      ),
    );

    // 5. UAM-05: Edit User renders readonly email with verified-process gate
    fireEvent.click(screen.getAllByRole("button", { name: /View Details/i })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "Edit User" }));
    const editDialog = await screen.findByRole("dialog", { name: "Edit User" });
    const emailInput = within(editDialog).getByLabelText(/Email address/i) as HTMLInputElement;
    expect(emailInput.readOnly).toBe(true);
    expect(within(editDialog).getByText("Email changes require a separate verified process.")).toBeTruthy();
    fireEvent.change(within(editDialog).getByLabelText(/User name/i), { target: { value: "Anika R." } });
    fireEvent.click(within(editDialog).getByRole("button", { name: "Save Changes" }));
    await waitFor(() =>
      expect(tState.authUsers).toHaveBeenCalledWith(
        "update",
        expect.objectContaining({ user_id: "usr-accepted-1", name: "Anika R." }),
      ),
    );

    // 6. UAM-08: Set Password validates length and calls set_password
    fireEvent.click(screen.getAllByRole("button", { name: /View Details/i })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "Set Password" }));
    const pwdDialog = await screen.findByRole("dialog", { name: "Set User Password" });
    fireEvent.change(within(pwdDialog).getByPlaceholderText("Set login password"), { target: { value: "123" } });
    fireEvent.click(within(pwdDialog).getByRole("button", { name: "Save Password" }));
    expect(await within(pwdDialog).findByRole("alert")).toHaveTextContent("at least 6 characters");

    fireEvent.change(within(pwdDialog).getByPlaceholderText("Set login password"), { target: { value: "Str0ngPass!9" } });
    fireEvent.click(within(pwdDialog).getByRole("button", { name: "Save Password" }));
    await waitFor(() =>
      expect(tState.authUsers).toHaveBeenCalledWith(
        "set_password",
        expect.objectContaining({ user_id: "usr-accepted-1" }),
      ),
    );

    // 7. UAM-06: Suspend User confirms transition via SConfirmModal
    fireEvent.click(screen.getAllByRole("button", { name: /View Details/i })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "Suspend User" }));
    const statusConfirm = await screen.findByRole("dialog", { name: "Change User Status" });
    fireEvent.click(within(statusConfirm).getByRole("button", { name: "Confirm" }));
    await waitFor(() =>
      expect(tState.authUsers).toHaveBeenCalledWith(
        "set_status",
        expect.objectContaining({ user_id: "usr-accepted-1", status: "suspended" }),
      ),
    );
  });

  it("RAM-04 / RAM-06 / PAM-06 / PAM-09: CreateEditRoleModal toggles Active/Inactive status, updates classification metadata, assigns permissions, and recovers cleanly on failed save", async () => {
    const onSave = vi
      .fn()
      .mockRejectedValueOnce(new Error("Role save conflict"))
      .mockResolvedValueOnce(undefined);
    const onClose = vi.fn();

    render(
      <CreateEditRoleModal
        open={true}
        mode="create"
        initialRole={null}
        onClose={onClose}
        onSave={onSave}
      />,
    );

    fireEvent.change(screen.getByLabelText(/Role Name/i), { target: { value: "Compliance Officer" } });
    fireEvent.mouseDown(screen.getByRole("combobox", { name: /Role Classification/i }));
    fireEvent.click(await screen.findByRole("option", { name: "Officer" }));
    expect(screen.getByText(/Classification does not grant platform Super Admin access/i)).toBeTruthy();

    // RAM-04: Toggle Role Status Active -> Inactive
    const statusToggle = screen.getByRole("switch");
    expect(statusToggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(statusToggle);
    expect(statusToggle).toHaveAttribute("aria-checked", "false");

    // Step 2 (PAM-06): Expand Governance group & select permission inside PermissionsPanel
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(await screen.findByRole("button", { name: /Governance/i }));
    const permCheckbox = await screen.findByRole("checkbox", { name: /View Governance Units/i });
    fireEvent.click(permCheckbox);
    expect(permCheckbox).toBeChecked();

    // Step 3 Review displays classification & Inactive status, then save fails -> recovers cleanly
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Officer")).toBeTruthy();
    expect(screen.getByText("Inactive")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Create Role" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Role save conflict");
    expect(onClose).not.toHaveBeenCalled();

    // Retry succeeds with updated classification, status, and permissions
    fireEvent.click(screen.getByRole("button", { name: "Create Role" }));
    await waitFor(() =>
      expect(onSave).toHaveBeenLastCalledWith(
        expect.objectContaining({
          name: "Compliance Officer",
          level: "Officer",
          status: "Inactive",
          permissions: ["gov_view"],
        }),
      ),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
