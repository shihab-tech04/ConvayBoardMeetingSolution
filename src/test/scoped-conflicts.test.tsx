import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import { Provider } from "react-redux";
import { store } from "../app/store/store";

const state = vi.hoisted(() => ({ permissions: new Set<string>(), request: vi.fn() }));
vi.mock("../app/services/supabase/convayAccess", async original => ({
  ...await original<typeof import("../app/services/supabase/convayAccess")>(),
  useAccessSnapshot: () => ({ loaded: true }), readAccessSnapshot: () => ({ loaded: true }),
  hasAccess: (p: string) => state.permissions.has(p),
}));
vi.mock("../app/services/supabase/convayAuth", async original => ({
  ...await original<typeof import("../app/services/supabase/convayAuth")>(),
  convayAuth: { authenticatedRequest: state.request },
}));
import { ScopedConflictRegisterPage } from "../app/pages/archive-reports/ScopedConflictRegisterPage";
import { collectConflicts, conflictScopes, type ConflictQuery } from "../app/pages/archive-reports/scopedConflicts";

const a = "11111111-1111-4111-8111-111111111111", b = "22222222-2222-4222-8222-222222222222";
const query: ConflictQuery = { search: "", from: "", to: "", filters: {} };
const row = { id: "c1", conflict_id: "C1", declared_by: "Member A", meeting_id: "M1", review_status: "Confirmed" };
const result = (extra: Record<string, unknown> = {}) => ({ tenant_id: a, rows: [row], total: 1, fingerprint: "stable",
  options: { meeting_id: ["M1"], conflict_type: [], action_taken: [], review_status: ["Confirmed"] },
  metrics: { pending: 0, confirmed: 1, dismissed: 0 }, ...extra });
const response = (data: unknown, ok = true) => ({ ok, json: async () => data });
const mount = () => render(<Provider store={store}><MemoryRouter><ScopedConflictRegisterPage /></MemoryRouter></Provider>);
const body = (init: RequestInit) => JSON.parse(String(init.body));
beforeEach(() => { state.permissions.clear(); state.request.mockReset(); });

describe("scoped conflict register", () => {
  it("requires both existing permissions before reading", () => {
    state.permissions.add("arc_view"); mount();
    expect(screen.getByText("Conflict register access denied.")).toBeInTheDocument();
    expect(state.request).not.toHaveBeenCalled();
  });
  it("loads the selected workspace and sends server search", async () => {
    state.permissions.add("arc_view"); state.permissions.add("mtg_view");
    state.request.mockImplementation(async (path: string, init: RequestInit) => path.endsWith("convay_conflict_scopes")
      ? response([{ tenant_id: a, label: "A" }, { tenant_id: b, label: "B" }])
      : response(body(init).p_tenant_id === a ? result() : result({ tenant_id: b, rows: [], total: 0 })));
    mount();
    const select = await screen.findByLabelText("Conflict workspace");
    await userEvent.selectOptions(select, a);
    expect((await screen.findAllByText("Member A")).length).toBeGreaterThan(0);
    fireEvent.change(screen.getByPlaceholderText("Search conflict declarations"), { target: { value: "M1" } });
    await waitFor(() => expect(state.request.mock.calls.some(([, init]) => init?.body && body(init).p_search === "M1")).toBe(true));
    expect(screen.queryByRole("button", { name: "Print" })).not.toBeInTheDocument();
    await userEvent.selectOptions(select, b);
    await waitFor(() => expect(screen.queryAllByText("Member A")).toHaveLength(0));
  });
  it("rejects invalid workspaces, mismatched scope and changed pages", async () => {
    state.request.mockResolvedValue(response([{ tenant_id: a, label: "A" }, { tenant_id: a, label: "A" }]));
    await expect(conflictScopes()).rejects.toThrow("Invalid conflict workspace");
    state.request.mockResolvedValue(response(result({ tenant_id: b })));
    await expect(collectConflicts(a, query, "read", () => true)).rejects.toThrow("Invalid or oversized");
    state.request.mockResolvedValueOnce(response(result({ total: 2 })))
      .mockResolvedValueOnce(response(result({ total: 2, fingerprint: "changed", rows: [{ ...row, id: "c2" }] })));
    await expect(collectConflicts(a, query, "read", () => true)).rejects.toThrow("changed while loading");
  });
  it("rechecks permissions during pagination and passes export purpose", async () => {
    let current = true;
    state.request.mockImplementation(async () => { current = false; return response(result()); });
    await expect(collectConflicts(a, { ...query, filters: { review_status: "Confirmed" } }, "export", () => current)).rejects.toThrow("changed");
    expect(body(state.request.mock.calls[0][1])).toMatchObject({ p_purpose: "export", p_tenant_id: a, p_filters: { review_status: "Confirmed" } });
  });
  it("prints a freshly authorized scoped report", async () => {
    for (const p of ["arc_view", "mtg_view", "rep_print"]) state.permissions.add(p);
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    state.request.mockImplementation(async (path: string) => path.endsWith("convay_conflict_scopes")
      ? response([{ tenant_id: a, label: "A" }]) : response(result()));
    mount(); await userEvent.click(await screen.findByRole("button", { name: "Print" }));
    await waitFor(() => expect(print).toHaveBeenCalled());
    expect(document.querySelector("#convay-analytics-print")).toHaveTextContent("Member A");
    expect(state.request.mock.calls.some(([, init]) => init?.body && body(init).p_purpose === "print")).toBe(true);
    fireEvent(window, new Event("afterprint"));
    await waitFor(() => expect(document.querySelector("#convay-analytics-print")).toBeNull());
    print.mockRestore();
  });
});
