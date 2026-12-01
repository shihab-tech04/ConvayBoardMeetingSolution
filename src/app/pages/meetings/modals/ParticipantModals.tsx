/**
 * Participant Contextual Modals:
 *  - ManageParticipantsModal
 *  - SendInvitationsModal
 *  - ManageRSVPModal
 *  - AddExternalInviteeModal
 *  - AssignAlternateModal
 *  - ConfirmParticipantsModal
 */
import React, { useMemo, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import { AppModal } from "../../../components/modals/AppModal";
import { PrimaryButton } from "../../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../../components/buttons/SecondaryButton";
import { UnifiedDataTable } from "../../../components/tables";
import type { ColDef, RowAction, TableRow } from "../../modulePageUtils";
import {
  useMeetingParticipantLinkRegistry,
  useMeetingRegistry,
  useParticipantRegistry,
  useRSVPRegistry,
  type MeetingParticipant,
} from "../../../data/boardMeetingData";
import { contextualLeadershipRemovalBlocker } from "../../return-register/contextualLeadershipProtection";
import {
  addExternalInviteeAtomic,
  assignAlternateAtomic,
  confirmParticipantRosterAtomic,
  queueMeetingInvitationsAtomic,
  reopenParticipantRoster,
  updateParticipantRsvpAtomic,
} from "../../../services/meetings/preMeetingLifecycleService";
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

// ─── 1. Manage Participants Modal ─────────────────────────────────────────────

export function ManageParticipantsModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const partReg = useParticipantRegistry();
  const meetingReg = useMeetingRegistry();
  const mid = meetingIdOf(meeting);
  const title = meetingTitleOf(meeting);

  const [nameInput, setNameInput] = useState("");
  const [role, setRole] = useState("Member");
  const [attendanceReq, setAttendanceReq] = useState<"Mandatory" | "Optional" | "By Invitation">("Mandatory");
  const [adding, setAdding] = useState(false);
  const addingRef = useRef(false);
  const removingRef = useRef<Set<string>>(new Set());

  const meetingParticipants = useMemo(
    () => partReg.items.filter((p) => p.meeting_id === mid),
    [partReg.items, mid],
  );

  const cols: ColDef[] = useMemo(
    () => [
      { type: "col", col: { key: "name", label: "Participant" } },
      { type: "col", col: { key: "role", label: "Role" } },
      { type: "col", col: { key: "attendance_requirement", label: "Attendance" } },
      { type: "col", col: { key: "rsvp_status", label: "RSVP", badge: true } },
    ],
    [],
  );

  const actions: RowAction[] = useMemo(
    () => [{ id: "remove", label: "Remove", icon: Trash2, color: "var(--destructive, #dc2626)" }],
    [],
  );

  const handleAdd = async () => {
    const clean = nameInput.trim();
    if (!clean) {
      toast.error("Enter a participant name or email.");
      return;
    }
    if (addingRef.current) return;
    addingRef.current = true;
    setAdding(true);
    try {
      const reqId = createActionRequestId();
      const newId = stableRecordId("PRT", mid, reqId);
      const isEmail = clean.includes("@");
      const newParticipant: MeetingParticipant = {
        id: newId,
        participant_id: newId,
        meeting_id: mid,
        meeting_title: title,
        name: isEmail ? clean.split("@")[0] : clean,
        designation: role,
        organization: "",
        role,
        attendance_requirement: attendanceReq,
        email: isEmail ? clean : "",
        phone: "",
        rsvp_status: "Pending",
        attendance_status: "Not Yet",
        joined_at: "",
        left_at: "",
        proxy_for: "",
        conflict_declared: "No",
        created_at: new Date().toISOString(),
      };
      const ok = await partReg.add(newParticipant);
      if (ok) {
        setNameInput("");
        toast.success("Participant added.");
      } else {
        toast.error("Participant could not be added. Please retry.");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Unable to add participant.");
    } finally {
      addingRef.current = false;
      setAdding(false);
    }
  };

  const handleActionClick = async (actionId: string, row: TableRow) => {
    if (actionId !== "remove") return;
    const rowId = String(row.id ?? "");
    if (!rowId || removingRef.current.has(rowId)) return;
    removingRef.current.add(rowId);
    try {
      await Promise.all([
        meetingReg.refresh?.() ?? Promise.resolve(),
        partReg.refresh?.() ?? Promise.resolve(),
      ]);
      const latestMeeting =
        (meetingReg.getById?.(meetingRecordIdOf(meeting)) as Record<string, unknown> | undefined) ??
        (meeting as Record<string, unknown>);
      const latestParticipant =
        partReg.getById?.(rowId) ?? (row as unknown as MeetingParticipant);

      const blocker = contextualLeadershipRemovalBlocker(latestMeeting, {
        meeting_id: String(latestParticipant.meeting_id ?? mid),
        role: String(latestParticipant.role ?? ""),
        name: String(latestParticipant.name ?? ""),
        user_id: (latestParticipant as unknown as Record<string, unknown>).user_id,
      });
      if (blocker) {
        toast.error(blocker);
        return;
      }

      const removed = await partReg.remove(rowId);
      if (!removed) {
        toast.error("Participant was not removed. Please retry.");
        return;
      }
      toast.success("Participant removed.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Participant was not removed.");
    } finally {
      removingRef.current.delete(rowId);
    }
  };

  return (
    <AppModal
      open
      title="Manage Participants"
      subtitle={title}
      size="lg"
      onClose={onClose}
      footer={<SecondaryButton onClick={onClose}>Close</SecondaryButton>}
    >
      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
          <input
            type="text"
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            placeholder="Full name or email"
            aria-label="Full name or email"
            className="sm:col-span-5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--foreground)]"
          />
          <select
            value={role}
            onChange={(e) => setRole(e.target.value)}
            aria-label="Participant role"
            className="sm:col-span-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-sm text-[var(--foreground)]"
          >
            <option value="Member">Member</option>
            <option value="Observer">Observer</option>
            <option value="Presenter">Presenter</option>
            <option value="Guest">Guest</option>
            <option value="Advisor">Advisor</option>
          </select>
          <select
            value={attendanceReq}
            onChange={(e) =>
              setAttendanceReq(e.target.value as "Mandatory" | "Optional" | "By Invitation")
            }
            aria-label="Attendance requirement"
            className="sm:col-span-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-sm text-[var(--foreground)]"
          >
            <option value="Mandatory">Mandatory</option>
            <option value="Optional">Optional</option>
            <option value="By Invitation">By Invitation</option>
          </select>
          <div className="sm:col-span-1 flex items-center">
            <PrimaryButton onClick={() => void handleAdd()} disabled={adding}>
              Add
            </PrimaryButton>
          </div>
        </div>

        <UnifiedDataTable
          variant="compact"
          totalCount={meetingParticipants.length}
          cols={cols}
          rows={meetingParticipants as unknown as TableRow[]}
          actions={actions}
          onActionClick={(actionId, row) => void handleActionClick(actionId, row)}
          emptyLabel="No participants assigned to this meeting yet."
        />
      </div>
    </AppModal>
  );
}

// ─── 2. Send Invitations Modal ────────────────────────────────────────────────

export function SendInvitationsModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const actor = useCurrentActor();
  const partReg = useParticipantRegistry();
  const linkReg = useMeetingParticipantLinkRegistry();
  const rsvpReg = useRSVPRegistry();

  const recordId = meetingRecordIdOf(meeting);
  const mid = meetingIdOf(meeting);
  const title = meetingTitleOf(meeting);
  const tenantId = meetingTenantOf(meeting);

  const [channel, setChannel] = useState("In-App + Calendar Queue");
  const [note, setNote] = useState("");
  const action = useIdempotentModalAction({
    actionKey: "send_invitations",
    recordId,
    tenantId,
  });

  const meetingParticipants = useMemo(
    () => partReg.items.filter((p) => p.meeting_id === mid),
    [partReg.items, mid],
  );
  const meetingLinks = useMemo(
    () => linkReg.items.filter((l) => l.meeting_id === mid),
    [linkReg.items, mid],
  );
  const meetingRsvps = useMemo(
    () => rsvpReg.items.filter((r) => r.meeting_id === mid),
    [rsvpReg.items, mid],
  );

  const handleSend = async () => {
    const res = await action.run(
      (requestId) =>
        queueMeetingInvitationsAtomic({
          tenantId,
          recordId,
          meetingId: mid,
          meetingTitle: title,
          requestId,
          channel,
          note,
          actorName: actor?.name || "Meeting Secretary",
          participants: meetingParticipants.map((p) => ({
            id: p.id,
            participant_id: p.participant_id || p.id,
            name: p.name,
            user_id: (p as unknown as Record<string, unknown>).user_id as string | undefined,
          })),
          participantLinks: meetingLinks.map((l) => ({
            id: l.id,
            invitation_status: l.invitation_status,
            user_id: l.user_id,
          })),
          existingRsvps: meetingRsvps,
          hasMeetingRecord: true,
        }),
      "Unable to queue meeting invitations.",
    );
    if (res) {
      toast.success(`Queued ${res.queuedCount} meeting invitation(s).`);
      onClose();
    }
  };

  return (
    <AppModal
      open
      title="Send Meeting Invitations"
      subtitle={title}
      size="md"
      onClose={onClose}
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.busy}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={() => void handleSend()} disabled={action.busy}>
            {action.busy ? "Queueing…" : "Queue Invitations"}
          </PrimaryButton>
        </>
      }
    >
      <ModalErrorBanner message={action.error} />
      <div className="space-y-3 text-sm">
        <p className="text-xs text-[var(--muted-foreground)]">
          Recipients on roster: <strong>{meetingParticipants.length}</strong>
        </p>
        <label className="block space-y-1">
          <span className="text-xs font-semibold text-[var(--foreground)]">Delivery Channel</span>
          <select
            value={channel}
            onChange={(e) => setChannel(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          >
            <option value="In-App + Calendar Queue">In-App + Calendar Queue</option>
            <option value="Email Queue">Email Queue</option>
            <option value="In-App Notification">In-App Notification</option>
          </select>
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-semibold text-[var(--foreground)]">Invitation Note</span>
          <textarea
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Optional notice to include with the meeting invitation"
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
      </div>
    </AppModal>
  );
}

// ─── 3. Manage RSVP Modal ─────────────────────────────────────────────────────

export function ManageRSVPModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const rsvpReg = useRSVPRegistry();
  const recordId = meetingRecordIdOf(meeting);
  const mid = meetingIdOf(meeting);
  const title = meetingTitleOf(meeting);
  const tenantId = meetingTenantOf(meeting);

  const meetingRsvps = useMemo(
    () => rsvpReg.items.filter((r) => r.meeting_id === mid),
    [rsvpReg.items, mid],
  );

  const [selectedRsvpId, setSelectedRsvpId] = useState(meetingRsvps[0]?.id ?? "");
  const [response, setResponse] = useState("Accepted");
  const [declineReason, setDeclineReason] = useState("");
  const action = useIdempotentModalAction({
    actionKey: "manage_rsvp",
    recordId,
    tenantId,
  });

  const handleSubmit = async () => {
    const res = await action.run(
      (requestId) =>
        updateParticipantRsvpAtomic({
          tenantId,
          recordId,
          meetingId: mid,
          requestId,
          rsvpId: selectedRsvpId || stableRecordId("RSV", mid, requestId),
          response,
          declineReason,
          proxyNominee: "",
        }),
      "Unable to save RSVP response.",
    );
    if (res) {
      toast.success(`RSVP updated to ${response}.`);
      onClose();
    }
  };

  return (
    <AppModal
      open
      title="Manage RSVP"
      subtitle={title}
      size="md"
      onClose={onClose}
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.busy}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={() => void handleSubmit()} disabled={action.busy}>
            {action.busy ? "Saving…" : "Save RSVP"}
          </PrimaryButton>
        </>
      }
    >
      <ModalErrorBanner message={action.error} />
      <div className="space-y-3 text-sm">
        {meetingRsvps.length > 0 && (
          <label className="block space-y-1">
            <span className="text-xs font-semibold">Participant Record</span>
            <select
              value={selectedRsvpId}
              onChange={(e) => setSelectedRsvpId(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
            >
              {meetingRsvps.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.participant_name} ({r.response})
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Response</span>
          <select
            value={response}
            onChange={(e) => setResponse(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          >
            <option value="Accepted">Accepted</option>
            <option value="Tentative">Tentative</option>
            <option value="Declined">Declined</option>
          </select>
        </label>
        {response === "Declined" && (
          <label className="block space-y-1">
            <span className="text-xs font-semibold">Decline Reason</span>
            <textarea
              rows={2}
              value={declineReason}
              onChange={(e) => setDeclineReason(e.target.value)}
              placeholder="Provide reason for declining"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
            />
          </label>
        )}
      </div>
    </AppModal>
  );
}

// ─── 4. Add External Invitee Modal ────────────────────────────────────────────

export function AddExternalInviteeModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const mid = meetingIdOf(meeting);
  const title = meetingTitleOf(meeting);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [organization, setOrganization] = useState("");
  const [role, setRole] = useState("Guest");
  const action = useIdempotentModalAction({
    actionKey: "add_external_invitee",
    recordId: meetingRecordIdOf(meeting),
    tenantId: meetingTenantOf(meeting),
  });

  const handleSave = async () => {
    if (!name.trim()) {
      action.setError("External invitee name is required.");
      return;
    }
    const res = await action.run(
      (requestId) =>
        addExternalInviteeAtomic({
          meetingId: mid,
          meetingTitle: title,
          requestId,
          name,
          email,
          organization,
          role,
        }),
      "Unable to add external invitee.",
    );
    if (res) {
      toast.success("External invitee added.");
      onClose();
    }
  };

  return (
    <AppModal
      open
      title="Add External Invitee"
      subtitle={title}
      size="md"
      onClose={onClose}
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.busy}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={() => void handleSave()} disabled={action.busy}>
            {action.busy ? "Saving…" : "Add Invitee"}
          </PrimaryButton>
        </>
      }
    >
      <ModalErrorBanner message={action.error} />
      <div className="space-y-3 text-sm">
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Full Name</span>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Email</span>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Organization</span>
          <input
            type="text"
            value={organization}
            onChange={(e) => setOrganization(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Role</span>
          <select
            value={role}
            onChange={(e) => setRole(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          >
            <option value="Guest">Guest</option>
            <option value="Advisor">Advisor</option>
            <option value="Observer">Observer</option>
            <option value="Presenter">Presenter</option>
          </select>
        </label>
      </div>
    </AppModal>
  );
}

// ─── 5. Assign Alternate Modal ────────────────────────────────────────────────

export function AssignAlternateModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const partReg = useParticipantRegistry();
  const rsvpReg = useRSVPRegistry();
  const mid = meetingIdOf(meeting);
  const title = meetingTitleOf(meeting);

  const participants = useMemo(
    () => partReg.items.filter((p) => p.meeting_id === mid),
    [partReg.items, mid],
  );
  const [originalId, setOriginalId] = useState(participants[0]?.id ?? "");
  const [alternateName, setAlternateName] = useState("");
  const action = useIdempotentModalAction({
    actionKey: "assign_alternate",
    recordId: meetingRecordIdOf(meeting),
    tenantId: meetingTenantOf(meeting),
  });

  const handleAssign = async () => {
    const orig = participants.find((p) => p.id === originalId);
    if (!orig) {
      action.setError("Select an existing participant to assign an alternate.");
      return;
    }
    if (!alternateName.trim()) {
      action.setError("Enter the alternate or proxy delegate name.");
      return;
    }
    const matchingRsvp = rsvpReg.items.find(
      (r) => r.meeting_id === mid && r.participant_id === (orig.participant_id || orig.id),
    );
    const res = await action.run(
      (requestId) =>
        assignAlternateAtomic({
          meetingId: mid,
          meetingTitle: title,
          requestId,
          originalParticipant: {
            participant_id: orig.participant_id || orig.id,
            name: orig.name,
            organization: orig.organization,
          },
          alternateName,
          matchingRsvpId: matchingRsvp?.id,
        }),
      "Unable to assign alternate.",
    );
    if (res) {
      toast.success("Alternate assigned.");
      onClose();
    }
  };

  return (
    <AppModal
      open
      title="Assign Alternate / Proxy"
      subtitle={title}
      size="md"
      onClose={onClose}
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.busy}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={() => void handleAssign()} disabled={action.busy}>
            {action.busy ? "Saving…" : "Assign Alternate"}
          </PrimaryButton>
        </>
      }
    >
      <ModalErrorBanner message={action.error} />
      <div className="space-y-3 text-sm">
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Represented Participant</span>
          <select
            value={originalId}
            onChange={(e) => setOriginalId(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          >
            {participants.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.role})
              </option>
            ))}
          </select>
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Alternate / Proxy Name</span>
          <input
            type="text"
            value={alternateName}
            onChange={(e) => setAlternateName(e.target.value)}
            placeholder="Full name of nominated alternate"
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
      </div>
    </AppModal>
  );
}

// ─── 6. Confirm / Finalize Roster Modal ───────────────────────────────────────

export function ConfirmParticipantsModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const actor = useCurrentActor();
  const recordId = meetingRecordIdOf(meeting);
  const mid = meetingIdOf(meeting);
  const title = meetingTitleOf(meeting);
  const tenantId = meetingTenantOf(meeting);

  const [note, setNote] = useState("");
  const [finalize, setFinalize] = useState(false);
  const [reopenReason, setReopenReason] = useState("");
  const [mode, setMode] = useState<"confirm" | "reopen">("confirm");

  const action = useIdempotentModalAction({
    actionKey: mode === "reopen" ? "reopen_roster" : "confirm_roster",
    recordId,
    tenantId,
  });

  const handleSubmit = async () => {
    if (mode === "reopen") {
      const res = await action.run(
        (requestId) =>
          reopenParticipantRoster({
            tenantId,
            recordId,
            requestId,
            reason: reopenReason,
          }),
        "Unable to reopen participant roster.",
      );
      if (res) {
        toast.success("Participant roster reopened.");
        onClose();
      }
      return;
    }
    const res = await action.run(
      (requestId) =>
        confirmParticipantRosterAtomic({
          tenantId,
          recordId,
          meetingId: mid,
          requestId,
          actorName: actor?.name || "Meeting Secretary",
          note,
          overrideQuorum: false,
          finalize,
        }),
      "Unable to confirm participant roster.",
    );
    if (res) {
      toast.success(finalize ? "Participant roster finalized." : "Participant roster confirmed.");
      onClose();
    }
  };

  return (
    <AppModal
      open
      title="Confirm Participant Roster"
      subtitle={title}
      size="md"
      onClose={onClose}
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.busy}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={() => void handleSubmit()} disabled={action.busy}>
            {action.busy
              ? "Processing…"
              : mode === "reopen"
                ? "Reopen Roster"
                : finalize
                  ? "Finalize Roster"
                  : "Confirm Roster"}
          </PrimaryButton>
        </>
      }
    >
      <ModalErrorBanner message={action.error} />
      <div className="space-y-3 text-sm">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setMode("confirm")}
            className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${
              mode === "confirm"
                ? "border-[var(--primary)] bg-[var(--primary)]/10 text-[var(--primary)]"
                : "border-[var(--border)] text-[var(--muted-foreground)]"
            }`}
          >
            Confirm / Finalize
          </button>
          <button
            type="button"
            onClick={() => setMode("reopen")}
            className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${
              mode === "reopen"
                ? "border-[var(--primary)] bg-[var(--primary)]/10 text-[var(--primary)]"
                : "border-[var(--border)] text-[var(--muted-foreground)]"
            }`}
          >
            Reopen Finalized Roster
          </button>
        </div>

        {mode === "confirm" ? (
          <>
            <label className="flex items-center gap-2 text-xs font-medium">
              <input
                type="checkbox"
                checked={finalize}
                onChange={(e) => setFinalize(e.target.checked)}
              />
              Lock and finalize roster for meeting start
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-semibold">Confirmation Note</span>
              <textarea
                rows={3}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Optional quorum or roster verification note"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
              />
            </label>
          </>
        ) : (
          <label className="block space-y-1">
            <span className="text-xs font-semibold">Reason for Reopening</span>
            <textarea
              rows={3}
              value={reopenReason}
              onChange={(e) => setReopenReason(e.target.value)}
              placeholder="Provide at least 5 characters explaining why the roster must be reopened"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
            />
          </label>
        )}
      </div>
    </AppModal>
  );
}
