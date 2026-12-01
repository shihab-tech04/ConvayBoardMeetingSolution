/**
 * During- & Post-Meeting Atomic Lifecycle Service (SQL Candidate 627d6d3d).
 *
 * Routes during- and post-meeting transactions through the authoritative SQL09 RPC contracts:
 *   - convay_commit_lifecycle_action(p_action, p_tenant_id, p_record_id, p_request_id, p_expected_revision, p_payload)
 *       * p_action = "adjourn"         : physical meeting closure, attendance sealing, live session end
 *       * p_action = "publish_minutes" : Approved/Signed minutes distribution queue + meeting status sync
 *       * p_action = "progress"        : action item progress + bms.progressupdates audit record
 *       * p_action = "archive"         : Signed->Archived minutes + meeting archival (server entity_changes trigger)
 *   - convay_commit_minutes_review(p_tenant_id, p_record_id, p_minutes_id, p_request_id, p_expected_revision, p_decision, p_comment)
 *       * stage-validated minutes review/signing + bms.reviews record
 *
 * Security & contract guarantees:
 * - Zero incompatible generic writes (`bms.delivery`, `bms.progress`) and zero unauthorized `bms.audit` writes.
 * - Preserves durable request IDs, frozen payloads, and committed transaction receipt validation.
 */
import { validateMinutesRevisionRequest } from "../../pages/archive-reports/minutesSourceIntegrity";
import {
  type AtomicBatchOp,
  beginDurableActionIntent,
  clearDurableActionIntent,
  commitAtomicBatch,
  computeActionFingerprint,
  createActionRequestId,
  markDurableActionFailed,
  resolveActorScopeId,
  resolveMeetingTenantId,
  stableRecordId,
} from "./durableActionRecovery";
import {
  preMeetingRpcService,
  readEntityRecordMeta,
  type LifecycleActionReceipt,
  type MinutesReviewReceipt,
} from "./preMeetingRpcService";

function requireLifecycleRpc<T>(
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
  tenantId?: string | null;
  recordId: string;
  requestId?: string;
  expectedRevision?: number | null;
  actorUserId: string;
  closingNote: string;
  sealAttendance: boolean;
  openAttendanceIds: string[];
  activeSessionIds: string[];
}): Promise<LifecycleActionReceipt> {
  const canonicalRecordId = params.recordId.trim();
  const meetingMeta =
    params.expectedRevision == null || params.tenantId === undefined
      ? await readEntityRecordMeta("bms.meetings", canonicalRecordId, params.tenantId)
      : null;

  const tenantId = resolveMeetingTenantId(params.tenantId ?? meetingMeta?.tenant_id);
  const expectedRevision =
    typeof params.expectedRevision === "number" && params.expectedRevision >= 1
      ? Math.trunc(params.expectedRevision)
      : (meetingMeta?.revision ?? 1);

  const payload = {
    note: params.closingNote.trim(),
    seal_attendance: Boolean(params.sealAttendance),
  };

  const actorId = resolveActorScopeId(params.actorUserId);
  const managedDurableScope =
    !params.requestId && actorId
      ? {
          tenantId,
          actorUserId: actorId,
          recordId: canonicalRecordId,
          actionKey: "end_meeting",
        }
      : null;

  const requestId = params.requestId?.trim()
    ? params.requestId.trim()
    : managedDurableScope
      ? beginDurableActionIntent(managedDurableScope, {
          payloadFingerprint: computeActionFingerprint(payload),
          expectedRevision,
        }).requestId
      : createActionRequestId();

  try {
    const rpcRes = await preMeetingRpcService.commitLifecycleAction({
      action: "adjourn",
      tenantId,
      recordId: canonicalRecordId,
      requestId,
      expectedRevision,
      payload,
    });
    const receipt = requireLifecycleRpc(rpcRes, "Adjourning the meeting");
    if (managedDurableScope) {
      clearDurableActionIntent(managedDurableScope);
    }
    return receipt;
  } catch (err) {
    if (managedDurableScope) {
      markDurableActionFailed(managedDurableScope, err);
    }
    throw err;
  }
}

export async function submitMinutesReviewAtomically(params: {
  tenantId?: string | null;
  recordId?: string;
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
  expectedRevision?: number | null;
}): Promise<{
  reviewId: string;
  successMessage: string;
  nextStatus: string;
  minutesRevision: number;
  receipt: MinutesReviewReceipt;
}> {
  const canonicalRecordId = (params.recordId || params.meetingId).trim();
  const minutesRecordId = (params.minutesRecordId || params.minutesId).trim();

  if (params.decision === "revision") {
    validateMinutesRevisionRequest(params.currentStatus, params.comment);
  }

  const minutesMeta =
    params.expectedRevision == null || params.tenantId === undefined
      ? await readEntityRecordMeta("bms.minutes", minutesRecordId, params.tenantId)
      : null;

  const tenantId = resolveMeetingTenantId(params.tenantId ?? minutesMeta?.tenant_id);
  const expectedRevision =
    typeof params.expectedRevision === "number" && params.expectedRevision >= 1
      ? Math.trunc(params.expectedRevision)
      : (minutesMeta?.revision ?? 1);

  const commentText =
    params.decision === "revision"
      ? params.comment.trim()
      : params.comment.trim() || params.attestation.trim();

  const rpcRes = await preMeetingRpcService.commitMinutesReview({
    tenantId,
    recordId: canonicalRecordId,
    minutesId: minutesRecordId,
    requestId: params.requestId,
    expectedRevision,
    decision: params.decision,
    comment: commentText,
  });

  const receipt = requireLifecycleRpc(rpcRes, "Committing minutes review");
  const nextStatus = receipt.approval_status;
  const successMessage =
    nextStatus === "Revision Requested"
      ? "Revision requested on minutes draft."
      : nextStatus === "Under Secretary Review"
        ? "Minutes submitted for Secretary Review."
        : nextStatus === "Under Chairperson Review" || nextStatus === "Member Review"
          ? `Minutes forwarded to ${nextStatus}.`
          : nextStatus === "Approved"
            ? "Minutes approved."
            : nextStatus === "Signed"
              ? "Minutes signed off."
              : `Minutes transitioned to ${nextStatus}.`;

  return {
    reviewId: receipt.review_id,
    successMessage,
    nextStatus,
    minutesRevision: receipt.minutes_revision,
    receipt,
  };
}

export async function publishMinutesAtomically(params: {
  tenantId?: string | null;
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
  expectedRevision?: number | null;
  minutesRevision?: number | null;
}): Promise<{ deliveryId: string; receipt: LifecycleActionReceipt }> {
  if (!["Approved", "Signed", "Archived"].includes(params.minutesStatus)) {
    throw new Error("Minutes must be Approved or Signed before publishing.");
  }

  const canonicalRecordId = (params.recordId || params.meetingId).trim();
  const minutesRecordId = (params.minutesRecordId || params.minutesId).trim();

  const [meetingMeta, minutesMeta] = await Promise.all([
    params.expectedRevision == null || params.tenantId === undefined
      ? readEntityRecordMeta("bms.meetings", canonicalRecordId, params.tenantId)
      : Promise.resolve(null),
    params.minutesRevision == null
      ? readEntityRecordMeta("bms.minutes", minutesRecordId, params.tenantId)
      : Promise.resolve(null),
  ]);

  const tenantId = resolveMeetingTenantId(
    params.tenantId ?? meetingMeta?.tenant_id ?? minutesMeta?.tenant_id,
  );
  const expectedRevision =
    typeof params.expectedRevision === "number" && params.expectedRevision >= 1
      ? Math.trunc(params.expectedRevision)
      : (meetingMeta?.revision ?? 1);
  const minutesRevision =
    typeof params.minutesRevision === "number" && params.minutesRevision >= 1
      ? Math.trunc(params.minutesRevision)
      : (minutesMeta?.revision ?? 1);

  const rpcRes = await preMeetingRpcService.commitLifecycleAction({
    action: "publish_minutes",
    tenantId,
    recordId: canonicalRecordId,
    requestId: params.requestId,
    expectedRevision,
    payload: {
      minutes_record_id: minutesRecordId,
      minutes_revision: minutesRevision,
      audience: params.audience,
      note: params.note.trim(),
    },
  });

  const receipt = requireLifecycleRpc(rpcRes, "Publishing and queueing minutes distribution");
  return {
    deliveryId: receipt.delivery_id || stableRecordId("DLV-MIN", params.meetingId, params.requestId),
    receipt,
  };
}

export async function logActionFollowUpAtomically(params: {
  tenantId?: string | null;
  recordId?: string;
  meetingId: string;
  actionRecordId: string;
  actionId: string;
  nextStatus: string;
  progressPct: number;
  note: string;
  actorName: string;
  requestId: string;
  expectedRevision?: number | null;
  actionRevision?: number | null;
}): Promise<{ progressId: string; receipt: LifecycleActionReceipt }> {
  const canonicalRecordId = (params.recordId || params.meetingId).trim();
  const actionRecordId = (params.actionRecordId || params.actionId).trim();
  const pct = Math.min(100, Math.max(0, Number(params.progressPct) || 0));

  const [meetingMeta, actionMeta] = await Promise.all([
    params.expectedRevision == null || params.tenantId === undefined
      ? readEntityRecordMeta("bms.meetings", canonicalRecordId, params.tenantId)
      : Promise.resolve(null),
    params.actionRevision == null
      ? readEntityRecordMeta("bms.actionitems", actionRecordId, params.tenantId)
      : Promise.resolve(null),
  ]);

  const tenantId = resolveMeetingTenantId(
    params.tenantId ?? meetingMeta?.tenant_id ?? actionMeta?.tenant_id,
  );
  const expectedRevision =
    typeof params.expectedRevision === "number" && params.expectedRevision >= 1
      ? Math.trunc(params.expectedRevision)
      : (meetingMeta?.revision ?? 1);
  const actionRevision =
    typeof params.actionRevision === "number" && params.actionRevision >= 1
      ? Math.trunc(params.actionRevision)
      : (actionMeta?.revision ?? 1);

  const rpcRes = await preMeetingRpcService.commitLifecycleAction({
    action: "progress",
    tenantId,
    recordId: canonicalRecordId,
    requestId: params.requestId,
    expectedRevision,
    payload: {
      action_record_id: actionRecordId,
      action_revision: actionRevision,
      status: params.nextStatus,
      progress_pct: pct,
      note: params.note.trim(),
    },
  });

  const receipt = requireLifecycleRpc(rpcRes, "Recording action item progress");
  return {
    progressId: receipt.progress_id || stableRecordId("PRG", params.actionId, params.requestId),
    receipt,
  };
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
  tenantId?: string | null;
  recordId: string;
  meetingId: string;
  signedMinutesIds: string[];
  retentionYears: number;
  legalHoldNote: string;
  actorName: string;
  requestId: string;
  expectedRevision?: number | null;
  minutesRevisions?: Record<string, number>;
}): Promise<{ auditId: string; receipt: LifecycleActionReceipt }> {
  const canonicalRecordId = (params.recordId || params.meetingId).trim();

  const meetingMeta =
    params.expectedRevision == null || params.tenantId === undefined
      ? await readEntityRecordMeta("bms.meetings", canonicalRecordId, params.tenantId)
      : null;

  const tenantId = resolveMeetingTenantId(params.tenantId ?? meetingMeta?.tenant_id);
  const expectedRevision =
    typeof params.expectedRevision === "number" && params.expectedRevision >= 1
      ? Math.trunc(params.expectedRevision)
      : (meetingMeta?.revision ?? 1);

  const minutesRevisions: Record<string, number> = {
    ...(params.minutesRevisions ?? {}),
  };

  const missingMinutesIds = params.signedMinutesIds.filter(
    (id) => typeof minutesRevisions[id] !== "number" || minutesRevisions[id] < 1,
  );
  if (missingMinutesIds.length > 0) {
    const metas = await Promise.all(
      missingMinutesIds.map((minId) => readEntityRecordMeta("bms.minutes", minId, tenantId)),
    );
    for (let i = 0; i < missingMinutesIds.length; i += 1) {
      const minId = missingMinutesIds[i];
      minutesRevisions[minId] = metas[i]?.revision ?? 1;
    }
  }

  const rpcRes = await preMeetingRpcService.commitLifecycleAction({
    action: "archive",
    tenantId,
    recordId: canonicalRecordId,
    requestId: params.requestId,
    expectedRevision,
    payload: {
      minutes_revisions: minutesRevisions,
      note: params.legalHoldNote.trim(),
    },
  });

  const receipt = requireLifecycleRpc(rpcRes, "Archiving meeting package");
  return {
    auditId: receipt.request_id,
    receipt,
  };
}
