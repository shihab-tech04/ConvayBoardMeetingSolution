import { describe, expect, it } from "vitest";
import { matchesFrozenTemplateReadback } from "../app/pages/return-register/meetingTemplateReadback";
import { cloneStepFromCatalog } from "../app/pages/meetings/templateEngine/meetingStepCatalog";
import type { SubmissionTemplateMetadata } from "../app/services/meetings/submissionIntentRecovery";

const live = cloneStepFromCatalog("MT-26", []);
const after = cloneStepFromCatalog("MT-34", [live]);
const frozen: SubmissionTemplateMetadata = {
  template_id: "template-1",
  template_revision: 4,
  template_title: "Board meeting",
  template_key: "board_meeting",
  template_snapshot_json: JSON.stringify({ steps: [live, after] }),
  custom_fields_json: JSON.stringify({ notes: "Approved plan", count: 0, confirmed: false, tags: ["A", "B"] }),
};
const record = { ...frozen, template_revision: "4" };

describe("Immutable meeting template submission readback", () => {
  it("accepts the exact persisted layout and typed answers regardless of JSON object key ordering", () => {
    expect(matchesFrozenTemplateReadback(record, frozen)).toBe(true);
    expect(matchesFrozenTemplateReadback({
      ...record,
      custom_fields_json: JSON.stringify({ tags: ["A", "B"], confirmed: false, count: 0, notes: "Approved plan" }),
    }, frozen)).toBe(true);
  });

  it.each([
    { template_id: "wrong-template" },
    { template_revision: 5 },
    { template_key: "other" },
    { template_title: "Different title" },
    { template_snapshot_json: undefined },
    { template_snapshot_json: "invalid JSON" },
    { template_snapshot_json: JSON.stringify({ steps: [after, live] }) },
    { template_snapshot_json: JSON.stringify({ steps: [{ ...live, title: "Changed step" }, after] }) },
    { custom_fields_json: undefined },
    { custom_fields_json: "{}" },
    { custom_fields_json: JSON.stringify({ notes: "Approved plan", count: "0", confirmed: false, tags: ["A", "B"] }) },
    { custom_fields_json: JSON.stringify({ notes: "Approved plan", count: 0, confirmed: false, tags: ["B", "A"] }) },
    { custom_fields_json: JSON.stringify({ notes: "Approved plan", count: 0, confirmed: false, tags: ["A", "B"], extra: 1 }) },
  ])("rejects incomplete or changed persisted data: %j", (change) => {
    expect(matchesFrozenTemplateReadback({ ...record, ...change }, frozen)).toBe(false);
  });

  it("fails closed without valid frozen metadata even if a matching ID is available", () => {
    expect(matchesFrozenTemplateReadback(record, undefined)).toBe(false);
    expect(matchesFrozenTemplateReadback(record, { template_id: "template-1", template_revision: 4 })).toBe(false);
    expect(matchesFrozenTemplateReadback(record, { ...frozen, custom_fields_json: "[]" })).toBe(false);
  });

  it("accepts a legitimately empty saved custom answer object but not a missing value", () => {
    const expected = { ...frozen, custom_fields_json: "{}" };
    expect(matchesFrozenTemplateReadback({ ...record, custom_fields_json: "{}" }, expected)).toBe(true);
    expect(matchesFrozenTemplateReadback({ ...record, custom_fields_json: undefined }, expected)).toBe(false);
  });
});
