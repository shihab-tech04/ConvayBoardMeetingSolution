/**
 * Pre-Meeting Lifecycle Service (Batch 1 & Batch 2).
 *
 * Routes every authoritative pre-meeting workflow through the exact seven SQL
 * candidate `2a6fa141` RPC contracts:
 *   - convay_read_premeeting_roster
 *   - convay_premeeting_manage (queue, retry, read_invitations, read_my_rsvp, respond)
 *   - convay_confirm_premeeting_roster (p_expected_revision, p_expected_roster_hash, p_write)
 *   - convay_finalize_premeeting_roster (read, finalize, reopen)
 *   - convay_manage_meeting_pack (freeze, manifest, receipt, ack, read_ack)
 *   - convay_manage_meeting_reminders (queue, read, retry)
 *   - convay_read_meeting_readiness
 *
 * Fallback policy:
 * - Operations with authoritative workflow locks and NO compatible legacy equivalent
 *   (retry invitations, finalize/reopen roster, pack manifest/receipt, retry reminders)
 *   ALWAYS fail closed on rpc_unavailable.
 * - Explicitly compatible atomic batch paths (`convay_apply_entity_batch`) are retained
 *   ONLY for proven undeployed `PGRST202` (never on signature mismatch, auth denial,
 *   stale revision, check violation, or ambiguous error).
 */
import {
  preMeetingRpcService,
  type PreMeetingReadinessSnapshot,
  type PreMeetingReceipt,
  type PreMeetingRosterSnapshot,
} from "./preMeetingRpcService";
import {
  type AtomicBatchOp,
  commitAtomicBatch,
  deterministicToken,
  resolveMeetingTenantId,
  stableRecordId,
} from "./durableActionRecovery";

function requireRpcAvailable<T>(
  result: { status: "ok"; data: T } | { status: "rpc_unavailable"; rpc: string; reason: string },
  workflowLabel: string,
): T {
  if (result.status !== "ok") {
    throw new Error(
      `${workflowLabel} requires authoritative SQL RPC ${result.rpc}, which is not deployed on this environment.`,
    );
  }
  return result.data;
}

// ─── Roster Read & Confirmation / Finalization ────────────────────────────────

export async function readPreMeetingRoster(params: {
  tenantId?: string | null;
  recordId: string;
}): Promise<PreMeetingRosterSnapshot | null> {
  const res = await preMeetingRpcService.readRoster({
    tenantId: resolveMeetingTenantId(params.tenantId),
    recordId: params.recordId,
  });
  return res.status === "ok" ? res.data : null;
}

export async function readPreMeetingInvitations(params: {
  tenantId?: string | null;
  recordId: string;
}): Promise<PreMeetingReceipt | null> {
  const res = await preMeetingRpcService.managePreMeeting({
    action: "read_invitations",
    tenantId: resolveMeetingTenantId(params.tenantId),
    recordId: params.recordId,
    requestId: null,
    payload: {},
  });
  return res.status === "ok" ? res.data : null;
}

export async function readMyPreMeetingRsvp(params: {
  tenantId?: string | null;
  recordId: string;
}): Promise<PreMeetingReceipt | null> {
  const res = await preMeetingRpcService.managePreMeeting({
    action: "read_my_rsvp",
    tenantId: resolveMeetingTenantId(params.tenantId),
    recordId: params.recordId,
    requestId: null,
    payload: {},
  });
  return res.status === "ok" ? res.data : null;
}

// ─── Invitations Queue & Retry (MT-19) ────────────────────────────────────────

export interface QueueInvitationsParams {
  tenantId?: string | null;
  recordId: string;
  meetingId: string;
  meetingTitle: string;
  requestId: string;
  channel: string;
  note: string;
  actorName: string;
  participants: Array<{ id: string; participant_id: string; name: string }>;
  participantLinks: Array<{ id: string; invitation_status?: string }>;
  existingRsvps: Array<{ meeting_id: string; participant_id?: string; participant_name?: string }>;
  hasMeetingRecord: boolean;
}

export async function queueMeetingInvitationsAtomic(params: QueueInvitationsParams): Promise<{
  deliveryId: string;
  queuedCount: number;
  deliveryStatus: "Queued" | "Delivered";
  viaRpc: boolean;
}> {
  const cleanNote = params.note.trim();
  const deliveryId = stableRecordId("DLV-INV", params.meetingId, params.requestId);
  const tenantId = resolveMeetingTenantId(params.tenantId);

  const rpcRes = await preMeetingRpcService.managePreMeeting({
    action: "queue",
    tenantId,
    recordId: params.recordId || params.meetingId,
    requestId: params.requestId,
    payload: {
      channel: params.channel,
      note: cleanNote,
      delivery_id: deliveryId,
      participant_ids: params.participants.map((p) => p.participant_id || p.id),
      recipient_count: params.participants.length,
    },
  });

  if (rpcRes.status === "ok") {
    return {
      deliveryId: rpcRes.data.record_id || deliveryId,
      queuedCount: rpcRes.data.affected_count ?? params.participants.length,
      deliveryStatus: rpcRes.data.delivery_status === "Delivered" ? "Delivered" : "Queued",
      viaRpc: true,
    };
  }

  // Compatible atomic legacy batch ONLY on proven undeployed PGRST202.
  // Never marks invitation_status="sent" or sets invitation_sent_at while only queued.
  const now = new Date().toISOString();
  const ops: AtomicBatchOp[] = [];

  for (const p of params.participants) {
    const existing = params.existingRsvps.find(
      (r) =>
        r.meeting_id === params.meetingId &&
        (r.participant_id === p.participant_id || r.participant_name === p.name),
    );
    if (!existing) {
      const rsvpId = stableRecordId("RSV", `${params.meetingId}:${p.participant_id || p.id}`, params.requestId);
      ops.push({
        entity_key: "bms.rsvp",
        action: "create",
        record_id: rsvpId,
        payload: {
          id: rsvpId,
          rsvp_id: rsvpId,
          meeting_id: params.meetingId,
          meeting_title: params.meetingTitle,
          participant_id: p.participant_id,
          participant_name: p.name,
          response: "Pending",
          response_date: "",
          decline_reason: "",
          proxy_nominee: "",
          notes: cleanNote,
          request_id: params.requestId,
          created_at: now,
        },
      });
    }
  }

  for (const link of params.participantLinks) {
    if (
      link.invitation_status !== "responded" &&
      link.invitation_status !== "sent" &&
      link.invitation_status !== "queued"
    ) {
      ops.push({
        entity_key: "bms.meetingParticipantLinks",
        action: "update",
        record_id: link.id,
        payload: { invitation_status: "queued" },
      });
    }
  }

  ops.push({
    entity_key: "bms.delivery",
    action: "create",
    record_id: deliveryId,
    payload: {
      id: deliveryId,
      delivery_id: deliveryId,
      delivery_type: "invitation",
      meeting_id: params.meetingId,
      meeting_title: params.meetingTitle,
      channel: params.channel,
      recipient_count: String(params.participants.length),
      delivery_status: "Queued",
      notes: cleanNote,
      created_by: params.actorName || "Meeting Secretary",
      request_id: params.requestId,
      created_at: now,
    },
  });

  if (params.hasMeetingRecord && params.recordId) {
    ops.push({
      entity_key: "bms.meetings",
      action: "update",
      record_id: params.recordId,
      payload: {
        invitation_queued_at: now,
        invitation_delivery_status: "Queued",
        invitation_channel: params.channel,
        include_ics_notice_note: cleanNote,
      },
    });
  }

  await commitAtomicBatch(ops);
  return {
    deliveryId,
    queuedCount: params.participants.length,
    deliveryStatus: "Queued",
    viaRpc: false,
  };
}

/** Authoritative retry of queued/failed invitations (no generic registry fallback). */
export async function retryMeetingInvitations(params: {
  tenantId?: string | null;
  recordId: string;
  requestId: string;
  invitationIds?: string[];
  note?: string;
}): Promise<PreMeetingReceipt> {
  const res = await preMeetingRpcService.managePreMeeting({
    action: "retry",
    tenantId: resolveMeetingTenantId(params.tenantId),
    recordId: params.recordId,
    requestId: params.requestId,
    payload: {
      ...(params.invitationIds ? { invitation_ids: params.invitationIds } : {}),
      ...(params.note ? { note: params.note.trim() } : {}),
    },
  });
  return requireRpcAvailable(res, "Retrying meeting invitations");
}

// ─── RSVP Response (MT-20) ────────────────────────────────────────────────────

export async function updateParticipantRsvpAtomic(params: {
  tenantId?: string | null;
  recordId?: string;
  meetingId: string;
  requestId: string;
  rsvpId: string;
  response: string;
  declineReason: string;
  proxyNominee: string;
  participantId?: string;
  participantLink?: { id: string; invitation_status?: string };
}): Promise<{ viaRpc: boolean }> {
  const rpcRes = await preMeetingRpcService.managePreMeeting({
    action: "respond",
    tenantId: resolveMeetingTenantId(params.tenantId),
    recordId: params.recordId || params.meetingId,
    requestId: params.requestId,
    payload: {
      rsvp_id: params.rsvpId,
      participant_id: params.participantId,
      response: params.response,
      decline_reason: params.response === "Declined" ? params.declineReason.trim() : "",
      proxy_nominee: params.response === "Proxy" ? params.proxyNominee.trim() : "",
    },
  });
  if (rpcRes.status === "ok") return { viaRpc: true };

  const today = new Date().toISOString().slice(0, 10);
  const ops: AtomicBatchOp[] = [
    {
      entity_key: "bms.rsvp",
      action: "update",
      record_id: params.rsvpId,
      payload: {
        response: params.response,
        response_date: params.response === "Pending" ? "" : today,
        decline_reason: params.response === "Declined" ? params.declineReason.trim() : "",
        proxy_nominee: params.response === "Proxy" ? params.proxyNominee.trim() : "",
      },
    },
  ];

  if (params.participantId) {
    ops.push({
      entity_key: "bms.participants",
      action: "update",
      record_id: params.participantId,
      payload: {
        rsvp_status: params.response,
        ...(params.response === "Proxy" && params.proxyNominee.trim()
          ? { proxy_for: params.proxyNominee.trim() }
          : {}),
      },
    });
  }

  if (params.participantLink) {
    const revertedStatus =
      params.participantLink.invitation_status === "sent"
        ? "sent"
        : params.participantLink.invitation_status === "pending"
          ? "pending"
          : "queued";
    ops.push({
      entity_key: "bms.meetingParticipantLinks",
      action: "update",
      record_id: params.participantLink.id,
      payload: {
        invitation_status: params.response === "Pending" ? revertedStatus : "responded",
      },
    });
  }

  await commitAtomicBatch(ops);
  return { viaRpc: false };
}

// ─── External Invitee & Alternate (Atomic Batch) ──────────────────────────────

export async function addExternalInviteeAtomic(params: {
  meetingId: string;
  meetingTitle: string;
  requestId: string;
  name: string;
  email: string;
  organization: string;
  role: string;
}): Promise<{ participantId: string; rsvpId: string; viaRpc: boolean }> {
  const participantId = stableRecordId("EXT", params.meetingId, params.requestId);
  const rsvpId = stableRecordId("RSV-EXT", params.meetingId, params.requestId);
  const now = new Date().toISOString();

  await commitAtomicBatch([
    {
      entity_key: "bms.participants",
      action: "create",
      record_id: participantId,
      payload: {
        id: participantId,
        participant_id: participantId,
        meeting_id: params.meetingId,
        meeting_title: params.meetingTitle,
        name: params.name.trim(),
        designation: "External",
        organization: params.organization.trim(),
        role: params.role,
        attendance_requirement: "By Invitation",
        email: params.email.trim(),
        phone: "",
        rsvp_status: "Pending",
        attendance_status: "Not Yet",
        joined_at: "",
        left_at: "",
        proxy_for: "",
        conflict_declared: "No",
        request_id: params.requestId,
        created_at: now,
      },
    },
    {
      entity_key: "bms.rsvp",
      action: "create",
      record_id: rsvpId,
      payload: {
        id: rsvpId,
        rsvp_id: rsvpId,
        meeting_id: params.meetingId,
        meeting_title: params.meetingTitle,
        participant_id: participantId,
        participant_name: params.name.trim(),
        response: "Pending",
        response_date: "",
        decline_reason: "",
        proxy_nominee: "",
        notes: "External invitee",
        request_id: params.requestId,
        created_at: now,
      },
    },
  ]);

  return { participantId, rsvpId, viaRpc: false };
}

export async function assignAlternateAtomic(params: {
  meetingId: string;
  meetingTitle: string;
  requestId: string;
  originalParticipant: { participant_id: string; name: string; organization?: string };
  alternateName: string;
  matchingRsvpId?: string;
}): Promise<{ alternateId: string; viaRpc: boolean }> {
  const alternateId = stableRecordId("ALT", params.meetingId, params.requestId);
  const now = new Date().toISOString();

  const ops: AtomicBatchOp[] = [
    {
      entity_key: "bms.participants",
      action: "create",
      record_id: alternateId,
      payload: {
        id: alternateId,
        participant_id: alternateId,
        meeting_id: params.meetingId,
        meeting_title: params.meetingTitle,
        name: params.alternateName.trim(),
        designation: "Alternate",
        organization: String(params.originalParticipant.organization ?? ""),
        role: "Delegate",
        attendance_requirement: "Mandatory",
        email: "",
        phone: "",
        rsvp_status: "Accepted",
        attendance_status: "Not Yet",
        joined_at: "",
        left_at: "",
        proxy_for: params.originalParticipant.name,
        conflict_declared: "No",
        request_id: params.requestId,
        created_at: now,
      },
    },
  ];
  if (params.matchingRsvpId) {
    ops.push({
      entity_key: "bms.rsvp",
      action: "update",
      record_id: params.matchingRsvpId,
      payload: {
        response: "Proxy",
        response_date: now.slice(0, 10),
        proxy_nominee: params.alternateName.trim(),
      },
    });
  }
  await commitAtomicBatch(ops);
  return { alternateId, viaRpc: false };
}

// ─── Roster Confirmation, Finalization & Reopen (MT-21) ───────────────────────

export async function readRosterFinalization(params: {
  tenantId?: string | null;
  recordId: string;
}): Promise<PreMeetingReceipt | null> {
  const res = await preMeetingRpcService.finalizeRoster({
    action: "read",
    tenantId: resolveMeetingTenantId(params.tenantId),
    recordId: params.recordId,
    requestId: null,
  });
  return res.status === "ok" ? res.data : null;
}

export async function confirmParticipantRosterAtomic(params: {
  tenantId?: string | null;
  recordId: string;
  meetingId: string;
  requestId: string;
  actorName: string;
  note: string;
  overrideQuorum: boolean;
  expectedRevision?: number | null;
  expectedRosterHash?: string | null;
  write?: boolean;
  finalize?: boolean;
  confirmationId?: string | null;
}): Promise<{
  viaRpc: boolean;
  confirmationId?: string | null;
  revision?: number | null;
  rosterHash?: string | null;
}> {
  const tenantId = resolveMeetingTenantId(params.tenantId);
  const canonicalRecordId = params.recordId || params.meetingId;

  if (params.finalize) {
    const finRes = await preMeetingRpcService.finalizeRoster({
      action: "finalize",
      tenantId,
      recordId: canonicalRecordId,
      requestId: params.requestId,
      expectedRevision: params.expectedRevision ?? null,
      confirmationId: params.confirmationId ?? null,
      reason: params.note.trim() || null,
    });
    const receipt = requireRpcAvailable(finRes, "Finalizing the pre-meeting roster");
    return {
      viaRpc: true,
      confirmationId: receipt.confirmation_id,
      revision: receipt.revision,
      rosterHash: receipt.roster_hash,
    };
  }

  let expectedRevision = params.expectedRevision ?? null;
  let expectedRosterHash = params.expectedRosterHash ?? null;

  if (expectedRevision === null && expectedRosterHash === null) {
    const snapshot = await preMeetingRpcService.readRoster({
      tenantId,
      recordId: canonicalRecordId,
    });
    if (snapshot.status === "ok") {
      expectedRevision = snapshot.data.revision;
      expectedRosterHash = snapshot.data.roster_hash;
    }
  }

  const rpcRes = await preMeetingRpcService.confirmRoster({
    tenantId,
    recordId: canonicalRecordId,
    requestId: params.requestId,
    expectedRevision,
    expectedRosterHash,
    write: params.write ?? true,
  });

  if (rpcRes.status === "ok") {
    return {
      viaRpc: true,
      confirmationId: rpcRes.data.confirmation_id,
      revision: rpcRes.data.revision,
      rosterHash: rpcRes.data.roster_hash,
    };
  }

  // Dry-run confirmation check has no legacy registry write equivalent.
  if (params.write === false) {
    throw new Error(
      "Roster confirmation dry-run requires authoritative SQL RPC convay_confirm_premeeting_roster.",
    );
  }

  // Compatible atomic legacy batch ONLY when RPC is genuinely undeployed (PGRST202).
  const now = new Date().toISOString();
  await commitAtomicBatch([
    {
      entity_key: "bms.meetings",
      action: "update",
      record_id: canonicalRecordId,
      payload: {
        confirmed_roster_at: now,
        confirmed_roster_by: params.actorName || "Meeting Secretary",
        roster_confirmation_note: params.note.trim(),
      },
    },
  ]);
  return { viaRpc: false };
}

export async function reopenParticipantRoster(params: {
  tenantId?: string | null;
  recordId: string;
  requestId: string;
  expectedRevision?: number | null;
  confirmationId?: string | null;
  reason: string;
}): Promise<PreMeetingReceipt> {
  const cleanReason = params.reason.trim();
  if (cleanReason.length < 5) {
    throw new Error("Provide a reason (at least 5 characters) to reopen a finalized roster.");
  }
  const res = await preMeetingRpcService.finalizeRoster({
    action: "reopen",
    tenantId: resolveMeetingTenantId(params.tenantId),
    recordId: params.recordId,
    requestId: params.requestId,
    expectedRevision: params.expectedRevision ?? null,
    confirmationId: params.confirmationId ?? null,
    reason: cleanReason,
  });
  return requireRpcAvailable(res, "Reopening a finalized pre-meeting roster");
}

// ─── Documents, Board Pack & Acknowledgements (MT-22 / MT-23) ─────────────────

export async function addMeetingDocumentAtomic(params: {
  meetingId: string;
  requestId: string;
  docName: string;
  docType: string;
  owner: string;
  confidentiality: string;
  displayOrder: number;
}): Promise<{ docId: string; linkId: string; viaRpc: boolean }> {
  const docId = stableRecordId("DOC", params.meetingId, params.requestId);
  const linkId = stableRecordId("MDL", params.meetingId, params.requestId);
  const docNumber = `DOC-REF-${deterministicToken(`NUM:${params.meetingId}`, params.requestId)}`;
  const now = new Date().toISOString();
  const cleanOwner = params.owner.trim() || "Meeting Secretary";

  await commitAtomicBatch([
    {
      entity_key: "bms.documents",
      action: "create",
      record_id: docId,
      payload: {
        id: docId,
        doc_id: docId,
        doc_name: params.docName.trim(),
        doc_number: docNumber,
        doc_type: params.docType,
        related_meeting: params.meetingId,
        related_agenda: "",
        owner: cleanOwner,
        version: "1.0",
        confidentiality: params.confidentiality,
        effective_date: now.slice(0, 10),
        expiry_date: "",
        acknowledgement_required: "No",
        approval_status: "Draft",
        request_id: params.requestId,
        created_at: now,
      },
    },
    {
      entity_key: "bms.meetingDocumentLinks",
      action: "create",
      record_id: linkId,
      payload: {
        id: linkId,
        meeting_id: params.meetingId,
        document_id: docId,
        version: "1.0",
        source: "additional",
        display_order: params.displayOrder,
        added_by: cleanOwner,
        added_at: now,
        request_id: params.requestId,
      },
    },
  ]);

  return { docId, linkId, viaRpc: false };
}

export async function uploadDocumentVersionAtomic(params: {
  meetingId: string;
  documentRecordId: string;
  documentId: string;
  documentName: string;
  newVersion: string;
  note: string;
  actorName: string;
  requestId: string;
}): Promise<{ versionId: string; viaRpc: boolean }> {
  const versionId = stableRecordId("DV", params.documentId, params.requestId);
  const now = new Date().toISOString();

  await commitAtomicBatch([
    {
      entity_key: "bms.documentVersions",
      action: "create",
      record_id: versionId,
      payload: {
        id: versionId,
        version_id: versionId,
        document_id: params.documentId,
        document_name: params.documentName,
        version_number: params.newVersion,
        change_summary: params.note.trim() || `Uploaded version ${params.newVersion}`,
        created_by: params.actorName || "Meeting Secretary",
        created_at: now,
        approval_status: "Draft",
        request_id: params.requestId,
      },
    },
    {
      entity_key: "bms.documents",
      action: "update",
      record_id: params.documentRecordId,
      payload: {
        version: params.newVersion,
        current_version_id: versionId,
        approval_status: "Draft",
      },
    },
  ]);

  return { versionId, viaRpc: false };
}

export async function publishBoardPackAtomic(params: {
  tenantId?: string | null;
  meetingId: string;
  meetingTitle: string;
  packId: string;
  requestId: string;
  attachedCount: number;
  accessPolicy: string;
  notifyRecipients: boolean;
  distributionNote: string;
  actorName: string;
}): Promise<{ deliveryId?: string; viaRpc: boolean }> {
  const deliveryId = params.notifyRecipients
    ? stableRecordId("DLV-BPK", params.packId, params.requestId)
    : undefined;

  const rpcRes = await preMeetingRpcService.manageMeetingPack({
    action: "freeze",
    tenantId: resolveMeetingTenantId(params.tenantId),
    packId: params.packId,
    requestId: params.requestId,
    payload: {
      meeting_id: params.meetingId,
      access_policy: params.accessPolicy,
      document_count: params.attachedCount,
      notify_recipients: params.notifyRecipients,
      distribution_note: params.distributionNote,
      ...(deliveryId ? { delivery_id: deliveryId } : {}),
    },
  });
  if (rpcRes.status === "ok") return { deliveryId, viaRpc: true };

  // Compatible atomic legacy batch ONLY on proven undeployed PGRST202.
  const now = new Date().toISOString();
  const ops: AtomicBatchOp[] = [
    {
      entity_key: "bms.boardpacks",
      action: "update",
      record_id: params.packId,
      payload: {
        approval_status: "Published",
        publication_date: now.slice(0, 10),
        access_policy: params.accessPolicy,
        document_count: String(params.attachedCount),
      },
    },
  ];

  if (deliveryId) {
    ops.push({
      entity_key: "bms.delivery",
      action: "create",
      record_id: deliveryId,
      payload: {
        id: deliveryId,
        delivery_id: deliveryId,
        delivery_type: "board_pack_published",
        meeting_id: params.meetingId,
        meeting_title: params.meetingTitle,
        board_pack_id: params.packId,
        channel: "In-App Notification",
        delivery_status: "Queued",
        notes: params.distributionNote,
        created_by: params.actorName || "Meeting Secretary",
        request_id: params.requestId,
        created_at: now,
      },
    });
  }

  await commitAtomicBatch(ops);
  return { deliveryId, viaRpc: false };
}

export async function readBoardPackManifest(params: {
  tenantId?: string | null;
  packId: string;
}): Promise<PreMeetingReceipt> {
  const res = await preMeetingRpcService.manageMeetingPack({
    action: "manifest",
    tenantId: resolveMeetingTenantId(params.tenantId),
    packId: params.packId,
    requestId: null,
    payload: {},
  });
  return requireRpcAvailable(res, "Reading the frozen board pack manifest");
}

export async function recordBoardPackReceipt(params: {
  tenantId?: string | null;
  packId: string;
  requestId: string;
  payload?: Record<string, unknown>;
}): Promise<PreMeetingReceipt> {
  const res = await preMeetingRpcService.manageMeetingPack({
    action: "receipt",
    tenantId: resolveMeetingTenantId(params.tenantId),
    packId: params.packId,
    requestId: params.requestId,
    payload: params.payload ?? {},
  });
  return requireRpcAvailable(res, "Recording a board pack receipt");
}

export async function acknowledgeBoardPack(params: {
  tenantId?: string | null;
  packId: string;
  requestId: string;
  note?: string;
  documentId?: string;
  version?: string;
}): Promise<{ viaRpc: boolean; receipt?: PreMeetingReceipt }> {
  const res = await preMeetingRpcService.manageMeetingPack({
    action: "ack",
    tenantId: resolveMeetingTenantId(params.tenantId),
    packId: params.packId,
    requestId: params.requestId,
    payload: {
      ...(params.documentId ? { document_id: params.documentId } : {}),
      ...(params.version ? { version: params.version } : {}),
      ...(params.note ? { note: params.note.trim() } : {}),
    },
  });
  if (res.status === "ok") return { viaRpc: true, receipt: res.data };
  return { viaRpc: false };
}

export async function readBoardPackAcknowledgements(params: {
  tenantId?: string | null;
  packId: string;
}): Promise<PreMeetingReceipt | null> {
  const res = await preMeetingRpcService.manageMeetingPack({
    action: "read_ack",
    tenantId: resolveMeetingTenantId(params.tenantId),
    packId: params.packId,
    requestId: null,
    payload: {},
  });
  return res.status === "ok" ? res.data : null;
}

// ─── Reminders Queue, Read & Retry (MT-24) ────────────────────────────────────

export async function readMeetingReminders(params: {
  tenantId?: string | null;
  recordId: string;
}): Promise<PreMeetingReceipt | null> {
  const res = await preMeetingRpcService.manageMeetingReminders({
    action: "read",
    tenantId: resolveMeetingTenantId(params.tenantId),
    recordId: params.recordId,
    requestId: null,
    payload: {},
  });
  return res.status === "ok" ? res.data : null;
}

export async function queueMeetingReminderAtomic(params: {
  tenantId?: string | null;
  recordId: string;
  meetingId: string;
  meetingTitle: string;
  hoursBefore: number;
  channel: string;
  targetScope: string;
  targetCount: number;
  message: string;
  actorName: string;
  requestId: string;
}): Promise<{ deliveryId: string; viaRpc: boolean }> {
  const deliveryId = stableRecordId("DLV-REM", params.meetingId, params.requestId);

  const rpcRes = await preMeetingRpcService.manageMeetingReminders({
    action: "queue",
    tenantId: resolveMeetingTenantId(params.tenantId),
    recordId: params.recordId || params.meetingId,
    requestId: params.requestId,
    payload: {
      delivery_id: deliveryId,
      hours_before: params.hoursBefore,
      channel: params.channel,
      target_scope: params.targetScope,
      recipient_count: params.targetCount,
      message: params.message.trim(),
    },
  });
  if (rpcRes.status === "ok") return { deliveryId, viaRpc: true };

  // Compatible atomic legacy batch ONLY on proven undeployed PGRST202.
  const now = new Date().toISOString();
  await commitAtomicBatch([
    {
      entity_key: "bms.meetings",
      action: "update",
      record_id: params.recordId,
      payload: {
        reminder_enabled: true,
        reminder_hours_before: params.hoursBefore,
        reminder_channels: params.channel,
        last_reminder_queued_at: now,
      },
    },
    {
      entity_key: "bms.delivery",
      action: "create",
      record_id: deliveryId,
      payload: {
        id: deliveryId,
        delivery_id: deliveryId,
        delivery_type: "reminder",
        meeting_id: params.meetingId,
        meeting_title: params.meetingTitle,
        target_scope: params.targetScope,
        recipient_count: String(params.targetCount),
        scheduled_hours_before: String(params.hoursBefore),
        channel: params.channel,
        delivery_status: "Queued",
        notes: params.message.trim(),
        created_by: params.actorName || "Meeting Secretary",
        request_id: params.requestId,
        created_at: now,
      },
    },
  ]);

  return { deliveryId, viaRpc: false };
}

export async function retryMeetingReminder(params: {
  tenantId?: string | null;
  recordId: string;
  requestId: string;
  reminderId?: string;
}): Promise<PreMeetingReceipt> {
  const res = await preMeetingRpcService.manageMeetingReminders({
    action: "retry",
    tenantId: resolveMeetingTenantId(params.tenantId),
    recordId: params.recordId,
    requestId: params.requestId,
    payload: params.reminderId ? { reminder_id: params.reminderId } : {},
  });
  return requireRpcAvailable(res, "Retrying a queued meeting reminder");
}

// ─── Readiness Read (MT-25) ───────────────────────────────────────────────────

export async function readMeetingReadiness(params: {
  tenantId?: string | null;
  recordId: string;
}): Promise<PreMeetingReadinessSnapshot | null> {
  const res = await preMeetingRpcService.readReadiness({
    tenantId: resolveMeetingTenantId(params.tenantId),
    recordId: params.recordId,
  });
  return res.status === "ok" ? res.data : null;
}
