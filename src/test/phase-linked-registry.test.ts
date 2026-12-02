import { describe, expect, it } from "vitest";
import { parsePhaseLinkedRegistryRows as parse } from "../app/pages/meetings/templateEngine/phaseLinkedRegistry";

describe("Authoritative lifecycle linked registry rows", () => {
  it("preserves canonical registry identity over a stale payload alias", () => {
    expect(parse([{ record_id: "GOV-1", payload: { id: "STALE", body_name: "Committee" } }]))
      .toEqual([{ id: "GOV-1", body_name: "Committee" }]);
  });
  it("accepts an actual empty array", () => expect(parse([])).toEqual([]));
  it.each([
    ["non-array", {}],
    ["null", null],
    ["null row", [null]],
    ["missing record id", [{ payload: { id: "STALE" } }]],
    ["blank ID", [{ record_id: " ", payload: {} }]],
    ["surrounding whitespace", [{ record_id: " GOV-1 ", payload: {} }]],
    ["invalid payload", [{ record_id: "GOV-1", payload: [] }]],
    ["duplicate canonical ID", [{ record_id: "GOV-1", payload: {} }, { record_id: "GOV-1", payload: {} }]],
  ])("rejects %s", (_name, value) => {
    expect(() => parse(value)).toThrow(/Unable to load linked field options/);
  });
});
