import React from "react";
import type { ComponentType, CSSProperties } from "react";
import {
  CheckSquare, FileCheck, Eye, Users, AlertTriangle, FileText, Zap,
} from "lucide-react";
import type { ColDef, TableRow, FilterDef, MobileCardMapping, TableCellValue } from "../../modulePageUtils";

// ── Types ──────────────────────────────────────────────────────────────────────

export type TaskType   = "Approval" | "Review" | "Vote" | "RSVP" | "Declaration" | "Action";
export type TaskStatus = "Pending" | "In Progress" | "Overdue" | "Completed";

export interface DashTask {
  id: string;
  sourceId: string;
  sourceType: "meeting" | "agenda-item" | "board-pack" | "rsvp" | "declaration" | "minutes" | "action-item" | "document";
  meetingId?: string;
  title: string;
  description: string;
  type: TaskType;
  relatedMeeting: string;
  dueDate: string;
  dueLabel: string;
  status: TaskStatus;
}

// ── Task-type icons & descriptions ─────────────────────────────────────────────

export const TASK_ICONS: Record<TaskType, ComponentType<{ size?: number; strokeWidth?: number; style?: CSSProperties }>> = {
  Approval:    FileCheck,
  Review:      Eye,
  Vote:        CheckSquare,
  RSVP:        Users,
  Declaration: AlertTriangle,
  Action:      Zap,
};

export const TASK_DESCRIPTIONS: Record<TaskType, string> = {
  Approval:    "Approval required",
  Review:      "Review required",
  Vote:        "Your vote is required",
  RSVP:        "Attendance confirmation needed",
  Declaration: "Declaration required",
  Action:      "Action item assigned",
};

// ── Cell renderers ─────────────────────────────────────────────────────────────

export function TaskCell(_: TableCellValue, row: TableRow) {
  const type = String(row.type ?? "") as TaskType;
  const title = String(row.title ?? "");
  const description = String(row._description ?? TASK_DESCRIPTIONS[type] ?? "");
  const Icon = TASK_ICONS[type] ?? FileText;
  return (
    <div className="task-cell">
      <span className="task-cell__icon" aria-hidden="true">
        <Icon size={14} strokeWidth={2} style={{ color: "var(--color-primary)", opacity: 0.75 }} />
      </span>
      <span className="task-cell__body">
        <span className="task-cell__title">{title}</span>
        <span className="task-cell__sub">{description}</span>
      </span>
    </div>
  );
}

export function DueCell(_: TableCellValue, row: TableRow) {
  const dueLabel = String(row.dueLabel ?? "");
  const dueDate  = String(row.dueDate  ?? "");
  if (!dueDate || dueLabel === "—") {
    return <span className="card-table__cell-text card-table__cell-text--compact card-table__td--muted">No due date</span>;
  }
  const exactDate = new Date(dueDate + "T12:00:00").toLocaleDateString("en-GB", {
    day: "numeric", month: "short", year: "numeric",
  });
  const isOverdue = dueLabel.toLowerCase().startsWith("overdue");
  return (
    <span className="due-cell">
      <span className={`due-cell__urgency${isOverdue ? " due-cell__urgency--overdue" : ""}`}>{dueLabel}</span>
      <span className="due-cell__exact">Due: {exactDate}</span>
    </span>
  );
}

// ── Helpers ────────────────────────────────────────────────────────────────────

export function isOver(due: string, today: string) {
  return due !== "" && due < today;
}

export function getDueState(dueDate: string, today: string, weekEnd: string): string {
  if (!dueDate) return "No Due Date";
  if (dueDate < today)   return "Overdue";
  if (dueDate === today)  return "Due Today";
  if (dueDate <= weekEnd) return "Due Soon";
  return "Later";
}

type Tone = "primary" | "success" | "warning" | "error" | "neutral";
export function quietWhenZero(val: number, activeTone: Tone): Tone {
  return val === 0 ? "neutral" : activeTone;
}

// ── Column definitions & table config ──────────────────────────────────────────

export const COLS: ColDef[] = [
  { type: "col", col: { key: "title",          label: "Task",                     renderCell: TaskCell } },
  { type: "col", col: { key: "relatedMeeting", label: "Related Meeting / Record", truncate: "long" } },
  { type: "col", col: { key: "type",           label: "Type",                     truncate: "compact", badge: true } },
  { type: "col", col: { key: "dueLabel",       label: "Due",                      truncate: "compact", renderCell: DueCell } },
  { type: "col", col: { key: "status",         label: "Status",                   badge: true, truncate: "compact" } },
];

export const TASKS_PER_PAGE = 10;

export const EMPTY_FILTERS = { type: "", dueState: "", status: "", meeting: "" };

export const FILTER_DEFS: FilterDef[] = [
  {
    key: "type", label: "Task Type", type: "select",
    options: ["", "Approval", "Review", "Vote", "RSVP", "Declaration", "Action"],
  },
  {
    key: "dueState", label: "Due State", type: "select",
    options: ["", "Overdue", "Due Today", "Due Soon", "Later", "No Due Date"],
  },
  {
    key: "status", label: "Status", type: "select",
    options: ["", "Pending", "In Progress", "Completed"],
  },
  { key: "meeting", label: "Related Meeting", type: "text" },
];

export const MOBILE_MAPPING: MobileCardMapping = {
  primary:    "title",
  identifier: "type",
  meta:       ["relatedMeeting"],
  status:     "status",
  date:       "dueLabel",
};

export const DRAWER_COLUMNS = [
  { key: "title",          label: "Task" },
  { key: "type",           label: "Task Type" },
  { key: "status",         label: "Status" },
  { key: "dueLabel",       label: "Due Urgency" },
  { key: "dueDate",        label: "Due Date" },
  { key: "relatedMeeting", label: "Related Meeting / Record" },
  { key: "_description",   label: "Description" },
];

export const DRAWER_CTA: Record<string, string> = {
  Approval:    "Open Approval",
  Review:      "Review Document",
  Vote:        "Cast Vote",
  RSVP:        "Confirm Attendance",
  Declaration: "Submit Declaration",
  Action:      "Open Action Item",
};

export function docTaskCta(taskId: string): string {
  if (taskId.startsWith("doc-apv-")) return "Open for Approval";
  if (taskId.startsWith("doc-ack-")) return "Open to Acknowledge";
  return "Open Document";
}
