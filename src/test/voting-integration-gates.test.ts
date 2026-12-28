import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { blocksMeetingEndForVoting, requiresScopedVoting, unverifiedLocalRecusals } from "../app/pages/meetings/votingIntegrationGates";

describe("Scoped meeting voting release gates", () => {
  it("activates company voting and independently verified Quick Meeting gateways in the actual Pages build", () => {
    const workflow = readFileSync(".github/workflows/convay-pages.yml", "utf8");
    expect(workflow).toContain('VITE_CONVAY_TRANSACTIONAL_VOTING_ENABLED: "true"');
    expect(workflow).toContain('VITE_CONVAY_QUICK_MEETING_ENABLED: "true"');
    expect(workflow).toContain('"quick_meeting":true');
    expect(workflow).toContain('release.get("quick_meeting") is not True');
    expect(workflow).toContain('/functions/v1/convay-quick-meeting');
    expect(workflow).toContain('"transactional_voting":true');
    expect(workflow).toContain('release.get("transactional_voting") is not True');
    expect(workflow).toContain('/functions/v1/convay-voting');
  });
  it("keeps the legacy path while the release flag is off or discovery confirms legacy", () => {
    expect(requiresScopedVoting(false, "pending")).toBe(false);
    expect(requiresScopedVoting(false, "company")).toBe(false);
    expect(requiresScopedVoting(true, "legacy")).toBe(false);
  });
  it("requires the scoped path while discovery is pending and for company meetings", () => {
    expect(requiresScopedVoting(true, "pending")).toBe(true);
    expect(requiresScopedVoting(true, "company")).toBe(true);
  });
  const ready = { required: true, hasUnavailableStudioSnapshots: false, hasUnverifiedRecusals: false, workspaceAvailable: true, busy: false, pending: false, hasOpenRound: false };
  it("permits ending only after the scoped workspace and agenda are confirmed and voting is settled", () => {
    expect(blocksMeetingEndForVoting(ready)).toBe(false);
    expect(blocksMeetingEndForVoting({ ...ready, hasUnavailableStudioSnapshots: true })).toBe(true);
    expect(blocksMeetingEndForVoting({ ...ready, hasUnverifiedRecusals: true })).toBe(true);
    expect(blocksMeetingEndForVoting({ ...ready, workspaceAvailable: false })).toBe(true);
    expect(blocksMeetingEndForVoting({ ...ready, busy: true })).toBe(true);
    expect(blocksMeetingEndForVoting({ ...ready, pending: true })).toBe(true);
    expect(blocksMeetingEndForVoting({ ...ready, hasOpenRound: true })).toBe(true);
  });
  it("does not change legacy meeting closure", () => {
    expect(blocksMeetingEndForVoting({ ...ready, required: false, workspaceAvailable: false, pending: true, hasOpenRound: true })).toBe(false);
  });
  it("keeps local recusal evidence pending until the exact agenda and participant are confirmed", () => {
    const local = { "AG-1": ["voter-1", "voter-2"], "AG-2": ["voter-1"] };
    const verified = [{ agendaId: "AG-1", voterId: "voter-1" }];
    expect(unverifiedLocalRecusals(local, verified)).toEqual({ "AG-1": ["voter-2"], "AG-2": ["voter-1"] });
    expect(local["AG-1"]).toEqual(["voter-1", "voter-2"]);
    expect(unverifiedLocalRecusals(local, [])).toEqual(local);
  });
  it("fails closed on malformed local recusal data", () => {
    expect(Object.keys(unverifiedLocalRecusals(null as never, []))).toHaveLength(1);
    expect(Object.keys(unverifiedLocalRecusals({ "AG-1": "invalid" } as never, []))).toHaveLength(1);
  });
});
