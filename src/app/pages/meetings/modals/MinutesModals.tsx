import React, { useState, useCallback } from "react";
import { BookOpen, CheckCircle2, AlertTriangle, Send } from "lucide-react";
import { toast } from "sonner";
import { AppModal } from "../../../components/modals/AppModal";
import { PrimaryButton } from "../../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../../components/buttons/SecondaryButton";
import { UnifiedDataTable } from "../../../components/tables";
import { fc, BADGE } from "../../modulePageUtils";
import type { TableRow } from "../../modulePageUtils";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import {
  useMinutesRegistry, useReviewRegistry, useDeliveryRegistry,
  useMeetingRegistry, useParticipantRegistry,
} from "../../../data/boardMeetingData";
import {
  submitMinutesReviewAtomically,
  publishMinutesAtomically,
  stableRecordId,
} from "../../../services/meetings/meetingLifecycleService";
import {
  meetingRef, Field, Input, Select, Textarea,
  ErrorAlert, refreshRegistries, useIdempotentModalAction,
} from "./modalShared";

// ─── 1. Prepare Minutes (MT-34) ───────────────────────────────────────────────

export function PrepareMinutesModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const minutesReg = useMinutesRegistry();
  const { recordId, meetingId, meetingTitle, tenantId } = meetingRef(meeting);
  const action = useIdempotentModalAction({
    actionKey: "prepare_minutes",
    recordId: recordId || meetingId,
    tenantId,
    actorUserId: currentUser?.id,
  });
  const existing = minutesReg.items.filter((m) => m.meeting_id === meetingId);
  const [taker, setTaker] = useState(String(meeting.secretary ?? ""));
  const defaultTemplate = String(meeting.minutes_default_template ?? "Standard");
  const [template, setTemplate] = useState(
    ["Standard", "Condensed", "Verbatim", "Action-Only"].includes(defaultTemplate)
      ? defaultTemplate
      : "Standard",
  );

  const handleCreate = useCallback(async () => {
    await action.run(async (requestId) => {
      const mId = stableRecordId("MIN", meetingId, requestId);
      const ok = await minutesReg.add({
        id: mId,
        minutes_id: mId,
        meeting_id: meetingId,
        meeting_title: meetingTitle,
        meeting_date: String(meeting.meeting_date ?? ""),
        meeting_context: {
          committee: String(meeting.committee ?? ""),
          meeting_type: String(meeting.meeting_type ?? ""),
          mode: String(meeting.mode ?? ""),
          venue: String(meeting.venue ?? ""),
          time_zone: String(meeting.time_zone ?? ""),
          confidentiality: String(meeting.confidentiality ?? ""),
        },
        minutes_template: template,
        minute_taker: taker.trim() || "Meeting Secretary",
        co_authors: "",
        quorum_statement: "",
        discussion_summary: "",
        next_meeting_date: "",
        closing_time: "",
        version: "1.0",
        revision_history: [],
        approval_status: "Draft",
        request_id: requestId,
        created_at: new Date().toISOString(),
      } as never);
      if (ok !== true) throw new Error("Minutes draft could not be saved to SQL.");
      await refreshRegistries(minutesReg);
      toast.success("Minutes record created — Draft.");
      onClose();
    }, "Could not create minutes draft.");
  }, [taker, template, meetingId, meetingTitle, meeting, minutesReg, action, onClose]);

  return (
    <AppModal
      open
      onClose={action.saving ? () => undefined : onClose}
      title="Prepare Minutes"
      icon={<BookOpen size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.saving}>Cancel</SecondaryButton>
          {existing.length === 0 && (
            <PrimaryButton onClick={() => { void handleCreate(); }} loading={action.saving} disabled={action.saving}>
              Create Minutes
            </PrimaryButton>
          )}
        </>
      }
    >
      {existing.length > 0 ? (
        <div className="mcm-stack">
          <div className="mcm-box">
            <strong>{existing.length} minutes record{existing.length !== 1 ? "s" : ""}</strong> exist for this meeting.
          </div>
          <UnifiedDataTable
            variant="compact"
            cols={[fc("minutes_id", "Minutes ID"), fc("minute_taker", "Taker"), fc("version", "Version"), BADGE("status", "Status")]}
            rows={existing.map((m) => ({
              id: m.id, minutes_id: m.minutes_id, minute_taker: m.minute_taker,
              version: m.version, status: String(m.approval_status ?? "Draft"),
            }))}
            totalCount={existing.length}
          />
          <p className="mcm-muted">To edit minutes, go to Minutes Management from the main navigation.</p>
        </div>
      ) : (
        <div className="mcm-stack">
          <p className="mcm-muted--md">No minutes exist for this meeting yet. Create a draft to begin the minutes preparation workflow.</p>
          <Field label="Minute Taker"><Input disabled={action.saving} value={taker} onChange={(e) => setTaker(e.target.value)} placeholder="e.g. Company Secretary" /></Field>
          <Field label="Template"><Select disabled={action.saving} value={template} onChange={(e) => setTemplate(e.target.value)} options={["Standard", "Condensed", "Verbatim", "Action-Only"]} /></Field>
          <ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} />
        </div>
      )}
    </AppModal>
  );
}

// ─── 2. Minutes Review & Approval (MT-35 / MT-36) ─────────────────────────────

export function MinutesReviewModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const minutesReg = useMinutesRegistry();
  const reviewReg = useReviewRegistry();
  const { recordId, meetingId, meetingTitle, tenantId } = meetingRef(meeting);
  const action = useIdempotentModalAction({
    actionKey: "minutes_review",
    recordId: recordId || meetingId,
    tenantId,
    actorUserId: currentUser?.id,
  });
  const activeMinutes = minutesReg.items.find((m) => m.meeting_id === meetingId);

  const [comment, setComment] = useState("");
  const [attestation, setAttestation] = useState(
    String(meeting.minutes_attestation_statement ?? "Confirmed as a true and accurate record of the proceedings."),
  );

  const currentStatus = String(activeMinutes?.approval_status ?? "");
  const canRequestRevision =
    currentStatus === "Under Secretary Review" ||
    currentStatus === "Under Chairperson Review" ||
    currentStatus === "Member Review";

  const advanceLabel =
    currentStatus === "Draft" || currentStatus === "Revision Requested"
      ? "Submit for Secretary Review"
      : currentStatus === "Under Secretary Review"
        ? "Forward to Chairperson Review"
        : currentStatus === "Under Chairperson Review"
          ? "Forward to Member Review"
          : currentStatus === "Member Review"
            ? "Approve Minutes"
            : currentStatus === "Approved"
              ? "Sign Off Minutes"
              : null;

  const handleDecision = useCallback(async (decision: "advance" | "revision") => {
    if (!activeMinutes) return;
    await action.run(async (requestId) => {
      const result = await submitMinutesReviewAtomically({
        tenantId,
        recordId: recordId || meetingId,
        meetingId,
        minutesRecordId: activeMinutes.id,
        minutesId: activeMinutes.minutes_id,
        currentStatus,
        currentVersion: String(activeMinutes.version || "1.0"),
        decision,
        comment,
        attestation,
        actorName: currentUser?.name || "Chairperson",
        requestId,
      });
      await refreshRegistries(minutesReg, reviewReg);
      toast.success(result.successMessage);
      onClose();
    }, "Could not complete minutes review action.");
  }, [activeMinutes, tenantId, recordId, meetingId, currentStatus, comment, attestation, currentUser, minutesReg, reviewReg, action, onClose]);

  return (
    <AppModal
      open
      onClose={action.saving ? () => undefined : onClose}
      title="Minutes Review & Approval"
      icon={<CheckCircle2 size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.saving}>Close</SecondaryButton>
          {activeMinutes && canRequestRevision && (
            <SecondaryButton onClick={() => { void handleDecision("revision"); }} disabled={action.saving}>
              Request Revision
            </SecondaryButton>
          )}
          {activeMinutes && advanceLabel && (
            <PrimaryButton onClick={() => { void handleDecision("advance"); }} loading={action.saving} disabled={action.saving}>
              {advanceLabel}
            </PrimaryButton>
          )}
        </>
      }
    >
      <div className="mcm-stack">
        {!activeMinutes ? (
          <div className="mcm-alert mcm-alert--warn">
            <AlertTriangle size={16} /> No draft minutes exist yet for {meetingTitle || meetingId}. Prepare Minutes first.
          </div>
        ) : (
          <>
            <div className="mcm-box">
              <strong>{activeMinutes.minutes_id}</strong> (v{activeMinutes.version || "1.0"}) — Status: <strong>{activeMinutes.approval_status}</strong>
            </div>
            <Field label="Sign-Off Attestation">
              <Textarea disabled={action.saving} value={attestation} onChange={(e) => setAttestation(e.target.value)} rows={2} />
            </Field>
            {canRequestRevision && (
              <Field label="Review / Revision Comments (min 10 chars to request revision)">
                <Textarea
                  aria-label="Revision Comments"
                  disabled={action.saving}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder="Enter review remarks or requested corrections"
                  rows={3}
                />
              </Field>
            )}
          </>
        )}
        <ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} />
      </div>
    </AppModal>
  );
}

// ─── 3. Publish Minutes (MT-37) ───────────────────────────────────────────────

export function PublishMinutesModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const minutesReg = useMinutesRegistry();
  const deliveryReg = useDeliveryRegistry();
  const meetingReg = useMeetingRegistry();
  const { items: participants } = useParticipantRegistry();
  const { recordId, meetingId, meetingTitle, tenantId } = meetingRef(meeting);
  const action = useIdempotentModalAction({
    actionKey: "publish_minutes",
    recordId: recordId || meetingId,
    tenantId,
    actorUserId: currentUser?.id,
  });
  const activeMinutes = minutesReg.items.find((m) => m.meeting_id === meetingId);
  const localParticipants = participants.filter((p) => p.meeting_id === meetingId);

  const [scope, setScope] = useState(
    String(meeting.minutes_distribution_scope ?? "All Meeting Participants"),
  );
  const [note, setNote] = useState(String(meeting.minutes_publish_note ?? ""));

  const activeStatus = String(activeMinutes?.approval_status ?? "");
  const isDistributable =
    Boolean(activeMinutes) && ["Approved", "Signed", "Archived"].includes(activeStatus);

  const handlePublish = useCallback(async () => {
    if (!activeMinutes || !isDistributable) {
      action.setError("Minutes must be Approved or Signed before publishing.");
      return;
    }
    await action.run(async (requestId) => {
      await publishMinutesAtomically({
        tenantId,
        recordId: recordId || meetingId,
        meetingId,
        meetingTitle,
        meetingApprovalStatus: String(meeting.approval_status ?? ""),
        minutesRecordId: activeMinutes.id,
        minutesId: activeMinutes.minutes_id,
        minutesStatus: activeStatus,
        audience: scope,
        recipientCount: localParticipants.length,
        note,
        actorName: currentUser?.name || "Company Secretary",
        requestId,
      });
      await refreshRegistries(minutesReg, deliveryReg, meetingReg);
      toast.success("Signed minutes published and distribution logged.");
      onClose();
    }, "Could not publish minutes.");
  }, [activeMinutes, isDistributable, tenantId, recordId, meetingId, meetingTitle, meeting.approval_status, activeStatus, scope, localParticipants.length, note, currentUser, minutesReg, deliveryReg, meetingReg, action, onClose]);

  return (
    <AppModal
      open
      onClose={action.saving ? () => undefined : onClose}
      title="Publish Minutes"
      icon={<Send size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.saving}>Cancel</SecondaryButton>
          <PrimaryButton onClick={() => { void handlePublish(); }} loading={action.saving} disabled={action.saving || !isDistributable}>
            Publish & Distribute
          </PrimaryButton>
        </>
      }
    >
      <div className="mcm-stack">
        {!activeMinutes ? (
          <div className="mcm-alert mcm-alert--warn"><AlertTriangle size={16} /> No minutes exist for this meeting yet.</div>
        ) : !isDistributable ? (
          <div className="mcm-alert mcm-alert--warn">
            <AlertTriangle size={16} /> Current minutes status is <strong>{activeMinutes.approval_status}</strong>. Approve minutes before publishing.
          </div>
        ) : (
          <div className="mcm-box">
            Atomically sign &amp; publish <strong>{activeMinutes.minutes_id}</strong> to <strong>{localParticipants.length}</strong> recorded participant{localParticipants.length !== 1 ? "s" : ""}.
          </div>
        )}
        <Field label="Distribution Audience">
          <Select
            disabled={action.saving}
            value={scope}
            onChange={(e) => setScope(e.target.value)}
            options={["All Meeting Participants", "Board & Committee Members Only", "Governance Leadership Only"]}
          />
        </Field>
        <Field label="Publication Cover Note">
          <Textarea disabled={action.saving} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional distribution notice" rows={2} />
        </Field>
        <ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} />
      </div>
    </AppModal>
  );
}
