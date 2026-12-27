import React, { useState, useCallback, useEffect } from "react";
import { Users, UserPlus, UserCheck, RefreshCw, Send, ShieldCheck, CheckCircle2, XCircle, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { AppModal } from "../../../components/modals/AppModal";
import { PrimaryButton } from "../../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../../components/buttons/SecondaryButton";
import { UnifiedDataTable } from "../../../components/tables";
import { fc, BADGE } from "../../modulePageUtils";
import type { TableRow, ColDef } from "../../modulePageUtils";
import { contextualLeadershipRemovalBlocker } from "../../return-register/contextualLeadershipProtection";
import { calculateMeetingQuorum, quorumStatusLabel } from "../../../utils/quorumCalculation";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import {
  useParticipantRegistry, useMeetingRegistry, useRSVPRegistry,
  useGovernanceRegistry, useMeetingParticipantLinkRegistry,
  useQuorumRuleRegistry, useDeliveryRegistry,
  MEETING_ROLES,
} from "../../../data/boardMeetingData";
import {
  queueMeetingInvitationsAtomic,
  retryMeetingInvitations,
  readPreMeetingInvitations,
  readMyPreMeetingRsvp,
  updateParticipantRsvpAtomic,
  addExternalInviteeAtomic,
  assignAlternateAtomic,
  revokeAlternateAtomic,
  readPreMeetingRoster,
  readRosterFinalization,
  confirmParticipantRosterAtomic,
  reopenParticipantRoster,
  stableRecordId,
} from "../../../services/meetings/meetingLifecycleService";
import {
  meetingRef, Field, Input, Select, Textarea, StatusBadge,
  EmptyState, ErrorAlert, RegistryLookupNotice, formatParticipantOptionLabel,
  refreshRegistries, useIdempotentModalAction,
} from "./modalShared";

// ─── 1. Manage Participants ────────────────────────────────────────────────────

export function ManageParticipantsModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const participantRegistry = useParticipantRegistry();
  const linkRegistry = useMeetingParticipantLinkRegistry();
  const { items: participants, add, remove } = participantRegistry;
  const meetingRegistry = useMeetingRegistry();
  const { recordId, meetingId, meetingTitle, committee, tenantId } = meetingRef(meeting);
  const action = useIdempotentModalAction({
    actionKey: "manage_participants",
    recordId: recordId || meetingId,
    tenantId,
  });
  const local = participants.filter((p) => p.meeting_id === meetingId && String(p.alternate_status ?? "").toLowerCase() !== "revoked");

  const [name, setName] = useState("");
  const [role, setRole] = useState("Member");
  const [req, setReq] = useState("Mandatory");

  const handleAdd = useCallback(async () => {
    if (!name.trim()) {
      action.setError("Name is required.");
      toast.error("Name is required.");
      return;
    }
    await action.run(
      async (requestId) => {
        const pId = stableRecordId("PRT", meetingId, requestId);
        const accepted = await add({
          id: pId, participant_id: pId, meeting_id: meetingId, meeting_title: meetingTitle,
          name: name.trim(), designation: "", organization: committee,
          role, attendance_requirement: req, email: "", phone: "", rsvp_status: "Pending",
          attendance_status: "Not Yet", joined_at: "", left_at: "", proxy_for: "",
          conflict_declared: "No", request_id: requestId, created_at: new Date().toISOString(),
        } as never);
        if (accepted !== true) throw new Error("Participant was not saved. Review and retry.");
        setName("");
        toast.success("Participant added.");
      },
      "Participant was not saved. Review and retry.",
      { payload: { name: name.trim(), role, req } },
    );
  }, [name, role, req, meetingId, meetingTitle, committee, add, action]);

  const handleRemove = async (rowId: string) => {
    await action.run(async (requestId) => {
      if (!meetingRegistry.refresh || !participantRegistry.refresh) {
        throw new Error("Current SQL roster is unavailable. Refresh and retry.");
      }
      await refreshRegistries(meetingRegistry, participantRegistry, linkRegistry);
      const currentMeeting = meetingRegistry.getById(recordId);
      const participant = participantRegistry.getById(rowId);
      if (!currentMeeting || !participant || String(currentMeeting.meeting_id) !== meetingId) {
        throw new Error("Meeting or participant changed. Refresh and retry.");
      }
      if (String(participant.alternate_status ?? "").toLowerCase() === "active" &&
          String(participant.proxy_for_participant_id ?? "").trim()) {
        await revokeAlternateAtomic({
          tenantId,
          meetingId,
          originalParticipantId: String(participant.proxy_for_participant_id),
          requestId,
        });
        await refreshRegistries(participantRegistry, linkRegistry);
        toast.success("Alternate revoked. Original eligibility restored.");
        return;
      }
      if (String(participant.proxy_status ?? "").toLowerCase() === "active") {
        throw new Error("Revoke the assigned alternate before removing this participant.");
      }
      const blocker = contextualLeadershipRemovalBlocker(
        currentMeeting as unknown as Record<string, unknown>,
        participant,
      );
      if (blocker) throw new Error(blocker);
      if ((await remove(rowId)) !== true) {
        throw new Error("Participant was not removed. Review and retry.");
      }
      toast.success("Participant removed.");
    }, "Participant could not be removed. Retry.");
  };

  return (
    <AppModal
      open
      onClose={action.saving ? () => undefined : onClose}
      title="Manage Participants"
      icon={<Users size={16} />}
      size="lg"
      footer={<SecondaryButton onClick={onClose} disabled={action.saving}>Close</SecondaryButton>}
    >
      <div className="mcm-stack mcm-stack--lg">
        <div className="mcm-toolbar">
          <Field label="Name / Email">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Full name or email" />
          </Field>
          <Field label="Meeting Role">
            <Select value={role} onChange={(e) => setRole(e.target.value)} options={MEETING_ROLES} />
          </Field>
          <Field label="Attendance">
            <Select value={req} onChange={(e) => setReq(e.target.value)} options={["Mandatory", "Optional", "By Invitation"]} />
          </Field>
          <PrimaryButton onClick={() => { void handleAdd(); }} disabled={action.saving}>Add</PrimaryButton>
        </div>

        <UnifiedDataTable
          variant="compact"
          cols={[fc("name", "Name"), fc("role", "Role"), fc("attendance_requirement", "Attendance"), BADGE("rsvp_status", "RSVP")]}
          rows={local.map((p) => ({
            id: p.id,
            name: p.name,
            role: p.role,
            attendance_requirement: p.attendance_requirement,
            rsvp_status: String(p.rsvp_status ?? "Pending"),
          }))}
          totalCount={local.length}
          actions={[{ id: "remove", label: "Remove", icon: XCircle, color: "var(--color-error)" }]}
          onActionClick={(_id, row) => { void handleRemove(String(row.id)); }}
          emptyLabel="No participants added yet."
          aria-label="Participants"
        />
        <ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} />
      </div>
    </AppModal>
  );
}

// ─── 2. Send / Queue Invitations (MT-19) ──────────────────────────────────────

export function SendInvitationsModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const participantReg = useParticipantRegistry();
  const linkReg = useMeetingParticipantLinkRegistry();
  const rsvpReg = useRSVPRegistry();
  const deliveryReg = useDeliveryRegistry();
  const meetingReg = useMeetingRegistry();
  const { recordId, meetingId, meetingTitle, tenantId } = meetingRef(meeting);
  const action = useIdempotentModalAction({
    actionKey: "queue_invitations",
    recordId: recordId || meetingId,
    tenantId,
    actorUserId: currentUser?.id,
  });

  const local = participantReg.items.filter((p) => p.meeting_id === meetingId);
  const localLinks = linkReg.items.filter((l) => l.meeting_id === meetingId);
  const [channel, setChannel] = useState(String(meeting.invitation_channel ?? "In-App + Calendar Queue"));
  const [note, setNote] = useState(String(meeting.include_ics_notice_note ?? ""));
  const [serverInvitations, setServerInvitations] = useState<Record<string, unknown>[]>([]);

  useEffect(() => {
    let active = true;
    void readPreMeetingInvitations({ tenantId, recordId: recordId || meetingId })
      .then((receipt) => {
        if (active && receipt?.items) setServerInvitations(receipt.items);
      })
      .catch(() => { /* Non-blocking read enrichment */ });
    return () => { active = false; };
  }, [tenantId, recordId, meetingId]);

  const hasRetryable = serverInvitations.some(
    (inv) => inv.status === "failed" || inv.delivery_status === "Failed",
  );

  const handleQueue = useCallback(async () => {
    if (local.length === 0) return;
    await action.run(
      async (requestId) => {
        const result = await queueMeetingInvitationsAtomic({
          tenantId,
          recordId,
          meetingId,
          meetingTitle,
          requestId,
          channel,
          note,
          actorName: currentUser?.name || "Meeting Secretary",
          participants: local.map((p) => ({
            id: p.id,
            participant_id: p.participant_id,
            name: p.name,
            user_id: p.user_id,
          })),
          participantLinks: localLinks.map((l) => ({
            id: l.id,
            invitation_status: l.invitation_status,
            user_id: l.user_id,
          })),
          existingRsvps: rsvpReg.items,
          hasMeetingRecord: Boolean(meetingReg.getById(recordId)),
        });
        await refreshRegistries(rsvpReg, linkReg, deliveryReg, meetingReg);
        toast.success(
          result.deliveryStatus === "Delivered"
            ? `Invitations delivered to ${result.queuedCount} participant${result.queuedCount !== 1 ? "s" : ""}.`
            : `Invitations queued for ${result.queuedCount} participant${result.queuedCount !== 1 ? "s" : ""} (awaiting delivery confirmation).`,
        );
        onClose();
      },
      "Failed to save and queue invitations.",
      { payload: { channel, note: note.trim(), count: local.length } },
    );
  }, [local, localLinks, rsvpReg, linkReg, deliveryReg, meetingReg, tenantId, recordId, meetingId, meetingTitle, channel, note, currentUser, action, onClose]);

  const handleRetryFailed = useCallback(async () => {
    await action.run(
      async (requestId) => {
        await retryMeetingInvitations({
          tenantId,
          recordId: recordId || meetingId,
          requestId,
          note,
        });
        await refreshRegistries(rsvpReg, linkReg, deliveryReg, meetingReg);
        toast.success("Failed invitations re-queued for delivery.");
        onClose();
      },
      "Could not retry failed invitations.",
      { payload: { retry: true, note: note.trim() } },
    );
  }, [tenantId, recordId, meetingId, note, rsvpReg, linkReg, deliveryReg, meetingReg, action, onClose]);

  return (
    <AppModal
      open
      onClose={action.saving ? () => undefined : onClose}
      title="Queue Invitations"
      icon={<Send size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.saving}>Cancel</SecondaryButton>
          {hasRetryable && (
            <SecondaryButton onClick={() => { void handleRetryFailed(); }} disabled={action.saving}>
              Retry Failed
            </SecondaryButton>
          )}
          <PrimaryButton
            onClick={() => { void handleQueue(); }}
            loading={action.saving}
            disabled={local.length === 0 || action.saving}
          >
            Queue for {local.length} Participant{local.length !== 1 ? "s" : ""}
          </PrimaryButton>
        </>
      }
    >
      {local.length === 0 ? (
        <EmptyState icon={Send} message="No participants added to this meeting yet. Add participants first." />
      ) : (
        <div className="mcm-stack">
          <p className="mcm-muted--md">
            Atomically creates missing RSVP rows, marks pending participant links as queued, and records a queued delivery entry in SQL. Links are only marked sent after confirmed dispatch.
          </p>
          <Field label="Notice Channel">
            <Select
              value={channel}
              disabled={action.saving}
              onChange={(e) => setChannel(e.target.value)}
              options={["In-App + Calendar Queue", "In-App Notification Only", "Formal Notice + Calendar Queue"]}
            />
          </Field>
          <Field label="Cover Message (optional)">
            <Textarea
              value={note}
              disabled={action.saving}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Optional instructions or agenda summary for invitees"
              rows={2}
            />
          </Field>
          <ul className="mcm-stack mcm-stack--sm" style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {local.map((p) => (
              <li key={p.id} className="mcm-row-item">
                <span>{p.name} — <em>{p.role}</em></span>
                <StatusBadge value={String(p.rsvp_status ?? "Pending")} />
              </li>
            ))}
          </ul>
          <ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} />
        </div>
      )}
    </AppModal>
  );
}

// ─── 3. Manage RSVP (MT-20) ───────────────────────────────────────────────────

export function ManageRSVPModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const rsvpReg = useRSVPRegistry();
  const participantReg = useParticipantRegistry();
  const linkReg = useMeetingParticipantLinkRegistry();
  const { recordId, meetingId, tenantId } = meetingRef(meeting);
  const action = useIdempotentModalAction({
    actionKey: "manage_rsvp",
    recordId: recordId || meetingId,
    tenantId,
    actorUserId: currentUser?.id,
  });
  const local = rsvpReg.items.filter((r) => r.meeting_id === meetingId);
  const allowTentative = meeting.rsvp_allow_tentative !== false && meeting.rsvp_allow_tentative !== "false";
  const requireDeclineReason = Boolean(meeting.rsvp_require_decline_reason);

  const [declinePrompt, setDeclinePrompt] = useState<{ id: string; reason: string; proxy: string } | null>(null);
  const [myRsvpStatus, setMyRsvpStatus] = useState<string | null>(null);
  const responseOptions = ["Pending", "Accepted", "Declined", ...(allowTentative ? ["Tentative"] : []), "Proxy"];

  useEffect(() => {
    let active = true;
    void readMyPreMeetingRsvp({ tenantId, recordId: recordId || meetingId })
      .then((receipt) => {
        if (active && receipt?.raw && typeof receipt.raw.response === "string") {
          setMyRsvpStatus(receipt.raw.response);
        }
      })
      .catch(() => { /* Non-blocking read enrichment */ });
    return () => { active = false; };
  }, [tenantId, recordId, meetingId]);

  const commitChange = useCallback(async (id: string, response: string, declineReason = "", proxyNominee = "") => {
    const record = rsvpReg.items.find((r) => r.id === id);
    if (!record) return;
    if (requireDeclineReason && response === "Declined" && !declineReason.trim()) {
      setDeclinePrompt({ id, reason: record.decline_reason || "", proxy: record.proxy_nominee || "" });
      return;
    }
    const matchingParticipant = participantReg.items.find(
      (p) =>
        p.meeting_id === meetingId &&
        (record.participant_id
          ? p.participant_id === record.participant_id
          : p.name === record.participant_name),
    );
    const matchingLink = matchingParticipant?.user_id
      ? linkReg.items.find((l) => l.meeting_id === meetingId && l.user_id === matchingParticipant.user_id)
      : undefined;

    await action.run(
      async (requestId) => {
        await updateParticipantRsvpAtomic({
          tenantId,
          recordId: recordId || meetingId,
          meetingId,
          requestId,
          rsvpId: id,
          response,
          declineReason,
          proxyNominee,
          participantId: matchingParticipant?.id,
          participantLink: matchingLink
            ? { id: matchingLink.id, invitation_status: matchingLink.invitation_status }
            : undefined,
        });
        await refreshRegistries(rsvpReg, participantReg, linkReg);
        setDeclinePrompt(null);
        toast.success(`RSVP updated to ${response} for ${record.participant_name}.`);
      },
      "Could not update RSVP.",
      { payload: { id, response, declineReason, proxyNominee } },
    );
  }, [rsvpReg, participantReg, linkReg, tenantId, recordId, meetingId, requireDeclineReason, action]);

  const rsvpCols: ColDef[] = [
    fc("participant_name", "Participant"),
    BADGE("response", "Current Response"),
    {
      type: "col" as const,
      col: {
        key: "response",
        label: "Update Response",
        truncate: "none" as const,
        renderCell: (_val, row) => {
          const rowId = String(row["id"]);
          return (
            <Select
              aria-label={`RSVP response for ${String(row["participant_name"] ?? rowId)}`}
              disabled={action.saving}
              value={String(row["response"] ?? "Pending")}
              onChange={(e) => { void commitChange(rowId, e.target.value); }}
              options={responseOptions}
              style={{ fontSize: "0.813rem", padding: "0.25rem 0.5rem" }}
            />
          );
        },
      },
    },
    fc("response_date", "Date"),
  ];

  return (
    <AppModal
      open
      onClose={action.saving ? () => undefined : onClose}
      title="Manage RSVP"
      icon={<UserCheck size={16} />}
      size="lg"
      footer={<SecondaryButton onClick={onClose} disabled={action.saving}>Close</SecondaryButton>}
    >
      <div className="mcm-stack">
        {myRsvpStatus && (
          <div className="mcm-box">
            Your server-verified RSVP status: <strong>{myRsvpStatus}</strong>
          </div>
        )}
        {declinePrompt && (
          <div className="mcm-box" style={{ display: "grid", gap: "0.5rem" }}>
            <strong style={{ fontSize: "0.875rem" }}>Decline Reason Required</strong>
            <Textarea
              aria-label="Reason for Declining"
              value={declinePrompt.reason}
              disabled={action.saving}
              onChange={(e) => setDeclinePrompt((prev) => (prev ? { ...prev, reason: e.target.value } : null))}
              placeholder="Enter reason for declining"
              rows={2}
            />
            <div style={{ display: "flex", gap: "0.5rem", justifyContent: "flex-end" }}>
              <SecondaryButton onClick={() => setDeclinePrompt(null)} disabled={action.saving}>Cancel</SecondaryButton>
              <PrimaryButton
                disabled={!declinePrompt.reason.trim() || action.saving}
                loading={action.saving}
                onClick={() => { void commitChange(declinePrompt.id, "Declined", declinePrompt.reason); }}
              >
                Confirm Decline
              </PrimaryButton>
            </div>
          </div>
        )}
        <UnifiedDataTable
          variant="compact"
          cols={rsvpCols}
          rows={local.map((r) => ({
            id: r.id,
            participant_name: r.participant_name,
            response: String(r.response ?? "Pending"),
            response_date: String(r.response_date || "—"),
          }))}
          totalCount={local.length}
          emptyLabel="No RSVP records for this meeting. Queue invitations first."
          aria-label="RSVP Management"
        />
        <ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} />
      </div>
    </AppModal>
  );
}

// ─── 4. Add External Invitee ──────────────────────────────────────────────────

export function AddExternalInviteeModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const participantReg = useParticipantRegistry();
  const rsvpReg = useRSVPRegistry();
  const { recordId, meetingId, meetingTitle, tenantId } = meetingRef(meeting);
  const action = useIdempotentModalAction({
    actionKey: "add_external_invitee",
    recordId: recordId || meetingId,
    tenantId,
    actorUserId: currentUser?.id,
  });

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [org, setOrg] = useState("");
  const [role, setRole] = useState("External Invitee");

  const handleAdd = useCallback(async () => {
    if (!name.trim()) { action.setError("Name is required."); toast.error("Name is required."); return; }
    await action.run(
      async (requestId) => {
        await addExternalInviteeAtomic({
          meetingId,
          meetingTitle,
          requestId,
          name,
          email,
          organization: org,
          role,
        });
        await refreshRegistries(participantReg, rsvpReg);
        toast.success("External invitee added.");
        onClose();
      },
      "Could not add external invitee.",
      { payload: { name: name.trim(), email: email.trim(), org: org.trim(), role } },
    );
  }, [name, email, org, role, meetingId, meetingTitle, participantReg, rsvpReg, action, onClose]);

  return (
    <AppModal
      open
      onClose={action.saving ? () => undefined : onClose}
      title="Add External Invitee"
      icon={<UserPlus size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.saving}>Cancel</SecondaryButton>
          <PrimaryButton onClick={() => { void handleAdd(); }} loading={action.saving} disabled={action.saving}>
            Add Invitee
          </PrimaryButton>
        </>
      }
    >
      <div className="mcm-grid2">
        <div className="mcm-span"><Field label="Full Name *"><Input disabled={action.saving} value={name} onChange={(e) => setName(e.target.value)} placeholder="Full name" /></Field></div>
        <Field label="Email"><Input type="email" disabled={action.saving} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="email@example.com" /></Field>
        <Field label="Organization"><Input disabled={action.saving} value={org} onChange={(e) => setOrg(e.target.value)} placeholder="Company or institution" /></Field>
        <Field label="Role"><Select disabled={action.saving} value={role} onChange={(e) => setRole(e.target.value)} options={["External Invitee", "Observer", "Advisor", "Guest"]} /></Field>
        <div className="mcm-span"><ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} /></div>
      </div>
    </AppModal>
  );
}

// ─── 5. Assign Alternate ──────────────────────────────────────────────────────

export function AssignAlternateModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const participantReg = useParticipantRegistry();
  const rsvpReg = useRSVPRegistry();
  const { recordId, meetingId, meetingTitle, tenantId } = meetingRef(meeting);
  const action = useIdempotentModalAction({
    actionKey: "assign_alternate",
    recordId: recordId || meetingId,
    tenantId,
    actorUserId: currentUser?.id,
  });
  const local = participantReg.items.filter((p) => p.meeting_id === meetingId && p.is_alternate !== true && String(p.alternate_status ?? "").toLowerCase() !== "revoked");
  const [forPart, setForPart] = useState(local[0]?.participant_id ?? "");
  const [altName, setAltName] = useState("");

  const handleSave = useCallback(async () => {
    if (!altName.trim()) { action.setError("Alternate name is required."); toast.error("Alternate name is required."); return; }
    const original = local.find((p) => p.participant_id === forPart);
    if (!original) { action.setError("Select an existing participant."); return; }
    const matchingRsvp = rsvpReg.items.find(
      (r) =>
        r.meeting_id === meetingId &&
        (r.participant_id
          ? r.participant_id === original.participant_id
          : r.participant_name === original.name),
    );
    await action.run(
      async (requestId) => {
        await assignAlternateAtomic({
          tenantId,
          meetingId,
          meetingTitle,
          requestId,
          originalParticipant: {
            participant_id: original.participant_id,
            name: original.name,
            organization: String(original.organization ?? ""),
          },
          alternateName: altName,
          matchingRsvpId: matchingRsvp?.id,
        });
        await refreshRegistries(participantReg, rsvpReg);
        toast.success(`Alternate assigned for ${original.name}.`);
        onClose();
      },
      "Could not assign alternate.",
      { payload: { forPart, altName: altName.trim() } },
    );
  }, [altName, forPart, meetingId, meetingTitle, participantReg, rsvpReg, action, onClose]);

  return (
    <AppModal
      open
      onClose={action.saving ? () => undefined : onClose}
      title="Assign Alternate"
      icon={<RefreshCw size={16} />}
      size="sm"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.saving}>Cancel</SecondaryButton>
          <PrimaryButton onClick={() => { void handleSave(); }} loading={action.saving} disabled={local.length === 0 || action.saving}>
            Assign
          </PrimaryButton>
        </>
      }
    >
      {local.length === 0 ? (
        participantReg.loading || participantReg.error ? (
          <RegistryLookupNotice
            loading={participantReg.loading}
            error={participantReg.error}
            emptyMessage="No participants found for this meeting."
            onRetry={participantReg.refresh ? () => { void participantReg.refresh?.(); } : undefined}
            disabled={action.saving}
          />
        ) : (
          <EmptyState icon={Users} message="No participants found for this meeting." />
        )
      ) : (
        <div className="mcm-stack">
          <Field label="Assign Alternate For">
            <select className="entry-form__select" disabled={action.saving} value={forPart} onChange={(e) => setForPart(e.target.value)}>
              {local.map((p) => (
                <option key={p.participant_id} value={p.participant_id}>
                  {formatParticipantOptionLabel(p, local)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Active Company Member Name or Email *"><Input disabled={action.saving} value={altName} onChange={(e) => setAltName(e.target.value)} placeholder="Exact active member name or email" /></Field>
          <ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} />
        </div>
      )}
    </AppModal>
  );
}

// ─── 6. Confirm / Finalize / Reopen Participants Roster (MT-21) ───────────────

export function ConfirmParticipantsModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const participantReg = useParticipantRegistry();
  const linkReg = useMeetingParticipantLinkRegistry();
  const rsvpReg = useRSVPRegistry();
  const govReg = useGovernanceRegistry();
  const quorumRuleReg = useQuorumRuleRegistry();
  const meetingReg = useMeetingRegistry();
  const { recordId, meetingId, committee, tenantId } = meetingRef(meeting);
  const action = useIdempotentModalAction({
    actionKey: "confirm_roster",
    recordId: recordId || meetingId,
    tenantId,
    actorUserId: currentUser?.id,
  });

  const localParticipants = participantReg.items.filter((p) => p.meeting_id === meetingId);
  const localLinks = linkReg.items.filter((l) => l.meeting_id === meetingId);
  const localRSVP = rsvpReg.items.filter((r) => r.meeting_id === meetingId);
  const acceptedCount = localRSVP.filter((r) => r.response === "Accepted" || r.response === "Proxy").length;
  const declinedCount = localRSVP.filter((r) => r.response === "Declined").length;

  const quorumCalc = calculateMeetingQuorum({
    meetingId,
    boardCommitteeId: committee,
    boardCommitteeName: committee,
    participantLinks: localLinks,
    governanceBodies: govReg.items,
    quorumRules: quorumRuleReg.items,
  });

  const requireQuorumLock = meeting.confirm_roster_quorum_lock !== false && meeting.confirm_roster_quorum_lock !== "false";
  const [note, setNote] = useState(String(meeting.roster_confirmation_note ?? ""));
  const [finalizeRoster, setFinalizeRoster] = useState(Boolean(meeting.confirmed_roster_at));
  const [serverMeta, setServerMeta] = useState<{
    revision: number | null;
    rosterHash: string | null;
    confirmationId: string | null;
    finalizedAt: string | null;
  }>({
    revision: null,
    rosterHash: null,
    confirmationId: null,
    finalizedAt: typeof meeting.finalized_roster_at === "string" ? meeting.finalized_roster_at : null,
  });

  useEffect(() => {
    let active = true;
    const canonicalId = recordId || meetingId;
    void Promise.all([
      readPreMeetingRoster({ tenantId, recordId: canonicalId }).catch(() => null),
      readRosterFinalization({ tenantId, recordId: canonicalId }).catch(() => null),
    ]).then(([roster, fin]) => {
      if (!active) return;
      setServerMeta((prev) => ({
        revision: fin?.revision ?? roster?.revision ?? prev.revision,
        rosterHash: roster?.roster_hash ?? fin?.roster_hash ?? prev.rosterHash,
        confirmationId: fin?.confirmation_id ?? roster?.confirmation_id ?? prev.confirmationId,
        finalizedAt: fin?.finalized_at ?? roster?.finalized_at ?? prev.finalizedAt,
      }));
    });
    return () => { active = false; };
  }, [tenantId, recordId, meetingId]);

  const handleConfirm = useCallback(async () => {
    if (localParticipants.length === 0 && localLinks.length === 0) {
      action.setError("Assign at least one participant before confirming the roster.");
      return;
    }
    const quorumMissing =
      requireQuorumLock && quorumCalc.status === "not_expected" && quorumCalc.requiredCount > 0;
    if (quorumMissing && !note.trim()) {
      action.setError("Quorum is not yet met on the assigned roster. Adjust participants or enter a confirmation override note.");
      return;
    }
    await action.run(
      async (requestId) => {
        await confirmParticipantRosterAtomic({
          tenantId,
          recordId,
          meetingId,
          requestId,
          actorName: currentUser?.name || "Meeting Secretary",
          note,
          overrideQuorum: quorumMissing,
          expectedRevision: serverMeta.revision,
          expectedRosterHash: serverMeta.rosterHash,
          confirmationId: serverMeta.confirmationId,
          write: true,
          finalize: finalizeRoster,
        });
        await refreshRegistries(meetingReg);
        toast.success(finalizeRoster ? "Participant roster finalized and locked." : "Confirmed participant roster locked.");
        onClose();
      },
      "Could not confirm participant roster.",
      {
        payload: { finalizeRoster, note: note.trim(), revision: serverMeta.revision, rosterHash: serverMeta.rosterHash },
        expectedRevision: serverMeta.revision,
      },
    );
  }, [localParticipants.length, localLinks.length, requireQuorumLock, quorumCalc.status, quorumCalc.requiredCount, note, finalizeRoster, serverMeta, tenantId, recordId, meetingId, currentUser, meetingReg, action, onClose]);

  const handleReopen = useCallback(async () => {
    await action.run(
      async (requestId) => {
        await reopenParticipantRoster({
          tenantId,
          recordId: recordId || meetingId,
          requestId,
          expectedRevision: serverMeta.revision,
          confirmationId: serverMeta.confirmationId,
          reason: note,
        });
        await refreshRegistries(meetingReg);
        toast.success("Finalized participant roster reopened.");
        onClose();
      },
      "Could not reopen finalized roster.",
      { payload: { reopen: true, note: note.trim(), revision: serverMeta.revision }, expectedRevision: serverMeta.revision },
    );
  }, [tenantId, recordId, meetingId, serverMeta, note, meetingReg, action, onClose]);

  return (
    <AppModal
      open
      onClose={action.saving ? () => undefined : onClose}
      title="Confirm Participant Roster"
      icon={<ShieldCheck size={16} />}
      size="lg"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.saving}>Close</SecondaryButton>
          {serverMeta.finalizedAt && (
            <SecondaryButton onClick={() => { void handleReopen(); }} disabled={action.saving}>
              <RotateCcw size={14} style={{ marginRight: 4 }} /> Reopen Finalized Roster
            </SecondaryButton>
          )}
          <PrimaryButton onClick={() => { void handleConfirm(); }} loading={action.saving} disabled={action.saving}>
            {finalizeRoster ? "Finalize & Lock Roster" : meeting.confirmed_roster_at ? "Re-Confirm Roster" : "Confirm & Lock Roster"}
          </PrimaryButton>
        </>
      }
    >
      <div className="mcm-stack mcm-stack--md">
        <div className="mcm-grid4">
          {[
            { label: "Total Roster", value: localLinks.length || localParticipants.length, color: "var(--color-primary)" },
            { label: "Accepted / Proxy", value: acceptedCount, color: "var(--color-success)" },
            { label: "Declined", value: declinedCount, color: "var(--color-error)" },
            { label: "Quorum Status", value: quorumStatusLabel(quorumCalc), color: "var(--foreground)" },
          ].map((item) => (
            <div key={item.label} className="mcm-stat">
              <div className="mcm-stat__val" style={{ color: item.color, fontSize: "0.95rem" }}>{item.value}</div>
              <div className="mcm-stat__lbl">{item.label}</div>
            </div>
          ))}
        </div>

        {(meeting.confirmed_roster_at || serverMeta.finalizedAt) && (
          <div className="mcm-alert mcm-alert--ok">
            <CheckCircle2 size={16} style={{ color: "var(--color-success)" }} />
            <span>
              {serverMeta.finalizedAt
                ? `Roster finalized on ${serverMeta.finalizedAt.slice(0, 10)}.`
                : `Roster previously confirmed by ${String(meeting.confirmed_roster_by || "Secretary")} on ${String(meeting.confirmed_roster_at).slice(0, 10)}.`}
            </span>
          </div>
        )}

        <UnifiedDataTable
          variant="compact"
          cols={[fc("name", "Participant"), fc("role", "Role"), fc("proxy_for", "Proxy For"), BADGE("rsvp_status", "RSVP")]}
          rows={localParticipants.map((p) => ({
            id: p.id,
            name: p.name,
            role: p.role,
            proxy_for: p.proxy_for || "—",
            rsvp_status: String(p.rsvp_status ?? "Pending"),
          }))}
          totalCount={localParticipants.length}
          emptyLabel="No participant roster entries yet."
          aria-label="Participant Roster Confirmation"
        />

        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "0.813rem" }}>
          <input
            type="checkbox"
            disabled={action.saving}
            checked={finalizeRoster}
            onChange={(e) => setFinalizeRoster(e.target.checked)}
          />
          Finalize roster for meeting start (locks pre-meeting attendance roster via SQL RPC)
        </label>

        <Field label="Confirmation Notes / Override or Reopen Rationale">
          <Textarea
            disabled={action.saving}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Record quorum notes, excused absences, alternate approvals, or reopen reason"
            rows={2}
          />
        </Field>
        <ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} />
      </div>
    </AppModal>
  );
}
