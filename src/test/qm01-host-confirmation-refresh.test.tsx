import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  state: vi.fn(),
  confirmHostJoin: vi.fn(),
  end: vi.fn(),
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
    end: mocks.end,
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
  vi.resetAllMocks();
  mocks.confirmPresence = undefined;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Quick Meeting host confirmation", () => {
  it("closes the link and admission displays as soon as the meeting ends", async () => {
    const activeMeeting = {
      ...meeting,
      shareLink: { available: true, expiresAt: "2026-12-30T00:00:00.000Z" },
    };
    let finishRefresh!: (value: typeof activeMeeting) => void;
    const pendingRefresh = new Promise<typeof activeMeeting>(resolve => { finishRefresh = resolve; });
    mocks.state.mockResolvedValueOnce(activeMeeting).mockReturnValueOnce(pendingRefresh);
    mocks.end.mockResolvedValueOnce({ ended: true, cleanupConfirmed: true });

    render(<QuickMeetingHostPage />);
    const linkPanel = (await screen.findByRole("heading", { name: "Guest link" })).closest("section")!;
    const admissionPanel = screen.getByRole("heading", { name: "Guest admission" }).closest("section")!;
    await waitFor(() => expect(within(linkPanel).getByText("Active")).toBeInTheDocument());
    expect(within(admissionPanel).getByText("Open")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "End meeting for everyone" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "End meeting for everyone?" })).getByRole("button", { name: "End meeting", exact: true }));
    try {
      await screen.findByRole("heading", { name: "This Quick Meeting has ended" });
      expect(within(linkPanel).getByText("Unavailable")).toBeInTheDocument();
      expect(within(linkPanel).getByText("Guest links are no longer valid.")).toBeInTheDocument();
      expect(within(linkPanel).queryByText(/Anyone with this link can join/)).not.toBeInTheDocument();
      expect(within(linkPanel).queryByText(/Create a new link to share it again/)).not.toBeInTheDocument();
      expect(within(linkPanel).queryByRole("button", { name: "Replace link" })).not.toBeInTheDocument();
      expect(within(linkPanel).queryByText(/Link expires/)).not.toBeInTheDocument();
      expect(within(admissionPanel).getByText("Closed")).toBeInTheDocument();
      expect(within(admissionPanel).getByText("Guest admission is closed because the meeting has ended.")).toBeInTheDocument();
      expect(within(admissionPanel).queryByText("Open")).not.toBeInTheDocument();
    } finally {
      await act(async () => { finishRefresh({ ...activeMeeting, status: "ended" }); });
    }
  });

  it("shows a slow meeting read instead of replacing it with another poll", async () => {
    vi.useFakeTimers();
    let finishRead!: (value: typeof meeting) => void;
    const pendingRead = new Promise<typeof meeting>(resolve => { finishRead = resolve; });
    mocks.state.mockReturnValueOnce(pendingRead).mockReturnValue(new Promise(() => {}));

    render(<QuickMeetingHostPage />);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    await act(async () => { finishRead(meeting); });

    expect(screen.getByText("Media workspace")).toBeInTheDocument();
    expect(mocks.state).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(mocks.state).toHaveBeenCalledTimes(2);
  });

  it("times out a stalled status read and retries without showing stale data", async () => {
    vi.useFakeTimers();
    mocks.state.mockReturnValueOnce(new Promise(() => {})).mockResolvedValueOnce(meeting);
    render(<QuickMeetingHostPage />);

    const signal = mocks.state.mock.calls[0][1] as AbortSignal;
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(signal.aborted).toBe(true);
    expect(screen.getByRole("alert")).toHaveTextContent("Meeting status could not be refreshed. Try again.");
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(screen.getByText("Media workspace")).toBeInTheDocument();
    expect(mocks.state).toHaveBeenCalledTimes(2);
  });

  it("cancels the status request and stops polling when the host leaves", async () => {
    vi.useFakeTimers();
    let finishRead!: (value: typeof meeting) => void;
    mocks.state.mockReturnValueOnce(new Promise<typeof meeting>(resolve => { finishRead = resolve; }));
    const { unmount } = render(<QuickMeetingHostPage />);
    const signal = mocks.state.mock.calls[0][1] as AbortSignal;

    unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => {
      finishRead(meeting);
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(mocks.state).toHaveBeenCalledTimes(1);
  });

  it("does not let a periodic poll supersede an active confirmation refresh", async () => {
    vi.useFakeTimers();
    let finishRefresh!: (value: typeof meeting) => void;
    const pendingRefresh = new Promise<typeof meeting>(resolve => { finishRefresh = resolve; });
    mocks.state.mockResolvedValueOnce(meeting).mockReturnValueOnce(pendingRefresh);
    mocks.confirmHostJoin.mockResolvedValueOnce({ confirmed: true });
    await act(async () => { render(<QuickMeetingHostPage />); });
    expect(mocks.confirmPresence).toBeDefined();

    await act(async () => { await mocks.confirmPresence!(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(mocks.state).toHaveBeenCalledTimes(2);
    await act(async () => { finishRefresh({ ...meeting, status: "ended" }); });
    expect(screen.getByText("This Quick Meeting has ended")).toBeInTheDocument();
  });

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
