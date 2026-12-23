import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { validateCommunicationTemplateForm } from "../app/pages/administration/communicationTemplates";

const state = vi.hoisted(() => ({
  access: { loaded: true, is_super_admin: true },
  allowed: true,
  request: vi.fn(),
  success: vi.fn(),
  scopes: vi.fn(),
  listRules: vi.fn(),
  listTemplates: vi.fn(),
  history: vi.fn(),
  writeRule: vi.fn(),
  deliveryPage: vi.fn(),
  exportDelivery: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { success: state.success, info: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("../app/services/supabase/convayAccess", () => ({
  useAccessSnapshot: () => state.access,
  readAccessSnapshot: () => state.access,
  hasAccess: () => state.allowed,
}));
vi.mock("../app/services/supabase/convayAuth", () => ({
  getAuthSessionEpoch: () => 1,
  subscribeAuthSessionChange: () => () => {},
  convayAuth: { authenticatedRequest: state.request },
}));
vi.mock("../app/pages/administration/notificationRules", () => ({
  notificationRuleScopes: state.scopes,
  listNotificationRules: state.listRules,
  listRuleTemplates: state.listTemplates,
  notificationRuleHistory: state.history,
  writeNotificationRule: state.writeRule,
}));
vi.mock("../app/pages/administration/notificationDelivery", async (original) => ({
  ...(await original<typeof import("../app/pages/administration/notificationDelivery")>()),
  deliveryPage: state.deliveryPage,
  exportDelivery: state.exportDelivery,
}));
vi.mock("../app/components/pages/GeneratedTablePage", () => ({
  GenPage: ({ cfg }: { cfg: { title: string; entryBtn?: string; onEntryBtnClick?: () => void } }) => (
    <section>
      <h1>{cfg.title}</h1>
      {cfg.entryBtn && <button onClick={cfg.onEntryBtnClick}>{cfg.entryBtn}</button>}
    </section>
  ),
}));

vi.mock("../app/hooks/useSettings", () => ({
  useSettings: () => ({ themeId: "gov-blue", fontId: "inter", fontSizeId: "standard" }),
}));
vi.mock("../app/hooks/useAppearance", () => ({
  useAppearance: () => ({ setThemeId: vi.fn(), setFontId: vi.fn(), setFontSizeId: vi.fn() }),
}));

import { CommunicationTemplateManager } from "../app/pages/administration/CommunicationTemplateManager";
import { NotificationRuleManager } from "../app/pages/administration/NotificationRuleManager";
import { NotificationDeliveryPage } from "../app/pages/administration/NotificationDeliveryPage";
import { AppModal } from "../app/components/modals/AppModal";
import { FullScreenWorkspaceShell } from "../app/components/shared/FullScreenWorkspaceShell";
import { AppearanceSettingsPanel } from "../app/components/appearance/AppearanceSettingsPanel";

const tenant = "11111111-1111-4111-8111-111111111111";
const templateId = "22222222-2222-4222-8222-222222222222";
const res = (data: unknown, ok = true) => ({ ok, json: async () => data });

beforeEach(() => {
  state.access = { loaded: true, is_super_admin: true };
  state.allowed = true;
  state.request.mockReset();
  state.success.mockReset();
  state.scopes.mockReset();
  state.listRules.mockReset();
  state.listTemplates.mockReset();
  state.history.mockReset();
  state.writeRule.mockReset();
  state.deliveryPage.mockReset();
  state.exportDelivery.mockReset();

  state.request.mockImplementation(async (path: string) => {
    if (path.endsWith("_scopes")) return res([{ tenant_id: tenant, label: "Board" }]);
    return res({ templates: [] });
  });
  state.scopes.mockResolvedValue([{ tenant_id: tenant, label: "Board" }]);
  state.listRules.mockResolvedValue([]);
  state.listTemplates.mockResolvedValue([{ id: templateId, name: "Notice", channel: "System Notification", revision: 1 }]);
  state.deliveryPage.mockResolvedValue({ tenant_id: tenant, items: [], next_cursor: null });
});

describe("Frontend closure SQL-parity validation and modal safety", () => {
  it("enforces exact SQL bounds and single-line subject rule for communication templates", () => {
    expect(validateCommunicationTemplateForm({ name: "", subject: "Sub", body: "Body" })).toBe("Enter a template name.");
    expect(validateCommunicationTemplateForm({ name: "AB", subject: "Sub", body: "Body" })).toContain("3 and 160 characters");
    expect(validateCommunicationTemplateForm({ name: "ABC", subject: "Sub", body: "Body" })).toBeNull();
    expect(validateCommunicationTemplateForm({ name: "N".repeat(160), subject: "Sub", body: "Body" })).toBeNull();
    expect(validateCommunicationTemplateForm({ name: "N".repeat(161), subject: "Sub", body: "Body" })).toContain("3 and 160 characters");

    expect(validateCommunicationTemplateForm({ name: "Notice", subject: " ", body: "Body" })).toBe("Enter a subject.");
    expect(validateCommunicationTemplateForm({ name: "Notice", subject: "Line 1\nLine 2", body: "Body" })).toBe("Subject must be a single line.");
    expect(validateCommunicationTemplateForm({ name: "Notice", subject: "Line 1\r\nLine 2", body: "Body" })).toBe("Subject must be a single line.");
    expect(validateCommunicationTemplateForm({ name: "Notice", subject: "S".repeat(180), body: "Body" })).toBeNull();
    expect(validateCommunicationTemplateForm({ name: "Notice", subject: "S".repeat(181), body: "Body" })).toContain("180 characters");

    expect(validateCommunicationTemplateForm({ name: "Notice", subject: "Sub", body: "   " })).toBe("Enter a message body.");
    expect(validateCommunicationTemplateForm({ name: "Notice", subject: "Sub", body: "B".repeat(4000) })).toBeNull();
    expect(validateCommunicationTemplateForm({ name: "Notice", subject: "Sub", body: "B".repeat(4001) })).toContain("4,000 characters");
  });

  it("enforces exact SQL variable grammar and rejects malformed braces", () => {
    expect(validateCommunicationTemplateForm({
      name: "Notice",
      subject: "Meeting {{meeting_title}}",
      body: "Hello {{recipient_name}} on {{meeting_date}} at {{start_time}} ({{time_zone}}) — {{meeting_id}}",
    })).toBeNull();

    const invalidCases = [
      "Hi {{unknown_var}}",
      "Hi {{}}",
      "Hi {{ meeting_title }}",
      "Hi {{MEETING_TITLE}}",
      "Hi {{meeting_title",
      "Hi meeting_title}}",
      "Hi {{{meeting_title}}}",
      "Hi {meeting_title}",
    ];
    for (const sample of invalidCases) {
      expect(validateCommunicationTemplateForm({ name: "Notice", subject: sample, body: "Body" }), `subject: ${sample}`).not.toBeNull();
      expect(validateCommunicationTemplateForm({ name: "Notice", subject: "Sub", body: sample }), `body: ${sample}`).not.toBeNull();
    }
  });

  it("blocks invalid template saves, keeps form on server failure, and exercises real SConfirmModal keyboard/cancel/discard", async () => {
    const confirmSpy = vi.spyOn(window, "confirm");
    render(<CommunicationTemplateManager surface="templates" />);
    fireEvent.click(await screen.findByRole("button", { name: "Create Template" }));

    fireEvent.change(screen.getByLabelText(/Template name/i), { target: { value: "Board notice" } });
    fireEvent.change(screen.getByLabelText(/Subject/i), { target: { value: "Hello {{bad_token}}" } });
    fireEvent.change(screen.getByLabelText(/Message/i), { target: { value: "Body text" } });
    fireEvent.click(screen.getByRole("button", { name: "Save version" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("bad_token");
    expect(state.request.mock.calls.filter(([p]) => String(p).endsWith("template_manage")).length).toBe(1);

    // Fix variable and test failed server save retains form input.
    fireEvent.change(screen.getByLabelText(/Subject/i), { target: { value: "Valid subject" } });
    state.request.mockImplementationOnce(async () => res({ message: "Server conflict" }, false));
    fireEvent.click(screen.getByRole("button", { name: "Save version" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Server conflict");
    expect((screen.getByLabelText(/Template name/i) as HTMLInputElement).value).toBe("Board notice");

    // Closing dirty form opens real SConfirmModal without window.confirm.
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(await screen.findByRole("dialog", { name: "Discard unsaved changes?" })).toBeTruthy();

    // Escape closes only the top SConfirmModal and preserves form state.
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Discard unsaved changes?" })).toBeNull());
    expect(screen.getByRole("dialog", { name: "Create template" })).toBeTruthy();
    expect((screen.getByLabelText(/Template name/i) as HTMLInputElement).value).toBe("Board notice");

    // Cancel keeps form open.
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await screen.findByRole("dialog", { name: "Discard unsaved changes?" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Discard unsaved changes?" })).toBeNull());
    expect(screen.getByRole("dialog", { name: "Create template" })).toBeTruthy();

    // Discard closes both dialogs.
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await screen.findByRole("dialog", { name: "Discard unsaved changes?" });
    fireEvent.click(screen.getByRole("button", { name: "Discard Changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    confirmSpy.mockRestore();
  });

  it("prevents closing the template modal while a save request is in flight", async () => {
    let finishSave: (v: { ok: boolean; json: () => Promise<unknown> }) => void = () => {};
    render(<CommunicationTemplateManager surface="templates" />);
    fireEvent.click(await screen.findByRole("button", { name: "Create Template" }));
    fireEvent.change(screen.getByLabelText(/Template name/i), { target: { value: "In-flight template" } });
    fireEvent.change(screen.getByLabelText(/Subject/i), { target: { value: "Subject line" } });
    fireEvent.change(screen.getByLabelText(/Message/i), { target: { value: "Message body" } });

    state.request.mockImplementationOnce(() => new Promise(resolve => { finishSave = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: "Save version" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Close" })).toBeDisabled());
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Create template" })).toBeTruthy();

    finishSave(res({ id: templateId, revision: 1 }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("validates notification rule name bounds (3-160) inline and clears error on edit", async () => {
    render(<NotificationRuleManager />);
    fireEvent.click(await screen.findByRole("button", { name: "Create Notification Rule" }));
    fireEvent.change(await screen.findByLabelText(/Rule name/i), { target: { value: "Hi" } });
    fireEvent.mouseDown(await screen.findByLabelText(/Active in-app template/i));
    fireEvent.click(await screen.findByRole("option", { name: /Notice/i }));
    fireEvent.click(screen.getByRole("button", { name: "Save version" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("3 and 160 characters");
    expect(state.writeRule).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Rule name/i), { target: { value: "Valid rule" } });
    expect(screen.queryByRole("alert")).toBeNull();

    // Closing a dirty rule dialog opens SConfirmModal and preserves draft on Cancel.
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(await screen.findByRole("dialog", { name: "Discard unsaved changes?" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Discard unsaved changes?" })).toBeNull());
    expect((screen.getByLabelText(/Rule name/i) as HTMLInputElement).value).toBe("Valid rule");

    // Confirming discard closes the rule dialog.
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await screen.findByRole("dialog", { name: "Discard unsaved changes?" });
    fireEvent.click(screen.getByRole("button", { name: "Discard Changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("validates inverted and out-of-range delivery log date filters before calling RPC", async () => {
    render(<NotificationDeliveryPage />);
    await screen.findByLabelText("From (UTC)");
    expect(state.deliveryPage).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText("From (UTC)"), { target: { value: "1899-12-31" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("1900-01-01 and 2100-12-31");
    expect(state.deliveryPage).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText("From (UTC)"), { target: { value: "2026-12-25" } });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.change(screen.getByLabelText("To (UTC)"), { target: { value: "2026-12-20" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("on or before");
    expect(state.deliveryPage).toHaveBeenCalledTimes(1);
  });

  it("uses an in-app discard confirmation instead of window.confirm when AppModal has unsaved changes", async () => {
    const confirmSpy = vi.spyOn(window, "confirm");
    const onClose = vi.fn();
    render(
      <AppModal open hasUnsavedChanges title="Draft dialog" onClose={onClose}>
        <p>Editing draft</p>
      </AppModal>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Close modal" }));
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(await screen.findByRole("dialog", { name: "Discard unsaved changes?" })).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Discard unsaved changes?" })).toBeNull());
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Close modal" }));
    await screen.findByRole("dialog", { name: "Discard unsaved changes?" });
    fireEvent.click(screen.getByRole("button", { name: "Discard Changes" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(confirmSpy).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it("uses SConfirmModal instead of window.confirm when Escape is pressed on FullScreenWorkspaceShell", async () => {
    const confirmSpy = vi.spyOn(window, "confirm");
    const onClose = vi.fn();
    render(
      <FullScreenWorkspaceShell open title="Live workspace" confirmOnClose="Leave this workspace?" onClose={onClose}>
        <p>Workspace content</p>
      </FullScreenWorkspaceShell>,
    );

    fireEvent.keyDown(window, { key: "Escape" });
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(await screen.findByRole("dialog", { name: "Leave workspace?" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Leave workspace?" })).toBeNull());
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    await screen.findByRole("dialog", { name: "Leave workspace?" });
    fireEvent.click(screen.getByRole("button", { name: "Leave" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(confirmSpy).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it("closes AppearanceSettingsPanel on Escape and uses type='button' on the close control", () => {
    const onClose = vi.fn();
    render(<AppearanceSettingsPanel onClose={onClose} isMobile={false} />);

    const closeBtn = screen.getByRole("button", { name: "Close appearance panel" });
    expect(closeBtn.getAttribute("type")).toBe("button");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
