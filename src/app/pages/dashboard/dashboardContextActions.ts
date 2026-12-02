import type { LiveMeetingEntryAction } from "../meetings/LiveMeetingWorkspace";

/**
 * HM-08 dashboard context actions.
 *
 * Live controls open the existing live workspace with the correct entry action.
 * Other operations navigate to the authoritative management workflow; do not
 * falsely advertise that clicking a dashboard button approves or mutates SQL.
 * Authorization and status transitions remain server enforced.
 */
export type DashboardMeetingDestination =
  | { kind: "live"; entryAction: LiveMeetingEntryAction; label: string }
  | { kind: "route"; path: string; label: string }
  | { kind: "details"; label: string };

const LIVE_ENTRIES: Record<string, { entryAction: LiveMeetingEntryAction; label: string }> = {
  start: { entryAction: "start_meeting", label: "Start meeting" },
  start_meeting: { entryAction: "start_meeting", label: "Start meeting" },
  join: { entryAction: "join_meeting", label: "Join meeting" },
  join_meeting: { entryAction: "join_meeting", label: "Join meeting" },
  rejoin: { entryAction: "rejoin_meeting", label: "Rejoin meeting" },
  rejoin_meeting: { entryAction: "rejoin_meeting", label: "Rejoin meeting" },
  continue_meeting: { entryAction: "continue_meeting", label: "Continue meeting" },
  resume_meeting: { entryAction: "resume_meeting", label: "Resume meeting" },
  resume_break: { entryAction: "resume_after_break", label: "Resume after break" },
  resume_after_break: { entryAction: "resume_after_break", label: "Resume after break" },
  resume_adjourned: { entryAction: "continue_meeting", label: "Resume adjourned meeting" },
  resume_adjourned_meeting: { entryAction: "continue_meeting", label: "Resume adjourned meeting" },
};

/** Exact existing meeting record, with a safe list fallback for an absent ID. */
export function meetingRecordPath(meetingId: string): string {
  const id = meetingId.trim();
  return id ? `/meetings/${encodeURIComponent(id)}/record` : "/meetings/all-meetings";
}

export function resolveDashboardMeetingDestination(
  actionId: string,
  meetingId: string,
): DashboardMeetingDestination {
  const live = LIVE_ENTRIES[actionId];
  if (live && meetingId.trim()) return { kind: "live", ...live };

  const recordPath = meetingRecordPath(meetingId);
  switch (actionId) {
    case "prepare_minutes":
    case "review_minutes":
    case "publish_minutes":
      return {
        kind: "route",
        path: "/archive-reports/minutes",
        label:
          actionId === "prepare_minutes"
            ? "Prepare minutes"
            : actionId === "publish_minutes"
              ? "Publish minutes"
              : "Review minutes",
      };
    case "action_followup":
    case "assign_action_item":
      return { kind: "route", path: "/governance/action-items", label: actionId === "assign_action_item" ? "Assign action item" : "Action follow-up" };
    case "record_attendance":
    case "verify_quorum":
    case "end_meeting":
      return meetingId.trim()
        ? { kind: "live", entryAction: "continue_meeting", label: "Open live meeting" }
        : { kind: "route", path: "/meetings/all-meetings", label: "Manage meeting" };
    case "meeting_feedback":
    case "archive_meeting":
      return meetingId.trim()
        ? { kind: "route", path: recordPath, label: actionId === "archive_meeting" ? "Archive meeting" : "Meeting feedback" }
        : { kind: "route", path: "/meetings/all-meetings", label: "Manage meeting" };
    case "approve":
    case "reject":
    case "request_revision":
    case "review_meeting":
      return { kind: "route", path: "/meetings/meeting-overview", label: "Review meeting approval" };
    case "continue_setup":
    case "submit_for_approval":
    case "schedule_meeting":
    case "publish":
    case "publish_meeting":
    case "edit":
    case "manage_participants":
    case "manage_rsvp":
      return { kind: "route", path: "/meetings/all-meetings", label: "Manage meeting" };
    case "view_record":
      return meetingId.trim()
        ? { kind: "route", path: recordPath, label: "View meeting record" }
        : { kind: "details", label: "View details" };
    case "create_next_meeting":
      return { kind: "route", path: "/meetings/all-meetings?create=1", label: "Create next meeting" };
    default:
      return { kind: "details", label: "View details" };
  }
}
