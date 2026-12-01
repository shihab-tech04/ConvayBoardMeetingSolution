import React, { useMemo } from "react";
import { CalendarDays, CheckCircle2, Clock } from "lucide-react";
import type { EntryFormValue } from "./EntryForm";
import { useAvailabilityPollRegistry } from "../../data/boardMeetingData";

export interface AvailabilityCheckPanelProps {
  values: Record<string, EntryFormValue>;
  onValuesChange: (patch: Record<string, EntryFormValue>) => void;
  disabled?: boolean;
}

export function AvailabilityCheckPanel({
  values,
  onValuesChange,
  disabled = false,
}: AvailabilityCheckPanelProps) {
  const pollReg = useAvailabilityPollRegistry();
  const meetingId = String(values.meeting_id ?? values.id ?? "").trim();
  const committee = String(values.committee ?? "").trim();

  const relatedPolls = useMemo(() => {
    return pollReg.items.filter((poll) => {
      if (meetingId && poll.related_meeting_id === meetingId) return true;
      if (committee && poll.related_meeting_title?.toLowerCase().includes(committee.toLowerCase())) return true;
      return false;
    }).slice(0, 4);
  }, [pollReg.items, meetingId, committee]);

  const activeSlots = [
    String(values.candidate_slot_1 ?? "").trim(),
    String(values.candidate_slot_2 ?? "").trim(),
    String(values.candidate_slot_3 ?? "").trim(),
  ].filter(Boolean);

  const openPollOnSave = Boolean(values.create_availability_poll_on_save);

  return (
    <div className="mb-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--primary)]/10 text-[var(--primary)]">
            <CalendarDays size={16} aria-hidden="true" />
          </span>
          <div>
            <h3 className="text-sm font-semibold text-[var(--foreground)]">
              Participant Availability &amp; Candidate Time Slots
            </h3>
            <p className="text-xs text-[var(--muted-foreground)]">
              Configure candidate meeting windows below or link an existing availability poll.
            </p>
          </div>
        </div>
        <span className="text-xs font-medium text-[var(--muted-foreground)]">
          {activeSlots.length} slot{activeSlots.length === 1 ? "" : "s"} configured
        </span>
      </div>

      {activeSlots.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {activeSlots.map((slot, idx) => (
            <span
              key={idx}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] px-2.5 py-1 text-xs font-medium text-[var(--foreground)]"
            >
              <Clock size={12} aria-hidden="true" />
              Slot {idx + 1}: {slot.replace("T", " ")}
            </span>
          ))}
        </div>
      )}

      {relatedPolls.length > 0 && (
        <div className="space-y-1.5 border-t border-[var(--border)] pt-3">
          <div className="text-xs font-semibold text-[var(--muted-foreground)]">
            Recent Availability Polls
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {relatedPolls.map((poll) => {
              const selected = String(values.availability_poll_title ?? "") === poll.poll_title;
              return (
                <button
                  key={poll.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    const patch: Record<string, EntryFormValue> = {
                      create_availability_poll_on_save: true,
                      availability_poll_title: poll.poll_title,
                    };
                    if (poll.response_deadline) {
                      patch.availability_deadline = poll.response_deadline;
                    }
                    onValuesChange(patch);
                  }}
                  className={`flex items-start justify-between gap-2 rounded-lg border p-2.5 text-left text-xs transition-colors ${
                    selected
                      ? "border-[var(--primary)] bg-[var(--primary)]/5"
                      : "border-[var(--border)] bg-[var(--surface-raised)] hover:border-[var(--primary)]/50"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-[var(--foreground)]">
                      {poll.poll_title}
                    </div>
                    <div className="text-[11px] text-[var(--muted-foreground)]">
                      {poll.approval_status || "Open"} · {poll.total_responses || "0"} responses
                    </div>
                  </div>
                  {selected && (
                    <CheckCircle2 size={14} className="shrink-0 text-[var(--primary)]" aria-hidden="true" />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {!openPollOnSave && !disabled && (
        <div className="flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-xs text-[var(--muted-foreground)]">
          <span>Want to collect responses automatically when this meeting is saved?</span>
          <button
            type="button"
            onClick={() =>
              onValuesChange({
                create_availability_poll_on_save: true,
                availability_poll_title:
                  String(values.availability_poll_title ?? "").trim() ||
                  `${String(values.meeting_title ?? "Meeting").trim()} Availability Poll`,
              })
            }
            className="font-semibold text-[var(--primary)] hover:underline"
          >
            Enable Poll on Save
          </button>
        </div>
      )}
    </div>
  );
}
