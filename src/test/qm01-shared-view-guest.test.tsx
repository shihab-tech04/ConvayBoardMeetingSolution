import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";

const mocks = vi.hoisted(() => ({ inspectGuest: vi.fn(), media: vi.fn() }));
vi.mock("react-router", () => ({
  useNavigate: () => vi.fn(), useLocation: () => ({ state: null }),
  useParams: () => ({ shareToken: "test-guest-capability" }),
}));
vi.mock("../app/pages/meetings/quickMeetingCopy", () => ({ useQuickMeetingCopy: () => (text: string) => text }));
vi.mock("../app/pages/meetings/LiveMeetingMedia", () => ({
  LiveMeetingMedia: (props: unknown) => { mocks.media(props); return <div>Guest media workspace</div>; },
}));
vi.mock("../app/services/quickMeetingApi", () => ({
  quickMeetingApi: { inspectGuest: mocks.inspectGuest, guestJoin: vi.fn(), confirmGuestJoin: vi.fn(), guestLeave: vi.fn() },
  quickGuestShareUrl: (token: string) => token,
}));
import { QuickMeetingGuestPage } from "../app/pages/meetings/QuickMeetingPages";

beforeEach(() => {
  window.sessionStorage.clear();
  vi.stubGlobal("crypto", webcrypto);
  mocks.inspectGuest.mockResolvedValue({ title: "Quick guest", capacity: 4, onlineCount: 1 });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe("Quick Meeting guest view controls", () => {
  it("changes the shared media layout without leaving the guest room", async () => {
    render(<QuickMeetingGuestPage />);
    fireEvent.change(await screen.findByLabelText("Your name"), { target: { value: "Guest User" } });
    fireEvent.click(screen.getByRole("button", { name: "Join meeting" }));
    expect(await screen.findByText("Guest media workspace")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Gallery" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Speaker" }));
    await waitFor(() => expect(mocks.media).toHaveBeenLastCalledWith(expect.objectContaining({ layout: "speaker", meetingId: "quick-guest" })));
    expect(screen.getByRole("button", { name: "Speaker" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Leave meeting" })).toBeInTheDocument();
  });
});
