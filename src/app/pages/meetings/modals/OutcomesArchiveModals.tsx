import React, { useState, useCallback, useEffect, useMemo } from "react";
import {
  Scale, FileCheck2, ClipboardList, ListChecks,
  MessageSquare, Archive, CheckCircle2, XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { AppModal } from "../../../components/modals/AppModal";
import { PrimaryButton } from "../../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../../components/buttons/SecondaryButton";
import { UnifiedDataTable } from "../../../components/tables";
import { fc, BADGE } from "../../modulePageUtils";
import type { TableRow, ColDef } from "../../modulePageUtils";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import {
  useDecisionRegistry, useResolutionRegistry, useActionItemRegistry,
  useParticipantRegistry, useProgressUpdateRegistry, useReviewRegistry,
  useMeetingRegistry, useMinutesRegistry, useAuditEventRegistry,
} from "../../../data/boardMeetingData";
import {
  logActionFollowUpAtomically,
  submitMeetingFeedbackAtomic,
  archiveMeetingAtomically,
  stableRecordId,
} from "../../../services/meetings/meetingLifecycleService";
import {
  meetingRef, matchesSource, Field, Input, Select, Textarea,
  EmptyState, ErrorAlert, RegistryLookupNotice, formatParticipantOptionLabel,
  refreshRegistries, useIdempotentModalAction,
} from "./modalShared";

// ─── 1-3. View Decisions / Resolutions / Actions ──────────────────────────────

function SourceMeetingTableModal({
  title, icon, emptyMessage, cols, rows, onClose, ariaLabel,
}: {
  title: string;
  icon: React.ReactNode;
  emptyMessage: string;
  cols: ColDef[];
  rows: TableRow[];
  onClose: () => void;
  ariaLabel?: string;
}) {
  return (
    <AppModal open onClose={onClose} title={title} icon={icon} size="lg" footer={<SecondaryButton onClick={onClose}>Close</SecondaryButton>}>
      {rows.length === 0 ? (
        <EmptyState icon={() => <>{icon}</>} message={emptyMessage} />
      ) : (
        <UnifiedDataTable variant="compact" cols={cols} rows={rows} totalCount={rows.length} aria-label={ariaLabel} />
      )}
    </AppModal>
  );
}

export function ViewDecisionsModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const { items } = useDecisionRegistry();
  const { meetingId, meetingTitle } = meetingRef(meeting);
  const local = items.filter((d) => matchesSource(d.source_meeting, meetingId, meetingTitle));
  return (
    <SourceMeetingTableModal
      title="Decisions" icon={<Scale size={16} />} emptyMessage="No decisions recorded for this meeting yet."
      cols={[fc("decision_title", "Decision Title"), fc("decision_owner", "Owner"), fc("effective_date", "Effective Date"), BADGE("status", "Status")]}
      rows={local.map((d) => ({
        id: d.id, decision_title: d.decision_title, decision_owner: d.decision_owner,
        effective_date: d.effective_date, status: String(d.implementation_status ?? d.approval_status ?? "—"),
      }))}
      onClose={onClose}
    />
  );
}

export function ViewResolutionsModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const { items } = useResolutionRegistry();
  const { meetingId, meetingTitle } = meetingRef(meeting);
  const local = items.filter((r) => matchesSource(r.source_meeting, meetingId, meetingTitle));
  return (
    <SourceMeetingTableModal
      title="Resolutions" icon={<FileCheck2 size={16} />} emptyMessage="No resolutions recorded for this meeting yet."
      cols={[fc("resolution_title", "Resolution Title"), fc("proposed_by", "Proposed By"), fc("vote_result", "Vote Result"), BADGE("status", "Status")]}
      rows={local.map((r) => ({
        id: r.id, resolution_title: r.resolution_title, proposed_by: r.proposed_by,
        vote_result: r.vote_result || "—", status: String(r.approval_status ?? "—"),
      }))}
      onClose={onClose}
    />
  );
}

export function ViewActionsModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const { items } = useActionItemRegistry();
  const { meetingId, meetingTitle } = meetingRef(meeting);
  const local = items.filter((a) => matchesSource(a.source_meeting, meetingId, meetingTitle));
  return (
    <SourceMeetingTableModal
      title="Action Items" icon={<ClipboardList size={16} />} emptyMessage="No action items recorded for this meeting yet."
      cols={[fc("action_title", "Action Item"), fc("action_owner", "Owner"), fc("due_date", "Due Date"), BADGE("status", "Status")]}
      rows={local.map((a) => ({
        id: a.id, action_title: a.action_title, action_owner: a.action_owner,
        due_date: a.due_date, status: String(a.completion_status ?? a.approval_status ?? "—"),
      }))}
      onClose={onClose}
    />
  );
}

// ─── 4. Assign Action Item (MT-32) ────────────────────────────────────────────

export function AssignActionItemModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const actionReg = useActionItemRegistry();
  const participantReg = useParticipantRegistry();
  const { recordId, meetingId, meetingTitle, tenantId } = meetingRef(meeting);
  const action = useIdempotentModalAction({
    actionKey: "assign_action_item",
    recordId: recordId || meetingId,
    tenantId,
    actorUserId: currentUser?.id,
  });
  const localParticipants = useMemo(
    () => participantReg.items.filter((p) => p.meeting_id === meetingId),
    [participantReg.items, meetingId],
  );

  const defaultDueDays = Number(meeting.action_default_due_days) || 14;
  const defaultDueDate = new Date(Date.now() + defaultDueDays * 86_400_000).toISOString().slice(0, 10);

  const [title, setTitle] = useState("");
  const [selectedParticipantId, setSelectedParticipantId] = useState(
    localParticipants[0]?.participant_id ?? "",
  );
  const [useExternalOwner, setUseExternalOwner] = useState(false);
  const [externalOwner, setExternalOwner] = useState("");
  const [priority, setPriority] = useState("High");
  const [dueDate, setDueDate] = useState(defaultDueDate);

  useEffect(() => {
    if (localParticipants.length === 0) {
      if (selectedParticipantId !== "") setSelectedParticipantId("");
      return;
    }
    if (!localParticipants.some((p) => p.participant_id === selectedParticipantId)) {
      setSelectedParticipantId(localParticipants[0].participant_id);
    }
  }, [localParticipants, selectedParticipantId]);

  const selectedParticipant = localParticipants.find((p) => p.participant_id === selectedParticipantId);
  const resolvedOwnerName = useExternalOwner
    ? externalOwner.trim()
    : (selectedParticipant?.name ?? "").trim();

  const handleAssign = useCallback(async () => {
    if (!title.trim()) { action.setError("Action title is required."); return; }
    if (!resolvedOwnerName) {
      action.setError(
        useExternalOwner
          ? "Enter the external responsible officer's name."
          : participantReg.loading
            ? "Wait for the meeting participant roster to finish loading."
            : "Select a meeting participant or enable external officer assignment.",
      );
      return;
    }
    if (!dueDate) { action.setError("Due date is required."); return; }

    await action.run(async (requestId) => {
      const now = new Date().toISOString();
      const actId = stableRecordId("ACT", meetingId, requestId);
      const ok = await actionReg.add({
        id: actId, action_id: actId, action_title: title.trim(),
        source_meeting: meetingId, meeting_id: meetingId, source_decision: "",
        assigned_to: resolvedOwnerName, action_owner: resolvedOwnerName, priority,
        due_date: dueDate, completion_date: "", progress: "0%",
        implementation_status: "Open", action_status: "Open",
        completion_status: "Open", approval_status: "Open",
        request_id: requestId, created_at: now, activity_history: [],
      } as never);
      if (ok !== true) throw new Error("Action item could not be persisted to SQL.");
      await refreshRegistries(actionReg);
      toast.success(`Action item ${actId} assigned to ${resolvedOwnerName}.`);
      onClose();
    }, "Could not assign action item.");
  }, [title, resolvedOwnerName, useExternalOwner, participantReg.loading, priority, dueDate, actionReg, meetingId, action, onClose]);

  return (
    <AppModal
      open
      onClose={action.saving ? () => undefined : onClose}
      title="Assign Action Item"
      icon={<ClipboardList size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.saving}>Cancel</SecondaryButton>
          <PrimaryButton onClick={() => { void handleAssign(); }} loading={action.saving} disabled={action.saving}>
            Assign Action
          </PrimaryButton>
        </>
      }
    >
      <div className="mcm-stack">
        <div className="mcm-muted--md">Meeting: <strong>{meetingTitle || meetingId}</strong></div>
        <Field label="Action Title *">
          <Input aria-label="Action Title" disabled={action.saving} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Deliver updated capital adequacy memo" />
        </Field>
        <div className="mcm-grid2">
          <Field label="Assigned Owner *">
            {useExternalOwner ? (
              <Input
                aria-label="Assigned Owner"
                disabled={action.saving}
                value={externalOwner}
                onChange={(e) => setExternalOwner(e.target.value)}
                placeholder="External responsible officer"
              />
            ) : localParticipants.length > 0 ? (
              <select
                aria-label="Assigned Owner"
                className="entry-form__select"
                disabled={action.saving}
                value={selectedParticipantId}
                onChange={(e) => setSelectedParticipantId(e.target.value)}
              >
                {localParticipants.map((p) => (
                  <option key={p.participant_id} value={p.participant_id}>
                    {formatParticipantOptionLabel(p, localParticipants)}
                  </option>
                ))}
              </select>
            ) : (
              <RegistryLookupNotice
                loading={participantReg.loading}
                error={participantReg.error}
                emptyMessage="No meeting participants loaded. Refresh the roster or assign an external officer below."
                onRetry={participantReg.refresh ? () => { void participantReg.refresh?.(); } : undefined}
                disabled={action.saving}
              />
            )}
          </Field>
          <Field label="Priority">
            <Select disabled={action.saving} value={priority} onChange={(e) => setPriority(e.target.value)} options={["Critical", "High", "Medium", "Low"]} />
          </Field>
        </div>
        <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: "0.813rem", color: "var(--color-text-secondary)" }}>
          <input
            type="checkbox"
            disabled={action.saving}
            checked={useExternalOwner}
            onChange={(e) => setUseExternalOwner(e.target.checked)}
          />
          Assign to external or unlisted responsible officer
        </label>
        <Field label="Due Date *">
          <Input aria-label="Due Date" type="date" disabled={action.saving} value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </Field>
        <ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} />
      </div>
    </AppModal>
  );
}

// ─── 5. Action Follow-up (MT-38) ──────────────────────────────────────────────

export function ActionFollowUpModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const actionReg = useActionItemRegistry();
  const progressReg = useProgressUpdateRegistry();
  const { recordId, meetingId, meetingTitle, tenantId } = meetingRef(meeting);
  const action = useIdempotentModalAction({
    actionKey: "action_follow_up",
    recordId: recordId || meetingId,
    tenantId,
    actorUserId: currentUser?.id,
  });
  const localActions = actionReg.items.filter((a) => matchesSource(a.source_meeting, meetingId, meetingTitle));

  const [selectedActionId, setSelectedActionId] = useState(localActions[0]?.id ?? "");
  const [progressPct, setProgressPct] = useState("50");
  const [nextStatus, setNextStatus] = useState("In Progress");
  const [updateNote, setUpdateNote] = useState("");

  const handleLogUpdate = useCallback(async () => {
    const target = localActions.find((a) => a.id === selectedActionId);
    if (!target) { action.setError("Select an action item to update."); return; }
    if (!updateNote.trim()) { action.setError("Enter a progress follow-up note."); return; }
    const pct = Math.min(100, Math.max(0, Number(progressPct) || 0));

    await action.run(async (requestId) => {
      await logActionFollowUpAtomically({
        tenantId,
        recordId: recordId || meetingId,
        meetingId,
        actionRecordId: target.id,
        actionId: target.action_id || target.id,
        nextStatus,
        progressPct: pct,
        note: updateNote,
        actorName: currentUser?.name || "Company Secretary",
        requestId,
      });
      await refreshRegistries(actionReg, progressReg);
      toast.success(`Action follow-up saved (${nextStatus}, ${pct}%).`);
      setUpdateNote("");
    }, "Could not record action follow-up.");
  }, [localActions, selectedActionId, updateNote, progressPct, nextStatus, tenantId, recordId, meetingId, currentUser, actionReg, progressReg, action]);

  return (
    <AppModal
      open
      onClose={action.saving ? () => undefined : onClose}
      title="Action Follow-up"
      icon={<ListChecks size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.saving}>Close</SecondaryButton>
          {localActions.length > 0 && (
            <PrimaryButton onClick={() => { void handleLogUpdate(); }} loading={action.saving} disabled={action.saving}>
              Log Progress Update
            </PrimaryButton>
          )}
        </>
      }
    >
      <div className="mcm-stack mcm-stack--md">
        {localActions.length === 0 ? (
          <div className="mcm-muted--md">No action items are linked to {meetingTitle || meetingId} yet.</div>
        ) : (
          <>
            <Field label="Action Item">
              <select className="entry-form__select" disabled={action.saving} value={selectedActionId} onChange={(e) => setSelectedActionId(e.target.value)}>
                {localActions.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.action_title} — {a.assigned_to || a.action_owner || "Unassigned"} (Due {a.due_date || "TBD"})
                  </option>
                ))}
              </select>
            </Field>
            <div className="mcm-grid2">
              <Field label="Status">
                <Select disabled={action.saving} value={nextStatus} onChange={(e) => setNextStatus(e.target.value)} options={["Open", "In Progress", "Overdue", "Completed", "Deferred"]} />
              </Field>
              <Field label="Completion %">
                <Input aria-label="Completion Percent" type="number" min={0} max={100} disabled={action.saving} value={progressPct} onChange={(e) => setProgressPct(e.target.value)} />
              </Field>
            </div>
            <Field label="Follow-up Progress Note *">
              <Textarea aria-label="Follow-up Progress Note" disabled={action.saving} value={updateNote} onChange={(e) => setUpdateNote(e.target.value)} placeholder="Summarize status, deliverables, or escalation details" rows={2} />
            </Field>
            <UnifiedDataTable
              variant="compact"
              cols={[fc("action_title", "Action"), fc("progress", "Progress"), BADGE("status", "Status")]}
              rows={localActions.map((a) => ({
                id: a.id, action_title: a.action_title, progress: a.progress || "0%",
                status: String(a.implementation_status ?? a.action_status ?? "Open"),
              }))}
              totalCount={localActions.length}
            />
          </>
        )}
        <ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} />
      </div>
    </AppModal>
  );
}

// ─── 6. Meeting Feedback (MT-39) ──────────────────────────────────────────────

export function MeetingFeedbackModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const reviewReg = useReviewRegistry();
  const { recordId, meetingId, meetingTitle, tenantId } = meetingRef(meeting);
  const action = useIdempotentModalAction({
    actionKey: "meeting_feedback",
    recordId: recordId || meetingId,
    tenantId,
    actorUserId: currentUser?.id,
  });
  const existingFeedback = reviewReg.items.filter(
    (r: { entity_type?: string; meeting_id?: string }) =>
      r.entity_type === "meeting_feedback" && r.meeting_id === meetingId,
  );

  const allowAnon = meeting.feedback_anonymous !== false;
  const promptText =
    String(meeting.feedback_prompt_question ?? "").trim() ||
    "How effective were the briefing papers, time allocation, and discussion quality?";

  const [rating, setRating] = useState("5");
  const [anonymous, setAnonymous] = useState(allowAnon);
  const [comments, setComments] = useState("");

  const handleSubmit = useCallback(async () => {
    if (!comments.trim()) { action.setError("Please enter feedback comments before submitting."); return; }
    await action.run(async (requestId) => {
      await submitMeetingFeedbackAtomic({
        meetingId,
        meetingTitle,
        rating: Number(rating) || 5,
        anonymous: allowAnon ? anonymous : false,
        actorName: currentUser?.name || "Participant",
        comments,
        requestId,
      });
      await refreshRegistries(reviewReg);
      toast.success("Meeting effectiveness feedback recorded.");
      onClose();
    }, "Could not submit meeting feedback.");
  }, [comments, rating, meetingId, meetingTitle, allowAnon, anonymous, currentUser, reviewReg, action, onClose]);

  return (
    <AppModal
      open
      onClose={action.saving ? () => undefined : onClose}
      title="Meeting Effectiveness Feedback"
      icon={<MessageSquare size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.saving}>Close</SecondaryButton>
          <PrimaryButton onClick={() => { void handleSubmit(); }} loading={action.saving} disabled={action.saving}>
            Submit Feedback
          </PrimaryButton>
        </>
      }
    >
      <div className="mcm-stack">
        <div className="mcm-box">{promptText}</div>
        <div className="mcm-grid2">
          <Field label="Overall Effectiveness Rating (1–5)">
            <Select disabled={action.saving} value={rating} onChange={(e) => setRating(e.target.value)} options={["5", "4", "3", "2", "1"]} />
          </Field>
          {allowAnon && (
            <Field label="Privacy">
              <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8, fontSize: "0.813rem" }}>
                <input type="checkbox" disabled={action.saving} checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} />
                Submit anonymously
              </label>
            </Field>
          )}
        </div>
        <Field label="Feedback Comments *">
          <Textarea aria-label="Feedback Comments" disabled={action.saving} value={comments} onChange={(e) => setComments(e.target.value)} placeholder="Share observations on papers, agenda pacing, and governance effectiveness" rows={3} />
        </Field>
        {existingFeedback.length > 0 && (
          <div className="mcm-muted">Total feedback responses recorded: <strong>{existingFeedback.length}</strong></div>
        )}
        <ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} />
      </div>
    </AppModal>
  );
}

// ─── 7. Archive Meeting (MT-40) ───────────────────────────────────────────────

export function ArchiveMeetingModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const meetingReg = useMeetingRegistry();
  const minutesReg = useMinutesRegistry();
  const auditReg = useAuditEventRegistry();
  const { recordId, meetingId, meetingTitle, tenantId } = meetingRef(meeting);
  const action = useIdempotentModalAction({
    actionKey: "archive_meeting",
    recordId: recordId || meetingId,
    tenantId,
    actorUserId: currentUser?.id,
  });

  const localMinutes = minutesReg.items.filter((m) => m.meeting_id === meetingId);
  const signedMinutes = localMinutes.filter((m) => String(m.approval_status ?? "") === "Signed");
  const hasFinalMinutes = localMinutes.some((m) =>
    ["Signed", "Archived"].includes(String(m.approval_status ?? "")),
  );
  const requireApprovedMinutes = meeting.archive_require_approved_minutes !== false;
  const retentionYears = Number(meeting.archive_retention_years) || 7;
  const [legalHoldNote, setLegalHoldNote] = useState(String(meeting.archive_legal_hold_note ?? ""));

  const canArchive = !requireApprovedMinutes || hasFinalMinutes || String(meeting.approval_status ?? "") === "Cancelled";

  const handleArchive = useCallback(async () => {
    if (!canArchive) {
      action.setError("Signed or archived minutes are required before sealing this meeting into archive.");
      return;
    }
    await action.run(async (requestId) => {
      await archiveMeetingAtomically({
        tenantId,
        recordId: recordId || meetingId,
        meetingId,
        signedMinutesIds: signedMinutes.map((m) => m.id),
        retentionYears,
        legalHoldNote,
        actorName: currentUser?.name || "Company Secretary",
        requestId,
      });
      await refreshRegistries(
        meetingReg,
        auditReg,
        signedMinutes.length > 0 ? minutesReg : undefined,
      );
      toast.success(`Meeting archived (${retentionYears}-year retention policy).`);
      onClose();
    }, "Could not archive meeting.");
  }, [canArchive, tenantId, recordId, meetingId, signedMinutes, retentionYears, legalHoldNote, currentUser, meetingReg, auditReg, minutesReg, action, onClose]);

  return (
    <AppModal
      open
      onClose={action.saving ? () => undefined : onClose}
      title="Archive Meeting Package"
      icon={<Archive size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.saving}>Cancel</SecondaryButton>
          <PrimaryButton onClick={() => { void handleArchive(); }} loading={action.saving} disabled={action.saving || !canArchive}>
            Seal & Archive Meeting
          </PrimaryButton>
        </>
      }
    >
      <div className="mcm-stack">
        <div className="mcm-box">
          Atomically archive <strong>{meetingTitle || meetingId}</strong>, signed minutes, and audit ledger under a <strong>{retentionYears}-year</strong> statutory retention policy.
        </div>
        {!canArchive ? (
          <div className="mcm-alert mcm-alert--err">
            <XCircle size={16} /> Policy requires Signed or Archived minutes before archiving this meeting.
          </div>
        ) : (
          <div className="mcm-alert mcm-alert--ok">
            <CheckCircle2 size={16} /> Archival prerequisites satisfied. Minutes, attendance, and resolutions will be sealed atomically.
          </div>
        )}
        <Field label="Retention / Legal Hold Note">
          <Textarea disabled={action.saving} value={legalHoldNote} onChange={(e) => setLegalHoldNote(e.target.value)} placeholder="Optional compliance or legal hold reference" rows={2} />
        </Field>
        <ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} />
      </div>
    </AppModal>
  );
}
