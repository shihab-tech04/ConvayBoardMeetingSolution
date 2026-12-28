import { describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { confirmQuickMedia } from "../../supabase/functions/convay-quick-meeting/quickMediaConfirmation";
import { isCurrentQuickAttendance, quickCreationRoomName, quickProviderParticipantAllowed } from "../../supabase/functions/convay-quick-meeting/quickMeetingRules";

describe("Quick Meeting confirmed media", () => {
  function steps() {
    const calls: string[] = [];
    return { calls, steps: {
      verifyPresence: vi.fn(async () => { calls.push("presence"); }),
      recordAttendance: vi.fn(async () => { calls.push("attendance"); }),
      enableMedia: vi.fn(async () => { calls.push("media"); }),
      disconnect: vi.fn(async () => { calls.push("disconnect"); return true; }),
      markLeft: vi.fn(async () => { calls.push("left"); }),
    } };
  }
  it("enables media only after attendance and rechecks after the provider update", async () => {
    const s = steps();
    await confirmQuickMedia(s.steps);
    expect(s.calls).toEqual(["presence", "attendance", "media", "attendance"]);
  });
  it.each(["presence", "attendance", "media"] as const)("disconnects without enabling unauthorized media on %s failure", async stage => {
    const s = steps();
    const failure = new Error(stage);
    const key = { presence: "verifyPresence", attendance: "recordAttendance", media: "enableMedia" }[stage] as "verifyPresence" | "recordAttendance" | "enableMedia";
    s.steps[key].mockRejectedValueOnce(failure);
    await expect(confirmQuickMedia(s.steps)).rejects.toBe(failure);
    expect(s.steps.disconnect).toHaveBeenCalledOnce();
    expect(s.steps.markLeft).toHaveBeenCalledOnce();
    if (stage !== "media") expect(s.steps.enableMedia).not.toHaveBeenCalled();
  });
  it("disconnects on a lifecycle change after media promotion and preserves the original error", async () => {
    const s = steps();
    const failure = new Error("link rotated or meeting ended");
    s.steps.recordAttendance.mockResolvedValueOnce().mockRejectedValueOnce(failure);
    s.steps.disconnect.mockRejectedValueOnce(new Error("provider unavailable"));
    await expect(confirmQuickMedia(s.steps)).rejects.toBe(failure);
    expect(s.steps.enableMedia).toHaveBeenCalledOnce();
    expect(s.steps.markLeft).not.toHaveBeenCalled();
  });
  it("preserves the error if attendance cleanup also fails", async () => {
    const s = steps();
    const failure = new Error("SQL unavailable");
    s.steps.recordAttendance.mockRejectedValueOnce(failure);
    s.steps.markLeft.mockRejectedValueOnce(new Error("cleanup unavailable"));
    await expect(confirmQuickMedia(s.steps)).rejects.toBe(failure);
  });
});

describe("Quick Meeting provider reconciliation", () => {
  const base = { known: false, reserved: true, linkValid: true, removed: false, host: false,
    expectedHost: false, locked: false, joinedAt: 1000n, now: 1_005_000 };
  it("allows only a current reservation during the short confirmation window", () => {
    expect(quickProviderParticipantAllowed(base)).toBe(true);
    for (const change of [{ reserved: false }, { linkValid: false }, { removed: true }, { locked: true },
      { joinedAt: undefined }, { joinedAt: 970n }, { joinedAt: 1006n }]) {
      expect(quickProviderParticipantAllowed({ ...base, ...change })).toBe(false);
    }
  });
  it("never treats a departed or mismatched attendance row as currently confirmed", () => {
    expect(isCurrentQuickAttendance(undefined, "guest")).toBe(false);
    expect(isCurrentQuickAttendance({ participant_kind: "guest", left_at: "2026-12-28T12:00:00Z" }, "guest")).toBe(false);
    expect(isCurrentQuickAttendance({ participant_kind: "host", left_at: null }, "guest")).toBe(false);
    expect(isCurrentQuickAttendance({ participant_kind: "guest", left_at: null }, "guest")).toBe(true);
    expect(isCurrentQuickAttendance({ participant_kind: "host", left_at: null }, "host")).toBe(true);
  });
  it("allows confirmed returning guests while paused and rejects revoked or removed identities", () => {
    const returning = { ...base, known: true, reserved: false, locked: true };
    expect(quickProviderParticipantAllowed(returning)).toBe(true);
    expect(quickProviderParticipantAllowed({ ...returning, linkValid: false })).toBe(false);
    expect(quickProviderParticipantAllowed({ ...returning, removed: true })).toBe(false);
  });
  it("allows only the expected host identity", () => {
    expect(quickProviderParticipantAllowed({ ...base, host: true, expectedHost: false })).toBe(false);
    expect(quickProviderParticipantAllowed({ ...base, host: true, expectedHost: true, locked: true })).toBe(true);
  });
  it("scopes creation retries to the same host and request", async () => {
    vi.stubGlobal("crypto", webcrypto);
    try {
      const id = "11111111-1111-4111-8111-111111111111";
      const name = await quickCreationRoomName("host-a", id);
      expect(name).toMatch(/^qmr-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(await quickCreationRoomName("host-a", id.toUpperCase())).toBe(name);
      expect(await quickCreationRoomName("host-b", id)).not.toBe(name);
      await expect(quickCreationRoomName("host-a", "invalid")).rejects.toThrow();
    } finally { vi.unstubAllGlobals(); }
  });
});
