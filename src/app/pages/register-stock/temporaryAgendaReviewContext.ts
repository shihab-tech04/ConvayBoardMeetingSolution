import type { AgendaSubmission, Meeting, LiveMeetingSession } from "../../data/boardMeetingData";
type Agenda = Pick<AgendaSubmission,"is_temporary"|"meeting_id">;
type Source = Pick<Meeting,"id"|"meeting_id"|"approval_status">;
type Session = Pick<LiveMeetingSession,"meeting_id"|"session_status">;
const CLOSED = new Set(["Awaiting Minutes","Completed","Closed","Minutes Under Review","Minutes Approved","Minutes Published","Archived"]);
/** Presentation and preflight only. SQL remains authoritative for the review
 * transaction; a database-level temporary-specific guard is still required. */
export function temporaryAgendaReviewContext(item:Agenda, meetings:readonly Source[], sessions:readonly Session[]) {
  if (!item.is_temporary) return {ready:true,reason:""};
  if (!item.meeting_id?.trim()) return {ready:false,reason:"Temporary agenda source meeting is unavailable."};
  const matching=meetings.filter(m=>m.id===item.meeting_id||m.meeting_id===item.meeting_id);
  if(matching.length!==1) return {ready:false,reason:"Temporary agenda source meeting is unavailable or ambiguous."};
  const meeting=matching[0];
  const related=sessions.filter(s=>s.meeting_id===meeting.id||s.meeting_id===meeting.meeting_id);
  if(!CLOSED.has(meeting.approval_status) || !related.length || related.some(s=>s.session_status!=="ended")) {
    return {ready:false,reason:"Temporary agendas can only be reviewed after the source meeting and every live session have ended."};
  }
  return {ready:true,reason:""};
}
