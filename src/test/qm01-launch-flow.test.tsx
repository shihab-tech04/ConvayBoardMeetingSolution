import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";

const mocks = vi.hoisted(() => ({ navigate: vi.fn(), create: vi.fn() }));
vi.mock("react-router", () => ({
  useNavigate: () => mocks.navigate, useLocation: () => ({ state: null }), useParams: () => ({}),
}));
vi.mock("../app/services/quickMeetingApi", () => ({
  quickMeetingApi: { create: mocks.create }, quickGuestShareUrl: (token: string) => `https://example.test/quick-meeting/${token}`,
}));
import { QuickMeetingLaunchPage } from "../app/pages/meetings/QuickMeetingPages";

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
  vi.stubGlobal("crypto", webcrypto);
});

describe("Quick Meeting launch recovery", () => {
  it("prevents double submission and retries an uncertain create with the same request ID", async () => {
    let reject!: (error: Error) => void;
    mocks.create.mockReturnValueOnce(new Promise((_resolve, no) => { reject = no; }))
      .mockResolvedValueOnce({ meetingId: "meeting-id", shareToken: null, recovered: true });
    const { unmount } = render(<QuickMeetingLaunchPage />);
    fireEvent.change(screen.getByLabelText(/Meeting name/), { target: { value: "  Planning  " } });
    const form = screen.getByRole("button", { name: /Start Quick Meeting/ }).closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(mocks.create).toHaveBeenCalledOnce();
    const requestId = mocks.create.mock.calls[0][1];
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    reject(new Error("Response was lost"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Response was lost");
    unmount();
    render(<QuickMeetingLaunchPage />);
    fireEvent.submit(screen.getByRole("button", { name: /Start Quick Meeting/ }).closest("form")!);
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith("/meetings/quick-meeting/meeting-id", { state: { shareUrl: "" } }));
    expect(mocks.create.mock.calls[1][1]).toBe(requestId);
    expect(window.sessionStorage.getItem("convay.quick.create-request")).toBeNull();
  });
  it("opens the host room with the original link only when the server returns it", async () => {
    mocks.create.mockResolvedValueOnce({ meetingId: "new-id", shareToken: "capability" });
    render(<QuickMeetingLaunchPage />);
    fireEvent.click(screen.getByRole("button", { name: /Start Quick Meeting/ }));
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith("/meetings/quick-meeting/new-id", {
      state: { shareUrl: "https://example.test/quick-meeting/capability" },
    }));
    expect(mocks.create.mock.calls[0][0]).toBeUndefined();
  });
});
