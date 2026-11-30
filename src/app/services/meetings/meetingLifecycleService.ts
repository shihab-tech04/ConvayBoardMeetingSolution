/**
 * Centralized Authenticated Meeting Lifecycle Service (Batches D & E).
 *
 * Guarantees:
 * - Single-transaction atomicity via authoritative `convayAuth.applyBatch(...)`
 *   (`/rest/v1/rpc/convay_apply_entity_batch`) for every multi-record workflow:
 *     * Invitation queueing (RSVPs + participant links + delivery log + meeting queue timestamp)
 *     * RSVP synchronization (RSVP + participant + participant link)
 *     * External invitee & alternate assignment (participant + RSVP)
 *     * Document upload/versioning & Board Pack publication (document/pack + link/version/delivery)
 *     * Reminder scheduling (meeting policy + queued delivery log)
 *     * Conflict declaration (conflict row + participant flag)
 *     * Meeting adjournment (attendance check-outs + live session closure + meeting status)
 *     * Minutes review & approval (stage-validated minutes transition + review audit row)
 *     * Minutes publication (Approved->Signed + distribution delivery + meeting status)
 *     * Action follow-up (progress update + action item update)
 *     * Meeting archival (Signed->Archived minutes + meeting status + archive audit event)
 * - Capability-gated integration with the 7 SQL candidate `2a6fa141` pre-meeting RPCs.
 * - Deterministic request-scoped IDs (zero timestamp-based ID generation) so retries of the
 *   same user intent never create duplicate records.
 * - Never marks queued invitations as "sent" or assigns `invitation_sent_at` before
 *   confirmed delivery.
 */
import { convayAuth } from "../supabase/convayAuth";
import { preMeetingRpcService } from "./preMeetingRpcService";
import {
  buildMinutesReviewSubmission,
  buildMinutesLifecycleTransition,
  validateMinutesRevisionRequest,
} from "../../pages/archive-reports/minutesSourceIntegrity";

export interface AtomicBatchOp {
  entity_key: string;
  action: "create" | "update" | "delete";
  record_id?: string;
  payload?: { id?: string; [key: string]: unknown };
}

/**
 * Generates a compact, deterministic hex token from a scope + requestId.
 * Identical across retries of the same user intent; zero reliance on wall-clock timestamps.
 */
export function deterministicToken(scope: string, requestId: string): string {
  const input = `${scope}::${requestId}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const part2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `${part1}${part2}`.slice(0, 12).toUpperCase();
}

/**
 * Produces a stable, collision-resistant entity ID bound to a caller's requestId.
 * Re-submitting the same requestId produces the exact same ID, preventing duplicates on retry.
 */
export function stableRecordId(prefix: string, scope: string, requestId: string): string {
  const cleanPrefix = prefix.replace(/[^A-Za-z0-9_-]/g, "").toUpperCase() || "REC";
  const cleanScope = scope.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || "SCOPE";
  return `${cleanPrefix}-${cleanScope}-${deterministicToken(`${cleanPrefix}:${scope}`, requestId)}`;
}

export function createActionRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `req-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

async function commitAtomicBatch(ops: AtomicBatchOp[]): Promise<number> {
  return convayAuth.applyBatch(ops);
}

// ─── Batch D: Pre-Meeting Workflows ───────────────────────────────────────────

export interface QueueInvitationsParams {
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

  const rpcRes = await preMeetingRpcService.managePreMeeting({
    meetingId: params.meetingId,
    action: "queue_invitations",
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
      queuedCount: params.participants.length,
      deliveryStatus: rpcRes.data.delivery_status === "Delivered" ? "Delivered" : "Queued",
      viaRpc: true,
    };
  }

  // PGRST202 fallback: single atomic PostgreSQL transaction via convay_apply_entity_batch.
  // Never sets invitation_status="sent" or invitation_sent_at while only queued.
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
    // Preserve confirmed "sent" or "responded" states; only advance pending links to "queued".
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

export async function updateParticipantRsvpAtomic(params: {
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
    meetingId: params.meetingId,
    action: "update_rsvp",
    requestId: params.requestId,
    payload: {
      rsvp_id: params.rsvpId,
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
    // When reverting to Pending, keep existing queued/pending/sent state without falsely setting "sent".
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

  const rpcRes = await preMeetingRpcService.managePreMeeting({
    meetingId: params.meetingId,
    action: "add_external_invitee",
    requestId: params.requestId,
    payload: {
      participant_id: participantId,
      rsvp_id: rsvpId,
      name: params.name.trim(),
      email: params.email.trim(),
      organization: params.organization.trim(),
      role: params.role,
    },
  });
  if (rpcRes.status === "ok") {
    return { participantId, rsvpId, viaRpc: true };
  }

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

  const rpcRes = await preMeetingRpcService.managePreMeeting({
    meetingId: params.meetingId,
    action: "assign_alternate",
    requestId: params.requestId,
    payload: {
      alternate_id: alternateId,
      for_participant_id: params.originalParticipant.participant_id,
      alternate_name: params.alternateName.trim(),
    },
  });
  if (rpcRes.status === "ok") {
    return { alternateId, viaRpc: true };
  }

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

export async function confirmParticipantRosterAtomic(params: {
  recordId: string;
  meetingId: string;
  requestId: string;
  actorName: string;
  note: string;
  overrideQuorum: boolean;
  finalize?: boolean;
}): Promise<{ viaRpc: boolean }> {
  const rpcRes = params.finalize
    ? await preMeetingRpcService.finalizeRoster({
        meetingId: params.meetingId,
        requestId: params.requestId,
        note: params.note,
      })
    : await preMeetingRpcService.confirmRoster({
        meetingId: params.meetingId,
        requestId: params.requestId,
        note: params.note,
        overrideQuorum: params.overrideQuorum,
      });

  if (rpcRes.status === "ok") return { viaRpc: true };

  const now = new Date().toISOString();
  await commitAtomicBatch([
    {
      entity_key: "bms.meetings",
      action: "update",
      record_id: params.recordId,
      payload: {
        confirmed_roster_at: now,
        confirmed_roster_by: params.actorName || "Meeting Secretary",
        roster_confirmation_note: params.note.trim(),
        ...(params.finalize ? { finalized_roster_at: now } : {}),
      },
    },
  ]);
  return { viaRpc: false };
}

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

  const rpcRes = await preMeetingRpcService.manageMeetingPack({
    meetingId: params.meetingId,
    action: "add_document",
    requestId: params.requestId,
    payload: {
      doc_id: docId,
      link_id: linkId,
      doc_number: docNumber,
      doc_name: params.docName.trim(),
      doc_type: params.docType,
      owner: params.owner.trim() || "Meeting Secretary",
      confidentiality: params.confidentiality,
      display_order: params.displayOrder,
    },
  });
  if (rpcRes.status === "ok") return { docId, linkId, viaRpc: true };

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

export async function publishBoardPackAtomic(params: {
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
    meetingId: params.meetingId,
    action: "publish_pack",
    requestId: params.requestId,
    payload: {
      board_pack_id: params.packId,
      access_policy: params.accessPolicy,
      document_count: params.attachedCount,
      notify_recipients: params.notifyRecipients,
      distribution_note: params.distributionNote,
      ...(deliveryId ? { delivery_id: deliveryId } : {}),
    },
  });
  if (rpcRes.status === "ok") return { deliveryId, viaRpc: true };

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

  const rpcRes = await preMeetingRpcService.manageMeetingPack({
    meetingId: params.meetingId,
    action: "upload_version",
    requestId: params.requestId,
    payload: {
      version_id: versionId,
      document_record_id: params.documentRecordId,
      document_id: params.documentId,
      version_number: params.newVersion,
      change_summary: params.note.trim() || `Uploaded version ${params.newVersion}`,
    },
  });
  if (rpcRes.status === "ok") return { versionId, viaRpc: true };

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

export async function queueMeetingReminderAtomic(params: {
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
    meetingId: params.meetingId,
    action: "queue_reminder",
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

// ─── Batch E: During- & Post-Meeting Atomic Workflows ─────────────────────────

export async function recordConflictDeclarationAtomic(params: {
  meetingId: string;
  meetingTitle: string;
  requestId: string;
  declaredBy: string;
  agendaItem: string;
  conflictType: string;
  description: string;
  actionTaken: string;
  matchingParticipantId?: string;
}): Promise<{ conflictId: string }> {
  const conflictId = stableRecordId("CON", params.meetingId, params.requestId);
  const now = new Date().toISOString();
  const ops: AtomicBatchOp[] = [
    {
      entity_key: "bms.conflicts",
      action: "create",
      record_id: conflictId,
      payload: {
        id: conflictId,
        conflict_id: conflictId,
        meeting_id: params.meetingId,
        meeting_title: params.meetingTitle,
        declared_by: params.declaredBy.trim(),
        agenda_item: params.agendaItem || "General",
        conflict_type: params.conflictType,
        description: params.description.trim(),
        action_taken: params.actionTaken,
        reviewed_by: "",
        review_status: "Pending",
        request_id: params.requestId,
        created_at: now,
      },
    },
  ];
  if (params.matchingParticipantId) {
    ops.push({
      entity_key: "bms.participants",
      action: "update",
      record_id: params.matchingParticipantId,
      payload: { conflict_declared: "Yes" },
    });
  }
  await commitAtomicBatch(ops);
  return { conflictId };
}

export async function endMeetingAtomically(params: {
  recordId: string;
  actorUserId: string;
  closingNote: string;
  sealAttendance: boolean;
  openAttendanceIds: string[];
  activeSessionIds: string[];
}): Promise<void> {
  const now = new Date().toISOString();
  const ops: AtomicBatchOp[] = [];

  if (params.sealAttendance) {
    for (const attId of params.openAttendanceIds) {
      ops.push({
        entity_key: "bms.attendance",
        action: "update",
        record_id: attId,
        payload: { check_out_time: now, signed: "Yes" },
      });
    }
  }

  for (const sessionId of params.activeSessionIds) {
    ops.push({
      entity_key: "bms.liveSessions",
      action: "update",
      record_id: sessionId,
      payload: {
        session_status: "ended",
        ended_at: now,
        ended_by: params.actorUserId || "",
      },
    });
  }

  ops.push({
    entity_key: "bms.meetings",
    action: "update",
    record_id: params.recordId,
    payload: {
      approval_status: "Awaiting Minutes",
      ended_at: now,
      adjournment_closing_note: params.closingNote.trim(),
      updated_at: now,
    },
  });

  await commitAtomicBatch(ops);
}

export async function submitMinutesReviewAtomically(params: {
  meetingId: string;
  minutesRecordId: string;
  minutesId: string;
  currentStatus: string;
  currentVersion: string;
  decision: "advance" | "revision";
  comment: string;
  attestation: string;
  actorName: string;
  requestId: string;
}): Promise<{ reviewId: string; successMessage: string; nextStatus: string }> {
  let minutesPatch: Record<string, unknown>;
  let reviewDecisionLabel: string;
  let successMessage: string;

  if (params.decision === "revision") {
    const reason = validateMinutesRevisionRequest(params.currentStatus, params.comment);
    minutesPatch = {
      approval_status: "Revision Requested",
      revision_instructions: reason,
    };
    reviewDecisionLabel = "Revision Requested";
    successMessage = "Revision requested on minutes draft.";
  } else if (
    params.currentStatus === "Draft" ||
    params.currentStatus === "Revision Requested"
  ) {
    minutesPatch = buildMinutesReviewSubmission(
      params.currentStatus,
      params.currentVersion || "1.0",
    );
    reviewDecisionLabel = "Submitted for Secretary Review";
    successMessage = "Minutes submitted for Secretary Review.";
  } else if (
    params.currentStatus === "Under Secretary Review" ||
    params.currentStatus === "Under Chairperson Review"
  ) {
    minutesPatch = buildMinutesLifecycleTransition(params.currentStatus, "forward_review");
    reviewDecisionLabel = String(minutesPatch.approval_status);
    successMessage = `Minutes forwarded to ${minutesPatch.approval_status}.`;
  } else if (params.currentStatus === "Member Review") {
    minutesPatch = buildMinutesLifecycleTransition(params.currentStatus, "approve_minutes");
    reviewDecisionLabel = "Approved";
    successMessage = "Minutes approved.";
  } else if (params.currentStatus === "Approved") {
    minutesPatch = buildMinutesLifecycleTransition(params.currentStatus, "sign_minutes");
    reviewDecisionLabel = "Signed";
    successMessage = "Minutes signed off.";
  } else {
    throw new Error("Minutes are already finalized in this stage.");
  }

  const now = new Date().toISOString();
  const reviewId = stableRecordId("REV", params.meetingId, params.requestId);

  // Atomic transaction: minutes stage update + review audit log commit or roll back together.
  // Never sends forged server-owned columns (approved_by/approved_at/signed_by/signed_at).
  await commitAtomicBatch([
    {
      entity_key: "bms.minutes",
      action: "update",
      record_id: params.minutesRecordId,
      payload: minutesPatch,
    },
    {
      entity_key: "bms.reviews",
      action: "create",
      record_id: reviewId,
      payload: {
        id: reviewId,
        review_id: reviewId,
        entity_type: "minutes_review",
        meeting_id: params.meetingId,
        minutes_id: params.minutesId,
        reviewer: params.actorName || "Chairperson",
        decision: reviewDecisionLabel,
        comments:
          params.decision === "revision"
            ? params.comment.trim()
            : params.attestation.trim(),
        request_id: params.requestId,
        created_at: now,
      },
    },
  ]);

  return {
    reviewId,
    successMessage,
    nextStatus: String(minutesPatch.approval_status),
  };
}

export async function publishMinutesAtomically(params: {
  recordId: string;
  meetingId: string;
  meetingTitle: string;
  meetingApprovalStatus: string;
  minutesRecordId: string;
  minutesId: string;
  minutesStatus: string;
  audience: string;
  recipientCount: number;
  note: string;
  actorName: string;
  requestId: string;
}): Promise<{ deliveryId: string }> {
  if (!["Approved", "Signed", "Archived"].includes(params.minutesStatus)) {
    throw new Error("Minutes must be Approved or Signed before publishing.");
  }

  const now = new Date().toISOString();
  const deliveryId = stableRecordId("DLV-MIN", params.meetingId, params.requestId);
  const ops: AtomicBatchOp[] = [];

  if (params.minutesStatus === "Approved") {
    const signPatch = buildMinutesLifecycleTransition("Approved", "sign_minutes");
    ops.push({
      entity_key: "bms.minutes",
      action: "update",
      record_id: params.minutesRecordId,
      payload: signPatch,
    });
  }

  ops.push({
    entity_key: "bms.delivery",
    action: "create",
    record_id: deliveryId,
    payload: {
      id: deliveryId,
      delivery_id: deliveryId,
      meeting_id: params.meetingId,
      meeting_title: params.meetingTitle,
      minutes_id: params.minutesId,
      delivery_type: "minutes_publication",
      delivery_status: "Queued",
      audience: params.audience,
      recipient_count: params.recipientCount,
      sent_by: params.actorName || "Company Secretary",
      notes: params.note.trim(),
      request_id: params.requestId,
      created_at: now,
    },
  });

  if (params.meetingApprovalStatus === "Awaiting Minutes") {
    ops.push({
      entity_key: "bms.meetings",
      action: "update",
      record_id: params.recordId,
      payload: { approval_status: "Minutes Approved", updated_at: now },
    });
  }

  await commitAtomicBatch(ops);
  return { deliveryId };
}

export async function logActionFollowUpAtomically(params: {
  meetingId: string;
  actionRecordId: string;
  actionId: string;
  nextStatus: string;
  progressPct: number;
  note: string;
  actorName: string;
  requestId: string;
}): Promise<{ progressId: string }> {
  const now = new Date().toISOString();
  const pct = Math.min(100, Math.max(0, Number(params.progressPct) || 0));
  const progressId = stableRecordId("PRG", params.actionId, params.requestId);

  await commitAtomicBatch([
    {
      entity_key: "bms.progress",
      action: "create",
      record_id: progressId,
      payload: {
        id: progressId,
        update_id: progressId,
        meeting_id: params.meetingId,
        action_id: params.actionId,
        updated_by: params.actorName || "Company Secretary",
        progress: `${pct}%`,
        status: params.nextStatus,
        notes: params.note.trim(),
        request_id: params.requestId,
        created_at: now,
      },
    },
    {
      entity_key: "bms.actionitems",
      action: "update",
      record_id: params.actionRecordId,
      payload: {
        progress: `${pct}%`,
        implementation_status: params.nextStatus,
        action_status: params.nextStatus,
        completion_status: params.nextStatus,
        ...(params.nextStatus === "Completed" ? { completion_date: now.slice(0, 10) } : {}),
        updated_at: now,
      },
    },
  ]);

  return { progressId };
}

export async function submitMeetingFeedbackAtomic(params: {
  meetingId: string;
  meetingTitle: string;
  rating: number;
  anonymous: boolean;
  actorName: string;
  comments: string;
  requestId: string;
}): Promise<{ feedbackId: string }> {
  const now = new Date().toISOString();
  const feedbackId = stableRecordId("FBK", params.meetingId, params.requestId);

  await commitAtomicBatch([
    {
      entity_key: "bms.reviews",
      action: "create",
      record_id: feedbackId,
      payload: {
        id: feedbackId,
        review_id: feedbackId,
        entity_type: "meeting_feedback",
        meeting_id: params.meetingId,
        meeting_title: params.meetingTitle,
        rating: Math.min(5, Math.max(1, params.rating)),
        anonymous: params.anonymous,
        reviewer: params.anonymous ? "Anonymous Director" : params.actorName || "Participant",
        comments: params.comments.trim(),
        request_id: params.requestId,
        created_at: now,
      },
    },
  ]);

  return { feedbackId };
}

export async function archiveMeetingAtomically(params: {
  recordId: string;
  meetingId: string;
  signedMinutesIds: string[];
  retentionYears: number;
  legalHoldNote: string;
  actorName: string;
  requestId: string;
}): Promise<{ auditId: string }> {
  const now = new Date().toISOString();
  const auditId = stableRecordId("AUD-ARC", params.meetingId, params.requestId);
  const ops: AtomicBatchOp[] = [];

  for (const minutesRecordId of params.signedMinutesIds) {
    const archivePatch = buildMinutesLifecycleTransition("Signed", "archive_minutes");
    ops.push({
      entity_key: "bms.minutes",
      action: "update",
      record_id: minutesRecordId,
      payload: archivePatch,
    });
  }

  ops.push({
    entity_key: "bms.meetings",
    action: "update",
    record_id: params.recordId,
    payload: {
      approval_status: "Archived",
      archived_at: now,
      archive_retention_years: params.retentionYears,
      archive_legal_hold_note: params.legalHoldNote.trim(),
      updated_at: now,
    },
  });

  ops.push({
    entity_key: "bms.audit",
    action: "create",
    record_id: auditId,
    payload: {
      id: auditId,
      event_id: auditId,
      meeting_id: params.meetingId,
      timestamp: now,
      actor: params.actorName || "Company Secretary",
      action: "Archive Meeting",
      entity_type: "Meeting",
      details: `Sealed meeting package into ${params.retentionYears}-year retention archive.${
        params.legalHoldNote.trim() ? ` Note: ${params.legalHoldNote.trim()}` : ""
      }`,
      request_id: params.requestId,
    },
  });

  await commitAtomicBatch(ops);
  return { auditId };
}
