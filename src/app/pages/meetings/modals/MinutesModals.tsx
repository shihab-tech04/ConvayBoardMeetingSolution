/**
 * Minutes Contextual Modals:
 *  - PrepareMinutesModal
 *  - MinutesReviewModal
 *  - PublishMinutesModal
 */
import React, { useMemo, useState } from "react";
import { toast } from "sonner";
import { AppModal } from "../../../components/modals/AppModal";
import { PrimaryButton } from "../../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../../components/buttons/SecondaryButton";
import type { TableRow } from "../../modulePageUtils";
import { useMinutesRegistry, useParticipantRegistry } from "../../../data/boardMeetingData";
import {
  publishMinutesAtomically,
  submitMinutesReviewAtomically,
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

// ─── 1. Prepare Minutes Modal ─────────────────────────────────────────────────

export function PrepareMinutesModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const actor = useCurrentActor();
  const minutesReg = useMinutesRegistry();
  const mid = meetingIdOf(meeting);
  const title = meetingTitleOf(meeting);

  const [summary, setSummary] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCreate = async () => {
    if (!summary.trim()) {
      setError("Enter draft minutes content or summary.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const id = stableRecordId("MIN", mid, createActionRequestId());
      const ok = await minutesReg.add({
        id,
        minutes_id: id,
        meeting_id: mid,
        meeting_title: title,
        committee: String(meeting.committee ?? ""),
        version: "1.0",
        prepared_by: actor?.name || "Meeting Secretary",
        prepared_date: new Date().toISOString().slice(0, 10),
        summary: summary.trim(),
        approval_status: "Draft",
        created_at: new Date().toISOString(),
      } as never);
      if (!ok) {
        setError("Unable to create draft minutes.");
        return;
      }
      toast.success("Draft minutes prepared.");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to create draft minutes.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppModal
      open
      title="Prepare Meeting Minutes"
      subtitle={title}
      size="lg"
      onClose={onClose}
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={busy}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={() => void handleCreate()} disabled={busy}>
            {busy ? "Saving…" : "Save Draft Minutes"}
          </PrimaryButton>
        </>
      }
    >
      <ModalErrorBanner message={error} />
      <div className="space-y-3 text-sm">
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Draft Minutes Summary &amp; Proceedings</span>
          <textarea
            rows={6}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="Summarize proceedings, motions, resolutions, and action items"
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
      </div>
    </AppModal>
  );
}

// ─── 2. Minutes Review Modal ──────────────────────────────────────────────────

export function MinutesReviewModal({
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

  const meetingMinutes = useMemo(
    () => minutesReg.items.find((m) => m.meeting_id === mid),
    [minutesReg.items, mid],
  );

  const [decision, setDecision] = useState<"advance" | "revision">("advance");
  const [comment, setComment] = useState("");
  const [attestation, setAttestation] = useState("");
  const action = useIdempotentModalAction({
    actionKey: "review_minutes",
    recordId: meetingMinutes?.id ?? recordId,
    tenantId,
  });

  const handleSubmit = async () => {
    if (!meetingMinutes) {
      action.setError("No minutes record exists for this meeting yet.");
      return;
    }
    if (decision === "revision" && comment.trim().length < 5) {
      action.setError("Provide revision instructions (at least 5 characters).");
      return;
    }
    const res = await action.run(
      (requestId) =>
        submitMinutesReviewAtomically({
          tenantId,
          recordId,
          meetingId: mid,
          minutesRecordId: meetingMinutes.id,
          minutesId: meetingMinutes.minutes_id || meetingMinutes.id,
          currentStatus: String(meetingMinutes.approval_status ?? "Draft"),
          currentVersion: String(meetingMinutes.version ?? "1.0"),
          decision,
          comment,
          attestation,
          actorName: actor?.name || "Reviewer",
          requestId,
        }),
      "Unable to submit minutes review decision.",
    );
    if (res) {
      toast.success(`Minutes moved to ${res.receipt.approval_status}.`);
      onClose();
    }
  };

  return (
    <AppModal
      open
      title="Review & Approve Minutes"
      subtitle={title}
      size="md"
      onClose={onClose}
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.busy}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={() => void handleSubmit()} disabled={action.busy || !meetingMinutes}>
            {action.busy ? "Submitting…" : "Submit Review"}
          </PrimaryButton>
        </>
      }
    >
      <ModalErrorBanner message={action.error} />
      <div className="space-y-3 text-sm">
        <p className="text-xs text-[var(--muted-foreground)]">
          Current minutes status:{" "}
          <strong>{meetingMinutes ? `${meetingMinutes.approval_status} (v${meetingMinutes.version})` : "Not prepared"}</strong>
        </p>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Review Decision</span>
          <select
            value={decision}
            onChange={(e) => setDecision(e.target.value as "advance" | "revision")}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          >
            <option value="advance">Advance / Approve</option>
            <option value="revision">Request Revision</option>
          </select>
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Review Comment</span>
          <textarea
            rows={3}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
        {decision === "advance" && (
          <label className="block space-y-1">
            <span className="text-xs font-semibold">Signing Attestation (Optional)</span>
            <input
              type="text"
              value={attestation}
              onChange={(e) => setAttestation(e.target.value)}
              placeholder="e.g. Verified as a true and accurate record"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
            />
          </label>
        )}
      </div>
    </AppModal>
  );
}

// ─── 3. Publish Minutes Modal ─────────────────────────────────────────────────

export function PublishMinutesModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const actor = useCurrentActor();
  const minutesReg = useMinutesRegistry();
  const partReg = useParticipantRegistry();
  const recordId = meetingRecordIdOf(meeting);
  const mid = meetingIdOf(meeting);
  const title = meetingTitleOf(meeting);
  const tenantId = meetingTenantOf(meeting);

  const meetingMinutes = useMemo(
    () => minutesReg.items.find((m) => m.meeting_id === mid),
    [minutesReg.items, mid],
  );
  const recipientCount = partReg.items.filter((p) => p.meeting_id === mid).length;

  const [audience, setAudience] = useState("All Meeting Participants");
  const [note, setNote] = useState("");
  const action = useIdempotentModalAction({
    actionKey: "publish_minutes",
    recordId,
    tenantId,
  });

  const handlePublish = async () => {
    if (!meetingMinutes) {
      action.setError("No approved minutes found to publish.");
      return;
    }
    const res = await action.run(
      (requestId) =>
        publishMinutesAtomically({
          tenantId,
          recordId,
          meetingId: mid,
          meetingTitle: title,
          meetingApprovalStatus: String(meeting.approval_status ?? ""),
          minutesRecordId: meetingMinutes.id,
          minutesId: meetingMinutes.minutes_id || meetingMinutes.id,
          minutesStatus: String(meetingMinutes.approval_status ?? ""),
          audience,
          recipientCount,
          note,
          actorName: actor?.name || "Meeting Secretary",
          requestId,
        }),
      "Unable to publish minutes.",
    );
    if (res) {
      toast.success("Minutes published and queued for distribution.");
      onClose();
    }
  };

  return (
    <AppModal
      open
      title="Publish & Distribute Minutes"
      subtitle={title}
      size="md"
      onClose={onClose}
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.busy}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={() => void handlePublish()} disabled={action.busy || !meetingMinutes}>
            {action.busy ? "Publishing…" : "Publish Minutes"}
          </PrimaryButton>
        </>
      }
    >
      <ModalErrorBanner message={action.error} />
      <div className="space-y-3 text-sm">
        <p className="text-xs text-[var(--muted-foreground)]">
          Minutes: <strong>{meetingMinutes ? `${meetingMinutes.minutes_id || meetingMinutes.id} (${meetingMinutes.approval_status})` : "None"}</strong> · Recipients: <strong>{recipientCount}</strong>
        </p>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Distribution Audience</span>
          <select
            value={audience}
            onChange={(e) => setAudience(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          >
            <option value="All Meeting Participants">All Meeting Participants</option>
            <option value="Board Members Only">Board Members Only</option>
            <option value="Leadership & Secretary">Leadership &amp; Secretary</option>
          </select>
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Distribution Note</span>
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
