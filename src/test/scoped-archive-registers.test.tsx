import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { store } from "../app/store/store";

const state = vi.hoisted(() => ({ permissions: new Set<string>(), epoch: 1, request: vi.fn() }));
vi.mock("../app/services/supabase/convayAccess", async original => ({
  ...await original<typeof import("../app/services/supabase/convayAccess")>(),
  useAccessSnapshot: () => ({ loaded: true }), readAccessSnapshot: () => ({ loaded: true }),
  hasAccess: (p: string) => state.permissions.has(p),
}));
vi.mock("../app/services/supabase/convayAuth", async original => ({
  ...await original<typeof import("../app/services/supabase/convayAuth")>(),
  getAuthSessionEpoch: () => state.epoch, convayAuth: { authenticatedRequest: state.request },
}));
import { ResolutionRegisterPage } from "../app/pages/archive-reports/RegisterPages";
import { archiveRegisterScopes, collectArchiveRegister, REGISTER_DIMENSIONS } from "../app/pages/archive-reports/scopedArchiveRegisters";
import type { RegisterQuery } from "../app/pages/archive-reports/scopedArchiveRegisters";

const a = "11111111-1111-4111-8111-111111111111", b = "22222222-2222-4222-8222-222222222222";
const q: RegisterQuery = { search: "", from: "", to: "", filters: {} };
const result = (extra: Record<string, unknown> = {}) => ({
  kind: "resolutions", tenant_id: a, rows: [{ id: "r1", resolution_title: "Resolution A", source_meeting: "M1", approval_status: "Adopted" }],
  total: 1, fingerprint: "stable", options: Object.fromEntries(REGISTER_DIMENSIONS.resolutions.map(k => [k, k === "source_meeting" ? ["M1"] : []])), ...extra,
});
const response = (data: unknown, ok = true) => ({ ok, json: async () => data });
const body = (init: RequestInit) => JSON.parse(String(init.body));
const mount = () => render(<Provider store={store}><MemoryRouter><ResolutionRegisterPage /></MemoryRouter></Provider>);
const grant = (...p: string[]) => p.forEach(x => state.permissions.add(x));
beforeEach(() => { state.permissions.clear(); state.epoch = 1; state.request.mockReset(); });

describe("scoped archive registers", () => {
  it("requires both archive and source permissions before loading", () => {
    grant("res_view"); mount();
    expect(screen.getByText("Archive register access denied.")).toBeInTheDocument();
    expect(state.request).not.toHaveBeenCalled();
  });
  it("loads and switches workspaces without retaining rows from the previous scope", async () => {
    grant("arc_view", "res_view");
    state.request.mockImplementation(async (path: string, init: RequestInit) => path.endsWith("scopes")
      ? response([{ tenant_id: a, label: "A" }, { tenant_id: b, label: "B" }])
      : response(body(init).p_tenant_id === a ? result() : result({ tenant_id: b, rows: [], total: 0 })));
    mount();
    const workspace = await screen.findByLabelText("Archive workspace");
    await userEvent.selectOptions(workspace, a);
    expect((await screen.findAllByText("Resolution A")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Print" })).toBeNull();
    await userEvent.selectOptions(workspace, b);
    await waitFor(() => expect(screen.queryAllByText("Resolution A")).toHaveLength(0));
  });
  it("rechecks the server for print and prints the authorized result", async () => {
    grant("arc_view", "res_view", "rep_print");
    state.request.mockImplementation(async (path: string) => path.endsWith("scopes")
      ? response([{ tenant_id: a, label: "A" }]) : response(result()));
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    mount(); await userEvent.click(await screen.findByRole("button", { name: "Print" }));
    await waitFor(() => expect(print).toHaveBeenCalled());
    expect(state.request.mock.calls.some(([, init]) => init?.body && body(init).p_purpose === "print")).toBe(true);
    expect(document.querySelector("#convay-analytics-print")).toHaveTextContent("Resolution A");
    fireEvent(window, new Event("afterprint")); print.mockRestore();
  });
  it("rejects mismatched scope, changing pagination and invalid dimensions", async () => {
    state.request.mockResolvedValueOnce(response([{ tenant_id: a, label: "A" }, { tenant_id: a, label: "A" }]));
    await expect(archiveRegisterScopes("resolutions")).rejects.toThrow("Invalid archive workspace");
    state.request.mockResolvedValueOnce(response(result({ tenant_id: b })));
    await expect(collectArchiveRegister("resolutions", a, q, "read", () => true)).rejects.toThrow("Invalid or oversized");
    state.request.mockResolvedValueOnce(response(result({ total: 2 })))
      .mockResolvedValueOnce(response(result({ total: 2, fingerprint: "changed", rows: [{ id: "r2" }] })));
    await expect(collectArchiveRegister("resolutions", a, q, "read", () => true)).rejects.toThrow("changed while loading");
    await expect(collectArchiveRegister("attendance", a, { ...q, from: "2026-12-01" }, "read", () => true)).rejects.toThrow("Invalid");
  });
  it("cancels output if permissions or the session change", async () => {
    let current = true;
    state.request.mockImplementation(async () => { current = false; return response(result()); });
    await expect(collectArchiveRegister("resolutions", a, q, "export", () => current)).rejects.toThrow("changed");
    expect(body(state.request.mock.calls[0][1])).toMatchObject({ p_kind: "resolutions", p_tenant_id: a, p_purpose: "export" });
  });
});
