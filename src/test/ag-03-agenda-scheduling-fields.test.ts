import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { agendaDurationInput, validateAgendaDuration, agendaDurationPayload } from "../app/components/agenda/agendaSchedulingFields";
describe("AG-03 agenda scheduling metadata", () => {
  it("round trips existing minute and combined-hour values", () => {
    expect(agendaDurationInput("1h 30m")).toBe("90");
    expect(agendaDurationInput("45 min")).toBe("45");
    expect(agendaDurationPayload("90")).toBe("90 min");
  });
  it("allows an optional parent duration without inventing a time", () => {
    expect(validateAgendaDuration("", false)).toBeUndefined();
    expect(agendaDurationPayload("")).toBe("");
    expect(validateAgendaDuration("", true)).toBeDefined();
  });
  it("validates exact integer duration and existing 480-minute UI boundary", () => {
    for (const bad of ["0","-1","1.5","abc","481","30 minutes"]) expect(validateAgendaDuration(bad,true)).toBeDefined();
    for (const good of ["1","30","480"]) expect(validateAgendaDuration(good,true)).toBeUndefined();
  });
  it("wires parent and child input fields to save and reload", () => {
    const source = readFileSync("src/app/components/agenda/AgendaFormModal.tsx","utf8");
    for (const id of ["afm-priority","afm-voting","afm-parent-duration","afm-child-priority","afm-child-voting"]) expect(source).toContain(id);
    expect(source).toContain("priority: pf.priority, voting_required: pf.voting_required");
    expect(source).toContain("priority: cf.priority, voting_required: cf.voting_required, updated_at");
    expect(source).toContain("estimated_duration: dur, voting_required: cf.voting_required");
    expect(source).toContain("duration_mins: agendaDurationInput(existing?.estimated_duration)");
  });
});
