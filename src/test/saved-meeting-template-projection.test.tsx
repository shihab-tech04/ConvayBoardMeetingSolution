import React from "react";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { cloneStepFromCatalog } from "../app/pages/meetings/templateEngine/meetingStepCatalog";
import { projectSavedMeetingTemplate, selectSavedTemplateSteps, mayViewSavedTemplate, savedTemplateValue } from "../app/pages/meetings/templateEngine/savedMeetingTemplate";
import { SavedMeetingTemplatePanel } from "../app/pages/meetings/templateEngine/SavedMeetingTemplatePanel";

const before = cloneStepFromCatalog("MT-01", []);
const live = cloneStepFromCatalog("MT-26", [before]);
const after = cloneStepFromCatalog("MT-34", [before, live]);
const custom = cloneStepFromCatalog("MT-41", [before, live, after], { title: "Custom closure", phase: "post_meeting" });
const key = "custom_closure_answer";
custom.sections[0].fields.push({ id: key, key, label: "Closure note", uiType: "text", sqlType: "text", width: "full", required: false });
const record = {
  template_id: "original-template", template_revision: 2, template_title: "Approved board template", created_by: "organizer-id",
  template_snapshot_json: JSON.stringify({ steps: [before, live, custom, after] }),
  custom_fields_json: JSON.stringify({ [key]: "Persisted custom answer", unknown_field: "Must not display" }),
};
describe("Saved meeting template lifecycle readback", () => {
  it("retains frozen order and phase-specific custom steps instead of loading the newest template", () => {
    const view = projectSavedMeetingTemplate(record);
    expect(view.status).toBe("ready");
    if (view.status !== "ready") throw new Error("invalid fixture");
    expect(view.revision).toBe(2);
    expect(selectSavedTemplateSteps(view, ["during_meeting"]).map(s => s.step.id)).toEqual([live.id]);
    expect(selectSavedTemplateSteps(view, ["post_meeting"]).map(s => s.step.id)).toEqual([custom.id, after.id]);
    expect(view.answers[key]).toBe("Persisted custom answer");
    expect(view.answers.unknown_field).toBeUndefined();
  });
  it("shows the saved custom answer in the post-meeting view, not in the live-only view", () => {
    const view = render(<SavedMeetingTemplatePanel meeting={record} phases={["post_meeting"]} />);
    const region = screen.getByRole("region", { name: "Saved Meeting Template" });
    expect(within(region).getByText(/Approved board template/)).toBeInTheDocument();
    expect(within(region).getByText("Persisted custom answer")).toBeInTheDocument();
    expect(within(region).queryByText("Must not display")).not.toBeInTheDocument();
    view.rerender(<SavedMeetingTemplatePanel meeting={record} phases={["during_meeting"]} />);
    expect(screen.queryByText("Persisted custom answer")).not.toBeInTheDocument();
  });
  it.each([{ template_revision: 0 }, { template_id: undefined }, { custom_fields_json: "[]" }, { template_snapshot_json: "{}" }])("fails closed for invalid snapshot %j", change => {
    expect(projectSavedMeetingTemplate({ ...record, ...change }).status).toBe("invalid");
  });
  it("preserves legacy meetings and typed false/zero values", () => {
    expect(projectSavedMeetingTemplate({}).status).toBe("legacy");
    expect(savedTemplateValue(false)).toBe("No");
    expect(savedTemplateValue(0)).toBe("0");
    expect(savedTemplateValue(undefined)).toBe("Not recorded");
  });
  it("requires verified management scope and does not accept names or unverified access", () => {
    const access = { loaded: true, error: null, is_super_admin: false, effective_permissions: ["mtg_view", "mtg_update"] };
    expect(mayViewSavedTemplate(record, "organizer-id", access)).toBe(true);
    expect(mayViewSavedTemplate(record, "Someone Else", access)).toBe(false);
    expect(mayViewSavedTemplate(record, "organizer-id", { ...access, loaded: false })).toBe(false);
    expect(mayViewSavedTemplate(record, "organizer-id", { ...access, effective_permissions: ["mtg_view"] })).toBe(false);
  });
});
