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
  useMeetingParticipantLinkRegistry,
  useDeliveryRegistry,
  generateId,
} from "../../data/boardMeetingData";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { RSVP_FORM_FIELDS } from "../boardMeetingFormFields";
import { patchFormOptions } from "../../utils/patchFormOptions";
import { meetingRegisterSourceState } from "./meetingRegisterReadiness";
import { resolveRSVPIdentity } from "./rsvpIdentity";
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
  const { items: rsvpRecords, add: addRSVP, update: updateRSVP } = rsvpReg;
  const meetingReg = useMeetingRegistry();
  const participantReg = useParticipantRegistry();
  const linkReg = useMeetingParticipantLinkRegistry();
  const deliveryReg = useDeliveryRegistry();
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

  const dynamicFields = patchFormOptions(RSVP_FORM_FIELDS, {
    meeting_id:       meetingReg.items.map(m => m.meeting_id),
    meeting_title:    meetingReg.items.map(m => m.meeting_id + " — " + m.meeting_title),
    participant_id:   participantReg.items.map(p => p.participant_id),
    participant_name: participantReg.items.map(p => p.participant_name ?? p.name),
  });

  const syncParticipantAndLink = async (
    meetingId: string,
    participantId: string,
    participantName: string,
    nextStatus: string,
    extraParticipantPatch: Record<string, unknown> = {},
  ) => {
    const match = participantReg.items.find(
      p => p.meeting_id === meetingId && (p.participant_id === participantId || p.name === participantName),
    );
    if (match) {
      await participantReg.update(match.id, { rsvp_status: nextStatus, ...extraParticipantPatch } as never);
      const link = linkReg.items.find(
        l => l.meeting_id === meetingId && match.user_id && l.user_id === match.user_id,
      );
      if (link) {
        await linkReg.update(link.id, {
          invitation_status: nextStatus === "Pending" ? "sent" : "responded",
        } as never);
      }
    }
  };

  const handleCustomAction = async (actionId: string, row: TableRow) => {
    const meetingId = String(row.meeting_id ?? "");
    const participantId = String(row.participant_id ?? "");
    const participantName = String(row.participant_name ?? "");
    if (actionId === "send_invitation" || actionId === "resend_invitation") {
      if (inFlight.current) return;
      inFlight.current = true;
      try {
        const dId = generateId("DLV", deliveryReg.items.map(d => String(d.delivery_id ?? d.id)));
        const ok = await deliveryReg.add({
          id: dId,
          delivery_id: dId,
          delivery_type: actionId,
          meeting_id: meetingId,
          meeting_title: String(row.meeting_title ?? ""),
          participant_id: participantId,
          participant_name: participantName,
          channel: "In-App + Calendar Queue",
          recipient_count: "1",
          delivery_status: "Queued",
          created_by: currentUser?.name || "Meeting Secretary",
          created_at: new Date().toISOString(),
        } as never);
        if (ok !== true) throw new Error("Invitation dispatch was not saved to SQL.");

        const match = participantReg.items.find(
          p => p.meeting_id === meetingId && (p.participant_id === participantId || p.name === participantName),
        );
        if (match?.user_id) {
          const link = linkReg.items.find(l => l.meeting_id === meetingId && l.user_id === match.user_id);
          if (link && link.invitation_status !== "responded") {
            await linkReg.update(link.id, { invitation_status: "sent" } as never);
          }
        }
        await Promise.all([deliveryReg.refresh?.(), linkReg.refresh?.()]);
        toast.success(actionId === "resend_invitation" ? `Invitation re-queued for ${participantName}.` : `Invitation queued for ${participantName}.`);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Could not send invitation.");
      } finally {
        inFlight.current = false;
      }
      return;
    }

    if (actionId === "record_response") {
      setResponseChoice(String(row.response ?? "Accepted") || "Accepted");
      setReasonInput(String(row.decline_reason && row.decline_reason !== "—" ? row.decline_reason : ""));
      setAlternateInput(String(row.proxy_nominee && row.proxy_nominee !== "—" ? row.proxy_nominee : ""));
      setModalError("");
      setActionModal({ action: "record_response", row });
      return;
    }
    if (actionId === "approve_leave") {
      setReasonInput(String(row.decline_reason && row.decline_reason !== "—" ? row.decline_reason : ""));
      setModalError("");
      setActionModal({ action: "approve_leave", row });
      return;
    }
    if (actionId === "assign_alternate") {
      setAlternateInput(String(row.proxy_nominee && row.proxy_nominee !== "—" ? row.proxy_nominee : ""));
      setModalError("");
      setActionModal({ action: "assign_alternate", row });
    }
  };

  const handleConfirmActionModal = async () => {
    if (!actionModal || inFlight.current) return;
    const { action, row } = actionModal;
    const rsvpId = String(row.id ?? "");
    const meetingId = String(row.meeting_id ?? "");
    const meetingTitle = String(row.meeting_title ?? "");
    const participantId = String(row.participant_id ?? "");
    const participantName = String(row.participant_name ?? "");
    const today = new Date().toISOString().slice(0, 10);

    if (action === "approve_leave" && !reasonInput.trim()) {
      setModalError("Enter an approved leave reason.");
      return;
    }
    if (action === "assign_alternate" && !alternateInput.trim()) {
      setModalError("Alternate nominee name is required.");
      return;
    }

    inFlight.current = true;
    setSaving(true);
    setModalError("");
    try {
      if (action === "record_response") {
        const ok = await updateRSVP(rsvpId, {
          response: responseChoice,
          response_date: responseChoice === "Pending" ? "" : today,
          decline_reason: responseChoice === "Declined" ? reasonInput.trim() : "",
          proxy_nominee: alternateInput.trim(),
        } as never);
        if (ok !== true) throw new Error("RSVP response update was not confirmed by SQL.");
        await syncParticipantAndLink(meetingId, participantId, participantName, responseChoice);
        toast.success(`Response updated to ${responseChoice} for ${participantName}.`);
      } else if (action === "approve_leave") {
        const ok = await updateRSVP(rsvpId, {
          response: "Declined",
          response_date: today,
          decline_reason: `Approved Leave: ${reasonInput.trim()}`,
          notes: `Leave approved by ${currentUser?.name || "Chairperson"}`,
        } as never);
        if (ok !== true) throw new Error("Leave approval was not confirmed by SQL.");
        await syncParticipantAndLink(meetingId, participantId, participantName, "Declined");
        toast.success(`Leave approved for ${participantName}.`);
      } else if (action === "assign_alternate") {
        const altName = alternateInput.trim();
        const ok = await updateRSVP(rsvpId, {
          response: "Accepted",
          response_date: today,
          proxy_nominee: altName,
          notes: `Alternate assigned: ${altName}`,
        } as never);
        if (ok !== true) throw new Error("Alternate assignment was not confirmed by SQL.");

        const altId = generateId("ALT", participantReg.items.map(p => p.participant_id));
        const altAdded = await participantReg.add({
          id: altId,
          participant_id: altId,
          meeting_id: meetingId,
          meeting_title: meetingTitle,
          name: altName,
          designation: "Alternate",
          organization: "",
          role: "Delegate",
          attendance_requirement: "Mandatory",
          email: "",
          phone: "",
          rsvp_status: "Accepted",
          attendance_status: "Not Yet",
          joined_at: "",
          left_at: "",
          proxy_for: participantName,
          conflict_declared: "No",
          created_at: new Date().toISOString(),
        } as never);
        if (altAdded !== true) throw new Error("Alternate participant record could not be created.");
        await syncParticipantAndLink(meetingId, participantId, participantName, "Accepted", { proxy_for: altName });
        toast.success(`Alternate ${altName} assigned for ${participantName}.`);
      }
      await Promise.all([rsvpReg.refresh?.(), participantReg.refresh?.(), linkReg.refresh?.()]);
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
    onRowCreate: (values) => {
      if (dataLoading || dataError) throw new Error("Meeting and participant data is unavailable. Retry loading before recording an RSVP.");
      const identity = resolveRSVPIdentity(values, meetingReg.items, participantReg.items);
      const rsvpId = generateId("RSV", rsvpRecords.map(r => r.rsvp_id));
      return addRSVP({
        id: rsvpId, rsvp_id: rsvpId,
        ...identity,
        decline_reason:   String(values.decline_reason   ?? ""),
        proxy_nominee:    String(values.proxy_nominee    ?? ""),
        notes:            String(values.notes            ?? ""),
        created_at:       new Date().toISOString(),
      });
    },
    onRowUpdate: async (id, values) => {
      if (dataLoading || dataError) throw new Error("Meeting and participant data is unavailable. Retry loading before updating an RSVP.");
      const existing = rsvpRecords.find(r => r.id === id);
      const merged = {
        meeting_id: String(values.meeting_id ?? existing?.meeting_id ?? ""),
        participant_name: String(values.participant_name ?? existing?.participant_name ?? ""),
        response: String(values.response ?? existing?.response ?? "Pending"),
        response_date: String(values.response_date ?? existing?.response_date ?? new Date().toISOString().slice(0, 10)),
      };
      const identity = resolveRSVPIdentity(merged, meetingReg.items, participantReg.items);
      const ok = await updateRSVP(id, {
        ...identity,
        decline_reason: String(values.decline_reason ?? existing?.decline_reason ?? ""),
        proxy_nominee: String(values.proxy_nominee ?? existing?.proxy_nominee ?? ""),
        notes: String(values.notes ?? existing?.notes ?? ""),
      } as never);
      if (ok !== true) throw new Error("RSVP update was not confirmed by SQL.");
      await syncParticipantAndLink(identity.meeting_id, identity.participant_id, identity.participant_name, identity.response);
      return true;
    },
  };

  return (
    <>
      <GenPage cfg={cfg} />
      {actionModal && (
        <AppModal
          open
          onClose={saving ? () => undefined : () => setActionModal(null)}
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
              <SecondaryButton disabled={saving} onClick={() => setActionModal(null)}>Cancel</SecondaryButton>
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
                  <option value="Pending">Pending</option>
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
                  {actionModal.action === "assign_alternate" ? "Alternate Nominee Name *" : "Proxy / Alternate Nominee (optional)"}
                </label>
                <input
                  id="rsvp-action-alternate"
                  className="entry-form__input"
                  disabled={saving}
                  value={alternateInput}
                  onChange={e => setAlternateInput(e.target.value)}
                  placeholder="Full name of alternate"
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
