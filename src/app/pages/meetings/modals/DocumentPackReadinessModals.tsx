/**
 * Document, Board Pack, Readiness, Quorum & Reminders Modals:
 *  - ReviewQuorumModal
 *  - ResolveReadinessModal
 *  - AddDocumentModal
 *  - CreateBoardPackModal
 *  - PublishBoardPackModal
 *  - UploadNewVersionModal
 *  - DocumentAcknowledgementsModal
 *  - MeetingRemindersModal
 */
import React, { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { AppModal } from "../../../components/modals/AppModal";
import { PrimaryButton } from "../../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../../components/buttons/SecondaryButton";
import type { TableRow } from "../../modulePageUtils";
import {
  useAgendaDocumentLinkRegistry,
  useAgendaRegistry,
  useBoardPackRegistry,
  useDocumentRegistry,
  useDocumentVersionRegistry,
  useMeetingAgendaLinkRegistry,
  useMeetingDocumentLinkRegistry,
  useParticipantRegistry,
  useRSVPRegistry,
} from "../../../data/boardMeetingData";
import { useDocumentAcknowledgementRegistry } from "../../../data/documentWorkspaceData";
import { readDocumentReadiness, materialStatusLabel } from "../../return-register/documentReadiness";
import {
  acknowledgeBoardPack,
  addMeetingDocumentAtomic,
  publishBoardPackAtomic,
  queueMeetingReminderAtomic,
  readBoardPackAcknowledgements,
  readMeetingReadiness,
  uploadDocumentVersionAtomic,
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

// ─── 1. Review Quorum Modal ───────────────────────────────────────────────────

export function ReviewQuorumModal({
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
  const acceptedCount = useMemo(() => {
    const rsvps = rsvpReg.items.filter((r) => r.meeting_id === mid && r.response === "Accepted");
    if (rsvps.length > 0) return rsvps.length;
    return participants.filter((p) => p.rsvp_status === "Accepted").length;
  }, [rsvpReg.items, participants, mid]);

  const requiredQuorum = Math.max(1, Math.floor(participants.length / 2) + 1);
  const forecastMet = acceptedCount >= requiredQuorum;

  return (
    <AppModal
      open
      title="Review Quorum Forecast"
      subtitle={title}
      size="md"
      onClose={onClose}
      footer={<SecondaryButton onClick={onClose}>Close</SecondaryButton>}
    >
      <div className="space-y-3 text-sm">
        <div className="grid grid-cols-3 gap-2">
          <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] p-3">
            <div className="text-[11px] text-[var(--muted-foreground)]">Assigned</div>
            <div className="text-lg font-bold">{participants.length}</div>
          </div>
          <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] p-3">
            <div className="text-[11px] text-[var(--muted-foreground)]">Confirmed</div>
            <div className="text-lg font-bold">{acceptedCount}</div>
          </div>
          <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] p-3">
            <div className="text-[11px] text-[var(--muted-foreground)]">Threshold</div>
            <div className="text-lg font-bold">{requiredQuorum}</div>
          </div>
        </div>
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 text-xs">
          Forecast status:{" "}
          <strong className={forecastMet ? "text-emerald-600" : "text-amber-600"}>
            {forecastMet ? "Quorum Projected Met" : "Quorum At Risk"}
          </strong>
        </div>
      </div>
    </AppModal>
  );
}

// ─── 2. Resolve Readiness Modal ───────────────────────────────────────────────

export function ResolveReadinessModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const recordId = meetingRecordIdOf(meeting);
  const title = meetingTitleOf(meeting);
  const tenantId = meetingTenantOf(meeting);
  const [snapshot, setSnapshot] = useState<Awaited<ReturnType<typeof readMeetingReadiness>>>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    void readMeetingReadiness({ tenantId, recordId })
      .then((res) => {
        if (active) setSnapshot(res);
      })
      .catch(() => {
        // Non-blocking readiness load
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [tenantId, recordId]);

  const items = [
    { label: "Invitations Queued", ok: snapshot?.invitations_queued ?? Boolean(meeting.invitation_queued_at) },
    { label: "Roster Confirmed", ok: snapshot?.roster_confirmed ?? Boolean(meeting.confirmed_roster_at) },
    { label: "Roster Finalized", ok: snapshot?.roster_finalized ?? Boolean(meeting.finalized_roster_at) },
    { label: "Board Pack Frozen / Published", ok: snapshot?.pack_published ?? Boolean(meeting.pack_published) },
    { label: "Quorum Forecast Met", ok: snapshot?.quorum_met ?? String(meeting.quorum_forecast ?? "") === "Met" },
  ];

  return (
    <AppModal
      open
      title="Pre-Meeting Readiness"
      subtitle={title}
      size="md"
      onClose={onClose}
      footer={<SecondaryButton onClick={onClose}>Close</SecondaryButton>}
    >
      <div className="space-y-2 text-sm">
        {loading && <p className="text-xs text-[var(--muted-foreground)]">Checking readiness…</p>}
        <ul className="space-y-2">
          {items.map((item) => (
            <li
              key={item.label}
              className="flex items-center justify-between rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs"
            >
              <span className="font-medium text-[var(--foreground)]">{item.label}</span>
              <span className={item.ok ? "font-semibold text-emerald-600" : "font-semibold text-amber-600"}>
                {item.ok ? "Complete" : "Pending"}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </AppModal>
  );
}

// ─── 3. Add Document Modal ────────────────────────────────────────────────────

export function AddDocumentModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const actor = useCurrentActor();
  const linkReg = useMeetingDocumentLinkRegistry();
  const mid = meetingIdOf(meeting);
  const title = meetingTitleOf(meeting);

  const [docName, setDocName] = useState("");
  const [docType, setDocType] = useState("Board Paper");
  const [confidentiality, setConfidentiality] = useState("Confidential");

  const action = useIdempotentModalAction({
    actionKey: "add_document",
    recordId: meetingRecordIdOf(meeting),
    tenantId: meetingTenantOf(meeting),
  });

  const existingCount = linkReg.items.filter((l) => l.meeting_id === mid).length;

  const handleAdd = async () => {
    if (!docName.trim()) {
      action.setError("Document title is required.");
      return;
    }
    const res = await action.run(
      (requestId) =>
        addMeetingDocumentAtomic({
          meetingId: mid,
          requestId,
          docName,
          docType,
          owner: actor?.name || "Meeting Secretary",
          confidentiality,
          displayOrder: existingCount + 1,
        }),
      "Unable to add meeting document.",
    );
    if (res) {
      toast.success("Meeting document added.");
      onClose();
    }
  };

  return (
    <AppModal
      open
      title="Add Meeting Document"
      subtitle={title}
      size="md"
      onClose={onClose}
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.busy}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={() => void handleAdd()} disabled={action.busy}>
            {action.busy ? "Saving…" : "Add Document"}
          </PrimaryButton>
        </>
      }
    >
      <ModalErrorBanner message={action.error} />
      <div className="space-y-3 text-sm">
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Document Title</span>
          <input
            type="text"
            value={docName}
            onChange={(e) => setDocName(e.target.value)}
            placeholder="e.g. Q4 Financial Risk Assessment"
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block space-y-1">
            <span className="text-xs font-semibold">Document Type</span>
            <select
              value={docType}
              onChange={(e) => setDocType(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
            >
              <option value="Board Paper">Board Paper</option>
              <option value="Presentation">Presentation</option>
              <option value="Policy Draft">Policy Draft</option>
              <option value="Reference">Reference</option>
            </select>
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-semibold">Confidentiality</span>
            <select
              value={confidentiality}
              onChange={(e) => setConfidentiality(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
            >
              <option value="Confidential">Confidential</option>
              <option value="Restricted">Restricted</option>
              <option value="Internal">Internal</option>
            </select>
          </label>
        </div>
      </div>
    </AppModal>
  );
}

// ─── 4. Create Board Pack Modal ───────────────────────────────────────────────

export function CreateBoardPackModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const actor = useCurrentActor();
  const packReg = useBoardPackRegistry();
  const linkReg = useMeetingDocumentLinkRegistry();
  const mid = meetingIdOf(meeting);
  const title = meetingTitleOf(meeting);

  const [packTitle, setPackTitle] = useState(`${title} — Board Pack`);
  const [reviewDeadline, setReviewDeadline] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const attachedCount = linkReg.items.filter((l) => l.meeting_id === mid).length;

  const handleCreate = async () => {
    if (!packTitle.trim()) {
      setError("Board pack title is required.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const reqId = createActionRequestId();
      const packId = stableRecordId("BPK", mid, reqId);
      const ok = await packReg.add({
        id: packId,
        pack_id: packId,
        pack_title: packTitle.trim(),
        related_meeting: mid,
        meeting_title: title,
        committee: String(meeting.committee ?? ""),
        document_count: String(attachedCount),
        version: "1.0",
        compiled_by: actor?.name || "Meeting Secretary",
        compiled_date: new Date().toISOString().slice(0, 10),
        review_deadline: reviewDeadline,
        approval_status: "Draft",
        created_at: new Date().toISOString(),
      } as never);
      if (!ok) {
        setError("Unable to create board pack.");
        return;
      }
      toast.success("Board pack created.");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to create board pack.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppModal
      open
      title="Create Board Pack"
      subtitle={title}
      size="md"
      onClose={onClose}
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={busy}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={() => void handleCreate()} disabled={busy}>
            {busy ? "Creating…" : "Create Pack"}
          </PrimaryButton>
        </>
      }
    >
      <ModalErrorBanner message={error} />
      <div className="space-y-3 text-sm">
        <p className="text-xs text-[var(--muted-foreground)]">
          Attached meeting documents: <strong>{attachedCount}</strong>
        </p>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Board Pack Title</span>
          <input
            type="text"
            value={packTitle}
            onChange={(e) => setPackTitle(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Review Deadline</span>
          <input
            type="date"
            value={reviewDeadline}
            onChange={(e) => setReviewDeadline(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
      </div>
    </AppModal>
  );
}

// ─── 5. Publish Board Pack Modal ──────────────────────────────────────────────

export function PublishBoardPackModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const actor = useCurrentActor();
  const packReg = useBoardPackRegistry();
  const linkReg = useMeetingDocumentLinkRegistry();
  const mid = meetingIdOf(meeting);
  const title = meetingTitleOf(meeting);
  const tenantId = meetingTenantOf(meeting);

  const localPack = useMemo(
    () => packReg.items.find((p) => p.related_meeting === mid),
    [packReg.items, mid],
  );
  const attachedCount = linkReg.items.filter((l) => l.meeting_id === mid).length;

  const [accessPolicy, setAccessPolicy] = useState("Confirmed Participants Only");
  const [notifyRecipients, setNotifyRecipients] = useState(true);
  const [distributionNote, setDistributionNote] = useState("");
  const action = useIdempotentModalAction({
    actionKey: "publish_board_pack",
    recordId: localPack?.id ?? meetingRecordIdOf(meeting),
    tenantId,
  });

  const handlePublish = async () => {
    if (!localPack?.id) {
      action.setError("Create a board pack for this meeting before publishing.");
      return;
    }
    const res = await action.run(
      (requestId) =>
        publishBoardPackAtomic({
          tenantId,
          meetingId: mid,
          meetingTitle: title,
          packId: localPack.id,
          requestId,
          attachedCount,
          accessPolicy,
          notifyRecipients,
          distributionNote,
          actorName: actor?.name || "Meeting Secretary",
        }),
      "Unable to freeze and publish the board pack.",
    );
    if (res) {
      toast.success("Board pack frozen and published.");
      onClose();
    }
  };

  return (
    <AppModal
      open
      title="Publish & Freeze Board Pack"
      subtitle={title}
      size="md"
      onClose={onClose}
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.busy}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={() => void handlePublish()} disabled={action.busy || !localPack}>
            {action.busy ? "Publishing…" : "Freeze & Publish"}
          </PrimaryButton>
        </>
      }
    >
      <ModalErrorBanner message={action.error} />
      <div className="space-y-3 text-sm">
        <p className="text-xs text-[var(--muted-foreground)]">
          Pack: <strong>{localPack ? localPack.pack_title || localPack.id : "None created yet"}</strong> ({attachedCount} documents)
        </p>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Access Policy</span>
          <select
            value={accessPolicy}
            onChange={(e) => setAccessPolicy(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          >
            <option value="Confirmed Participants Only">Confirmed Participants Only</option>
            <option value="All Assigned Participants">All Assigned Participants</option>
            <option value="Board Leadership Only">Board Leadership Only</option>
          </select>
        </label>
        <label className="flex items-center gap-2 text-xs font-medium">
          <input
            type="checkbox"
            checked={notifyRecipients}
            onChange={(e) => setNotifyRecipients(e.target.checked)}
          />
          Queue distribution notification to recipients
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Distribution Note</span>
          <textarea
            rows={2}
            value={distributionNote}
            onChange={(e) => setDistributionNote(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
      </div>
    </AppModal>
  );
}

// ─── 6. Upload New Version Modal ──────────────────────────────────────────────

export function UploadNewVersionModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const actor = useCurrentActor();
  const docReg = useDocumentRegistry();
  const mid = meetingIdOf(meeting);
  const title = meetingTitleOf(meeting);

  const meetingDocs = useMemo(
    () => docReg.items.filter((d) => d.related_meeting === mid),
    [docReg.items, mid],
  );
  const [selectedDocId, setSelectedDocId] = useState(meetingDocs[0]?.id ?? "");
  const [newVersion, setNewVersion] = useState("1.1");
  const [note, setNote] = useState("");
  const action = useIdempotentModalAction({
    actionKey: "upload_new_version",
    recordId: selectedDocId || meetingRecordIdOf(meeting),
    tenantId: meetingTenantOf(meeting),
  });

  const handleUpload = async () => {
    const doc = meetingDocs.find((d) => d.id === selectedDocId);
    if (!doc) {
      action.setError("Select a meeting document to version.");
      return;
    }
    if (!newVersion.trim()) {
      action.setError("Enter a version number.");
      return;
    }
    const res = await action.run(
      (requestId) =>
        uploadDocumentVersionAtomic({
          meetingId: mid,
          documentRecordId: doc.id,
          documentId: doc.doc_id || doc.id,
          documentName: doc.doc_name,
          newVersion: newVersion.trim(),
          note,
          actorName: actor?.name || "Meeting Secretary",
          requestId,
        }),
      "Unable to upload new document version.",
    );
    if (res) {
      toast.success(`Uploaded version ${newVersion.trim()}.`);
      onClose();
    }
  };

  return (
    <AppModal
      open
      title="Upload New Document Version"
      subtitle={title}
      size="md"
      onClose={onClose}
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.busy}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={() => void handleUpload()} disabled={action.busy || meetingDocs.length === 0}>
            {action.busy ? "Uploading…" : "Upload Version"}
          </PrimaryButton>
        </>
      }
    >
      <ModalErrorBanner message={action.error} />
      <div className="space-y-3 text-sm">
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Document</span>
          <select
            value={selectedDocId}
            onChange={(e) => setSelectedDocId(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          >
            {meetingDocs.map((d) => (
              <option key={d.id} value={d.id}>
                {d.doc_name} (v{d.version})
              </option>
            ))}
          </select>
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">New Version Number</span>
          <input
            type="text"
            value={newVersion}
            onChange={(e) => setNewVersion(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Change Summary</span>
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

// ─── 7. Document Acknowledgements Modal ───────────────────────────────────────

export function DocumentAcknowledgementsModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const agendaReg = useAgendaRegistry();
  const agendaLinkReg = useMeetingAgendaLinkRegistry();
  const meetingDocLinkReg = useMeetingDocumentLinkRegistry();
  const agendaDocLinkReg = useAgendaDocumentLinkRegistry();
  const docReg = useDocumentRegistry();
  const docVerReg = useDocumentVersionRegistry();
  const packReg = useBoardPackRegistry();
  const ackReg = useDocumentAcknowledgementRegistry();

  const mid = meetingIdOf(meeting);
  const title = meetingTitleOf(meeting);
  const tenantId = meetingTenantOf(meeting);

  const localPack = useMemo(
    () => packReg.items.find((p) => p.related_meeting === mid),
    [packReg.items, mid],
  );

  const materials = useMemo(
    () =>
      readDocumentReadiness(
        mid,
        agendaReg.items,
        agendaLinkReg.items.filter((l) => l.meeting_id === mid),
        meetingDocLinkReg.items,
        agendaDocLinkReg.items,
        docReg.items,
        docVerReg.items,
      ),
    [mid, agendaReg.items, agendaLinkReg.items, meetingDocLinkReg.items, agendaDocLinkReg.items, docReg.items, docVerReg.items],
  );

  const docIds = useMemo(() => new Set(materials.map((m) => m.documentId)), [materials]);
  const meetingAcks = useMemo(
    () => ackReg.items.filter((a) => docIds.has(a.document_id)),
    [ackReg.items, docIds],
  );

  const [ackNote, setAckNote] = useState("");
  const [packAckCount, setPackAckCount] = useState<number | null>(null);
  const action = useIdempotentModalAction({
    actionKey: "acknowledge_document",
    recordId: localPack?.id ?? meetingRecordIdOf(meeting),
    tenantId,
  });

  useEffect(() => {
    if (!localPack?.id) return;
    let active = true;
    void readBoardPackAcknowledgements({ tenantId, packId: localPack.id })
      .then((receipt) => {
        if (active && receipt?.items) setPackAckCount(receipt.items.length);
      })
      .catch(() => {
        // Non-blocking enrichment
      });
    return () => {
      active = false;
    };
  }, [tenantId, localPack?.id]);

  const handleAck = async (docId: string, docVersion: string) => {
    const res = await action.run(
      async (requestId) => {
        const noteText = ackNote.trim() || String(meeting.ack_confidentiality_attestation ?? "");
        if (localPack?.id) {
          const packAck = await acknowledgeBoardPack({
            tenantId,
            packId: localPack.id,
            requestId,
            documentId: docId,
            version: docVersion,
            note: noteText,
          });
          if (packAck.viaRpc) {
            setPackAckCount((prev) => (prev === null ? 1 : prev + 1));
          }
          return packAck;
        }
        return { viaRpc: false };
      },
      "Unable to record document acknowledgement.",
    );
    if (res) {
      toast.success("Document acknowledgement recorded.");
    }
  };

  return (
    <AppModal
      open
      title="Document Acknowledgements"
      subtitle={title}
      size="lg"
      onClose={onClose}
      footer={<SecondaryButton onClick={onClose}>Close</SecondaryButton>}
    >
      <ModalErrorBanner message={action.error} />
      <div className="space-y-3 text-sm">
        <div className="flex items-center justify-between text-xs text-[var(--muted-foreground)]">
          <span>Materials tracked: {materials.length}</span>
          <span>
            Acknowledgements recorded: {packAckCount !== null ? packAckCount : meetingAcks.length}
          </span>
        </div>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Attestation Note</span>
          <input
            type="text"
            value={ackNote}
            onChange={(e) => setAckNote(e.target.value)}
            placeholder="Optional review attestation note"
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
        <div className="space-y-2">
          {materials.length === 0 ? (
            <p className="text-xs text-[var(--muted-foreground)]">No meeting materials attached yet.</p>
          ) : (
            materials.map((m) => (
              <div
                key={m.key}
                className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="truncate font-semibold text-[var(--foreground)]">
                    {m.title} (v{m.version})
                  </div>
                  <div className="text-[11px] text-[var(--muted-foreground)]">
                    {materialStatusLabel(m.status)}
                  </div>
                </div>
                <PrimaryButton
                  onClick={() => void handleAck(m.documentId, m.version)}
                  disabled={action.busy}
                >
                  Acknowledge
                </PrimaryButton>
              </div>
            ))
          )}
        </div>
      </div>
    </AppModal>
  );
}

// ─── 8. Meeting Reminders Modal ───────────────────────────────────────────────

export function MeetingRemindersModal({
  meeting,
  onClose,
}: {
  meeting: TableRow;
  onClose: () => void;
}) {
  const actor = useCurrentActor();
  const packReg = useBoardPackRegistry();
  const recordId = meetingRecordIdOf(meeting);
  const mid = meetingIdOf(meeting);
  const title = meetingTitleOf(meeting);
  const tenantId = meetingTenantOf(meeting);

  const localPack = useMemo(
    () => packReg.items.find((p) => p.related_meeting === mid),
    [packReg.items, mid],
  );

  const [targetScope, setTargetScope] = useState<"Pending RSVPs" | "All Participants" | "Unacknowledged Documents">("Pending RSVPs");
  const [hoursBefore, setHoursBefore] = useState(24);
  const [channel, setChannel] = useState("In-App + Email Queue");
  const [message, setMessage] = useState("Please review meeting materials and confirm your attendance.");

  const action = useIdempotentModalAction({
    actionKey: "send_reminders",
    recordId,
    tenantId,
  });

  const handleQueue = async () => {
    const res = await action.run(
      (requestId) =>
        queueMeetingReminderAtomic({
          tenantId,
          recordId,
          meetingId: mid,
          meetingTitle: title,
          hoursBefore,
          channel,
          targetScope,
          targetCount: 0,
          message,
          actorName: actor?.name || "Meeting Secretary",
          requestId,
          packId: localPack?.id ?? null,
        }),
      "Unable to queue meeting reminders.",
    );
    if (res) {
      toast.success("Meeting reminder queued.");
      onClose();
    }
  };

  return (
    <AppModal
      open
      title="Queue Meeting Reminders"
      subtitle={title}
      size="md"
      onClose={onClose}
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={action.busy}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={() => void handleQueue()} disabled={action.busy}>
            {action.busy ? "Queueing…" : "Queue Reminder"}
          </PrimaryButton>
        </>
      }
    >
      <ModalErrorBanner message={action.error} />
      <div className="space-y-3 text-sm">
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Target Audience</span>
          <select
            value={targetScope}
            onChange={(e) =>
              setTargetScope(
                e.target.value as "Pending RSVPs" | "All Participants" | "Unacknowledged Documents",
              )
            }
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          >
            <option value="Pending RSVPs">Pending RSVPs</option>
            <option value="All Participants">All Participants</option>
            <option value="Unacknowledged Documents">Unacknowledged Documents</option>
          </select>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block space-y-1">
            <span className="text-xs font-semibold">Hours Before Meeting</span>
            <input
              type="number"
              min={1}
              max={168}
              value={hoursBefore}
              onChange={(e) => setHoursBefore(Number(e.target.value) || 24)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-semibold">Channel</span>
            <select
              value={channel}
              onChange={(e) => setChannel(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
            >
              <option value="In-App + Email Queue">In-App + Email Queue</option>
              <option value="Email Queue">Email Queue</option>
              <option value="In-App Notification">In-App Notification</option>
            </select>
          </label>
        </div>
        <label className="block space-y-1">
          <span className="text-xs font-semibold">Reminder Message</span>
          <textarea
            rows={3}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </label>
      </div>
    </AppModal>
  );
}
