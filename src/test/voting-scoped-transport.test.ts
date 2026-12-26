import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../app/services/supabase/convayAuth", () => ({
  convayAuth: { authenticatedRequest: vi.fn() },
}));

import { convayAuth } from "../app/services/supabase/convayAuth";
import { discoverScopedVoting } from "../app/services/supabase/regularMeetingVoting";

const request = vi.mocked(convayAuth.authenticatedRequest);
const meetingId = "MEETING-123";
const sessionId = "SESSION-123";
const response = (value: unknown) => new Response(JSON.stringify(value), {
  status: 200,
  headers: { "Content-Type": "application/json" },
});

beforeEach(() => request.mockReset());

describe("Scoped voting discovery", () => {
  it("does not send a request for a stale session", async () => {
    await expect(discoverScopedVoting(meetingId, sessionId, () => false))
      .rejects.toThrow("Voting scope changed.");
    expect(request).not.toHaveBeenCalled();
  });

  it("accepts only a matching legacy meeting and session", async () => {
    request.mockResolvedValueOnce(response({ kind: "legacy", meetingId, sessionId }));
    await expect(discoverScopedVoting(meetingId, sessionId, () => true))
      .resolves.toEqual({ kind: "legacy", meetingId, sessionId });
    expect(request).toHaveBeenCalledWith("/functions/v1/convay-voting", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ meetingId, sessionId, command: { action: "discover" } }),
    });
  });

  it.each([
    { kind: "legacy", meetingId: "OTHER", sessionId },
    { kind: "legacy", meetingId, sessionId: "OTHER" },
    { kind: "legacy", meetingId, sessionId, tenantId: "unexpected" },
    { kind: "company", meetingId, sessionId, tenantId: "invalid" },
    [],
    null,
  ])("rejects an invalid or mismatched response", async payload => {
    request.mockResolvedValueOnce(response(payload));
    await expect(discoverScopedVoting(meetingId, sessionId, () => true)).rejects.toThrow();
  });

  it("discards a response after the session changes", async () => {
    request.mockResolvedValueOnce(response({ kind: "legacy", meetingId, sessionId }));
    const current = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
    await expect(discoverScopedVoting(meetingId, sessionId, current)).rejects.toThrow();
  });

  it("propagates a denied request rather than displaying a legacy fallback", async () => {
    request.mockRejectedValueOnce(new Error("Permission denied"));
    await expect(discoverScopedVoting(meetingId, sessionId, () => true))
      .rejects.toThrow("Permission denied");
  });
});
