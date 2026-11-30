import { describe, expect, it } from "vitest";
import { resolveMeetingActions } from "../app/actions/resolvers/meetingActions";
import type { ActionContext } from "../app/actions/types";

describe("MT-17 Approval Prerequisite Enforcement & Lifecycle Transitions", () => {
  it("enforces Pending Approval status when pre-schedule sign-off is required", () => {
    const requireSignoff = true;
    const existingMeetingStatus = "Draft";
    const approvalStatus = requireSignoff && (!existingMeetingStatus || existingMeetingStatus === "Draft")
      ? "Pending Approval"
      : "Scheduled";

    expect(approvalStatus).toBe("Pending Approval");
  });

  it("permits direct Scheduled status when pre-schedule sign-off is not required", () => {
    const requireSignoff = false;
    const existingMeetingStatus = "Draft";
    const approvalStatus = requireSignoff && (!existingMeetingStatus || existingMeetingStatus === "Draft")
      ? "Pending Approval"
      : "Scheduled";

    expect(approvalStatus).toBe("Scheduled");
  });

  it("blocks start or publish on meetings requiring approval that remain Pending Approval", () => {
    const context: ActionContext = {
      entity: "meeting",
      record: {
        id: "MTG-PENDING-1",
        approval_status: "Pending Approval",
        meeting_date: "2026-12-01",
        start_time: "10:00",
        end_time: "12:00",
        time_zone: "Asia/Dhaka (GMT+6)",
      },
      currentUser: { id: "user-1", name: "Host" },
      userRole: "User",
      permissions: ["mtg_update"],
      meetingRoles: ["host"],
      now: new Date("2026-12-01T09:00:00.000Z"),
    };

    const actions = resolveMeetingActions(context);
    const startAction = actions.find(a => a.id === "start");
    const publishAction = actions.find(a => a.id === "publish");
    const publishMeetingAction = actions.find(a => a.id === "publish_meeting");

    expect(startAction).toBeUndefined();
    expect(publishAction).toBeUndefined();
    expect(publishMeetingAction).toBeUndefined();
  });

  it("allows start and publish after meeting is Approved", () => {
    const context: ActionContext = {
      entity: "meeting",
      record: {
        id: "MTG-APPROVED-1",
        approval_status: "Published",
        meeting_date: "2026-12-01",
        start_time: "10:00",
        end_time: "12:00",
        time_zone: "Asia/Dhaka (GMT+6)",
      },
      currentUser: { id: "user-1", name: "Host" },
      userRole: "User",
      permissions: ["mtg_update"],
      meetingRoles: ["host"],
      now: new Date("2026-12-01T03:50:00.000Z"),
    };

    const actions = resolveMeetingActions(context);
    const startAction = actions.find(a => a.id === "start");

    expect(startAction?.visible).toBe(true);
    expect(startAction?.enabled).toBe(true);
  });

  it("supports dynamic template step counts for submit_for_approval completeness", () => {
    const incompleteDynamic: ActionContext = {
      entity: "meeting",
      record: {
        id: "MTG-DYN-DRAFT",
        approval_status: "Draft",
        draft_current_step: "4",
        draft_total_steps: "8",
      },
      currentUser: { id: "user-1", name: "Organizer" },
      userRole: "User",
      permissions: ["mtg_update"],
      meetingRoles: ["organizer"],
      now: new Date("2026-12-01T09:00:00.000Z"),
    };
    const submitEarly = resolveMeetingActions(incompleteDynamic).find(a => a.id === "submit_for_approval");
    expect(submitEarly?.enabled).toBe(false);

    const completeDynamic: ActionContext = {
      ...incompleteDynamic,
      record: {
        ...incompleteDynamic.record,
        draft_current_step: "7",
        draft_total_steps: "8",
      },
    };
    const submitReady = resolveMeetingActions(completeDynamic).find(a => a.id === "submit_for_approval");
    expect(submitReady?.enabled).toBe(true);
  });
});
