import React, { useMemo } from "react";
import { BookOpen, CheckSquare, ClipboardList, FileCheck2 } from "lucide-react";
import {
  useActionItemRegistry,
  useMeetingRegistry,
  useMinutesRegistry,
  type ActionItem,
  type Meeting,
  type Minutes,
} from "../../data/boardMeetingData";
import type { EntryFormValue } from "./EntryForm";

export interface PreviousMeetingReviewPanelProps {
  values: Record<string, EntryFormValue>;
  onValuesChange: (patch: Record<string, EntryFormValue>) => void;
  meetings?: Meeting[];
  minutes?: Minutes[];
  actionItems?: ActionItem[];
  disabled?: boolean;
}

function parseCarryForwardIds(raw: unknown): string[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function PreviousMeetingReviewPanel({
  values,
  onValuesChange,
  meetings: propMeetings,
  minutes: propMinutes,
  actionItems: propActionItems,
  disabled = false,
}: PreviousMeetingReviewPanelProps) {
  const meetingReg = useMeetingRegistry();
  const minutesReg = useMinutesRegistry();
  const actionReg = useActionItemRegistry();

  const meetings = propMeetings ?? meetingReg.items;
  const minutesList = propMinutes ?? minutesReg.items;
  const actionItems = propActionItems ?? actionReg.items;

  const currentMeetingId = String(
    values.meeting_id ?? values._draft_meeting_id ?? values._pending_meeting_id ?? "",
  ).trim();
  const selectedCommittee = String(values.committee ?? "").trim();
  const selectedPrevId = String(values.previous_meeting_id ?? "").trim();

  const candidateMeetings = useMemo(() => {
    const allowedStatuses = new Set(["Completed", "Archived", "Awaiting Minutes"]);
    return meetings
      .filter((m) => {
        const mid = String(m.meeting_id ?? m.id ?? "").trim();
        if (!mid || mid === currentMeetingId) return false;
        const status = String(m.approval_status ?? m.status ?? "").trim();
        if (!allowedStatuses.has(status)) return false;
        if (selectedCommittee && m.committee) {
          return (
            m.committee === selectedCommittee ||
            m.committee.toLowerCase() === selectedCommittee.toLowerCase()
          );
        }
        return true;
      })
      .sort((a, b) => String(b.meeting_date ?? "").localeCompare(String(a.meeting_date ?? "")));
  }, [meetings, currentMeetingId, selectedCommittee]);

  const fallbackAllCompleted = useMemo(() => {
    if (candidateMeetings.length > 0) return candidateMeetings;
    const allowedStatuses = new Set(["Completed", "Archived", "Awaiting Minutes"]);
    return meetings
      .filter((m) => {
        const mid = String(m.meeting_id ?? m.id ?? "").trim();
        if (!mid || mid === currentMeetingId) return false;
        return allowedStatuses.has(String(m.approval_status ?? m.status ?? "").trim());
      })
      .sort((a, b) => String(b.meeting_date ?? "").localeCompare(String(a.meeting_date ?? "")));
  }, [candidateMeetings, meetings, currentMeetingId]);

  const linkedMinutes = useMemo(() => {
    if (!selectedPrevId) return undefined;
    return minutesList.find((m) => m.meeting_id === selectedPrevId);
  }, [minutesList, selectedPrevId]);

  const priorActions = useMemo(() => {
    if (!selectedPrevId) return [];
    return actionItems.filter((a) => {
      const src = String(a.source_meeting ?? "").trim();
      const matchesMeeting = src === selectedPrevId || src.includes(selectedPrevId);
      const status = String(a.completion_status ?? a.approval_status ?? "").toLowerCase();
      return matchesMeeting && status !== "completed" && status !== "cancelled";
    });
  }, [actionItems, selectedPrevId]);

  const carriedIds = useMemo(
    () => new Set(parseCarryForwardIds(values.carry_forward_action_ids_json)),
    [values.carry_forward_action_ids_json],
  );

  const toggleCarryForwardAction = (actionId: string) => {
    if (disabled) return;
    const next = new Set(carriedIds);
    if (next.has(actionId)) next.delete(actionId);
    else next.add(actionId);
    onValuesChange({
      carry_forward_action_ids_json: JSON.stringify(Array.from(next)),
    });
  };

  const handleSelectPrevMeeting = (nextId: string) => {
    if (disabled) return;
    onValuesChange({
      previous_meeting_id: nextId,
      carry_forward_action_ids_json: "[]",
    });
  };

  const handlePopulateNotes = () => {
    if (disabled || carriedIds.size === 0) return;
    const picked = priorActions.filter((a) => carriedIds.has(a.action_id || a.id));
    if (picked.length === 0) return;
    const lines = picked.map(
      (a) =>
        `• [${a.action_id}] ${a.action_title} (Owner: ${a.action_owner || "Unassigned"}, Due: ${a.due_date || "TBD"}, Status: ${a.completion_status || "Open"})`,
    );
    const existing = String(values.carry_forward_action_notes ?? "").trim();
    const header = `Matters arising from ${selectedPrevId}:`;
    const merged = existing ? `${existing}\n\n${header}\n${lines.join("\n")}` : `${header}\n${lines.join("\n")}`;
    onValuesChange({ carry_forward_action_notes: merged });
  };

  return (
    <div
      className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 mb-4"
      aria-label="Previous Meeting Review Picker"
    >
      <div className="flex items-start gap-2.5">
        <BookOpen size={16} className="mt-0.5 shrink-0 text-[var(--primary)]" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold text-[var(--foreground)]">
            Prior Session Minutes &amp; Matters Arising
          </p>
          <p className="text-xs text-[var(--muted-foreground)]">
            Link a completed meeting to inspect its minutes status and carry forward unresolved action items into this agenda.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label
            htmlFor="prev-meeting-picker"
            className="block text-[11px] font-medium text-[var(--muted-foreground)] mb-1"
          >
            Select Prior Meeting
          </label>
          <select
            id="prev-meeting-picker"
            disabled={disabled}
            value={selectedPrevId}
            onChange={(e) => handleSelectPrevMeeting(e.target.value)}
            className="entry-form__select w-full"
          >
            <option value="">— None / Not Applicable —</option>
            {fallbackAllCompleted.map((m) => {
              const mid = String(m.meeting_id ?? m.id);
              return (
                <option key={mid} value={mid}>
                  {mid} — {m.meeting_title} ({m.meeting_date || m.approval_status})
                </option>
              );
            })}
          </select>
        </div>

        <div className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs">
          <div className="flex items-center gap-1.5 font-semibold text-[var(--foreground)] mb-0.5">
            <FileCheck2 size={13} className="text-[var(--primary)]" aria-hidden="true" />
            Prior Minutes Status
          </div>
          {!selectedPrevId ? (
            <p className="text-[var(--muted-foreground)]">Select a prior meeting to inspect minutes.</p>
          ) : linkedMinutes ? (
            <p className="text-[var(--foreground)]">
              <span className="font-semibold">{linkedMinutes.minutes_id}</span> (v{linkedMinutes.version}) —{" "}
              <span className="font-medium text-[var(--primary)]">{linkedMinutes.approval_status}</span>
              {linkedMinutes.minute_taker ? ` · Taker: ${linkedMinutes.minute_taker}` : ""}
            </p>
          ) : (
            <p className="text-amber-600 dark:text-amber-400">No minutes record found for {selectedPrevId}.</p>
          )}
        </div>
      </div>

      {selectedPrevId && (
        <div className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--background)] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--foreground)]">
              <ClipboardList size={13} className="text-[var(--primary)]" aria-hidden="true" />
              Open Action Items from {selectedPrevId} ({priorActions.length})
            </span>
            {!disabled && carriedIds.size > 0 && (
              <button
                type="button"
                onClick={handlePopulateNotes}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--primary)] hover:bg-[var(--surface-raised)]"
              >
                <CheckSquare size={11} aria-hidden="true" /> Add {carriedIds.size} to Carry-Forward Notes
              </button>
            )}
          </div>
          {priorActions.length === 0 ? (
            <p className="text-xs text-[var(--muted-foreground)]">
              No open or overdue action items from {selectedPrevId}.
            </p>
          ) : (
            <div className="space-y-1.5 max-h-44 overflow-y-auto">
              {priorActions.map((act) => {
                const key = act.action_id || act.id;
                const checked = carriedIds.has(key);
                return (
                  <label
                    key={key}
                    className="flex items-start gap-2 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      disabled={disabled}
                      checked={checked}
                      onChange={() => toggleCarryForwardAction(key)}
                      className="mt-0.5"
                    />
                    <div className="min-w-0 flex-1">
                      <span className="font-medium text-[var(--foreground)]">{act.action_title}</span>
                      <span className="block text-[11px] text-[var(--muted-foreground)]">
                        {act.action_id} · Owner: {act.action_owner || "Unassigned"} · Due: {act.due_date || "TBD"} · {act.completion_status || "Open"}
                      </span>
                    </div>
                  </label>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
