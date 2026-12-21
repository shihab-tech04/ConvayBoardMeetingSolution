import { describe, expect, it } from "vitest";
import { blocksMeetingEndForVoting, requiresScopedVoting } from "../app/pages/meetings/votingIntegrationGates";

describe("Scoped meeting voting release gates", () => {
  it("keeps the legacy path while the release flag is off or discovery confirms legacy", () => {
    expect(requiresScopedVoting(false, "pending")).toBe(false);
    expect(requiresScopedVoting(false, "company")).toBe(false);
    expect(requiresScopedVoting(true, "legacy")).toBe(false);
  });
  it("requires the scoped path while discovery is pending and for company meetings", () => {
    expect(requiresScopedVoting(true, "pending")).toBe(true);
    expect(requiresScopedVoting(true, "company")).toBe(true);
  });
  const ready = { required: true, hasUnavailableStudioSnapshots: false, workspaceAvailable: true, busy: false, pending: false, hasOpenRound: false };
  it("permits ending only after the scoped workspace and agenda are confirmed and voting is settled", () => {
    expect(blocksMeetingEndForVoting(ready)).toBe(false);
    expect(blocksMeetingEndForVoting({ ...ready, hasUnavailableStudioSnapshots: true })).toBe(true);
    expect(blocksMeetingEndForVoting({ ...ready, workspaceAvailable: false })).toBe(true);
    expect(blocksMeetingEndForVoting({ ...ready, busy: true })).toBe(true);
    expect(blocksMeetingEndForVoting({ ...ready, pending: true })).toBe(true);
    expect(blocksMeetingEndForVoting({ ...ready, hasOpenRound: true })).toBe(true);
  });
  it("does not change legacy meeting closure", () => {
    expect(blocksMeetingEndForVoting({ ...ready, required: false, workspaceAvailable: false, pending: true, hasOpenRound: true })).toBe(false);
  });
});
