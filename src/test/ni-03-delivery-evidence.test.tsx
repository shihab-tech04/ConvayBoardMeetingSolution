import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PageCfg } from "../app/pages/modulePageUtils";

const state = vi.hoisted(() => ({
  access: { loaded: true, is_super_admin: true },
  authorized: true,
  scopes: vi.fn(),
  page: vi.fn(),
  write: vi.fn(),
  exportRows: vi.fn(),
  cfg: null as unknown as PageCfg,
}));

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
  writeNotificationRule: state.write,
}));
vi.mock("../app/pages/administration/notificationDelivery", async (original) => ({
  ...(await original<typeof import("../app/pages/administration/notificationDelivery")>()),
  deliveryPage: state.page,
  exportDelivery: state.exportRows,
}));
vi.mock("../app/components/pages/GeneratedTablePage", () => ({
  GenPage: ({ cfg }: { cfg: PageCfg }) => {
    state.cfg = cfg;
    return (
      <section>
        <h1>{cfg.title}</h1>
        <p>{cfg.desc}</p>
        <span data-testid="delivery-row-count">{cfg.rows.length}</span>
      </section>
    );
  },
}));

import { DeliveryLogsPage } from "../app/pages/administration/NotificationPages";

const tenant = "11111111-1111-4111-8111-111111111111";
const runId = "33333333-3333-4333-8333-333333333333";

beforeEach(() => {
  state.access = { loaded: true, is_super_admin: true };
  state.authorized = true;
  state.scopes.mockReset();
  state.page.mockReset();
  state.write.mockReset();
  state.exportRows.mockReset();
  state.scopes.mockResolvedValue([{ tenant_id: tenant, label: "Board workspace" }]);
  state.page.mockResolvedValue({ tenant_id: tenant, items: [], next_cursor: null });
});

describe("NI-03 scoped in-app delivery log evidence", () => {
  it("reports empty in-app logs and states clearly that external delivery requires a configured provider", async () => {
    render(<DeliveryLogsPage />);
    expect(await screen.findByTestId("delivery-row-count")).toHaveTextContent("0");
    expect(screen.getByText(/in-app rule outcomes and meeting invitation events/i)).toBeTruthy();
    expect(screen.getByText(/External delivery requires a configured provider/i)).toBeTruthy();
    expect(state.cfg.kpis).toBeUndefined();
    await waitFor(() => expect(screen.getByRole("button", { name: "Export logs" })).toBeEnabled());
    expect(screen.getByTestId("delivery-row-count")).toHaveTextContent("0");
  });

  it("enables retry only for eligible failed in-app rule rows and not for invitation events", async () => {
    state.page.mockResolvedValue({
      tenant_id: tenant,
      items: [
        {
          event_id: "rule:1",
          occurred_at: "2026-12-22T00:00:00Z",
          source: "In-app rule",
          rule_name: "Scheduled notice",
          recipient: null,
          status: "failed",
          attempt: 1,
          retry_run_id: runId,
        },
        {
          event_id: "invitation:2",
          occurred_at: "2026-12-22T01:00:00Z",
          source: "Meeting invitation",
          rule_name: "Meeting invitation",
          recipient: "Director A",
          status: "queued",
          attempt: null,
          retry_run_id: null,
        },
      ],
      next_cursor: null,
    });
    render(<DeliveryLogsPage />);
    await waitFor(() => expect(screen.getByTestId("delivery-row-count")).toHaveTextContent("2"));
    expect(state.cfg.drawerActionsResolver?.(state.cfg.rows[0]).map(a => a.id)).toEqual(["retry_delivery"]);
    expect(state.cfg.drawerActionsResolver?.(state.cfg.rows[1])).toEqual([]);
  });

  it("denies delegated non-root access without loading scopes or delivery rows", () => {
    state.access = { loaded: true, is_super_admin: false };
    render(<DeliveryLogsPage />);
    expect(screen.getByRole("alert")).toHaveTextContent(/denied/i);
    expect(state.scopes).not.toHaveBeenCalled();
    expect(state.page).not.toHaveBeenCalled();
  });
});
