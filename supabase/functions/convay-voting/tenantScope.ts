/** Minimal tenant-safe meeting identity lookup used by the voting Edge function. */
export type SavedMeetingRow = {
  record_id: string;
  tenant_id: string | null;
  payload: { meeting_id?: string; id?: string };
};

export function meetingLookupParams(meetingId: string): URLSearchParams {
  if (!/^[A-Za-z0-9_-]{1,180}$/.test(meetingId)) throw new Error("Invalid meeting identity");
  return new URLSearchParams({
    select: "record_id,tenant_id,payload",
    entity_key: "eq.bms.meetings",
    or: "(record_id.eq." + meetingId + ",payload->>meeting_id.eq." + meetingId + ",payload->>id.eq." + meetingId + ")",
    limit: "2",
  });
}

export function uniqueSavedMeeting(rows: SavedMeetingRow[], requestedId: string): SavedMeetingRow | null {
  if (!Array.isArray(rows) || rows.length > 1) throw new Error("Ambiguous meeting identity");
  const meeting = rows[0];
  if (!meeting) return null;
  const canonicalId = meeting.payload?.meeting_id ?? meeting.payload?.id;
  if (!meeting.record_id || !canonicalId || !/^[A-Za-z0-9_-]{1,180}$/.test(canonicalId)
      || ![meeting.record_id, meeting.payload.meeting_id, meeting.payload.id].includes(requestedId)) {
    throw new Error("Inconsistent saved meeting identity");
  }
  return meeting;
}
