import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { OrgUnit } from "../app/data/boardMeetingData";
import { OrgTreeNode } from "../app/pages/governance/components/OrgTreeNode";
import {
  AgendaProgressPanel,
  MyTasksOverviewSection,
  RecentUpdatesPanel,
} from "../app/pages/dashboard/components/DashboardCompactPanels";
import {
  ScopedArchiveRegisterFrame,
  type ScopedArchiveRegisterState,
} from "../app/pages/archive-reports/ScopedArchiveRegisterFrame";

const parentUnit = {
  id: "u-1",
  unit_id: "OU-001",
  unit_name: "Board Office",
  unit_type: "Board",
  status: "Active",
  member_count: "0",
  created_at: "2026-11-01",
} as OrgUnit;

const childUnit = {
  id: "u-2",
  unit_id: "OU-002",
  unit_name: "Audit Wing",
  unit_type: "Department",
  parent_unit_id: "u-1",
  status: "Active",
  member_count: "0",
  created_at: "2026-11-01",
} as OrgUnit;

describe("UI closure accessibility and keyboard regressions", () => {
  it("OrgTreeNode supports treeitem keyboard selection/expand/collapse, explicit button types, and Escape menu dismissal", () => {
    const onToggle = vi.fn();
    const onSelect = vi.fn();
    const onDeactivate = vi.fn();

    const { rerender } = render(
      <div role="tree">
        <OrgTreeNode
          unit={parentUnit}
          allUnits={[parentUnit, childUnit]}
          users={[]}
          depth={0}
          expanded={new Set()}
          onToggle={onToggle}
          onSelect={onSelect}
          onAddChild={vi.fn()}
          onEdit={vi.fn()}
          onActivate={vi.fn()}
          onDeactivate={onDeactivate}
          onAssignUser={vi.fn()}
          onManageHead={vi.fn()}
          onMove={vi.fn()}
        />
      </div>,
    );

    const treeitem = screen.getByRole("treeitem");
    expect(treeitem.getAttribute("tabindex")).toBe("0");
    expect(treeitem.getAttribute("aria-expanded")).toBe("false");

    fireEvent.keyDown(treeitem, { key: "Enter" });
    fireEvent.keyDown(treeitem, { key: " " });
    expect(onSelect).toHaveBeenCalledTimes(2);

    fireEvent.keyDown(treeitem, { key: "ArrowRight" });
    expect(onToggle).toHaveBeenCalledWith("u-1");

    rerender(
      <div role="tree">
        <OrgTreeNode
          unit={parentUnit}
          allUnits={[parentUnit, childUnit]}
          users={[]}
          depth={0}
          expanded={new Set(["u-1"])}
          onToggle={onToggle}
          onSelect={onSelect}
          onAddChild={vi.fn()}
          onEdit={vi.fn()}
          onActivate={vi.fn()}
          onDeactivate={onDeactivate}
          onAssignUser={vi.fn()}
          onManageHead={vi.fn()}
          onMove={vi.fn()}
        />
      </div>,
    );

    const expandedParent = screen.getAllByRole("treeitem")[0];
    expect(expandedParent.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(expandedParent, { key: "ArrowLeft" });
    expect(onToggle).toHaveBeenCalledTimes(2);

    const moreBtn = screen.getByRole("button", { name: "More actions for Board Office" });
    expect(moreBtn.getAttribute("type")).toBe("button");
    expect(moreBtn.getAttribute("aria-haspopup")).toBe("menu");
    expect(moreBtn.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(moreBtn);
    expect(moreBtn.getAttribute("aria-expanded")).toBe("true");
    const menu = screen.getByRole("menu", { name: "Actions for Board Office" });
    const deactivateItem = screen.getByRole("menuitem", { name: "Deactivate" });
    expect(deactivateItem.getAttribute("type")).toBe("button");

    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu", { name: "Actions for Board Office" })).toBeNull();
  });

  it("DashboardCompactPanels activates all three role=button lists with Space as well as Enter", () => {
    const navigate = vi.fn();
    const onTaskAction = vi.fn();

    render(
      <>
        <MyTasksOverviewSection
          tasks={[{ id: "t-1", title: "Approve minutes", context: "Board", dueLabel: "Today", type: "minutes", action: "open", isOverdue: false }]}
          navigate={navigate}
          onTaskAction={onTaskAction}
        />
        <AgendaProgressPanel
          meetings={[{ id: "m-1", meeting_id: "MTG-1", meeting_title: "Q4 Board Progress", approval_status: "Scheduled" } as never]}
          agendas={[{ id: "a-1", meeting_id: "MTG-1", approval_status: "Approved" } as never]}
          navigate={navigate}
        />
        <RecentUpdatesPanel
          updates={[{ id: "u-1", text: "Minutes archived", sub: "Q4 Board", time: new Date().toISOString(), dot: "success" }]}
          navigate={navigate}
        />
      </>,
    );

    const taskRow = screen.getByText("Approve minutes").closest('[role="button"]')!;
    fireEvent.keyDown(taskRow, { key: " " });
    expect(onTaskAction).toHaveBeenCalledTimes(1);

    const agendaRow = screen.getByText("Q4 Board Progress").closest('[role="button"]')!;
    fireEvent.keyDown(agendaRow, { key: " " });
    expect(navigate).toHaveBeenCalledWith("/agenda-documents/agenda-management");

    const updateRow = screen.getByText("Minutes archived").closest('[role="button"]')!;
    fireEvent.keyDown(updateRow, { key: " " });
    expect(navigate).toHaveBeenCalledWith("/archive-reports/meeting-archive");
  });

  it("ScopedArchiveRegisterFrame Retry button uses explicit type=button and invokes refresh", () => {
    const refresh = vi.fn();
    const state = {
      accessLoaded: true,
      permitted: true,
      scopes: null,
      scopeError: "Unable to load scopes",
      refresh,
      selected: "",
      select: vi.fn(),
      chosen: null,
      valid: true,
      busy: false,
      printing: null,
      canPrint: false,
      canExport: false,
      closePrint: vi.fn(),
    } as unknown as ScopedArchiveRegisterState;

    render(
      <ScopedArchiveRegisterFrame state={state}>
        <div />
      </ScopedArchiveRegisterFrame>,
    );

    const retry = screen.getByRole("button", { name: "Retry" });
    expect(retry.getAttribute("type")).toBe("button");
    fireEvent.click(retry);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
