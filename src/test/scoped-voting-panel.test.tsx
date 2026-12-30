import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ScopedVotingPanel } from "../app/pages/meetings/ScopedVotingPanel";
import type { RegularMeetingVoting } from "../app/pages/meetings/useRegularMeetingVoting";

vi.mock("../app/services/supabase/regularMeetingVoting", () => ({
  newVotingRequestId: () => "vote_12345678901234567890123456789012",
}));

const execute = vi.fn();
const refresh = vi.fn();
const props = { agendaId: "agenda-1", actorId: "actor-1", actorName: "Member", participants: [] };
const base = {
  mode: "company", workspace: null, error: null, busy: false,
  pending: null, refresh, execute,
};
const panel = (v: unknown) => <ScopedVotingPanel {...props} voting={v as RegularMeetingVoting} />;
beforeEach(() => { execute.mockReset(); refresh.mockReset(); });

describe("Scoped voting panel", () => {
  it("fails closed when the authoritative workspace is unavailable", () => {
    render(panel(base));
    expect(screen.getByRole("status").textContent).toContain("Authoritative voting session unavailable");
    expect(screen.queryByRole("button", { name: "Motion" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open Vote" })).toBeNull();
  });

  it("prevents motion and vote creation without confirmed quorum", () => {
    const workspace = { quorumMet: false, eligibleAgendaIds: ["agenda-1"], motions: [], rounds: [], policies: [], canManage: true };
    render(panel({ ...base, workspace }));
    expect(screen.getByText(/Voting requires server-confirmed quorum/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Motion" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Open Vote" }).hasAttribute("disabled")).toBe(true);
  });

  it("does not enable ballot choices when the server denies casting", () => {
    const round = { state: "Open", roundId: "round-1", motionId: "motion-1", method: "Secret Ballot", policyId: "p", policyVersion: 1, myRecorded: false, canCast: false };
    const workspace = { quorumMet: true, eligibleAgendaIds: ["agenda-1"], motions: [], rounds: [round], policies: [], canManage: false };
    render(panel({ ...base, workspace }));
    for (const name of ["For", "Against", "Abstain"]) {
      const button = screen.getByRole("button", { name });
      expect(button.hasAttribute("disabled")).toBe(true);
      fireEvent.click(button);
    }
    expect(execute).not.toHaveBeenCalled();
    expect(screen.getByText(/individual choices and live totals are sealed/)).toBeTruthy();
  });

  it("submits one scoped cast command for an eligible voter", () => {
    const round = { state: "Open", roundId: "round-1", motionId: "motion-1", method: "Secret Ballot", policyId: "p", policyVersion: 1, myRecorded: false, canCast: true };
    const workspace = { quorumMet: true, eligibleAgendaIds: ["agenda-1"], motions: [], rounds: [round], policies: [], canManage: false };
    render(panel({ ...base, workspace }));
    fireEvent.click(screen.getByRole("button", { name: "For" }));
    expect(execute).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledWith({ action: "cast", roundId: "round-1", choice: "For", requestId: "vote_12345678901234567890123456789012" });
  });
});
