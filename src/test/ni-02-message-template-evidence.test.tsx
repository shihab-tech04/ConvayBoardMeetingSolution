import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PageCfg } from "../app/pages/modulePageUtils";

const state = vi.hoisted(() => ({ access: { loaded: true, is_super_admin: true }, allowed: true,
  request: vi.fn(), cfg: null as unknown as PageCfg, success: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: state.success, info: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("../app/services/supabase/convayAccess", () => ({
  useAccessSnapshot: () => state.access, readAccessSnapshot: () => state.access, hasAccess: () => state.allowed,
}));
vi.mock("../app/services/supabase/convayAuth", () => ({
  getAuthSessionEpoch: () => 1, subscribeAuthSessionChange: () => () => {},
  convayAuth: { authenticatedRequest: state.request },
}));
vi.mock("../app/components/pages/GeneratedTablePage", () => ({
  GenPage: ({ cfg }: { cfg: PageCfg }) => {
    state.cfg = cfg;
    return <section><h1>{cfg.title}</h1><span data-testid="rows">{cfg.rows.length}</span>
      {cfg.entryBtn && <button onClick={cfg.onEntryBtnClick}>{cfg.entryBtn}</button>}
      {cfg.rows.map(r => <div key={r.id}>{r.template_name}
        {cfg.drawerActionsResolver?.(r).map(a => <button key={a.id} disabled={a.enabled === false}
          onClick={() => cfg.onCustomAction?.(a.id, r)}>{a.label}</button>)}</div>)}</section>;
  },
}));
vi.mock("../app/components/modals/AppModal", () => ({
  AppModal: ({ title, children, footer }: React.PropsWithChildren<{ title: string; footer: React.ReactNode }>) =>
    <section role="dialog" aria-label={title}>{children}{footer}</section>,
}));
vi.mock("../app/components/forms/AppTextField", () => ({
  AppTextField: ({ id, label, value, onChange }: any) => <label htmlFor={id}>{label}<input id={id} value={value} onChange={e => onChange(e.target.value)} /></label>,
}));
vi.mock("../app/components/forms/AppTextArea", () => ({
  AppTextArea: ({ id, label, value, onChange }: any) => <label htmlFor={id}>{label}<textarea id={id} value={value} onChange={e => onChange(e.target.value)} /></label>,
}));
vi.mock("../app/components/forms/AppSelectField", () => ({
  AppSelectField: ({ id, label, value, onChange, options, disabled }: any) =>
    <label htmlFor={id}>{label}<select id={id} value={value} disabled={disabled} onChange={e => onChange(e.target.value)}>
      {options.map((o: string) => <option key={o}>{o}</option>)}</select></label>,
}));
import { MessageTemplatesPage } from "../app/pages/administration/NotificationPages";
import { CommunicationTemplatesPage } from "../app/pages/administration/TemplatePages";
import { templateScopes, listTemplates } from "../app/pages/administration/communicationTemplates";

const tenant = "11111111-1111-4111-8111-111111111111";
const id = "22222222-2222-4222-8222-222222222222";
const row = { id, template_id: "CT-" + id, template_name: "Board notice", channel: "System Notification",
  trigger_event: "Meeting Scheduled", language: "English", version: 1, active_revision: null, status: "Draft",
  subject: "For {{recipient_name}}", body: "Meeting {{meeting_title}}", created_by: id,
  created_at: "2026-12-21", updated_at: "2026-12-21" };
const content = { id, revision: 1, current_revision: 1, active_revision: null, archived: false,
  channel: row.channel, trigger_event: row.trigger_event, language: row.language, name: row.template_name,
  subject: row.subject, body: row.body };
const response = (data: unknown, ok = true) => ({ ok, json: async () => data });
const body = (init: RequestInit) => JSON.parse(String(init.body));
let items: typeof row[];
let failCreate: boolean;
beforeEach(() => {
  state.access = { loaded: true, is_super_admin: true }; state.allowed = true; items = [row]; failCreate = false;
  state.request.mockReset(); state.success.mockReset();
  state.request.mockImplementation(async (path: string, init: RequestInit) => {
    if (path.endsWith("_scopes")) return response([{ tenant_id: tenant, label: "Board" }]);
    const b = body(init), p = b.p_payload;
    switch (b.p_action) {
      case "list": return response({ templates: items });
      case "read": return response(content);
      case "history": return response({ versions: [{ revision: 1, name: row.template_name, created_at: row.created_at }] });
      case "preview": return response({ subject: "For Sam", body: "Meeting Board", revision: 1 });
      case "create":
        if (failCreate) { failCreate = false; throw new Error("Connection interrupted"); }
        items = [row]; return response({ id, revision: 1 });
      default: return response({ id: p.id, revision: 1 });
    }
  });
});
describe("Versioned communication templates", () => {
  it("never loads records for a denied session and never uses generated records", async () => {
    state.allowed = false;
    render(<MessageTemplatesPage />);
    expect(screen.getByRole("alert")).toHaveTextContent("access denied");
    expect(state.request).not.toHaveBeenCalled();
    state.allowed = true; items = [];
    render(<CommunicationTemplatesPage />);
    await waitFor(() => expect(screen.getByTestId("rows")).toHaveTextContent("0"));
    expect(screen.queryByText("Board notice")).toBeNull();
  });
  it("uses the correct surface and prevents writes by a delegated reader", async () => {
    state.access.is_super_admin = false;
    render(<MessageTemplatesPage />);
    await screen.findByText("Board notice");
    expect(screen.queryByRole("button", { name: "Create Template" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit template" })).toBeNull();
    expect(body(state.request.mock.calls[0][1]).p_surface).toBe("notifications");
  });
  it("reuses the same request ID when a save response is lost", async () => {
    items = []; failCreate = true; render(<CommunicationTemplatesPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Create Template" }));
    fireEvent.change(screen.getByLabelText("Template name"), { target: { value: "Board notice" } });
    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "Board" } });
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Meeting" } });
    fireEvent.click(screen.getByRole("button", { name: "Save version" }));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Save version" }));
    await waitFor(() => expect(state.success).toHaveBeenCalled());
    const requests = state.request.mock.calls.map(([, init]) => body(init)).filter(b => b.p_action === "create");
    expect(requests).toHaveLength(2);
    expect(requests[0].p_payload.request_id).toBe(requests[1].p_payload.request_id);
    expect(requests[0].p_tenant_id).toBe(tenant);
  });
  it("previews the stored revision with explicit values and restricts external test sends", async () => {
    items = [{ ...row, channel: "Email" }]; render(<MessageTemplatesPage />);
    await screen.findByText("Board notice");
    const test = screen.getByRole("button", { name: "Send test to my inbox" }) as HTMLButtonElement;
    expect(test.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByLabelText("recipient_name");
    fireEvent.change(screen.getByLabelText("recipient_name"), { target: { value: "Sam" } });
    fireEvent.change(screen.getByLabelText("meeting_title"), { target: { value: "Board" } });
    fireEvent.click(screen.getByRole("button", { name: "Generate preview" }));
    await screen.findByText("For Sam");
    const preview = state.request.mock.calls.map(([, init]) => body(init)).find(b => b.p_action === "preview");
    expect(preview.p_payload).toMatchObject({ id, revision: 1, values: { recipient_name: "Sam", meeting_title: "Board" } });
  });
  it("shows stored history and denies malformed workspace or list responses", async () => {
    render(<CommunicationTemplatesPage />);
    await screen.findByText("Board notice");
    fireEvent.click(screen.getByRole("button", { name: "Version history" }));
    await screen.findByText(/Version 1/);
    state.request.mockResolvedValueOnce(response([{ tenant_id: "bad", label: "Unknown" }]));
    await expect(templateScopes("templates")).rejects.toThrow("Invalid template workspace");
    state.request.mockResolvedValueOnce(response({ templates: [{ id: "bad" }] }));
    await expect(listTemplates("templates", tenant)).rejects.toThrow("Invalid template list");
  });
  it("clears the previous workspace before the next list responds", async () => {
    const other = "33333333-3333-4333-8333-333333333333";
    let resolveSecond: (v: ReturnType<typeof response>) => void = () => {};
    const second = new Promise<ReturnType<typeof response>>(resolve => { resolveSecond = resolve; });
    state.request.mockImplementation(async (path: string, init: RequestInit) => {
      if (path.endsWith("_scopes")) return response([{ tenant_id: tenant, label: "A" }, { tenant_id: other, label: "B" }]);
      const b = body(init);
      return b.p_tenant_id === tenant ? response({ templates: [row] }) : second;
    });
    render(<CommunicationTemplatesPage />);
    const workspace = await screen.findByLabelText("Template workspace");
    fireEvent.change(workspace, { target: { value: tenant } });
    await screen.findByText("Board notice");
    fireEvent.change(workspace, { target: { value: other } });
    expect(screen.queryByText("Board notice")).toBeNull();
    resolveSecond(response({ templates: [] }));
    await waitFor(() => expect(screen.getByTestId("rows")).toHaveTextContent("0"));
  });
});
