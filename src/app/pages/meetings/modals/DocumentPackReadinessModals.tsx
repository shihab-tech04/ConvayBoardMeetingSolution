import React, { useState, useCallback, useEffect } from "react";
import {
  BarChart2, ListChecks, FileText, Package, Upload, UploadCloud,
  CheckCircle2, XCircle, AlertTriangle, FileCheck2, Bell, Clock,
} from "lucide-react";
import { toast } from "sonner";
import { AppModal } from "../../../components/modals/AppModal";
import { PrimaryButton } from "../../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../../components/buttons/SecondaryButton";
import { UnifiedDataTable } from "../../../components/tables";
import { fc } from "../../modulePageUtils";
import type { TableRow } from "../../modulePageUtils";
import { readDocumentReadiness, materialStatusLabel } from "../../return-register/documentReadiness";
import { confirmDocumentAcknowledgement, isCurrentVersionAcknowledged } from "../../../components/documents/documentAcknowledgementAck";
import { calculateMeetingQuorum, quorumStatusLabel } from "../../../utils/quorumCalculation";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import {
  useParticipantRegistry, useMeetingRegistry, useRSVPRegistry,
  useDocumentRegistry, useBoardPackRegistry, useGovernanceRegistry, useAgendaRegistry,
  useMeetingParticipantLinkRegistry, useMeetingAgendaLinkRegistry,
  useAgendaDocumentLinkRegistry, useMeetingDocumentLinkRegistry, useDocumentVersionRegistry,
  useQuorumRuleRegistry, useDeliveryRegistry,
  CONFIDENTIALITY_LEVELS, DOCUMENT_TYPES,
} from "../../../data/boardMeetingData";
import {
  useBoardPackDocumentLinkRegistry,
  useDocumentAcknowledgementRegistry,
} from "../../../data/documentWorkspaceData";
import { type PreMeetingReadinessSnapshot } from "../../../services/meetings/preMeetingRpcService";
import { boardPackLifecycleService } from "../../../services/meetings/boardPackLifecycleService";
import {
  addMeetingDocumentAtomic,
  publishBoardPackAtomic,
  acknowledgeBoardPack,
  readBoardPackAcknowledgements,
  uploadDocumentVersionAtomic,
  queueMeetingReminderAtomic,
  readMeetingReminders,
  retryMeetingReminder,
  readMeetingReadiness,
  stableRecordId,
} from "../../../services/meetings/meetingLifecycleService";
import {
  meetingRef, Field, Input, Select, Textarea, StatusBadge,
  EmptyState, ErrorAlert, refreshRegistries, useIdempotentModalAction,
} from "./modalShared";

// ─── 1. Review Quorum (MT-25) ─────────────────────────────────────────────────

export function ReviewQuorumModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const { items: participants } = useParticipantRegistry();
  const { items: participantLinks } = useMeetingParticipantLinkRegistry();
  const { items: rsvpRecords } = useRSVPRegistry();
  const { items: govBodies } = useGovernanceRegistry();
  const { items: quorumRules } = useQuorumRuleRegistry();
  const { meetingId, committee } = meetingRef(meeting);

  const local = participants.filter((p) => p.meeting_id === meetingId);
  const localLinks = participantLinks.filter((l) => l.meeting_id === meetingId);
  const localRSVP = rsvpRecords.filter((r) => r.meeting_id === meetingId);

  const acceptedNames = new Set(
    localRSVP.filter((r) => r.response === "Accepted" || r.response === "Proxy").map((r) => r.participant_name),
  );
  const presentUserIds = new Set(
    local
      .filter((p) => p.user_id && (p.rsvp_status === "Accepted" || p.rsvp_status === "Proxy" || acceptedNames.has(p.name)))
      .map((p) => String(p.user_id)),
  );

  const policyQuorum = calculateMeetingQuorum({
    meetingId, boardCommitteeId: committee, boardCommitteeName: committee,
    participantLinks: localLinks, governanceBodies: govBodies, quorumRules,
  });

  const projectedQuorum = calculateMeetingQuorum({
    meetingId, boardCommitteeId: committee, boardCommitteeName: committee,
    participantLinks: localLinks,
    presentUserIds: localRSVP.length > 0 ? presentUserIds : undefined,
    governanceBodies: govBodies, quorumRules,
  });

  const accepted = localRSVP.filter((r) => r.response === "Accepted" || r.response === "Proxy").length;
  const pending = localRSVP.filter((r) => r.response === "Pending").length;
  const declined = localRSVP.filter((r) => r.response === "Declined").length;
  const isMet = projectedQuorum.status === "expected";
  const isAtRisk = projectedQuorum.status === "at_risk" || (!isMet && accepted + pending >= projectedQuorum.requiredCount && projectedQuorum.requiredCount > 0);

  return (
    <AppModal open onClose={onClose} title="Review Quorum" icon={<BarChart2 size={16} />} size="md" footer={<SecondaryButton onClick={onClose}>Close</SecondaryButton>}>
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
          ].map((s) => (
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

// ─── 2. Resolve Readiness Issues (MT-25) ──────────────────────────────────────

export function ResolveReadinessModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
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
  const { recordId, meetingId, committee, tenantId } = meetingRef(meeting);
  const action = useIdempotentModalAction({
    actionKey: "resolve_readiness",
    recordId: recordId || meetingId,
    tenantId,
    actorUserId: currentUser?.id,
  });

  const [overrideNote, setOverrideNote] = useState(String(meeting.readiness_override_note ?? ""));
  const [rpcReadiness, setRpcReadiness] = useState<PreMeetingReadinessSnapshot | null>(null);

  useEffect(() => {
    let active = true;
    void readMeetingReadiness({ tenantId, recordId: recordId || meetingId })
      .then((snap) => {
        if (active && snap) setRpcReadiness(snap);
      })
      .catch(() => {
        // Non-blocking enrichment when unauthenticated or RPC unavailable
      });
    return () => { active = false; };
  }, [tenantId, recordId, meetingId]);

  const localParticipants = participants.filter((p) => p.meeting_id === meetingId);
  const localLinks = participantLinks.filter((l) => l.meeting_id === meetingId);
  const localRsvps = rsvpRecords.filter((r) => r.meeting_id === meetingId);
  const localAgendaLinks = agendaLinks.filter((a) => a.meeting_id === meetingId);
  const localPack = boardPacks.find((bp) => bp.related_meeting === meetingId);
  const docReadiness = readDocumentReadiness(
    meetingId, agendaItems, localAgendaLinks, meetingDocLinks, agendaDocLinks, documents, docVersions,
  );
  const unavailableDocs = docReadiness.filter((d) => d.status !== "reference_present").length;

  const quorumCalc = calculateMeetingQuorum({
    meetingId, boardCommitteeId: committee, boardCommitteeName: committee,
    participantLinks: localLinks, governanceBodies: govBodies, quorumRules,
  });

  // Truthful invitation delivery semantics: queued != delivered.
  const invitationDeliveries = deliveries.filter(
    (d) => d.meeting_id === meetingId && d.delivery_type === "invitation",
  );
  const invitationsDelivered =
    Boolean(rpcReadiness?.invitations_delivered) ||
    Boolean(meeting.invitation_sent_at) ||
    invitationDeliveries.some((d) => d.delivery_status === "Delivered" || d.delivery_status === "Sent") ||
    localLinks.some((l) => l.invitation_status === "sent" || l.invitation_status === "responded") ||
    localRsvps.some((r) => r.response !== "Pending");
  const invitationsQueued =
    Boolean(rpcReadiness?.invitations_queued) ||
    Boolean(meeting.invitation_queued_at) ||
    invitationDeliveries.some((d) => d.delivery_status === "Queued") ||
    localLinks.some((l) => l.invitation_status === "queued");

  const ackRequired = Boolean(meeting.pack_ack_required || meeting.ack_mandatory_before_join);
  const ackedDocIds = new Set(acks.map((a) => a.document_id));
  const unackedRequired = ackRequired ? docReadiness.filter((d) => !ackedDocIds.has(d.documentId)).length : 0;
  const requirePackPublished = Boolean(meeting.readiness_require_pack_published);
  const packOk = requirePackPublished ? localPack?.approval_status === "Published" : Boolean(localPack);

  const checks = [
    { label: "Meeting title, date & schedule configured", done: !!(meeting.meeting_title && meeting.meeting_date && meeting.start_time) },
    { label: "Governance body & leadership confirmed", done: !!(meeting.committee && meeting.chairperson && meeting.secretary) },
    { label: "Venue / LiveKit virtual link configured", done: !!(meeting.venue || meeting.virtual_link) },
    { label: `Participants assigned (${localLinks.length || localParticipants.length})`, done: (localLinks.length || localParticipants.length) > 0 },
    {
      label: rpcReadiness?.roster_finalized ? "Participant roster finalized & locked" : "Confirmed participant roster locked",
      done: Boolean(rpcReadiness?.roster_finalized || rpcReadiness?.roster_confirmed || meeting.confirmed_roster_at),
    },
    {
      label: invitationsDelivered
        ? "Invitations delivered & confirmed"
        : invitationsQueued
          ? "Invitations queued (awaiting confirmed delivery)"
          : "Invitations not yet queued",
      done: invitationsDelivered,
    },
    { label: `Linked meeting documents verified (${docReadiness.length} total, ${unavailableDocs} issues)`, done: unavailableDocs === 0 && (docReadiness.length > 0 || localAgendaLinks.length > 0) },
    { label: requirePackPublished ? "Board Pack published / frozen" : "Board Pack created", done: Boolean(rpcReadiness?.pack_frozen || rpcReadiness?.pack_published || packOk) },
    ...(ackRequired ? [{ label: `Mandatory document acknowledgements (${unackedRequired} pending)`, done: unackedRequired === 0 }] : []),
    { label: `Quorum policy satisfied (${quorumStatusLabel(quorumCalc)})`, done: Boolean(rpcReadiness?.quorum_met || quorumCalc.status === "expected") },
  ];
  const doneCount = checks.filter((i) => i.done).length;
  const allPassed = doneCount === checks.length;

  const handleMarkReady = useCallback(async () => {
    if (!allPassed && !overrideNote.trim()) {
      action.setError("Resolve pending readiness blockers or enter an override justification note.");
      return;
    }
    await action.run(
      async () => {
        const ok = await meetingReg.update(recordId, {
          readiness: "Ready",
          readiness_override_note: overrideNote.trim(),
        } as never);
        if (ok !== true) throw new Error("Meeting readiness update was not confirmed by SQL.");
        await refreshRegistries(meetingReg);
        toast.success("Meeting marked as Ready.");
        onClose();
      },
      "Could not save readiness status.",
      { payload: { readiness: "Ready", overrideNote: overrideNote.trim() } },
    );
  }, [allPassed, overrideNote, meetingReg, recordId, action, onClose]);

  return (
    <AppModal
      open
      onClose={action.saving ? () => undefined : onClose}
      title="Readiness Checklist"
      icon={<ListChecks size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.saving}>Close</SecondaryButton>
          <PrimaryButton onClick={() => { void handleMarkReady(); }} loading={action.saving} disabled={action.saving}>
            {allPassed ? "Mark Meeting Ready" : "Override & Mark Ready"}
          </PrimaryButton>
        </>
      }
    >
      <div className="mcm-stack mcm-stack--sm">
        <div className="mcm-muted--md" style={{ marginBottom: "0.5rem" }}>
          <strong>{doneCount}/{checks.length}</strong> readiness checks passed.
          {meeting.readiness === "Ready" && (
            <span style={{ marginLeft: "0.5rem", color: "var(--color-success)", fontWeight: 600 }}>(Currently Ready)</span>
          )}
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
                disabled={action.saving}
                value={overrideNote}
                onChange={(e) => setOverrideNote(e.target.value)}
                placeholder="Explain why the meeting is ready despite remaining warnings"
                rows={2}
              />
            </Field>
          </div>
        )}
        <ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} />
      </div>
    </AppModal>
  );
}

// ─── 3. Add Document (MT-22) ──────────────────────────────────────────────────

export function AddDocumentModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const docReg = useDocumentRegistry();
  const linkReg = useMeetingDocumentLinkRegistry();
  const { recordId, meetingId, tenantId } = meetingRef(meeting);
  const action = useIdempotentModalAction({
    actionKey: "add_document",
    recordId: recordId || meetingId,
    tenantId,
    actorUserId: currentUser?.id,
  });
  const [docName, setDocName] = useState("");
  const [docType, setDocType] = useState("Board Paper");
  const [owner, setOwner] = useState("");
  const [conf, setConf] = useState("Confidential");

  const handleSave = useCallback(async () => {
    if (!docName.trim()) { action.setError("Document name is required."); toast.error("Document name is required."); return; }
    const order = linkReg.items.filter((l) => l.meeting_id === meetingId).length + 1;
    await action.run(
      async (requestId) => {
        await addMeetingDocumentAtomic({
          meetingId,
          requestId,
          docName,
          docType,
          owner,
          confidentiality: conf,
          displayOrder: order,
        });
        await refreshRegistries(docReg, linkReg);
        toast.success("Document added.");
        onClose();
      },
      "Could not add document.",
      { payload: { docName: docName.trim(), docType, owner: owner.trim(), conf } },
    );
  }, [docName, docType, owner, conf, meetingId, docReg, linkReg, action, onClose]);

  return (
    <AppModal
      open
      onClose={action.saving ? () => undefined : onClose}
      title="Add Document"
      icon={<FileText size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.saving}>Cancel</SecondaryButton>
          <PrimaryButton onClick={() => { void handleSave(); }} loading={action.saving} disabled={action.saving}>Add Document</PrimaryButton>
        </>
      }
    >
      <div className="mcm-grid2">
        <div className="mcm-span"><Field label="Document Name *"><Input disabled={action.saving} value={docName} onChange={(e) => setDocName(e.target.value)} placeholder="e.g. Compliance Report Q2 2026" /></Field></div>
        <Field label="Document Type"><Select disabled={action.saving} value={docType} onChange={(e) => setDocType(e.target.value)} options={DOCUMENT_TYPES} /></Field>
        <Field label="Owner"><Input disabled={action.saving} value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="e.g. CFO" /></Field>
        <Field label="Confidentiality"><Select disabled={action.saving} value={conf} onChange={(e) => setConf(e.target.value)} options={CONFIDENTIALITY_LEVELS} /></Field>
        <div className="mcm-span"><ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} /></div>
      </div>
    </AppModal>
  );
}

// ─── 4. Create Board Pack (MT-22) ─────────────────────────────────────────────

export function CreateBoardPackModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const { items: boardPacks, add } = useBoardPackRegistry();
  const { recordId, meetingId, meetingTitle, committee, tenantId } = meetingRef(meeting);
  const action = useIdempotentModalAction({
    actionKey: "create_board_pack",
    recordId: recordId || meetingId,
    tenantId,
    actorUserId: currentUser?.id,
  });
  const existing = boardPacks.filter((bp) => bp.related_meeting === meetingId);
  const [title, setTitle] = useState(`Board Pack — ${meetingTitle}`);
  const [pubDate, setPubDate] = useState("");
  const [changeSummary, setChangeSummary] = useState(existing.length > 0 ? "Updated version" : "Initial version");

  const handleSave = useCallback(async () => {
    if (!title.trim()) { action.setError("Board Pack title is required."); toast.error("Board Pack title is required."); return; }
    await action.run(
      async (requestId) => {
        if (tenantId) {
          const created = await boardPackLifecycleService.createPack({
            tenantId,
            meetingId,
            packTitle: title.trim(),
            publicationDate: pubDate,
            changeSummary: changeSummary.trim(),
            requestId,
          });
          toast.success(`Board Pack ${created.version} created.`);
          onClose();
          return;
        }
        const bId = stableRecordId("BPK", meetingId, requestId);
        const version = `V${existing.length + 1}`;
        const ok = await add({
          id: bId, pack_id: bId, pack_title: title.trim(), related_meeting: meetingId,
          meeting_title: meetingTitle, committee, version, document_count: "0", review_completion: "0%",
          publication_date: pubDate, change_summary: changeSummary.trim(), access_policy: "Board Members Only",
          approval_status: "Draft", request_id: requestId, created_at: new Date().toISOString(), created_by: currentUser?.name || "Meeting Secretary",
        } as never);
        if (ok !== true) throw new Error("Board Pack creation was not confirmed by SQL.");
        toast.success(`Board Pack ${version} created.`);
        onClose();
      },
      "Could not create Board Pack.",
      { payload: { title: title.trim(), pubDate, changeSummary: changeSummary.trim() } },
    );
  }, [title, pubDate, changeSummary, tenantId, meetingId, meetingTitle, committee, existing.length, add, currentUser, action, onClose]);

  return (
    <AppModal
      open
      onClose={action.saving ? () => undefined : onClose}
      title="Create Board Pack"
      icon={<Package size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.saving}>Cancel</SecondaryButton>
          <PrimaryButton onClick={() => { void handleSave(); }} loading={action.saving} disabled={action.saving}>Create Board Pack</PrimaryButton>
        </>
      }
    >
      <div className="mcm-stack">
        <Field label="Board Pack Title *"><Input disabled={action.saving} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Publication Date"><Input type="date" disabled={action.saving} value={pubDate} onChange={(e) => setPubDate(e.target.value)} /></Field>
        <Field label="Change Summary"><Textarea disabled={action.saving} value={changeSummary} onChange={(e) => setChangeSummary(e.target.value)} rows={2} /></Field>
        {existing.length > 0 && <p className="mcm-muted">{existing.length} existing version{existing.length !== 1 ? "s" : ""} for this meeting. This will create version V{existing.length + 1}.</p>}
        <ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} />
      </div>
    </AppModal>
  );
}

// ─── 5. Publish / Freeze Board Pack (MT-22) ───────────────────────────────────

export function PublishBoardPackModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const boardPackReg = useBoardPackRegistry();
  const { items: packLinks } = useBoardPackDocumentLinkRegistry();
  const { items: meetingDocLinks } = useMeetingDocumentLinkRegistry();
  const { items: documents } = useDocumentRegistry();
  const deliveryReg = useDeliveryRegistry();
  const { recordId, meetingId, meetingTitle, tenantId } = meetingRef(meeting);
  const drafts = boardPackReg.items.filter((bp) => bp.related_meeting === meetingId && bp.approval_status !== "Published");
  const [selectedId, setSelectedId] = useState(drafts[0]?.id ?? "");

  const action = useIdempotentModalAction({
    actionKey: "publish_board_pack",
    recordId: selectedId || recordId || meetingId,
    tenantId,
    actorUserId: currentUser?.id,
  });

  const attachedCount =
    packLinks.filter((l) => l.board_pack_id === selectedId && l.link_status === "active").length ||
    meetingDocLinks.filter((l) => l.meeting_id === meetingId).length ||
    documents.filter((d) => d.related_meeting === meetingId).length;

  const selectedPack = drafts.find((bp) => bp.id === selectedId);
  const selectedStatus = String(selectedPack?.approval_status ?? "").trim();

  const handlePublish = useCallback(async () => {
    if (!selectedId) return;
    if (attachedCount === 0) {
      action.setError("Attach at least one document to the meeting or board pack before publishing.");
      return;
    }
    await action.run(
      async (requestId) => {
        if (tenantId && selectedStatus === "Draft") {
          const rev = boardPackReg.getRevision?.(selectedId) ??
            (await boardPackLifecycleService.readPack({ tenantId, packId: selectedId })).revision;
          await boardPackLifecycleService.submitPack({ tenantId, packId: selectedId, expectedRevision: rev, requestId });
          await refreshRegistries(boardPackReg);
          toast.success("Board Pack submitted for approval.");
          return;
        }
        if (tenantId && selectedStatus === "Pending Approval") {
          const rev = boardPackReg.getRevision?.(selectedId) ??
            (await boardPackLifecycleService.readPack({ tenantId, packId: selectedId })).revision;
          await boardPackLifecycleService.approvePack({ tenantId, packId: selectedId, expectedRevision: rev, requestId });
          await refreshRegistries(boardPackReg);
          toast.success("Board Pack approved. Click Publish to freeze and publish.");
          return;
        }
        await publishBoardPackAtomic({
          tenantId,
          meetingId,
          meetingTitle,
          packId: selectedId,
          requestId,
          attachedCount,
          accessPolicy: String(meeting.publish_pack_access_policy || "Confirmed Participants Only"),
          notifyRecipients: meeting.publish_pack_notify_recipients !== false,
          distributionNote: String(meeting.publish_pack_distribution_note ?? ""),
          actorName: currentUser?.name || "Meeting Secretary",
        });
        await refreshRegistries(boardPackReg, deliveryReg);
        toast.success("Board Pack published successfully.");
        onClose();
      },
      "Could not publish Board Pack.",
      { payload: { packId: selectedId, attachedCount, selectedStatus } },
    );
  }, [selectedId, selectedStatus, attachedCount, tenantId, meetingId, meetingTitle, meeting, currentUser, boardPackReg, deliveryReg, action, onClose]);

  const primaryLabel =
    tenantId && selectedStatus === "Draft"
      ? "Submit for Approval"
      : tenantId && selectedStatus === "Pending Approval"
        ? "Approve Pack"
        : "Publish";

  return (
    <AppModal
      open
      onClose={action.saving ? () => undefined : onClose}
      title="Publish Board Pack"
      icon={<Upload size={16} />}
      size="sm"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.saving}>Cancel</SecondaryButton>
          <PrimaryButton onClick={() => { void handlePublish(); }} loading={action.saving} disabled={!selectedId || action.saving}>{primaryLabel}</PrimaryButton>
        </>
      }
    >
      {drafts.length === 0 ? (
        <EmptyState icon={Package} message="No unpublished board packs for this meeting. Create one first." />
      ) : (
        <div className="mcm-stack">
          <p className="mcm-muted--md">
            {tenantId && selectedStatus === "Draft"
              ? `Submit this Draft board pack for approval first (${attachedCount} linked document${attachedCount === 1 ? "" : "s"}).`
              : tenantId && selectedStatus === "Pending Approval"
                ? `Approve this Pending board pack before freezing and publishing (${attachedCount} linked document${attachedCount === 1 ? "" : "s"}).`
                : `Freeze & publish the selected board pack in SQL (${attachedCount} linked document${attachedCount === 1 ? "" : "s"}).`}
          </p>
          <Field label="Board Pack">
            <select aria-label="Board Pack" className="entry-form__select" disabled={action.saving} value={selectedId} onChange={(e) => setSelectedId(e.target.value)}>
              {drafts.map((bp) => <option key={bp.id} value={bp.id}>{bp.pack_title} ({bp.version}) — {bp.approval_status}</option>)}
            </select>
          </Field>
          <ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} />
        </div>
      )}
    </AppModal>
  );
}

// ─── 6. Upload New Version (MT-22) ────────────────────────────────────────────

export function UploadNewVersionModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const docReg = useDocumentRegistry();
  const versionReg = useDocumentVersionRegistry();
  const { recordId, meetingId, tenantId } = meetingRef(meeting);
  const local = docReg.items.filter((d) => d.related_meeting === meetingId);
  const [selectedId, setSelectedId] = useState(local[0]?.id ?? "");
  const [note, setNote] = useState("");
  const action = useIdempotentModalAction({
    actionKey: "upload_document_version",
    recordId: selectedId || recordId || meetingId,
    tenantId,
    actorUserId: currentUser?.id,
  });

  const handleSave = useCallback(async () => {
    if (!selectedId) { action.setError("Select a document first."); toast.error("Select a document first."); return; }
    const doc = docReg.items.find((d) => d.id === selectedId);
    if (!doc) return;
    const parts = String(doc.version ?? "1.0").split(".");
    const newVersion = `${parts[0]}.${parseInt(parts[1] ?? "0", 10) + 1}`;

    await action.run(
      async (requestId) => {
        await uploadDocumentVersionAtomic({
          meetingId,
          documentRecordId: selectedId,
          documentId: doc.doc_id || doc.id,
          documentName: doc.doc_name,
          newVersion,
          note,
          actorName: currentUser?.name || "Meeting Secretary",
          requestId,
        });
        await refreshRegistries(docReg, versionReg);
        toast.success(`Version ${newVersion} recorded for "${doc.doc_name}".`);
        onClose();
      },
      "Could not record new version.",
      { payload: { selectedId, newVersion, note: note.trim() } },
    );
  }, [selectedId, note, docReg, versionReg, meetingId, currentUser, action, onClose]);

  return (
    <AppModal
      open
      onClose={action.saving ? () => undefined : onClose}
      title="Upload New Version"
      icon={<UploadCloud size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.saving}>Cancel</SecondaryButton>
          <PrimaryButton onClick={() => { void handleSave(); }} loading={action.saving} disabled={!selectedId || action.saving}>Upload Version</PrimaryButton>
        </>
      }
    >
      {local.length === 0 ? (
        <EmptyState icon={FileText} message="No documents added to this meeting yet. Add a document first." />
      ) : (
        <div className="mcm-stack">
          <p className="mcm-muted--md">Select a document to increment its version number. The document will revert to Draft status for re-approval.</p>
          <Field label="Document">
            <select aria-label="Document" className="entry-form__select" disabled={action.saving} value={selectedId} onChange={(e) => setSelectedId(e.target.value)}>
              {local.map((d) => <option key={d.id} value={d.id}>{d.doc_name} (v{d.version}) — {d.approval_status}</option>)}
            </select>
          </Field>
          <Field label="Version Notes (optional)"><Textarea disabled={action.saving} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What changed in this version?" rows={2} /></Field>
          <ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} />
        </div>
      )}
    </AppModal>
  );
}

// ─── 7. Track Document & Pack Acknowledgements (MT-23) ────────────────────────

export function DocumentAcknowledgementsModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const actorName = currentUser?.name || currentUser?.email || "Meeting Participant";
  const { items: agendaItems } = useAgendaRegistry();
  const { items: agendaLinks } = useMeetingAgendaLinkRegistry();
  const { items: agendaDocLinks } = useAgendaDocumentLinkRegistry();
  const { items: meetingDocLinks } = useMeetingDocumentLinkRegistry();
  const { items: documents } = useDocumentRegistry();
  const { items: docVersions } = useDocumentVersionRegistry();
  const { items: boardPacks } = useBoardPackRegistry();
  const ackReg = useDocumentAcknowledgementRegistry();
  const { recordId, meetingId, tenantId } = meetingRef(meeting);
  const localPack = boardPacks.find((bp) => bp.related_meeting === meetingId);
  const action = useIdempotentModalAction({
    actionKey: "acknowledge_materials",
    recordId: localPack?.id || recordId || meetingId,
    tenantId,
    actorUserId: currentUser?.id,
  });

  const materials = readDocumentReadiness(
    meetingId, agendaItems, agendaLinks.filter((l) => l.meeting_id === meetingId),
    meetingDocLinks, agendaDocLinks, documents, docVersions,
  );
  const docIds = new Set(materials.map((m) => m.documentId));
  const meetingAcks = ackReg.items.filter((a) => docIds.has(a.document_id));

  const [ackingDocId, setAckingDocId] = useState<string | null>(null);
  const [ackNote, setAckNote] = useState("");
  const [packAckCount, setPackAckCount] = useState<number | null>(null);

  useEffect(() => {
    if (!localPack?.id) return;
    let active = true;
    void readBoardPackAcknowledgements({ tenantId, packId: localPack.id })
      .then((receipt) => {
        if (active && receipt?.items) setPackAckCount(receipt.items.length);
      })
      .catch(() => { /* Non-blocking enrichment */ });
    return () => { active = false; };
  }, [tenantId, localPack?.id]);

  const handleAck = useCallback(async (docId: string, title: string, version: string) => {
    setAckingDocId(docId);
    try {
      await action.run(
        async (requestId) => {
          const noteText = ackNote.trim() || String(meeting.ack_confidentiality_attestation ?? "");
          if (localPack?.id) {
            const packAck = await acknowledgeBoardPack({
              tenantId,
              packId: localPack.id,
              requestId,
              documentId: docId,
              version,
              note: noteText,
            });
            if (packAck.viaRpc) {
              setPackAckCount((prev) => (prev === null ? 1 : prev + 1));
            }
          }
          const ackId = stableRecordId("ACK", `${docId}:${version}`, requestId);
          await confirmDocumentAcknowledgement(
            () => ackReg.add({
              id: ackId, ack_id: ackId, document_id: docId, document_name: title,
              acknowledged_by: actorName, acknowledged_at: new Date().toISOString(),
              version_id: version,
              note: noteText,
              request_id: requestId,
            } as never),
            () => ackReg.refresh?.(),
            () => ackReg.getById(ackId),
            { id: ackId, documentId: docId, actorName, versionId: version },
          );
          toast.success(`Acknowledged "${title}" (v${version}).`);
        },
        "Could not record acknowledgement.",
        { payload: { docId, version, ackNote: ackNote.trim() } },
      );
    } finally {
      setAckingDocId(null);
    }
  }, [ackReg, actorName, ackNote, meeting.ack_confidentiality_attestation, localPack?.id, tenantId, action]);

  return (
    <AppModal open onClose={onClose} title="Document Acknowledgements" icon={<FileCheck2 size={16} />} size="lg" footer={<SecondaryButton onClick={onClose}>Close</SecondaryButton>}>
      <div className="mcm-stack mcm-stack--md">
        {meeting.pack_ack_deadline && (
          <div className="mcm-alert mcm-alert--warn">
            <Clock size={15} />
            <span>Acknowledgement deadline: <strong>{String(meeting.pack_ack_deadline)}</strong></span>
          </div>
        )}
        {packAckCount !== null && (
          <div className="mcm-box">
            Server-confirmed board pack acknowledgements: <strong>{packAckCount}</strong>
          </div>
        )}
        {materials.length === 0 ? (
          <EmptyState icon={FileText} message="No documents linked to this meeting yet." />
        ) : (
          <div className="mcm-stack mcm-stack--sm">
            {materials.map((mat) => {
              const acknowledged = isCurrentVersionAcknowledged(ackReg.items, mat.documentId, actorName, mat.version);
              const count = ackReg.items.filter(
                (a) => a.document_id === mat.documentId && (a.version_id === mat.version || (!a.version_id && mat.version === "1.0")),
              ).length;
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
              <Input value={ackNote} onChange={(e) => setAckNote(e.target.value)} placeholder="Optional review attestation note" />
            </Field>
          </div>
        )}
        {meetingAcks.length > 0 && (
          <UnifiedDataTable
            variant="compact"
            cols={[fc("document_name", "Document"), fc("version_id", "Version"), fc("acknowledged_by", "Acknowledged By"), fc("acknowledged_at", "Timestamp")]}
            rows={meetingAcks.map((a) => ({
              id: a.id, document_name: a.document_name, version_id: a.version_id || "1.0",
              acknowledged_by: a.acknowledged_by,
              acknowledged_at: String(a.acknowledged_at ?? "").slice(0, 16).replace("T", " "),
            }))}
            totalCount={meetingAcks.length}
            aria-label="Document Acknowledgement Receipts"
          />
        )}
        <ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} />
      </div>
    </AppModal>
  );
}

// ─── 8. Meeting Reminders (MT-24) ─────────────────────────────────────────────

export function MeetingRemindersModal({ meeting, onClose }: { meeting: TableRow; onClose: () => void }) {
  const currentUser = useCurrentUser();
  const deliveryReg = useDeliveryRegistry();
  const meetingReg = useMeetingRegistry();
  const { recordId, meetingId, meetingTitle, tenantId } = meetingRef(meeting);
  const action = useIdempotentModalAction({
    actionKey: "meeting_reminders",
    recordId: recordId || meetingId,
    tenantId,
    actorUserId: currentUser?.id,
  });

  const [hoursBefore, setHoursBefore] = useState(String(meeting.reminder_hours_before ?? "24"));
  const [channel, setChannel] = useState(String(meeting.reminder_channels ?? "In-App + Email Queue"));
  const [targetScope, setTargetScope] = useState("Pending RSVPs");
  const [message, setMessage] = useState("");
  const [serverReminders, setServerReminders] = useState<Record<string, unknown>[]>([]);

  useEffect(() => {
    let active = true;
    void readMeetingReminders({ tenantId, recordId: recordId || meetingId })
      .then((receipt) => {
        if (active && receipt?.items) setServerReminders(receipt.items);
      })
      .catch(() => { /* Non-blocking enrichment */ });
    return () => { active = false; };
  }, [tenantId, recordId, meetingId]);

  const failedReminder = serverReminders.find(
    (r) => r.status === "failed" || r.delivery_status === "Failed",
  );

  const handleQueue = useCallback(async () => {
    const parsedHours = Number(hoursBefore);
    if (!Number.isFinite(parsedHours) || parsedHours < 1 || parsedHours > 720) {
      action.setError("Reminder lead hours must be between 1 and 720.");
      return;
    }
    await action.run(
      async (requestId) => {
        const queued = await queueMeetingReminderAtomic({
          tenantId,
          recordId,
          meetingId,
          meetingTitle,
          hoursBefore: parsedHours,
          channel,
          targetScope,
          message,
          actorName: currentUser?.name || "Meeting Secretary",
          requestId,
        });
        await refreshRegistries(meetingReg, deliveryReg);
        toast.success(`Reminder rule saved and queued (${queued.queuedCount} recipient${queued.queuedCount === 1 ? "" : "s"}).`);
        onClose();
      },
      "Could not schedule reminder.",
      { payload: { parsedHours, channel, targetScope, message: message.trim() } },
    );
  }, [hoursBefore, channel, targetScope, message, meetingReg, deliveryReg, tenantId, recordId, meetingId, meetingTitle, currentUser, action, onClose]);

  const handleRetryFailed = useCallback(async () => {
    await action.run(
      async (requestId) => {
        await retryMeetingReminder({
          tenantId,
          recordId: recordId || meetingId,
          requestId,
          reminderId: failedReminder?.id ? String(failedReminder.id) : undefined,
        });
        await refreshRegistries(meetingReg, deliveryReg);
        toast.success("Failed reminder re-queued.");
        onClose();
      },
      "Could not retry failed reminder.",
      { payload: { retryReminderId: failedReminder?.id ?? null } },
    );
  }, [tenantId, recordId, meetingId, failedReminder, meetingReg, deliveryReg, action, onClose]);

  return (
    <AppModal
      open
      onClose={action.saving ? () => undefined : onClose}
      title="Meeting Reminders"
      icon={<Bell size={16} />}
      size="md"
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.saving}>Cancel</SecondaryButton>
          {failedReminder && (
            <SecondaryButton onClick={() => { void handleRetryFailed(); }} disabled={action.saving}>
              Retry Failed Reminder
            </SecondaryButton>
          )}
          <PrimaryButton onClick={() => { void handleQueue(); }} loading={action.saving} disabled={action.saving}>
            Save &amp; Queue Reminder
          </PrimaryButton>
        </>
      }
    >
      <div className="mcm-stack">
        <p className="mcm-muted--md">
          Atomically saves reminder cadence on the meeting record and logs a queued reminder job in SQL. Automated timed cron delivery requires a connected background worker.
        </p>
        <div className="mcm-grid2">
          <Field label="Lead Time (Hours Before)">
            <Input type="number" min={1} max={720} disabled={action.saving} value={hoursBefore} onChange={(e) => setHoursBefore(e.target.value)} />
          </Field>
          <Field label="Channel">
            <Select disabled={action.saving} value={channel} onChange={(e) => setChannel(e.target.value)} options={["In-App + Email Queue", "In-App Notification", "In-App + SMS + Email Queue"]} />
          </Field>
          <div className="mcm-span">
            <Field label="Recipient Scope">
              <Select disabled={action.saving} value={targetScope} onChange={(e) => setTargetScope(e.target.value)} options={["Pending RSVPs", "All Participants", "Unacknowledged Documents"]} />
            </Field>
          </div>
          <div className="mcm-span">
            <Field label="Reminder Message (optional)">
              <Textarea disabled={action.saving} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Please confirm attendance and review board papers before the deadline." rows={2} />
            </Field>
          </div>
        </div>
        <ErrorAlert message={action.error} recoveredIntent={action.recoveredIntent} />
      </div>
    </AppModal>
  );
}
