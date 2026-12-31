import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Provider } from "react-redux";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { store } from "../app/store/store";
import type { OrgUnit, UnitHeadAssignment } from "../app/data/boardMeetingData";
import type { BmsUser } from "../app/data/bmsUsers";

const gState = vi.hoisted(() => ({
  authRequest: vi.fn(),
  authRegistry: vi.fn(),
  permAdd: vi.fn(),
  permUpdate: vi.fn(),
  permUpdateBase: vi.fn(),
  permDelete: vi.fn(),
  roleAdd: vi.fn(),
  roleUpdate: vi.fn(),
  roleDuplicate: vi.fn(),
  roleDelete: vi.fn(),
  unitHeadItems: [] as UnitHeadAssignment[],
  unitHeadRefresh: vi.fn(),
  bmsUsers: [] as BmsUser[],
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
  accessSnapshot: {
    loaded: true,
    is_super_admin: true,
    permissions: ["admin_roles", "admin_permissions"],
    roles: [
      { id: "33333333-3333-4333-8333-333333333333", is_system_role: false, users_count: 0 },
    ],
    user_assignments: [],
  },
}));

vi.mock("sonner", () => ({
  toast: {
    success: gState.toastSuccess,
    error: gState.toastError,
    warning: gState.toastWarning,
    info: vi.fn(),
  },
}));

vi.mock("../app/services/supabase/convayAuth", () => ({
  convayAuth: {
    authenticatedRequest: gState.authRequest,
    registry: gState.authRegistry,
  },
}));

vi.mock("../app/services/supabase/convayAccess", () => ({
  readAccessSnapshot: () => gState.accessSnapshot,
  useAccessSnapshot: () => gState.accessSnapshot,
  hasAccess: () => true,
}));

vi.mock("../app/data/boardMeetingData", async (original) => ({
  ...(await original<typeof import("../app/data/boardMeetingData")>()),
  useUnitHeadRegistry: () => ({
    items: gState.unitHeadItems,
    loading: false,
    error: null,
    refresh: gState.unitHeadRefresh,
  }),
}));

vi.mock("../app/data/bmsUsers", () => ({
  useBmsUserRegistry: () => ({
    items: gState.bmsUsers,
    loading: false,
    error: null,
    refresh: vi.fn(),
  }),
}));

vi.mock("../app/pages/governance/modals/unitHeadMutation", () => ({
  commitUnitHeadMutation: vi.fn(async () => ({ ok: true })),
}));

const permGroupsFixture = [
  {
    id: "gov",
    label: "Governance",
    permissions: [
      {
        id: "gov_read",
        label: "View Governance Units",
        description: "",
        parentPermissionId: "",
        groupId: "gov",
        groupLabel: "Governance",
        endpoint: "/rest/v1/gov_units",
        method: "GET" as const,
        serviceName: "governance",
        accessLabel: "AUTHORIZE" as const,
        status: "Active" as const,
        isCustom: false,
        updatedAt: "2026-10-02",
      },
      {
        id: "gov_custom_audit",
        label: "Export Governance Audit",
        description: "",
        parentPermissionId: "gov_read",
        groupId: "gov",
        groupLabel: "Governance",
        endpoint: "/rest/v1/gov_audit",
        method: "POST" as const,
        serviceName: "governance",
        accessLabel: "AUTHORIZE" as const,
        status: "Active" as const,
        isCustom: true,
        createdAt: "2026-10-01",
        updatedAt: "2026-10-02",
      },
    ],
  },
];

vi.mock("../app/hooks/usePermissionRegistry", () => ({
  usePermissionRegistry: () => ({
    flatPermissions: permGroupsFixture[0].permissions,
    permissionGroups: permGroupsFixture,
    allPermissionIds: permGroupsFixture[0].permissions.map(p => p.id),
    addPermission: gState.permAdd,
    updatePermission: gState.permUpdate,
    updateBasePermission: gState.permUpdateBase,
    deleteCustomPermission: gState.permDelete,
    loading: false,
    error: null,
    refresh: vi.fn(),
  }),
}));

const rolesFixture = [
  {
    id: "role_super",
    name: "Super Admin",
    level: "Super Admin" as const,
    description: "Root platform governance role",
    usersCount: 1,
    permissions: ["gov_read", "gov_custom_audit"],
    status: "Active" as const,
  },
  {
    id: "33333333-3333-4333-8333-333333333333",
    name: "Board Reviewer",
    level: "Custom" as const,
    description: "Scoped read-only board pack reviewer",
    usersCount: 0,
    permissions: ["gov_read"],
    status: "Active" as const,
    updatedAt: "2026-10-02T00:00:00.000Z",
  },
];

vi.mock("../app/hooks/useRoleRegistry", () => ({
  useRoleRegistry: () => ({
    roles: rolesFixture,
    addRole: gState.roleAdd,
    updateRole: gState.roleUpdate,
    duplicateRole: gState.roleDuplicate,
    deleteRole: gState.roleDelete,
    isProtectedRole: (id: string) => id === "role_super",
    loading: false,
    error: null,
    refresh: vi.fn(),
  }),
}));

vi.mock("../app/pages/administration/useIntegrationConnectionKpis", () => ({
  useIntegrationConnectionKpis: () => ({
    read: {
      state: "ready",
      records: [
        { id: "smtp-email", status: "Connected" },
        { id: "ms-teams", status: "Disconnected" },
        { id: "ms-calendar", status: "Connected" },
        { id: "google-workspace", status: "Pending Setup" },
        { id: "zoom", status: "Connected" },
        { id: "active-directory", status: "Connected" },
        { id: "document-storage", status: "Connected" },
        { id: "sms-gateway", status: "Error" },
        { id: "audit-siem", status: "Pending Setup" },
        { id: "erp-connector", status: "Disconnected" },
      ],
    },
    kpis: { state: "ready", counts: { total: 10, connected: 5, errors: 1, pendingSetup: 2, disconnected: 2 } },
    refresh: vi.fn(),
    allowed: true,
    accessReady: true,
  }),
}));

import { ManageHeadModal } from "../app/pages/governance/modals/ManageHeadModal";
import { PermissionListPage } from "../app/pages/administration-requests/PermissionListPage";
import { RoleManagementPage } from "../app/pages/administration-requests/RoleManagementPage";
import { IntegrationsPage } from "../app/pages/administration/IntegrationsPage";

const activeUnit = {
  id: "u-board",
  unit_id: "OU-BOARD",
  unit_name: "Audit & Risk Committee",
  unit_type: "Committee",
  status: "Active",
  member_count: "3",
  created_at: "2026-10-01",
} as OrgUnit;

beforeEach(() => {
  vi.clearAllMocks();
  gState.unitHeadItems = [
    {
      id: "head-1",
      unit_id: "u-board",
      user_id: "usr-1",
      assignment_type: "Permanent Head",
      start_date: "2026-01-01",
      status: "active",
    } as UnitHeadAssignment,
  ];
  gState.bmsUsers = [
    {
      id: "usr-1",
      name: "Farhan Rahman",
      display_name: "Farhan Rahman",
      email: "farhan@convay.example",
      employee_id: "EMP-101",
      account_status: "active",
      user_type: "Internal Employee",
    } as BmsUser,
    {
      id: "usr-2",
      name: "Nadia Karim",
      display_name: "Nadia Karim",
      email: "nadia.k@convay.example",
      employee_id: "EMP-102",
      account_status: "active",
      user_type: "Internal Employee",
    } as BmsUser,
  ];
  gState.permDelete.mockResolvedValue(undefined);
  gState.roleDuplicate.mockResolvedValue({ ...rolesFixture[1], id: "role_custom_2", name: "Board Reviewer Copy" });
  gState.roleDelete.mockResolvedValue(undefined);
});

describe("UI closure: Governance leadership, permissions, roles, and integrations", () => {
  it("GV-11 / GV-12 / GV-15: ManageHeadModal enforces type/date validation, aria-pressed, role=alert, and in-flight Back/Escape guard", async () => {
    const { commitUnitHeadMutation } = await import("../app/pages/governance/modals/unitHeadMutation");
    let resolveMutation: () => void = () => {};
    vi.mocked(commitUnitHeadMutation).mockImplementationOnce(
      () => new Promise(resolve => { resolveMutation = () => resolve({} as never); }),
    );
    const onClose = vi.fn();

    render(<ManageHeadModal unit={activeUnit} onClose={onClose} />);
    const dialog = screen.getByRole("dialog", { name: "Leadership Assignments" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");

    // Assign mode: validate Permanent Head guard & endDate < startDate order check
    fireEvent.click(screen.getByRole("button", { name: "Assign" }));
    const permBtn = screen.getByRole("button", { name: "Permanent Head" });
    const actingBtn = screen.getByRole("button", { name: "Acting Head" });
    expect(permBtn.getAttribute("aria-pressed")).toBe("true");
    expect(actingBtn.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: /Nadia Karim/i }));
    fireEvent.change(screen.getByLabelText(/Effective From/i), { target: { value: "2026-05-10" } });
    fireEvent.change(screen.getByLabelText(/End Date/i), { target: { value: "2026-05-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm Assignment" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("earlier than the effective start date");

    // Fix date -> Permanent Head blocked because active head exists
    fireEvent.change(screen.getByLabelText(/End Date/i), { target: { value: "2026-06-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm Assignment" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("already has an active Permanent Head");

    // Switch to Acting Head and verify in-flight lock on Back & Escape
    fireEvent.click(actingBtn);
    expect(actingBtn.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Confirm Assignment" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Back" })).toBeDisabled());
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();

    resolveMutation();
    await waitFor(() => expect(screen.getByText("Active Assignments")).toBeTruthy());

    // End mode: verify End-mode Back button honors disabled while saving
    let resolveEnd: () => void = () => {};
    vi.mocked(commitUnitHeadMutation).mockImplementationOnce(
      () => new Promise(resolve => { resolveEnd = () => resolve({} as never); }),
    );
    fireEvent.click(screen.getByRole("button", { name: /End/i }));
    fireEvent.click(screen.getByRole("button", { name: "End Assignment" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Back" })).toBeDisabled());
    resolveEnd();
    await waitFor(() => expect(screen.getByText("Active Assignments")).toBeTruthy());
  });

  it("PAM-01..05 / PAM-07 / PAM-12 / AC-10 / AC-11: PermissionListPage protects base permissions, checks endpoint conflicts, and deletes custom permissions via SConfirmModal", async () => {
    render(
      <Provider store={store}>
        <MemoryRouter>
          <PermissionListPage />
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.getByRole("heading", { name: "Permission List" })).toBeTruthy();

    // Base permission cannot be deleted in detail drawer
    fireEvent.click(screen.getAllByRole("button", { name: /View/i })[0]);
    const deleteBaseBtn = await screen.findByRole("button", { name: "Delete" });
    expect(deleteBaseBtn).toBeDisabled();
    expect(deleteBaseBtn.getAttribute("title")).toContain("cannot be deleted");

    // Base edits expose only approved display metadata; the protected API
    // handler and lifecycle controls cannot be changed through the editor.
    fireEvent.click(within(deleteBaseBtn.closest("[role='dialog']") as HTMLElement)
      .getByRole("button", { name: "Edit" }));
    const baseEditDialog = await screen.findByRole("dialog", { name: "Edit Permission" });
    expect(within(baseEditDialog).getByLabelText(/API Endpoint/i)).toBeDisabled();
    expect(within(baseEditDialog).getByLabelText(/Method/i)).toBeDisabled();
    expect(within(baseEditDialog).getByLabelText(/API Access Label/i)).toBeDisabled();
    expect(within(baseEditDialog).queryByRole("switch")).toBeNull();
    fireEvent.change(within(baseEditDialog).getByLabelText(/Description/i), { target: { value: "Approved display description" } });
    fireEvent.click(within(baseEditDialog).getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(gState.permUpdateBase).toHaveBeenCalledWith("gov_read", expect.objectContaining({
      description: "Approved display description",
    }), "2026-10-02"));
    expect(gState.permUpdateBase.mock.calls[0]?.[1]).not.toHaveProperty("endpoint");

    // Close drawer, inspect custom permission -> Delete opens SConfirmModal
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(screen.getAllByRole("button", { name: /View/i })[1]);
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    const confirmDialog = await screen.findByRole("dialog", { name: "Delete Permission" });
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(gState.permDelete).toHaveBeenCalledWith("gov_custom_audit", "2026-10-02"));

    // Add modal enforces duplicate endpoint + method conflict (PAM-12)
    fireEvent.click(screen.getByRole("button", { name: "Add Permission" }));
    const addDialog = await screen.findByRole("dialog", { name: "Add New Permission" });
    fireEvent.change(within(addDialog).getByLabelText(/Permission Name/i), { target: { value: "Read Org Tree" } });
    fireEvent.mouseDown(within(addDialog).getByRole("combobox", { name: /Secured Backend Operation/i }));
    fireEvent.click(await screen.findByRole("option", { name: /View Governance Units — GET \/rest\/v1\/gov_units/i }));
    fireEvent.change(within(addDialog).getByLabelText(/Service Name/i), { target: { value: "governance" } });
    fireEvent.click(within(addDialog).getByRole("button", { name: "Add Permission" }));
    expect(await within(addDialog).findByText(/secured operation already has a custom permission mapping/i)).toBeTruthy();
    expect(gState.permAdd).not.toHaveBeenCalled();
  });

  it("RAM-03 / RAM-04 / RAM-06..10 / AC-02..04 / AC-06: RoleManagementPage safeguards Super Admin, displays permission matrix, and supports safe duplication & zero-user deletion", async () => {
    render(
      <Provider store={store}>
        <MemoryRouter>
          <RoleManagementPage />
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.getByRole("heading", { name: "Role Management" })).toBeTruthy();

    // Protected Super Admin role omits mutating drawer actions
    fireEvent.click(screen.getAllByRole("button", { name: /View/i })[0]);
    expect(await screen.findByText("Permissions by Module")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Duplicate Role" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close drawer" }));

    // Custom role with 0 users shows Duplicate Role & Delete
    fireEvent.click(screen.getAllByRole("button", { name: /View/i })[1]);
    fireEvent.click(await screen.findByRole("button", { name: "Duplicate Role" }));
    await waitFor(() => expect(gState.roleDuplicate).toHaveBeenCalledWith(expect.objectContaining({ id: "33333333-3333-4333-8333-333333333333" })));

    fireEvent.click(screen.getAllByRole("button", { name: /View/i })[1]);
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    const deleteDialog = await screen.findByRole("dialog", { name: "Delete Role" });
    fireEvent.click(within(deleteDialog).getByRole("button", { name: "Delete Role" }));
    await waitFor(() => expect(gState.roleDelete).toHaveBeenCalledWith("33333333-3333-4333-8333-333333333333", "2026-10-02T00:00:00.000Z"));
  });

  it("NI-04..13: IntegrationsPage renders all 10 integration catalogue entries and disables unconfigured provider actions", () => {
    render(<IntegrationsPage />);
    const expectedEntries = [
      "SMTP Email Server",
      "Microsoft Teams",
      "Microsoft Outlook Calendar",
      "Google Workspace",
      "Zoom",
      "Active Directory / LDAP",
      "SharePoint / OneDrive",
      "SMS Gateway",
      "SIEM / Audit Log Export",
      "ERP / Core Banking",
    ];
    for (const heading of expectedEntries) {
      expect(screen.getByRole("heading", { name: heading })).toBeTruthy();
    }
    for (const label of ["Configure", "Connect", "Diagnose", "Setup Integration"]) {
      for (const btn of screen.getAllByRole("button", { name: label })) {
        expect(btn).toBeDisabled();
        expect(btn.getAttribute("type")).toBe("button");
      }
    }
  });
});
