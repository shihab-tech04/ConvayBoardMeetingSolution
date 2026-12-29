import React from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  state: vi.fn(),
  confirmHostJoin: vi.fn(),
  confirmPresence: undefined as undefined | (() => Promise<void>),
}));

vi.mock("react-router", () => ({
  useNavigate: () => vi.fn(),
  useLocation: () => ({ state: null }),
  useParams: () => ({ quickMeetingId: "qm-host-test" }),
}));
vi.mock("../app/services/quickMeetingApi", () => ({
  quickMeetingApi: {
    state: mocks.state,
    confirmHostJoin: mocks.confirmHostJoin,
    hostJoin: vi.fn(),
    hostLeave: vi.fn(),
  },
  quickGuestShareUrl: (token: string) => token,
}));
vi.mock("../app/pages/meetings/quickMeetingCopy", () => ({
  useQuickMeetingCopy: () => (text: string) => text,
}));
vi.mock("../app/pages/meetings/LiveMeetingMedia", () => ({
  LiveMeetingMedia: ({ confirmPresence }: { confirmPresence: () => Promise<void> }) => {
    mocks.confirmPresence = confirmPresence;
    return <div>Media workspace</div>;
  },
}));

import { QuickMeetingHostPage } from "../app/pages/meetings/QuickMeetingPages";

const meeting = {
  meetingId: "qm-host-test",
  title: "Quick Meeting test",
  status: "active",
  createdAt: "2026-12-29T00:00:00.000Z",
  expiresAt: "2026-12-30T00:00:00.000Z",
  admissionLocked: false,
  capacity: 4,
  onlineCount: 0,
  participants: [],
  shareLink: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.confirmPresence = undefined;
});

afterEach(cleanup);

describe("Quick Meeting host confirmation", () => {
  it("allows confirmed media to proceed while the roster refresh is still pending", async () => {
    let finishRefresh!: (value: typeof meeting) => void;
    const pendingRefresh = new Promise<typeof meeting>(resolve => { finishRefresh = resolve; });
    mocks.state.mockResolvedValueOnce(meeting).mockReturnValueOnce(pendingRefresh);
    mocks.confirmHostJoin.mockResolvedValueOnce({ confirmed: true });

    render(<QuickMeetingHostPage />);
    await waitFor(() => expect(mocks.confirmPresence).toBeDefined());

    let confirmed = false;
    await act(async () => {
      void mocks.confirmPresence!().then(() => { confirmed = true; });
      await Promise.resolve();
    });
    await waitFor(() => expect(mocks.state).toHaveBeenCalledTimes(2));
    try {
      await waitFor(() => expect(confirmed).toBe(true), { timeout: 700 });
    } finally {
      await act(async () => { finishRefresh(meeting); });
    }
    expect(mocks.confirmHostJoin).toHaveBeenCalledWith("qm-host-test");
  });

  it("does not accept a response that fails to confirm attendance", async () => {
    mocks.state.mockResolvedValue(meeting);
    mocks.confirmHostJoin.mockResolvedValueOnce({ confirmed: false });

    render(<QuickMeetingHostPage />);
    await waitFor(() => expect(mocks.confirmPresence).toBeDefined());
    await expect(mocks.confirmPresence!()).rejects.toThrow("Meeting attendance could not be confirmed.");
    expect(mocks.state).toHaveBeenCalledTimes(1);
  });
});
