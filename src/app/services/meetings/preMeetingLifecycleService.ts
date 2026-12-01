/**
 * Pre-Meeting Lifecycle Service (SQL Candidate 627d6d3d / 3c344c44).
 *
 * Routes every authoritative pre-meeting workflow through the exact seven SQL
 * RPC contracts with exact identifier-only recipient validation, authoritative
 * board pack acknowledgement evidence, and persisted meeting schedule timing.
 */
import {
  preMeetingRpcService,
  readEntityRecordMeta,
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

function formatUtcSecondsIso(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function parseTimezoneOffsetMinutes(tzRaw: string): number {
  const match = tzRaw.match(/(?:GMT|UTC)\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?/i);
  if (!match) return 0;
  const sign = match[1] === "-" ? -1 : 1;
  const hours = Number(match[2]) || 0;
  const mins = Number(match[3]) || 0;
  return sign * (hours * 60 + mins);
}

// ─── Roster Read & Invitations / RSVP Read ────────────────────────────────────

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
  participants: Array<{ id: string; participant_id: string; name: string; user_id?: string }>;
  participantLinks: Array<{ id: string; invitation_status?: string; user_id?: string }>;
  existingRsvps: Array<{ meeting_id: string; participant_id?: string; participant_name?: string }>;
  hasMeetingRecord: boolean;
  meetingRevision?: number | null;
  userIds?: string[];
}

export async function queueMeetingInvitationsAtomic(params: QueueInvitationsParams): Promise<{
  deliveryId: string;
  queuedCount: number;
  deliveryStatus: "Queued" | "Delivered";
  viaRpc: boolean;
}> {
  const deliveryId = stableRecordId("DLV-INV", params.meetingId, params.requestId);
  const canonicalRecordId = params.recordId || params.meetingId;
  const tenantId = resolveMeetingTenantId(params.tenantId);

  let meetingRevision =
    typeof params.meetingRevision === "number" && params.meetingRevision >= 1
      ? Math.trunc(params.meetingRevision)
      : null;
  let userIds = Array.isArray(params.userIds)
    ? params.userIds.map((u) => String(u).trim()).filter(Boolean)
    : [];

  const rosterRes = await preMeetingRpcService.readRoster({
    tenantId,
    recordId: canonicalRecordId,
  });
  const roster = requireRpcAvailable(rosterRes, "Reading pre-meeting roster for invitation queue");
  if (meetingRevision === null) {
    meetingRevision = roster.revision ?? null;
    if (meetingRevision === null) {
      throw new Error("Meeting revision required for invitation queue.");
    }
  }

  const rosterParticipants = roster.participants ?? [];

  if (userIds.length === 0) {
    if (!Array.isArray(params.participants) || params.participants.length === 0) {
      throw new Error("No invitation participants specified.");
    }
    const matched: string[] = [];
    for (const p of params.participants) {
      const key = (p.user_id || p.participant_id || p.id || "").trim();
      if (!key) {
        throw new Error(`Unknown or unmapped invitation recipient: ${p.name || "(missing ID)"}`);
      }
      const found = rosterParticipants.find(
        (rp) =>
          String(rp.participant_id ?? "") === key ||
          String(rp.user_id ?? "") === key ||
          String(rp.link_id ?? "") === key,
      );
      if (found) {
        const uid = String(found.user_id ?? found.participant_id ?? "").trim();
        if (uid) matched.push(uid);
        else throw new Error(`Unknown or unmapped invitation recipient: ${key}`);
      } else {
        throw new Error(`Unknown or unmapped invitation recipient: ${key}`);
      }
    }
    userIds = matched;
  } else {
    // Validate explicit userIds against roster
    for (const uid of userIds) {
      const exists = rosterParticipants.some(
        (rp) =>
          String(rp.user_id ?? "") === uid ||
          String(rp.participant_id ?? "") === uid,
      );
      if (!exists) {
        throw new Error(`Unknown or unmapped invitation recipient: ${uid}`);
      }
    }
  }

  if (userIds.length === 0) {
    throw new Error("No valid invitation recipients matched on roster.");
  }

  const uniqueUserIds = Array.from(new Set(userIds)).sort();

  const rpcRes = await preMeetingRpcService.managePreMeeting({
    action: "queue",
    tenantId,
    recordId: canonicalRecordId,
    requestId: params.requestId,
    payload: {
      meeting_revision: meetingRevision,
      user_ids: uniqueUserIds,
    },
  });

  const receipt = requireRpcAvailable(rpcRes, "Queueing meeting invitations");
  const firstItem = receipt.items?.[0];
  return {
    deliveryId:
      (typeof firstItem?.id === "string" && firstItem.id) || receipt.record_id || deliveryId,
    queuedCount: receipt.items?.length ?? receipt.affected_count ?? uniqueUserIds.length,
    deliveryStatus: receipt.delivery_status === "Delivered" ? "Delivered" : "Queued",
    viaRpc: true,
  };
}

/** Authoritative retry of queued/failed invitations (no synthetic UUIDs or fabricated revisions). */
export async function retryMeetingInvitations(params: {
  tenantId?: string | null;
  recordId: string;
  requestId: string;
  outboxId?: string;
  revision?: number;
  meetingRevision?: number;
  invitationIds?: string[];
  note?: string;
}): Promise<PreMeetingReceipt> {
  const tenantId = resolveMeetingTenantId(params.tenantId);
  let meetingRevision =
    typeof params.meetingRevision === "number" && params.meetingRevision >= 1
      ? Math.trunc(params.meetingRevision)
      : null;
  let outboxId = (params.outboxId || params.invitationIds?.[0] || "").trim();
  let outboxRevision =
    typeof params.revision === "number" && params.revision >= 1
      ? Math.trunc(params.revision)
      : null;

  if (meetingRevision === null) {
    const rosterRes = await preMeetingRpcService.readRoster({
      tenantId,
      recordId: params.recordId,
    });
    const roster = requireRpcAvailable(rosterRes, "Reading roster revision for invitation retry");
    meetingRevision = roster.revision;
  }

  if (!outboxId || outboxRevision === null) {
    const invRes = await preMeetingRpcService.managePreMeeting({
      action: "read_invitations",
      tenantId,
      recordId: params.recordId,
      requestId: null,
      payload: {},
    });
    const invReceipt = requireRpcAvailable(invRes, "Reading invitation outbox for retry");
    const items = Array.isArray(invReceipt.items) ? invReceipt.items : [];
    const target =
      items.find((it) => it.state === "failed" || it.status === "failed") ?? items[0];
    if (!outboxId && typeof target?.id === "string") {
      outboxId = target.id.trim();
    }
    if (outboxRevision === null && target?.revision !== undefined) {
      const parsedRev = Number(target.revision);
      if (Number.isFinite(parsedRev) && parsedRev >= 1) {
        outboxRevision = Math.trunc(parsedRev);
      }
    }
  }

  if (meetingRevision === null) {
    throw new Error("Persisted meeting revision is required to retry invitations.");
  }
  if (!outboxId || outboxRevision === null) {
    throw new Error("Persisted invitation outbox ID and revision are required to retry.");
  }

  const res = await preMeetingRpcService.managePreMeeting({
    action: "retry",
    tenantId,
    recordId: params.recordId,
    requestId: params.requestId,
    payload: {
      meeting_revision: meetingRevision,
      outbox_id: outboxId,
      revision: outboxRevision,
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
  meetingRevision?: number | null;
  rsvpRevision?: number | null;
}): Promise<{ viaRpc: boolean; rsvpRevision?: number; meetingRevision?: number }> {
  const tenantId = resolveMeetingTenantId(params.tenantId);
  const canonicalRecordId = params.recordId || params.meetingId;

  let meetingRevision =
    typeof params.meetingRevision === "number" && params.meetingRevision >= 1
      ? Math.trunc(params.meetingRevision)
      : null;
  let rsvpRevision =
    typeof params.rsvpRevision === "number" && params.rsvpRevision >= 1
      ? Math.trunc(params.rsvpRevision)
      : null;

  if (meetingRevision === null || rsvpRevision === null) {
    const myRsvpRes = await preMeetingRpcService.managePreMeeting({
      action: "read_my_rsvp",
      tenantId,
      recordId: canonicalRecordId,
      requestId: null,
      payload: {},
    });
    const myRsvp = requireRpcAvailable(myRsvpRes, "Reading current RSVP state");
    if (meetingRevision === null) {
      const mRev = Number(myRsvp.raw.meeting_revision ?? myRsvp.revision ?? 0);
      if (Number.isFinite(mRev) && mRev >= 1) meetingRevision = Math.trunc(mRev);
    }
    if (rsvpRevision === null) {
      const rRev = Number(myRsvp.raw.rsvp_revision ?? 0);
      if (Number.isFinite(rRev) && rRev >= 1) {
        rsvpRevision = Math.trunc(rRev);
      } else if (params.rsvpId) {
        const rsvpMeta = await readEntityRecordMeta("bms.rsvp", params.rsvpId, tenantId);
        if (rsvpMeta?.revision) rsvpRevision = rsvpMeta.revision;
      }
    }
  }

  if (meetingRevision === null || rsvpRevision === null) {
    throw new Error("Authoritative meeting and RSVP revisions are required to respond.");
  }

  const respondPayload: Record<string, unknown> = {
    meeting_revision: meetingRevision,
    rsvp_revision: rsvpRevision,
    response: params.response,
    ...(params.response === "Declined" && params.declineReason.trim()
      ? { decline_reason: params.declineReason.trim() }
      : {}),
  };

  const rpcRes = await preMeetingRpcService.managePreMeeting({
    action: "respond",
    tenantId,
    recordId: canonicalRecordId,
    requestId: params.requestId,
    payload: respondPayload,
  });

  const receipt = requireRpcAvailable(rpcRes, "Recording participant RSVP response");
  if (
    typeof receipt.raw.response === "string" &&
    receipt.raw.response !== params.response
  ) {
    throw new Error("convay_premeeting_manage(respond) did not confirm the requested RSVP state.");
  }

  return {
    viaRpc: true,
    rsvpRevision:
      typeof receipt.raw.rsvp_revision === "number" ? receipt.raw.rsvp_revision : undefined,
    meetingRevision:
      typeof receipt.raw.meeting_revision === "number" ? receipt.raw.meeting_revision : undefined,
  };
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

  if (expectedRevision === null || expectedRosterHash === null) {
    const dryView = await preMeetingRpcService.confirmRoster({
      tenantId,
      recordId: canonicalRecordId,
      requestId: null,
      expectedRevision: null,
      expectedRosterHash: null,
      write: false,
    });
    if (dryView.status === "ok") {
      if (expectedRevision === null) expectedRevision = dryView.data.revision ?? null;
      if (expectedRosterHash === null) expectedRosterHash = dryView.data.roster_hash ?? null;
    } else {
      const snapshot = await preMeetingRpcService.readRoster({
        tenantId,
        recordId: canonicalRecordId,
      });
      if (snapshot.status === "ok") {
        if (expectedRevision === null) expectedRevision = snapshot.data.revision;
        if (expectedRosterHash === null) expectedRosterHash = snapshot.data.roster_hash;
      }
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

  const receipt = requireRpcAvailable(
    rpcRes,
    params.write === false
      ? "Roster confirmation dry-run"
      : "Confirming the pre-meeting participant roster",
  );
  return {
    viaRpc: true,
    confirmationId: receipt.confirmation_id,
    revision: receipt.revision,
    rosterHash: receipt.roster_hash,
  };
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
  expectedRevision?: number | null;
  reviewDeadline?: string | null;
}): Promise<{ deliveryId?: string; freezeId?: string; frozenRevision?: number | null; viaRpc: boolean }> {
  const deliveryId = params.notifyRecipients
    ? stableRecordId("DLV-BPK", params.packId, params.requestId)
    : undefined;

  let expectedRevision =
    typeof params.expectedRevision === "number" && params.expectedRevision >= 1
      ? Math.trunc(params.expectedRevision)
      : null;
  let reviewDeadline =
    typeof params.reviewDeadline === "string" && params.reviewDeadline.trim()
      ? params.reviewDeadline.trim()
      : undefined;
  let resolvedTenantId = resolveMeetingTenantId(params.tenantId);

  if (expectedRevision === null || !reviewDeadline) {
    const packMeta = await readEntityRecordMeta("bms.boardpacks", params.packId, params.tenantId);
    if (packMeta) {
      if (expectedRevision === null) expectedRevision = packMeta.revision;
      if (resolvedTenantId === null && packMeta.tenant_id) {
        resolvedTenantId = packMeta.tenant_id;
      }
      if (
        !reviewDeadline &&
        typeof packMeta.payload.review_deadline === "string" &&
        packMeta.payload.review_deadline.trim()
      ) {
        reviewDeadline = packMeta.payload.review_deadline.trim();
      }
    }
  }

  if (expectedRevision === null) {
    throw new Error("Persisted board pack revision is required to freeze and publish.");
  }

  const rpcRes = await preMeetingRpcService.manageMeetingPack({
    action: "freeze",
    tenantId: resolvedTenantId,
    packId: params.packId,
    requestId: params.requestId,
    payload: {
      expected_revision: expectedRevision,
      ...(reviewDeadline ? { review_deadline: reviewDeadline } : {}),
    },
  });

  const receipt = requireRpcAvailable(rpcRes, "Freezing and publishing the board pack");
  return {
    deliveryId,
    freezeId: typeof receipt.raw.freezeId === "string" ? receipt.raw.freezeId : undefined,
    frozenRevision: receipt.revision,
    viaRpc: true,
  };
}

export async function readBoardPackManifest(params: {
  tenantId?: string | null;
  packId: string;
  requestId?: string | null;
}): Promise<PreMeetingReceipt> {
  const res = await preMeetingRpcService.manageMeetingPack({
    action: "manifest",
    tenantId: resolveMeetingTenantId(params.tenantId),
    packId: params.packId,
    requestId: params.requestId ?? null,
    payload: {},
  });
  return requireRpcAvailable(res, "Reading the frozen board pack manifest");
}

export async function recordBoardPackReceipt(params: {
  tenantId?: string | null;
  packId: string;
  requestId: string;
  manifestId?: string;
  payload?: Record<string, unknown>;
}): Promise<PreMeetingReceipt> {
  const res = await preMeetingRpcService.manageMeetingPack({
    action: "receipt",
    tenantId: resolveMeetingTenantId(params.tenantId),
    packId: params.packId,
    requestId: params.requestId,
    payload: {
      ...(params.manifestId ? { manifest_id: params.manifestId } : {}),
      ...(params.payload ?? {}),
    },
  });
  return requireRpcAvailable(res, "Recording a board pack receipt");
}

export async function acknowledgeBoardPack(params: {
  tenantId?: string | null;
  packId: string;
  requestId: string;
  manifestId?: string;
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
      ...(params.manifestId ? { manifest_id: params.manifestId } : {}),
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
  meetingRevision?: number | null;
  userIds?: string[];
  scheduledFor?: string | null;
  packId?: string | null;
}): Promise<{ deliveryId: string; viaRpc: boolean }> {
  const deliveryId = stableRecordId("DLV-REM", params.meetingId, params.requestId);
  const canonicalRecordId = params.recordId || params.meetingId;
  const tenantId = resolveMeetingTenantId(params.tenantId);

  let meetingRevision =
    typeof params.meetingRevision === "number" && params.meetingRevision >= 1
      ? Math.trunc(params.meetingRevision)
      : null;
  let userIds = Array.isArray(params.userIds)
    ? params.userIds.map((u) => String(u).trim()).filter(Boolean)
    : [];

  const rosterRes = await preMeetingRpcService.readRoster({
    tenantId,
    recordId: canonicalRecordId,
  });
  const roster = requireRpcAvailable(rosterRes, "Reading pre-meeting roster for reminder queue");
  if (meetingRevision === null) {
    meetingRevision = roster.revision ?? null;
    if (meetingRevision === null) {
      throw new Error("Meeting revision required for reminder queue.");
    }
  }

  const rosterParticipants = roster.participants ?? [];
  if (userIds.length === 0) {
    if (params.targetScope === "Pending RSVPs") {
      userIds = rosterParticipants
        .filter((p) => String(p.response ?? "Pending").toLowerCase() === "pending")
        .map((p) => String(p.user_id ?? p.participant_id ?? "").trim())
        .filter(Boolean);
    } else if (params.targetScope === "Unacknowledged Documents") {
      const candidatePackId = params.packId?.trim() || `BPK-${canonicalRecordId}`;
      const ackReceipt = await readBoardPackAcknowledgements({ tenantId, packId: candidatePackId });
      const acknowledgedActors = new Set<string>();
      const collectAcks = (entries: unknown) => {
        if (!Array.isArray(entries)) return;
        for (const entry of entries) {
          if (!entry || typeof entry !== "object") continue;
          const row = entry as Record<string, unknown>;
          if (typeof row.user_id === "string" && row.user_id.trim()) acknowledgedActors.add(row.user_id.trim());
          if (typeof row.actor === "string" && row.actor.trim()) acknowledgedActors.add(row.actor.trim());
          if (typeof row.participant_id === "string" && row.participant_id.trim()) acknowledgedActors.add(row.participant_id.trim());
        }
      };
      collectAcks(ackReceipt?.items);
      collectAcks((ackReceipt?.raw as Record<string, unknown> | undefined)?.acknowledgements);

      userIds = rosterParticipants
        .filter((p) => {
          const uid = String(p.user_id ?? "").trim();
          const pid = String(p.participant_id ?? "").trim();
          const isAcked = (uid && acknowledgedActors.has(uid)) || (pid && acknowledgedActors.has(pid));
          return !isAcked;
        })
        .map((p) => String(p.user_id ?? p.participant_id ?? "").trim())
        .filter(Boolean);
    } else {
      userIds = rosterParticipants
        .map((p) => String(p.user_id ?? p.participant_id ?? "").trim())
        .filter(Boolean);
    }
  }

  if (userIds.length === 0) {
    throw new Error(
      `Empty target audience for reminder scope "${params.targetScope}". No queue mutation or success receipt.`,
    );
  }

  let scheduledFor =
    typeof params.scheduledFor === "string" && params.scheduledFor.trim()
      ? params.scheduledFor.trim().replace(/\.\d{3}Z$/, "Z")
      : "";

  if (!scheduledFor) {
    const meetingMeta = await readEntityRecordMeta("bms.meetings", canonicalRecordId, tenantId);
    const meetingDate =
      typeof meetingMeta?.payload?.meeting_date === "string"
        ? meetingMeta.payload.meeting_date.trim()
        : "";
    const rawStartTime =
      typeof meetingMeta?.payload?.start_time === "string"
        ? meetingMeta.payload.start_time.trim()
        : "";
    const tzLabel =
      typeof meetingMeta?.payload?.time_zone === "string"
        ? meetingMeta.payload.time_zone.trim()
        : typeof meetingMeta?.payload?.timezone === "string"
          ? meetingMeta.payload.timezone.trim()
          : "UTC";

    if (/^\d{4}-\d{2}-\d{2}$/.test(meetingDate.slice(0, 10))) {
      const timeMatch = rawStartTime.match(/(\d{2}:\d{2}(?::\d{2})?)/);
      const timePart = timeMatch
        ? timeMatch[1].length === 5
          ? `${timeMatch[1]}:00`
          : timeMatch[1]
        : "09:00:00";
      const utcLocalMs = Date.parse(`${meetingDate.slice(0, 10)}T${timePart}Z`);
      if (!Number.isFinite(utcLocalMs)) {
        throw new Error("Persisted meeting schedule timestamp is invalid for reminder scheduling.");
      }
      const offsetMs = parseTimezoneOffsetMinutes(tzLabel) * 60_000;
      const actualStartUtcMs = utcLocalMs - offsetMs;
      const leadMs = Math.max(1, Number(params.hoursBefore) || 24) * 3_600_000;
      scheduledFor = formatUtcSecondsIso(actualStartUtcMs - leadMs);
    } else {
      throw new Error(
        "Meeting schedule required for reminder scheduling. Cannot invent reminder time.",
      );
    }
  }

  const uniqueUserIds = Array.from(new Set(userIds)).sort();

  const rpcRes = await preMeetingRpcService.manageMeetingReminders({
    action: "queue",
    tenantId,
    recordId: canonicalRecordId,
    requestId: params.requestId,
    payload: {
      meeting_revision: meetingRevision,
      user_ids: uniqueUserIds,
      scheduled_for: scheduledFor,
    },
  });

  const receipt = requireRpcAvailable(rpcRes, "Queueing meeting reminders");
  const firstItem = receipt.items?.[0];
  return {
    deliveryId:
      (typeof firstItem?.id === "string" && firstItem.id) || receipt.record_id || deliveryId,
    viaRpc: true,
  };
}

export async function retryMeetingReminder(params: {
  tenantId?: string | null;
  recordId: string;
  requestId: string;
  reminderId?: string;
  outboxId?: string;
  revision?: number;
  meetingRevision?: number;
}): Promise<PreMeetingReceipt> {
  const tenantId = resolveMeetingTenantId(params.tenantId);
  let meetingRevision =
    typeof params.meetingRevision === "number" && params.meetingRevision >= 1
      ? Math.trunc(params.meetingRevision)
      : null;
  let outboxId = (params.outboxId || params.reminderId || "").trim();
  let outboxRevision =
    typeof params.revision === "number" && params.revision >= 1
      ? Math.trunc(params.revision)
      : null;

  if (meetingRevision === null) {
    const rosterRes = await preMeetingRpcService.readRoster({
      tenantId,
      recordId: params.recordId,
    });
    const roster = requireRpcAvailable(rosterRes, "Reading roster revision for reminder retry");
    meetingRevision = roster.revision;
  }

  if (!outboxId || outboxRevision === null) {
    const remRes = await preMeetingRpcService.manageMeetingReminders({
      action: "read",
      tenantId,
      recordId: params.recordId,
      requestId: null,
      payload: {},
    });
    const remReceipt = requireRpcAvailable(remRes, "Reading reminder outbox for retry");
    const items = Array.isArray(remReceipt.items) ? remReceipt.items : [];
    const target =
      items.find((it) => it.state === "failed" || it.status === "failed") ?? items[0];
    if (!outboxId && typeof target?.id === "string") {
      outboxId = target.id.trim();
    }
    if (outboxRevision === null && target?.revision !== undefined) {
      const parsedRev = Number(target.revision);
      if (Number.isFinite(parsedRev) && parsedRev >= 1) {
        outboxRevision = Math.trunc(parsedRev);
      }
    }
  }

  if (meetingRevision === null) {
    throw new Error("Persisted meeting revision is required to retry a reminder.");
  }
  if (!outboxId || outboxRevision === null) {
    throw new Error("Persisted reminder outbox ID and revision are required to retry.");
  }

  const res = await preMeetingRpcService.manageMeetingReminders({
    action: "retry",
    tenantId,
    recordId: params.recordId,
    requestId: params.requestId,
    payload: {
      meeting_revision: meetingRevision,
      outbox_id: outboxId,
      revision: outboxRevision,
    },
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
