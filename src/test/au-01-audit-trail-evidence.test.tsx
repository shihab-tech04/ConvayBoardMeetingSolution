import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import { Provider } from "react-redux";
import { store } from "../app/store/store";

const state = vi.hoisted(() => ({
  loaded: true, allowed: false, reports: false, request: vi.fn(),
}));
vi.mock("../app/services/supabase/convayAccess", async (importOriginal) => ({
  ...await importOriginal<typeof import("../app/services/supabase/convayAccess")>(),
  useAccessSnapshot: () => ({ loaded: state.loaded }),
  hasAccess: (permission: string) => state.loaded && state.allowed && (permission === "admin_audit_log" || state.reports),
  readAccessSnapshot: () => ({ loaded: state.loaded }),
}));
vi.mock("../app/services/supabase/convayAuth", async (importOriginal) => ({
  ...await importOriginal<typeof import("../app/services/supabase/convayAuth")>(),
  convayAuth: { authenticatedRequest: state.request },
}));

import { AuditTrailPage } from "../app/pages/archive-reports/AuditTrailPage";
import { auditEventRow, listAuditScopes, readAuditPage } from "../app/pages/archive-reports/auditTrailEvidence";

import { auditCsv, collectAuditReport } from "../app/pages/archive-reports/auditTrailReports";

const tenantA = "11111111-1111-4111-8111-111111111111";
const tenantB = "22222222-2222-4222-8222-222222222222";
const actor = "33333333-3333-4333-8333-333333333333";
const event = { event_id: "registry:8", occurred_at: "2026-12-21T10:00:00Z",
  actor_id: actor, actor_name: "Test actor", action: "UPDATE",
  entity_type: "bms.meetings", entity_id: "meeting-1", revision: "2" };
const response = (body: unknown, ok = true) => ({ ok, json: async () => body });
const mount = () => render(<Provider store={store}><MemoryRouter><AuditTrailPage /></MemoryRouter></Provider>);

describe("AU-01 scoped audit trail", () => {
  beforeEach(() => {
    state.loaded = true;
    state.allowed = false;
    state.reports = false;
    state.request.mockReset();
  });

  it("denies access without requesting audit records", () => {
    mount();
    expect(screen.getByText("Audit trail access denied")).toBeInTheDocument();
    expect(state.request).not.toHaveBeenCalled();
  });

  it("loads the selected workspace and renders real event metadata", async () => {
    state.allowed = true;
    state.request.mockImplementation(async (path: string, init: RequestInit) => {
      if (path.endsWith("convay_audit_scopes")) return response([
        { tenant_id: tenantA, label: "Workspace A" }, { tenant_id: tenantB, label: "Workspace B" },
      ]);
      const body = JSON.parse(String(init.body));
      return response({ tenant_id: body.p_tenant_id, events: body.p_tenant_id === tenantA ? [event] : [],
        next_cursor: null });
    });
    mount();
    const selector = await screen.findByLabelText("Audit workspace");
    expect(state.request).toHaveBeenCalledTimes(1);
    await userEvent.selectOptions(selector, tenantA);
    expect((await screen.findAllByText("Test actor")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Updated").length).toBeGreaterThan(0);
    await userEvent.selectOptions(selector, tenantB);
    await waitFor(() => expect(screen.queryAllByText("Test actor")).toHaveLength(0));
  });

  it("rejects mismatched scope and malformed event data", async () => {
    state.request.mockResolvedValue(response({ tenant_id: tenantB, events: [event], next_cursor: null }));
    await expect(readAuditPage(tenantA)).rejects.toThrow("Invalid audit event response");
    state.request.mockResolvedValue(response({ tenant_id: tenantA, events: [{ ...event, actor_id: "bad" }], next_cursor: null }));
    await expect(readAuditPage(tenantA)).rejects.toThrow("Invalid audit event response");
    state.request.mockResolvedValue(response([{ tenant_id: tenantA, label: "A" }, { tenant_id: tenantA, label: "A" }]));
    await expect(listAuditScopes()).rejects.toThrow("Invalid audit workspace response");
  });

  it("passes the exact cursor and workspace to the server", async () => {
    state.request.mockResolvedValue(response({ tenant_id: tenantA, events: [], next_cursor: null }));
    await readAuditPage(tenantA, event);
    expect(JSON.parse(String(state.request.mock.calls[0][1].body))).toMatchObject({
      p_tenant_id: tenantA, p_before: event.occurred_at, p_before_id: event.event_id,
    });
  });

  it("loads immutable platform change details and displays them in the event row", async () => {
    const details = { scope: "platform", target_type: "permission", target_id: "mtg_view",
      request_id: "44444444-4444-4444-8444-444444444444", before: { label: "Old" }, after: { label: "New" } };
    const platformEvent = { ...event, event_id: "user:17", entity_type: "user administration", details };
    state.request.mockResolvedValue(response({ tenant_id: null, events: [platformEvent], next_cursor: null }));
    const page = await readAuditPage(null);
    expect(state.request.mock.calls[0][0]).toContain("convay_audit_query_details");
    expect(page.events[0].details).toEqual(details);
    expect(auditEventRow(page.events[0]).details).toContain('"request_id":"44444444-4444-4444-8444-444444444444"');
  });

  it("surfaces a failed read and allows a retry", async () => {
    state.allowed = true;
    let fail = true;
    state.request.mockImplementation(async (path: string) => {
      if (path.endsWith("convay_audit_scopes")) return response([{ tenant_id: null, label: "Legacy workspace" }]);
      return fail ? response({ message: "Unavailable" }, false)
        : response({ tenant_id: null, events: [event], next_cursor: null });
    });
    mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("Unavailable");
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Retry loading" }));
    expect((await screen.findAllByText("Test actor")).length).toBeGreaterThan(0);
  });

  it("searches the authorized history on the server instead of filtering loaded rows", async () => {
    state.allowed = true;
    state.request.mockImplementation(async (path: string, init: RequestInit) => {
      if (path.endsWith("convay_audit_scopes")) return response([{ tenant_id: tenantA, label: "Workspace A" }]);
      const body = JSON.parse(String(init.body));
      return response({ tenant_id: tenantA, events: body.p_search === "older" ? [event] : [], next_cursor: null });
    });
    mount();
    const search = await screen.findByPlaceholderText("Search audit events");
    await userEvent.type(search, "older");
    await waitFor(() => expect(state.request.mock.calls.some(([, init]) =>
      init?.body && JSON.parse(String(init.body)).p_search === "older")).toBe(true));
    expect((await screen.findAllByText("Test actor")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Export" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Print" })).not.toBeInTheDocument();
  });

  it("prepares a permission-checked print report across all pages", async () => {
    state.allowed = true; state.reports = true;
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    state.request.mockImplementation(async (path: string, init: RequestInit) => {
      if (path.endsWith("convay_audit_scopes")) return response([{ tenant_id: tenantA, label: "Workspace A" }]);
      const b = JSON.parse(String(init.body));
      const next = { occurred_at: event.occurred_at, event_id: event.event_id };
      if (b.p_purpose === "print" && !b.p_before) return response({ tenant_id: tenantA, events: [event], next_cursor: next });
      if (b.p_purpose === "print") return response({ tenant_id: tenantA, events: [{ ...event, event_id: "registry:7" }], next_cursor: null });
      return response({ tenant_id: tenantA, events: [event], next_cursor: null });
    });
    mount();
    await userEvent.click(await screen.findByRole("button", { name: "Print" }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    expect(document.querySelectorAll("#convay-audit-print tbody tr")).toHaveLength(2);
    expect(state.request.mock.calls.filter(([, init]) => init?.body && JSON.parse(String(init.body)).p_purpose === "print")).toHaveLength(2);
    fireEvent(window, new Event("afterprint"));
    await waitFor(() => expect(document.querySelector("#convay-audit-print")).toBeNull());
    print.mockRestore();
  });

  it("exports only display metadata and neutralizes spreadsheet formulas", () => {
    const csv = auditCsv([{ ...event, actor_name: "=HYPERLINK(1)", entity_id: 'a,"b"' }]);
    expect(csv).toContain(`"'=HYPERLINK(1)"`);
    expect(csv).toContain('"a,""b"""');
    expect(csv).toContain('"Updated"');
  });

  it("rejects changed scope and repeated cursors before producing a report", async () => {
    state.request.mockResolvedValue(response({ tenant_id: tenantA, events: [event],
      next_cursor: { occurred_at: event.occurred_at, event_id: event.event_id } }));
    await expect(collectAuditReport(tenantA, { search: "", from: "", to: "" }, "export", () => false)).rejects.toThrow("changed");
    await expect(collectAuditReport(tenantA, { search: "", from: "", to: "" }, "export", () => true)).rejects.toThrow("pagination changed");
  });

});
