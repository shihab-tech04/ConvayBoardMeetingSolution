/**
 * Outcomes & Archive Contextual Modals:
 *  - ViewDecisionsModal
 *  - ViewResolutionsModal
 *  - ViewActionsModal
 *  - AssignActionItemModal
 *  - ActionFollowUpModal
 *  - MeetingFeedbackModal
 *  - ArchiveMeetingModal
 */
import React, { useMemo, useState } from "react";
import { toast } from "sonner";
import { AppModal } from "../../../components/modals/AppModal";
import { PrimaryButton } from "../../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../../components/buttons/SecondaryButton";
import { UnifiedDataTable } from "../../../components/tables";
import type { ColDef, TableRow } from "../../modulePageUtils";
import {
  useActionItemRegistry,
  useDecisionRegistry,
  useMinutesRegistry,
  useResolutionRegistry,
} from "../../../data/boardMeetingData";
import {
  archiveMeetingAtomically,
  logActionFollowUpAtomically,
  submitMeetingFeedbackAtomic,
} from "../../../services/meetings/postMeetingLifecycleService";
import { createActionRequestId, stableRecordId } from "../../../services/meetings/durableActionRecovery";
import {
  meetingIdOf,
  meetingRecordIdOf,
  meetingTenantOf,
  meetingTitleOf,
  ModalErrorBanner,
  useCurrentActor,
  useIdempotentModalAction,
} from "./modalShared";

// ─── 1. View Decisions Modal ──────────────────────────────────────────────────

export function ViewDecisionsModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const reg = useDecisionRegistry();
  const mid = meetingIdOf(meeting);
  const rows = useMemo(
    () => reg.items.filter((d) => d.meeting_id === mid || d.source_meeting === mid),
    [reg.items, mid],
  );
  const cols: ColDef[] = [
    { type: "col", col: { key: "decision_id", label: "ID" } },
    { type: "col", col: { key: "decision_title", label: "Decision" } },
    { type: "col", col: { key: "approval_status", label: "Status", badge: true } },
  ];
  return (
    <AppModal
      open
      title="Meeting Decisions"
      subtitle={meetingTitleOf(meeting)}
      size="lg"
      onClose={onClose}
      footer={<SecondaryButton onClick={onClose}>Close</SecondaryButton>}
    >
      <UnifiedDataTable
        variant="compact"
        totalCount={rows.length}
        cols={cols}
        rows={rows as unknown as TableRow[]}
        emptyLabel="No decisions recorded for this meeting."
      />
    </AppModal>
  );
}

// ─── 2. View Resolutions Modal ────────────────────────────────────────────────

export function ViewResolutionsModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const reg = useResolutionRegistry();
  const mid = meetingIdOf(meeting);
  const rows = useMemo(
    () => reg.items.filter((r) => r.meeting_id === mid || r.source_meeting === mid),
    [reg.items, mid],
  );
  const cols: ColDef[] = [
    { type: "col", col: { key: "resolution_id", label: "ID" } },
    { type: "col", col: { key: "resolution_title", label: "Resolution" } },
    { type: "col", col: { key: "approval_status", label: "Outcome", badge: true } },
  ];
  return (
    <AppModal
      open
      title="Meeting Resolutions"
      subtitle={meetingTitleOf(meeting)}
      size="lg"
      onClose={onClose}
      footer={<SecondaryButton onClick={onClose}>Close</SecondaryButton>}
    >
      <UnifiedDataTable
        variant="compact"
        totalCount={rows.length}
        cols={cols}
        rows={rows as unknown as TableRow[]}
        emptyLabel="No resolutions recorded for this meeting."
      />
    </AppModal>
  );
}

// ─── 3. View Actions Modal ────────────────────────────────────────────────────

export function ViewActionsModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const reg = useActionItemRegistry();
  const mid = meetingIdOf(meeting);
  const rows = useMemo(
    () => reg.items.filter((a) => a.meeting_id === mid || a.source_meeting === mid),
    [reg.items, mid],
  );
  const cols: ColDef[] = [
    { type: "col", col: { key: "action_id", label: "ID" } },
    { type: "col", col: { key: "action_title", label: "Action Item" } },
    { type: "col", col: { key: "assigned_to", label: "Owner" } },
    { type: "col", col: { key: "approval_status", label: "Status", badge: true } },
  ];
  return (
    <AppModal
      open
      title="Meeting Action Items"
      subtitle={meetingTitleOf(meeting)}
      size="lg"
      onClose={onClose}
      footer={<SecondaryButton onClick={onClose}>Close</SecondaryButton>}
    >
      <UnifiedDataTable
        variant="compact"
        totalCount={rows.length}
        cols={cols}
        rows={rows as unknown as TableRow[]}
        emptyLabel="No action items recorded for this meeting."
      />
    </AppModal>
  );
}

// ─── 4. Assign Action Item Modal ──────────────────────────────────────────────

export function AssignActionItemModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const reg = useActionItemRegistry();
  const mid = meetingIdOf(meeting);
  const title = meetingTitleOf(meeting);

  const [actionTitle, setActionTitle] = useState("");
  const [owner, setOwner] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [priority, setPriority] = useState("Medium");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleAssign = async () => {
    if (!actionTitle.trim() || !owner.trim()) {
      setError("Action title and owner are required.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const id = stableRecordId("ACT", mid, createActionRequestId());
      const ok = await reg.add({
        id,
        action_id: id,
        action_title: actionTitle.trim(),
        meeting_id: mid,
        related_meeting: mid,
        meeting_title: title,
        owner: owner.trim(),
        due_date: dueDate,
        priority,
        progress: "0%",
        approval_status: "Open",
        created_at: new Date().toISOString(),
      } as never);
      if (!ok) {
        setError("Unable to assign action item.");
        return;
      }
      toast.success("Action item assigned.");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to assign action item.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppModal
      open
      title="Assign Action Item"
      subtitle={title}
      size="md"
      onClose={onClose}
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={busy}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={() => void handleAssign()} disabled={busy}>
            {busy ? "Assigning…" : "Assign Action"}
          </PrimaryButton>
        </>
      }
    >
      <ModalErrorBanner message={error} />
      <div className="space-y-3 text-sm">
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Action Title</span>
          <input
            type="text"
            value={actionTitle}
            onChange={(e) => setActionTitle(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Owner</span>
          <input
            type="text"
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block space-y-1">
            <span className="text-xs font-semibold">Due Date</span>
            <input
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-semibold">Priority</span>
            <select
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
            >
              <option value="High">High</option>
              <option value="Medium">Medium</option>
              <option value="Low">Low</option>
            </select>
          </label>
        </div>
      </div>
    </AppModal>
  );
}

// ─── 5. Action Follow-Up Modal ────────────────────────────────────────────────

export function ActionFollowUpModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const actor = useCurrentActor();
  const reg = useActionItemRegistry();
  const recordId = meetingRecordIdOf(meeting);
  const mid = meetingIdOf(meeting);
  const title = meetingTitleOf(meeting);
  const tenantId = meetingTenantOf(meeting);

  const actions = useMemo(
    () => reg.items.filter((a) => a.meeting_id === mid || a.source_meeting === mid),
    [reg.items, mid],
  );
  const [selectedId, setSelectedId] = useState(actions[0]?.id ?? "");
  const [nextStatus, setNextStatus] = useState("In Progress");
  const [progressPct, setProgressPct] = useState(50);
  const [note, setNote] = useState("");
  const modalAction = useIdempotentModalAction({
    actionKey: "action_followup",
    recordId: selectedId || recordId,
    tenantId,
  });

  const handleSave = async () => {
    const item = actions.find((a) => a.id === selectedId);
    if (!item) {
      modalAction.setError("Select an action item to update.");
      return;
    }
    const res = await modalAction.run(
      (requestId) =>
        logActionFollowUpAtomically({
          tenantId,
          recordId,
          meetingId: mid,
          actionRecordId: item.id,
          actionId: item.action_id || item.id,
          nextStatus,
          progressPct,
          note,
          actorName: actor?.name || "Meeting Secretary",
          requestId,
        }),
      "Unable to log action follow-up.",
    );
    if (res) {
      toast.success("Action progress recorded.");
      onClose();
    }
  };

  return (
    <AppModal
      open
      title="Action Item Follow-Up"
      subtitle={title}
      size="md"
      onClose={onClose}
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={modalAction.busy}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={() => void handleSave()} disabled={modalAction.busy || actions.length === 0}>
            {modalAction.busy ? "Saving…" : "Record Progress"}
          </PrimaryButton>
        </>
      }
    >
      <ModalErrorBanner message={modalAction.error} />
      <div className="space-y-3 text-sm">
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Action Item</span>
          <select
            value={selectedId}
            onChange={(e) => setSelectedId(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          >
            {actions.map((a) => (
              <option key={a.id} value={a.id}>
                {a.action_title || a.id} ({a.approval_status})
              </option>
            ))}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block space-y-1">
            <span className="text-xs font-semibold">Status</span>
            <select
              value={nextStatus}
              onChange={(e) => setNextStatus(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
            >
              <option value="In Progress">In Progress</option>
              <option value="Completed">Completed</option>
              <option value="Blocked">Blocked</option>
            </select>
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-semibold">Progress (%)</span>
            <input
              type="number"
              min={0}
              max={100}
              value={progressPct}
              onChange={(e) => setProgressPct(Number(e.target.value) || 0)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
            />
          </label>
        </div>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Progress Note</span>
          <textarea
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
      </div>
    </AppModal>
  );
}

// ─── 6. Meeting Feedback Modal ────────────────────────────────────────────────

export function MeetingFeedbackModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const actor = useCurrentActor();
  const mid = meetingIdOf(meeting);
  const title = meetingTitleOf(meeting);

  const [rating, setRating] = useState(5);
  const [anonymous, setAnonymous] = useState(false);
  const [comments, setComments] = useState("");
  const action = useIdempotentModalAction({
    actionKey: "meeting_feedback",
    recordId: meetingRecordIdOf(meeting),
    tenantId: meetingTenantOf(meeting),
  });

  const handleSubmit = async () => {
    const res = await action.run(
      (requestId) =>
        submitMeetingFeedbackAtomic({
          meetingId: mid,
          meetingTitle: title,
          rating,
          anonymous,
          actorName: actor?.name || "Board Member",
          comments,
          requestId,
        }),
      "Unable to submit meeting feedback.",
    );
    if (res) {
      toast.success("Meeting feedback submitted.");
      onClose();
    }
  };

  return (
    <AppModal
      open
      title="Meeting Effectiveness Feedback"
      subtitle={title}
      size="md"
      onClose={onClose}
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.busy}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={() => void handleSubmit()} disabled={action.busy}>
            {action.busy ? "Submitting…" : "Submit Feedback"}
          </PrimaryButton>
        </>
      }
    >
      <ModalErrorBanner message={action.error} />
      <div className="space-y-3 text-sm">
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Overall Rating (1–5)</span>
          <input
            type="number"
            min={1}
            max={5}
            value={rating}
            onChange={(e) => setRating(Number(e.target.value) || 5)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
        <label className="flex items-center gap-2 text-xs font-medium">
          <input
            type="checkbox"
            checked={anonymous}
            onChange={(e) => setAnonymous(e.target.checked)}
          />
          Submit anonymously
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Comments</span>
          <textarea
            rows={3}
            value={comments}
            onChange={(e) => setComments(e.target.value)}
            placeholder="Share feedback on preparation, time management, and outcomes"
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
      </div>
    </AppModal>
  );
}

// ─── 7. Archive Meeting Modal ─────────────────────────────────────────────────

export function ArchiveMeetingModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const actor = useCurrentActor();
  const minutesReg = useMinutesRegistry();
  const recordId = meetingRecordIdOf(meeting);
  const mid = meetingIdOf(meeting);
  const title = meetingTitleOf(meeting);
  const tenantId = meetingTenantOf(meeting);

  const signedMinutesIds = useMemo(
    () =>
      minutesReg.items
        .filter((m) => m.meeting_id === mid)
        .map((m) => m.id),
    [minutesReg.items, mid],
  );

  const [retentionYears, setRetentionYears] = useState(7);
  const [legalHoldNote, setLegalHoldNote] = useState("");
  const action = useIdempotentModalAction({
    actionKey: "archive_meeting",
    recordId,
    tenantId,
  });

  const handleArchive = async () => {
    const res = await action.run(
      (requestId) =>
        archiveMeetingAtomically({
          tenantId,
          recordId,
          meetingId: mid,
          signedMinutesIds,
          retentionYears,
          legalHoldNote,
          actorName: actor?.name || "Meeting Secretary",
          requestId,
        }),
      "Unable to archive meeting.",
    );
    if (res) {
      toast.success("Meeting archived.");
      onClose();
    }
  };

  return (
    <AppModal
      open
      title="Archive Meeting Record"
      subtitle={title}
      size="md"
      onClose={onClose}
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.busy}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={() => void handleArchive()} disabled={action.busy}>
            {action.busy ? "Archiving…" : "Archive Meeting"}
          </PrimaryButton>
        </>
      }
    >
      <ModalErrorBanner message={action.error} />
      <div className="space-y-3 text-sm">
        <p className="text-xs text-[var(--muted-foreground)]">
          Linked minutes records to archive: <strong>{signedMinutesIds.length}</strong>
        </p>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Retention Period (Years)</span>
          <input
            type="number"
            min={1}
            max={50}
            value={retentionYears}
            onChange={(e) => setRetentionYears(Number(e.target.value) || 7)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Legal Hold / Compliance Note</span>
          <textarea
            rows={2}
            value={legalHoldNote}
            onChange={(e) => setLegalHoldNote(e.target.value)}
            placeholder="Statutory retention or legal hold notes"
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
      </div>
    </AppModal>
  );
}
