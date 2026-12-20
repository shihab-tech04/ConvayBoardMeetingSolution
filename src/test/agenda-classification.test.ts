import { describe, expect, it } from "vitest";
import { effectiveAgendaConfidentiality } from "../app/components/agenda/studio/agendaPermissionsAndApproval";

describe("agenda recipient classification", () => {
  it("uses the highest item classification and normalizes legacy values", () => {
    expect(effectiveAgendaConfidentiality(["Internal", "Confidential"])).toBe("Confidential");
    expect(effectiveAgendaConfidentiality(["Internal", "Restricted", "Public"])).toBe("Strictly Confidential");
    expect(effectiveAgendaConfidentiality(["Public", undefined])).toBe("Public");
    expect(effectiveAgendaConfidentiality([])).toBe("");
  });
});
