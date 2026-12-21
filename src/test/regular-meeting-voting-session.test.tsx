import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../app/services/supabase/regularMeetingVoting", () => ({
  discoverScopedVoting: vi.fn(),
  submitScopedVote: vi.fn(),
}));

import { discoverScopedVoting, submitScopedVote, type VotingDiscovery } from "../app/services/supabase/regularMeetingVoting";
import { useRegularMeetingVoting } from "../app/pages/meetings/useRegularMeetingVoting";

const discover = vi.mocked(discoverScopedVoting);
const submit = vi.mocked(submitScopedVote);
beforeEach(() => {
  discover.mockReset();
  submit.mockReset();
  discover.mockImplementation(async (meetingId, sessionId) => ({
    kind: "company", tenantId: "tenant-1", meetingId, sessionId,
    motions: [], rounds: [], policies: [], eligibleAgendaIds: [],
    quorumMet: true, canManage: true,
  } as unknown as VotingDiscovery));
});

describe("Regular meeting voting session isolation", () => {
  it("starts discovery for a new session even while the previous command is unresolved", async () => {
    submit.mockReturnValue(new Promise(() => {}));
    const { result, rerender } = renderHook(
      ({ meeting, session }) => useRegularMeetingVoting(true, meeting, session, "actor-1", "permissions"),
      { initialProps: { meeting: "MEETING-1", session: "SESSION-1" } },
    );
    await waitFor(() => expect(result.current.mode).toBe("company"));
    act(() => {
      void result.current.execute({ action: "close", roundId: "round-1", requestId: "request_1234567890" });
    });
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    rerender({ meeting: "MEETING-2", session: "SESSION-2" });
    await waitFor(() => expect(discover).toHaveBeenCalledWith("MEETING-2", "SESSION-2", expect.any(Function)));
    await waitFor(() => expect(result.current.workspace?.meetingId).toBe("MEETING-2"));
  });

  it("does not discover or submit when scoped voting is disabled", async () => {
    const { result } = renderHook(() => useRegularMeetingVoting(false, "MEETING-1", "SESSION-1", "actor-1", "permissions"));
    expect(result.current.mode).toBe("legacy");
    expect(discover).not.toHaveBeenCalled();
    expect(await result.current.execute({ action: "close", roundId: "round-1", requestId: "request_1234567890" })).toBe(false);
    expect(submit).not.toHaveBeenCalled();
  });
});
