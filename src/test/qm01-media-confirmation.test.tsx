import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveMeetingMedia } from "../app/pages/meetings/LiveMeetingMedia";

vi.mock("../app/services/supabase/convayAuth", () => ({ convayAuth: { authenticatedRequest: vi.fn() } }));

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const rooms: FakeRoom[] = [];
let connectionGate: ReturnType<typeof deferred> | null = null;
class FakeRoom {
  events = new Map<string, (...args: any[]) => void>();
  localParticipant = {
    identity: "qh-test", name: "Host", videoTrackPublications: new Map(), audioTrackPublications: new Map(),
    setMicrophoneEnabled: vi.fn(async () => {}), setCameraEnabled: vi.fn(async () => {}),
    setScreenShareEnabled: vi.fn(async () => {}),
  };
  remoteParticipants = new Map();
  canPlaybackAudio = true;
  connect = vi.fn(async () => {
    if (connectionGate) {
      this.emit("SignalConnected");
      await connectionGate.promise;
    }
  });
  disconnect = vi.fn(async () => {});
  on(event: string, callback: (...args: any[]) => void) { this.events.set(event, callback); return this; }
  emit(event: string) { this.events.get(event)?.(); }
  constructor() { rooms.push(this); }
}

const events = ["ActiveSpeakersChanged", "AudioPlaybackStatusChanged", "TrackSubscribed", "TrackUnsubscribed",
  "TrackPublished", "TrackUnpublished", "ParticipantConnected", "ParticipantDisconnected", "TrackMuted",
  "TrackUnmuted", "LocalTrackPublished", "LocalTrackUnpublished", "SignalConnected", "Reconnecting", "Reconnected", "Disconnected"];
const admission = vi.fn(async () => ({ serverUrl: "wss://example.test", participantToken: "test-token" }));
const callbacks = () => ({
  onMicChange: vi.fn(), onCamChange: vi.fn(), onSharingChange: vi.fn(), onPresence: vi.fn(), onParticipants: vi.fn(),
});
beforeEach(() => {
  rooms.length = 0;
  connectionGate = null;
  vi.clearAllMocks();
  window.LivekitClient = { Room: FakeRoom, RoomEvent: Object.fromEntries(events.map(e => [e, e])) };
});
afterEach(() => { cleanup(); vi.useRealTimers(); delete window.LivekitClient; });

describe("Quick Meeting shared media confirmation", () => {
  it("confirms the signal before transport completes without exposing connected media", async () => {
    connectionGate = deferred();
    const confirm = vi.fn(async () => {});
    const props = callbacks();
    render(<LiveMeetingMedia meetingId="signal" micOn camOn sharing={false} {...props}
      requestAdmission={admission} confirmPresence={confirm} />);
    await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(screen.getByRole("status")).not.toHaveTextContent("Connected");
    expect(rooms[0].localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
    await act(async () => { connectionGate!.resolve(); });
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Connected"));
    expect(confirm).toHaveBeenCalledOnce();
  });
  it("disconnects when signal confirmation fails while transport is pending", async () => {
    connectionGate = deferred();
    const confirm = vi.fn(async () => { throw new Error("Admission revoked"); });
    render(<LiveMeetingMedia meetingId="signal" micOn camOn sharing={false} {...callbacks()}
      requestAdmission={admission} confirmPresence={confirm} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Admission revoked");
    expect(rooms[0].disconnect).toHaveBeenCalled();
    await act(async () => { connectionGate!.resolve(); });
    expect(screen.getByRole("status")).toHaveTextContent("Disconnected");
    expect(rooms[0].localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
  });
  it("cleans up a late signal confirmation after leaving", async () => {
    connectionGate = deferred();
    const pending = deferred();
    const props = callbacks();
    const { unmount } = render(<LiveMeetingMedia meetingId="signal" micOn camOn sharing={false} {...props}
      requestAdmission={admission} confirmPresence={() => pending.promise} />);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Confirming attendance"));
    unmount();
    await act(async () => { pending.resolve(); connectionGate!.resolve(); });
    expect(rooms[0].disconnect).toHaveBeenCalled();
    expect(props.onPresence).toHaveBeenCalledWith(false, "qh-test");
    expect(rooms[0].localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
  });
  it("times out a stalled Quick Meeting transport and offers rejoin", async () => {
    vi.useFakeTimers();
    connectionGate = deferred();
    render(<LiveMeetingMedia meetingId="signal" micOn={false} camOn={false} sharing={false} {...callbacks()}
      requestAdmission={admission} confirmPresence={async () => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await vi.advanceTimersByTimeAsync(35_000); });
    expect(screen.getByRole("alert")).toHaveTextContent("The meeting connection timed out. Try again.");
    expect(screen.getByRole("button", { name: "Rejoin" })).toBeInTheDocument();
    expect(rooms[0].disconnect).toHaveBeenCalled();
    await act(async () => { connectionGate!.resolve(); });
  });
  it("does not publish or show connected before confirmation, and disconnects on rejection", async () => {
    const pending = deferred();
    const props = callbacks();
    const confirm = vi.fn(() => pending.promise);
    render(<LiveMeetingMedia meetingId="one" micOn camOn sharing={false} {...props} requestAdmission={admission} confirmPresence={confirm} />);
    await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(screen.getByRole("status")).toHaveTextContent("Confirming attendance");
    expect(rooms[0].localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
    expect(props.onParticipants).not.toHaveBeenCalled();
    await act(async () => { pending.reject(new Error("Link revoked")); });
    expect(await screen.findByRole("alert")).toHaveTextContent("Link revoked");
    expect(screen.getByRole("status")).toHaveTextContent("Disconnected");
    expect(rooms[0].disconnect).toHaveBeenCalled();
    expect(rooms[0].localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
    expect(props.onPresence).not.toHaveBeenCalledWith(true, expect.anything());
    expect(admission).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Rejoin" }));
    await waitFor(() => expect(admission).toHaveBeenCalledTimes(2));
  });
  it("ignores a late confirmation after leaving and does not affect the next room", async () => {
    const old = deferred();
    const first = callbacks();
    const second = callbacks();
    const { rerender } = render(<LiveMeetingMedia meetingId="one" micOn camOn={false} sharing={false} {...first}
      requestAdmission={admission} confirmPresence={() => old.promise} />);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Confirming attendance"));
    rerender(<LiveMeetingMedia meetingId="two" micOn={false} camOn={false} sharing={false} {...second}
      requestAdmission={admission} confirmPresence={async () => {}} />);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Connected"));
    await act(async () => { old.resolve(); });
    expect(rooms[0].disconnect).toHaveBeenCalled();
    expect(rooms[1].disconnect).not.toHaveBeenCalled();
    expect(rooms[0].localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("Connected");
  });
  it("revalidates a reconnect and disconnects if the meeting ended", async () => {
    const props = callbacks();
    const confirm = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("Meeting ended"));
    render(<LiveMeetingMedia meetingId="one" micOn={false} camOn={false} sharing={false} {...props}
      requestAdmission={admission} confirmPresence={confirm} />);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Connected"));
    await act(async () => { rooms[0].emit("Reconnecting"); });
    expect(screen.getByRole("status")).toHaveTextContent("Reconnecting");
    await act(async () => { rooms[0].emit("Reconnected"); });
    expect(await screen.findByRole("alert")).toHaveTextContent("Meeting ended");
    expect(rooms[0].disconnect).toHaveBeenCalled();
    expect(props.onMicChange).toHaveBeenCalledWith(false);
    expect(props.onCamChange).toHaveBeenCalledWith(false);
  });
  it("preserves regular meeting connections without a confirmation callback", async () => {
    const props = callbacks();
    render(<LiveMeetingMedia meetingId="regular" micOn={false} camOn={false} sharing={false} {...props} requestAdmission={admission} />);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Connected"));
    expect(props.onPresence).toHaveBeenCalledWith(true, "qh-test");
  });
});
