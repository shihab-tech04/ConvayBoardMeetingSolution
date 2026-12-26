import React from "react";
import { GenPage } from "../../components/pages/GeneratedTablePage";
import type { PageCfg, KpiDef, TableRow } from "../modulePageUtils";
import { fc, BADGE } from "../modulePageUtils";
import { ROW_VIEW } from "../../data/modulePageConfigs";
import { buildDecisionRegisterFilters } from "./decisionRegisterView";
import { buildResolutionRegisterFilters, resolutionSourceMeetingId } from "./resolutionRegisterView";
import { buildActionRegisterFilters, isActionClosed, isActionOpen, countOverdueActions, todayInLocalTime } from "./actionRegisterView";
import { buildAttendanceRegisterFilters } from "./attendanceRegisterView";
import { ScopedConflictRegisterPage } from "./ScopedConflictRegisterPage";
import {
  RESOLUTION_DRAWER_COLS,
  DECISION_DRAWER_COLS,
  ACTION_DRAWER_COLS,
  ATTENDANCE_DRAWER_COLS,
} from "../boardMeetingDrawerSchemas";
import { ScopedArchiveRegisterFrame, useScopedArchiveRegister } from "./ScopedArchiveRegisterFrame";
import { withRegisterOptions } from "./scopedArchiveRegisters";

// ─── Resolution Register ────────────────────────────────────────────────────

export function ResolutionRegisterPage() {
  const registry = useScopedArchiveRegister("resolutions");

  const rows: TableRow[] = registry.items.map(r => ({ ...r, source_meeting: resolutionSourceMeetingId(r), id: r.id }));

  const kpis: KpiDef[] = [
    { label: "Total Resolutions", value: String(rows.length),                                                   tone: "primary" },
    { label: "Adopted",           value: String(rows.filter(r => r.approval_status === "Adopted").length),      tone: "success" },
    { label: "Draft",             value: String(rows.filter(r => r.approval_status === "Draft").length),        tone: "warning" },
    { label: "Rejected",          value: String(rows.filter(r => r.approval_status === "Rejected").length),     tone: "error"   },
  ];

  const cfg: PageCfg = {
    title: "Resolution Register",
    desc:  "Formal register of all resolutions passed by board and committee meetings.",
    cols: [
      fc("resolution_title", "Resolution Title",  { headerKey: "headers.meetingTitle" }),
      fc("source_meeting",   "Source Meeting",    { headerKey: "headers.meetingId" }),
      fc("proposed_by",      "Proposed By",       { headerKey: "headers.submittedBy" }),
      fc("vote_result",      "Vote Result",       { headerKey: "headers.type" }),
      fc("effective_date",   "Effective Date",    { headerKey: "headers.date" }),
      BADGE("approval_status", "Status"),
    ],
    mobileCardMapping: {
      primary:    "resolution_title",
      identifier: "resolution_id",
      meta:       ["source_meeting", "proposed_by", "resolution_type"],
      status:     "approval_status",
      date:       "effective_date",
    },
    filters: withRegisterOptions(buildResolutionRegisterFilters(rows), registry.options),
    dataLoading: registry.loading && !registry.options,
    tableRefreshing: registry.loading,
    hideStatusTabs: true,
    onRemoteQueryChange: registry.onQuery,
    remoteSearchMaxLength: 200,
    showExport: registry.canExport,
    showPrint: registry.canPrint,
    onExport: () => void registry.prepare("export", cfg.title, cfg.cols),
    onPrint: () => void registry.prepare("print", cfg.title, cfg.cols),
    dataError: registry.error,
    onDataRetry: registry.refresh,
    actions: ROW_VIEW,
    drawerTitle: "Resolution Details",
    drawerCols: RESOLUTION_DRAWER_COLS,
    rows,
    kpis: registry.loading || registry.error ? [] : kpis,
    searchPlaceholder: "Search resolutions",
  };
  return <ScopedArchiveRegisterFrame state={registry}><GenPage cfg={cfg} /></ScopedArchiveRegisterFrame>;
}

// ─── Decision Register ──────────────────────────────────────────────────────

export function DecisionRegisterPage() {
  const registry = useScopedArchiveRegister("decisions");

  const rows: TableRow[] = registry.items.map(d => ({ ...d, id: d.id }));

  const kpis: KpiDef[] = [
    { label: "Total Decisions",  value: String(rows.length),                                                           tone: "primary" },
    { label: "In Progress",      value: String(rows.filter(r => r.implementation_status === "In Progress").length),    tone: "warning" },
    { label: "Completed",        value: String(rows.filter(r => r.implementation_status === "Completed").length),      tone: "success" },
  ];

  const cfg: PageCfg = {
    title: "Decision Register",
    desc:  "Formal register of all decisions made by board and committee meetings.",
    cols: [
      fc("decision_title",        "Decision",               { headerKey: "headers.meetingTitle" }),
      fc("source_meeting",        "Meeting",                { headerKey: "headers.meetingId" }),
      fc("decision_owner",        "Owner",                  { headerKey: "headers.submittedBy" }),
      fc("effective_date",        "Effective Date",         { headerKey: "headers.date" }),
      BADGE("implementation_status", "Implementation"),
      BADGE("approval_status",    "Status"),
    ],
    mobileCardMapping: {
      primary:    "decision_title",
      identifier: "decision_id",
      meta:       ["source_meeting", "decision_owner"],
      status:     "implementation_status",
      date:       "effective_date",
    },
    filters: withRegisterOptions(buildDecisionRegisterFilters(rows), registry.options),
    dataLoading: registry.loading && !registry.options,
    tableRefreshing: registry.loading,
    hideStatusTabs: true,
    onRemoteQueryChange: registry.onQuery,
    remoteSearchMaxLength: 200,
    showExport: registry.canExport,
    showPrint: registry.canPrint,
    onExport: () => void registry.prepare("export", cfg.title, cfg.cols),
    onPrint: () => void registry.prepare("print", cfg.title, cfg.cols),
    dataError: registry.error,
    onDataRetry: registry.refresh,
    actions: ROW_VIEW,
    drawerTitle: "Decision Details",
    drawerCols: DECISION_DRAWER_COLS,
    rows,
    kpis: registry.loading || registry.error ? [] : kpis,
    searchPlaceholder: "Search decisions",
  };
  return <ScopedArchiveRegisterFrame state={registry}><GenPage cfg={cfg} /></ScopedArchiveRegisterFrame>;
}

// ─── Action Register ────────────────────────────────────────────────────────

export function ActionRegisterPage() {
  const registry = useScopedArchiveRegister("actions");
  const today = todayInLocalTime(new Date());

  const rows: TableRow[] = registry.items.map(a => ({ ...a, id: a.id }));

  const overdue = countOverdueActions(rows, today);

  const kpis: KpiDef[] = [
    { label: "Total Actions",  value: String(rows.length),                                                         tone: "primary" },
    { label: "Open",           value: String(rows.filter(r => isActionOpen(r)).length),    tone: "warning" },
    { label: "Completed",      value: String(rows.filter(r => isActionClosed(r)).length),    tone: "success" },
    { label: "Overdue",        value: String(overdue),                                                             tone: "error"   },
  ];

  const cfg: PageCfg = {
    title: "Action Register",
    desc:  "Formal register of all action items arising from board and committee meetings.",
    cols: [
      fc("action_title",         "Action",          { headerKey: "headers.meetingTitle" }),
      fc("source_meeting",       "Source Meeting",  { headerKey: "headers.meetingId" }),
      fc("assigned_to",          "Assignee",        { headerKey: "headers.submittedBy" }),
      fc("due_date",             "Due Date",        { headerKey: "headers.date" }),
      fc("progress",             "Progress",        { headerKey: "headers.totalEntry" }),
      BADGE("implementation_status", "Status"),
    ],
    mobileCardMapping: {
      primary:    "action_title",
      identifier: "action_id",
      meta:       ["source_meeting", "assigned_to", "priority"],
      status:     "implementation_status",
      date:       "due_date",
    },
    filters: withRegisterOptions(buildActionRegisterFilters(rows), registry.options),
    dataLoading: registry.loading && !registry.options,
    tableRefreshing: registry.loading,
    hideStatusTabs: true,
    onRemoteQueryChange: registry.onQuery,
    remoteSearchMaxLength: 200,
    showExport: registry.canExport,
    showPrint: registry.canPrint,
    onExport: () => void registry.prepare("export", cfg.title, cfg.cols),
    onPrint: () => void registry.prepare("print", cfg.title, cfg.cols),
    dataError: registry.error,
    onDataRetry: registry.refresh,
    actions: ROW_VIEW,
    drawerTitle: "Action Item Details",
    drawerCols: ACTION_DRAWER_COLS,
    rows,
    kpis: registry.loading || registry.error ? [] : kpis,
    searchPlaceholder: "Search actions",
  };
  return <ScopedArchiveRegisterFrame state={registry}><GenPage cfg={cfg} /></ScopedArchiveRegisterFrame>;
}

// ─── Attendance Register ────────────────────────────────────────────────────

export function AttendanceRegisterPage() {
  const registry = useScopedArchiveRegister("attendance");

  const rows: TableRow[] = registry.items.map(a => ({ ...a }));

  const kpis: KpiDef[] = [
    { label: "Total Records",     value: String(rows.length),                                                              tone: "primary" },
    { label: "Present",           value: String(rows.filter(r => r.check_in_time).length),                                tone: "success" },
    { label: "Quorum Eligible",   value: String(rows.filter(r => r.quorum_eligible === "Yes").length),                    tone: "neutral" },
    { label: "Signed",            value: String(rows.filter(r => r.signed === "Yes").length),                             tone: "neutral" },
  ];

  const cfg: PageCfg = {
    title: "Attendance Register",
    desc:  "Record of meeting attendance and quorum status for all board and committee meetings.",
    cols: [
      fc("participant_name", "Participant",     { headerKey: "headers.meetingTitle" }),
      fc("meeting_id",       "Meeting",         { headerKey: "headers.meetingId" }),
      fc("attendance_mode",  "Mode",            { headerKey: "headers.totalEntry" }),
      fc("check_in_time",    "Join & Leave",    { headerKey: "headers.date" }),
      fc("quorum_eligible",  "Quorum",          { headerKey: "headers.submittedBy" }),
      BADGE("signed",        "Status"),
    ],
    mobileCardMapping: {
      primary:    "participant_name",
      identifier: "attendance_id",
      meta:       ["meeting_id", "designation", "role"],
      status:     "signed",
      date:       "check_in_time",
    },
    filters: withRegisterOptions(buildAttendanceRegisterFilters(rows), registry.options),
    dataLoading: registry.loading && !registry.options,
    tableRefreshing: registry.loading,
    hideStatusTabs: true,
    onRemoteQueryChange: registry.onQuery,
    remoteSearchMaxLength: 200,
    showExport: registry.canExport,
    showPrint: registry.canPrint,
    onExport: () => void registry.prepare("export", cfg.title, cfg.cols),
    onPrint: () => void registry.prepare("print", cfg.title, cfg.cols),
    dataError: registry.error,
    onDataRetry: registry.refresh,
    actions: ROW_VIEW,
    drawerTitle: "Attendance Details",
    drawerCols: ATTENDANCE_DRAWER_COLS,
    rows,
    kpis: registry.loading || registry.error ? [] : kpis,
    searchPlaceholder: "Search attendance records",
  };
  return <ScopedArchiveRegisterFrame state={registry}><GenPage cfg={cfg} /></ScopedArchiveRegisterFrame>;
}

// ─── Conflict Register ──────────────────────────────────────────────────────

export function ConflictRegisterPage() { return <ScopedConflictRegisterPage />; }
