import React, { useState, useCallback } from "react";
import { Calendar, Clock } from "lucide-react";
import { toast } from "sonner";
import { AppModal } from "../../../components/modals/AppModal";
import { PrimaryButton } from "../../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../../components/buttons/SecondaryButton";
import type { TableRow } from "../../modulePageUtils";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import { useAvailabilityPollRegistry } from "../../../data/boardMeetingData";
import { stableRecordId } from "../../../services/meetings/meetingLifecycleService";
import {
  meetingRef, Field, Input, Textarea, ErrorAlert, useIdempotentModalAction,
} from "./modalShared";

// ─── 1. Create Availability Poll (MT-05) ──────────────────────────────────────

export function CreateAvailabilityPollModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const { add } = useAvailabilityPollRegistry();
  const { recordId, meetingId, meetingTitle, tenantId } = meetingRef(meeting);
  const action = useIdempotentModalAction({
    actionKey: "create_availability_poll",
    recordId: recordId || meetingId,
    tenantId,
    actorUserId: currentUser?.id,
  });
  const [title, setTitle] = useState(`Scheduling Poll — ${meetingTitle}`);
  const [deadline, setDeadline] = useState(String(meeting.availability_deadline ?? ""));
  const [dates, setDates] = useState<string[]>(() => {
    const pre = [meeting.candidate_slot_1, meeting.candidate_slot_2, meeting.candidate_slot_3]
      .map((v) => String(v ?? "").slice(0, 10))
      .filter(Boolean);
    return pre.length > 0 ? pre : ["", "", ""];
  });

  const handleSave = useCallback(async () => {
    if (!title.trim()) { action.setError("Poll title is required."); toast.error("Poll title is required."); return; }
    const proposedDates = dates.filter(Boolean).join(", ");
    if (!proposedDates) { action.setError("Add at least one proposed date."); toast.error("Add at least one proposed date."); return; }

    await action.run(
      async (requestId) => {
        const pId = stableRecordId("POL", meetingId, requestId);
        const ok = await add({
          id: pId, poll_id: pId, poll_title: title.trim(), related_meeting_id: meetingId,
          related_meeting_title: meetingTitle, time_zone: String(meeting.time_zone ?? "Asia/Dhaka (GMT+6)"),
          response_deadline: deadline, allow_multiple: "Yes", allow_comments: "Yes",
          proposed_dates: proposedDates, participants: String(meeting.participant_count ?? "0"),
          best_option: "Pending responses", total_responses: "0", approval_status: "Open",
          created_by: currentUser?.name || "Meeting Secretary", request_id: requestId, created_at: new Date().toISOString(),
        } as never);
        if (ok !== true) throw new Error("Availability poll creation was not saved.");
        toast.success("Availability poll created.");
        onClose();
      },
      "Could not create availability poll.",
      { payload: { title: title.trim(), deadline, proposedDates } },
    );
  }, [title, deadline, dates, meetingId, meetingTitle, meeting.time_zone, meeting.participant_count, add, currentUser, action, onClose]);

  return (
    <AppModal
      open
      onClose={action.saving ? () => undefined : onClose}
      title="Create Availability Poll"
      icon={<Calendar size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.saving}>Cancel</SecondaryButton>
          <PrimaryButton onClick={() => { void handleSave(); }} loading={action.saving} disabled={action.saving}>
            Create Poll
          </PrimaryButton>
        </>
      }
    >
      <div className="mcm-stack">
        <Field label="Poll Title *"><Input disabled={action.saving} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Response Deadline"><Input type="date" disabled={action.saving} value={deadline} onChange={(e) => setDeadline(e.target.value)} /></Field>
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="entry-form__label" style={{ padding: 0, marginBottom: "0.35rem" }}>
            Proposed Dates *
          </legend>
          {dates.map((d, i) => (
            <div key={i} style={{ display: "flex", gap: "0.5rem", marginBottom: "0.5rem", alignItems: "center" }}>
              <Input
                type="date"
                aria-label={`Proposed Date ${i + 1}`}
                disabled={action.saving}
                value={d}
                onChange={(e) => setDates((prev) => prev.map((v, j) => (j === i ? e.target.value : v)))}
                style={{ flex: 1 }}
              />
              {i === dates.length - 1 && dates.length < 6 && (
                <button
                  type="button"
                  className="mcm-add-btn"
                  disabled={action.saving}
                  onClick={() => setDates((prev) => [...prev, ""])}
                >
                  + Add
                </button>
              )}
            </div>
          ))}
        </fieldset>
        <ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} />
      </div>
    </AppModal>
  );
}

// ─── 2. Reschedule Meeting ────────────────────────────────────────────────────

export function RescheduleMeetingModal({
  meeting,
  onClose,
  onUpdate,
}: {
  meeting: TableRow;
  onClose: () => void;
  onUpdate: (id: string, values: Record<string, unknown>) => Promise<Record<string, unknown>>;
}) {
  const { recordId, meetingId, tenantId } = meetingRef(meeting);
  const action = useIdempotentModalAction({
    actionKey: "reschedule_meeting",
    recordId: recordId || meetingId,
    tenantId,
  });
  const [date, setDate] = useState(String(meeting.meeting_date ?? ""));
  const [start, setStart] = useState(String(meeting.start_time ?? "").slice(0, 5));
  const [end, setEnd] = useState(String(meeting.end_time ?? "").slice(0, 5));
  const [reason, setReason] = useState("");

  const handleSave = useCallback(async () => {
    const cleanReason = reason.trim();
    if (!date || !start || !end) { action.setError("New date, start time and end time are required."); return; }
    if (start >= end) { action.setError("End time must be later than start time."); return; }
    if (cleanReason.length < 5) { action.setError("Please provide a reason of at least 5 characters."); return; }
    if (
      date === String(meeting.meeting_date ?? "") &&
      start === String(meeting.start_time ?? "").slice(0, 5) &&
      end === String(meeting.end_time ?? "").slice(0, 5)
    ) {
      action.setError("Choose a new date or time before rescheduling.");
      return;
    }
    const id = String(meeting.meeting_id ?? meeting.id ?? "").trim();
    if (!id) { action.setError("A meeting ID is required."); return; }

    await action.run(
      async () => {
        await onUpdate(id, { meeting_date: date, start_time: start, end_time: end, reschedule_reason: cleanReason });
        toast.success("Meeting rescheduled.");
        onClose();
      },
      "The meeting could not be rescheduled.",
      { payload: { date, start, end, cleanReason } },
    );
  }, [date, start, end, reason, meeting, onUpdate, action, onClose]);

  return (
    <AppModal
      open
      onClose={action.saving ? () => undefined : onClose}
      title="Reschedule Meeting"
      icon={<Clock size={16} />}
      size="sm"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.saving}>Cancel</SecondaryButton>
          <PrimaryButton onClick={() => { void handleSave(); }} disabled={action.saving}>
            {action.saving ? "Saving…" : "Reschedule"}
          </PrimaryButton>
        </>
      }
    >
      <div className="mcm-stack">
        <Field label="New Date *"><Input aria-label="New Date" type="date" required disabled={action.saving} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <div className="mcm-grid2">
          <Field label="Start Time *"><Input aria-label="Start Time" type="time" required disabled={action.saving} value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          <Field label="End Time *"><Input aria-label="End Time" type="time" required disabled={action.saving} value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
        </div>
        <Field label="Reason for Rescheduling *">
          <Textarea
            aria-label="Reason for Rescheduling"
            required
            disabled={action.saving}
            minLength={5}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Enter the reason for the audit trail"
            rows={2}
          />
        </Field>
        <ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} />
      </div>
    </AppModal>
  );
}
