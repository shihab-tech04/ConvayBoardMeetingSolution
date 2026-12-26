// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  access: { loaded: true, is_super_admin: true },
  read: vi.fn(), settings: vi.fn(), save: vi.fn(), scopes: vi.fn(),
}));
vi.mock("../app/services/supabase/convayAccess", () => ({
  useAccessSnapshot: () => mocks.access, hasAccess: () => true,
}));
vi.mock("../app/pages/administration/meetingStatusPresentation", () => ({
  readStatusPresentations: mocks.read, readStatusSettings: mocks.settings, saveStatusSetting: mocks.save,
}));
vi.mock("../app/pages/administration/meetingNumbering", () => ({ listNumberingScopes: mocks.scopes }));
import { ScopedMeetingStatusBadge, invalidateMeetingStatusPresentations } from "../app/components/badges/ScopedMeetingStatusBadge";
import { MeetingStatusPanel } from "../app/pages/administration/MeetingStatusPanel";
const setting = { status_key: "draft", default_label: "Draft", default_tone: "neutral", enabled: false,
  label_en: null, label_bn: null, tone: null, revision: 0 };
beforeEach(() => { vi.resetAllMocks(); mocks.access.loaded = true; mocks.access.is_super_admin = true; });
afterEach(cleanup);
describe("meeting status UI", () => {
  it("renders the scoped presentation and invalidates the cache on update", async () => {
    mocks.read.mockResolvedValueOnce([{ status_key: "draft", label_en: "Preparation", label_bn: null, tone: "warning" }])
      .mockResolvedValueOnce([{ status_key: "draft", label_en: "New label", label_bn: null, tone: "success" }]);
    render(<><ScopedMeetingStatusBadge tenant={null} value="Draft" /><ScopedMeetingStatusBadge tenant={null} value="Draft" /></>);
    await waitFor(() => expect(screen.getAllByText("Preparation")).toHaveLength(2));
    expect(mocks.read).toHaveBeenCalledTimes(1);
    act(() => invalidateMeetingStatusPresentations());
    await waitFor(() => expect(screen.getAllByText("New label")).toHaveLength(2));
    expect(mocks.read).toHaveBeenCalledTimes(2);
  });
  it("keeps the original badge when scope or permission is unavailable", async () => {
    mocks.read.mockRejectedValue(new Error("denied"));
    render(<ScopedMeetingStatusBadge tenant={undefined} value="Draft" />);
    expect(screen.getByText("Draft")).toBeTruthy();
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it("loads authorized settings and retries an ambiguous save with the same request ID", async () => {
    mocks.scopes.mockResolvedValue([{ tenant_id: null, label: "Legacy workspace" }]);
    mocks.settings.mockResolvedValue([setting]);
    mocks.save.mockRejectedValueOnce(new Error("Network interrupted")).mockResolvedValueOnce([
      { ...setting, enabled: true, label_en: "Preparation", tone: "neutral", revision: 1 }]);
    render(<MeetingStatusPanel />);
    const toggle = await screen.findByLabelText("Use custom presentation");
    fireEvent.click(toggle);
    fireEvent.change(screen.getByLabelText("English label"), { target: { value: "Preparation" } });
    fireEvent.click(screen.getByText("Save status display"));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByText("Save status display"));
    await screen.findByText("Meeting status presentation saved and verified.");
    expect(mocks.save.mock.calls[0][0].requestId).toBe(mocks.save.mock.calls[1][0].requestId);
  });
  it("does not expose the configuration to non-root users", () => {
    mocks.access.is_super_admin = false;
    const { container } = render(<MeetingStatusPanel />);
    expect(container.textContent).toBe("");
    expect(mocks.scopes).not.toHaveBeenCalled();
  });
});
