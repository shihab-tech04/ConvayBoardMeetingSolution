import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ access: { loaded: true, is_super_admin: true, allowed: true },
  scopes: vi.fn(), page: vi.fn(), write: vi.fn(), export: vi.fn(), cfg: null as any }));
vi.mock("../app/services/supabase/convayAccess", () => ({
  useAccessSnapshot: () => m.access, readAccessSnapshot: () => m.access, hasAccess: () => m.access.allowed,
}));
vi.mock("../app/services/supabase/convayAuth", () => ({
  getAuthSessionEpoch: () => 1, subscribeAuthSessionChange: () => () => {},
}));
vi.mock("../app/pages/administration/notificationRules", () => ({
  notificationRuleScopes: m.scopes, writeNotificationRule: m.write,
}));
vi.mock("../app/pages/administration/notificationDelivery", async original => ({
  ...await original<typeof import("../app/pages/administration/notificationDelivery")>(), deliveryPage: m.page, exportDelivery: m.export,
}));
vi.mock("../app/components/pages/GeneratedTablePage", () => ({
  GenPage: ({ cfg }: any) => { m.cfg = cfg; return <section>{cfg.dataError && <p role="alert">{cfg.dataError}</p>}
    {cfg.rows.map((r: any) => <button key={r.id} onClick={() => cfg.onCustomAction("retry_delivery", r)}>{r.rule_name}</button>)}</section>; },
}));
vi.mock("../app/components/modals/AppModal", () => ({
  AppModal: ({ children, footer }: any) => <section role="dialog">{children}{footer}</section>,
}));
vi.mock("../app/components/buttons/PrimaryButton", () => ({
  PrimaryButton: ({ children, onClick, loading }: any) => <button disabled={loading} onClick={onClick}>{children}</button>,
}));
vi.mock("../app/components/buttons/SecondaryButton", () => ({
  SecondaryButton: ({ children, onClick, disabled }: any) => <button disabled={disabled} onClick={onClick}>{children}</button>,
}));
import { NotificationDeliveryPage } from "../app/pages/administration/NotificationDeliveryPage";
const a = "00000000-0000-0000-0000-000000000101", b = "00000000-0000-0000-0000-000000000102";
const event = { event_id: "rule:1", occurred_at: "2026-12-22T00:00:00Z", source: "In-app rule",
  rule_name: "Meeting notice", recipient: null, status: "failed", attempt: 1, retry_run_id: a };
beforeEach(() => {
  m.access = { loaded: true, is_super_admin: true, allowed: true };
  for (const f of [m.scopes, m.page, m.write, m.export]) f.mockReset();
  m.scopes.mockResolvedValue([{ tenant_id: a, label: "A" }]);
  m.page.mockResolvedValue({ tenant_id: a, items: [event], next_cursor: null });
});
describe("NI-03 delivery page", () => {
  it("denies delegated users before requesting provider logs", () => {
    m.access.is_super_admin = false; render(<NotificationDeliveryPage />);
    expect(screen.getByRole("alert").textContent).toContain("denied"); expect(m.scopes).not.toHaveBeenCalled();
  });
  it("discards late results after a workspace change", async () => {
    let done: (v: unknown) => void = () => {};
    const old = new Promise(resolve => { done = resolve; });
    m.scopes.mockResolvedValue([{ tenant_id: a, label: "A" }, { tenant_id: b, label: "B" }]);
    m.page.mockImplementation((scope: string) => scope === a ? old : Promise.resolve({ tenant_id: b,
      items: [{ ...event, rule_name: "Workspace B" }], next_cursor: null }));
    render(<NotificationDeliveryPage />);
    const select = await screen.findByLabelText("Delivery workspace");
    fireEvent.change(select, { target: { value: a } }); await waitFor(() => expect(m.page).toHaveBeenCalled());
    fireEvent.change(select, { target: { value: b } }); await screen.findByText("Workspace B");
    await act(async () => done({ tenant_id: a, items: [event], next_cursor: null }));
    expect(screen.queryByText("Meeting notice")).toBeNull();
  });
  it("requires confirmation and reuses the request identity after an uncertain retry", async () => {
    m.write.mockRejectedValueOnce(new Error("Connection interrupted")).mockResolvedValueOnce(undefined);
    render(<NotificationDeliveryPage />);
    fireEvent.click(await screen.findByText("Meeting notice")); expect(m.write).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirm retry" }));
    await screen.findByText("Connection interrupted");
    fireEvent.click(screen.getByRole("button", { name: "Confirm retry" }));
    await screen.findByText("Delivery retry recorded.");
    expect(m.write.mock.calls[0]).toEqual(m.write.mock.calls[1]);
  });
  it("shows provider events as recorded without enabling an unsupported provider retry", async () => {
    m.page.mockResolvedValue({ tenant_id: a, items: [{ ...event, source: "Meeting invitation",
      rule_name: "Meeting invitation", retry_run_id: null, attempt: null }], next_cursor: null });
    render(<NotificationDeliveryPage />);
    await screen.findByText("Meeting invitation");
    expect(m.cfg.rows[0]).toMatchObject({ status: "failed", attempt_label: "Not recorded" });
    expect(m.cfg.drawerActionsResolver(m.cfg.rows[0])).toEqual([]);
    expect(m.write).not.toHaveBeenCalled();
  });
  it("does not download an export when its server audit fails", async () => {
    m.export.mockRejectedValueOnce(new Error("Audit unavailable"));
    render(<NotificationDeliveryPage />);
    await screen.findByText("Meeting notice");
    fireEvent.click(screen.getByRole("button", { name: "Export logs" }));
    await screen.findByText("Audit unavailable");
    expect(m.export).toHaveBeenCalledWith(a, { search: "", from: "", to: "" }, expect.any(String));
    expect(screen.queryByText("Export recorded.")).toBeNull();
  });
  it("retries a failed workspace load", async () => {
    m.scopes.mockRejectedValueOnce(new Error("Unavailable")).mockResolvedValueOnce([{ tenant_id: a, label: "A" }]);
    render(<NotificationDeliveryPage />);
    await screen.findByText("Unavailable"); fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText("Meeting notice");
  });
});
