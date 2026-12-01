import React, { useState, useCallback } from "react";
import { AlertTriangle, UserCheck, ShieldCheck, DoorClosed, CheckCircle2, XCircle } from "lucide-react";
import { toast } from "sonner";
import { AppModal } from "../../../components/modals/AppModal";
import { PrimaryButton } from "../../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../../components/buttons/SecondaryButton";
import { UnifiedDataTable } from "../../../components/tables";
import { fc, BADGE } from "../../modulePageUtils";
import type { TableRow } from "../../modulePageUtils";
import { calculateMeetingQuorum } from "../../../utils/quorumCalculation";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import {
  useParticipantRegistry, useMeetingRegistry, useConflictRegistry,
  useGovernanceRegistry, useAgendaRegistry, useMeetingParticipantLinkRegistry,
  useQuorumRuleRegistry, useAttendanceRegistry, useQuorumEventRegistry,
  useLiveMeetingSessionRegistry,
} from "../../../data/boardMeetingData";
import {
  recordConflictDeclarationAtomic,
  endMeetingAtomically,
  stableRecordId,
} from "../../../services/meetings/meetingLifecycleService";
import {
  meetingRef, Field, Input, Select, Textarea,
  ErrorAlert, refreshRegistries, useIdempotentModalAction,
} from "./modalShared";

// ─── 1. Add Conflict Declaration (MT-29) ──────────────────────────────────────

export function AddConflictDeclarationModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const participantReg = useParticipantRegistry();
  const { items: agendaItems } = useAgendaRegistry();
  const conflictReg = useConflictRegistry();
  const { recordId, meetingId, meetingTitle, tenantId } = meetingRef(meeting);
  const action = useIdempotentModalAction({
    actionKey: "conflict_declaration",
    recordId: recordId || meetingId,
    tenantId,
    actorUserId: currentUser?.id,
  });
  const localParticipants = participantReg.items.filter((p) => p.meeting_id === meetingId);
  const localAgenda = agendaItems.filter((a) => a.meeting_id === meetingId);

  const [declaredBy, setDeclaredBy] = useState(localParticipants[0]?.name ?? "");
  const [agendaItem, setAgendaItem] = useState(localAgenda[0]?.agenda_title ?? "");
  const [conflictType, setConflictType] = useState("Financial Interest");
  const [description, setDescription] = useState("");
  const [actionTaken, setActionTaken] = useState("Abstained from vote");

  const handleSave = useCallback(async () => {
    if (!declaredBy.trim()) {
      action.setError("Declaring member is required.");
      toast.error("Declaring member is required.");
      return;
    }
    const matchingPart = localParticipants.find((p) => p.name === declaredBy.trim());
    await action.run(async (requestId) => {
      await recordConflictDeclarationAtomic({
        meetingId,
        meetingTitle,
        requestId,
        declaredBy,
        agendaItem,
        conflictType,
        description,
        actionTaken,
        matchingParticipantId: matchingPart?.id,
      });
      await refreshRegistries(conflictReg, participantReg);
      toast.success("Conflict declaration recorded.");
      onClose();
    }, "Could not record conflict declaration.");
  }, [declaredBy, agendaItem, conflictType, description, actionTaken, meetingId, meetingTitle, localParticipants, conflictReg, participantReg, action, onClose]);

  return (
    <AppModal
      open
      onClose={action.saving ? () => undefined : onClose}
      title="Add Conflict Declaration"
      icon={<AlertTriangle size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.saving}>Cancel</SecondaryButton>
          <PrimaryButton onClick={() => { void handleSave(); }} loading={action.saving} disabled={action.saving}>
            Record Declaration
          </PrimaryButton>
        </>
      }
    >
      <div className="mcm-grid2">
        <Field label="Declared By *">
          {localParticipants.length > 0 ? (
            <select className="entry-form__select" disabled={action.saving} value={declaredBy} onChange={(e) => setDeclaredBy(e.target.value)}>
              {localParticipants.map((p) => <option key={p.participant_id} value={p.name}>{p.name}</option>)}
            </select>
          ) : (
            <Input disabled={action.saving} value={declaredBy} onChange={(e) => setDeclaredBy(e.target.value)} placeholder="Member name" />
          )}
        </Field>
        <Field label="Agenda Item">
          {localAgenda.length > 0 ? (
            <select className="entry-form__select" disabled={action.saving} value={agendaItem} onChange={(e) => setAgendaItem(e.target.value)}>
              <option value="">General / All Items</option>
              {localAgenda.map((a) => <option key={a.agenda_id} value={a.agenda_title}>{a.agenda_title}</option>)}
            </select>
          ) : (
            <Input disabled={action.saving} value={agendaItem} onChange={(e) => setAgendaItem(e.target.value)} placeholder="Agenda item or General" />
          )}
        </Field>
        <Field label="Conflict Type">
          <Select disabled={action.saving} value={conflictType} onChange={(e) => setConflictType(e.target.value)}
            options={["Financial Interest", "Relationship Conflict", "Business Conflict", "Regulatory Conflict", "Other"]} />
        </Field>
        <Field label="Action Taken">
          <Select disabled={action.saving} value={actionTaken} onChange={(e) => setActionTaken(e.target.value)}
            options={["Abstained from vote", "Left the room", "Disclosed and remained", "Referred to committee"]} />
        </Field>
        <div className="mcm-span">
          <Field label="Description">
            <Textarea disabled={action.saving} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Describe the nature of the conflict" rows={3} />
          </Field>
        </div>
        <div className="mcm-span"><ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} /></div>
      </div>
    </AppModal>
  );
}

// ─── 2. Record Attendance (MT-27) ─────────────────────────────────────────────

export function RecordAttendanceModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const { items: participants } = useParticipantRegistry();
  const attendanceReg = useAttendanceRegistry();
  const { recordId, meetingId, meetingTitle, tenantId } = meetingRef(meeting);
  const action = useIdempotentModalAction({
    actionKey: "record_attendance",
    recordId: recordId || meetingId,
    tenantId,
    actorUserId: currentUser?.id,
  });
  const localParticipants = participants.filter((p) => p.meeting_id === meetingId);
  const localAttendance = attendanceReg.items.filter((a) => a.meeting_id === meetingId);

  const [selectedParticipantId, setSelectedParticipantId] = useState(localParticipants[0]?.participant_id ?? "");
  const [participantName, setParticipantName] = useState(localParticipants[0]?.name ?? "");
  const [mode, setMode] = useState("Present");
  const [notes, setNotes] = useState("");

  const handleRecord = useCallback(async () => {
    const matched = localParticipants.find((p) => p.participant_id === selectedParticipantId);
    const resolvedName = (matched?.name || participantName).trim();
    if (!resolvedName) {
      action.setError("Select or enter a participant name to record attendance.");
      return;
    }
    await action.run(async (requestId) => {
      const now = new Date().toISOString();
      const existing = localAttendance.find(
        (a) => (matched?.participant_id && a.participant_id === matched.participant_id) || a.participant_name === resolvedName,
      );
      if (existing) {
        const ok = await attendanceReg.update(existing.id, {
          attendance_mode: mode,
          notes: notes.trim() || existing.notes,
          signed: "Yes",
        } as never);
        if (ok !== true) throw new Error("Attendance update was not confirmed by SQL.");
      } else {
        const attId = stableRecordId("ATT", `${meetingId}:${matched?.participant_id || resolvedName}`, requestId);
        const ok = await attendanceReg.add({
          id: attId,
          attendance_id: attId,
          meeting_id: meetingId,
          meeting_title: meetingTitle,
          participant_id: matched?.participant_id ?? attId,
          participant_name: resolvedName,
          designation: matched?.designation ?? "",
          role: matched?.role ?? "Member",
          check_in_time: now,
          check_out_time: "",
          attendance_mode: mode,
          quorum_eligible: matched?.role === "Observer" || matched?.role === "Presenter" ? "No" : "Yes",
          signed: "Yes",
          notes: notes.trim(),
          request_id: requestId,
          created_at: now,
        } as never);
        if (ok !== true) throw new Error("Attendance record could not be saved to SQL.");
      }
      await refreshRegistries(attendanceReg);
      toast.success(`Attendance recorded for ${resolvedName} (${mode}).`);
      setNotes("");
    }, "Could not record attendance.");
  }, [localParticipants, selectedParticipantId, participantName, localAttendance, mode, notes, attendanceReg, meetingId, meetingTitle, action]);

  return (
    <AppModal
      open
      onClose={action.saving ? () => undefined : onClose}
      title="Record Live Attendance"
      icon={<UserCheck size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.saving}>Close</SecondaryButton>
          <PrimaryButton onClick={() => { void handleRecord(); }} loading={action.saving} disabled={action.saving}>
            Save Attendance Entry
          </PrimaryButton>
        </>
      }
    >
      <div className="mcm-stack mcm-stack--md">
        <div className="mcm-box">
          <strong>{localAttendance.length}</strong> attendance record{localAttendance.length !== 1 ? "s" : ""} logged for {meetingTitle || meetingId}.
        </div>
        {localParticipants.length > 0 ? (
          <Field label="Participant">
            <select
              className="entry-form__select"
              disabled={action.saving}
              value={selectedParticipantId}
              onChange={(e) => {
                setSelectedParticipantId(e.target.value);
                const found = localParticipants.find((p) => p.participant_id === e.target.value);
                setParticipantName(found?.name ?? "");
              }}
            >
              {localParticipants.map((p) => (
                <option key={p.participant_id} value={p.participant_id}>{p.name} ({p.role})</option>
              ))}
            </select>
          </Field>
        ) : (
          <Field label="Participant Name *">
            <Input disabled={action.saving} value={participantName} onChange={(e) => setParticipantName(e.target.value)} placeholder="Enter attendee name" />
          </Field>
        )}
        <div className="mcm-grid2">
          <Field label="Attendance Status">
            <Select disabled={action.saving} value={mode} onChange={(e) => setMode(e.target.value)}
              options={["Present", "Remote", "Arrived Late", "Proxy", "Excused"]} />
          </Field>
          <Field label="Notes">
            <Input disabled={action.saving} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional check-in remark" />
          </Field>
        </div>
        {localAttendance.length > 0 && (
          <UnifiedDataTable
            variant="compact"
            cols={[fc("participant_name", "Attendee"), fc("role", "Role"), BADGE("attendance_mode", "Status")]}
            rows={localAttendance.map((a) => ({ id: a.id, participant_name: a.participant_name, role: a.role, attendance_mode: a.attendance_mode }))}
            totalCount={localAttendance.length}
          />
        )}
        <ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} />
      </div>
    </AppModal>
  );
}

// ─── 3. Verify Live Quorum (MT-28) ────────────────────────────────────────────

export function VerifyQuorumModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const { items: attendanceList } = useAttendanceRegistry();
  const { items: participantLinks } = useMeetingParticipantLinkRegistry();
  const { items: govBodies } = useGovernanceRegistry();
  const { items: quorumRules } = useQuorumRuleRegistry();
  const quorumEventReg = useQuorumEventRegistry();
  const { recordId, meetingId, meetingTitle, committee, tenantId } = meetingRef(meeting);
  const action = useIdempotentModalAction({
    actionKey: "verify_quorum",
    recordId: recordId || meetingId,
    tenantId,
    actorUserId: currentUser?.id,
  });

  const localAttendance = attendanceList.filter((a) => a.meeting_id === meetingId);
  const localLinks = participantLinks.filter((l) => l.meeting_id === meetingId);
  const localEvents = quorumEventReg.items.filter((e) => e.meeting_id === meetingId);

  const presentCount = localAttendance.filter(
    (a) => ["Present", "Remote", "Arrived Late", "Proxy"].includes(a.attendance_mode) && a.quorum_eligible !== "No",
  ).length;

  const calc = calculateMeetingQuorum({
    meetingId, boardCommitteeId: committee, boardCommitteeName: committee,
    participantLinks: localLinks, governanceBodies: govBodies, quorumRules,
  });

  const requiredCount = Math.max(1, calc.requiredCount || 1);
  const effectivePresent = localAttendance.length > 0 ? presentCount : calc.eligibleCount;
  const quorumMet = effectivePresent >= requiredCount;

  const [checkpointType, setCheckpointType] = useState("Opening Quorum Check");
  const [notes, setNotes] = useState(String(meeting.quorum_attestation_note ?? ""));

  const handleLogCheckpoint = useCallback(async () => {
    await action.run(async (requestId) => {
      const now = new Date().toISOString();
      const evId = stableRecordId("QRM", meetingId, requestId);
      const ok = await quorumEventReg.add({
        id: evId, event_id: evId, meeting_id: meetingId, meeting_title: meetingTitle,
        event_type: checkpointType, quorum_required: String(requiredCount),
        quorum_present: String(effectivePresent), quorum_met: quorumMet ? "Yes" : "No",
        recorded_at: now, recorded_by: currentUser?.name || "Chairperson",
        notes: notes.trim(), request_id: requestId, created_at: now,
      } as never);
      if (ok !== true) throw new Error("Quorum checkpoint could not be persisted to SQL.");
      await refreshRegistries(quorumEventReg);
      toast.success(`Quorum checkpoint logged (${quorumMet ? "Quorum Met" : "Quorum Not Met"}).`);
      onClose();
    }, "Could not log quorum verification.");
  }, [quorumEventReg, meetingId, meetingTitle, checkpointType, requiredCount, effectivePresent, quorumMet, currentUser, notes, action, onClose]);

  return (
    <AppModal
      open
      onClose={action.saving ? () => undefined : onClose}
      title="Verify Live Quorum"
      icon={<ShieldCheck size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.saving}>Cancel</SecondaryButton>
          <PrimaryButton onClick={() => { void handleLogCheckpoint(); }} loading={action.saving} disabled={action.saving}>
            Log Quorum Checkpoint
          </PrimaryButton>
        </>
      }
    >
      <div className="mcm-stack mcm-stack--md">
        <div className={`mcm-alert ${quorumMet ? "mcm-alert--ok" : "mcm-alert--err"}`}>
          {quorumMet
            ? <><CheckCircle2 size={16} style={{ color: "var(--color-success)" }} /> <strong>Quorum Satisfied</strong> — {effectivePresent} present of {requiredCount} required.</>
            : <><XCircle size={16} style={{ color: "var(--color-error)" }} /> <strong>Quorum Not Met</strong> — {effectivePresent} present of {requiredCount} required.</>}
        </div>
        <Field label="Checkpoint Type">
          <Select disabled={action.saving} value={checkpointType} onChange={(e) => setCheckpointType(e.target.value)}
            options={["Opening Quorum Check", "Pre-Vote Re-Verification", "Post-Recusal Re-Check", "Closing Verification"]} />
        </Field>
        <Field label="Attestation Note">
          <Textarea disabled={action.saving} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Record quorum verification note for the audit ledger" rows={2} />
        </Field>
        {localEvents.length > 0 && (
          <div className="mcm-muted">Previous checkpoints logged: <strong>{localEvents.length}</strong></div>
        )}
        <ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} />
      </div>
    </AppModal>
  );
}

// ─── 4. End Meeting & Adjourn (MT-33) ─────────────────────────────────────────

export function EndMeetingModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const meetingReg = useMeetingRegistry();
  const attendanceReg = useAttendanceRegistry();
  const liveSessionReg = useLiveMeetingSessionRegistry();
  const { recordId, meetingId, meetingTitle, tenantId } = meetingRef(meeting);
  const action = useIdempotentModalAction({
    actionKey: "end_meeting",
    recordId: recordId || meetingId,
    tenantId,
    actorUserId: currentUser?.id,
  });
  const openAttendance = attendanceReg.items.filter((a) => a.meeting_id === meetingId && !a.check_out_time);
  const activeSessions = liveSessionReg.items.filter(
    (s) => s.meeting_id === meetingId && (s.session_status === "active" || s.session_status === "paused"),
  );

  const [closingNote, setClosingNote] = useState(String(meeting.adjournment_closing_note ?? ""));
  const [sealAttendance, setSealAttendance] = useState(meeting.seal_attendance_on_end !== false);

  const handleEnd = useCallback(async () => {
    await action.run(async (requestId) => {
      await endMeetingAtomically({
        tenantId,
        recordId: recordId || meetingId,
        requestId,
        actorUserId: currentUser?.id || "",
        closingNote,
        sealAttendance,
        openAttendanceIds: openAttendance.map((a) => a.id),
        activeSessionIds: activeSessions.map((s) => s.id),
      });
      await refreshRegistries(
        meetingReg,
        sealAttendance && openAttendance.length > 0 ? attendanceReg : undefined,
        activeSessions.length > 0 ? liveSessionReg : undefined,
      );
      toast.success("Meeting adjourned — transitioned to Awaiting Minutes.");
      onClose();
    }, "Could not adjourn the meeting.");
  }, [tenantId, recordId, meetingId, currentUser, closingNote, sealAttendance, openAttendance, activeSessions, meetingReg, attendanceReg, liveSessionReg, action, onClose]);

  return (
    <AppModal
      open
      onClose={action.saving ? () => undefined : onClose}
      title="End Meeting & Adjourn"
      icon={<DoorClosed size={16} />}
      size="sm"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.saving}>Cancel</SecondaryButton>
          <PrimaryButton onClick={() => { void handleEnd(); }} loading={action.saving} disabled={action.saving}>
            Confirm Adjournment
          </PrimaryButton>
        </>
      }
    >
      <div className="mcm-stack">
        <p className="mcm-muted--md">
          Atomically seal open attendance, close active live sessions, and move <strong>{meetingTitle || meetingId}</strong> into post-meeting minutes preparation.
        </p>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "0.813rem" }}>
          <input type="checkbox" disabled={action.saving} checked={sealAttendance} onChange={(e) => setSealAttendance(e.target.checked)} />
          Seal open attendance check-outs ({openAttendance.length} open)
        </label>
        <Field label="Adjournment Closing Note">
          <Textarea disabled={action.saving} value={closingNote} onChange={(e) => setClosingNote(e.target.value)} placeholder="Optional closing remark or motion to adjourn" rows={2} />
        </Field>
        <ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} />
      </div>
    </AppModal>
  );
}
