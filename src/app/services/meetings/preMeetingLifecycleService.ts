/**
 * Pre-Meeting Lifecycle Service (SQL Candidate 627d6d3d).
 *
 * Routes every authoritative pre-meeting workflow through the exact seven SQL
 * candidate `627d6d3d` RPC contracts:
 *   - convay_read_premeeting_roster(p_tenant_id, p_record_id)
 *   - convay_premeeting_manage (queue, retry, read_invitations, read_my_rsvp, respond)
 *   - convay_confirm_premeeting_roster (p_expected_revision, p_expected_roster_hash, p_write)
 *   - convay_finalize_premeeting_roster (read, finalize, reopen)
 *   - convay_manage_meeting_pack (freeze, manifest, receipt, ack, read_ack)
 *   - convay_manage_meeting_reminders (queue, read, retry)
 *   - convay_read_meeting_readiness(p_tenant_id, p_record_id)
 *
 * Security & contract guarantees:
 * - Zero incompatible generic writes (`bms.delivery`, `bms.boardpacks` direct publish, etc.).
 * - All pre-meeting mutations resolve server-authoritative revisions and recipient user_ids,
 *   send the exact SQL contract payloads, and validate committed transaction receipts.
 */
import { convayAuth } from "../supabase/convayAuth";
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

// Resolve recipient intent against the current, tenant-bound SQL roster.
// Local registry IDs are aliases, never fallback user identities.
function requiredRevision(value: unknown, label: string): number {
  const n = typeof value === "number" ? value :
    typeof value === "string" && /^[1-9][0-9]*$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new Error(`${label} is unavailable or invalid. Refresh and retry.`);
  }
  return n;
}

function requiredIdentity(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim() || value !== value.trim()) {
    throw new Error(`${label} is missing or invalid. Refresh and retry.`);
  }
  return value;
}

type CanonicalRecipient = { userId: string; participantId: string; linkId: string; response: unknown };

async function readRecipientRoster(
  tenantId: string | null, recordId: string, expectedRevision?: number | null,
) {
  const roster = requireRpcAvailable(
    await preMeetingRpcService.readRoster({ tenantId, recordId }),
    "Reading authoritative recipient roster",
  );
  const revision = requiredRevision(roster.revision, "Meeting revision");
  if (expectedRevision != null && requiredRevision(expectedRevision, "Expected meeting revision") !== revision) {
    throw new Error("Meeting revision changed. Refresh and retry.");
  }
  if (roster.record_id !== recordId || roster.tenant_id !== tenantId) {
    throw new Error("Recipient roster scope mismatch.");
  }
  const seenUsers = new Set<string>();
  const seenAliases = new Map<string, string>();
  const recipients: CanonicalRecipient[] = roster.participants.map(p => {
    const userId = requiredIdentity(p.user_id, "Roster user identity");
    const participantId = requiredIdentity(p.participant_id, "Roster participant identity");
    const linkId = requiredIdentity(p.link_id, "Roster link identity");
    if (seenUsers.has(userId)) throw new Error("Ambiguous recipient roster.");
    seenUsers.add(userId);
    for (const id of [userId, participantId, linkId]) {
      const owner = seenAliases.get(id);
      if (owner !== undefined && owner !== userId) throw new Error("Ambiguous recipient alias.");
      seenAliases.set(id, userId);
    }
    return { userId, participantId, linkId, response: p.response };
  });
  if (!recipients.length) throw new Error("No eligible meeting recipients.");
  return { revision, recipients, seenAliases };
}

function exactUserIds(values: string[], allowed: Set<string>): string[] {
  if (!values.length) throw new Error("No eligible meeting recipients.");
  const ids = values.map(v => requiredIdentity(v, "Recipient user identity"));
  if (ids.some(id => !allowed.has(id))) throw new Error("Unknown or ineligible recipient. Refresh and retry.");
  if (new Set(ids).size !== ids.length) throw new Error("Duplicate recipient selection. Refresh and retry.");
  return [...ids].sort();
}

function sameRecipientSet(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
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

  const { revision: meetingRevision, recipients, seenAliases } = await readRecipientRoster(
    tenantId, canonicalRecordId, params.meetingRevision,
  );
  const allowed = new Set(recipients.map(p => p.userId));
  const mapped = params.participants.map(p => {
    // Every supplied identity must resolve to the same saved participant.
    const ids = [p.id, p.participant_id, p.user_id].filter(v => v !== undefined && v !== "");
    if (!ids.length) throw new Error("Missing invitation recipient identity.");
    const users = ids.map(id => seenAliases.get(requiredIdentity(id, "Invitation recipient identity")));
    if (!users[0] || users.some(uid => uid !== users[0])) {
      throw new Error("Unknown or unmapped invitation recipient. Refresh and retry.");
    }
    return users[0];
  });
  const mappedIds = mapped.length ? exactUserIds(mapped, allowed) : [];
  const explicitIds = params.userIds === undefined ? null : exactUserIds(params.userIds, allowed);
  if (explicitIds && mappedIds.length && !sameRecipientSet(mappedIds, explicitIds)) {
    throw new Error("Invitation recipient selection differs from the saved roster.");
  }
  const uniqueUserIds = explicitIds ?? exactUserIds(mappedIds, allowed);

  const rpcRes = await preMeetingRpcService.managePreMeeting({
    action: "queue",
    tenantId,
    recordId: canonicalRecordId,
    requestId: params.requestId,
    payload: {
      meeting_revision: requiredRevision(meetingRevision, "Meeting revision"),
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

/** Authoritative retry of queued/failed invitations (no generic registry fallback). */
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
    params.meetingRevision == null ? null : requiredRevision(params.meetingRevision, "Meeting revision");
  let outboxId = params.outboxId || params.invitationIds?.[0] || "";
  let outboxRevision =
    params.revision == null ? null : requiredRevision(params.revision, "Outbox revision");

  if (meetingRevision === null) {
    const roster = requireRpcAvailable(await preMeetingRpcService.readRoster({
      tenantId, recordId: params.recordId,
    }), "Reading meeting revision for retry");
    meetingRevision = requiredRevision(roster.revision, "Meeting revision");
  }
  if (!outboxId || outboxRevision === null) {
    const receipt = requireRpcAvailable(await preMeetingRpcService.managePreMeeting({
      action: "read_invitations", tenantId, recordId: params.recordId, requestId: null, payload: {},
    }), "Reading invitation retry target");
    const targets = (receipt.items ?? []).filter(item =>
      (outboxId ? item.id === outboxId : (item.state === "failed" || item.status === "failed")),
    );
    if (targets.length !== 1) throw new Error("Invitation retry target is unavailable or ambiguous.");
    const target = targets[0];
    outboxId = requiredIdentity(target.id, "Invitation outbox identity");
    outboxRevision = requiredRevision(target.revision, "Invitation revision");
  }

  const res = await preMeetingRpcService.managePreMeeting({
    action: "retry",
    tenantId,
    recordId: params.recordId,
    requestId: params.requestId,
    payload: {
      meeting_revision: requiredRevision(meetingRevision, "Meeting revision"),
      outbox_id: requiredIdentity(outboxId, "Outbox identity"),
      revision: requiredRevision(outboxRevision, "Outbox revision"),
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
    params.meetingRevision == null ? null : requiredRevision(params.meetingRevision, "Meeting revision");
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
      meetingRevision = requiredRevision(mRev, "Meeting revision");
    }
    if (rsvpRevision === null) {
      const rRev = Number(myRsvp.raw.rsvp_revision ?? 0);
      if (Number.isFinite(rRev) && rRev >= 1) {
        rsvpRevision = Math.trunc(rRev);
      } else {
        const rsvpMeta = await readEntityRecordMeta("bms.rsvp", params.rsvpId, tenantId);
        rsvpRevision = requiredRevision(rsvpMeta?.revision, "RSVP revision");
      }
    }
  }

  // SQL contract forbids `proxy_nominee` key in `convay_premeeting_manage('respond')` payload
  // and permits `decline_reason` only when `response === 'Declined'`.
  const respondPayload: Record<string, unknown> = {
    meeting_revision: requiredRevision(meetingRevision, "Meeting revision"),
    rsvp_revision: requiredRevision(rsvpRevision, "RSVP revision"),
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
  tenantId?: string | null;
  meetingId: string;
  meetingTitle: string;
  requestId: string;
  originalParticipant: { participant_id: string; name: string; organization?: string };
  alternateName: string;
  matchingRsvpId?: string;
}): Promise<{ alternateId: string; viaRpc: boolean }> {
  const alternateName = params.alternateName.trim();
  if (!alternateName) throw new Error("Enter the exact name or email of an active meeting-company member.");
  const alternateId = stableRecordId("ALT", params.meetingId, params.requestId);
  const alternateLinkId = stableRecordId("MPL", params.meetingId, params.requestId);
  const receipt = await convayAuth.assignMeetingAlternate({
    tenantId: resolveMeetingTenantId(params.tenantId),
    meetingId: params.meetingId,
    originalParticipantId: params.originalParticipant.participant_id,
    alternateRecordId: alternateId,
    alternateLinkId,
    requestId: params.requestId,
    alternateIdentity: alternateName,
  });
  return { alternateId: receipt.alternate_id, viaRpc: true };
}

export async function revokeAlternateAtomic(params: {
  tenantId?: string | null;
  meetingId: string;
  originalParticipantId: string;
  requestId: string;
}): Promise<{ state: "revoked" | "not_assigned"; viaRpc: true }> {
  const receipt = await convayAuth.revokeMeetingAlternate({
    tenantId: resolveMeetingTenantId(params.tenantId),
    meetingId: params.meetingId,
    originalParticipantId: params.originalParticipantId,
    requestId: params.requestId,
  });
  return { state: receipt.state, viaRpc: true };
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
    // Dry-run confirmRoster returns both meeting_revision and computed roster_hash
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

  const rpcRes = await preMeetingRpcService.manageMeetingPack({
    action: "freeze",
    tenantId: resolvedTenantId,
    packId: params.packId,
    requestId: params.requestId,
    payload: {
      expected_revision: requiredRevision(expectedRevision, "Board pack revision"),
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
  targetCount?: number;
  message: string;
  actorName: string;
  requestId: string;
  meetingRevision?: number | null;
  userIds?: string[];
  scheduledFor?: string | null;
 }): Promise<{ deliveryId: string; viaRpc: boolean; queuedCount: number }> {
  const deliveryId = stableRecordId("DLV-REM", params.meetingId, params.requestId);
  const canonicalRecordId = params.recordId || params.meetingId;
  const tenantId = resolveMeetingTenantId(params.tenantId);

  const { revision: meetingRevision, recipients } = await readRecipientRoster(
    tenantId, canonicalRecordId, params.meetingRevision,
  );
  const scope = params.targetScope === "All Participants" ? "All Meeting Participants" : params.targetScope;
  if (!["All Meeting Participants", "Pending RSVPs", "Unacknowledged Documents"].includes(scope)) {
    throw new Error("Unsupported reminder recipient scope.");
  }
  if (!Number.isFinite(params.hoursBefore) || params.hoursBefore < 1 || params.hoursBefore > 720 ||
      !Number.isSafeInteger(params.hoursBefore * 3600)) {
    throw new Error("Reminder lead hours must be between 1 and 720.");
  }
  const preview = requireRpcAvailable(await preMeetingRpcService.manageMeetingReminders({
    action: "read", tenantId, recordId: canonicalRecordId, requestId: null,
    payload: { target_scope: scope, hours_before: params.hoursBefore },
  }), "Reading authoritative reminder recipients");
  const raw = preview.raw;
  if (raw.record_id !== canonicalRecordId || raw.tenant_id !== tenantId ||
      requiredRevision(raw.meeting_revision, "Reminder meeting revision") !== meetingRevision ||
      raw.target_scope !== scope || Number(raw.hours_before) !== params.hoursBefore ||
      !Array.isArray(raw.user_ids)) {
    throw new Error("Reminder recipient evidence changed. Refresh and retry.");
  }
  const eligible = scope === "Pending RSVPs" ? recipients.filter(p => p.response === "Pending") :
    scope === "Unacknowledged Documents" ? recipients.filter(p => p.response === "Accepted") : recipients;
  const allowed = new Set(eligible.map(p => p.userId));
  if (raw.user_ids.length === 0) {
    throw new Error(`Empty target audience for reminder scope "${params.targetScope}". No eligible recipients; no reminder was queued.`);
  }
  const eligibleIds = exactUserIds(raw.user_ids as string[], allowed);
  if (scope !== "Unacknowledged Documents" && !sameRecipientSet(eligibleIds, eligible.map(p => p.userId).sort())) {
    throw new Error("Reminder recipient evidence changed. Refresh and retry.");
  }
  const uniqueUserIds = params.userIds === undefined ? eligibleIds : exactUserIds(params.userIds, allowed);
  if (!sameRecipientSet(uniqueUserIds, eligibleIds)) {
    throw new Error("Reminder recipient selection differs from the selected scope. Refresh and retry.");
  }
  const scheduledFor = raw.scheduled_for;
  if (typeof scheduledFor !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(scheduledFor) ||
      !Number.isFinite(Date.parse(scheduledFor))) {
    throw new Error("Verified reminder schedule is unavailable.");
  }
  if (params.scheduledFor != null && Date.parse(params.scheduledFor) !== Date.parse(scheduledFor)) {
    throw new Error("Requested reminder time differs from the saved meeting schedule.");
  }

  const rpcRes = await preMeetingRpcService.manageMeetingReminders({
    action: "queue",
    tenantId,
    recordId: canonicalRecordId,
    requestId: params.requestId,
    payload: {
      meeting_revision: requiredRevision(meetingRevision, "Meeting revision"),
      user_ids: uniqueUserIds,
      scheduled_for: scheduledFor,
      target_scope: scope,
      hours_before: params.hoursBefore,
    },
  });

  const receipt = requireRpcAvailable(rpcRes, "Queueing meeting reminders");
  const actualIds = exactUserIds((receipt.items ?? []).map(item => requiredIdentity(item.user_id, "Queued recipient")), allowed);
  if (!sameRecipientSet(actualIds, uniqueUserIds)) throw new Error("Reminder receipt recipient mismatch.");
  const firstItem = receipt.items?.[0];
  return {
    deliveryId:
      (typeof firstItem?.id === "string" && firstItem.id) || receipt.record_id || deliveryId,
    viaRpc: true,
    queuedCount: actualIds.length,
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
    params.meetingRevision == null ? null : requiredRevision(params.meetingRevision, "Meeting revision");
  let outboxId = params.outboxId || params.reminderId || "";
  let outboxRevision =
    params.revision == null ? null : requiredRevision(params.revision, "Outbox revision");

  if (meetingRevision === null) {
    const roster = requireRpcAvailable(await preMeetingRpcService.readRoster({
      tenantId, recordId: params.recordId,
    }), "Reading meeting revision for retry");
    meetingRevision = requiredRevision(roster.revision, "Meeting revision");
  }
  if (!outboxId || outboxRevision === null) {
    const receipt = requireRpcAvailable(await preMeetingRpcService.manageMeetingReminders({
      action: "read", tenantId, recordId: params.recordId, requestId: null, payload: {},
    }), "Reading reminder retry target");
    const targets = (receipt.items ?? []).filter(item =>
      (outboxId ? item.id === outboxId : (item.state === "failed" || item.status === "failed")),
    );
    if (targets.length !== 1) throw new Error("Reminder retry target is unavailable or ambiguous.");
    const target = targets[0];
    outboxId = requiredIdentity(target.id, "Reminder outbox identity");
    outboxRevision = requiredRevision(target.revision, "Reminder revision");
  }

  const res = await preMeetingRpcService.manageMeetingReminders({
    action: "retry",
    tenantId,
    recordId: params.recordId,
    requestId: params.requestId,
    payload: {
      meeting_revision: requiredRevision(meetingRevision, "Meeting revision"),
      outbox_id: requiredIdentity(outboxId, "Outbox identity"),
      revision: requiredRevision(outboxRevision, "Outbox revision"),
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
