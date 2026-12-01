import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { cloneStepFromCatalog } from "../app/pages/meetings/templateEngine/meetingStepCatalog";
import { projectSavedMeetingTemplate, selectSavedTemplateSteps, mayViewSavedTemplate, savedTemplateValue } from "../app/pages/meetings/templateEngine/savedMeetingTemplate";
import { SavedMeetingTemplatePanel } from "../app/pages/meetings/templateEngine/SavedMeetingTemplatePanel";
import { liveTemplateRoute, preTemplateActions, postTemplateAction } from "../app/pages/meetings/templateEngine/savedTemplateActions";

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


describe("Saved template native action routing", () => {
  it.each([
    ["MT-26", "start"], ["MT-27", "participants"], ["MT-28", "participants"],
    ["MT-29", "participants"], ["MT-30", "agenda"], ["MT-31", "motions"],
    ["MT-32", "decisions"], ["MT-33", "end"],
  ])("maps %s to the existing live entry point %s", (id, target) => {
    expect(liveTemplateRoute(cloneStepFromCatalog(id, []))?.target).toBe(target);
  });
  it.each([
    ["MT-34", "prepare_minutes"], ["MT-35", "review_minutes"], ["MT-36", "review_minutes"],
    ["MT-37", "publish_minutes"], ["MT-38", "action_followup"], ["MT-39", "meeting_feedback"], ["MT-40", "archive_meeting"],
  ])("maps %s to the existing post-meeting action %s", (id, action) => {
    expect(postTemplateAction(cloneStepFromCatalog(id, []))).toBe(action);
  });
  it("rejects wrong phases, unknown or edited handlers and unimplemented custom steps", () => {
    expect(liveTemplateRoute({ ...live, handler: "delete" })).toBeUndefined();
    expect(liveTemplateRoute({ ...live, phase: "post_meeting" })).toBeUndefined();
    expect(postTemplateAction({ ...after, capabilityStatus: "backend_required" })).toBeUndefined();
    expect(postTemplateAction({ ...after, catalogId: "constructor" })).toBeUndefined();
    expect(postTemplateAction(custom)).toBeUndefined();
  });
  it("renders only configured phase actions and invokes the provided native callback on click", () => {
    const open = vi.fn();
    const view = render(<SavedMeetingTemplatePanel meeting={record} phases={["post_meeting"]} renderAction={step => {
      const action = postTemplateAction(step);
      return action ? <button onClick={() => open(action)}>Open {step.title}</button> : null;
    }} />);
    expect(screen.queryByRole("button", { name: "Open Start Meeting" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open Custom closure" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open Prepare Minutes" }));
    expect(open).toHaveBeenCalledExactlyOnceWith("prepare_minutes");
    view.rerender(<SavedMeetingTemplatePanel meeting={{ ...record, template_snapshot_json: "invalid" }} phases={["post_meeting"]} renderAction={() => <button>Must not open</button>} />);
    expect(screen.queryByRole("button", { name: "Must not open" })).not.toBeInTheDocument();
  });
});

describe("Saved invitation-stage native routing", () => {
  it.each([
    ["MT-17", ["approve"]],
    ["MT-18", ["schedule_meeting", "publish_meeting"]],
    ["MT-19", ["send_invitations"]],
    ["MT-20", ["manage_rsvp"]],
    ["MT-21", ["confirm_participants"]],
    ["MT-22", ["publish_board_pack"]],
    ["MT-23", ["track_acknowledgements"]],
    ["MT-24", ["send_reminders"]],
    ["MT-25", ["resolve_readiness"]],
  ] as const)("maps %s only to existing native actions", (id, actions) => {
    expect(preTemplateActions(cloneStepFromCatalog(id, []))).toEqual(actions);
  });
  it("rejects wrong phase, unsupported steps, altered handlers and unknown catalog entries", () => {
    const invite = cloneStepFromCatalog("MT-19", []);
    expect(preTemplateActions({ ...invite, phase: "planning" })).toEqual([]);
    expect(preTemplateActions({ ...invite, capabilityStatus: "backend_required" })).toEqual([]);
    expect(preTemplateActions({ ...invite, handler: "delete" })).toEqual([]);
    expect(preTemplateActions({ ...invite, catalogId: "constructor" })).toEqual([]);
    expect(preTemplateActions(custom)).toEqual([]);
  });
});
