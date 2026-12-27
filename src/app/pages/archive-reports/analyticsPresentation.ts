import { dg, fc, BADGE, type ColDef, type FilterDef, type KpiDef, type MobileCardMapping } from "../modulePageUtils";
import { MEETING_DRAWER_COLS, GOV_BODY_DRAWER_COLS, DECISION_DRAWER_COLS } from "../boardMeetingDrawerSchemas";
import type { ReportId, ReportResult } from "./scopedAnalytics";

type Presentation = {
  title: string; description: string; cols: ColDef[]; drawer: ColDef[]; fields: string[];
  dimensions: { key: string; label: string }[]; mobile: MobileCardMapping;
};
const meetingFields = ["meeting_id", "meeting_title", "meeting_type", "committee", "meeting_date", "mode", "agenda_count", "chairperson", "secretary", "quorum_forecast", "approval_status"];
const participationAttendanceFields = [
  "participant_count",
  "quorum_observed",
  "attendance_status",
  "current_present_count",
  "current_away_count",
  "current_left_count",
  "current_not_joined_count",
  "current_excused_count",
  "current_recused_count",
  "attendance_history_status",
  "recorded_present_people",
  "recorded_away_people",
];
const participationFields = [...meetingFields, ...participationAttendanceFields];
const participationDrawerCols: ColDef[] = [
  ...MEETING_DRAWER_COLS,
  dg("Recorded Attendance & Participation", [
    { key: "participant_count", label: "Distinct Participants" },
    { key: "quorum_observed", label: "Observed Quorum", badge: true },
    { key: "attendance_status", label: "Attendance Status", badge: true },
    { key: "current_present_count", label: "Current Present" },
    { key: "current_away_count", label: "Current Away" },
    { key: "current_left_count", label: "Current Left" },
    { key: "current_not_joined_count", label: "Not Joined" },
    { key: "current_excused_count", label: "Excused" },
    { key: "current_recused_count", label: "Recused" },
    { key: "attendance_history_status", label: "Attendance History", badge: true },
    { key: "recorded_present_people", label: "Recorded Present People" },
    { key: "recorded_away_people", label: "Recorded Away People" },
  ]),
];
const decisionFields = ["decision_id", "decision_title", "decision_type", "source_meeting", "agenda_item", "decision_owner", "effective_date",
  "implementation_deadline", "implementation_status", "approval_status", "created_at"];
const meetingDimensions = [{ key: "meeting_type", label: "Meeting Type" }, { key: "committee", label: "Committee" },
  { key: "meeting_year", label: "Meeting Year" }, { key: "approval_status", label: "Status" }];
const decisionDimensions = [{ key: "source_meeting", label: "Source Meeting" }, { key: "decision_owner", label: "Owner" },
  { key: "implementation_status", label: "Implementation" }, { key: "approval_status", label: "Status" }];
const meetingMobile = { primary: "meeting_title", identifier: "meeting_id", meta: ["committee", "meeting_type", "quorum_observed"],
  status: "approval_status", date: "meeting_date" };
const decisionMobile = { primary: "decision_title", identifier: "decision_id", meta: ["source_meeting", "decision_owner", "linked_actions"],
  status: "implementation_status", date: "effective_date" };
const meetingCols = () => [fc("meeting_title", "Meeting", { headerKey: "headers.meetingTitle" }),
  fc("committee", "Committee", { headerKey: "headers.committee" }), fc("meeting_date", "Date", { headerKey: "headers.date" })];
const decisionCols = () => [fc("decision_title", "Decision", { headerKey: "headers.meetingTitle" }),
  fc("source_meeting", "Meeting", { headerKey: "headers.meetingId" }), fc("decision_owner", "Owner", { headerKey: "headers.submittedBy" })];

export const ANALYTICS_PRESENTATION: Record<ReportId, Presentation> = {
  meeting_performance: {
    title: "Meeting Performance", description: "Analyse meeting completion rates, quorum compliance, and operational efficiency.",
    cols: [...meetingCols(), fc("agenda_count", "Agenda Items", { headerKey: "headers.totalEntry" }),
      fc("participant_count", "Participants", { headerKey: "headers.type" }), fc("quorum_observed", "Quorum", { headerKey: "headers.reason" }), BADGE("approval_status", "Status")],
    drawer: MEETING_DRAWER_COLS, fields: meetingFields, dimensions: meetingDimensions, mobile: meetingMobile,
  },
  participation: {
    title: "Participation Analytics", description: "Track member attendance, quorum compliance, and participation patterns across meetings.",
    cols: [
      ...meetingCols(),
      fc("mode", "Mode", { headerKey: "headers.type" }),
      fc("participant_count", "Participants", { headerKey: "headers.totalEntry" }),
      BADGE("attendance_status", "Attendance"),
      fc("current_present_count", "Present"),
      fc("current_away_count", "Away"),
      BADGE("attendance_history_status", "Attendance History"),
      fc("recorded_present_people", "Recorded Present"),
      fc("recorded_away_people", "Recorded Away"),
      fc("quorum_observed", "Quorum", { headerKey: "headers.reason" }),
      BADGE("approval_status", "Status"),
    ],
    drawer: participationDrawerCols,
    fields: participationFields,
    dimensions: [...meetingDimensions, { key: "mode", label: "Mode" }],
    mobile: { ...meetingMobile, meta: ["committee", "mode", "participant_count", "attendance_status", "current_present_count", "current_away_count"] },
  },
  governance: {
    title: "Governance Report", description: "Governance body performance, compliance, and activity overview.",
    cols: [fc("body_name", "Governance Body", { headerKey: "headers.meetingTitle" }), fc("body_type", "Type", { headerKey: "headers.meetingType" }),
      fc("chairperson", "Chairperson", { headerKey: "headers.submittedBy" }), fc("member_count", "Members", { headerKey: "headers.totalEntry" }),
      fc("meetings_held", "Meetings Held", { headerKey: "headers.type" }), fc("resolutions_passed", "Resolutions", { headerKey: "headers.reason" }), BADGE("status", "Status")],
    drawer: GOV_BODY_DRAWER_COLS, fields: ["body_id", "body_name", "body_type", "chairperson", "secretary", "member_count", "quorum_requirement", "voting_method", "establishment_date", "mandate", "created_at", "status"],
    dimensions: [{ key: "body_type", label: "Body Type" }, { key: "chairperson", label: "Chairperson" }, { key: "status", label: "Status" }],
    mobile: { primary: "body_name", identifier: "body_id", meta: ["body_type", "chairperson", "meetings_held"], status: "status", date: "establishment_date" },
  },
  decisions_actions: {
    title: "Decisions & Actions", description: "Track decision implementation progress and linked action item completion rates.",
    cols: [...decisionCols(), fc("effective_date", "Effective Date", { headerKey: "headers.date" }), fc("linked_actions", "Actions", { headerKey: "headers.totalEntry" }),
      fc("completed_actions", "Completed", { headerKey: "headers.type" }), BADGE("implementation_status", "Implementation")],
    drawer: DECISION_DRAWER_COLS, fields: decisionFields, dimensions: decisionDimensions, mobile: decisionMobile,
  },
  financial_resource_impact: {
    title: "Financial & Resource Impact", description: "Track decisions with financial implications and their implementation status.",
    cols: [...decisionCols(), fc("financial_impact", "Financial Impact", { headerKey: "headers.amount" }),
      fc("effective_date", "Effective Date", { headerKey: "headers.date" }), BADGE("implementation_status", "Status")],
    drawer: DECISION_DRAWER_COLS, fields: [...decisionFields, "financial_impact"], dimensions: decisionDimensions,
    mobile: { ...decisionMobile, meta: ["source_meeting", "decision_owner"], amount: "financial_impact" },
  },
};

/** Drawers retain the approved groups while omitting fields outside the report projection. */
export function reportDrawer(presentation: Presentation): ColDef[] {
  const fields = new Set(presentation.fields);
  return presentation.drawer.flatMap((col): ColDef[] => {
    if (col.type === "col") return fields.has(col.col.key) ? [col] : [];
    const cols = col.group.cols.filter(c => fields.has(c.key));
    return cols.length ? [{ type: "group", group: { ...col.group, cols } }] : [];
  });
}

export function reportFilters(report: ReportId, options?: ReportResult["options"]): FilterDef[] {
  const select = (key: string, label: string, values: string[] = []): FilterDef => ({ key, label, type: "select", options: ["All", ...values] });
  return [select("body_scope", "Governance Body", options?.bodies),
    ...ANALYTICS_PRESENTATION[report].dimensions.map(d => select(d.key, d.label, options?.dimensions?.[d.key])),
    { key: "from", label: "From Date", type: "date" }, { key: "to", label: "To Date", type: "date" }];
}

export function reportKpis(report: ReportId, result: ReportResult): KpiDef[] {
  const m = result.metrics, total = result.total;
  const k = (label: string, value: number | string, tone: KpiDef["tone"]): KpiDef => ({ label, value: String(value), tone });
  switch (report) {
    case "meeting_performance": return [k("Total Meetings", total, "primary"), k("Completed", m.completed, "success"),
      k("Scheduled", m.scheduled, "warning"), k("Cancelled", m.cancelled, "error"), k("Quorum Met", m.quorum_met, "neutral")];
    case "participation": {
      const known = total - m.unknown_participation;
      return [k("Total Meetings", total, "primary"), k("Total Participants", m.participants, "neutral"),
        k("Avg Per Meeting", known ? Math.round(m.participants / known) : "Unverified", "success"),
        k("In-Person", m.in_person, "warning"), k("Virtual", m.virtual, "neutral")];
    }
    case "governance": return [k("Governance Bodies", total, "primary"), k("Active", m.active, "success"),
      k("Total Meetings", m.meetings_held, "neutral"), k("Resolutions Adopted", m.resolutions_passed, "warning")];
    case "decisions_actions": return [k("Total Decisions", total, "primary"), k("Total Actions", m.actions, "neutral"),
      k("Implemented", m.implemented, "success"), k("Overdue Actions", m.overdue, "error")];
    case "financial_resource_impact": return [k("Decisions with Financial Impact", total, "primary"),
      k("Implemented", m.implemented, "success"), k("Pending Implementation", total - m.implemented, "warning")];
  }
}
