/**
 * Live Session Contextual Modals:
 *  - AddConflictDeclarationModal
 *  - RecordAttendanceModal
 *  - VerifyQuorumModal
 *  - EndMeetingModal
 */
import React, { useMemo, useState } from "react";
import { toast } from "sonner";
import { AppModal } from "../../../components/modals/AppModal";
import { PrimaryButton } from "../../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../../components/buttons/SecondaryButton";
import type { TableRow } from "../../modulePageUtils";
import {
  useAttendanceRegistry,
  useConflictRegistry,
  useLiveMeetingSessionRegistry,
  useParticipantRegistry,
  useQuorumEventRegistry,
} from "../../../data/boardMeetingData";
import {
  READINESS_STATES,
  readinessAttendancePatch,
  type ReadinessAttendance,
} from "../../return-register/readinessAttendance";
import { endMeetingAtomically } from "../../../services/meetings/postMeetingLifecycleService";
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

// ─── 1. Add Conflict Declaration Modal ────────────────────────────────────────

export function AddConflictDeclarationModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const actor = useCurrentActor();
  const conflictReg = useConflictRegistry();
  const mid = meetingIdOf(meeting);
  const title = meetingTitleOf(meeting);

  const [participantName, setParticipantName] = useState(actor?.name || "");
  const [agendaRef, setAgendaRef] = useState("");
  const [nature, setNature] = useState("");
  const [recusal, setRecusal] = useState("Recuse from Vote");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSave = async () => {
    if (!participantName.trim() || !nature.trim()) {
      setError("Participant name and conflict description are required.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const id = stableRecordId("CNF", mid, createActionRequestId());
      const ok = await conflictReg.add({
        id,
        conflict_id: id,
        meeting_id: mid,
        meeting_title: title,
        participant_name: participantName.trim(),
        agenda_item: agendaRef.trim() || "General",
        nature_of_interest: nature.trim(),
        action_taken: recusal,
        declared_at: new Date().toISOString(),
        approval_status: "Recorded",
        created_at: new Date().toISOString(),
      } as never);
      if (!ok) {
        setError("Unable to record conflict declaration.");
        return;
      }
      toast.success("Conflict declaration recorded.");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to record conflict declaration.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppModal
      open
      title="Declare Conflict of Interest"
      subtitle={title}
      size="md"
      onClose={onClose}
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={busy}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={() => void handleSave()} disabled={busy}>
            {busy ? "Recording…" : "Record Declaration"}
          </PrimaryButton>
        </>
      }
    >
      <ModalErrorBanner message={error} />
      <div className="space-y-3 text-sm">
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Participant</span>
          <input
            type="text"
            value={participantName}
            onChange={(e) => setParticipantName(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Agenda Reference</span>
          <input
            type="text"
            value={agendaRef}
            onChange={(e) => setAgendaRef(e.target.value)}
            placeholder="Optional agenda item"
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Nature of Conflict</span>
          <textarea
            rows={3}
            value={nature}
            onChange={(e) => setNature(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Recusal Action</span>
          <select
            value={recusal}
            onChange={(e) => setRecusal(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          >
            <option value="Recuse from Vote">Recuse from Vote</option>
            <option value="Leave Room During Item">Leave Room During Item</option>
            <option value="Noted Only">Noted Only</option>
          </select>
        </label>
      </div>
    </AppModal>
  );
}

// ─── 2. Record Attendance Modal ───────────────────────────────────────────────

export function RecordAttendanceModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const partReg = useParticipantRegistry();
  const attReg = useAttendanceRegistry();
  const mid = meetingIdOf(meeting);
  const title = meetingTitleOf(meeting);

  const participants = useMemo(
    () => partReg.items.filter((p) => p.meeting_id === mid),
    [partReg.items, mid],
  );
  const [busyId, setBusyId] = useState<string | null>(null);

  const handleStatusChange = async (participantId: string, participantName: string, status: ReadinessAttendance) => {
    setBusyId(participantId);
    try {
      const now = new Date().toISOString();
      const existing = attReg.items.find(
        (a) => a.meeting_id === mid && a.participant_id === participantId,
      );
      const patch = readinessAttendancePatch(existing, status, now);
      if (existing) {
        await attReg.update(existing.id, patch as never);
      } else {
        const id = stableRecordId("ATT", `${mid}:${participantId}`, createActionRequestId());
        await attReg.add({
          id,
          attendance_id: id,
          meeting_id: mid,
          meeting_title: title,
          participant_id: participantId,
          participant_name: participantName,
          ...patch,
          created_at: now,
        } as never);
      }
      toast.success(`Updated attendance for ${participantName}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Unable to update attendance.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <AppModal
      open
      title="Record Attendance"
      subtitle={title}
      size="lg"
      onClose={onClose}
      footer={<SecondaryButton onClick={onClose}>Close</SecondaryButton>}
    >
      <div className="space-y-2 text-sm">
        {participants.length === 0 ? (
          <p className="text-xs text-[var(--muted-foreground)]">No participants assigned to this meeting.</p>
        ) : (
          participants.map((p) => {
            const pid = p.participant_id || p.id;
            const rec = attReg.items.find((a) => a.meeting_id === mid && a.participant_id === pid);
            const recStatus = (rec as (typeof rec & { attendance_status?: string }) | undefined)?.attendance_status;
            const derivedStatus = recStatus
              || (rec?.check_out_time ? "Left" : rec?.check_in_time ? "Present" : p.attendance_status || "Not Joined");
            const currentStatus = derivedStatus as ReadinessAttendance;
            return (
              <div
                key={p.id}
                className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs"
              >
                <div>
                  <div className="font-semibold text-[var(--foreground)]">{p.name}</div>
                  <div className="text-[11px] text-[var(--muted-foreground)]">{p.role}</div>
                </div>
                <select
                  disabled={busyId === pid}
                  value={READINESS_STATES.includes(currentStatus) ? currentStatus : "Not Joined"}
                  onChange={(e) =>
                    void handleStatusChange(pid, p.name, e.target.value as ReadinessAttendance)
                  }
                  className="rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] px-2.5 py-1.5 text-xs"
                >
                  {READINESS_STATES.map((state) => (
                    <option key={state} value={state}>
                      {state}
                    </option>
                  ))}
                </select>
              </div>
            );
          })
        )}
      </div>
    </AppModal>
  );
}

// ─── 3. Verify Quorum Modal ───────────────────────────────────────────────────

export function VerifyQuorumModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const actor = useCurrentActor();
  const partReg = useParticipantRegistry();
  const attReg = useAttendanceRegistry();
  const quorumReg = useQuorumEventRegistry();
  const mid = meetingIdOf(meeting);
  const title = meetingTitleOf(meeting);

  const [busy, setBusy] = useState(false);

  const participants = partReg.items.filter((p) => p.meeting_id === mid);
  const presentCount = attReg.items.filter((a) => {
    if (a.meeting_id !== mid) return false;
    const status = (a as typeof a & { attendance_status?: string }).attendance_status;
    if (status) {
      return status === "Present" || status === "Temporarily Away";
    }
    return Boolean(a.check_in_time && !a.check_out_time);
  }).length;
  const required = Math.max(1, Math.floor(participants.length / 2) + 1);
  const met = presentCount >= required;

  const handleVerify = async () => {
    setBusy(true);
    try {
      const id = stableRecordId("QRM", mid, createActionRequestId());
      await quorumReg.add({
        id,
        event_id: id,
        meeting_id: mid,
        meeting_title: title,
        present_count: String(presentCount),
        required_count: String(required),
        quorum_status: met ? "Met" : "Not Met",
        verified_by: actor?.name || "Meeting Secretary",
        timestamp: new Date().toISOString(),
        created_at: new Date().toISOString(),
      } as never);
      toast.success(met ? "Quorum verified as Met." : "Quorum check logged (Not Met).");
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Unable to log quorum verification.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppModal
      open
      title="Verify Live Quorum"
      subtitle={title}
      size="md"
      onClose={onClose}
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={busy}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={() => void handleVerify()} disabled={busy}>
            {busy ? "Recording…" : "Record Verification"}
          </PrimaryButton>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] p-3 text-xs">
          Present: <strong>{presentCount}</strong> / Required: <strong>{required}</strong> —{" "}
          <strong className={met ? "text-emerald-600" : "text-amber-600"}>
            {met ? "Quorum Met" : "Below Quorum"}
          </strong>
        </div>
      </div>
    </AppModal>
  );
}

// ─── 4. End / Adjourn Meeting Modal ───────────────────────────────────────────

export function EndMeetingModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const actor = useCurrentActor();
  const attReg = useAttendanceRegistry();
  const sessionReg = useLiveMeetingSessionRegistry();
  const recordId = meetingRecordIdOf(meeting);
  const mid = meetingIdOf(meeting);
  const title = meetingTitleOf(meeting);
  const tenantId = meetingTenantOf(meeting);

  const [closingNote, setClosingNote] = useState("");
  const [sealAttendance, setSealAttendance] = useState(true);

  const action = useIdempotentModalAction({
    actionKey: "end_meeting",
    recordId,
    tenantId,
  });

  const openAttendanceIds = useMemo(
    () =>
      attReg.items
        .filter((a) => a.meeting_id === mid && !a.check_out_time)
        .map((a) => a.id),
    [attReg.items, mid],
  );
  const activeSessionIds = useMemo(
    () =>
      sessionReg.items
        .filter((s) => s.meeting_id === mid && s.session_status === "active")
        .map((s) => s.id),
    [sessionReg.items, mid],
  );

  const handleAdjourn = async () => {
    const res = await action.run(
      (requestId) =>
        endMeetingAtomically({
          tenantId,
          recordId,
          actorUserId: actor?.id,
          closingNote,
          sealAttendance,
          openAttendanceIds,
          activeSessionIds,
          requestId,
        }),
      "Unable to adjourn meeting.",
    );
    if (res) {
      toast.success("Meeting adjourned and attendance sealed.");
      onClose();
    }
  };

  return (
    <AppModal
      open
      title="End & Adjourn Meeting"
      subtitle={title}
      size="md"
      onClose={onClose}
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.busy}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={() => void handleAdjourn()} disabled={action.busy}>
            {action.busy ? "Adjourning…" : "Adjourn Meeting"}
          </PrimaryButton>
        </>
      }
    >
      <ModalErrorBanner message={action.error} />
      <div className="space-y-3 text-sm">
        <label className="flex items-center gap-2 text-xs font-medium">
          <input
            type="checkbox"
            checked={sealAttendance}
            onChange={(e) => setSealAttendance(e.target.checked)}
          />
          Seal open attendance check-outs ({openAttendanceIds.length} open)
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Closing Note</span>
          <textarea
            rows={3}
            value={closingNote}
            onChange={(e) => setClosingNote(e.target.value)}
            placeholder="Record adjournment motion or closing remarks"
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
      </div>
    </AppModal>
  );
}
