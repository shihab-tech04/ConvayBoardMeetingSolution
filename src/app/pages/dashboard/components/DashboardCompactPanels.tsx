import React, { useMemo } from "react";
import {
  Activity, AlertTriangle, BarChart2, BookOpen,
  CheckCircle2, FileText, ListChecks, Radio,
} from "lucide-react";
import type { Meeting, AgendaSubmission } from "../../../data/boardMeetingData";
import { timeAgo } from "../dateUtils";

export type UrgentTask = {
  id: string;
  title: string;
  context: string;
  dueLabel: string;
  type: string;
  action: string;
  isOverdue: boolean;
};

export interface MyTasksOverviewSectionProps {
  tasks: UrgentTask[];
  navigate: (path: string) => void;
  onTaskAction: (task: UrgentTask) => void;
}

export function MyTasksOverviewSection({ tasks, navigate, onTaskAction }: MyTasksOverviewSectionProps) {
  return (
    <div className="dash-compact-card">
      <div className="dash-compact-header">
        <span className="dash-compact-header__title">
          <ListChecks size={14} strokeWidth={1.75} style={{ color: "var(--color-primary)" }} />
          My Tasks
          {tasks.length > 0 && (
            <span className="dash-compact-header__count" style={{ fontVariantNumeric: "tabular-nums" }}>{tasks.length}</span>
          )}
        </span>
        <button type="button" className="dash-compact-header__viewall" onClick={() => navigate("/home/my-tasks")}>
          View all
        </button>
      </div>

      <div className="dash-compact-list">
        {tasks.length === 0 ? (
          <div className="dash-compact-empty">
            <CheckCircle2 size={26} strokeWidth={1.5} style={{ opacity: 0.25, margin: "0 auto 8px", display: "block" }} />
            <p>All caught up</p>
          </div>
        ) : tasks.map((t, i) => {
          const isLast = i === tasks.length - 1;
          return (
            <div
              key={t.id}
              role="button"
              tabIndex={0}
              onClick={() => onTaskAction(t)}
              onKeyDown={e => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onTaskAction(t);
                }
              }}
              className={`dash-compact-row${isLast ? " dash-compact-row--last" : ""}`}
            >
              <div className="dash-compact-row__body">
                <div className="dash-compact-row__title">{t.title}</div>
                <div className="dash-compact-row__meta">
                  <span className="dash-compact-row__meta-main">{t.context}</span>
                </div>
              </div>
              <span
                className={`dash-compact-row__due${t.isOverdue ? " dash-compact-row__due--overdue" : ""}`}
                style={{ fontVariantNumeric: "tabular-nums" }}
              >
                {t.dueLabel}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export interface AgendaProgressPanelProps {
  meetings: Meeting[];
  agendas: AgendaSubmission[];
  navigate: (path: string) => void;
}

export function AgendaProgressPanel({ meetings, agendas, navigate }: AgendaProgressPanelProps) {
  const items = useMemo(() => {
    const seen = new Set<string>();
    return meetings
      .filter(m => {
        const mid = String(m.meeting_id ?? m.id ?? "");
        if (seen.has(mid)) return false;
        seen.add(mid);
        return true;
      })
      .map(m => {
        const mid    = String(m.meeting_id ?? m.id ?? "");
        const title  = String(m.meeting_title ?? "");
        const status = String(m.approval_status ?? m.status ?? "");
        const mItems = agendas.filter(a => String(a.meeting_id ?? "") === mid || String(a.meeting_title ?? "") === title);
        if (mItems.length === 0) return null;
        const total    = mItems.length;
        const approved = mItems.filter(a => ["Approved", "Adopted"].includes(String(a.approval_status ?? ""))).length;
        const pending  = mItems.filter(a => ["Pending", "Pending Approval"].includes(String(a.approval_status ?? ""))).length;
        const isLive   = ["In Progress", "Paused", "On Break"].includes(status);
        const pct      = total > 0 ? Math.round((approved / total) * 100) : 0;
        const barColor = pct === 100 ? "var(--color-success)" : pct >= 60 ? "var(--color-primary)" : "var(--color-warning)";
        return { mid, title, total, approved, pending, pct, status, isLive, barColor };
      })
      .filter(Boolean)
      .slice(0, 8) as { mid: string; title: string; total: number; approved: number; pending: number; pct: number; status: string; isLive: boolean; barColor: string }[];
  }, [meetings, agendas]);

  return (
    <div className="dash-compact-card">
      <div className="dash-compact-header">
        <span className="dash-compact-header__title">
          <BookOpen size={14} strokeWidth={1.75} style={{ color: "var(--color-primary)" }} />
          Agenda Progress
        </span>
        <button type="button" className="dash-compact-header__viewall" onClick={() => navigate("/agenda-documents/agenda-management")}>
          View all
        </button>
      </div>

      <div className="dash-compact-list">
        {items.length === 0 ? (
          <div className="dash-compact-empty">
            <BookOpen size={26} strokeWidth={1.5} style={{ opacity: 0.25, margin: "0 auto 8px", display: "block" }} />
            <p>No agenda records</p>
          </div>
        ) : items.map((item, i) => (
          <div
            key={item.mid}
            role="button"
            tabIndex={0}
            onClick={() => navigate("/agenda-documents/agenda-management")}
            onKeyDown={e => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                navigate("/agenda-documents/agenda-management");
              }
            }}
            className={`dash-compact-row dash-compact-row--agenda${i === items.length - 1 ? " dash-compact-row--last" : ""}`}
          >
            <div className="dash-compact-row__body">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, marginBottom: 5 }}>
                <div className="dash-compact-row__title">{item.title}</div>
                <span style={{
                  fontSize: 12,
                  fontWeight: 700,
                  flexShrink: 0,
                  fontVariantNumeric: "tabular-nums",
                  color: item.pct === 100 ? "var(--color-success)" : "var(--color-text-primary)",
                }}>{item.pct}%</span>
              </div>
              <div className="dash-compact-progress">
                <div className="dash-compact-progress__track">
                  <div
                    className="dash-compact-progress__bar"
                    style={{
                      width: `${item.pct}%`,
                      background: item.pct === 100 ? "var(--color-success)" : "var(--color-primary)",
                    }}
                  />
                </div>
              </div>
              <div className="dash-compact-row__meta" style={{ marginTop: 4 }}>
                <span style={{ fontVariantNumeric: "tabular-nums" }}>
                  {item.isLive
                    ? `${item.approved} of ${item.total} items completed`
                    : `${item.approved} of ${item.total} items approved`}
                </span>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export type UpdateItem = {
  id: string;
  text: string;
  sub: string;
  time: string;
  dot: string;
  icon?: React.ElementType;
};

export interface RecentUpdatesPanelProps {
  updates: UpdateItem[];
  navigate: (path: string) => void;
}

const DOT_COLORS: Record<string, string> = {
  success: "var(--color-success)",
  warning: "var(--color-warning)",
  error:   "var(--color-error)",
  primary: "var(--color-primary)",
  neutral: "var(--color-text-secondary)",
  live:    "var(--color-success)",
};

const DOT_BG: Record<string, string> = {
  success: "var(--color-success-bg)",
  warning: "var(--color-warning-bg)",
  error:   "var(--color-error-bg)",
  primary: "var(--color-primary-alpha-8)",
  neutral: "var(--color-surface-secondary)",
  live:    "var(--color-success-bg)",
};

const UPDATE_ICONS: Record<string, React.ElementType> = {
  success: CheckCircle2,
  warning: Activity,
  primary: FileText,
  neutral: BarChart2,
  error:   AlertTriangle,
  live:    Radio,
};

export function RecentUpdatesPanel({ updates, navigate }: RecentUpdatesPanelProps) {
  return (
    <div className="dash-compact-card">
      <div className="dash-compact-header">
        <span className="dash-compact-header__title">
          <Activity size={14} strokeWidth={1.75} style={{ color: "var(--color-primary)" }} />
          Recent Updates
        </span>
        <button type="button" className="dash-compact-header__viewall" onClick={() => navigate("/archive-reports/meeting-archive")}>
          View all
        </button>
      </div>

      <div className="dash-compact-list">
        {updates.length === 0 ? (
          <div className="dash-compact-empty">
            <Activity size={26} strokeWidth={1.5} style={{ opacity: 0.25, margin: "0 auto 8px", display: "block" }} />
            <p>No recent updates</p>
          </div>
        ) : updates.map((u, i) => {
          const Icon = u.icon ?? UPDATE_ICONS[u.dot] ?? Activity;
          const isLast = i === updates.length - 1;
          const isSemantic = u.dot === "warning" || u.dot === "error";
          return (
            <div
              key={u.id}
              role="button"
              tabIndex={0}
              onClick={() => navigate("/archive-reports/meeting-archive")}
              onKeyDown={e => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  navigate("/archive-reports/meeting-archive");
                }
              }}
              className={`dash-compact-row${isLast ? " dash-compact-row--last" : ""}`}
            >
              <div style={{
                width: 28, height: 28, borderRadius: 7, flexShrink: 0,
                background: isSemantic ? (DOT_BG[u.dot] ?? DOT_BG.neutral) : "var(--color-surface-secondary, var(--color-primary-alpha-4))",
                border: "1px solid var(--color-border)",
                display: "flex", alignItems: "center", justifyContent: "center",
              }}>
                <Icon size={13} strokeWidth={1.75} style={{ color: isSemantic ? (DOT_COLORS[u.dot] ?? DOT_COLORS.neutral) : "var(--color-text-secondary)" }} />
              </div>
              <div className="dash-compact-row__body">
                <div className="dash-compact-row__title">{u.text}</div>
                {u.sub && <div className="dash-compact-row__meta"><span className="dash-compact-row__meta-main">{u.sub}</span></div>}
              </div>
              <span className="dash-compact-row__time" style={{ fontVariantNumeric: "tabular-nums" }}>{timeAgo(u.time)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
