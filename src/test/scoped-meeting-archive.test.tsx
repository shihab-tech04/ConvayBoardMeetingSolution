import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
import { MeetingArchivePage } from "../app/pages/archive-reports/MeetingArchivePage";
import { collectMeetingArchive, meetingArchiveScopes } from "../app/pages/archive-reports/scopedMeetingArchive";
const a = "11111111-1111-4111-8111-111111111111", b = "22222222-2222-4222-8222-222222222222";
const q = { search: "", from: "", to: "", filters: {} };
const result = (extra: Record<string, unknown> = {}) => ({
  tenant_id: a, rows: [
    { id: "m1", meeting_id: "M1", meeting_title: "Meeting A", approval_status: "Archived" },
    { id: "m2", meeting_id: "M2", meeting_title: "Meeting B", approval_status: "Awaiting Minutes" },
  ], total: 2, fingerprint: "stable", options: { meeting_type: [], committee: [], meeting_year: [] },
  metrics: { awaiting: 1, completed: 0, minutes_approved: 0 }, ...extra,
});
const response = (data: unknown, ok = true) => ({ ok, json: async () => data });
const body = (init: RequestInit) => JSON.parse(String(init.body));
const mount = () => render(<Provider store={store}><MemoryRouter><MeetingArchivePage /></MemoryRouter></Provider>);
const grant = (...p: string[]) => p.forEach(x => state.permissions.add(x));
beforeEach(() => { state.permissions.clear(); state.epoch = 1; state.request.mockReset(); });
describe("scoped meeting archive", () => {
  it("requires archive and meeting access", () => {
    grant("arc_view"); mount(); expect(screen.getByText("Meeting archive access denied.")).toBeInTheDocument();
    expect(state.request).not.toHaveBeenCalled();
  });
  it("switches workspaces without retaining the previous rows", async () => {
    grant("arc_view", "mtg_view");
    state.request.mockImplementation(async (path: string, init: RequestInit) => path.endsWith("scopes")
      ? response([{ tenant_id: a, label: "A" }, { tenant_id: b, label: "B" }])
      : response(body(init).p_tenant_id === a ? result() : result({ tenant_id: b, rows: [], total: 0 })));
    mount(); const scope = await screen.findByLabelText("Meeting archive workspace");
    await userEvent.selectOptions(scope, a);
    expect((await screen.findAllByText("Meeting A")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Print" })).toBeNull();
    await userEvent.selectOptions(scope, b);
    await waitFor(() => expect(screen.queryAllByText("Meeting A")).toHaveLength(0));
  });
  it("rechecks output permission and prints only the selected status", async () => {
    grant("arc_view", "mtg_view", "rep_print");
    state.request.mockImplementation(async (path: string) => path.endsWith("scopes")
      ? response([{ tenant_id: a, label: "A" }]) : response(result()));
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    mount(); await screen.findAllByText("Meeting A");
    const tab = screen.getByRole("tab", { name: /Awaiting Minutes/ });
    await userEvent.click(tab);
    await userEvent.click(await screen.findByRole("button", { name: "Print" }));
    await waitFor(() => expect(print).toHaveBeenCalled());
    expect(state.request.mock.calls.some(([, init]) => init?.body && body(init).p_purpose === "print")).toBe(true);
    const printed = document.querySelector("#convay-analytics-print");
    expect(printed).toHaveTextContent("Meeting B"); expect(within(printed as HTMLElement).queryByText("Meeting A")).toBeNull();
    fireEvent(window, new Event("afterprint")); print.mockRestore();
  });
  it("rejects mismatched workspaces, changing pages and revoked requests", async () => {
    state.request.mockResolvedValueOnce(response([{ tenant_id: a, label: "A" }, { tenant_id: a, label: "A" }]));
    await expect(meetingArchiveScopes()).rejects.toThrow("Invalid meeting archive workspace");
    state.request.mockResolvedValueOnce(response(result({ tenant_id: b })));
    await expect(collectMeetingArchive(a, q, "read", () => true)).rejects.toThrow("Invalid or oversized");
    state.request.mockResolvedValueOnce(response(result({ rows: [{ id: "m1" }] })))
      .mockResolvedValueOnce(response(result({ fingerprint: "changed", rows: [{ id: "m2" }] })));
    await expect(collectMeetingArchive(a, q, "read", () => true)).rejects.toThrow("changed while loading");
    let current = true;
    state.request.mockImplementationOnce(async () => { current = false; return response(result()); });
    await expect(collectMeetingArchive(a, q, "export", () => current)).rejects.toThrow("changed");
  });
});
