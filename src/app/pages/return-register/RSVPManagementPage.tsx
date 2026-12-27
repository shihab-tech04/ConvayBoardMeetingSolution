import React, { useState, useRef } from "react";
import { Send, RefreshCw, UserCheck, UserX, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { GenPage } from "../../components/pages/GeneratedTablePage";
import type { PageCfg, KpiDef, TableRow } from "../modulePageUtils";
import { fc, BADGE, BASE_FILTERS } from "../modulePageUtils";
import { ROW_VIEW, EDIT } from "../../data/modulePageConfigs";
import { RSVP_DRAWER_COLS } from "../boardMeetingDrawerSchemas";
import {
  useRSVPRegistry,
  useMeetingRegistry,
  useParticipantRegistry,
} from "../../data/boardMeetingData";
import { preMeetingRpcService } from "../../services/meetings/preMeetingRpcService";
import { assignAlternateAtomic } from "../../services/meetings/meetingLifecycleService";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { RSVP_FORM_FIELDS } from "../boardMeetingFormFields";
import { patchFormOptions } from "../../utils/patchFormOptions";
import { meetingRegisterSourceState } from "./meetingRegisterReadiness";
import { entityWorkspace } from "../../hooks/entityRecordScope";
import { isRSVPParticipantActor } from "./rsvpIdentity";
import { AppModal } from "../../components/modals/AppModal";
import { PrimaryButton } from "../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../components/buttons/SecondaryButton";

type ActionModalState = {
  action: "record_response" | "approve_leave" | "assign_alternate";
  row: TableRow;
} | null;

export function RSVPManagementPage() {
  const currentUser = useCurrentUser();
  const rsvpReg = useRSVPRegistry();
  const { items: rsvpRecords } = rsvpReg;
  const meetingReg = useMeetingRegistry();
  const participantReg = useParticipantRegistry();
  const sources = [rsvpReg, meetingReg, participantReg];
  const { dataLoading, dataError } = meetingRegisterSourceState(sources);
  const retrySources = async () => { await Promise.all(sources.map(source => source.refresh?.())); };

  const [actionModal, setActionModal] = useState<ActionModalState>(null);
  const [responseChoice, setResponseChoice] = useState("Accepted");
  const [reasonInput, setReasonInput] = useState("");
  const [alternateInput, setAlternateInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState("");
  const inFlight = useRef(false);
  const alternateRequestId = useRef<string | null>(null);

  const dynamicFields = patchFormOptions(RSVP_FORM_FIELDS, {
    meeting_id:       meetingReg.items.map(m => m.meeting_id),
    meeting_title:    meetingReg.items.map(m => m.meeting_id + " — " + m.meeting_title),
    participant_id:   participantReg.items.map(p => p.participant_id),
    participant_name: participantReg.items.map(p => p.participant_name ?? p.name),
  });

  const resolveMeetingRpcScope = (meetingId: string, rsvpId: string) => {
    const rsvp = rsvpReg.items.find(item => item.id === rsvpId);
    const tenantId = entityWorkspace(rsvp);
    if (tenantId === undefined) throw new Error("The RSVP company scope is unavailable. Refresh and retry.");
    const matches = meetingReg.items.filter(item =>
      String(item.meeting_id ?? "") === meetingId && entityWorkspace(item) === tenantId,
    );
    if (matches.length !== 1) throw new Error("The meeting is missing or ambiguous in this company. Refresh and retry.");
    const recordId = String(matches[0].id ?? "").trim();
    if (!recordId) throw new Error("The meeting record ID is unavailable. Refresh and retry.");
    return { recordId, tenantId };
  };

  const resolveAssignedUserId = (meetingId: string, participantId: string, tenantId: string | null) => {
    const participant = participantReg.items.find(item =>
      String(item.meeting_id ?? "") === meetingId &&
      String(item.participant_id ?? "") === participantId &&
      entityWorkspace(item) === tenantId,
    );
    const userId = typeof participant?.user_id === "string" ? participant.user_id.trim() : "";
    if (!userId) throw new Error("This participant has no verified account linked to the meeting roster.");
    return userId;
  };

  const handleCustomAction = async (actionId: string, row: TableRow) => {
    const meetingId = String(row.meeting_id ?? "");
    const participantId = String(row.participant_id ?? "");
    const participantName = String(row.participant_name ?? "");
    if (actionId === "send_invitation" || actionId === "resend_invitation") {
      if (inFlight.current) return;
      inFlight.current = true;
      try {
        const scope = resolveMeetingRpcScope(meetingId, String(row.id ?? ""));
        const userId = resolveAssignedUserId(meetingId, participantId, scope.tenantId);
        if (actionId === "send_invitation") {
          const roster = await preMeetingRpcService.readRoster(scope);
          if (roster.status !== "ok") throw new Error(roster.reason);
          if (roster.data.revision === null) throw new Error("The meeting revision is unavailable. Refresh and retry.");
          const queued = await preMeetingRpcService.managePreMeeting({
            action: "queue",
            ...scope,
            requestId: crypto.randomUUID(),
            payload: { meeting_revision: roster.data.revision, user_ids: [userId] },
          });
          if (queued.status !== "ok") throw new Error(queued.reason);
          const deliveryReady = queued.data.raw.provider_configured === true;
          toast.success(deliveryReady
            ? "Invitation queued for " + participantName + "."
            : "Invitation queued for " + participantName + ". Delivery provider is not configured.");
        } else {
          const listed = await preMeetingRpcService.managePreMeeting({
            action: "read_invitations",
            ...scope,
            payload: {},
          });
          if (listed.status !== "ok") throw new Error(listed.reason);
          const items = Array.isArray(listed.data.raw.items) ? listed.data.raw.items : [];
          const invitation = items.find(item => String(item.user_id ?? "") === userId);
          if (!invitation) throw new Error("No current invitation record exists. Queue an invitation first.");
          if (String(invitation.state ?? "") !== "failed") {
            throw new Error("Only a definitively failed invitation can be retried. No changes were made.");
          }
          const meetingRevision = Number(listed.data.raw.meeting_revision);
          const invitationRevision = Number(invitation.revision);
          if (!Number.isSafeInteger(meetingRevision) || meetingRevision < 1 ||
              !Number.isSafeInteger(invitationRevision) || invitationRevision < 1 ||
              typeof invitation.id !== "string") {
            throw new Error("The invitation revision is unavailable. Refresh before retrying.");
          }
          const retried = await preMeetingRpcService.managePreMeeting({
            action: "retry",
            ...scope,
            requestId: crypto.randomUUID(),
            payload: {
              meeting_revision: meetingRevision,
              outbox_id: invitation.id,
              revision: invitationRevision,
            },
          });
          if (retried.status !== "ok") throw new Error(retried.reason);
          toast.success("Failed invitation re-queued for " + participantName + ".");
        }
        await Promise.allSettled([rsvpReg.refresh?.(), participantReg.refresh?.()]);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Could not update the invitation queue.");
      } finally {
        inFlight.current = false;
      }
      return;
    }

    if (actionId === "record_response") {
      const existingResponse = String(row.response ?? "");
      setResponseChoice(["Accepted", "Declined", "Tentative"].includes(existingResponse) ? existingResponse : "Accepted");
      setReasonInput(String(row.decline_reason && row.decline_reason !== "—" ? row.decline_reason : ""));
      setAlternateInput(String(row.proxy_nominee && row.proxy_nominee !== "—" ? row.proxy_nominee : ""));
      setModalError("");
      alternateRequestId.current = null;
      setActionModal({ action: "record_response", row });
      return;
    }
    if (actionId === "approve_leave") {
      setReasonInput(String(row.decline_reason && row.decline_reason !== "—" ? row.decline_reason : ""));
      setModalError("");
      alternateRequestId.current = null;
      setActionModal({ action: "approve_leave", row });
      return;
    }
    if (actionId === "assign_alternate") {
      setAlternateInput(String(row.proxy_nominee && row.proxy_nominee !== "—" ? row.proxy_nominee : ""));
      setModalError("");
      alternateRequestId.current = null;
      setActionModal({ action: "assign_alternate", row });
    }
  };

  const handleConfirmActionModal = async () => {
    if (!actionModal || inFlight.current) return;
    const { action, row } = actionModal;
    const rsvpId = String(row.id ?? "");
    const meetingId = String(row.meeting_id ?? "");
    const participantName = String(row.participant_name ?? "");

    if (action === "approve_leave") {
      const message = "Leave approval requires an approved server workflow. No data was changed.";
      setModalError(message);
      toast.error(message);
      return;
    }
    if (action === "assign_alternate") {
      if (!alternateInput.trim()) {
        const message = "Enter the exact name or email of an active meeting-company member.";
        setModalError(message);
        toast.error(message);
        return;
      }
      inFlight.current = true;
      setSaving(true);
      setModalError("");
      try {
        const scope = resolveMeetingRpcScope(meetingId, rsvpId);
        const participantMatches = participantReg.items.filter(item =>
          String(item.meeting_id ?? "") === meetingId &&
          String(item.participant_id ?? "") === String(row.participant_id ?? "") &&
          entityWorkspace(item) === scope.tenantId,
        );
        if (participantMatches.length !== 1) {
          throw new Error("The original participant is missing or ambiguous. Refresh and retry.");
        }
        const original = participantMatches[0];
        const requestId = alternateRequestId.current ?? crypto.randomUUID();
        alternateRequestId.current = requestId;
        await assignAlternateAtomic({
          tenantId: scope.tenantId,
          meetingId,
          meetingTitle: String(row.meeting_title ?? ""),
          requestId: crypto.randomUUID(),
          originalParticipant: {
            participant_id: String(original.participant_id ?? ""),
            name: String(original.participant_name ?? original.name ?? participantName),
            organization: String(original.organization ?? ""),
          },
          alternateName: alternateInput,
          matchingRsvpId: rsvpId,
        });
        await retrySources();
        toast.success("Identity-bound alternate assigned for " + participantName + ".");
        alternateRequestId.current = null;
        setActionModal(null);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Could not assign alternate.";
        setModalError(message);
        toast.error(message);
      } finally {
        inFlight.current = false;
        setSaving(false);
      }
      return;
    }
    if (responseChoice === "Pending") {
      setModalError("Pending is the initial RSVP state. Choose Accepted, Declined or Tentative.");
      return;
    }
    if (alternateInput.trim()) {
      setModalError("A proxy or alternate cannot be saved as free text. No data was changed.");
      return;
    }
    if (responseChoice === "Declined" && !reasonInput.trim()) {
      setModalError("Enter a reason for declining.");
      return;
    }

    inFlight.current = true;
    setSaving(true);
    setModalError("");
    try {
      const scope = resolveMeetingRpcScope(meetingId, String(row.id ?? ""));
      const ownRsvp = await preMeetingRpcService.managePreMeeting({
        action: "read_my_rsvp",
        ...scope,
        payload: {},
      });
      if (ownRsvp.status !== "ok") throw new Error(ownRsvp.reason);
      if (String(ownRsvp.data.raw.rsvp_id ?? "") !== rsvpId) {
        throw new Error("This RSVP belongs to another invitee. You can only respond to your own invitation.");
      }
      if (!isRSVPParticipantActor(currentUser.id, ownRsvp.data.raw.user_id)) {
        throw new Error("You can only respond to your own invitation.");
      }
      const meetingRevision = Number(ownRsvp.data.raw.meeting_revision);
      const rsvpRevision = Number(ownRsvp.data.raw.rsvp_revision);
      if (!Number.isSafeInteger(meetingRevision) || meetingRevision < 1 ||
          !Number.isSafeInteger(rsvpRevision) || rsvpRevision < 1) {
        throw new Error("The RSVP revision is unavailable. Refresh before responding.");
      }
      const saved = await preMeetingRpcService.managePreMeeting({
        action: "respond",
        ...scope,
        requestId: crypto.randomUUID(),
        payload: {
          meeting_revision: meetingRevision,
          rsvp_revision: rsvpRevision,
          response: responseChoice,
          decline_reason: responseChoice === "Declined" ? reasonInput.trim() : "",
        },
      });
      if (saved.status !== "ok") throw new Error(saved.reason);
      await Promise.allSettled([rsvpReg.refresh?.(), participantReg.refresh?.()]);
      toast.success("Response updated to " + responseChoice + " for " + participantName + ".");
      setActionModal(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not save RSVP update.";
      setModalError(msg);
      toast.error(msg);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  const rows: TableRow[] = rsvpRecords.map(r => ({
    ...r,
    id:              r.id,
    proxy_nominee:   r.proxy_nominee || "—",
    decline_reason:  r.decline_reason || "—",
    approval_status: r.response,
  }));

  const kpis: KpiDef[] = [
    { label: "Total Invitations", value: String(rsvpRecords.length),                                                  tone: "primary" },
    { label: "Accepted",          value: String(rsvpRecords.filter(r => r.response === "Accepted").length),           tone: "success" },
    { label: "Pending",           value: String(rsvpRecords.filter(r => r.response === "Pending").length),            tone: "warning" },
    { label: "Declined",          value: String(rsvpRecords.filter(r => r.response === "Declined").length),           tone: "error"   },
    { label: "Tentative",         value: String(rsvpRecords.filter(r => r.response === "Tentative").length),          tone: "neutral" },
  ];

  const cfg: PageCfg = {
    title: "RSVP & Invitations",
    desc:  "Track participant invitation status, RSVP responses, and manage proxies and leave approvals.",
    cols: [
      fc("meeting_title",   "Meeting",            { headerKey: "headers.meetingTitle" }),
      fc("participant_name","Participant",         { headerKey: "headers.submittedBy" }),
      fc("response",        "Response",           { headerKey: "headers.type" }),
      fc("response_date",   "Response Date",      { headerKey: "headers.date" }),
      BADGE("approval_status", "Status"),
    ],
    mobileCardMapping: {
      primary:    "participant_name",
      identifier: "rsvp_id",
      meta:       ["meeting_title", "response_date"],
      status:     "approval_status",
      date:       "created_at",
    },
    filters:       BASE_FILTERS,
    actions:       ROW_VIEW,
    drawerTitle: "Invitation Details",
    drawerCols: RSVP_DRAWER_COLS,
    drawerActions: [
      ...EDIT,
      { id: "send_invitation",    label: "Send Invitation",    icon: Send,        color: "#3b82f6" },
      { id: "resend_invitation",  label: "Resend Invitation",  icon: RefreshCw,   color: "#8b5cf6" },
      { id: "record_response",    label: "Record Response",    icon: UserCheck,   color: "#22c55e" },
      { id: "approve_leave",      label: "Approve Leave",      icon: UserX,       color: "#f59e0b" },
      { id: "assign_alternate",   label: "Assign Alternate",   icon: UserPlus,    color: "#6b7280" },
    ],
    onCustomAction: (actionId, row) => { void handleCustomAction(actionId, row); },
    rows,
    dataLoading,
    dataError,
    onDataRetry: retrySources,
    kpis: dataLoading || dataError ? [] : kpis,
    entryBtn:      "Record RSVP",
    formFields:    dynamicFields,
    onRowCreate: () => {
      throw new Error("RSVP responses are created from the canonical meeting roster. Invitees must respond to their own invitation.");
    },
    onRowUpdate: async () => {
      throw new Error("RSVP changes require the revisioned invitee response workflow. No data was changed.");
    },
  };

  return (
    <>
      <GenPage cfg={cfg} />
      {actionModal && (
        <AppModal
          open
          onClose={saving ? () => undefined : () => { alternateRequestId.current = null; setActionModal(null); }}
          title={
            actionModal.action === "record_response"
              ? "Record RSVP Response"
              : actionModal.action === "approve_leave"
                ? "Approve Leave of Absence"
                : "Assign Alternate / Proxy"
          }
          size="sm"
          footer={
            <>
              <SecondaryButton disabled={saving} onClick={() => { alternateRequestId.current = null; setActionModal(null); }}>Cancel</SecondaryButton>
              <PrimaryButton loading={saving} disabled={saving} onClick={() => { void handleConfirmActionModal(); }}>
                Save
              </PrimaryButton>
            </>
          }
        >
          <div className="mcm-stack">
            <p className="mcm-muted--md">
              Participant: <strong>{String(actionModal.row.participant_name ?? "")}</strong>
            </p>
            {actionModal.action === "record_response" && (
              <div className="entry-form__field">
                <label className="entry-form__label" htmlFor="rsvp-action-response">Response</label>
                <select
                  id="rsvp-action-response"
                  className="entry-form__select"
                  disabled={saving}
                  value={responseChoice}
                  onChange={e => setResponseChoice(e.target.value)}
                >
                  <option value="Accepted">Accepted</option>
                  <option value="Declined">Declined</option>
                  <option value="Tentative">Tentative</option>
                </select>
              </div>
            )}
            {(actionModal.action === "approve_leave" || (actionModal.action === "record_response" && responseChoice === "Declined")) && (
              <div className="entry-form__field">
                <label className="entry-form__label" htmlFor="rsvp-action-reason">
                  {actionModal.action === "approve_leave" ? "Approved Leave Reason *" : "Reason for Declining"}
                </label>
                <textarea
                  id="rsvp-action-reason"
                  className="entry-form__textarea"
                  rows={2}
                  disabled={saving}
                  value={reasonInput}
                  onChange={e => setReasonInput(e.target.value)}
                  placeholder="Enter reason"
                />
              </div>
            )}
            {(actionModal.action === "assign_alternate" || actionModal.action === "record_response") && (
              <div className="entry-form__field">
                <label className="entry-form__label" htmlFor="rsvp-action-alternate">
                  {actionModal.action === "assign_alternate" ? "Active Company Member Name or Email *" : "Proxy / Alternate Nominee (optional)"}
                </label>
                <input
                  id="rsvp-action-alternate"
                  className="entry-form__input"
                  disabled={saving}
                  value={alternateInput}
                  onChange={e => setAlternateInput(e.target.value)}
                  placeholder="Exact active member name or email"
                />
              </div>
            )}
            {modalError && <p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>{modalError}</p>}
          </div>
        </AppModal>
      )}
    </>
  );
}
