import React, { useMemo } from "react";
import { BookOpen, CheckCircle2, ClipboardList } from "lucide-react";
import type { EntryFormValue } from "./EntryForm";
import {
  useActionItemRegistry,
  useMeetingRegistry,
  useMinutesRegistry,
} from "../../data/boardMeetingData";

export interface PreviousMeetingReviewPanelProps {
  values: Record<string, EntryFormValue>;
  onValuesChange: (patch: Record<string, EntryFormValue>) => void;
  disabled?: boolean;
}

export function PreviousMeetingReviewPanel({
  values,
  onValuesChange,
  disabled = false,
}: PreviousMeetingReviewPanelProps) {
  const meetingReg = useMeetingRegistry();
  const minutesReg = useMinutesRegistry();
  const actionReg = useActionItemRegistry();

  const currentMeetingId = String(values.meeting_id ?? values.id ?? "").trim();
  const committee = String(values.committee ?? "").trim();
  const selectedPriorId = String(values.previous_meeting_id ?? "").trim();

  const candidateMeetings = useMemo(() => {
    return meetingReg.items
      .filter((m) => {
        const mid = m.meeting_id || m.id;
        if (currentMeetingId && mid === currentMeetingId) return false;
        if (committee && m.committee && m.committee !== committee) return false;
        return true;
      })
      .slice(0, 5);
  }, [meetingReg.items, currentMeetingId, committee]);

  const linkedMinutes = useMemo(() => {
    if (!selectedPriorId) return null;
    return (
      minutesReg.items.find(
        (m) => m.meeting_id === selectedPriorId || m.id === selectedPriorId,
      ) ?? null
    );
  }, [minutesReg.items, selectedPriorId]);

  const openActions = useMemo(() => {
    if (!selectedPriorId) return [];
    return actionReg.items
      .filter(
        (a) =>
          (a.source_meeting === selectedPriorId || a.meeting_id === selectedPriorId) &&
          String(a.approval_status ?? "").toLowerCase() !== "completed",
      )
      .slice(0, 5);
  }, [actionReg.items, selectedPriorId]);

  return (
    <div className="mb-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
      <div className="flex items-start gap-2.5">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--primary)]/10 text-[var(--primary)]">
          <BookOpen size={16} aria-hidden="true" />
        </span>
        <div>
          <h3 className="text-sm font-semibold text-[var(--foreground)]">
            Previous Meeting Minutes &amp; Matters Arising
          </h3>
          <p className="text-xs text-[var(--muted-foreground)]">
            Select a prior session to verify minutes approval status and carry forward open actions.
          </p>
        </div>
      </div>

      {candidateMeetings.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-xs font-semibold text-[var(--muted-foreground)]">
            Prior Sessions {committee ? `(${committee})` : ""}
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {candidateMeetings.map((m) => {
              const mid = m.meeting_id || m.id;
              const isSelected = selectedPriorId === mid;
              return (
                <button
                  key={m.id}
                  type="button"
                  disabled={disabled}
                  onClick={() =>
                    onValuesChange({
                      previous_meeting_id: mid,
                    })
                  }
                  className={`flex items-start justify-between gap-2 rounded-lg border p-2.5 text-left text-xs transition-colors ${
                    isSelected
                      ? "border-[var(--primary)] bg-[var(--primary)]/5"
                      : "border-[var(--border)] bg-[var(--surface-raised)] hover:border-[var(--primary)]/50"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-[var(--foreground)]">
                      {m.meeting_title || mid}
                    </div>
                    <div className="text-[11px] text-[var(--muted-foreground)]">
                      {mid} · {m.meeting_date || "Date TBD"} · {m.approval_status || "Completed"}
                    </div>
                  </div>
                  {isSelected && (
                    <CheckCircle2 size={14} className="shrink-0 text-[var(--primary)]" aria-hidden="true" />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {selectedPriorId && (
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] p-3 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[var(--foreground)]">
              Linked Minutes: {linkedMinutes ? `${linkedMinutes.minutes_id || linkedMinutes.id} (${linkedMinutes.approval_status})` : "No recorded minutes found"}
            </span>
            {openActions.length > 0 && !disabled && (
              <button
                type="button"
                onClick={() => {
                  const summary = openActions
                    .map((a) => `- [${a.action_id || a.id}] ${a.action_title || "Action item"} (${a.assigned_to || a.action_owner || "Unassigned"})`)
                    .join("\n");
                  const existing = String(values.carry_forward_action_notes ?? "").trim();
                  onValuesChange({
                    carry_forward_action_notes: existing ? `${existing}\n${summary}` : summary,
                  });
                }}
                className="inline-flex items-center gap-1 font-semibold text-[var(--primary)] hover:underline"
              >
                <ClipboardList size={12} aria-hidden="true" />
                Carry Forward {openActions.length} Open Action{openActions.length === 1 ? "" : "s"}
              </button>
            )}
          </div>
          {openActions.length > 0 && (
            <ul className="list-disc pl-4 space-y-0.5 text-[var(--muted-foreground)]">
              {openActions.map((a) => (
                <li key={a.id}>
                  <span className="font-medium text-[var(--foreground)]">{a.action_title || a.id}</span>{" "}
                  — {a.approval_status || "Open"}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
