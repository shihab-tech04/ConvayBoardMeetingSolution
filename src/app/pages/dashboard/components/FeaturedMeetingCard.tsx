import React from "react";
import { Calendar, MapPin, Monitor } from "lucide-react";
import { Button } from "../../../components/buttons/Button";
import { friendlyDate, friendlyTime } from "../dateUtils";

// ── Types ──────────────────────────────────────────────────────────────────────

export type EventType = "meeting" | "deadline" | "action" | "review";

export interface CalEvent {
  id: string;
  sourceId: string;
  sourceType: "meeting" | "board-pack" | "rsvp" | "action-item" | "minutes";
  meetingId?: string;
  title: string;
  date: string;
  time?: string;
  type: EventType;
  status: string;
  relatedMeeting: string;
  mode?: string;
  venue?: string;
}

export const TYPE_DOT: Record<EventType, string> = {
  meeting:  "var(--color-primary)",
  deadline: "var(--color-warning)",
  action:   "var(--color-text-secondary)",
  review:   "var(--color-success)",
};

export const TYPE_LABEL: Record<EventType, string> = {
  meeting:  "Meeting",
  deadline: "Deadline",
  action:   "Action",
  review:   "Review",
};

export const CAL_TABS = [
  { id: "month",  label: "Month"  },
  { id: "week",   label: "Week"   },
  { id: "agenda", label: "Agenda" },
];

export const LEGEND_TYPES: EventType[] = ["meeting", "deadline", "action", "review"];

export const IMMEDIATE_IDS = new Set([
  "start-meeting", "join-meeting", "rejoin-meeting",
  "continue-meeting", "resume-meeting", "resume-after-break",
  "start_meeting", "join_meeting", "rejoin_meeting",
  "resume_meeting", "resume_after_break", "resume_adjourned_meeting",
  "start", "join", "rejoin",
]);

// ── Featured Meeting Card ──────────────────────────────────────────────────────

export interface FeaturedMeetingCardProps {
  event: CalEvent | null;
  isLive: boolean;
  today: string;
  immediateLabel: string | null;
  onAction: () => void;
  onCardClick: () => void;
}

export function FeaturedMeetingCard({
  event,
  isLive,
  today,
  immediateLabel,
  onAction,
  onCardClick,
}: FeaturedMeetingCardProps) {
  if (!event) {
    return (
      <div className="cal-featured cal-featured--empty">
        <Calendar size={22} strokeWidth={1.5} style={{ opacity: 0.3, marginBottom: 6 }} />
        <p className="cal-featured__title">No upcoming meetings</p>
      </div>
    );
  }

  const isTodayMeeting = event.date.slice(0, 10) === today;
  const normalizedStatus = event.status.trim().toLocaleLowerCase();
  const isPaused = ["paused", "on break", "on hold"].includes(normalizedStatus);
  const statusLabel = isLive
    ? "Live now"
    : isPaused
    ? normalizedStatus === "on break" ? "On break" : normalizedStatus === "on hold" ? "On hold" : "Paused"
    : isTodayMeeting
    ? "Starting soon"
    : "Next meeting";

  const statusMod = isLive
    ? "cal-featured--live"
    : isPaused
    ? "cal-featured--next"
    : isTodayMeeting
    ? "cal-featured--soon"
    : "cal-featured--next";

  const ModeIcon = event.mode === "Virtual" ? Monitor : MapPin;

  return (
    <div
      className={`cal-featured cal-featured--accent ${statusMod}`}
      role={immediateLabel ? undefined : "button"}
      tabIndex={immediateLabel ? undefined : 0}
      onClick={immediateLabel ? undefined : onCardClick}
      onKeyDown={immediateLabel ? undefined : (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onCardClick(); }
      }}
      style={{ cursor: immediateLabel ? "default" : "pointer" }}
    >
      <div className="cal-featured__status">
        <span className="cal-featured__status-dot" />
        {statusLabel}
      </div>
      <p className="cal-featured__title">{event.title}</p>
      <div className="cal-featured__meta">
        <span className="cal-featured__meta-item">
          <Calendar size={11} strokeWidth={2} />
          {friendlyDate(event.date)}{event.time ? ` · ${friendlyTime(event.time)}` : ""}
        </span>
        {(event.mode || event.venue) && (
          <span className="cal-featured__meta-item">
            <ModeIcon size={11} strokeWidth={2} />
            {event.mode || event.venue}
          </span>
        )}
      </div>
      {immediateLabel && (
        <div className="cal-featured__action">
          <Button type="button" variant="primary" size="sm" onClick={onAction}>
            {immediateLabel}
          </Button>
        </div>
      )}
    </div>
  );
}
