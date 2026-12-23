import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PageCfg } from "../app/pages/modulePageUtils";

const state = vi.hoisted(() => ({
  access: { loaded: true, is_super_admin: true },
  authorized: true,
  scopes: vi.fn(),
  list: vi.fn(),
  templates: vi.fn(),
  history: vi.fn(),
  write: vi.fn(),
  cfg: null as unknown as PageCfg,
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), info: vi.fn() } }));
vi.mock("../app/services/supabase/convayAccess", () => ({
  useAccessSnapshot: () => state.access,
  readAccessSnapshot: () => state.access,
  hasAccess: () => state.authorized,
}));
vi.mock("../app/services/supabase/convayAuth", () => ({
  getAuthSessionEpoch: () => 1,
  subscribeAuthSessionChange: () => () => {},
}));
vi.mock("../app/pages/administration/notificationRules", () => ({
  notificationRuleScopes: state.scopes,
  listNotificationRules: state.list,
  listRuleTemplates: state.templates,
  notificationRuleHistory: state.history,
  writeNotificationRule: state.write,
}));
vi.mock("../app/components/pages/GeneratedTablePage", () => ({
  GenPage: ({ cfg }: { cfg: PageCfg }) => {
    state.cfg = cfg;
    return (
      <section>
        <h1>{cfg.title}</h1>
        <span data-testid="rows">{cfg.rows.length}</span>
        {cfg.dataError && <p role="alert">{cfg.dataError}</p>}
        {cfg.dataError && cfg.onDataRetry && <button onClick={cfg.onDataRetry}>Retry rules</button>}
        {cfg.entryBtn && <button onClick={() => cfg.onEntryBtnClick?.()}>{cfg.entryBtn}</button>}
      </section>
    );
  },
}));

import { NotificationRulesPage } from "../app/pages/administration/NotificationPages";

const tenant = "11111111-1111-4111-8111-111111111111";
const templateId = "22222222-2222-4222-8222-222222222222";
const rule = {
  id: "33333333-3333-4333-8333-333333333333",
  name: "Scheduled notice",
  trigger_event: "Meeting Scheduled",
  channel: "System Notification",
  template_id: templateId,
  template_revision: 2,
  version: 1,
  active_revision: 1,
  status: "Active",
  updated_at: "2026-12-22T00:00:00Z",
};

beforeEach(() => {
  state.access = { loaded: true, is_super_admin: true };
  state.authorized = true;
  state.scopes.mockReset();
  state.list.mockReset();
  state.templates.mockReset();
  state.history.mockReset();
  state.write.mockReset();
  state.scopes.mockResolvedValue([{ tenant_id: tenant, label: "Board workspace" }]);
  state.list.mockResolvedValue([]);
  state.templates.mockResolvedValue([{ id: templateId, name: "Notice", channel: "System Notification", revision: 2 }]);
});

describe("NI-01 scoped notification rule evidence", () => {
  it("reports the actual empty workspace rather than generated placeholder rules", async () => {
    render(<NotificationRulesPage />);
    await waitFor(() => {
      expect(state.list).toHaveBeenCalledWith(tenant);
      expect(state.cfg.dataLoading).toBe(false);
      expect(screen.getByTestId("rows")).toHaveTextContent("0");
    });
  });

  it("maps authoritative scoped records and exposes authorized lifecycle actions", async () => {
    state.list.mockResolvedValue([rule]);
    render(<NotificationRulesPage />);
    await waitFor(() => expect(screen.getByTestId("rows")).toHaveTextContent("1"));
    expect(state.cfg.rows[0]).toMatchObject({ id: rule.id, name: "Scheduled notice", status: "Active", channel: "System Notification" });
    const actions = state.cfg.drawerActionsResolver?.(state.cfg.rows[0]) ?? [];
    expect(actions.map(a => a.id)).toEqual(["history", "revise", "deactivate", "archive"]);
    expect(state.cfg.showExport).toBe(false);
    expect(state.cfg.showPrint).toBe(false);
  });

  it("blocks access and skips RPC calls for delegated non-root or unloaded sessions", () => {
    state.access = { loaded: true, is_super_admin: false };
    const view = render(<NotificationRulesPage />);
    expect(screen.getByRole("alert")).toHaveTextContent(/denied/i);
    expect(state.scopes).not.toHaveBeenCalled();
    expect(state.list).not.toHaveBeenCalled();

    state.access = { loaded: false, is_super_admin: true };
    view.rerender(<NotificationRulesPage />);
    expect(state.scopes).not.toHaveBeenCalled();
    expect(state.list).not.toHaveBeenCalled();
  });

  it("surfaces read failures without cached rows and supports retry", async () => {
    state.list.mockRejectedValueOnce(new Error("Read failed")).mockResolvedValueOnce([rule]);
    render(<NotificationRulesPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Read failed");
    expect(screen.getByTestId("rows")).toHaveTextContent("0");
    fireEvent.click(screen.getByRole("button", { name: "Retry rules" }));
    await waitFor(() => expect(screen.getByTestId("rows")).toHaveTextContent("1"));
  });

  it("blocks invalid create payloads before calling write RPC", async () => {
    render(<NotificationRulesPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Create Notification Rule" }));
    fireEvent.change(await screen.findByLabelText(/Rule name/i), { target: { value: "No" } });
    fireEvent.mouseDown(await screen.findByLabelText(/Active in-app template/i));
    fireEvent.click(await screen.findByRole("option", { name: /Notice/i }));
    fireEvent.click(screen.getByRole("button", { name: "Save version" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("3 and 160 characters");
    expect(state.write).not.toHaveBeenCalled();
  });
});
