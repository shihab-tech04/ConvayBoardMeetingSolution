import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { isRSVPParticipantActor, resolveRSVPIdentity } from "../app/pages/return-register/rsvpIdentity";

const meeting = { meeting_id: "MTG-1", meeting_title: "Board Meeting" };
const member = { meeting_id: "MTG-1", participant_id: "P-1", name: "A. Member" };
const input = {
  meeting_id: "MTG-1", participant_name: "A. Member",
  response: "Accepted", response_date: "2028-02-29",
};
const page = readFileSync("src/app/pages/return-register/RSVPManagementPage.tsx", "utf8");

describe("WS-A RSVP meeting/participant identity and SQL read-state guard", () => {
  it("persists canonical meeting and participant IDs and approved response", () => {
    expect(resolveRSVPIdentity(input, [meeting], [member])).toEqual({
      meeting_id: "MTG-1", meeting_title: "Board Meeting",
      participant_id: "P-1", participant_name: "A. Member",
      response: "Accepted", response_date: "2028-02-29",
    });
  });

  it("rejects an unknown meeting instead of persisting a free-text orphan", () => {
    expect(() => resolveRSVPIdentity(input, [], [member])).toThrow("meeting is missing");
  });

  it("rejects a participant linked to a different meeting", () => {
    expect(() => resolveRSVPIdentity(input, [meeting], [
      { ...member, meeting_id: "MTG-OTHER" },
    ])).toThrow("participant is missing");
  });

  it("rejects ambiguous meeting keys or duplicate participant names for one meeting", () => {
    expect(() => resolveRSVPIdentity(input, [meeting, meeting], [member])).toThrow("meeting is missing or ambiguous");
    expect(() => resolveRSVPIdentity(input, [meeting], [
      member, { ...member, participant_id: "P-2" },
    ])).toThrow("participant is missing or ambiguous");
  });

  it("rejects a missing canonical participant ID", () => {
    expect(() => resolveRSVPIdentity(input, [meeting], [
      { ...member, participant_id: "" },
    ])).toThrow("participant is missing");
  });

  it("accepts only an exact non-empty authenticated invitee identity", () => {
    expect(isRSVPParticipantActor("user-1", "user-1")).toBe(true);
    expect(isRSVPParticipantActor(" user-1 ", "user-1")).toBe(true);
    expect(isRSVPParticipantActor("", "user-1")).toBe(false);
    expect(isRSVPParticipantActor("user-1", "user-2")).toBe(false);
    expect(isRSVPParticipantActor("user-1", null)).toBe(false);
  });

  it("uses the revisioned SQL gateway for invitation and invitee response writes", () => {
    expect(page).toContain('action: "queue"');
    expect(page).toContain('action: "read_invitations"');
    expect(page).toContain('action: "retry"');
    expect(page).toContain('action: "read_my_rsvp"');
    expect(page).toContain('action: "respond"');
    expect(page).toContain("requestId: crypto.randomUUID()");
    expect(page).toContain("isRSVPParticipantActor(currentUser.id");
    expect(page).not.toContain("deliveryReg.add(");
    expect(page).not.toContain("updateRSVP(");
    expect(page).not.toContain("participantReg.add(");
    expect(page).not.toContain("syncParticipantAndLink");
  });

  it("reuses one alternate request ID across retries", () => {
    const start = page.indexOf("const requestId = alternateRequestId.current ?? crypto.randomUUID();");
    const end = page.indexOf("await retrySources();", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const assignment = page.slice(start, end);
    expect(assignment).toContain("requestId,");
    expect(assignment).not.toContain("requestId: crypto.randomUUID()");
  });

  it("routes identity-bound alternates through SQL and keeps leave approval fail-closed", () => {
    const lifecycle = readFileSync("src/app/services/meetings/preMeetingLifecycleService.ts", "utf8");
    const auth = readFileSync("src/app/services/supabase/convayAuth.ts", "utf8");
    expect(page).toContain('action === "assign_alternate"');
    expect(page).toContain("assignAlternateAtomic");
    expect(page).toContain("Active Company Member Name or Email");
    expect(lifecycle).toContain("convayAuth.assignMeetingAlternate");
    expect(lifecycle).toContain("convayAuth.revokeMeetingAlternate");
    expect(auth).toContain("/rest/v1/rpc/convay_assign_meeting_alternate");
    expect(auth).toContain("/rest/v1/rpc/convay_revoke_meeting_alternate");
    expect(page).toContain("Leave approval requires an approved server workflow");
    expect(page).toContain("A proxy or alternate cannot be saved as free text");
    expect(page).toContain("RSVP responses are created from the canonical meeting roster");
    expect(page).toContain("RSVP changes require the revisioned invitee response workflow");
  });
});
