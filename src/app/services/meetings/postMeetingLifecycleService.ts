/**
 * During- & Post-Meeting Atomic Lifecycle Service (Batch 2 & Batch 3).
 *
 * Guarantees single-transaction atomicity via authoritative `convayAuth.applyBatch(...)`
 * (`/rest/v1/rpc/convay_apply_entity_batch`) with deterministic request-scoped IDs:
 *   - Conflict declaration (conflict row + participant flag)
 *   - Meeting adjournment (attendance check-outs + live session closure + meeting status)
 *   - Minutes review & approval (stage-validated minutes transition + review audit row)
 *   - Minutes publication (Approved->Signed + distribution delivery + meeting status)
 *   - Action follow-up (progress update + action item update)
 *   - Meeting effectiveness feedback (deterministic feedback review record)
 *   - Meeting archival (Signed->Archived minutes + meeting status + archive audit event)
 */
import {
  buildMinutesLifecycleTransition,
  buildMinutesReviewSubmission,
  validateMinutesRevisionRequest,
} from "../../pages/archive-reports/minutesSourceIntegrity";
import {
  type AtomicBatchOp,
  commitAtomicBatch,
  stableRecordId,
} from "./durableActionRecovery";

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
