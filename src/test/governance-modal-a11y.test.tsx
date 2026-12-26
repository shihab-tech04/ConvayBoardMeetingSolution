import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OrgUnit } from "../app/data/boardMeetingData";

const state = vi.hoisted(() => ({
  request: vi.fn(),
  registry: vi.fn(),
  close: vi.fn(),
  success: vi.fn(),
}));

vi.mock("../app/services/supabase/convayAuth", () => ({
  convayAuth: {
    authenticatedRequest: state.request,
    registry: state.registry,
  },
}));

vi.mock("../app/data/bmsUsers", () => ({
  useBmsUserRegistry: () => ({ items: [], loading: false, error: null, refresh: vi.fn() }),
}));

import { MoveUnitModal } from "../app/pages/governance/modals/MoveUnitModal";
import { UnitDetailDrawer } from "../app/pages/governance/components/UnitDetailDrawer";

const rootUnit = {
  id: "u-root",
  unit_id: "OU-001",
  unit_name: "Head Office",
  unit_type: "Board",
  status: "Active",
  member_count: "0",
  created_at: "2026-11-01",
} as OrgUnit;

const altDivision = {
  id: "u-div-2",
  unit_id: "OU-002",
  unit_name: "Operations Division",
  unit_type: "Division",
  parent_unit_id: "u-root",
  status: "Active",
  member_count: "0",
  created_at: "2026-11-01",
} as OrgUnit;

const deptUnit = {
  id: "u-dept-1",
  unit_id: "OU-003",
  unit_name: "Risk Dept",
  unit_type: "Department",
  parent_unit_id: "u-root",
  status: "Active",
  member_count: "0",
  created_at: "2026-11-01",
} as OrgUnit;

beforeEach(() => {
  state.request.mockReset();
  state.registry.mockReset().mockResolvedValue({ records: [] });
  state.close.mockReset();
  state.success.mockReset();
});

describe("Governance modal and drawer accessibility + in-flight guards", () => {
  it("MoveUnitModal exposes dialog semantics, supports idle Escape, and blocks close while moving", async () => {
    let resolveMove: (v: { json: () => Promise<unknown> }) => void = () => {};
    let sentRequestId = "";
    state.request.mockImplementation((_path: string, init?: { body?: string }) => {
      const parsed = init?.body ? JSON.parse(init.body) as { p_request_id?: string } : {};
      sentRequestId = parsed.p_request_id ?? "";
      return new Promise(resolve => { resolveMove = resolve; });
    });
    state.registry.mockResolvedValue({
      records: [{ payload: { ...deptUnit, parent_unit_id: "u-div-2" }, revision: 2 }],
    });

    render(
      <MoveUnitModal
        unit={deptUnit}
        allUnits={[rootUnit, altDivision, deptUnit]}
        onClose={state.close}
        onSuccess={state.success}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "Move Unit" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(state.close).toHaveBeenCalledTimes(1);

    state.close.mockReset();
    fireEvent.click(screen.getByText("Operations Division"));
    fireEvent.click(screen.getByRole("button", { name: /Continue/i }));
    fireEvent.change(screen.getByLabelText(/Reason/i), { target: { value: "Reorg 2026" } });
    fireEvent.click(screen.getByRole("button", { name: /^Review$/i }));
    fireEvent.click(screen.getByRole("button", { name: /Confirm Move/i }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Close modal" })).toBeDisabled());
    fireEvent.keyDown(window, { key: "Escape" });
    expect(state.close).not.toHaveBeenCalled();

    resolveMove({
      json: async () => ({
        unit_id: "u-dept-1",
        previous_parent_id: "u-root",
        new_parent_id: "u-div-2",
        request_id: sentRequestId,
        revision: 2,
        audit_event_id: "aud-1",
        history_record_id: "hist-1",
      }),
    });
    await waitFor(() => expect(state.close).toHaveBeenCalledTimes(1));
  });

  it("UnitDetailDrawer exposes dialog semantics, Escape dismissal, and explicit button types", () => {
    render(
      <UnitDetailDrawer
        unit={deptUnit}
        allUnits={[rootUnit, altDivision, deptUnit]}
        users={[]}
        auditItems={[]}
        onClose={state.close}
        onEdit={vi.fn()}
        onAddChild={vi.fn()}
        onActivate={vi.fn()}
        onDeactivate={vi.fn()}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "Risk Dept" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(screen.getByRole("button", { name: "Close drawer" }).getAttribute("type")).toBe("button");
    expect(screen.getByRole("button", { name: "Overview" }).getAttribute("type")).toBe("button");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(state.close).toHaveBeenCalledTimes(1);
  });
});
