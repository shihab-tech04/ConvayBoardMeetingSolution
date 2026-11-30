import React, { useState, useCallback, useRef } from "react";
import {
  Users, UserPlus, UserCheck, RefreshCw, AlertTriangle,
  Calendar, Clock, BarChart2, ListChecks, FileText, Package, Upload,
  CheckCircle2, XCircle, Send, UploadCloud, Scale, FileCheck2,
  ClipboardList, BookOpen, Bell, ShieldCheck, DoorClosed, MessageSquare, Archive,
} from "lucide-react";
import { toast } from "sonner";
import { AppModal } from "../../components/modals/AppModal";
import { PrimaryButton } from "../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../components/buttons/SecondaryButton";
import { UnifiedDataTable } from "../../components/tables";
import { fc, BADGE } from "../modulePageUtils";
import type { TableRow, ColDef } from "../modulePageUtils";
import { contextualLeadershipRemovalBlocker } from "../return-register/contextualLeadershipProtection";
import { readDocumentReadiness, materialStatusLabel } from "../return-register/documentReadiness";
import { confirmDocumentAcknowledgement, isCurrentVersionAcknowledged } from "../../components/documents/documentAcknowledgementAck";
import { calculateMeetingQuorum, quorumStatusLabel } from "../../utils/quorumCalculation";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import {
  buildMinutesReviewSubmission,
  buildMinutesLifecycleTransition,
  validateMinutesRevisionRequest,
} from "../archive-reports/minutesSourceIntegrity";
import {
  useParticipantRegistry, useMeetingRegistry, useRSVPRegistry, useConflictRegistry,
  useAvailabilityPollRegistry, useDocumentRegistry, useBoardPackRegistry,
  useGovernanceRegistry, useAgendaRegistry,
  useDecisionRegistry, useResolutionRegistry, useActionItemRegistry,
  useMinutesRegistry, useMeetingParticipantLinkRegistry, useMeetingAgendaLinkRegistry,
  useAgendaDocumentLinkRegistry, useMeetingDocumentLinkRegistry, useDocumentVersionRegistry,
  useQuorumRuleRegistry, useDeliveryRegistry, useAttendanceRegistry, useQuorumEventRegistry,
  useReviewRegistry, useProgressUpdateRegistry, useAuditEventRegistry,
  useLiveMeetingSessionRegistry,
  generateId,
  MEETING_ROLES, CONFIDENTIALITY_LEVELS, DOCUMENT_TYPES,
} from "../../data/boardMeetingData";
import {
  useBoardPackDocumentLinkRegistry,
  useDocumentAcknowledgementRegistry,
} from "../../data/documentWorkspaceData";

// ─── Helpers ──────────────────────────────────────────────────────────────────

const meetingRef = (m: TableRow) => ({
  recordId: String(m.id ?? m.meeting_id ?? ""),
  meetingId: String(m.meeting_id ?? m.id ?? ""),
  meetingTitle: String(m.meeting_title ?? ""),
  committee: String(m.committee ?? ""),
});

const matchesSource = (sourceMeeting: unknown, meetingId: string, meetingTitle: string) =>
  sourceMeeting === meetingId || sourceMeeting === meetingTitle || String(sourceMeeting ?? "").includes(meetingId);

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="entry-form__field">
      <label className="entry-form__label">{label}</label>
      {children}
    </div>
  );
}

const Input = (props: React.InputHTMLAttributes<HTMLInputElement>) =>
  <input {...props} className={`entry-form__input${props.className ? ` ${props.className}` : ""}`} />;

const Select = ({ options, ...props }: React.SelectHTMLAttributes<HTMLSelectElement> & { options: string[] }) => (
  <select {...props} className="entry-form__select">
    {options.map(o => <option key={o} value={o}>{o}</option>)}
  </select>
);

const Textarea = (props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) =>
  <textarea {...props} className="entry-form__textarea" rows={props.rows ?? 3} />;

function StatusBadge({ value }: { value: string }) {
  const tone =
    value === "Accepted" || value === "Published" || value === "Active" || value === "Ready" ? "success" :
    value === "Declined" || value === "Rejected" ? "error" :
    value === "Pending" || value === "Draft" ? "neutral" : "primary";
  return <span className={`status-badge status-badge--${tone}`}>{value}</span>;
}

function EmptyState({ icon: Icon, message }: { icon: React.ComponentType<{ size?: number; className?: string }>; message: string }) {
  return (
    <div className="empty-state" style={{ padding: "2rem 0", textAlign: "center", color: "var(--color-text-secondary)" }}>
      <Icon size={32} className="empty-state__icon" />
      <p className="mcm-muted--md" style={{ marginTop: "0.5rem" }}>{message}</p>
    </div>
  );
}

// ─── 1. Manage Participants ────────────────────────────────────────────────────

export function ManageParticipantsModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const participantRegistry = useParticipantRegistry();
  const { items: participants, add, remove } = participantRegistry;
  const meetingRegistry = useMeetingRegistry();
  const mutationInFlight = useRef(false);
  const [mutating, setMutating] = useState(false);
  const { recordId, meetingId, meetingTitle, committee } = meetingRef(meeting);
  const local = participants.filter(p => p.meeting_id === meetingId);

  const [name, setName] = useState("");
  const [role, setRole] = useState("Member");
  const [req, setReq] = useState("Mandatory");

  const handleAdd = useCallback(async () => {
    if (mutationInFlight.current) return;
    if (!name.trim()) { toast.error("Name is required."); return; }
    mutationInFlight.current = true; setMutating(true);
    try {
      const pId = generateId("PRT", participants.map(p => p.participant_id));
      const accepted = await add({
        id: pId, participant_id: pId, meeting_id: meetingId, meeting_title: meetingTitle,
        name: name.trim(), designation: "", organization: committee,
        role, attendance_requirement: req, email: "", phone: "", rsvp_status: "Pending",
        attendance_status: "Not Yet", joined_at: "", left_at: "", proxy_for: "",
        conflict_declared: "No", created_at: new Date().toISOString(),
      } as never);
      if (accepted !== true) { toast.error("Participant was not saved. Review and retry."); return; }
      setName(""); toast.success("Participant added.");
    } catch { toast.error("Participant was not saved. Review and retry."); }
    finally { mutationInFlight.current = false; setMutating(false); }
  }, [name, role, req, meetingId, meetingTitle, committee, participants, add]);

  const handleRemove = async (rowId: string) => {
    if (mutationInFlight.current) return;
    mutationInFlight.current = true; setMutating(true);
    try {
      if (!meetingRegistry.refresh || !participantRegistry.refresh) throw new Error("Current SQL roster is unavailable. Refresh and retry.");
      await Promise.all([meetingRegistry.refresh(), participantRegistry.refresh()]);
      const currentMeeting = meetingRegistry.getById(recordId);
      const participant = participantRegistry.getById(rowId);
      if (!currentMeeting || !participant || String(currentMeeting.meeting_id) !== meetingId) throw new Error("Meeting or participant changed. Refresh and retry.");
      const blocker = contextualLeadershipRemovalBlocker(currentMeeting as unknown as Record<string, unknown>, participant);
      if (blocker) { toast.error(blocker); return; }
      if (await remove(rowId) !== true) { toast.error("Participant was not removed. Review and retry."); return; }
      toast.success("Participant removed.");
    } catch (error) { toast.error(error instanceof Error ? error.message : "Participant could not be removed. Retry."); }
    finally { mutationInFlight.current = false; setMutating(false); }
  };

  return (
    <AppModal open onClose={onClose} title="Manage Participants" icon={<Users size={16} />} size="lg"
      footer={<SecondaryButton onClick={onClose}>Close</SecondaryButton>}>
      <div className="mcm-stack mcm-stack--lg">
        <div className="mcm-toolbar">
          <Field label="Name / Email">
            <Input value={name} onChange={e => setName(e.target.value)} placeholder="Full name or email" />
          </Field>
          <Field label="Meeting Role">
            <Select value={role} onChange={e => setRole(e.target.value)} options={MEETING_ROLES} />
          </Field>
          <Field label="Attendance">
            <Select value={req} onChange={e => setReq(e.target.value)} options={["Mandatory", "Optional", "By Invitation"]} />
          </Field>
          <PrimaryButton onClick={() => { void handleAdd(); }} disabled={mutating}>Add</PrimaryButton>
        </div>

        <UnifiedDataTable
          variant="compact"
          cols={[fc("name", "Name"), fc("role", "Role"), fc("attendance_requirement", "Attendance"), BADGE("rsvp_status", "RSVP")]}
          rows={local.map(p => ({ id: p.id, name: p.name, role: p.role, attendance_requirement: p.attendance_requirement, rsvp_status: String(p.rsvp_status ?? "Pending") }))}
          totalCount={local.length}
          actions={[{ id: "remove", label: "Remove", icon: XCircle, color: "var(--color-error)" }]}
          onActionClick={(_id, row) => { void handleRemove(String(row.id)); }}
          emptyLabel="No participants added yet."
          aria-label="Participants"
        />
      </div>
    </AppModal>
  );
}

// ─── 2. Send Invitations (MT-19) ──────────────────────────────────────────────

export function SendInvitationsModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const participantReg = useParticipantRegistry();
  const linkReg = useMeetingParticipantLinkRegistry();
  const rsvpReg = useRSVPRegistry();
  const deliveryReg = useDeliveryRegistry();
  const meetingReg = useMeetingRegistry();
  const { recordId, meetingId, meetingTitle } = meetingRef(meeting);

  const local = participantReg.items.filter(p => p.meeting_id === meetingId);
  const localLinks = linkReg.items.filter(l => l.meeting_id === meetingId);
  const [channel, setChannel] = useState(String(meeting.invitation_channel ?? "In-App + Calendar Queue"));
  const [note, setNote] = useState(String(meeting.include_ics_notice_note ?? ""));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const handleSend = useCallback(async () => {
    if (inFlight.current || local.length === 0) return;
    inFlight.current = true;
    setSending(true);
    setError("");
    const now = new Date().toISOString();
    try {
      const existingIds = [...rsvpReg.items.map(r => r.rsvp_id)];
      for (const p of local) {
        const existing = rsvpReg.items.find(
          r => r.meeting_id === meetingId && (r.participant_id === p.participant_id || r.participant_name === p.name),
        );
        if (!existing) {
          const rsvpId = generateId("RSV", existingIds);
          existingIds.push(rsvpId);
          const ok = await rsvpReg.add({
            id: rsvpId,
            rsvp_id: rsvpId,
            meeting_id: meetingId,
            meeting_title: meetingTitle,
            participant_id: p.participant_id,
            participant_name: p.name,
            response: "Pending",
            response_date: "",
            decline_reason: "",
            proxy_nominee: "",
            notes: note.trim(),
            created_at: now,
          } as never);
          if (ok !== true) {
            throw new Error(`Could not create RSVP record for ${p.name}.`);
          }
        }
      }

      for (const link of localLinks) {
        if (link.invitation_status !== "responded" && link.invitation_status !== "sent") {
          const updatedLink = await linkReg.update(link.id, { invitation_status: "sent" } as never);
          if (updatedLink !== true) {
            throw new Error("Could not update invitation delivery status on participant roster.");
          }
        }
      }

      const dId = generateId("DLV", deliveryReg.items.map(d => String(d.delivery_id ?? d.id)));
      const queued = await deliveryReg.add({
        id: dId,
        delivery_id: dId,
        delivery_type: "invitation",
        meeting_id: meetingId,
        meeting_title: meetingTitle,
        channel,
        recipient_count: String(local.length),
        delivery_status: "Queued",
        notes: note.trim(),
        created_by: currentUser?.name || "Meeting Secretary",
        created_at: now,
      } as never);
      if (queued !== true) {
        throw new Error("Invitation dispatch log could not be saved to SQL.");
      }

      if (meetingReg.getById(recordId)) {
        await meetingReg.update(recordId, {
          invitation_sent_at: now,
          invitation_channel: channel,
          include_ics_notice_note: note.trim(),
        } as never);
      }

      await Promise.all([
        rsvpReg.refresh?.(),
        linkReg.refresh?.(),
        deliveryReg.refresh?.(),
        meetingReg.refresh?.(),
      ]);
      toast.success(`Invitations recorded and queued for ${local.length} participant${local.length !== 1 ? "s" : ""}.`);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to save and queue invitations.";
      setError(msg);
      toast.error(msg);
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }, [local, localLinks, rsvpReg, linkReg, deliveryReg, meetingReg, recordId, meetingId, meetingTitle, channel, note, currentUser, onClose]);

  return (
    <AppModal open onClose={sending ? () => undefined : onClose} title="Send Invitations" icon={<Send size={16} />} size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={sending}>Cancel</SecondaryButton>
          <PrimaryButton onClick={() => { void handleSend(); }} loading={sending} disabled={local.length === 0 || sending}>
            Send to {local.length} Participant{local.length !== 1 ? "s" : ""}
          </PrimaryButton>
        </>
      }>
      {local.length === 0 ? (
        <EmptyState icon={Send} message="No participants added to this meeting yet. Add participants first." />
      ) : (
        <div className="mcm-stack">
          <p className="mcm-muted--md">
            Creates missing RSVP tracking rows, updates participant invitation status, and queues a delivery notice in SQL. External SMTP/ICS transmission requires a connected dispatch worker.
          </p>
          <Field label="Notice Channel">
            <Select
              value={channel}
              disabled={sending}
              onChange={e => setChannel(e.target.value)}
              options={["In-App + Calendar Queue", "In-App Notification Only", "Formal Notice + Calendar Queue"]}
            />
          </Field>
          <Field label="Cover Message (optional)">
            <Textarea
              value={note}
              disabled={sending}
              onChange={e => setNote(e.target.value)}
              placeholder="Optional instructions or agenda summary for invitees"
              rows={2}
            />
          </Field>
          <ul className="mcm-stack mcm-stack--sm" style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {local.map(p => (
              <li key={p.id} className="mcm-row-item">
                <span>{p.name} — <em>{p.role}</em></span>
                <StatusBadge value={String(p.rsvp_status ?? "Pending")} />
              </li>
            ))}
          </ul>
          {error && <p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{error}</p>}
        </div>
      )}
    </AppModal>
  );
}

// ─── 3. Manage RSVP (MT-20) ───────────────────────────────────────────────────

export function ManageRSVPModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const rsvpReg = useRSVPRegistry();
  const participantReg = useParticipantRegistry();
  const linkReg = useMeetingParticipantLinkRegistry();
  const { meetingId } = meetingRef(meeting);
  const local = rsvpReg.items.filter(r => r.meeting_id === meetingId);
  const allowTentative = meeting.rsvp_allow_tentative !== false && meeting.rsvp_allow_tentative !== "false";
  const requireDeclineReason = Boolean(meeting.rsvp_require_decline_reason);

  const [savingId, setSavingId] = useState<string | null>(null);
  const [declinePrompt, setDeclinePrompt] = useState<{ id: string; reason: string; proxy: string } | null>(null);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const responseOptions = [
    "Pending",
    "Accepted",
    "Declined",
    ...(allowTentative ? ["Tentative"] : []),
    "Proxy",
  ];

  const commitChange = useCallback(async (id: string, response: string, declineReason = "", proxyNominee = "") => {
    if (inFlight.current) return;
    const record = rsvpReg.items.find(r => r.id === id);
    if (!record) return;
    if (requireDeclineReason && response === "Declined" && !declineReason.trim()) {
      setDeclinePrompt({ id, reason: record.decline_reason || "", proxy: record.proxy_nominee || "" });
      return;
    }
    inFlight.current = true;
    setSavingId(id);
    setError("");
    const today = new Date().toISOString().slice(0, 10);
    try {
      const ok = await rsvpReg.update(id, {
        response,
        response_date: response === "Pending" ? "" : today,
        decline_reason: response === "Declined" ? declineReason.trim() : "",
        proxy_nominee: response === "Proxy" ? proxyNominee.trim() : "",
      } as never);
      if (ok !== true) {
        throw new Error("RSVP update was not confirmed by SQL.");
      }

      const matchingParticipant = participantReg.items.find(
        p => p.meeting_id === meetingId && (p.participant_id === record.participant_id || p.name === record.participant_name),
      );
      if (matchingParticipant) {
        await participantReg.update(matchingParticipant.id, {
          rsvp_status: response,
          ...(response === "Proxy" && proxyNominee.trim() ? { proxy_for: proxyNominee.trim() } : {}),
        } as never);
        const matchingLink = linkReg.items.find(
          l => l.meeting_id === meetingId && matchingParticipant.user_id && l.user_id === matchingParticipant.user_id,
        );
        if (matchingLink) {
          await linkReg.update(matchingLink.id, {
            invitation_status: response === "Pending" ? "sent" : "responded",
          } as never);
        }
      }
      setDeclinePrompt(null);
      toast.success(`RSVP updated to ${response} for ${record.participant_name}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not update RSVP.";
      setError(msg);
      toast.error(msg);
    } finally {
      inFlight.current = false;
      setSavingId(null);
    }
  }, [rsvpReg, participantReg, linkReg, meetingId, requireDeclineReason]);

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
              disabled={savingId !== null}
              value={String(row["response"] ?? "Pending")}
              onChange={e => { void commitChange(rowId, e.target.value); }}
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
    <AppModal open onClose={onClose} title="Manage RSVP" icon={<UserCheck size={16} />} size="lg"
      footer={<SecondaryButton onClick={onClose}>Close</SecondaryButton>}>
      <div className="mcm-stack">
        {declinePrompt && (
          <div className="mcm-box" style={{ display: "grid", gap: "0.5rem" }}>
            <strong style={{ fontSize: "0.875rem" }}>Decline Reason Required</strong>
            <Textarea
              aria-label="Reason for Declining"
              value={declinePrompt.reason}
              onChange={e => setDeclinePrompt(prev => prev ? { ...prev, reason: e.target.value } : null)}
              placeholder="Enter reason for declining"
              rows={2}
            />
            <div style={{ display: "flex", gap: "0.5rem", justifyContent: "flex-end" }}>
              <SecondaryButton onClick={() => setDeclinePrompt(null)}>Cancel</SecondaryButton>
              <PrimaryButton
                disabled={!declinePrompt.reason.trim() || savingId !== null}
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
          rows={local.map(r => ({
            id: r.id,
            participant_name: r.participant_name,
            response: String(r.response ?? "Pending"),
            response_date: String(r.response_date || "—"),
          }))}
          totalCount={local.length}
          emptyLabel="No RSVP records for this meeting. Send invitations first."
          aria-label="RSVP Management"
        />
        {error && <p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{error}</p>}
      </div>
    </AppModal>
  );
}

// ─── 4. Add External Invitee ──────────────────────────────────────────────────

export function AddExternalInviteeModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const { items: participants, add: addParticipant } = useParticipantRegistry();
  const { items: rsvpRecords, add: addRSVP } = useRSVPRegistry();
  const { meetingId, meetingTitle } = meetingRef(meeting);

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [org, setOrg] = useState("");
  const [role, setRole] = useState("External Invitee");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const handleAdd = useCallback(async () => {
    if (inFlight.current) return;
    if (!name.trim()) { setError("Name is required."); toast.error("Name is required."); return; }
    inFlight.current = true;
    setSaving(true);
    setError("");
    const now = new Date().toISOString();
    try {
      const pId = generateId("EXT", participants.map(p => p.participant_id));
      const pOk = await addParticipant({
        id: pId, participant_id: pId, meeting_id: meetingId, meeting_title: meetingTitle,
        name: name.trim(), designation: "External", organization: org.trim(), role,
        attendance_requirement: "By Invitation", email: email.trim(), phone: "",
        rsvp_status: "Pending", attendance_status: "Not Yet", joined_at: "", left_at: "",
        proxy_for: "", conflict_declared: "No", created_at: now,
      } as never);
      if (pOk !== true) throw new Error("External invitee was not confirmed by SQL.");

      const rsvpId = generateId("RSV", rsvpRecords.map(r => r.rsvp_id));
      const rOk = await addRSVP({
        id: rsvpId, rsvp_id: rsvpId, meeting_id: meetingId, meeting_title: meetingTitle,
        participant_id: pId, participant_name: name.trim(), response: "Pending", response_date: "",
        decline_reason: "", proxy_nominee: "", notes: "External invitee", created_at: now,
      } as never);
      if (rOk !== true) throw new Error("Invitee saved, but initial RSVP row could not be created.");

      toast.success("External invitee added.");
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not add external invitee.";
      setError(msg);
      toast.error(msg);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [name, email, org, role, meetingId, meetingTitle, participants, rsvpRecords, addParticipant, addRSVP, onClose]);

  return (
    <AppModal open onClose={saving ? () => undefined : onClose} title="Add External Invitee" icon={<UserPlus size={16} />} size="md"
      footer={<><SecondaryButton onClick={onClose} disabled={saving}>Cancel</SecondaryButton><PrimaryButton onClick={() => { void handleAdd(); }} loading={saving} disabled={saving}>Add Invitee</PrimaryButton></>}>
      <div className="mcm-grid2">
        <div className="mcm-span"><Field label="Full Name *"><Input disabled={saving} value={name} onChange={e => setName(e.target.value)} placeholder="Full name" /></Field></div>
        <Field label="Email"><Input type="email" disabled={saving} value={email} onChange={e => setEmail(e.target.value)} placeholder="email@example.com" /></Field>
        <Field label="Organization"><Input disabled={saving} value={org} onChange={e => setOrg(e.target.value)} placeholder="Company or institution" /></Field>
        <Field label="Role"><Select disabled={saving} value={role} onChange={e => setRole(e.target.value)} options={["External Invitee", "Observer", "Advisor", "Guest"]} /></Field>
        {error && <div className="mcm-span"><p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{error}</p></div>}
      </div>
    </AppModal>
  );
}

// ─── 5. Assign Alternate ──────────────────────────────────────────────────────

export function AssignAlternateModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const { items: participants, add: addParticipant } = useParticipantRegistry();
  const rsvpReg = useRSVPRegistry();
  const { meetingId, meetingTitle } = meetingRef(meeting);
  const local = participants.filter(p => p.meeting_id === meetingId);
  const [forPart, setForPart] = useState(local[0]?.participant_id ?? "");
  const [altName, setAltName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const handleSave = useCallback(async () => {
    if (inFlight.current) return;
    if (!altName.trim()) { setError("Alternate name is required."); toast.error("Alternate name is required."); return; }
    const original = participants.find(p => p.participant_id === forPart);
    if (!original) { setError("Select an existing participant."); return; }
    inFlight.current = true;
    setSaving(true);
    setError("");
    const now = new Date().toISOString();
    try {
      const pId = generateId("ALT", participants.map(p => p.participant_id));
      const ok = await addParticipant({
        id: pId, participant_id: pId, meeting_id: meetingId, meeting_title: meetingTitle,
        name: altName.trim(), designation: "Alternate", organization: String(original.organization ?? ""),
        role: "Delegate", attendance_requirement: "Mandatory", email: "", phone: "",
        rsvp_status: "Accepted", attendance_status: "Not Yet", joined_at: "", left_at: "",
        proxy_for: original.name, conflict_declared: "No", created_at: now,
      } as never);
      if (ok !== true) throw new Error("Alternate participant was not saved to SQL.");

      const matchingRsvp = rsvpReg.items.find(
        r => r.meeting_id === meetingId && (r.participant_id === original.participant_id || r.participant_name === original.name),
      );
      if (matchingRsvp) {
        await rsvpReg.update(matchingRsvp.id, {
          response: "Proxy",
          response_date: now.slice(0, 10),
          proxy_nominee: altName.trim(),
        } as never);
      }

      toast.success(`Alternate assigned for ${original.name}.`);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not assign alternate.";
      setError(msg);
      toast.error(msg);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [altName, forPart, meetingId, meetingTitle, participants, addParticipant, rsvpReg, onClose]);

  return (
    <AppModal open onClose={saving ? () => undefined : onClose} title="Assign Alternate" icon={<RefreshCw size={16} />} size="sm"
      footer={<><SecondaryButton onClick={onClose} disabled={saving}>Cancel</SecondaryButton><PrimaryButton onClick={() => { void handleSave(); }} loading={saving} disabled={local.length === 0 || saving}>Assign</PrimaryButton></>}>
      {local.length === 0 ? <EmptyState icon={Users} message="No participants found for this meeting." /> : (
        <div className="mcm-stack">
          <Field label="Assign Alternate For">
            <select className="entry-form__select" disabled={saving} value={forPart} onChange={e => setForPart(e.target.value)}>
              {local.map(p => <option key={p.participant_id} value={p.participant_id}>{p.name} ({p.role})</option>)}
            </select>
          </Field>
          <Field label="Alternate Name *"><Input disabled={saving} value={altName} onChange={e => setAltName(e.target.value)} placeholder="Full name of the alternate" /></Field>
          {error && <p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{error}</p>}
        </div>
      )}
    </AppModal>
  );
}

// ─── 5b. Confirm Participants Roster (MT-21) ──────────────────────────────────

export function ConfirmParticipantsModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const participantReg = useParticipantRegistry();
  const linkReg = useMeetingParticipantLinkRegistry();
  const rsvpReg = useRSVPRegistry();
  const govReg = useGovernanceRegistry();
  const quorumRuleReg = useQuorumRuleRegistry();
  const meetingReg = useMeetingRegistry();
  const { recordId, meetingId, committee } = meetingRef(meeting);

  const localParticipants = participantReg.items.filter(p => p.meeting_id === meetingId);
  const localLinks = linkReg.items.filter(l => l.meeting_id === meetingId);
  const localRSVP = rsvpReg.items.filter(r => r.meeting_id === meetingId);
  const acceptedCount = localRSVP.filter(r => r.response === "Accepted" || r.response === "Proxy").length;
  const declinedCount = localRSVP.filter(r => r.response === "Declined").length;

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
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const handleConfirm = useCallback(async () => {
    if (inFlight.current) return;
    if (localParticipants.length === 0 && localLinks.length === 0) {
      setError("Assign at least one participant before confirming the roster.");
      return;
    }
    if (
      requireQuorumLock &&
      quorumCalc.status === "not_expected" &&
      quorumCalc.requiredCount > 0 &&
      !note.trim()
    ) {
      setError("Quorum is not yet met on the assigned roster. Adjust participants or enter a confirmation override note.");
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setError("");
    const now = new Date().toISOString();
    try {
      const ok = await meetingReg.update(recordId, {
        confirmed_roster_at: now,
        confirmed_roster_by: currentUser?.name || "Meeting Secretary",
        roster_confirmation_note: note.trim(),
      } as never);
      if (ok !== true) throw new Error("Roster confirmation was not saved by SQL.");
      await meetingReg.refresh?.();
      toast.success("Confirmed participant roster locked.");
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not confirm participant roster.";
      setError(msg);
      toast.error(msg);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [localParticipants.length, localLinks.length, requireQuorumLock, quorumCalc.status, quorumCalc.requiredCount, note, meetingReg, recordId, currentUser, onClose]);

  return (
    <AppModal open onClose={saving ? () => undefined : onClose} title="Confirm Participant Roster" icon={<ShieldCheck size={16} />} size="lg"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={saving}>Close</SecondaryButton>
          <PrimaryButton onClick={() => { void handleConfirm(); }} loading={saving} disabled={saving}>
            {meeting.confirmed_roster_at ? "Re-Confirm Roster" : "Confirm & Lock Roster"}
          </PrimaryButton>
        </>
      }>
      <div className="mcm-stack mcm-stack--md">
        <div className="mcm-grid4">
          {[
            { label: "Total Roster", value: localLinks.length || localParticipants.length, color: "var(--color-primary)" },
            { label: "Accepted / Proxy", value: acceptedCount, color: "var(--color-success)" },
            { label: "Declined", value: declinedCount, color: "var(--color-error)" },
            { label: "Quorum Status", value: quorumStatusLabel(quorumCalc), color: "var(--foreground)" },
          ].map(item => (
            <div key={item.label} className="mcm-stat">
              <div className="mcm-stat__val" style={{ color: item.color, fontSize: "0.95rem" }}>{item.value}</div>
              <div className="mcm-stat__lbl">{item.label}</div>
            </div>
          ))}
        </div>

        {meeting.confirmed_roster_at && (
          <div className="mcm-alert mcm-alert--ok">
            <CheckCircle2 size={16} style={{ color: "var(--color-success)" }} />
            <span>
              Roster previously confirmed by <strong>{String(meeting.confirmed_roster_by || "Secretary")}</strong> on{" "}
              {String(meeting.confirmed_roster_at).slice(0, 10)}.
            </span>
          </div>
        )}

        <UnifiedDataTable
          variant="compact"
          cols={[fc("name", "Participant"), fc("role", "Role"), fc("proxy_for", "Proxy For"), BADGE("rsvp_status", "RSVP")]}
          rows={localParticipants.map(p => ({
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

        <Field label="Confirmation Notes / Override Rationale">
          <Textarea
            disabled={saving}
            value={note}
            onChange={e => setNote(e.target.value)}
            placeholder="Record quorum notes, excused absences, or alternate approvals"
            rows={2}
          />
        </Field>
        {error && <p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{error}</p>}
      </div>
    </AppModal>
  );
}

// ─── 6. Add Conflict Declaration ──────────────────────────────────────────────

export function AddConflictDeclarationModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const { items: participants, update: updateParticipant } = useParticipantRegistry();
  const { items: agendaItems } = useAgendaRegistry();
  const { items: conflicts, add } = useConflictRegistry();
  const { meetingId, meetingTitle } = meetingRef(meeting);
  const localParticipants = participants.filter(p => p.meeting_id === meetingId);
  const localAgenda = agendaItems.filter(a => a.meeting_id === meetingId);

  const [declaredBy, setDeclaredBy] = useState(localParticipants[0]?.name ?? "");
  const [agendaItem, setAgendaItem] = useState(localAgenda[0]?.agenda_title ?? "");
  const [conflictType, setConflictType] = useState("Financial Interest");
  const [description, setDescription] = useState("");
  const [actionTaken, setActionTaken] = useState("Abstained from vote");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const handleSave = useCallback(async () => {
    if (inFlight.current) return;
    if (!declaredBy.trim()) { setError("Declaring member is required."); toast.error("Declaring member is required."); return; }
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const cId = generateId("CON", conflicts.map(c => c.conflict_id));
      const ok = await add({
        id: cId, conflict_id: cId, meeting_id: meetingId, meeting_title: meetingTitle,
        declared_by: declaredBy.trim(), agenda_item: agendaItem || "General",
        conflict_type: conflictType, description: description.trim(), action_taken: actionTaken,
        reviewed_by: "", review_status: "Pending", created_at: new Date().toISOString(),
      } as never);
      if (ok !== true) throw new Error("Conflict declaration was not saved to SQL.");

      const matchingPart = localParticipants.find(p => p.name === declaredBy.trim());
      if (matchingPart) {
        await updateParticipant(matchingPart.id, { conflict_declared: "Yes" } as never);
      }
      toast.success("Conflict declaration recorded.");
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not record conflict declaration.";
      setError(msg);
      toast.error(msg);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [declaredBy, agendaItem, conflictType, description, actionTaken, meetingId, meetingTitle, conflicts, add, localParticipants, updateParticipant, onClose]);

  return (
    <AppModal open onClose={saving ? () => undefined : onClose} title="Add Conflict Declaration" icon={<AlertTriangle size={16} />} size="md"
      footer={<><SecondaryButton onClick={onClose} disabled={saving}>Cancel</SecondaryButton><PrimaryButton onClick={() => { void handleSave(); }} loading={saving} disabled={saving}>Record Declaration</PrimaryButton></>}>
      <div className="mcm-grid2">
        <Field label="Declared By *">
          {localParticipants.length > 0 ? (
            <select className="entry-form__select" disabled={saving} value={declaredBy} onChange={e => setDeclaredBy(e.target.value)}>
              {localParticipants.map(p => <option key={p.participant_id} value={p.name}>{p.name}</option>)}
            </select>
          ) : <Input disabled={saving} value={declaredBy} onChange={e => setDeclaredBy(e.target.value)} placeholder="Member name" />}
        </Field>
        <Field label="Agenda Item">
          {localAgenda.length > 0 ? (
            <select className="entry-form__select" disabled={saving} value={agendaItem} onChange={e => setAgendaItem(e.target.value)}>
              <option value="">General / All Items</option>
              {localAgenda.map(a => <option key={a.agenda_id} value={a.agenda_title}>{a.agenda_title}</option>)}
            </select>
          ) : <Input disabled={saving} value={agendaItem} onChange={e => setAgendaItem(e.target.value)} placeholder="Agenda item or General" />}
        </Field>
        <Field label="Conflict Type">
          <Select disabled={saving} value={conflictType} onChange={e => setConflictType(e.target.value)}
            options={["Financial Interest", "Relationship Conflict", "Business Conflict", "Regulatory Conflict", "Other"]} />
        </Field>
        <Field label="Action Taken">
          <Select disabled={saving} value={actionTaken} onChange={e => setActionTaken(e.target.value)}
            options={["Abstained from vote", "Left the room", "Disclosed and remained", "Referred to committee"]} />
        </Field>
        <div className="mcm-span">
          <Field label="Description">
            <Textarea disabled={saving} value={description} onChange={e => setDescription(e.target.value)} placeholder="Describe the nature of the conflict" rows={3} />
          </Field>
        </div>
        {error && <div className="mcm-span"><p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{error}</p></div>}
      </div>
    </AppModal>
  );
}

// ─── 7. Create Availability Poll (MT-05) ──────────────────────────────────────

export function CreateAvailabilityPollModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const { items: polls, add } = useAvailabilityPollRegistry();
  const { meetingId, meetingTitle } = meetingRef(meeting);
  const [title, setTitle] = useState(`Scheduling Poll — ${meetingTitle}`);
  const [deadline, setDeadline] = useState(String(meeting.availability_deadline ?? ""));
  const [dates, setDates] = useState<string[]>(() => {
    const pre = [meeting.candidate_slot_1, meeting.candidate_slot_2, meeting.candidate_slot_3]
      .map(v => String(v ?? "").slice(0, 10))
      .filter(Boolean);
    return pre.length > 0 ? pre : ["", "", ""];
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const handleSave = useCallback(async () => {
    if (inFlight.current) return;
    if (!title.trim()) { setError("Poll title is required."); toast.error("Poll title is required."); return; }
    const proposedDates = dates.filter(Boolean).join(", ");
    if (!proposedDates) { setError("Add at least one proposed date."); toast.error("Add at least one proposed date."); return; }
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const pId = generateId("POL", polls.map(p => p.poll_id));
      const ok = await add({
        id: pId, poll_id: pId, poll_title: title.trim(), related_meeting_id: meetingId,
        related_meeting_title: meetingTitle, time_zone: String(meeting.time_zone ?? "Asia/Dhaka (GMT+6)"),
        response_deadline: deadline, allow_multiple: "Yes", allow_comments: "Yes",
        proposed_dates: proposedDates, participants: String(meeting.participant_count ?? "0"),
        best_option: "Pending responses", total_responses: "0", approval_status: "Open",
        created_by: "Meeting Secretary", created_at: new Date().toISOString(),
      } as never);
      if (ok !== true) throw new Error("Availability poll creation was not saved.");
      toast.success("Availability poll created.");
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not create availability poll.";
      setError(msg);
      toast.error(msg);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [title, deadline, dates, meetingId, meetingTitle, meeting.time_zone, meeting.participant_count, polls, add, onClose]);

  return (
    <AppModal open onClose={saving ? () => undefined : onClose} title="Create Availability Poll" icon={<Calendar size={16} />} size="md"
      footer={<><SecondaryButton onClick={onClose} disabled={saving}>Cancel</SecondaryButton><PrimaryButton onClick={() => { void handleSave(); }} loading={saving} disabled={saving}>Create Poll</PrimaryButton></>}>
      <div className="mcm-stack">
        <Field label="Poll Title *"><Input disabled={saving} value={title} onChange={e => setTitle(e.target.value)} /></Field>
        <Field label="Response Deadline"><Input type="date" disabled={saving} value={deadline} onChange={e => setDeadline(e.target.value)} /></Field>
        <div>
          <label className="entry-form__label">Proposed Dates</label>
          {dates.map((d, i) => (
            <div key={i} style={{ display: "flex", gap: "0.5rem", marginBottom: "0.5rem", alignItems: "center" }}>
              <Input type="date" disabled={saving} value={d} onChange={e => setDates(prev => prev.map((v, j) => j === i ? e.target.value : v))} style={{ flex: 1 }} />
              {i === dates.length - 1 && dates.length < 6 && (
                <button type="button" className="mcm-add-btn" onClick={() => setDates(prev => [...prev, ""])}>+ Add</button>
              )}
            </div>
          ))}
        </div>
        {error && <p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{error}</p>}
      </div>
    </AppModal>
  );
}

// ─── 8. Reschedule Meeting ────────────────────────────────────────────────────

export function RescheduleMeetingModal({ meeting, onClose, onUpdate }: { meeting: TableRow; onClose: () => void; onUpdate: (id: string, values: Record<string, unknown>) => Promise<Record<string, unknown>> }) {
  const [date, setDate] = useState(String(meeting.meeting_date ?? ""));
  const [start, setStart] = useState(String(meeting.start_time ?? "").slice(0, 5));
  const [end, setEnd] = useState(String(meeting.end_time ?? "").slice(0, 5));
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const savingRef = useRef(false);

  const handleSave = useCallback(async () => {
    if (savingRef.current) return;
    const cleanReason = reason.trim();
    if (!date || !start || !end) { setError("New date, start time and end time are required."); return; }
    if (start >= end) { setError("End time must be later than start time."); return; }
    if (cleanReason.length < 5) { setError("Please provide a reason of at least 5 characters."); return; }
    if (date === String(meeting.meeting_date ?? "") && start === String(meeting.start_time ?? "").slice(0, 5) && end === String(meeting.end_time ?? "").slice(0, 5)) {
      setError("Choose a new date or time before rescheduling."); return;
    }
    const id = String(meeting.meeting_id ?? meeting.id ?? "").trim();
    if (!id) { setError("A meeting ID is required."); return; }

    savingRef.current = true; setSaving(true); setError("");
    try {
      await onUpdate(id, { meeting_date: date, start_time: start, end_time: end, reschedule_reason: cleanReason });
      toast.success("Meeting rescheduled.");
      onClose();
    } catch (saveError) {
      const message = saveError instanceof Error ? saveError.message : "The meeting could not be rescheduled.";
      setError(message); toast.error(message);
    } finally { savingRef.current = false; setSaving(false); }
  }, [date, start, end, reason, meeting, onUpdate, onClose]);

  return (
    <AppModal open onClose={saving ? () => undefined : onClose} title="Reschedule Meeting" icon={<Clock size={16} />} size="sm"
      footer={<><SecondaryButton onClick={onClose} disabled={saving}>Cancel</SecondaryButton><PrimaryButton onClick={() => void handleSave()} disabled={saving}>{saving ? "Saving…" : "Reschedule"}</PrimaryButton></>}>
      <div className="mcm-stack">
        <Field label="New Date *"><Input aria-label="New Date" type="date" required disabled={saving} value={date} onChange={e => setDate(e.target.value)} /></Field>
        <div className="mcm-grid2">
          <Field label="Start Time *"><Input aria-label="Start Time" type="time" required disabled={saving} value={start} onChange={e => setStart(e.target.value)} /></Field>
          <Field label="End Time *"><Input aria-label="End Time" type="time" required disabled={saving} value={end} onChange={e => setEnd(e.target.value)} /></Field>
        </div>
        <Field label="Reason for Rescheduling *">
          <Textarea aria-label="Reason for Rescheduling" required disabled={saving} minLength={5} value={reason} onChange={e => setReason(e.target.value)} placeholder="Enter the reason for the audit trail" rows={2} />
        </Field>
        {error && <p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{error}</p>}
      </div>
    </AppModal>
  );
}

// ─── 9. Review Quorum (MT-25) ─────────────────────────────────────────────────

export function ReviewQuorumModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const { items: participants } = useParticipantRegistry();
  const { items: participantLinks } = useMeetingParticipantLinkRegistry();
  const { items: rsvpRecords } = useRSVPRegistry();
  const { items: govBodies } = useGovernanceRegistry();
  const { items: quorumRules } = useQuorumRuleRegistry();
  const { meetingId, committee } = meetingRef(meeting);

  const local = participants.filter(p => p.meeting_id === meetingId);
  const localLinks = participantLinks.filter(l => l.meeting_id === meetingId);
  const localRSVP = rsvpRecords.filter(r => r.meeting_id === meetingId);

  const acceptedNames = new Set(
    localRSVP.filter(r => r.response === "Accepted" || r.response === "Proxy").map(r => r.participant_name),
  );
  const presentUserIds = new Set(
    local
      .filter(p => p.user_id && (p.rsvp_status === "Accepted" || p.rsvp_status === "Proxy" || acceptedNames.has(p.name)))
      .map(p => String(p.user_id)),
  );

  const policyQuorum = calculateMeetingQuorum({
    meetingId,
    boardCommitteeId: committee,
    boardCommitteeName: committee,
    participantLinks: localLinks,
    governanceBodies: govBodies,
    quorumRules,
  });

  const projectedQuorum = calculateMeetingQuorum({
    meetingId,
    boardCommitteeId: committee,
    boardCommitteeName: committee,
    participantLinks: localLinks,
    presentUserIds: localRSVP.length > 0 ? presentUserIds : undefined,
    governanceBodies: govBodies,
    quorumRules,
  });

  const accepted = localRSVP.filter(r => r.response === "Accepted" || r.response === "Proxy").length;
  const pending = localRSVP.filter(r => r.response === "Pending").length;
  const declined = localRSVP.filter(r => r.response === "Declined").length;

  const isMet = projectedQuorum.status === "expected";
  const isAtRisk = projectedQuorum.status === "at_risk" || (!isMet && accepted + pending >= projectedQuorum.requiredCount && projectedQuorum.requiredCount > 0);

  return (
    <AppModal open onClose={onClose} title="Review Quorum" icon={<BarChart2 size={16} />} size="md"
      footer={<SecondaryButton onClick={onClose}>Close</SecondaryButton>}>
      <div className="mcm-stack mcm-stack--md">
        <div className="mcm-box">
          <div style={{ marginBottom: "0.5rem", fontWeight: 600 }}>{committee || "Governance Body"}</div>
          <div className="mcm-grid3">
            {[
              ["Quorum Policy", policyQuorum.selectedRule ? `${policyQuorum.requiredPercent || 0}% / min ${policyQuorum.requiredCount}` : "Not Configured"],
              ["Eligible Assigned", policyQuorum.selectedEligibleCount],
              ["Forecast Status", quorumStatusLabel(projectedQuorum)],
            ].map(([k, v]) => (
              <div key={String(k)}><div className="mcm-stat__lbl">{k}</div><strong>{v}</strong></div>
            ))}
          </div>
        </div>

        <div className="mcm-grid4">
          {[
            { label: "Invited", value: local.length || localLinks.length, color: "var(--color-primary)" },
            { label: "Accepted / Proxy", value: accepted, color: "var(--color-success)" },
            { label: "Pending", value: pending, color: "var(--color-warning)" },
            { label: "Declined", value: declined, color: "var(--color-error)" },
          ].map(s => (
            <div key={s.label} className="mcm-stat">
              <div className="mcm-stat__val" style={{ color: s.color }}>{s.value}</div>
              <div className="mcm-stat__lbl">{s.label}</div>
            </div>
          ))}
        </div>

        <div className={`mcm-alert ${isMet ? "mcm-alert--ok" : isAtRisk ? "mcm-alert--warn" : "mcm-alert--err"}`}>
          {isMet
            ? <><CheckCircle2 size={16} style={{ color: "var(--color-success)" }} /> <strong>Quorum Projected Met</strong> — {projectedQuorum.eligibleCount} of {projectedQuorum.requiredCount} required members confirmed.</>
            : isAtRisk
            ? <><AlertTriangle size={16} style={{ color: "var(--color-warning)" }} /> <strong>Quorum at Risk</strong> — {projectedQuorum.reasons.join("; ") || `${accepted} confirmed, ${pending} pending.`}</>
            : <><XCircle size={16} style={{ color: "var(--color-error)" }} /> <strong>Quorum Not Achievable</strong> — {projectedQuorum.reasons.join("; ")}</>}
        </div>
      </div>
    </AppModal>
  );
}

// ─── 10. Resolve Readiness Issues (MT-25) ─────────────────────────────────────

export function ResolveReadinessModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const { items: participants } = useParticipantRegistry();
  const { items: participantLinks } = useMeetingParticipantLinkRegistry();
  const { items: rsvpRecords } = useRSVPRegistry();
  const { items: agendaItems } = useAgendaRegistry();
  const { items: agendaLinks } = useMeetingAgendaLinkRegistry();
  const { items: agendaDocLinks } = useAgendaDocumentLinkRegistry();
  const { items: meetingDocLinks } = useMeetingDocumentLinkRegistry();
  const { items: documents } = useDocumentRegistry();
  const { items: docVersions } = useDocumentVersionRegistry();
  const { items: boardPacks } = useBoardPackRegistry();
  const { items: govBodies } = useGovernanceRegistry();
  const { items: quorumRules } = useQuorumRuleRegistry();
  const { items: acks } = useDocumentAcknowledgementRegistry();
  const { items: deliveries } = useDeliveryRegistry();
  const meetingReg = useMeetingRegistry();
  const { recordId, meetingId, committee } = meetingRef(meeting);

  const [overrideNote, setOverrideNote] = useState(String(meeting.readiness_override_note ?? ""));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const localParticipants = participants.filter(p => p.meeting_id === meetingId);
  const localLinks = participantLinks.filter(l => l.meeting_id === meetingId);
  const localRsvps = rsvpRecords.filter(r => r.meeting_id === meetingId);
  const localAgendaLinks = agendaLinks.filter(a => a.meeting_id === meetingId);
  const localPack = boardPacks.find(bp => bp.related_meeting === meetingId);
  const docReadiness = readDocumentReadiness(
    meetingId, agendaItems, localAgendaLinks, meetingDocLinks, agendaDocLinks, documents, docVersions,
  );
  const unavailableDocs = docReadiness.filter(d => d.status !== "reference_present").length;

  const quorumCalc = calculateMeetingQuorum({
    meetingId,
    boardCommitteeId: committee,
    boardCommitteeName: committee,
    participantLinks: localLinks,
    governanceBodies: govBodies,
    quorumRules,
  });

  const invitationsDispatched =
    Boolean(meeting.invitation_sent_at) ||
    deliveries.some(d => d.meeting_id === meetingId && d.delivery_type === "invitation") ||
    localRsvps.some(r => r.response !== "Pending");

  const ackRequired = Boolean(meeting.pack_ack_required || meeting.ack_mandatory_before_join);
  const ackedDocIds = new Set(acks.map(a => a.document_id));
  const unackedRequired = ackRequired
    ? docReadiness.filter(d => !ackedDocIds.has(d.documentId)).length
    : 0;

  const requirePackPublished = Boolean(meeting.readiness_require_pack_published);
  const packOk = requirePackPublished
    ? localPack?.approval_status === "Published"
    : Boolean(localPack);

  const checks = [
    { label: "Meeting title, date & schedule configured", done: !!(meeting.meeting_title && meeting.meeting_date && meeting.start_time) },
    { label: "Governance body & leadership confirmed", done: !!(meeting.committee && meeting.chairperson && meeting.secretary) },
    { label: "Venue / LiveKit virtual link configured", done: !!(meeting.venue || meeting.virtual_link) },
    { label: `Participants assigned (${localLinks.length || localParticipants.length})`, done: (localLinks.length || localParticipants.length) > 0 },
    { label: "Confirmed participant roster locked", done: Boolean(meeting.confirmed_roster_at) },
    { label: "Invitations dispatched & logged", done: invitationsDispatched },
    { label: `Linked meeting documents verified (${docReadiness.length} total, ${unavailableDocs} issues)`, done: unavailableDocs === 0 && (docReadiness.length > 0 || localAgendaLinks.length > 0) },
    { label: requirePackPublished ? "Board Pack published" : "Board Pack created", done: packOk },
    ...(ackRequired ? [{ label: `Mandatory document acknowledgements (${unackedRequired} pending)`, done: unackedRequired === 0 }] : []),
    { label: `Quorum policy satisfied (${quorumStatusLabel(quorumCalc)})`, done: quorumCalc.status === "expected" },
  ];
  const doneCount = checks.filter(i => i.done).length;
  const allPassed = doneCount === checks.length;

  const handleMarkReady = useCallback(async () => {
    if (inFlight.current) return;
    if (!allPassed && !overrideNote.trim()) {
      setError("Resolve pending readiness blockers or enter an override justification note.");
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const ok = await meetingReg.update(recordId, {
        readiness: "Ready",
        readiness_override_note: overrideNote.trim(),
      } as never);
      if (ok !== true) throw new Error("Meeting readiness update was not confirmed by SQL.");
      await meetingReg.refresh?.();
      toast.success("Meeting marked as Ready.");
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not save readiness status.";
      setError(msg);
      toast.error(msg);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [allPassed, overrideNote, meetingReg, recordId, onClose]);

  return (
    <AppModal open onClose={saving ? () => undefined : onClose} title="Readiness Checklist" icon={<ListChecks size={16} />} size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={saving}>Close</SecondaryButton>
          <PrimaryButton onClick={() => { void handleMarkReady(); }} loading={saving} disabled={saving}>
            {allPassed ? "Mark Meeting Ready" : "Override & Mark Ready"}
          </PrimaryButton>
        </>
      }>
      <div className="mcm-stack mcm-stack--sm">
        <div className="mcm-muted--md" style={{ marginBottom: "0.5rem" }}>
          <strong>{doneCount}/{checks.length}</strong> readiness checks passed.
          {meeting.readiness === "Ready" && <span style={{ marginLeft: "0.5rem", color: "var(--color-success)", fontWeight: 600 }}>(Currently Ready)</span>}
        </div>
        {checks.map((item, i) => (
          <div key={i} className={`mcm-check${item.done ? " mcm-check--done" : ""}`}>
            {item.done
              ? <CheckCircle2 size={14} style={{ color: "var(--color-success)", flexShrink: 0 }} />
              : <XCircle size={14} style={{ color: "var(--color-error)", flexShrink: 0 }} />}
            <span style={{ color: item.done ? "inherit" : "var(--color-error)" }}>{item.label}</span>
          </div>
        ))}
        {!allPassed && (
          <div style={{ marginTop: "0.75rem" }}>
            <Field label="Readiness Override Rationale">
              <Textarea
                disabled={saving}
                value={overrideNote}
                onChange={e => setOverrideNote(e.target.value)}
                placeholder="Explain why the meeting is ready despite remaining warnings"
                rows={2}
              />
            </Field>
          </div>
        )}
        {error && <p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{error}</p>}
      </div>
    </AppModal>
  );
}

// ─── 11. Add Document (MT-22) ─────────────────────────────────────────────────

export function AddDocumentModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const { items: documents, add } = useDocumentRegistry();
  const { items: meetingDocLinks, add: addLink } = useMeetingDocumentLinkRegistry();
  const { meetingId } = meetingRef(meeting);
  const [docName, setDocName] = useState("");
  const [docType, setDocType] = useState("Board Paper");
  const [owner, setOwner] = useState("");
  const [conf, setConf] = useState("Confidential");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const handleSave = useCallback(async () => {
    if (inFlight.current) return;
    if (!docName.trim()) { setError("Document name is required."); toast.error("Document name is required."); return; }
    inFlight.current = true;
    setSaving(true);
    setError("");
    const now = new Date().toISOString();
    try {
      const dId = generateId("DOC", documents.map(d => d.doc_id));
      const ok = await add({
        id: dId, doc_id: dId, doc_name: docName.trim(), doc_number: `DOC-REF-${Date.now()}`,
        doc_type: docType, related_meeting: meetingId, related_agenda: "",
        owner: owner.trim() || "Meeting Secretary", version: "1.0", confidentiality: conf,
        effective_date: now.slice(0, 10), expiry_date: "", acknowledgement_required: "No",
        approval_status: "Draft", created_at: now,
      } as never);
      if (ok !== true) throw new Error("Document creation was not confirmed by SQL.");

      const order = meetingDocLinks.filter(l => l.meeting_id === meetingId).length + 1;
      await addLink({
        id: `${meetingId}-MDL-D${String(order).padStart(3, "0")}`,
        meeting_id: meetingId,
        document_id: dId,
        version: "1.0",
        source: "additional",
        display_order: order,
        added_by: owner.trim() || "Meeting Secretary",
        added_at: now,
      } as never);

      toast.success("Document added.");
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not add document.";
      setError(msg);
      toast.error(msg);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [docName, docType, owner, conf, meetingId, documents, add, meetingDocLinks, addLink, onClose]);

  return (
    <AppModal open onClose={saving ? () => undefined : onClose} title="Add Document" icon={<FileText size={16} />} size="md"
      footer={<><SecondaryButton onClick={onClose} disabled={saving}>Cancel</SecondaryButton><PrimaryButton onClick={() => { void handleSave(); }} loading={saving} disabled={saving}>Add Document</PrimaryButton></>}>
      <div className="mcm-grid2">
        <div className="mcm-span"><Field label="Document Name *"><Input disabled={saving} value={docName} onChange={e => setDocName(e.target.value)} placeholder="e.g. Compliance Report Q2 2026" /></Field></div>
        <Field label="Document Type"><Select disabled={saving} value={docType} onChange={e => setDocType(e.target.value)} options={DOCUMENT_TYPES} /></Field>
        <Field label="Owner"><Input disabled={saving} value={owner} onChange={e => setOwner(e.target.value)} placeholder="e.g. CFO" /></Field>
        <Field label="Confidentiality"><Select disabled={saving} value={conf} onChange={e => setConf(e.target.value)} options={CONFIDENTIALITY_LEVELS} /></Field>
        {error && <div className="mcm-span"><p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{error}</p></div>}
      </div>
    </AppModal>
  );
}

// ─── 12. Create Board Pack (MT-22) ────────────────────────────────────────────

export function CreateBoardPackModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const { items: boardPacks, add } = useBoardPackRegistry();
  const { meetingId, meetingTitle, committee } = meetingRef(meeting);
  const existing = boardPacks.filter(bp => bp.related_meeting === meetingId);
  const [title, setTitle] = useState(`Board Pack — ${meetingTitle}`);
  const [pubDate, setPubDate] = useState("");
  const [changeSummary, setChangeSummary] = useState(existing.length > 0 ? "Updated version" : "Initial version");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const handleSave = useCallback(async () => {
    if (inFlight.current) return;
    if (!title.trim()) { setError("Board Pack title is required."); toast.error("Board Pack title is required."); return; }
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const bId = generateId("BPK", boardPacks.map(bp => bp.pack_id));
      const version = `V${existing.length + 1}`;
      const ok = await add({
        id: bId, pack_id: bId, pack_title: title.trim(), related_meeting: meetingId,
        meeting_title: meetingTitle, committee, version, document_count: "0", review_completion: "0%",
        publication_date: pubDate, change_summary: changeSummary.trim(), access_policy: "Board Members Only",
        approval_status: "Draft", created_at: new Date().toISOString(), created_by: "Meeting Secretary",
      } as never);
      if (ok !== true) throw new Error("Board Pack creation was not confirmed by SQL.");
      toast.success(`Board Pack ${version} created.`);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not create Board Pack.";
      setError(msg);
      toast.error(msg);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [title, pubDate, changeSummary, meetingId, meetingTitle, committee, boardPacks, existing.length, add, onClose]);

  return (
    <AppModal open onClose={saving ? () => undefined : onClose} title="Create Board Pack" icon={<Package size={16} />} size="md"
      footer={<><SecondaryButton onClick={onClose} disabled={saving}>Cancel</SecondaryButton><PrimaryButton onClick={() => { void handleSave(); }} loading={saving} disabled={saving}>Create Board Pack</PrimaryButton></>}>
      <div className="mcm-stack">
        <Field label="Board Pack Title *"><Input disabled={saving} value={title} onChange={e => setTitle(e.target.value)} /></Field>
        <Field label="Publication Date"><Input type="date" disabled={saving} value={pubDate} onChange={e => setPubDate(e.target.value)} /></Field>
        <Field label="Change Summary"><Textarea disabled={saving} value={changeSummary} onChange={e => setChangeSummary(e.target.value)} rows={2} /></Field>
        {existing.length > 0 && <p className="mcm-muted">{existing.length} existing version{existing.length !== 1 ? "s" : ""} for this meeting. This will create version V{existing.length + 1}.</p>}
        {error && <p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{error}</p>}
      </div>
    </AppModal>
  );
}

// ─── 13. Publish Board Pack (MT-22) ───────────────────────────────────────────

export function PublishBoardPackModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const { items: boardPacks, update, refresh } = useBoardPackRegistry();
  const { items: packLinks } = useBoardPackDocumentLinkRegistry();
  const { items: meetingDocLinks } = useMeetingDocumentLinkRegistry();
  const { items: documents } = useDocumentRegistry();
  const deliveryReg = useDeliveryRegistry();
  const { meetingId, meetingTitle } = meetingRef(meeting);
  const drafts = boardPacks.filter(bp => bp.related_meeting === meetingId && bp.approval_status !== "Published");
  const [selectedId, setSelectedId] = useState(drafts[0]?.id ?? "");
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const attachedCount =
    packLinks.filter(l => l.board_pack_id === selectedId && l.link_status === "active").length ||
    meetingDocLinks.filter(l => l.meeting_id === meetingId).length ||
    documents.filter(d => d.related_meeting === meetingId).length;

  const handlePublish = useCallback(async () => {
    if (inFlight.current || !selectedId) return;
    if (attachedCount === 0) {
      setError("Attach at least one document to the meeting or board pack before publishing.");
      return;
    }
    inFlight.current = true;
    setPublishing(true);
    setError("");
    const now = new Date().toISOString();
    try {
      const ok = await update(selectedId, {
        approval_status: "Published",
        publication_date: now.slice(0, 10),
        access_policy: String(meeting.publish_pack_access_policy || "Confirmed Participants Only"),
        document_count: String(attachedCount),
      } as never);
      if (ok !== true) throw new Error("Board Pack publish status was not confirmed by SQL.");

      if (meeting.publish_pack_notify_recipients !== false) {
        const dId = generateId("DLV", deliveryReg.items.map(d => String(d.delivery_id ?? d.id)));
        await deliveryReg.add({
          id: dId,
          delivery_id: dId,
          delivery_type: "board_pack_published",
          meeting_id: meetingId,
          meeting_title: meetingTitle,
          board_pack_id: selectedId,
          channel: "In-App Notification",
          delivery_status: "Queued",
          notes: String(meeting.publish_pack_distribution_note ?? ""),
          created_by: currentUser?.name || "Meeting Secretary",
          created_at: now,
        } as never);
      }

      await refresh?.();
      toast.success("Board Pack published successfully.");
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not publish Board Pack.";
      setError(msg);
      toast.error(msg);
    } finally {
      inFlight.current = false;
      setPublishing(false);
    }
  }, [selectedId, attachedCount, update, refresh, deliveryReg, meeting, meetingId, meetingTitle, currentUser, onClose]);

  return (
    <AppModal open onClose={publishing ? () => undefined : onClose} title="Publish Board Pack" icon={<Upload size={16} />} size="sm"
      footer={<><SecondaryButton onClick={onClose} disabled={publishing}>Cancel</SecondaryButton><PrimaryButton onClick={() => { void handlePublish(); }} loading={publishing} disabled={!selectedId || publishing}>Publish</PrimaryButton></>}>
      {drafts.length === 0 ? <EmptyState icon={Package} message="No unpublished board packs for this meeting. Create one first." /> : (
        <div className="mcm-stack">
          <p className="mcm-muted--md">
            Select a board pack to mark Published in SQL ({attachedCount} linked document{attachedCount === 1 ? "" : "s"}). Note: sealed ZIP download generation requires a backend worker.
          </p>
          <Field label="Board Pack">
            <select className="entry-form__select" disabled={publishing} value={selectedId} onChange={e => setSelectedId(e.target.value)}>
              {drafts.map(bp => <option key={bp.id} value={bp.id}>{bp.pack_title} ({bp.version}) — {bp.approval_status}</option>)}
            </select>
          </Field>
          {error && <p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{error}</p>}
        </div>
      )}
    </AppModal>
  );
}

// ─── 14. Upload New Version (MT-22) ───────────────────────────────────────────

export function UploadNewVersionModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const { items: documents, update } = useDocumentRegistry();
  const { items: docVersions, add: addVersion } = useDocumentVersionRegistry();
  const { meetingId } = meetingRef(meeting);
  const local = documents.filter(d => d.related_meeting === meetingId);
  const [selectedId, setSelectedId] = useState(local[0]?.id ?? "");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const handleSave = useCallback(async () => {
    if (inFlight.current) return;
    if (!selectedId) { setError("Select a document first."); toast.error("Select a document first."); return; }
    const doc = documents.find(d => d.id === selectedId);
    if (!doc) return;
    const parts = String(doc.version ?? "1.0").split(".");
    const newVersion = `${parts[0]}.${parseInt(parts[1] ?? "0", 10) + 1}`;
    const now = new Date().toISOString();
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const vId = generateId("DV", docVersions.map(v => v.version_id));
      const vOk = await addVersion({
        id: vId,
        version_id: vId,
        document_id: doc.doc_id || doc.id,
        document_name: doc.doc_name,
        version_number: newVersion,
        change_summary: note.trim() || `Uploaded version ${newVersion}`,
        created_by: currentUser?.name || "Meeting Secretary",
        created_at: now,
        approval_status: "Draft",
      } as never);
      if (vOk !== true) throw new Error("Document version record could not be created.");

      const docOk = await update(selectedId, {
        version: newVersion,
        current_version_id: vId,
        approval_status: "Draft",
      } as never);
      if (docOk !== true) throw new Error("Document version update was not confirmed by SQL.");

      toast.success(`Version ${newVersion} recorded for "${doc.doc_name}".`);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not record new version.";
      setError(msg);
      toast.error(msg);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [selectedId, note, documents, docVersions, addVersion, update, currentUser, onClose]);

  return (
    <AppModal open onClose={saving ? () => undefined : onClose} title="Upload New Version" icon={<UploadCloud size={16} />} size="md"
      footer={<><SecondaryButton onClick={onClose} disabled={saving}>Cancel</SecondaryButton><PrimaryButton onClick={() => { void handleSave(); }} loading={saving} disabled={!selectedId || saving}>Upload Version</PrimaryButton></>}>
      {local.length === 0 ? <EmptyState icon={FileText} message="No documents added to this meeting yet. Add a document first." /> : (
        <div className="mcm-stack">
          <p className="mcm-muted--md">Select a document to increment its version number. The document will revert to Draft status for re-approval.</p>
          <Field label="Document">
            <select className="entry-form__select" disabled={saving} value={selectedId} onChange={e => setSelectedId(e.target.value)}>
              {local.map(d => <option key={d.id} value={d.id}>{d.doc_name} (v{d.version}) — {d.approval_status}</option>)}
            </select>
          </Field>
          <Field label="Version Notes (optional)"><Textarea disabled={saving} value={note} onChange={e => setNote(e.target.value)} placeholder="What changed in this version?" rows={2} /></Field>
          {error && <p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{error}</p>}
        </div>
      )}
    </AppModal>
  );
}

// ─── 14b. Track Document Acknowledgements (MT-23) ──────────────────────────────

export function DocumentAcknowledgementsModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const actorName = currentUser?.name || currentUser?.email || "Meeting Participant";
  const { items: agendaItems } = useAgendaRegistry();
  const { items: agendaLinks } = useMeetingAgendaLinkRegistry();
  const { items: agendaDocLinks } = useAgendaDocumentLinkRegistry();
  const { items: meetingDocLinks } = useMeetingDocumentLinkRegistry();
  const { items: documents } = useDocumentRegistry();
  const { items: docVersions } = useDocumentVersionRegistry();
  const ackReg = useDocumentAcknowledgementRegistry();
  const { meetingId } = meetingRef(meeting);

  const materials = readDocumentReadiness(
    meetingId,
    agendaItems,
    agendaLinks.filter(l => l.meeting_id === meetingId),
    meetingDocLinks,
    agendaDocLinks,
    documents,
    docVersions,
  );
  const docIds = new Set(materials.map(m => m.documentId));
  const meetingAcks = ackReg.items.filter(a => docIds.has(a.document_id));

  const [ackingDocId, setAckingDocId] = useState<string | null>(null);
  const [ackNote, setAckNote] = useState("");
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const handleAck = useCallback(async (docId: string, title: string, version: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setAckingDocId(docId);
    setError("");
    try {
      const ackId = generateId("ACK", ackReg.items.map(a => a.ack_id));
      await confirmDocumentAcknowledgement(
        () => ackReg.add({
          id: ackId,
          ack_id: ackId,
          document_id: docId,
          document_name: title,
          acknowledged_by: actorName,
          acknowledged_at: new Date().toISOString(),
          version_id: version,
          note: ackNote.trim() || String(meeting.ack_confidentiality_attestation ?? ""),
        } as never),
        () => ackReg.refresh?.(),
        () => ackReg.getById(ackId),
        { id: ackId, documentId: docId, actorName, versionId: version },
      );
      toast.success(`Acknowledged "${title}" (v${version}).`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not record acknowledgement.";
      setError(msg);
      toast.error(msg);
    } finally {
      inFlight.current = false;
      setAckingDocId(null);
    }
  }, [ackReg, actorName, ackNote, meeting.ack_confidentiality_attestation]);

  return (
    <AppModal open onClose={onClose} title="Document Acknowledgements" icon={<FileCheck2 size={16} />} size="lg"
      footer={<SecondaryButton onClick={onClose}>Close</SecondaryButton>}>
      <div className="mcm-stack mcm-stack--md">
        {meeting.pack_ack_deadline && (
          <div className="mcm-alert mcm-alert--warn">
            <Clock size={15} />
            <span>Acknowledgement deadline: <strong>{String(meeting.pack_ack_deadline)}</strong></span>
          </div>
        )}
        {materials.length === 0 ? (
          <EmptyState icon={FileText} message="No documents linked to this meeting yet." />
        ) : (
          <div className="mcm-stack mcm-stack--sm">
            {materials.map(mat => {
              const acknowledged = isCurrentVersionAcknowledged(ackReg.items, mat.documentId, actorName, mat.version);
              const count = ackReg.items.filter(a => a.document_id === mat.documentId && (a.version_id === mat.version || (!a.version_id && mat.version === "1.0"))).length;
              return (
                <div key={mat.key} className="mcm-row-item" style={{ gap: "0.75rem" }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontWeight: 600 }}>{mat.title} (v{mat.version})</div>
                    <div className="mcm-muted">{mat.source} · {materialStatusLabel(mat.status)} · {count} receipt{count === 1 ? "" : "s"}</div>
                  </div>
                  {acknowledged ? (
                    <StatusBadge value="Accepted" />
                  ) : (
                    <PrimaryButton
                      disabled={ackingDocId !== null}
                      loading={ackingDocId === mat.documentId}
                      onClick={() => { void handleAck(mat.documentId, mat.title, mat.version); }}
                    >
                      Acknowledge
                    </PrimaryButton>
                  )}
                </div>
              );
            })}
            <Field label="Attestation Note (optional)">
              <Input value={ackNote} onChange={e => setAckNote(e.target.value)} placeholder="Optional review attestation note" />
            </Field>
          </div>
        )}
        {meetingAcks.length > 0 && (
          <UnifiedDataTable
            variant="compact"
            cols={[fc("document_name", "Document"), fc("version_id", "Version"), fc("acknowledged_by", "Acknowledged By"), fc("acknowledged_at", "Timestamp")]}
            rows={meetingAcks.map(a => ({
              id: a.id,
              document_name: a.document_name,
              version_id: a.version_id || "1.0",
              acknowledged_by: a.acknowledged_by,
              acknowledged_at: String(a.acknowledged_at ?? "").slice(0, 16).replace("T", " "),
            }))}
            totalCount={meetingAcks.length}
            aria-label="Document Acknowledgement Receipts"
          />
        )}
        {error && <p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{error}</p>}
      </div>
    </AppModal>
  );
}

// ─── 14c. Meeting Reminders (MT-24) ───────────────────────────────────────────

export function MeetingRemindersModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const participantReg = useParticipantRegistry();
  const rsvpReg = useRSVPRegistry();
  const deliveryReg = useDeliveryRegistry();
  const meetingReg = useMeetingRegistry();
  const { recordId, meetingId, meetingTitle } = meetingRef(meeting);

  const localParticipants = participantReg.items.filter(p => p.meeting_id === meetingId);
  const pendingRsvpCount = rsvpReg.items.filter(r => r.meeting_id === meetingId && r.response === "Pending").length;

  const [hoursBefore, setHoursBefore] = useState(String(meeting.reminder_hours_before ?? "24"));
  const [channel, setChannel] = useState(String(meeting.reminder_channels ?? "In-App + Email Queue"));
  const [targetScope, setTargetScope] = useState("Pending RSVPs");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const targetCount = targetScope === "Pending RSVPs" ? pendingRsvpCount : localParticipants.length;

  const handleQueue = useCallback(async () => {
    if (inFlight.current) return;
    const parsedHours = Number(hoursBefore);
    if (!Number.isFinite(parsedHours) || parsedHours < 1 || parsedHours > 720) {
      setError("Reminder lead hours must be between 1 and 720.");
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setError("");
    const now = new Date().toISOString();
    try {
      const mOk = await meetingReg.update(recordId, {
        reminder_enabled: true,
        reminder_hours_before: parsedHours,
        reminder_channels: channel,
        last_reminder_queued_at: now,
      } as never);
      if (mOk !== true) throw new Error("Reminder settings were not confirmed by SQL.");

      const dId = generateId("DLV", deliveryReg.items.map(d => String(d.delivery_id ?? d.id)));
      const dOk = await deliveryReg.add({
        id: dId,
        delivery_id: dId,
        delivery_type: "reminder",
        meeting_id: meetingId,
        meeting_title: meetingTitle,
        target_scope: targetScope,
        recipient_count: String(targetCount),
        scheduled_hours_before: String(parsedHours),
        channel,
        delivery_status: "Queued",
        notes: message.trim(),
        created_by: currentUser?.name || "Meeting Secretary",
        created_at: now,
      } as never);
      if (dOk !== true) throw new Error("Reminder queue entry could not be persisted to SQL.");

      await Promise.all([meetingReg.refresh?.(), deliveryReg.refresh?.()]);
      toast.success(`Reminder rule saved and queued (${targetCount} recipient${targetCount === 1 ? "" : "s"}).`);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not schedule reminder.";
      setError(msg);
      toast.error(msg);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [hoursBefore, channel, targetScope, targetCount, message, meetingReg, deliveryReg, recordId, meetingId, meetingTitle, currentUser, onClose]);

  return (
    <AppModal open onClose={saving ? () => undefined : onClose} title="Meeting Reminders" icon={<Bell size={16} />} size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={saving}>Cancel</SecondaryButton>
          <PrimaryButton onClick={() => { void handleQueue(); }} loading={saving} disabled={saving}>
            Save &amp; Queue Reminder
          </PrimaryButton>
        </>
      }>
      <div className="mcm-stack">
        <p className="mcm-muted--md">
          Saves reminder cadence on the meeting record and logs a queued reminder job in SQL. Automated timed cron delivery requires a connected background worker.
        </p>
        <div className="mcm-grid2">
          <Field label="Lead Time (Hours Before)">
            <Input type="number" min={1} max={720} disabled={saving} value={hoursBefore} onChange={e => setHoursBefore(e.target.value)} />
          </Field>
          <Field label="Channel">
            <Select disabled={saving} value={channel} onChange={e => setChannel(e.target.value)}
              options={["In-App + Email Queue", "In-App Notification", "In-App + SMS + Email Queue"]} />
          </Field>
          <div className="mcm-span">
            <Field label="Recipient Scope">
              <Select disabled={saving} value={targetScope} onChange={e => setTargetScope(e.target.value)}
                options={["Pending RSVPs", "All Participants", "Unacknowledged Documents"]} />
            </Field>
          </div>
          <div className="mcm-span">
            <Field label="Reminder Message (optional)">
              <Textarea disabled={saving} value={message} onChange={e => setMessage(e.target.value)} placeholder="Please confirm attendance and review board papers before the deadline." rows={2} />
            </Field>
          </div>
        </div>
        {error && <p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{error}</p>}
      </div>
    </AppModal>
  );
}

// ─── 15-17. View Decisions / Resolutions / Actions ────────────────────────────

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
  const local = items.filter(d => matchesSource(d.source_meeting, meetingId, meetingTitle));
  return (
    <SourceMeetingTableModal
      title="Decisions" icon={<Scale size={16} />} emptyMessage="No decisions recorded for this meeting yet."
      cols={[fc("decision_title", "Decision Title"), fc("decision_owner", "Owner"), fc("effective_date", "Effective Date"), BADGE("status", "Status")]}
      rows={local.map(d => ({ id: d.id, decision_title: d.decision_title, decision_owner: d.decision_owner, effective_date: d.effective_date, status: String(d.implementation_status ?? d.approval_status ?? "—") }))}
      onClose={onClose}
    />
  );
}

export function ViewResolutionsModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const { items } = useResolutionRegistry();
  const { meetingId, meetingTitle } = meetingRef(meeting);
  const local = items.filter(r => matchesSource(r.source_meeting, meetingId, meetingTitle));
  return (
    <SourceMeetingTableModal
      title="Resolutions" icon={<FileCheck2 size={16} />} emptyMessage="No resolutions recorded for this meeting yet."
      cols={[fc("resolution_title", "Resolution Title"), fc("proposed_by", "Proposed By"), fc("vote_result", "Vote Result"), BADGE("status", "Status")]}
      rows={local.map(r => ({ id: r.id, resolution_title: r.resolution_title, proposed_by: r.proposed_by, vote_result: r.vote_result || "—", status: String(r.approval_status ?? "—") }))}
      onClose={onClose}
    />
  );
}

export function ViewActionsModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const { items } = useActionItemRegistry();
  const { meetingId, meetingTitle } = meetingRef(meeting);
  const local = items.filter(a => matchesSource(a.source_meeting, meetingId, meetingTitle));
  return (
    <SourceMeetingTableModal
      title="Action Items" icon={<ClipboardList size={16} />} emptyMessage="No action items recorded for this meeting yet."
      cols={[fc("action_title", "Action Item"), fc("action_owner", "Owner"), fc("due_date", "Due Date"), BADGE("status", "Status")]}
      rows={local.map(a => ({ id: a.id, action_title: a.action_title, action_owner: a.action_owner, due_date: a.due_date, status: String(a.completion_status ?? a.approval_status ?? "—") }))}
      onClose={onClose}
    />
  );
}

// ─── 18. Prepare Minutes (MT-34) ──────────────────────────────────────────────

export function PrepareMinutesModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const { items: minutesList, add, refresh } = useMinutesRegistry();
  const { meetingId, meetingTitle } = meetingRef(meeting);
  const existing = minutesList.filter(m => m.meeting_id === meetingId);
  const [taker, setTaker] = useState(String(meeting.secretary ?? ""));
  const defaultTemplate = String(meeting.minutes_default_template ?? "Standard");
  const [template, setTemplate] = useState(
    ["Standard", "Condensed", "Verbatim", "Action-Only"].includes(defaultTemplate)
      ? defaultTemplate
      : "Standard",
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const handleCreate = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const mId = generateId("MIN", minutesList.map(m => m.minutes_id));
      const ok = await add({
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
        created_at: new Date().toISOString(),
      } as never);
      if (ok !== true) throw new Error("Minutes draft could not be saved to SQL.");
      await refresh?.();
      toast.success("Minutes record created — Draft.");
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not create minutes draft.";
      setError(msg);
      toast.error(msg);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [taker, template, meetingId, meetingTitle, meeting, minutesList, add, refresh, onClose]);

  return (
    <AppModal open onClose={saving ? () => undefined : onClose} title="Prepare Minutes" icon={<BookOpen size={16} />} size="md"
      footer={<><SecondaryButton onClick={onClose} disabled={saving}>Cancel</SecondaryButton>{existing.length === 0 && <PrimaryButton onClick={() => { void handleCreate(); }} loading={saving} disabled={saving}>Create Minutes</PrimaryButton>}</>}>
      {existing.length > 0 ? (
        <div className="mcm-stack">
          <div className="mcm-box"><strong>{existing.length} minutes record{existing.length !== 1 ? "s" : ""}</strong> exist for this meeting.</div>
          <UnifiedDataTable
            variant="compact"
            cols={[fc("minutes_id", "Minutes ID"), fc("minute_taker", "Taker"), fc("version", "Version"), BADGE("status", "Status")]}
            rows={existing.map(m => ({ id: m.id, minutes_id: m.minutes_id, minute_taker: m.minute_taker, version: m.version, status: String(m.approval_status ?? "Draft") }))}
            totalCount={existing.length}
          />
          <p className="mcm-muted">To edit minutes, go to Minutes Management from the main navigation.</p>
        </div>
      ) : (
        <div className="mcm-stack">
          <p className="mcm-muted--md">No minutes exist for this meeting yet. Create a draft to begin the minutes preparation workflow.</p>
          <Field label="Minute Taker"><Input disabled={saving} value={taker} onChange={e => setTaker(e.target.value)} placeholder="e.g. Company Secretary" /></Field>
          <Field label="Template"><Select disabled={saving} value={template} onChange={e => setTemplate(e.target.value)} options={["Standard", "Condensed", "Verbatim", "Action-Only"]} /></Field>
          {error && <p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{error}</p>}
        </div>
      )}
    </AppModal>
  );
}

// ─── 19. Record Attendance (MT-27) ────────────────────────────────────────────

export function RecordAttendanceModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const { items: participants } = useParticipantRegistry();
  const { items: attendanceList, add, update, refresh } = useAttendanceRegistry();
  const { meetingId, meetingTitle } = meetingRef(meeting);
  const localParticipants = participants.filter(p => p.meeting_id === meetingId);
  const localAttendance = attendanceList.filter(a => a.meeting_id === meetingId);

  const [selectedParticipantId, setSelectedParticipantId] = useState(localParticipants[0]?.participant_id ?? "");
  const [participantName, setParticipantName] = useState(localParticipants[0]?.name ?? "");
  const [mode, setMode] = useState("Present");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const handleRecord = useCallback(async () => {
    if (inFlight.current) return;
    const matched = localParticipants.find(p => p.participant_id === selectedParticipantId);
    const resolvedName = (matched?.name || participantName).trim();
    if (!resolvedName) {
      setError("Select or enter a participant name to record attendance.");
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const now = new Date().toISOString();
      const existing = localAttendance.find(
        a => (matched?.participant_id && a.participant_id === matched.participant_id) || a.participant_name === resolvedName,
      );
      if (existing) {
        const ok = await update(existing.id, {
          attendance_mode: mode,
          notes: notes.trim() || existing.notes,
          signed: "Yes",
        } as never);
        if (ok !== true) throw new Error("Attendance update was not confirmed by SQL.");
      } else {
        const attId = generateId("ATT", attendanceList.map(a => a.attendance_id));
        const ok = await add({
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
          created_at: now,
        } as never);
        if (ok !== true) throw new Error("Attendance record could not be saved to SQL.");
      }
      await refresh?.();
      toast.success(`Attendance recorded for ${resolvedName} (${mode}).`);
      setNotes("");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not record attendance.";
      setError(msg);
      toast.error(msg);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [localParticipants, selectedParticipantId, participantName, localAttendance, mode, notes, update, add, attendanceList, meetingId, meetingTitle, refresh]);

  return (
    <AppModal
      open
      onClose={saving ? () => undefined : onClose}
      title="Record Live Attendance"
      icon={<UserCheck size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={saving}>Close</SecondaryButton>
          <PrimaryButton onClick={() => { void handleRecord(); }} loading={saving} disabled={saving}>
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
              disabled={saving}
              value={selectedParticipantId}
              onChange={e => {
                setSelectedParticipantId(e.target.value);
                const found = localParticipants.find(p => p.participant_id === e.target.value);
                setParticipantName(found?.name ?? "");
              }}
            >
              {localParticipants.map(p => (
                <option key={p.participant_id} value={p.participant_id}>
                  {p.name} ({p.role})
                </option>
              ))}
            </select>
          </Field>
        ) : (
          <Field label="Participant Name *">
            <Input disabled={saving} value={participantName} onChange={e => setParticipantName(e.target.value)} placeholder="Enter attendee name" />
          </Field>
        )}
        <div className="mcm-grid2">
          <Field label="Attendance Status">
            <Select
              disabled={saving}
              value={mode}
              onChange={e => setMode(e.target.value)}
              options={["Present", "Remote", "Arrived Late", "Proxy", "Excused"]}
            />
          </Field>
          <Field label="Notes">
            <Input disabled={saving} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Optional check-in remark" />
          </Field>
        </div>
        {localAttendance.length > 0 && (
          <UnifiedDataTable
            variant="compact"
            cols={[fc("participant_name", "Attendee"), fc("role", "Role"), BADGE("attendance_mode", "Status")]}
            rows={localAttendance.map(a => ({ id: a.id, participant_name: a.participant_name, role: a.role, attendance_mode: a.attendance_mode }))}
            totalCount={localAttendance.length}
          />
        )}
        {error && <p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{error}</p>}
      </div>
    </AppModal>
  );
}

// ─── 20. Verify Live Quorum (MT-28) ───────────────────────────────────────────

export function VerifyQuorumModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const { items: attendanceList } = useAttendanceRegistry();
  const { items: participantLinks } = useMeetingParticipantLinkRegistry();
  const { items: govBodies } = useGovernanceRegistry();
  const { items: quorumRules } = useQuorumRuleRegistry();
  const { items: quorumEvents, add, refresh } = useQuorumEventRegistry();
  const { meetingId, meetingTitle, committee } = meetingRef(meeting);

  const localAttendance = attendanceList.filter(a => a.meeting_id === meetingId);
  const localLinks = participantLinks.filter(l => l.meeting_id === meetingId);
  const localEvents = quorumEvents.filter(e => e.meeting_id === meetingId);

  const presentCount = localAttendance.filter(a =>
    ["Present", "Remote", "Arrived Late", "Proxy"].includes(a.attendance_mode) && a.quorum_eligible !== "No",
  ).length;

  const calc = calculateMeetingQuorum({
    meetingId,
    boardCommitteeId: committee,
    boardCommitteeName: committee,
    participantLinks: localLinks,
    governanceBodies: govBodies,
    quorumRules,
  });

  const requiredCount = Math.max(1, calc.requiredCount || 1);
  const effectivePresent = localAttendance.length > 0 ? presentCount : calc.eligibleCount;
  const quorumMet = effectivePresent >= requiredCount;

  const [checkpointType, setCheckpointType] = useState("Opening Quorum Check");
  const [notes, setNotes] = useState(String(meeting.quorum_attestation_note ?? ""));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const handleLogCheckpoint = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const now = new Date().toISOString();
      const evId = generateId("QRM", quorumEvents.map(q => q.event_id));
      const ok = await add({
        id: evId,
        event_id: evId,
        meeting_id: meetingId,
        meeting_title: meetingTitle,
        event_type: checkpointType,
        quorum_required: String(requiredCount),
        quorum_present: String(effectivePresent),
        quorum_met: quorumMet ? "Yes" : "No",
        recorded_at: now,
        recorded_by: currentUser?.name || "Chairperson",
        notes: notes.trim(),
        created_at: now,
      } as never);
      if (ok !== true) throw new Error("Quorum checkpoint could not be persisted to SQL.");
      await refresh?.();
      toast.success(`Quorum checkpoint logged (${quorumMet ? "Quorum Met" : "Quorum Not Met"}).`);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not log quorum verification.";
      setError(msg);
      toast.error(msg);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [quorumEvents, add, meetingId, meetingTitle, checkpointType, requiredCount, effectivePresent, quorumMet, currentUser, notes, refresh, onClose]);

  return (
    <AppModal
      open
      onClose={saving ? () => undefined : onClose}
      title="Verify Live Quorum"
      icon={<ShieldCheck size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={saving}>Cancel</SecondaryButton>
          <PrimaryButton onClick={() => { void handleLogCheckpoint(); }} loading={saving} disabled={saving}>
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
          <Select
            disabled={saving}
            value={checkpointType}
            onChange={e => setCheckpointType(e.target.value)}
            options={["Opening Quorum Check", "Pre-Vote Re-Verification", "Post-Recusal Re-Check", "Closing Verification"]}
          />
        </Field>
        <Field label="Attestation Note">
          <Textarea disabled={saving} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Record quorum verification note for the audit ledger" rows={2} />
        </Field>
        {localEvents.length > 0 && (
          <div className="mcm-muted">Previous checkpoints logged: <strong>{localEvents.length}</strong></div>
        )}
        {error && <p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{error}</p>}
      </div>
    </AppModal>
  );
}

// ─── 21. Assign Action Item (MT-32) ───────────────────────────────────────────

export function AssignActionItemModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const { items: actions, add, refresh } = useActionItemRegistry();
  const { items: participants } = useParticipantRegistry();
  const { meetingId, meetingTitle } = meetingRef(meeting);
  const localParticipants = participants.filter(p => p.meeting_id === meetingId);

  const defaultDueDays = Number(meeting.action_default_due_days) || 14;
  const defaultDueDate = new Date(Date.now() + defaultDueDays * 86_400_000).toISOString().slice(0, 10);

  const [title, setTitle] = useState("");
  const [owner, setOwner] = useState(localParticipants[0]?.name ?? "");
  const [priority, setPriority] = useState("High");
  const [dueDate, setDueDate] = useState(defaultDueDate);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const handleAssign = useCallback(async () => {
    if (inFlight.current) return;
    if (!title.trim()) { setError("Action title is required."); return; }
    if (!owner.trim()) { setError("Assigned owner is required."); return; }
    if (!dueDate) { setError("Due date is required."); return; }

    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const now = new Date().toISOString();
      const actId = generateId("ACT", actions.map(a => a.action_id));
      const ok = await add({
        id: actId,
        action_id: actId,
        action_title: title.trim(),
        source_meeting: meetingId,
        meeting_id: meetingId,
        source_decision: "",
        assigned_to: owner.trim(),
        action_owner: owner.trim(),
        priority,
        due_date: dueDate,
        completion_date: "",
        progress: "0%",
        implementation_status: "Open",
        action_status: "Open",
        completion_status: "Open",
        approval_status: "Open",
        created_at: now,
        activity_history: [],
      } as never);
      if (ok !== true) throw new Error("Action item could not be persisted to SQL.");
      await refresh?.();
      toast.success(`Action item ${actId} assigned to ${owner.trim()}.`);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not assign action item.";
      setError(msg);
      toast.error(msg);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [title, owner, priority, dueDate, actions, add, meetingId, refresh, onClose]);

  return (
    <AppModal
      open
      onClose={saving ? () => undefined : onClose}
      title="Assign Action Item"
      icon={<ClipboardList size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={saving}>Cancel</SecondaryButton>
          <PrimaryButton onClick={() => { void handleAssign(); }} loading={saving} disabled={saving}>
            Assign Action
          </PrimaryButton>
        </>
      }
    >
      <div className="mcm-stack">
        <div className="mcm-muted--md">Meeting: <strong>{meetingTitle || meetingId}</strong></div>
        <Field label="Action Title *">
          <Input aria-label="Action Title" disabled={saving} value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Deliver updated capital adequacy memo" />
        </Field>
        <div className="mcm-grid2">
          <Field label="Assigned Owner *">
            <Input aria-label="Assigned Owner" disabled={saving} value={owner} onChange={e => setOwner(e.target.value)} placeholder="Responsible officer" />
          </Field>
          <Field label="Priority">
            <Select disabled={saving} value={priority} onChange={e => setPriority(e.target.value)} options={["Critical", "High", "Medium", "Low"]} />
          </Field>
        </div>
        <Field label="Due Date *">
          <Input aria-label="Due Date" type="date" disabled={saving} value={dueDate} onChange={e => setDueDate(e.target.value)} />
        </Field>
        {error && <p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{error}</p>}
      </div>
    </AppModal>
  );
}

// ─── 22. End Meeting (MT-33) ──────────────────────────────────────────────────

export function EndMeetingModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const meetingReg = useMeetingRegistry();
  const attendanceReg = useAttendanceRegistry();
  const liveSessionReg = useLiveMeetingSessionRegistry();
  const { recordId, meetingId, meetingTitle } = meetingRef(meeting);
  const openAttendance = attendanceReg.items.filter(a => a.meeting_id === meetingId && !a.check_out_time);
  const activeSessions = liveSessionReg.items.filter(
    s => s.meeting_id === meetingId && (s.session_status === "active" || s.session_status === "paused"),
  );

  const [closingNote, setClosingNote] = useState(String(meeting.adjournment_closing_note ?? ""));
  const [sealAttendance, setSealAttendance] = useState(meeting.seal_attendance_on_end !== false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const handleEnd = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const now = new Date().toISOString();
      if (sealAttendance && openAttendance.length > 0) {
        for (const att of openAttendance) {
          const attOk = await attendanceReg.update(att.id, { check_out_time: now, signed: "Yes" } as never);
          if (attOk !== true) throw new Error(`Could not seal attendance for ${att.participant_name}.`);
        }
        await attendanceReg.refresh?.();
      }
      for (const session of activeSessions) {
        const sessOk = await liveSessionReg.update(session.id, {
          session_status: "ended",
          ended_at: now,
          ended_by: currentUser?.id || "",
        } as never);
        if (sessOk !== true) throw new Error("Active live session closure was not confirmed by SQL.");
      }
      const ok = await meetingReg.update(recordId, {
        approval_status: "Awaiting Minutes",
        ended_at: now,
        adjournment_closing_note: closingNote.trim(),
        updated_at: now,
      } as never);
      if (ok !== true) throw new Error("Meeting adjournment was not confirmed by SQL.");
      await Promise.all([
        meetingReg.refresh?.(),
        activeSessions.length > 0 ? liveSessionReg.refresh?.() : Promise.resolve(),
      ]);
      toast.success("Meeting adjourned — transitioned to Awaiting Minutes.");
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not adjourn the meeting.";
      setError(msg);
      toast.error(msg);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [sealAttendance, openAttendance, activeSessions, attendanceReg, liveSessionReg, meetingReg, recordId, closingNote, currentUser, onClose]);

  return (
    <AppModal
      open
      onClose={saving ? () => undefined : onClose}
      title="End Meeting & Adjourn"
      icon={<DoorClosed size={16} />}
      size="sm"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={saving}>Cancel</SecondaryButton>
          <PrimaryButton onClick={() => { void handleEnd(); }} loading={saving} disabled={saving}>
            Confirm Adjournment
          </PrimaryButton>
        </>
      }
    >
      <div className="mcm-stack">
        <p className="mcm-muted--md">
          Adjourn <strong>{meetingTitle || meetingId}</strong> and move it into post-meeting minutes preparation.
        </p>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "0.813rem" }}>
          <input type="checkbox" disabled={saving} checked={sealAttendance} onChange={e => setSealAttendance(e.target.checked)} />
          Seal open attendance check-outs ({openAttendance.length} open)
        </label>
        <Field label="Adjournment Closing Note">
          <Textarea disabled={saving} value={closingNote} onChange={e => setClosingNote(e.target.value)} placeholder="Optional closing remark or motion to adjourn" rows={2} />
        </Field>
        {error && <p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{error}</p>}
      </div>
    </AppModal>
  );
}

// ─── 23. Minutes Review & Approval (MT-35 / MT-36) ────────────────────────────

export function MinutesReviewModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const minutesReg = useMinutesRegistry();
  const reviewReg = useReviewRegistry();
  const { meetingId, meetingTitle } = meetingRef(meeting);
  const localMinutes = minutesReg.items.filter(m => m.meeting_id === meetingId);
  const activeMinutes = localMinutes[0];

  const [comment, setComment] = useState("");
  const [attestation, setAttestation] = useState(
    String(meeting.minutes_attestation_statement ?? "Confirmed as a true and accurate record of the proceedings."),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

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
    if (inFlight.current || !activeMinutes) return;

    let minutesPatch: Record<string, unknown>;
    let reviewDecisionLabel: string;
    let successMsg: string;

    try {
      if (decision === "revision") {
        const reason = validateMinutesRevisionRequest(currentStatus, comment);
        minutesPatch = {
          approval_status: "Revision Requested",
          revision_instructions: reason,
        };
        reviewDecisionLabel = "Revision Requested";
        successMsg = "Revision requested on minutes draft.";
      } else if (currentStatus === "Draft" || currentStatus === "Revision Requested") {
        minutesPatch = buildMinutesReviewSubmission(
          currentStatus,
          String(activeMinutes.version || "1.0"),
        );
        reviewDecisionLabel = "Submitted for Secretary Review";
        successMsg = "Minutes submitted for Secretary Review.";
      } else if (currentStatus === "Under Secretary Review" || currentStatus === "Under Chairperson Review") {
        minutesPatch = buildMinutesLifecycleTransition(currentStatus, "forward_review");
        reviewDecisionLabel = String(minutesPatch.approval_status);
        successMsg = `Minutes forwarded to ${minutesPatch.approval_status}.`;
      } else if (currentStatus === "Member Review") {
        minutesPatch = buildMinutesLifecycleTransition(currentStatus, "approve_minutes");
        reviewDecisionLabel = "Approved";
        successMsg = "Minutes approved.";
      } else if (currentStatus === "Approved") {
        minutesPatch = buildMinutesLifecycleTransition(currentStatus, "sign_minutes");
        reviewDecisionLabel = "Signed";
        successMsg = "Minutes signed off.";
      } else {
        throw new Error("Minutes are already finalized in this stage.");
      }
    } catch (validationErr) {
      const msg = validationErr instanceof Error ? validationErr.message : "Invalid minutes stage transition.";
      setError(msg);
      return;
    }

    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const now = new Date().toISOString();
      // Never send forged server-owned fields (approved_by/approved_at/signed_by/signed_at);
      // enforce_minutes_source_integrity stamps them authoritatively from auth.uid() and DB clock.
      const minOk = await minutesReg.update(activeMinutes.id, minutesPatch as never);
      if (minOk !== true) throw new Error("Minutes status transition was not confirmed by SQL.");

      const reviewId = `REV-${meetingId}-${Date.now()}`;
      const revOk = await reviewReg.add({
        id: reviewId,
        review_id: reviewId,
        entity_type: "minutes_review",
        meeting_id: meetingId,
        minutes_id: activeMinutes.minutes_id,
        reviewer: currentUser?.name || "Chairperson",
        decision: reviewDecisionLabel,
        comments: decision === "revision" ? comment.trim() : attestation.trim(),
        created_at: now,
      } as never);
      if (revOk !== true) throw new Error("Review audit record could not be saved to SQL.");

      await Promise.all([minutesReg.refresh?.(), reviewReg.refresh?.()]);
      toast.success(successMsg);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not complete minutes review action.";
      setError(msg);
      toast.error(msg);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [activeMinutes, currentStatus, comment, attestation, meetingId, currentUser, reviewReg, minutesReg, onClose]);

  return (
    <AppModal
      open
      onClose={saving ? () => undefined : onClose}
      title="Minutes Review & Approval"
      icon={<CheckCircle2 size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={saving}>Close</SecondaryButton>
          {activeMinutes && canRequestRevision && (
            <SecondaryButton onClick={() => { void handleDecision("revision"); }} disabled={saving}>
              Request Revision
            </SecondaryButton>
          )}
          {activeMinutes && advanceLabel && (
            <PrimaryButton onClick={() => { void handleDecision("advance"); }} loading={saving} disabled={saving}>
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
              <Textarea disabled={saving} value={attestation} onChange={e => setAttestation(e.target.value)} rows={2} />
            </Field>
            {canRequestRevision && (
              <Field label="Review / Revision Comments (min 10 chars to request revision)">
                <Textarea aria-label="Revision Comments" disabled={saving} value={comment} onChange={e => setComment(e.target.value)} placeholder="Enter review remarks or requested corrections" rows={3} />
              </Field>
            )}
          </>
        )}
        {error && <p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{error}</p>}
      </div>
    </AppModal>
  );
}

// ─── 24. Publish Minutes (MT-37) ──────────────────────────────────────────────

export function PublishMinutesModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const minutesReg = useMinutesRegistry();
  const deliveryReg = useDeliveryRegistry();
  const meetingReg = useMeetingRegistry();
  const { items: participants } = useParticipantRegistry();
  const { recordId, meetingId, meetingTitle } = meetingRef(meeting);
  const localMinutes = minutesReg.items.filter(m => m.meeting_id === meetingId);
  const activeMinutes = localMinutes[0];
  const localParticipants = participants.filter(p => p.meeting_id === meetingId);

  const [scope, setScope] = useState(
    String(meeting.minutes_distribution_scope ?? "All Meeting Participants"),
  );
  const [note, setNote] = useState(String(meeting.minutes_publish_note ?? ""));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const activeStatus = String(activeMinutes?.approval_status ?? "");
  const isDistributable =
    Boolean(activeMinutes) && ["Approved", "Signed", "Archived"].includes(activeStatus);

  const handlePublish = useCallback(async () => {
    if (inFlight.current) return;
    if (!activeMinutes || !isDistributable) {
      setError("Minutes must be Approved or Signed before publishing.");
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const now = new Date().toISOString();
      // Authoritative SQL trigger forbids generic "Published" or non-workflow content edits on bms.minutes.
      // Approved minutes advance cleanly to Signed; already Signed/Archived minutes remain immutable.
      if (activeStatus === "Approved") {
        const signPatch = buildMinutesLifecycleTransition("Approved", "sign_minutes");
        const minOk = await minutesReg.update(activeMinutes.id, signPatch as never);
        if (minOk !== true) throw new Error("Minutes sign-off transition was not confirmed by SQL.");
      }

      const delId = `DLV-MIN-${meetingId}-${Date.now()}`;
      const delOk = await deliveryReg.add({
        id: delId,
        delivery_id: delId,
        meeting_id: meetingId,
        meeting_title: meetingTitle,
        minutes_id: activeMinutes.minutes_id,
        delivery_type: "minutes_publication",
        audience: scope,
        recipient_count: localParticipants.length,
        sent_by: currentUser?.name || "Company Secretary",
        notes: note.trim(),
        created_at: now,
      } as never);
      if (delOk !== true) throw new Error("Minutes distribution log was not confirmed by SQL.");

      if (String(meeting.approval_status ?? "") === "Awaiting Minutes") {
        // Authoritative SQL trigger enforces min_approve (not mtg_start) for "Minutes Approved".
        const mtgOk = await meetingReg.update(recordId, { approval_status: "Minutes Approved", updated_at: now } as never);
        if (mtgOk !== true) throw new Error("Meeting status update was not confirmed by SQL.");
        await meetingReg.refresh?.();
      }
      await Promise.all([minutesReg.refresh?.(), deliveryReg.refresh?.()]);
      toast.success("Signed minutes published and distribution logged.");
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not publish minutes.";
      setError(msg);
      toast.error(msg);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [activeMinutes, activeStatus, isDistributable, minutesReg, scope, deliveryReg, meetingId, meetingTitle, localParticipants.length, currentUser, note, meeting.approval_status, meetingReg, recordId, onClose]);

  return (
    <AppModal
      open
      onClose={saving ? () => undefined : onClose}
      title="Publish Minutes"
      icon={<Send size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={saving}>Cancel</SecondaryButton>
          <PrimaryButton onClick={() => { void handlePublish(); }} loading={saving} disabled={saving || !isDistributable}>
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
            Ready to publish <strong>{activeMinutes.minutes_id}</strong> to <strong>{localParticipants.length}</strong> recorded participant{localParticipants.length !== 1 ? "s" : ""}.
          </div>
        )}
        <Field label="Distribution Audience">
          <Select
            disabled={saving}
            value={scope}
            onChange={e => setScope(e.target.value)}
            options={["All Meeting Participants", "Board & Committee Members Only", "Governance Leadership Only"]}
          />
        </Field>
        <Field label="Publication Cover Note">
          <Textarea disabled={saving} value={note} onChange={e => setNote(e.target.value)} placeholder="Optional distribution notice" rows={2} />
        </Field>
        {error && <p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{error}</p>}
      </div>
    </AppModal>
  );
}

// ─── 25. Action Follow-up (MT-38) ─────────────────────────────────────────────

export function ActionFollowUpModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const actionReg = useActionItemRegistry();
  const progressReg = useProgressUpdateRegistry();
  const { meetingId, meetingTitle } = meetingRef(meeting);
  const localActions = actionReg.items.filter(a => matchesSource(a.source_meeting, meetingId, meetingTitle));

  const [selectedActionId, setSelectedActionId] = useState(localActions[0]?.id ?? "");
  const [progressPct, setProgressPct] = useState("50");
  const [nextStatus, setNextStatus] = useState("In Progress");
  const [updateNote, setUpdateNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const handleLogUpdate = useCallback(async () => {
    if (inFlight.current) return;
    const target = localActions.find(a => a.id === selectedActionId);
    if (!target) { setError("Select an action item to update."); return; }
    if (!updateNote.trim()) { setError("Enter a progress follow-up note."); return; }
    const pct = Math.min(100, Math.max(0, Number(progressPct) || 0));

    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const now = new Date().toISOString();
      const updId = `PRG-${target.action_id || target.id}-${Date.now()}`;
      const prgOk = await progressReg.add({
        id: updId,
        update_id: updId,
        meeting_id: meetingId,
        action_id: target.action_id || target.id,
        updated_by: currentUser?.name || "Company Secretary",
        progress: `${pct}%`,
        status: nextStatus,
        notes: updateNote.trim(),
        created_at: now,
      } as never);
      if (prgOk !== true) throw new Error("Follow-up update could not be saved to SQL.");

      const actOk = await actionReg.update(target.id, {
        progress: `${pct}%`,
        implementation_status: nextStatus,
        action_status: nextStatus,
        completion_status: nextStatus,
        ...(nextStatus === "Completed" ? { completion_date: now.slice(0, 10) } : {}),
        updated_at: now,
      } as never);
      if (actOk !== true) throw new Error("Action item update was not confirmed by SQL.");
      await Promise.all([actionReg.refresh?.(), progressReg.refresh?.()]);
      toast.success(`Action follow-up saved (${nextStatus}, ${pct}%).`);
      setUpdateNote("");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not record action follow-up.";
      setError(msg);
      toast.error(msg);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [localActions, selectedActionId, updateNote, progressPct, progressReg, meetingId, currentUser, nextStatus, actionReg]);

  return (
    <AppModal
      open
      onClose={saving ? () => undefined : onClose}
      title="Action Follow-up"
      icon={<ListChecks size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={saving}>Close</SecondaryButton>
          {localActions.length > 0 && (
            <PrimaryButton onClick={() => { void handleLogUpdate(); }} loading={saving} disabled={saving}>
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
              <select
                className="entry-form__select"
                disabled={saving}
                value={selectedActionId}
                onChange={e => setSelectedActionId(e.target.value)}
              >
                {localActions.map(a => (
                  <option key={a.id} value={a.id}>
                    {a.action_title} — {a.assigned_to || a.action_owner || "Unassigned"} (Due {a.due_date || "TBD"})
                  </option>
                ))}
              </select>
            </Field>
            <div className="mcm-grid2">
              <Field label="Status">
                <Select disabled={saving} value={nextStatus} onChange={e => setNextStatus(e.target.value)} options={["Open", "In Progress", "Overdue", "Completed", "Deferred"]} />
              </Field>
              <Field label="Completion %">
                <Input aria-label="Completion Percent" type="number" min={0} max={100} disabled={saving} value={progressPct} onChange={e => setProgressPct(e.target.value)} />
              </Field>
            </div>
            <Field label="Follow-up Progress Note *">
              <Textarea aria-label="Follow-up Progress Note" disabled={saving} value={updateNote} onChange={e => setUpdateNote(e.target.value)} placeholder="Summarize status, deliverables, or escalation details" rows={2} />
            </Field>
            <UnifiedDataTable
              variant="compact"
              cols={[fc("action_title", "Action"), fc("progress", "Progress"), BADGE("status", "Status")]}
              rows={localActions.map(a => ({ id: a.id, action_title: a.action_title, progress: a.progress || "0%", status: String(a.implementation_status ?? a.action_status ?? "Open") }))}
              totalCount={localActions.length}
            />
          </>
        )}
        {error && <p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{error}</p>}
      </div>
    </AppModal>
  );
}

// ─── 26. Meeting Feedback (MT-39) ─────────────────────────────────────────────

export function MeetingFeedbackModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const reviewReg = useReviewRegistry();
  const { meetingId, meetingTitle } = meetingRef(meeting);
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
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const handleSubmit = useCallback(async () => {
    if (inFlight.current) return;
    if (!comments.trim()) { setError("Please enter feedback comments before submitting."); return; }
    const numRating = Math.min(5, Math.max(1, Number(rating) || 5));

    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const now = new Date().toISOString();
      const fbId = `FBK-${meetingId}-${Date.now()}`;
      const ok = await reviewReg.add({
        id: fbId,
        review_id: fbId,
        entity_type: "meeting_feedback",
        meeting_id: meetingId,
        meeting_title: meetingTitle,
        rating: numRating,
        anonymous: allowAnon ? anonymous : false,
        reviewer: allowAnon && anonymous ? "Anonymous Director" : (currentUser?.name || "Participant"),
        comments: comments.trim(),
        created_at: now,
      } as never);
      if (ok !== true) throw new Error("Meeting feedback could not be persisted to SQL.");
      await reviewReg.refresh?.();
      toast.success("Meeting effectiveness feedback recorded.");
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not submit meeting feedback.";
      setError(msg);
      toast.error(msg);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [comments, rating, meetingId, meetingTitle, allowAnon, anonymous, currentUser, reviewReg, onClose]);

  return (
    <AppModal
      open
      onClose={saving ? () => undefined : onClose}
      title="Meeting Effectiveness Feedback"
      icon={<MessageSquare size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={saving}>Close</SecondaryButton>
          <PrimaryButton onClick={() => { void handleSubmit(); }} loading={saving} disabled={saving}>
            Submit Feedback
          </PrimaryButton>
        </>
      }
    >
      <div className="mcm-stack">
        <div className="mcm-box">{promptText}</div>
        <div className="mcm-grid2">
          <Field label="Overall Effectiveness Rating (1–5)">
            <Select disabled={saving} value={rating} onChange={e => setRating(e.target.value)} options={["5", "4", "3", "2", "1"]} />
          </Field>
          {allowAnon && (
            <Field label="Privacy">
              <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8, fontSize: "0.813rem" }}>
                <input type="checkbox" disabled={saving} checked={anonymous} onChange={e => setAnonymous(e.target.checked)} />
                Submit anonymously
              </label>
            </Field>
          )}
        </div>
        <Field label="Feedback Comments *">
          <Textarea aria-label="Feedback Comments" disabled={saving} value={comments} onChange={e => setComments(e.target.value)} placeholder="Share observations on papers, agenda pacing, and governance effectiveness" rows={3} />
        </Field>
        {existingFeedback.length > 0 && (
          <div className="mcm-muted">Total feedback responses recorded: <strong>{existingFeedback.length}</strong></div>
        )}
        {error && <p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{error}</p>}
      </div>
    </AppModal>
  );
}

// ─── 27. Archive Meeting (MT-40) ──────────────────────────────────────────────

export function ArchiveMeetingModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const meetingReg = useMeetingRegistry();
  const minutesReg = useMinutesRegistry();
  const auditReg = useAuditEventRegistry();
  const { recordId, meetingId, meetingTitle } = meetingRef(meeting);

  const localMinutes = minutesReg.items.filter(m => m.meeting_id === meetingId);
  const signedMinutes = localMinutes.filter(m => String(m.approval_status ?? "") === "Signed");
  const hasFinalMinutes = localMinutes.some(m =>
    ["Signed", "Archived"].includes(String(m.approval_status ?? "")),
  );
  const requireApprovedMinutes = meeting.archive_require_approved_minutes !== false;
  const retentionYears = Number(meeting.archive_retention_years) || 7;

  const [legalHoldNote, setLegalHoldNote] = useState(String(meeting.archive_legal_hold_note ?? ""));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const canArchive = !requireApprovedMinutes || hasFinalMinutes || String(meeting.approval_status ?? "") === "Cancelled";

  const handleArchive = useCallback(async () => {
    if (inFlight.current) return;
    if (!canArchive) {
      setError("Signed or archived minutes are required before sealing this meeting into archive.");
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const now = new Date().toISOString();
      for (const m of signedMinutes) {
        const archivePatch = buildMinutesLifecycleTransition("Signed", "archive_minutes");
        const minOk = await minutesReg.update(m.id, archivePatch as never);
        if (minOk !== true) throw new Error(`Minutes ${m.minutes_id} archival was not confirmed by SQL.`);
      }
      const mtgOk = await meetingReg.update(recordId, {
        approval_status: "Archived",
        archived_at: now,
        archive_retention_years: retentionYears,
        archive_legal_hold_note: legalHoldNote.trim(),
        updated_at: now,
      } as never);
      if (mtgOk !== true) throw new Error("Meeting archival was not confirmed by SQL.");

      const auditId = `AUD-ARC-${meetingId}-${Date.now()}`;
      const audOk = await auditReg.add({
        id: auditId,
        event_id: auditId,
        meeting_id: meetingId,
        timestamp: now,
        actor: currentUser?.name || "Company Secretary",
        action: "Archive Meeting",
        entity_type: "Meeting",
        details: `Sealed meeting package into ${retentionYears}-year retention archive.${legalHoldNote.trim() ? ` Note: ${legalHoldNote.trim()}` : ""}`,
      } as never);
      if (audOk !== true) throw new Error("Archive audit record was not confirmed by SQL.");
      await Promise.all([
        meetingReg.refresh?.(),
        auditReg.refresh?.(),
        signedMinutes.length > 0 ? minutesReg.refresh?.() : Promise.resolve(),
      ]);
      toast.success(`Meeting archived (${retentionYears}-year retention policy).`);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not archive meeting.";
      setError(msg);
      toast.error(msg);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [canArchive, signedMinutes, minutesReg, meetingReg, recordId, retentionYears, legalHoldNote, auditReg, meetingId, currentUser, onClose]);

  return (
    <AppModal
      open
      onClose={saving ? () => undefined : onClose}
      title="Archive Meeting Package"
      icon={<Archive size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={saving}>Cancel</SecondaryButton>
          <PrimaryButton onClick={() => { void handleArchive(); }} loading={saving} disabled={saving || !canArchive}>
            Seal & Archive Meeting
          </PrimaryButton>
        </>
      }
    >
      <div className="mcm-stack">
        <div className="mcm-box">
          Archiving <strong>{meetingTitle || meetingId}</strong> under a <strong>{retentionYears}-year</strong> statutory retention policy.
        </div>
        {!canArchive ? (
          <div className="mcm-alert mcm-alert--err">
            <XCircle size={16} /> Policy requires Approved or Published minutes before archiving this meeting.
          </div>
        ) : (
          <div className="mcm-alert mcm-alert--ok">
            <CheckCircle2 size={16} /> Archival prerequisites satisfied. Minutes, attendance, and resolutions will be sealed.
          </div>
        )}
        <Field label="Retention / Legal Hold Note">
          <Textarea disabled={saving} value={legalHoldNote} onChange={e => setLegalHoldNote(e.target.value)} placeholder="Optional compliance or legal hold reference" rows={2} />
        </Field>
        {error && <p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{error}</p>}
      </div>
    </AppModal>
  );
}

// ─── Dispatcher ────────────────────────────────────────────────────────────────

const MODAL_MAP: Record<string, React.ComponentType<{ meeting: TableRow; onClose: () => void }>> = {
  manage_participants: ManageParticipantsModal,
  send_invitations: SendInvitationsModal,
  manage_rsvp: ManageRSVPModal,
  confirm_participants: ConfirmParticipantsModal,
  add_external_invitee: AddExternalInviteeModal,
  assign_alternate: AssignAlternateModal,
  add_conflict_declaration: AddConflictDeclarationModal,
  create_availability_poll: CreateAvailabilityPollModal,
  review_quorum: ReviewQuorumModal,
  resolve_readiness: ResolveReadinessModal,
  add_document: AddDocumentModal,
  create_board_pack: CreateBoardPackModal,
  publish_board_pack: PublishBoardPackModal,
  upload_new_version: UploadNewVersionModal,
  track_acknowledgements: DocumentAcknowledgementsModal,
  send_reminders: MeetingRemindersModal,
  view_decisions: ViewDecisionsModal,
  view_resolutions: ViewResolutionsModal,
  view_actions: ViewActionsModal,
  prepare_minutes: PrepareMinutesModal,
  record_attendance: RecordAttendanceModal,
  verify_quorum: VerifyQuorumModal,
  assign_action_item: AssignActionItemModal,
  end_meeting: EndMeetingModal,
  review_minutes: MinutesReviewModal,
  publish_minutes: PublishMinutesModal,
  action_followup: ActionFollowUpModal,
  meeting_feedback: MeetingFeedbackModal,
  archive_meeting: ArchiveMeetingModal,
};

export function MeetingContextualModals({ meeting, actionId, onClose, onMeetingUpdate }: {
  meeting: TableRow | null;
  actionId: string | null;
  onClose: () => void;
  onMeetingUpdate: (id: string, values: Record<string, unknown>) => Promise<Record<string, unknown>>;
}) {
  if (!meeting || !actionId) return null;
  if (actionId === "reschedule_meeting") {
    return <RescheduleMeetingModal meeting={meeting} onClose={onClose} onUpdate={onMeetingUpdate} />;
  }
  const Modal = MODAL_MAP[actionId];
  return Modal ? <Modal meeting={meeting} onClose={onClose} /> : null;
}
