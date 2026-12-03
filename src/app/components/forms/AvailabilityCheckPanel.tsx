import React, { useMemo } from "react";
import { Calendar, CheckCircle2, Clock, Sparkles, Vote } from "lucide-react";
import {
  useAvailabilityPollRegistry,
  type AvailabilityPoll,
} from "../../data/boardMeetingData";
import type { EntryFormValue } from "./EntryForm";

export interface AvailabilityCheckPanelProps {
  values: Record<string, EntryFormValue>;
  onValuesChange: (patch: Record<string, EntryFormValue>) => void;
  polls?: AvailabilityPoll[];
  disabled?: boolean;
}

type SlotPreview = { date: string; time: string; label: string; valid: boolean };

function formatSlotPreview(raw: string): SlotPreview | null {
  const clean = raw.trim();
  if (!clean) return null;
  const invalid = { date: "", time: "", label: clean, valid: false };
  // The existing datetime-local control supplies a civil time, not an instant.
  // Validate calendar and clock components without depending on the browser's timezone.
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?$/.exec(clean);
  if (!match) return invalid;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText = "00"] = match;
  const year = Number(yearText), month = Number(monthText), day = Number(dayText);
  const hour = Number(hourText), minute = Number(minuteText), second = Number(secondText);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > days[month - 1] ||
      hour > 23 || minute > 59 || second > 59) return invalid;
  // UTC is used only to format the entered wall-clock components, never to convert the meeting time.
  const civil = new Date(0);
  civil.setUTCFullYear(year, month - 1, day);
  civil.setUTCHours(hour, minute, second, 0);
  return {
    date: `${yearText}-${monthText}-${dayText}`,
    time: `${hourText}:${minuteText}`,
    label: civil.toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "UTC",
    }),
    valid: true,
  };
}

export function AvailabilityCheckPanel({
  values,
  onValuesChange,
  polls: propPolls,
  disabled = false,
}: AvailabilityCheckPanelProps) {
  const pollRegistry = useAvailabilityPollRegistry();
  const polls = propPolls ?? pollRegistry.items;

  const activeMeetingId = String(
    values.meeting_id ?? values._draft_meeting_id ?? values._pending_meeting_id ?? "",
  ).trim();

  const linkedPoll = useMemo(() => {
    if (!activeMeetingId) return undefined;
    return polls.find((p) => p.related_meeting_id === activeMeetingId);
  }, [polls, activeMeetingId]);

  const candidateSlots = useMemo(() => {
    return (["candidate_slot_1", "candidate_slot_2", "candidate_slot_3"] as const)
      .map((key, idx) => {
        const raw = String(values[key] ?? "").trim();
        const formatted = formatSlotPreview(raw);
        return formatted ? { key, index: idx + 1, raw, ...formatted } : null;
      })
      .filter((s): s is NonNullable<typeof s> => s !== null);
  }, [values.candidate_slot_1, values.candidate_slot_2, values.candidate_slot_3]);

  const createPollOnSave =
    values.create_availability_poll_on_save === true ||
    values.create_availability_poll_on_save === "true";

  const handleApplySlot = (date: string, time: string) => {
    if (disabled || !date || !time) return;
    onValuesChange({ meeting_date: date, start_time: time });
  };

  return (
    <div
      className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 mb-4"
      aria-label="Availability Check Summary"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <Calendar size={16} className="mt-0.5 shrink-0 text-[var(--primary)]" aria-hidden="true" />
          <div>
            <p className="text-xs font-semibold text-[var(--foreground)]">
              Participant Availability &amp; Scheduling Poll
            </p>
            <p className="text-xs text-[var(--muted-foreground)]">
              Propose candidate slots below. Candidate dates can be published directly into the Availability Polls register when you schedule.
            </p>
          </div>
        </div>
        {linkedPoll ? (
          <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 size={12} aria-hidden="true" />
            Linked Poll: {linkedPoll.poll_id} ({linkedPoll.approval_status})
          </span>
        ) : createPollOnSave ? (
          <span className="inline-flex items-center gap-1 rounded-md border border-[var(--primary)]/30 bg-[var(--primary)]/10 px-2 py-0.5 text-[11px] font-semibold text-[var(--primary)]">
            <Vote size={12} aria-hidden="true" />
            Will open poll on schedule
          </span>
        ) : null}
      </div>

      {linkedPoll && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 rounded-lg border border-[var(--border)] bg-[var(--background)] p-2.5 text-xs">
          <div>
            <span className="block text-[10px] uppercase tracking-wide text-[var(--muted-foreground)]">Poll Title</span>
            <span className="font-semibold text-[var(--foreground)]">{linkedPoll.poll_title}</span>
          </div>
          <div>
            <span className="block text-[10px] uppercase tracking-wide text-[var(--muted-foreground)]">Responses</span>
            <span className="font-semibold text-[var(--foreground)]">{linkedPoll.total_responses || "0"}</span>
          </div>
          <div>
            <span className="block text-[10px] uppercase tracking-wide text-[var(--muted-foreground)]">Best Option</span>
            <span className="font-semibold text-[var(--foreground)]">{linkedPoll.best_option || "Pending responses"}</span>
          </div>
          <div>
            <span className="block text-[10px] uppercase tracking-wide text-[var(--muted-foreground)]">Deadline</span>
            <span className="font-semibold text-[var(--foreground)]">{linkedPoll.response_deadline || "—"}</span>
          </div>
        </div>
      )}

      {candidateSlots.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted-foreground)]">
            Candidate Slots ({candidateSlots.length})
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {candidateSlots.map((slot) => (
              <div
                key={slot.key}
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <span className="block text-[10px] text-[var(--muted-foreground)]">Slot {slot.index}</span>
                  <span className="flex items-center gap-1 font-medium text-[var(--foreground)] truncate">
                    <Clock size={11} className="shrink-0 text-[var(--primary)]" aria-hidden="true" />
                    {slot.label}
                  </span>
                </div>
                {!slot.valid && (
                  <span role="status" className="text-[10px] text-[var(--muted-foreground)]">Invalid slot</span>
                )}
                {!disabled && slot.valid && (
                  <button
                    type="button"
                    onClick={() => handleApplySlot(slot.date, slot.time)}
                    title="Apply this slot to the meeting date and start time"
                    aria-label={`Use candidate slot ${slot.index}`}
                    className="shrink-0 inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px] font-medium text-[var(--primary)] hover:bg-[var(--surface-raised)]"
                  >
                    <Sparkles size={11} aria-hidden="true" /> Use
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
