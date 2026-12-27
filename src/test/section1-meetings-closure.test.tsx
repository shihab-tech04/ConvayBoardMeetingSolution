import React from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { resolveMeetingActions } from "../app/actions/resolvers/meetingActions";
import type { ActionContext } from "../app/actions/types";
import { GeneratedTablePage } from "../app/components/pages/GeneratedTablePage";
import type { PageCfg, TableRow } from "../app/pages/modulePageUtils";

const state = vi.hoisted(() => ({
  access: {
    loaded: true,
    error: null,
    is_super_admin: false,
    effective_permissions: ["mtg_approve", "mtg_create", "mtg_update"],
    user_role_ids: [],
    roles: [],
    permissions: [],
    user_assignments: [],
  },
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock("sonner", () => ({ toast: state.toast }));
vi.mock("../app/services/supabase/convayAccess", () => ({
  useAccessSnapshot: () => state.access,
  readAccessSnapshot: () => state.access,
  hasAccess: (permission: string, access = state.access) => Boolean(
    access.loaded && (access.is_super_admin || access.effective_permissions.includes(permission)),
  ),
}));
vi.mock("../app/components/tables", () => ({
  UnifiedDataTable: ({ rows, onViewRow }: { rows: TableRow[]; onViewRow: (row: TableRow) => void }) => (
    <div>
      {rows.map((row) => (
        <button key={String(row.id)} type="button" onClick={() => onViewRow(row)}>
          {`Open ${String(row.id)}`}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("../app/components/drawers/DynamicDetailsDrawer", () => ({
  DynamicDetailsDrawer: ({
    open,
    rowData,
    extraFooterActions,
  }: {
    open: boolean;
    rowData: TableRow | null;
    extraFooterActions?: React.ReactNode;
  }) =>
    open && rowData ? (
      <section data-testid="details-drawer">
        <p data-testid="drawer-status">{String(rowData.approval_status ?? rowData.status ?? "")}</p>
        {extraFooterActions}
      </section>
    ) : null,
}));
vi.mock("../app/components/modals/AppModal", () => ({
  AppModal: ({ open, title, children, footer }: {
    open: boolean;
    title: string;
    children?: React.ReactNode;
    footer?: React.ReactNode;
  }) =>
    open ? (
      <section role="dialog" aria-label={title}>
        <h2>{title}</h2>
        {children}
        {footer}
      </section>
    ) : null,
}));
vi.mock("../app/components/buttons/SecondaryButton", () => ({
  SecondaryButton: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type="button" {...props}>{children}</button>
  ),
}));
vi.mock("../app/components/forms/AppTextArea", () => ({
  AppTextArea: ({ id, label, value, onChange }: {
    id: string;
    label: string;
    value: string;
    onChange: (value: string) => void;
  }) => (
    <label htmlFor={id}>
      {label}
      <textarea id={id} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  ),
}));
vi.mock("../app/components/cards/CollapsibleKpiSection", () => ({ CollapsibleKpiSection: () => null }));
vi.mock("../app/components/modals/SConfirmModal", () => ({ SConfirmModal: () => null }));
vi.mock("../app/components/buttons/Button", () => ({ Button: () => null }));
vi.mock("../app/components/buttons/PrimaryButton", () => ({ PrimaryButton: () => null }));

beforeEach(() => {
  state.toast.success.mockReset();
  state.toast.error.mockReset();
  state.toast.info.mockReset();
});

describe("Section 1 meetings closure", () => {
  it("exposes Resubmit for Approval on Revision Requested meetings for meeting leadership only", () => {
    const base = (role: "organizer" | "viewer"): ActionContext => ({
      entity: "meeting",
      record: {
        id: "MTG-REV-1",
        meeting_id: "MTG-REV-1",
        approval_status: "Revision Requested",
      },
      currentUser: { id: "u-1", name: "Organizer" },
      userRole: "User",
      meetingRoles: [role],
      permissions: ["mtg_view", "mtg_update"],
      now: new Date("2026-12-10T09:55:00Z"),
    });

    const organizerActions = resolveMeetingActions(base("organizer")).filter((a) => a.visible);
    expect(organizerActions.map((a) => a.id)).toContain("submit_for_approval");
    expect(organizerActions.find((a) => a.id === "submit_for_approval")?.label).toBe("Resubmit for Approval");

    const viewerActions = resolveMeetingActions(base("viewer")).filter((a) => a.visible);
    expect(viewerActions.map((a) => a.id)).not.toContain("submit_for_approval");
  });

  it("keeps Pending Approval status intact when multi-step approval returns step_advanced", async () => {
    const onApproveRecord = vi.fn().mockResolvedValue("step_advanced");
    const cfg: PageCfg = {
      title: "Meetings",
      desc: "Multi-step approval",
      cols: [],
      filters: [],
      actions: [],
      drawerActions: [{ id: "approve", label: "Approve Record", icon: () => null }],
      rows: [{ id: "MTG-MULTI-1", status: "Pending Approval", approval_status: "Pending Approval" }],
      approvalPermission: "mtg_approve",
      approvalStatusField: "status",
      onApproveRecord,
    };

    render(
      <MemoryRouter>
        <GeneratedTablePage cfg={cfg} />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open MTG-MULTI-1" }));
    fireEvent.click(screen.getByRole("button", { name: "Approve Record" }));
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Approve Record" })).not.toBeInTheDocument());
    expect(state.toast.success).toHaveBeenCalledWith("Approval step recorded. Pending remaining reviewer steps.");
    expect(state.toast.error).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Open MTG-MULTI-1" }));
    expect(screen.getByTestId("drawer-status")).toHaveTextContent("Pending Approval");
  });

  it("delegates create_next_meeting to cfg.onCreateNextMeeting when supplied", () => {
    const onCreateNextMeeting = vi.fn();
    const row = { id: "MTG-DONE-1", status: "Completed", approval_status: "Completed" };
    const cfg: PageCfg = {
      title: "Meetings",
      desc: "Next meeting delegation",
      cols: [],
      filters: [],
      actions: [],
      drawerActions: [{ id: "create_next_meeting", label: "Create Next Meeting", icon: () => null }],
      rows: [row],
      onCreateNextMeeting,
    };

    render(
      <MemoryRouter>
        <GeneratedTablePage cfg={cfg} />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open MTG-DONE-1" }));
    fireEvent.click(screen.getByRole("button", { name: "Create Next Meeting" }));
    expect(onCreateNextMeeting).toHaveBeenCalledWith(expect.objectContaining({ id: "MTG-DONE-1" }));
  });
});
