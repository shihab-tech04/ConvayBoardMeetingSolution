/**
 * Scheduling Contextual Modals:
 *  - CreateAvailabilityPollModal
 *  - RescheduleMeetingModal
 */
import React, { useRef, useState } from "react";
import { toast } from "sonner";
import { AppModal } from "../../../components/modals/AppModal";
import { PrimaryButton } from "../../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../../components/buttons/SecondaryButton";
import type { TableRow } from "../../modulePageUtils";
import { useAvailabilityPollRegistry } from "../../../data/boardMeetingData";
import { createActionRequestId, stableRecordId } from "../../../services/meetings/durableActionRecovery";
import { meetingIdOf, meetingRecordIdOf, meetingTitleOf, ModalErrorBanner } from "./modalShared";

// ─── 1. Create Availability Poll Modal ────────────────────────────────────────

export function CreateAvailabilityPollModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const pollReg = useAvailabilityPollRegistry();
  const mid = meetingIdOf(meeting);
  const title = meetingTitleOf(meeting);

  const [pollTitle, setPollTitle] = useState(`${title} — Availability Poll`);
  const [deadline, setDeadline] = useState("");
  const [slot1, setSlot1] = useState("");
  const [slot2, setSlot2] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);

  const handleCreate = async () => {
    if (!pollTitle.trim()) {
      setError("Poll title is required.");
      return;
    }
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const reqId = createActionRequestId();
      const pollId = stableRecordId("POLL", mid, reqId);
      const ok = await pollReg.add({
        id: pollId,
        poll_id: pollId,
        poll_title: pollTitle.trim(),
        related_meeting: mid,
        committee: String(meeting.committee ?? ""),
        deadline,
        proposed_slots: [slot1, slot2].filter(Boolean).join(", "),
        responses_count: 0,
        status: "Open",
        created_at: new Date().toISOString(),
      } as never);
      if (!ok) {
        setError("Unable to create availability poll.");
        return;
      }
      toast.success("Availability poll created.");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to create availability poll.");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <AppModal
      open
      title="Create Availability Poll"
      subtitle={title}
      size="md"
      onClose={onClose}
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={busy}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={() => void handleCreate()} disabled={busy}>
            {busy ? "Creating…" : "Create Poll"}
          </PrimaryButton>
        </>
      }
    >
      <ModalErrorBanner message={error} />
      <div className="space-y-3 text-sm">
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Poll Title</span>
          <input
            type="text"
            value={pollTitle}
            onChange={(e) => setPollTitle(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Response Deadline</span>
          <input
            type="date"
            value={deadline}
            onChange={(e) => setDeadline(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <label className="block space-y-1">
            <span className="text-xs font-semibold">Candidate Slot 1</span>
            <input
              type="datetime-local"
              value={slot1}
              onChange={(e) => setSlot1(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-semibold">Candidate Slot 2</span>
            <input
              type="datetime-local"
              value={slot2}
              onChange={(e) => setSlot2(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
            />
          </label>
        </div>
      </div>
    </AppModal>
  );
}

// ─── 2. Reschedule Meeting Modal ──────────────────────────────────────────────

export function RescheduleMeetingModal({
  meeting,
  onClose,
  onUpdate,
}: {
  meeting: TableRow;
  onClose: () => void;
  onUpdate: (id: string, values: Record<string, unknown>) => Promise<Record<string, unknown>>;
}) {
  const recordId = meetingRecordIdOf(meeting);
  const title = meetingTitleOf(meeting);

  const [meetingDate, setMeetingDate] = useState(String(meeting.meeting_date ?? ""));
  const [startTime, setStartTime] = useState(String(meeting.start_time ?? "10:00").slice(0, 5));
  const [endTime, setEndTime] = useState(String(meeting.end_time ?? "11:00").slice(0, 5));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);

  const handleReschedule = async () => {
    if (busyRef.current) return;
    if (!meetingDate.trim() || !startTime.trim() || !endTime.trim()) {
      setError("A new date, start time and end time are required.");
      return;
    }
    if (startTime >= endTime) {
      setError("Meeting end time must be later than start time.");
      return;
    }
    if (reason.trim().length < 5) {
      setError("Please provide a rescheduling reason (at least 5 characters).");
      return;
    }

    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await onUpdate(recordId, {
        meeting_date: meetingDate.trim(),
        start_time: startTime.trim(),
        end_time: endTime.trim(),
        reschedule_reason: reason.trim(),
        reason: reason.trim(),
      });
      toast.success("Meeting rescheduled.");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to reschedule meeting.");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <AppModal
      open
      title="Reschedule Meeting"
      subtitle={title}
      size="md"
      onClose={onClose}
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={busy}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={() => void handleReschedule()} disabled={busy}>
            {busy ? "Saving…" : "Reschedule"}
          </PrimaryButton>
        </>
      }
    >
      <ModalErrorBanner message={error} />
      <div className="space-y-3 text-sm">
        <label className="block space-y-1">
          <span className="text-xs font-semibold">New Date</span>
          <input
            type="date"
            aria-label="New Date"
            value={meetingDate}
            onChange={(e) => setMeetingDate(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block space-y-1">
            <span className="text-xs font-semibold">Start Time</span>
            <input
              type="time"
              aria-label="Start Time"
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-semibold">End Time</span>
            <input
              type="time"
              aria-label="End Time"
              value={endTime}
              onChange={(e) => setEndTime(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
            />
          </label>
        </div>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Reason for Rescheduling</span>
          <textarea
            rows={3}
            aria-label="Reason for Rescheduling"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Explain why the meeting schedule is changing"
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
      </div>
    </AppModal>
  );
}
