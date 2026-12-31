import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ state: vi.fn(), media: vi.fn(), navigate: vi.fn() }));
vi.mock("react-router", () => ({
  useNavigate: () => mocks.navigate,
  useLocation: () => ({ state: null }),
  useParams: () => ({ quickMeetingId: "test-meeting" }),
}));
vi.mock("../app/pages/meetings/quickMeetingCopy", () => ({ useQuickMeetingCopy: () => (text: string) => text }));
vi.mock("../app/pages/meetings/LiveMeetingMedia", () => ({
  LiveMeetingMedia: (props: unknown) => { mocks.media(props); return <div>Media workspace</div>; },
}));
vi.mock("../app/services/quickMeetingApi", () => ({
  quickMeetingApi: { state: mocks.state, hostJoin: vi.fn(), confirmHostJoin: vi.fn(), hostLeave: vi.fn() },
  quickGuestShareUrl: (token: string) => token,
}));
import { QuickMeetingHostPage } from "../app/pages/meetings/QuickMeetingPages";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("Quick Meeting shared media dock", () => {
  it("uses the meeting controls to change media state and keeps the leave/rejoin flow", async () => {
    mocks.state.mockResolvedValue({ title: "Quick test", status: "active", shareLink: null,
      participants: [], onlineCount: 0, capacity: 4, admissionLocked: false });
    render(<QuickMeetingHostPage />);
    await screen.findByText("Media workspace");
    expect(screen.getByRole("tab", { name: "Gallery" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("tab", { name: "Speaker" }));
    await waitFor(() => expect(mocks.media).toHaveBeenLastCalledWith(expect.objectContaining({ layout: "speaker" })));
    expect(screen.getByRole("tab", { name: "Speaker" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("tab", { name: "Gallery" }));
    await waitFor(() => expect(mocks.media).toHaveBeenLastCalledWith(expect.objectContaining({ layout: "gallery" })));
    const mic = within(screen.getByRole("toolbar", { name: "Meeting controls" })).getByRole("button", { name: "Unmute microphone" });
    expect(mic).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(mic);
    await waitFor(() => expect(mocks.media).toHaveBeenLastCalledWith(expect.objectContaining({ micOn: true })));
    expect(within(screen.getByRole("toolbar", { name: "Meeting controls" })).getByRole("button", { name: "Mute microphone" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(screen.getByRole("toolbar", { name: "Meeting controls" })).getByRole("button", { name: "Turn camera on" }));
    await waitFor(() => expect(mocks.media).toHaveBeenLastCalledWith(expect.objectContaining({ camOn: true })));
    fireEvent.click(within(screen.getByRole("toolbar", { name: "Meeting controls" })).getByRole("button", { name: "Share screen" }));
    await waitFor(() => expect(mocks.media).toHaveBeenLastCalledWith(expect.objectContaining({ sharing: true })));
    const leave = screen.getAllByRole("button", { name: "Leave", exact: true }).find(button => button.classList.contains("convay-live-leave"));
    expect(leave).toBeDefined();
    fireEvent.click(leave!);
    expect(screen.getByText("You left the meeting")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Rejoin" }));
    expect(screen.getByText("Media workspace")).toBeInTheDocument();
  });
});
