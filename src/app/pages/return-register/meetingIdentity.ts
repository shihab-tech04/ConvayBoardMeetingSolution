import { MEETING_TYPES } from "../../data/boardMeetingData";

export interface MeetingIdentity {
  meeting_title: string;
  meeting_type: string;
  committee: string;
}

export function normalizeMeetingIdentity(values: Record<string, unknown>): MeetingIdentity {
  return {
    meeting_title: String(values.meeting_title ?? "").trim(),
    meeting_type: String(values.meeting_type ?? "").trim(),
    committee: String(values.committee ?? "").trim(),
  };
}

export function validateMeetingIdentity(identity: MeetingIdentity): string[] {
  const errors: string[] = [];
  if (!identity.meeting_title) errors.push("Meeting title is required");
  if (!identity.meeting_type) errors.push("Meeting type is required");
  else if (!MEETING_TYPES.includes(identity.meeting_type)) errors.push("Select a valid meeting type");
  if (!identity.committee) errors.push("Governance body is required");
  return errors;
}

/** The meeting picker supplies the canonical governance record ID in committee.
 * C15's hosted binding guard consumes the same ID as governance_body_id.
 * Derive both server fields from one selection; never accept a second,
 * independently supplied governance reference. */
export function meetingGovernanceReference(committee: unknown): { committee: string; governance_body_id: string } {
  const bodyId = String(committee ?? "").trim();
  return { committee: bodyId, governance_body_id: bodyId };
}
