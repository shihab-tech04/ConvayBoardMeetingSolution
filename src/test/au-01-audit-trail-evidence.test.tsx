import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import { Provider } from "react-redux";
import { store } from "../app/store/store";

const state = vi.hoisted(() => ({
  loaded: true, allowed: false, request: vi.fn(),
}));
vi.mock("../app/services/supabase/convayAccess", async (importOriginal) => ({
  ...await importOriginal<typeof import("../app/services/supabase/convayAccess")>(),
  useAccessSnapshot: () => ({ loaded: state.loaded }),
  hasAccess: () => state.loaded && state.allowed,
}));
vi.mock("../app/services/supabase/convayAuth", async (importOriginal) => ({
  ...await importOriginal<typeof import("../app/services/supabase/convayAuth")>(),
  convayAuth: { authenticatedRequest: state.request },
}));

import { AuditTrailPage } from "../app/pages/archive-reports/AuditTrailPage";
import { listAuditScopes, readAuditPage } from "../app/pages/archive-reports/auditTrailEvidence";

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

  it("surfaces a failed read and allows a retry", async () => {
    state.allowed = true;
    let fail = true;
    state.request.mockImplementation(async (path: string) => {
      if (path.endsWith("convay_audit_scopes")) return response([{ tenant_id: null, label: "Legacy workspace" }]);
      return fail ? response({ message: "Unavailable" }, false)
        : response({ tenant_id: null, events: [event], next_cursor: null });
    });
    mount();
    expect(await screen.findByText("Audit trail unavailable")).toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Retry loading" }));
    expect((await screen.findAllByText("Test actor")).length).toBeGreaterThan(0);
  });
});
