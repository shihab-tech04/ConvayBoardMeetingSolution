import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bindEntityWorkspace, entityWorkspace, findArchiveMeeting, sameEntityWorkspace } from "../app/hooks/entityRecordScope";

const a = "11111111-1111-4111-8111-111111111111";
const b = "22222222-2222-4222-8222-222222222222";
describe("archive meeting workspace boundaries", () => {
  it("uses only SQL workspace metadata and never serializes it into a mutation", () => {
    const root = bindEntityWorkspace({ id: "root", tenant_id: b }, a);
    const local = bindEntityWorkspace({ id: "local" }, a);
    const other = bindEntityWorkspace({ id: "other", tenant_id: a }, b);
    const legacy = bindEntityWorkspace({ id: "legacy" }, null);
    expect(sameEntityWorkspace(root, local)).toBe(true);
    expect(sameEntityWorkspace(root, other)).toBe(false);
    expect(sameEntityWorkspace(root, legacy)).toBe(false);
    expect(sameEntityWorkspace(legacy, bindEntityWorkspace({ id: "old" }, null))).toBe(true);
    expect(sameEntityWorkspace({ id: "unknown" }, { id: "unknown" })).toBe(false);
    expect(entityWorkspace(bindEntityWorkspace({ id: "bad" }, "invalid"))).toBeUndefined();
    expect(JSON.stringify(root)).toBe('{"id":"root","tenant_id":"22222222-2222-4222-8222-222222222222"}');
    expect(entityWorkspace({ ...root })).toBeUndefined();
  });
  it("prefers canonical IDs and rejects ambiguous human references", () => {
    const rows = [{ id: "a", meeting_id: "M-1" }, { id: "b", meeting_id: "M-1" }, { id: "c", meeting_id: "M-2" }];
    expect(findArchiveMeeting(rows, "a")).toBe(rows[0]);
    expect(findArchiveMeeting(rows, "M-1")).toBeUndefined();
    expect(findArchiveMeeting(rows, "M-2")).toBe(rows[2]);
  });
  it("scopes every archive relation before matching references or changing records", () => {
    const page = readFileSync("src/app/pages/archive-reports/MeetingRecordPage.tsx", "utf8");
    for (const name of ["participantReg", "attendanceReg", "quorumEventReg", "agendaReg", "agendaLinks", "agendaDocLinks",
      "documentReg", "motionReg", "voteReg", "decisionReg", "resolutionReg", "actionReg", "minutesReg", "auditReg",
      "interactionReg", "sessionReg"]) expect(page).toContain(`const ${name} = scoped(${name}All)`);
    const auth = readFileSync("src/app/services/supabase/convayAuth.ts", "utf8");
    const registry = readFileSync("src/app/hooks/useEntityRegistry.ts", "utf8");
    expect(auth).toContain('select", `record_id,tenant_id,${selectCols}`');
    expect(registry).toContain('}, x.tenant_id)');
    expect(registry).toContain('bindEntityWorkspace(full, entityWorkspace(previous))');
  });
});
