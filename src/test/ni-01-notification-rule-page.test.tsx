import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ access: { loaded: true, is_super_admin: true, allowed: true },
  scopes: vi.fn(), list: vi.fn(), templates: vi.fn(), history: vi.fn(), write: vi.fn(), cfg: null as any }));
vi.mock("../app/services/supabase/convayAccess", () => ({
  useAccessSnapshot: () => m.access, readAccessSnapshot: () => m.access, hasAccess: () => m.access.allowed,
}));
vi.mock("../app/services/supabase/convayAuth", () => ({
  getAuthSessionEpoch: () => 1, subscribeAuthSessionChange: () => () => {},
}));
vi.mock("../app/pages/administration/notificationRules", () => ({
  notificationRuleScopes: m.scopes, listNotificationRules: m.list, listRuleTemplates: m.templates,
  notificationRuleHistory: m.history, writeNotificationRule: m.write,
}));
vi.mock("../app/components/pages/GeneratedTablePage", () => ({
  GenPage: ({ cfg }: any) => { m.cfg = cfg; return <section>
    <button onClick={cfg.onEntryBtnClick}>Create Notification Rule</button>
    {cfg.rows.map((r: any) => <button key={r.id} onClick={() => cfg.onCustomAction("history", r)}>{r.name}</button>)}
    {cfg.dataError && <p role="alert">{cfg.dataError}</p>}
  </section>; },
}));
vi.mock("../app/components/modals/AppModal", () => ({
  AppModal: ({ title, children, footer }: any) => <section role="dialog"><h2>{title}</h2>{children}{footer}</section>,
}));
vi.mock("../app/components/forms/AppTextField", () => ({
  AppTextField: ({ label, value, onChange }: any) => <label>{label}<input value={value} onChange={e => onChange(e.target.value)} /></label>,
}));
vi.mock("../app/components/forms/AppSelectField", () => ({
  AppSelectField: ({ label, value, onChange, options }: any) => <label>{label}<select value={value} onChange={e => onChange(e.target.value)}>
    <option value="">Choose</option>{options.map((o: any) => <option key={o.value} value={o.value}>{o.label}</option>)}
  </select></label>,
}));
vi.mock("../app/components/buttons/PrimaryButton", () => ({
  PrimaryButton: ({ children, onClick, disabled, loading }: any) => <button disabled={disabled || loading} onClick={onClick}>{children}</button>,
}));
vi.mock("../app/components/buttons/SecondaryButton", () => ({
  SecondaryButton: ({ children, onClick, disabled }: any) => <button disabled={disabled} onClick={onClick}>{children}</button>,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));
import { NotificationRuleManager } from "../app/pages/administration/NotificationRuleManager";
const a = "00000000-0000-0000-0000-000000000101", b = "00000000-0000-0000-0000-000000000102";
const t = "00000000-0000-0000-0000-000000000201";
beforeEach(() => {
  m.access = { loaded: true, is_super_admin: true, allowed: true };
  for (const f of [m.scopes, m.list, m.templates, m.history, m.write]) f.mockReset();
  m.scopes.mockResolvedValue([{ tenant_id: a, label: "A" }]); m.list.mockResolvedValue([]);
  m.templates.mockResolvedValue([{ id: t, name: "Notice", channel: "System Notification", revision: 1 }]);
});
describe("NI-01 notification rule page", () => {
  it("never loads rules for a delegated administrator", () => {
    m.access.is_super_admin = false; render(<NotificationRuleManager />);
    expect(screen.getByRole("alert").textContent).toContain("denied"); expect(m.scopes).not.toHaveBeenCalled();
  });
  it("ignores results from a previously selected workspace", async () => {
    let resolveOld: (v: unknown) => void = () => {};
    const old = new Promise(resolve => { resolveOld = resolve; });
    m.scopes.mockResolvedValue([{ tenant_id: a, label: "A" }, { tenant_id: b, label: "B" }]);
    m.list.mockImplementation((scope: string) => scope === a ? old : Promise.resolve([{ id: "b", name: "Workspace B" }]));
    render(<NotificationRuleManager />);
    const select = await screen.findByLabelText("Notification workspace");
    fireEvent.change(select, { target: { value: a } }); await waitFor(() => expect(m.list).toHaveBeenCalledWith(a));
    fireEvent.change(select, { target: { value: b } }); await screen.findByText("Workspace B");
    await act(async () => resolveOld([{ id: "a", name: "Workspace A" }]));
    expect(screen.queryByText("Workspace A")).toBeNull();
  });
  it("reuses the same request identity after an uncertain save and refreshes the list", async () => {
    m.write.mockRejectedValueOnce(new Error("Connection interrupted")).mockResolvedValueOnce(undefined);
    render(<NotificationRuleManager />);
    fireEvent.click(await screen.findByRole("button", { name: "Create Notification Rule" }));
    const name = await screen.findByLabelText("Rule name");
    fireEvent.change(name, { target: { value: "Meeting notice" } });
    fireEvent.change(await screen.findByLabelText("Active in-app template"), { target: { value: t } });
    fireEvent.click(screen.getByRole("button", { name: "Save version" }));
    await screen.findByText("Connection interrupted");
    fireEvent.click(screen.getByRole("button", { name: "Save version" }));
    await waitFor(() => expect(m.write).toHaveBeenCalledTimes(2));
    expect(m.write.mock.calls[0]).toEqual(m.write.mock.calls[1]);
    expect(m.write.mock.calls[0][0]).toBe(a); expect(m.write.mock.calls[0][1]).toBe("create");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
