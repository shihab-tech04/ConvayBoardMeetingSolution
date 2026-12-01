/**
 * Post-Meeting Lifecycle Service (SQL Candidate 627d6d3d).
 *
 * Routes adjournment, minutes review/signing, minutes publication,
 * action progress, and meeting archival through authoritative SQL RPCs
 * (`convay_commit_lifecycle_action` and `convay_commit_minutes_review`).
 */
import {
  preMeetingRpcService,
  readEntityRecordMeta,
  type LifecycleCommitReceipt,
  type MinutesReviewCommitReceipt,
  type MinutesReviewDecision,
} from "./preMeetingRpcService";
import {
  commitAtomicBatch,
  createActionRequestId,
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

async function resolveMeetingRevision(
  recordId: string,
  tenantId: string | null,
  provided?: number | null,
): Promise<number> {
  if (typeof provided === "number" && provided >= 1) {
    return Math.trunc(provided);
  }
  const meta = await readEntityRecordMeta("bms.meetings", recordId, tenantId);
  if (meta && meta.revision >= 1) return meta.revision;
  throw new Error(`Unable to verify persisted revision for meeting ${recordId}.`);
}

// ─── Adjourn / End Meeting (MT-33) ────────────────────────────────────────────

export async function endMeetingAtomically(params: {
  tenantId?: string | null;
  recordId: string;
  actorUserId?: string;
  closingNote: string;
  sealAttendance: boolean;
  openAttendanceIds?: string[];
  activeSessionIds?: string[];
  expectedRevision?: number | null;
  requestId?: string;
}): Promise<LifecycleCommitReceipt> {
  const tenantId = resolveMeetingTenantId(params.tenantId);
  const requestId = params.requestId || createActionRequestId();
  const expectedRevision = await resolveMeetingRevision(
    params.recordId,
    tenantId,
    params.expectedRevision,
  );

  const res = await preMeetingRpcService.commitLifecycleAction({
    action: "adjourn",
    tenantId,
    recordId: params.recordId,
    requestId,
    expectedRevision,
    payload: {
      closing_note: params.closingNote.trim(),
      seal_attendance: params.sealAttendance,
    },
  });
  return requireRpcAvailable(res, "Adjourning the meeting");
}

// ─── Minutes Review & Signing (MT-35) ─────────────────────────────────────────

export async function submitMinutesReviewAtomically(params: {
  tenantId?: string | null;
  recordId: string;
  meetingId: string;
  minutesRecordId: string;
  minutesId: string;
  currentStatus: string;
  currentVersion: string;
  decision: MinutesReviewDecision;
  comment: string;
  attestation?: string;
  actorName: string;
  requestId: string;
  expectedRevision?: number | null;
}): Promise<{ receipt: MinutesReviewCommitReceipt }> {
  const tenantId = resolveMeetingTenantId(params.tenantId);
  const canonicalRecordId = params.recordId || params.meetingId;
  const canonicalMinutesId = params.minutesRecordId || params.minutesId;

  let expectedRevision =
    typeof params.expectedRevision === "number" && params.expectedRevision >= 1
      ? Math.trunc(params.expectedRevision)
      : null;

  if (expectedRevision === null) {
    const meta = await readEntityRecordMeta("bms.minutes", canonicalMinutesId, tenantId);
    if (!meta) {
      throw new Error(`Unable to verify persisted revision for minutes ${canonicalMinutesId}.`);
    }
    expectedRevision = meta.revision;
  }

  const res = await preMeetingRpcService.commitMinutesReview({
    tenantId,
    recordId: canonicalRecordId,
    minutesId: canonicalMinutesId,
    requestId: params.requestId,
    expectedRevision,
    decision: params.decision,
    comment: [params.comment.trim(), params.attestation?.trim()].filter(Boolean).join(" — "),
  });
  const receipt = requireRpcAvailable(res, "Submitting minutes review decision");
  return { receipt };
}

// ─── Publish Minutes (MT-36) ──────────────────────────────────────────────────

export async function publishMinutesAtomically(params: {
  tenantId?: string | null;
  recordId: string;
  meetingId: string;
  meetingTitle: string;
  meetingApprovalStatus?: string;
  minutesRecordId: string;
  minutesId: string;
  minutesStatus?: string;
  audience: string;
  recipientCount: number;
  note: string;
  actorName: string;
  requestId: string;
  expectedRevision?: number | null;
  minutesRevision?: number | null;
}): Promise<{ receipt: LifecycleCommitReceipt }> {
  const tenantId = resolveMeetingTenantId(params.tenantId);
  const canonicalRecordId = params.recordId || params.meetingId;
  const canonicalMinutesId = params.minutesRecordId || params.minutesId;

  const expectedRevision = await resolveMeetingRevision(
    canonicalRecordId,
    tenantId,
    params.expectedRevision,
  );
  let minutesRevision =
    typeof params.minutesRevision === "number" && params.minutesRevision >= 1
      ? Math.trunc(params.minutesRevision)
      : null;
  if (minutesRevision === null) {
    const minMeta = await readEntityRecordMeta("bms.minutes", canonicalMinutesId, tenantId);
    if (!minMeta) {
      throw new Error(`Unable to verify persisted revision for minutes ${canonicalMinutesId}.`);
    }
    minutesRevision = minMeta.revision;
  }

  const res = await preMeetingRpcService.commitLifecycleAction({
    action: "publish_minutes",
    tenantId,
    recordId: canonicalRecordId,
    requestId: params.requestId,
    expectedRevision,
    payload: {
      minutes_record_id: canonicalMinutesId,
      minutes_revision: minutesRevision,
      audience: params.audience,
      note: params.note.trim(),
    },
  });
  const receipt = requireRpcAvailable(res, "Publishing approved minutes");
  return { receipt };
}

// ─── Action Follow-Up & Progress (MT-38) ──────────────────────────────────────

export async function logActionFollowUpAtomically(params: {
  tenantId?: string | null;
  recordId: string;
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
}): Promise<{ receipt: LifecycleCommitReceipt }> {
  const tenantId = resolveMeetingTenantId(params.tenantId);
  const canonicalRecordId = params.recordId || params.meetingId;
  const canonicalActionId = params.actionRecordId || params.actionId;

  const expectedRevision = await resolveMeetingRevision(
    canonicalRecordId,
    tenantId,
    params.expectedRevision,
  );
  let actionRevision =
    typeof params.actionRevision === "number" && params.actionRevision >= 1
      ? Math.trunc(params.actionRevision)
      : null;
  if (actionRevision === null) {
    const actMeta = await readEntityRecordMeta("bms.actionitems", canonicalActionId, tenantId);
    if (!actMeta) {
      throw new Error(`Unable to verify persisted revision for action ${canonicalActionId}.`);
    }
    actionRevision = actMeta.revision;
  }

  const res = await preMeetingRpcService.commitLifecycleAction({
    action: "progress",
    tenantId,
    recordId: canonicalRecordId,
    requestId: params.requestId,
    expectedRevision,
    payload: {
      action_record_id: canonicalActionId,
      action_revision: actionRevision,
      status: params.nextStatus,
      progress_pct: Math.max(0, Math.min(100, Math.trunc(Number(params.progressPct) || 0))),
      note: params.note.trim(),
    },
  });
  const receipt = requireRpcAvailable(res, "Logging action follow-up progress");
  return { receipt };
}

// ─── Meeting Feedback (MT-39) ─────────────────────────────────────────────────

export async function submitMeetingFeedbackAtomic(params: {
  meetingId: string;
  meetingTitle: string;
  rating: number;
  anonymous: boolean;
  actorName: string;
  comments: string;
  requestId: string;
}): Promise<{ feedbackId: string }> {
  const feedbackId = stableRecordId("FBK", params.meetingId, params.requestId);
  const now = new Date().toISOString();

  await commitAtomicBatch([
    {
      entity_key: "bms.reviews",
      action: "create",
      record_id: feedbackId,
      payload: {
        id: feedbackId,
        review_id: feedbackId,
        meeting_id: params.meetingId,
        meeting_title: params.meetingTitle,
        review_type: "Meeting Feedback",
        rating: Math.max(1, Math.min(5, Math.trunc(Number(params.rating) || 5))),
        reviewer: params.anonymous ? "Anonymous Director" : params.actorName.trim() || "Board Member",
        comments: params.comments.trim(),
        anonymous: params.anonymous,
        request_id: params.requestId,
        created_at: now,
      },
    },
  ]);

  return { feedbackId };
}

// ─── Archive Meeting (MT-40) ──────────────────────────────────────────────────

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
}): Promise<{ receipt: LifecycleCommitReceipt }> {
  const tenantId = resolveMeetingTenantId(params.tenantId);
  const canonicalRecordId = params.recordId || params.meetingId;
  const expectedRevision = await resolveMeetingRevision(
    canonicalRecordId,
    tenantId,
    params.expectedRevision,
  );

  const minutesRevisions: Record<string, number> = {};
  for (const minId of params.signedMinutesIds) {
    const cleanId = minId.trim();
    if (!cleanId) continue;
    const meta = await readEntityRecordMeta("bms.minutes", cleanId, tenantId);
    if (!meta) {
      throw new Error(`Unable to verify persisted revision for minutes ${cleanId} before archival.`);
    }
    minutesRevisions[cleanId] = meta.revision;
  }

  const res = await preMeetingRpcService.commitLifecycleAction({
    action: "archive",
    tenantId,
    recordId: canonicalRecordId,
    requestId: params.requestId,
    expectedRevision,
    payload: {
      minutes_revisions: minutesRevisions,
      retention_years: Math.max(1, Math.trunc(Number(params.retentionYears) || 7)),
      legal_hold_note: params.legalHoldNote.trim(),
    },
  });
  const receipt = requireRpcAvailable(res, "Archiving the meeting");
  return { receipt };
}
