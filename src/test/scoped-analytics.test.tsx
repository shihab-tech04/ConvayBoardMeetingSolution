import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import { Provider } from "react-redux";
import { store } from "../app/store/store";

const state = vi.hoisted(() => ({ permissions: new Set<string>(), request: vi.fn() }));
vi.mock("../app/services/supabase/convayAccess", async (original) => ({
  ...await original<typeof import("../app/services/supabase/convayAccess")>(),
  useAccessSnapshot: () => ({ loaded: true }),
  readAccessSnapshot: () => ({ loaded: true }),
  hasAccess: (p: string) => state.permissions.has(p),
}));
vi.mock("../app/services/supabase/convayAuth", async (original) => ({
  ...await original<typeof import("../app/services/supabase/convayAuth")>(),
  convayAuth: { authenticatedRequest: state.request },
}));

import { ScopedAnalyticsPage } from "../app/pages/archive-reports/ScopedAnalyticsPage";
import { collectScopedReport, listReportScopes, type ReportQuery } from "../app/pages/archive-reports/scopedAnalytics";
import { reportCsv } from "../app/pages/archive-reports/analyticsOutput";
import { ANALYTICS_PRESENTATION } from "../app/pages/archive-reports/analyticsPresentation";

const tenantA = "11111111-1111-4111-8111-111111111111";
const tenantB = "22222222-2222-4222-8222-222222222222";
const query: ReportQuery = { search: "", from: "", to: "", body: "", dimensions: {}, today: "2026-12-21" };
const row = { id: "m1", meeting_id: "M1", meeting_title: "Board meeting", committee: "Board", approval_status: "Completed" };
const metrics = { completed: 1, scheduled: 0, cancelled: 0, quorum_met: 0, active: 0, implemented: 0, in_person: 0,
  virtual: 1, participants: 2, unknown_participation: 0, meetings_held: 0, resolutions_passed: 0, actions: 0, overdue: 0 };
const response = (body: unknown, ok = true) => ({ ok, json: async () => body });
const result = (extra: Record<string, unknown> = {}) => ({ report: "meeting_performance", tenant_id: tenantA,
  rows: [row], total: 1, fingerprint: "stable", metrics,
  options: { bodies: ["Board"], statuses: ["Completed"], dimensions: { committee: ["Board"], meeting_type: [], meeting_year: [], approval_status: ["Completed"] } },
  ...extra });
const mount = () => render(<Provider store={store}><MemoryRouter><ScopedAnalyticsPage report="meeting_performance" /></MemoryRouter></Provider>);
const body = (init: RequestInit) => JSON.parse(String(init.body));
beforeEach(() => { state.permissions.clear(); state.request.mockReset(); });

describe("scoped analytics", () => {
  it("denies unauthorized viewers without requesting workspaces or data", () => {
    mount();
    expect(screen.getByText("Report access denied.")).toBeInTheDocument();
    expect(state.request).not.toHaveBeenCalled();
  });
  it("selects only an authorized workspace and searches the server", async () => {
    state.permissions.add("rep_meeting");
    state.request.mockImplementation(async (path: string, init: RequestInit) => {
      if (path.endsWith("convay_report_scopes")) return response([{ tenant_id: tenantA, label: "A" }, { tenant_id: tenantB, label: "B" }]);
      const b = body(init);
      return response(result({ tenant_id: b.p_tenant_id, rows: b.p_tenant_id === tenantA ? [row] : [], total: b.p_tenant_id === tenantA ? 1 : 0 }));
    });
    mount();
    const select = await screen.findByLabelText("Report workspace");
    expect(state.request).toHaveBeenCalledTimes(1);
    await userEvent.selectOptions(select, tenantA);
    expect((await screen.findAllByText("Board meeting")).length).toBeGreaterThan(0);
    const search = screen.getByPlaceholderText(/search/i);
    fireEvent.change(search, { target: { value: "older" } });
    await waitFor(() => expect(state.request.mock.calls.some(([, init]) => init?.body && body(init).p_search === "older")).toBe(true));
    expect(screen.queryByRole("button", { name: "Export" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Print" })).not.toBeInTheDocument();
    await userEvent.selectOptions(select, tenantB);
    await waitFor(() => expect(screen.queryAllByText("Board meeting")).toHaveLength(0));
  });
  it("rejects mismatched scope, duplicate workspaces and malformed metrics", async () => {
    state.request.mockResolvedValue(response([{ tenant_id: tenantA, label: "A" }, { tenant_id: tenantA, label: "B" }]));
    await expect(listReportScopes("meeting_performance")).rejects.toThrow("Invalid report workspace");
    state.request.mockResolvedValue(response(result({ tenant_id: tenantB })));
    await expect(collectScopedReport("meeting_performance", tenantA, query, "read", () => true)).rejects.toThrow("Invalid or oversized");
    state.request.mockResolvedValue(response(result({ metrics: {} })));
    await expect(collectScopedReport("meeting_performance", tenantA, query, "read", () => true)).rejects.toThrow("Invalid or oversized");
  });
  it("collects all pages and rejects changed or duplicate records", async () => {
    state.request.mockResolvedValueOnce(response(result({ total: 2 })))
      .mockResolvedValueOnce(response(result({ total: 2, rows: [{ ...row, id: "m2" }] })));
    const data = await collectScopedReport("meeting_performance", tenantA, { ...query, body: "Board", dimensions: { mode: "Virtual" } }, "export", () => true);
    expect(data.rows.map(r => r.id)).toEqual(["m1", "m2"]);
    expect(body(state.request.mock.calls[1][1])).toMatchObject({ p_tenant_id: tenantA, p_purpose: "export", p_offset: 1,
      p_body: "Board", p_filters: { mode: "Virtual" }, p_today: "2026-12-21" });
    state.request.mockResolvedValueOnce(response(result({ total: 2 })))
      .mockResolvedValueOnce(response(result({ total: 2, fingerprint: "changed", rows: [{ ...row, id: "m2" }] })));
    await expect(collectScopedReport("meeting_performance", tenantA, query, "read", () => true)).rejects.toThrow("Report changed");
    state.request.mockResolvedValueOnce(response(result({ total: 2 }))).mockResolvedValueOnce(response(result({ total: 2 })));
    await expect(collectScopedReport("meeting_performance", tenantA, query, "read", () => true)).rejects.toThrow("pagination changed");
  });
  it("stops reading after access or filters change", async () => {
    let current = true;
    state.request.mockImplementation(async () => { current = false; return response(result()); });
    await expect(collectScopedReport("meeting_performance", tenantA, query, "read", () => current)).rejects.toThrow("changed");
  });
  it("checks the print grant again and prints only scoped columns", async () => {
    state.permissions.add("rep_meeting"); state.permissions.add("rep_print");
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    state.request.mockImplementation(async (path: string) => path.endsWith("convay_report_scopes")
      ? response([{ tenant_id: tenantA, label: "A" }]) : response(result()));
    mount();
    await userEvent.click(await screen.findByRole("button", { name: "Print" }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    expect(state.request.mock.calls.some(([, init]) => init?.body && body(init).p_purpose === "print")).toBe(true);
    const portal = document.querySelector("#convay-analytics-print");
    expect(portal).toHaveTextContent("Board meeting");
    expect(portal).not.toHaveTextContent("secret");
    fireEvent(window, new Event("afterprint"));
    await waitFor(() => expect(document.querySelector("#convay-analytics-print")).toBeNull());
    print.mockRestore();
  });
  it("prevents spreadsheet formula execution and exports only visible columns", () => {
    const csv = reportCsv(ANALYTICS_PRESENTATION.meeting_performance.cols,
      [{ ...row, meeting_title: '=HYPERLINK("bad")', secret: "never export" }]);
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).not.toContain("never export");
  });
});
