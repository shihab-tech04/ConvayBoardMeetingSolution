import { describe, expect, it, vi } from "vitest";
import {
  assertMeetingApprovalConfiguration,
  isMeetingApprovalReviewReached,
  meetingApprovalSchedulingBlocker,
  readMeetingApprovalRecord,
} from "../app/pages/return-register/meetingApprovalPrerequisite";

describe("MT-17 meeting approval prerequisite", () => {
  it.each([true, "true", "yes", " YES ", " TRUE "])("blocks direct scheduling for required sign-off (%s)", required => {
    expect(meetingApprovalSchedulingBlocker({ require_pre_schedule_signoff: required }))
      .toContain("Save the meeting as a draft");
  });
  it.each([false, "false", "no", undefined])("preserves direct scheduling without required sign-off (%s)", required => {
    expect(meetingApprovalSchedulingBlocker({ require_pre_schedule_signoff: required })).toBeUndefined();
  });
  it("cannot bypass persisted sign-off by omitting or clearing the form value", () => {
    for (const value of [undefined, false, "false"]) {
      expect(meetingApprovalSchedulingBlocker(
        { require_pre_schedule_signoff: value }, { require_pre_schedule_signoff: true },
      )).toContain("saved draft requires approval");
    }
    expect(meetingApprovalSchedulingBlocker({}, { require_pre_schedule_signoff: "yes" })).toContain("saved draft requires approval");
    expect(meetingApprovalSchedulingBlocker({}, { require_pre_schedule_signoff: false })).toBeUndefined();
  });
  it("recognizes the final saved step of a dynamic meeting rather than assuming five steps", () => {
    const template_snapshot_json = JSON.stringify({ steps: [{ id: "approval-config" }, { id: "review" }] });
    expect(isMeetingApprovalReviewReached({ draft_current_step: "0", template_snapshot_json })).toBe(false);
    expect(isMeetingApprovalReviewReached({ draft_current_step: "1", template_snapshot_json })).toBe(true);
    expect(isMeetingApprovalReviewReached({ draft_current_step: "2", template_snapshot_json })).toBe(false);
  });
  it("preserves the classic review threshold and rejects missing or corrupt dynamic snapshots", () => {
    expect(isMeetingApprovalReviewReached({ draft_current_step: "4" })).toBe(true);
    expect(isMeetingApprovalReviewReached({ draft_current_step: "3" })).toBe(false);
    expect(isMeetingApprovalReviewReached({ draft_current_step: "4", template_id: "tpl" })).toBe(false);
    expect(isMeetingApprovalReviewReached({ draft_current_step: "4", template_snapshot_json: "bad" })).toBe(false);
  });
  it("verifies persisted configuration rather than treating a write acknowledgment as readback", () => {
    const expected = { require_pre_schedule_signoff: true, approver_guidance: "Chairperson Only", approval_submission_note: "Review budget" };
    expect(() => assertMeetingApprovalConfiguration({ ...expected, require_pre_schedule_signoff: "true" }, expected)).not.toThrow();
    expect(() => assertMeetingApprovalConfiguration({ ...expected, approver_guidance: "Board Secretariat" }, expected)).toThrow(/readback did not match/);
    expect(() => assertMeetingApprovalConfiguration({}, expected)).toThrow(/readback did not match/);
  });
  it("reads the exact RLS-filtered meeting record and revision", async () => {
    const row = { record_id: "MTG-01", tenant_id: "tenant-a", revision: 3, payload: { id: "MTG-01", approval_status: "Pending Approval" } };
    const request = vi.fn().mockResolvedValue({ ok: true, json: async () => [row] });
    await expect(readMeetingApprovalRecord(request, "MTG-01")).resolves.toEqual(row);
    expect(request.mock.calls[0][0]).toContain("entity_key=eq.bms.meetings");
    expect(request.mock.calls[0][0]).toContain("record_id=eq.MTG-01");
  });
  it("rejects inaccessible, ambiguous, stale-ID and invalid-revision readback", async () => {
    const row = { record_id: "MTG-01", tenant_id: "tenant-a", revision: 3, payload: { id: "MTG-01" } };
    for (const rows of [[], [row, row], [{ ...row, payload: { id: "MTG-02" } }], [{ ...row, revision: 0 }]]) {
      await expect(readMeetingApprovalRecord(vi.fn().mockResolvedValue({ ok: true, json: async () => rows }), "MTG-01")).rejects.toThrow();
    }
    await expect(readMeetingApprovalRecord(vi.fn().mockResolvedValue({ ok: false }), "MTG-01")).rejects.toThrow(/verify meeting approval state/);
  });
});
