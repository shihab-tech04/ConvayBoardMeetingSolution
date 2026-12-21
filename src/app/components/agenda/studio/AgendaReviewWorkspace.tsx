import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  CheckCircle2,
  Edit2,
  Eye,
  FilePlus2,
  FileText,
  Info,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Send,
  X,
  XCircle,
} from "lucide-react";
import type {
  AgendaDocumentLink,
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
} from "../../../data/boardMeetingData";
import type { BmsUser } from "../../../data/bmsUsers";
import { hasAccess, type AccessSnapshot } from "../../../services/supabase/convayAccess";
import { formatAgendaHistoryTimestamp } from "../../../pages/register-stock/agendaHistoryPresentation";
import { StatusBadge } from "../../badges/StatusBadge";
import { Button } from "../../buttons/Button";
import { AppTextArea } from "../../forms/AppTextArea";
import { AgendaDocumentRenderer } from "./AgendaDocumentRenderer";
import { AgendaArchiveDialog } from "./AgendaArchiveDialog";
import { buildStudioOutlineNodes } from "./agendaHierarchyEngine";
import { AGENDA_STUDIO_COPY, type AgendaUiLocale } from "./agendaLocalization";
import {
  deriveActorScopeForAgenda,
  findIneligibleRoundApprovers,
  resolveAuthorizedAgendaProjection,
  summarizeApprovalProgress,
} from "./agendaPermissionsAndApproval";
import type { AgendaStudioMetadata, AgendaVersionSnapshot } from "./agendaStudioTypes";
import { AgendaTimelineView, AgendaVersionsView } from "./AgendaVersionsAndTimeline";
import { frozenAgendaSubmissionDate, projectAgendaReviewAttachments, reviewAttachmentProjections } from "./agendaReviewPresentation";
import "./agendaReviewPresentation.css";

export interface AgendaReviewWorkspaceProps {
  root: AgendaSubmission;
  childItems: readonly AgendaSubmission[];
  allAgendas: readonly AgendaSubmission[];
  studioMeta: AgendaStudioMetadata;
  docLinks: readonly AgendaDocumentLink[];
  documents: readonly BoardDocument[];
  versions: readonly DocumentVersion[];
  activeUsers: readonly BmsUser[];
  directoryIsServerScoped?: boolean;
  locale: AgendaUiLocale;
  currentUserId: string;
  currentUserName: string;
  access: AccessSnapshot;
  busy: boolean;
  errorMessage?: string | null;
  partialRecovery?: {
    rootId: string;
    mode: "sole" | "partial";
    error: string;
  } | null;
  publicationStatus?: "published" | "queued" | "failed" | null;
  onRetryPublication?: () => void;
  resolveUserName: (userId: string) => string;
  onBackToRegister: () => void;
  onEditDraft: () => void;
  onCreateNewVersion: () => void;
  onRetrySelfApproval?: () => void;
  onApprove: (note: string) => Promise<boolean>;
  onRequestRevision: (reason: string) => Promise<boolean>;
  onReject: (reason: string, impact: string) => Promise<boolean>;
  onPostComment: (params: {
    body: string;
    itemId?: string | null;
    parentCommentId?: string | null;
  }) => Promise<boolean>;
  onPreviewDocument: (docId: string, versionId?: string) => void;
  onPreviewFrozenAttachment?: (version: number, itemId: string, linkId: string, fileName: string) => void;
  onPreviewStagedAttachment?: (uploadId: string, fileName: string) => void;
  onReopenAgenda?: () => Promise<boolean> | void;
  onArchiveAgenda?: (reason: string) => Promise<boolean> | void;
  onRestoreAgenda?: () => Promise<boolean> | void;
  canLifecycleManage?: boolean;
  onFetchExactHistoricalSnapshot?: (
    versionNumber: number,
  ) => Promise<
    | { ok: true; snapshot: AgendaVersionSnapshot; readOnly: true }
    | { ok: false; error: string }
  >;
  requestedVersionNumber?: number | null;
  historicalOnly?: boolean;
  requestedRoundNumber?: number | null;
  focusedItemId?: string | null;
  onCloseModal?: () => void;
}

type ReviewTab = "agenda" | "comments" | "versions" | "timeline";
type InlineDecisionMode = "none" | "approve" | "revision" | "reject";
type ReviewDocZoom = "fit" | 75 | 100 | 125;

export function AgendaReviewWorkspace({
  root,
  childItems,
  allAgendas,
  studioMeta,
  docLinks,
  documents,
  versions,
  activeUsers,
  directoryIsServerScoped = false,
  locale,
  currentUserId,
  currentUserName,
  access,
  busy,
  errorMessage,
  partialRecovery,
  publicationStatus,
  onRetryPublication,
  resolveUserName,
  onBackToRegister,
  onEditDraft,
  onCreateNewVersion,
  onRetrySelfApproval,
  onApprove,
  onRequestRevision,
  onReject,
  onPostComment,
  onPreviewDocument,
  onPreviewFrozenAttachment,
  onPreviewStagedAttachment,
  onReopenAgenda,
  onArchiveAgenda,
  onRestoreAgenda,
  canLifecycleManage = false,
  onFetchExactHistoricalSnapshot,
  requestedVersionNumber = null,
  historicalOnly = false,
  requestedRoundNumber = null,
  focusedItemId = null,
  onCloseModal,
}: AgendaReviewWorkspaceProps) {
  const copy = AGENDA_STUDIO_COPY[locale].review;
  const [activeTab, setActiveTab] = useState<ReviewTab>("agenda");
  const [docZoom, setDocZoom] = useState<ReviewDocZoom>("fit");
  const [decisionMode, setDecisionMode] = useState<InlineDecisionMode>("none");
  const [noteInput, setNoteInput] = useState("");
  const [reasonInput, setReasonInput] = useState("");
  const [impactInput, setImpactInput] = useState("");
  const [decisionError, setDecisionError] = useState("");
  const [archiveDialogOpen, setArchiveDialogOpen] = useState(false);

  // Comment composer state
  const [commentBody, setCommentBody] = useState("");
  const [commentItemId, setCommentItemId] = useState<string>("");
  const [replyToId, setReplyToId] = useState<string | null>(null);
  const [commentFilterVersion, setCommentFilterVersion] = useState<string>("current");

  const scope = useMemo(
    () => deriveActorScopeForAgenda(root, currentUserId, currentUserName, access, studioMeta),
    [root, currentUserId, currentUserName, access, studioMeta],
  );

  // R08 / R05 / C14: Single authorized projection model — never falls back to mutable live data when a required frozen snapshot is missing
  const projection = useMemo(
    () =>
      resolveAuthorizedAgendaProjection({
        root,
        liveChildItems: childItems,
        liveDocLinks: docLinks,
        studioMeta,
        scope,
        requestedVersionNumber,
      }),
    [root, childItems, docLinks, studioMeta, scope, requestedVersionNumber],
  );


  const isHistoricalOnly = historicalOnly || projection.isHistoricalOnly;

  const displayRoot = projection.displayedRoot;
  const displayItems = projection.displayedItems;
  const displayDocLinks = projection.displayedDocLinks;
  const displayMeta = projection.displayedStudioMeta;

  const isEditableDraft = ["Draft", "Incomplete", "Reopened", "Revision Requested"].includes(
    projection.displayedStatus,
  );
  const progress = useMemo(
    () =>
      summarizeApprovalProgress(displayMeta, {
        allowUnsentEmptyRound: isEditableDraft,
      }),
    [displayMeta, isEditableDraft],
  );

  const ineligibleApprovers = useMemo(() => {
    if (directoryIsServerScoped) return [];
    if (!["Pending Approval", "Partially Approved"].includes(projection.displayedStatus)) return [];
    return findIneligibleRoundApprovers(
      displayMeta,
      activeUsers,
      access,
      displayRoot.confidentiality,
    );
  }, [access, activeUsers, directoryIsServerScoped, displayRoot.confidentiality, projection.displayedStatus, displayMeta]);

  const outlineNodes = useMemo(
    () =>
      projection.snapshotIntegrityError || !projection.authorized
        ? []
        : buildStudioOutlineNodes(displayRoot.id, "0", [displayRoot, ...displayItems]),
    [displayRoot, displayItems, projection.authorized, projection.snapshotIntegrityError],
  );

  const treeIds = useMemo(
    () => new Set([displayRoot.id, ...displayItems.map((i) => i.id)]),
    [displayRoot.id, displayItems],
  );
  const frozenSnapshot = !isEditableDraft ? projection.activeSnapshot : null;
  const reviewAttachments = useMemo(
    () => projectAgendaReviewAttachments(
      frozenSnapshot?.attachment_links ?? displayDocLinks,
      frozenSnapshot ? [] : (displayMeta.staged_attachments ?? []),
      treeIds,
      documents,
    ),
    [frozenSnapshot, displayDocLinks, displayMeta.staged_attachments, treeIds, documents],
  );
  const frozenProjections = useMemo(
    () => frozenSnapshot ? reviewAttachmentProjections(reviewAttachments) : undefined,
    [frozenSnapshot, reviewAttachments],
  );

  const roundDecisions = displayMeta.round_decisions.filter(
    (d) => d.round_version === displayMeta.round_version,
  );

  const visibleComments = useMemo(() => {
    const targetVersion =
      commentFilterVersion === "current"
        ? projection.displayedVersionNumber
        : Number(commentFilterVersion);
    return projection.visibleComments
      .filter((c) => {
        if (commentFilterVersion === "all") return true;
        return c.round_version === targetVersion;
      })
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
  }, [projection.displayedVersionNumber, projection.visibleComments, commentFilterVersion]);

  const topLevelComments = visibleComments.filter((c) => !c.parent_comment_id);
  const repliesFor = (parentId: string) =>
    visibleComments.filter((c) => c.parent_comment_id === parentId);

  const resetDecisionPanel = () => {
    setDecisionMode("none");
    setNoteInput("");
    setReasonInput("");
    setImpactInput("");
    setDecisionError("");
  };

  const submitInlineDecision = async () => {
    setDecisionError("");
    if (decisionMode === "approve") {
      const ok = await onApprove(noteInput);
      if (ok) resetDecisionPanel();
      return;
    }
    if (decisionMode === "revision") {
      if (!reasonInput.trim()) {
        setDecisionError("Revision reason is required.");
        return;
      }
      const ok = await onRequestRevision(reasonInput);
      if (ok) resetDecisionPanel();
      return;
    }
    if (decisionMode === "reject") {
      if (!reasonInput.trim()) {
        setDecisionError("Rejection reason is required.");
        return;
      }
      const ok = await onReject(reasonInput, impactInput);
      if (ok) resetDecisionPanel();
    }
  };

  const handleSubmitComment = async () => {
    if (!commentBody.trim()) return;
    const ok = await onPostComment({
      body: commentBody.trim(),
      itemId: commentItemId || null,
      parentCommentId: replyToId,
    });
    if (ok) {
      setCommentBody("");
      setReplyToId(null);
    }
  };

  const canReadDocs = !access.error && hasAccess("doc_view", access);
  const showDecisionControls =
    projection.authorized &&
    !isHistoricalOnly &&
    !projection.snapshotIntegrityError &&
    progress.validSet &&
    (scope.canApproveRound || scope.canRequestRevisionRound || scope.canRejectRound);
  const hasRecovery = Boolean(partialRecovery && partialRecovery.rootId === root.id);
  const isActiveRound = ["Pending Approval", "Partially Approved"].includes(projection.displayedStatus);
  // Archive state belongs to the live agenda. Frozen snapshot content predates
  // an archive and must not control lifecycle actions for the current version.
  const isArchivedRoot = Boolean(root.archived_at || root.approval_status === "Archived");
  const isBoundToMeeting = Boolean(root.meeting_id && root.meeting_id.trim().length > 0);
  const canTriggerLifecycleActor = scope.isMaker || (!access.error && hasAccess("agd_approve", access));
  const showReopenBtn =
    Boolean(onReopenAgenda) &&
    canLifecycleManage &&
    !isHistoricalOnly &&
    canTriggerLifecycleActor &&
    !isActiveRound &&
    !isArchivedRoot &&
    ["Approved", "Rejected"].includes(projection.displayedStatus);
  const showArchiveBtn =
    Boolean(onArchiveAgenda) &&
    canLifecycleManage &&
    !isHistoricalOnly &&
    canTriggerLifecycleActor &&
    !isActiveRound &&
    !isArchivedRoot &&
    !isBoundToMeeting &&
    ["Approved", "Rejected", "Revision Requested"].includes(projection.displayedStatus);
  const showRestoreBtn =
    Boolean(onRestoreAgenda) &&
    canLifecycleManage &&
    !isHistoricalOnly &&
    canTriggerLifecycleActor &&
    isArchivedRoot;

  if (!projection.authorized) {
    return (
      <div
        data-testid="agenda-review-workspace"
        style={{
          boxSizing: "border-box",
          width: "100%",
          maxWidth: 960,
          margin: "0 auto",
          padding: "20px 16px",
        }}
      >
        <Button variant="ghost" size="sm" leadingIcon={ArrowLeft} onClick={onBackToRegister}>
          {locale === "bn" ? "তালিকায় ফিরুন" : "Back to Register"}
        </Button>
        <div
          role="alert"
          data-testid="unauthorized-review-banner"
          style={{
            marginTop: 16,
            padding: "16px 18px",
            borderRadius: 10,
            border: "1px solid var(--color-error)",
            backgroundColor: "var(--color-error-alpha-8)",
            color: "var(--color-error)",
            fontSize: "0.88rem",
            display: "flex",
            alignItems: "center",
            gap: 10,
          }}
        >
          <AlertTriangle size={18} aria-hidden="true" />
          <span>{projection.snapshotIntegrityError || "You do not have permission to view this agenda."}</span>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="agenda-review-workspace"
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
        backgroundColor: "var(--color-background)",
      }}
    >
      {/* Top Action Header */}
      <header
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          padding: "10px clamp(10px, 2vw, 20px)",
          backgroundColor: "var(--color-surface)",
          borderBottom: "1px solid var(--color-border)",
          flexShrink: 0,
          flexWrap: "nowrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flex: "1 1 auto", overflow: "hidden" }}>
          <div style={{ flexShrink: 0 }}>
            <Button variant="ghost" size="sm" leadingIcon={ArrowLeft} onClick={onBackToRegister}>
              {locale === "bn" ? "তালিকায় ফিরুন" : "Back to Register"}
            </Button>
          </div>
          <span style={{ fontSize: "0.88rem", fontWeight: 700, color: "var(--color-text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0, flex: "1 1 auto" }}>
            {displayRoot.agenda_title || "Untitled Agenda"}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0, flexWrap: "nowrap" }}>
          {scope.canEditDraft && !isHistoricalOnly && !projection.activeSnapshot && (
            <Button variant="secondary" size="sm" leadingIcon={Edit2} onClick={onEditDraft} disabled={busy}>
              {locale === "bn" ? "বিল্ডারে সম্পাদনা" : "Edit in Builder"}
            </Button>
          )}
          {scope.canCreateNewVersion && !isHistoricalOnly && (
            <Button
              variant="primary"
              size="sm"
              leadingIcon={FilePlus2}
              onClick={onCreateNewVersion}
              disabled={busy}
            >
              {copy.createNewVersion} (v{studioMeta.business_version + 1})
            </Button>
          )}
          {showReopenBtn && (
            <Button
              variant="secondary"
              size="sm"
              leadingIcon={RotateCw}
              onClick={() => void onReopenAgenda?.()}
              disabled={busy}
            >
              {copy.reopenAgenda}
            </Button>
          )}
          {showArchiveBtn && (
            <Button
              variant="ghost"
              size="sm"
              leadingIcon={Archive}
              onClick={() => setArchiveDialogOpen(true)}
              disabled={busy}
            >
              {copy.archiveAgenda}
            </Button>
          )}
          {showRestoreBtn && (
            <Button
              variant="secondary"
              size="sm"
              leadingIcon={RotateCcw}
              onClick={() => void onRestoreAgenda?.()}
              disabled={busy}
            >
              {copy.restoreAgenda}
            </Button>
          )}
          {onCloseModal && (
            <button
              type="button"
              onClick={onCloseModal}
              disabled={busy}
              className="app-modal-close"
              aria-label={locale === "bn" ? "বন্ধ করুন" : "Close modal"}
            >
              <X size={16} strokeWidth={2} aria-hidden="true" />
            </button>
          )}
        </div>
      </header>

      <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
        <div
          style={{
            boxSizing: "border-box",
            width: "100%",
            maxWidth: 1180,
            margin: "0 auto",
            padding: "12px clamp(10px, 2.5vw, 24px) 48px",
            overflowX: "hidden",
          }}
        >

      {hasRecovery && partialRecovery && (
        <div
          role="alert"
          className="print:hidden"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
            padding: "10px 14px",
            borderRadius: 8,
            border: "1px solid var(--color-warning)",
            backgroundColor: "var(--color-warning-alpha-8)",
            color: "var(--color-on-warning-container)",
            fontSize: "0.82rem",
            marginBottom: 12,
          }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <AlertTriangle size={15} aria-hidden="true" />
            <span>
              Version v{studioMeta.business_version} is submitted (Pending Approval), but your self-approval did not complete: {partialRecovery.error}
            </span>
          </span>
          {onRetrySelfApproval && (
            <Button
              variant="primary"
              size="sm"
              leadingIcon={RefreshCw}
              disabled={busy}
              onClick={onRetrySelfApproval}
            >
              Retry Recording My Approval
            </Button>
          )}
        </div>
      )}

      {(publicationStatus === "queued" || publicationStatus === "failed") && (
        <div
          role="status"
          data-testid="review-publication-status-banner"
          className="print:hidden"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
            padding: "9px 14px",
            borderRadius: 8,
            border: `1px solid ${publicationStatus === "failed" ? "var(--color-error)" : "var(--color-warning)"}`,
            backgroundColor: publicationStatus === "failed" ? "var(--color-error-alpha-8)" : "var(--color-warning-alpha-8)",
            color: publicationStatus === "failed" ? "var(--color-error)" : "var(--color-on-warning-container)",
            fontSize: "0.81rem",
            marginBottom: 12,
          }}
        >
          <span>
            {publicationStatus === "failed"
              ? "Document library publication failed after approval. The approval decision is preserved; retry publication without re-voting."
              : "Document library publication is queued in the background."}
          </span>
          {publicationStatus === "failed" && onRetryPublication && (
            <Button variant="secondary" size="sm" leadingIcon={RefreshCw} disabled={busy} onClick={onRetryPublication}>
              Retry Publication
            </Button>
          )}
        </div>
      )}

      {projection.snapshotIntegrityError && (
        <div
          role="alert"
          data-testid="snapshot-integrity-error-banner"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "12px 14px",
            borderRadius: 8,
            border: "1px solid var(--color-error)",
            backgroundColor: "var(--color-error-alpha-8)",
            color: "var(--color-error)",
            fontSize: "0.84rem",
            marginBottom: 12,
          }}
        >
          <AlertTriangle size={16} style={{ flexShrink: 0 }} aria-hidden="true" />
          <span>{projection.snapshotIntegrityError}</span>
        </div>
      )}

      {!progress.validSet && progress.integrityError && !isHistoricalOnly && (
        <div
          role="alert"
          data-testid="round-integrity-error-banner"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "10px 14px",
            borderRadius: 8,
            border: "1px solid var(--color-error)",
            backgroundColor: "var(--color-error-alpha-8)",
            color: "var(--color-error)",
            fontSize: "0.83rem",
            marginBottom: 12,
          }}
        >
          <AlertTriangle size={15} style={{ flexShrink: 0 }} aria-hidden="true" />
          <span>Approval round integrity error: {progress.integrityError}</span>
        </div>
      )}

      {ineligibleApprovers.length > 0 && (
        <div
          role="alert"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "10px 14px",
            borderRadius: 8,
            border: "1px solid var(--color-error)",
            backgroundColor: "var(--color-error-alpha-8)",
            color: "var(--color-error)",
            fontSize: "0.83rem",
            marginBottom: 12,
          }}
        >
          <AlertTriangle size={15} aria-hidden="true" />
          <span>
            Assigned approver(s) no longer eligible or deactivated: {ineligibleApprovers.map((c) => c.name).join(", ")}.
          </span>
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "10px 14px",
            borderRadius: 8,
            border: "1px solid var(--color-error)",
            backgroundColor: "var(--color-error-alpha-8)",
            color: "var(--color-error)",
            fontSize: "0.83rem",
            marginBottom: 12,
          }}
        >
          <AlertTriangle size={15} aria-hidden="true" />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* Status, Maker, Version & Parallel Unanimous Progress Header */}
      <section
        style={{
          backgroundColor: "var(--color-surface)",
          border: "1px solid var(--color-border)",
          borderRadius: 10,
          padding: "14px 16px",
          marginBottom: 14,
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, flexWrap: "wrap" }}>
          <div style={{ minWidth: 0, width: "100%" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 4 }}>
              <span style={{ fontSize: "0.74rem", fontWeight: 700, padding: "2px 7px", borderRadius: 4, backgroundColor: "var(--color-surface-selected)", color: "var(--color-primary)" }}>
                {isHistoricalOnly
                  ? `Snapshot: v${projection.displayedVersionNumber}`
                  : `Current: v${projection.displayedVersionNumber}`}
              </span>
              {displayMeta.approved_version && (
                <span style={{ fontSize: "0.74rem", fontWeight: 700, padding: "2px 7px", borderRadius: 4, backgroundColor: "var(--color-success-alpha-10)", color: "var(--color-success)" }}>
                  Approved: v{displayMeta.approved_version}
                </span>
              )}
              <StatusBadge value={isArchivedRoot && !isHistoricalOnly ? "Archived" : projection.displayedStatus} />
              {roundDecisions.length > 0 && (
                <span style={{ fontSize: "0.76rem", fontWeight: 600, color: "var(--color-text-secondary)", fontVariantNumeric: "tabular-nums" }}>
                  Progress: <strong>{progress.label}</strong> approved
                </span>
              )}
            </div>
            <h1 style={{ margin: "0 0 3px", fontSize: "1.12rem", fontWeight: 700, color: "var(--color-text-primary)", overflowWrap: "anywhere" }}>
              {displayRoot.agenda_title || "Untitled Agenda"}
            </h1>
            <div style={{ fontSize: "0.78rem", color: "var(--color-text-secondary)", overflowWrap: "anywhere", lineHeight: 1.45 }}>
              Maker: <strong>{displayRoot.submitted_by || resolveUserName(displayRoot.owner_user_id ?? "") || "—"}</strong>
              {" · "}Submitted: {formatAgendaHistoryTimestamp(displayRoot.updated_at || displayRoot.created_at)}
              {" · "}Next action: <strong>{scope.nextActionText}</strong>
            </div>
          </div>
        </div>

        {/* Per-Approver Decisions & CC Roster */}
        {(roundDecisions.length > 0 || displayMeta.recipients_to.length > 0 || displayMeta.recipients_cc.length > 0) && (
          <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--color-border-subtle)", display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
              <span style={{ fontSize: "0.73rem", fontWeight: 700, color: "var(--color-text-secondary)" }}>
                To Approvers:
              </span>
              {(roundDecisions.length > 0
                ? roundDecisions
                : displayMeta.recipients_to.map((r) => ({
                    ...r,
                    round_version: displayMeta.round_version,
                    decision: "pending" as const,
                  }))
              ).map((dec, idx) => {
                const decAny = dec as { approver_user_id?: string; approver_name?: string };
                const decKey = dec.user_id || decAny.approver_user_id || `dec-${idx}`;
                const decName = dec.name || decAny.approver_name || resolveUserName(dec.user_id || decAny.approver_user_id || "");
                return (
                  <span
                    key={decKey}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 5,
                      padding: "2px 8px",
                      borderRadius: 6,
                      border: "1px solid var(--color-border)",
                      backgroundColor: "var(--color-surface-secondary)",
                      fontSize: "0.74rem",
                    }}
                  >
                    <strong style={{ color: "var(--color-text-primary)" }}>{decName}</strong>
                    <span style={{ color: decisionColor(dec.decision), fontWeight: 600, textTransform: "capitalize" }}>
                      {dec.decision.replace(/_/g, " ")}
                    </span>
                  </span>
                );
              })}
            </div>

            {displayMeta.recipients_cc.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 5, alignItems: "center" }}>
                <span style={{ fontSize: "0.73rem", fontWeight: 700, color: "var(--color-text-secondary)" }}>
                  CC:
                </span>
                {displayMeta.recipients_cc.map((r, idx) => (
                  <span key={r.user_id || `cc-${idx}`} style={{ fontSize: "0.74rem", color: "var(--color-text-secondary)", padding: "1px 6px", borderRadius: 5, backgroundColor: "var(--color-background-subtle)", border: "1px solid var(--color-border-subtle)" }}>
                    {r.name}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* CC Read-Only & Pinned Historical Version/Round/Item Explicit Banner */}
        {(scope.isCcRecipient || isHistoricalOnly || requestedVersionNumber != null) && (
          <div
            role="status"
            data-testid="review-pinned-version-banner"
            style={{
              marginTop: 10,
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "7px 10px",
              borderRadius: 8,
              backgroundColor: "var(--color-surface-secondary)",
              border: "1px solid var(--color-border)",
              fontSize: "0.78rem",
              color: "var(--color-text-secondary)",
            }}
          >
            <Info size={14} style={{ color: "var(--color-primary)", flexShrink: 0 }} aria-hidden="true" />
            <span>
              {isHistoricalOnly
                ? `You are viewing your authorized historical snapshot (v${projection.displayedVersionNumber}${requestedRoundNumber ? ` · Round r${requestedRoundNumber}` : ""}${focusedItemId && focusedItemId !== displayRoot.id ? ` · Item ${focusedItemId}` : ""}) in read-only mode.`
                : requestedVersionNumber != null
                  ? `Viewing version v${projection.displayedVersionNumber}${requestedRoundNumber ? ` · Round r${requestedRoundNumber}` : ""}${focusedItemId && focusedItemId !== displayRoot.id ? ` · Item ${focusedItemId}` : ""}.`
                  : copy.ccReadOnlyNotice}
            </span>
          </div>
        )}


        {/* Inline Approval Controls — ONLY for Undecided Authorized To Approvers */}
        {showDecisionControls && (
          <div
            data-testid="review-approval-controls"
            style={{
              marginTop: 10,
              padding: "10px 12px",
              borderRadius: 8,
              border: "1px solid var(--color-border-strong)",
              backgroundColor: "var(--color-background-subtle)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
              <span style={{ fontSize: "0.8rem", fontWeight: 700, color: "var(--color-text-primary)" }}>
                Your Approval Decision for v{projection.displayedVersionNumber}
              </span>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {scope.canApproveRound && (
                  <Button
                    variant="primary"
                    size="sm"
                    leadingIcon={CheckCircle2}
                    disabled={busy || ineligibleApprovers.length > 0}
                    onClick={() => {
                      setDecisionMode("approve");
                      setDecisionError("");
                    }}
                  >
                    {copy.approve}
                  </Button>
                )}
                {scope.canRequestRevisionRound && (
                  <Button
                    variant="secondary"
                    size="sm"
                    leadingIcon={RotateCcw}
                    disabled={busy || ineligibleApprovers.length > 0}
                    onClick={() => {
                      setDecisionMode("revision");
                      setDecisionError("");
                    }}
                  >
                    {copy.requestRevision}
                  </Button>
                )}
                {scope.canRejectRound && (
                  <Button
                    variant="destructive-subtle"
                    size="sm"
                    leadingIcon={XCircle}
                    disabled={busy || ineligibleApprovers.length > 0}
                    onClick={() => {
                      setDecisionMode("reject");
                      setDecisionError("");
                    }}
                  >
                    {copy.reject}
                  </Button>
                )}
              </div>
            </div>

            {decisionMode !== "none" && (
              <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
                {decisionMode === "approve" && (
                  <AppTextArea
                    id="review-approve-note"
                    label="Approval Note (optional)"
                    value={noteInput}
                    onChange={setNoteInput}
                    rows={2}
                    placeholder="Optional approval remarks…"
                  />
                )}
                {decisionMode === "revision" && (
                  <AppTextArea
                    id="review-revision-reason"
                    label="Revision Reason *"
                    value={reasonInput}
                    onChange={(v) => {
                      setReasonInput(v);
                      setDecisionError("");
                    }}
                    rows={2}
                    placeholder="Specify what changes the maker needs to complete…"
                  />
                )}
                {decisionMode === "reject" && (
                  <>
                    <AppTextArea
                      id="review-reject-reason"
                      label="Rejection Reason *"
                      value={reasonInput}
                      onChange={(v) => {
                        setReasonInput(v);
                        setDecisionError("");
                      }}
                      rows={2}
                      placeholder="Provide a clear reason for rejecting this agenda…"
                    />
                    <AppTextArea
                      id="review-reject-impact"
                      label="Impact / Follow-up (optional)"
                      value={impactInput}
                      onChange={setImpactInput}
                      rows={2}
                      placeholder="Optional impact or next step guidance…"
                    />
                  </>
                )}

                {decisionError && (
                  <p role="alert" style={{ margin: 0, fontSize: "0.78rem", color: "var(--color-error)", fontWeight: 600 }}>
                    {decisionError}
                  </p>
                )}

                <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                  <Button variant="ghost" size="sm" onClick={resetDecisionPanel} disabled={busy}>
                    Cancel
                  </Button>
                  <Button variant="primary" size="sm" onClick={() => void submitInlineDecision()} disabled={busy}>
                    {busy ? "Recording…" : "Confirm Decision"}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Workspace Tabs: Agenda | Comments | Versions | Timeline */}
      <div
        role="tablist"
        aria-label="Agenda review sections"
        style={{
          display: "flex",
          gap: 4,
          borderBottom: "1px solid var(--color-border)",
          marginBottom: 14,
          flexWrap: "nowrap",
          overflowX: "auto",
          scrollbarWidth: "none",
        }}
      >
        {(
          [
            ["agenda", copy.agendaTab, null],
            ["comments", copy.commentsTab, projection.visibleComments.length],
            ["versions", copy.versionsTab, Math.max(1, projection.permittedSnapshots.length)],
            ["timeline", copy.timelineTab, projection.visibleTimeline.length],
          ] as const
        ).map(([id, label, count]) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(id)}
              style={{
                padding: "7px 10px",
                border: "none",
                borderBottom: active ? "2px solid var(--color-primary)" : "2px solid transparent",
                backgroundColor: "transparent",
                color: active ? "var(--color-primary)" : "var(--color-text-secondary)",
                fontWeight: active ? 700 : 500,
                fontSize: "0.81rem",
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                whiteSpace: "nowrap",
                flexShrink: 0,
              }}
            >
              <span>{label}</span>
              {count !== null && (
                <span style={{ fontSize: "0.72rem", opacity: 0.75, fontVariantNumeric: "tabular-nums" }}>
                  ({count})
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Tab Panel: Frozen Agenda Document */}
      {activeTab === "agenda" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {projection.snapshotIntegrityError ? (
            <div
              data-testid="snapshot-missing-document-placeholder"
              style={{
                padding: "24px 18px",
                borderRadius: 10,
                border: "1px dashed var(--color-error)",
                backgroundColor: "var(--color-surface)",
                color: "var(--color-text-secondary)",
                fontSize: "0.85rem",
                textAlign: "center",
              }}
            >
              Document rendering is withheld because the required frozen snapshot for v{projection.displayedVersionNumber} is missing. Live mutable draft data is never substituted in Review mode.
            </div>
          ) : (
            <>
              {reviewAttachments.length > 0 && (
                <div
                  style={{
                    padding: "10px 14px",
                    borderRadius: 10,
                    backgroundColor: "var(--color-surface)",
                    border: "1px solid var(--color-border)",
                  }}
                >
                  <div style={{ fontSize: "0.78rem", fontWeight: 700, color: "var(--color-text-secondary)", marginBottom: 6 }}>
                    {locale === "bn" ? "সহায়ক নথি" : "Supporting documents"} ({reviewAttachments.length})
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {reviewAttachments.map((attachment) => {
                      const canOpen = frozenSnapshot
                        ? Boolean(onPreviewFrozenAttachment) && (attachment.kind === "staged" || canReadDocs)
                        : attachment.kind === "staged" ? Boolean(onPreviewStagedAttachment) : canReadDocs;
                      const openAttachment = () => {
                        if (!canOpen) return;
                        if (frozenSnapshot) {
                          onPreviewFrozenAttachment?.(projection.displayedVersionNumber, attachment.itemId, attachment.linkId, attachment.fileName);
                        } else if (attachment.kind === "staged") {
                          onPreviewStagedAttachment?.(attachment.staged.upload_id, attachment.fileName);
                        } else {
                          onPreviewDocument(attachment.link.document_id, attachment.link.document_version_id);
                        }
                      };
                      return (
                        <button
                          key={attachment.linkId}
                          type="button"
                          disabled={!canOpen}
                          onClick={openAttachment}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 6,
                            padding: "4px 9px",
                            borderRadius: 6,
                            border: "1px solid var(--color-border)",
                            backgroundColor: "var(--color-surface-secondary)",
                            color: canOpen ? "var(--color-text-primary)" : "var(--color-text-muted)",
                            fontSize: "0.76rem",
                            cursor: canOpen ? "pointer" : "not-allowed",
                          }}
                        >
                          <FileText size={12} aria-hidden="true" />
                          <span>{attachment.fileName}</span>
                          {canOpen && <Eye size={12} aria-hidden="true" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Document-First Zoom/Fit & Section Comment Anchor Controls (excluded from print) */}
              <div
                data-testid="review-document-toolbar"
                className="print:hidden"
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  flexWrap: "wrap",
                  padding: "7px 12px",
                  borderRadius: 8,
                  backgroundColor: "var(--color-surface)",
                  border: "1px solid var(--color-border)",
                  fontSize: "0.75rem",
                }}
              >
                <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  <span style={{ color: "var(--color-text-secondary)", fontWeight: 600, marginRight: 4 }}>
                    {locale === "bn" ? "জুম:" : "Zoom:"}
                  </span>
                  {(["fit", 75, 100, 125] as const).map((z) => {
                    const active = docZoom === z;
                    return (
                      <button
                        key={String(z)}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setDocZoom(z)}
                        style={{
                          padding: "2px 8px",
                          borderRadius: 5,
                          border: `1px solid ${active ? "var(--color-primary)" : "var(--color-border)"}`,
                          backgroundColor: active ? "var(--color-surface-selected)" : "var(--color-surface)",
                          color: active ? "var(--color-primary)" : "var(--color-text-primary)",
                          fontWeight: active ? 700 : 500,
                          fontSize: "0.73rem",
                          cursor: "pointer",
                        }}
                      >
                        {z === "fit" ? (locale === "bn" ? "ফিট" : "Fit") : `${z}%`}
                      </button>
                    );
                  })}
                </div>

                {scope.canComment && !root.archived_at && !isHistoricalOnly && outlineNodes.length > 0 && (
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <select
                      aria-label="Jump to section comment"
                      value={commentItemId}
                      onChange={(e) => setCommentItemId(e.target.value)}
                      style={{
                        border: "1px solid var(--color-border)",
                        borderRadius: 5,
                        padding: "2px 6px",
                        fontSize: "0.73rem",
                        backgroundColor: "var(--color-surface)",
                        color: "var(--color-text-primary)",
                      }}
                    >
                      <option value="">{locale === "bn" ? "সাধারণ মন্তব্য" : "General agenda"}</option>
                      {outlineNodes.map((n) => (
                        <option key={n.item.id} value={n.item.id}>
                          {n.level === 1 ? "ROOT" : n.serial}: {n.item.agenda_title}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      data-testid="review-section-comment-btn"
                      onClick={() => setActiveTab("comments")}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        padding: "3px 8px",
                        borderRadius: 5,
                        border: "1px solid var(--color-border)",
                        backgroundColor: "var(--color-surface-secondary)",
                        color: "var(--color-primary)",
                        fontSize: "0.73rem",
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      <MessageSquare size={11} aria-hidden="true" />
                      <span>{locale === "bn" ? "মন্তব্য করুন" : "Comment on section"}</span>
                    </button>
                  </div>
                )}
              </div>

              <div
                data-frozen-agenda-view={frozenSnapshot ? "true" : undefined}
                data-testid="review-document-zoom-frame"
                data-zoom={String(docZoom)}
                style={{
                  transform: docZoom === "fit" || docZoom === 100 ? undefined : `scale(${docZoom / 100})`,
                  transformOrigin: "top center",
                }}
              >
                <AgendaDocumentRenderer
                  root={frozenSnapshot ? { ...displayRoot, submission_date: frozenAgendaSubmissionDate(displayRoot.submission_date, frozenSnapshot.frozen_at) } : displayRoot}
                  items={displayItems}
                  frozenAttachmentProjections={frozenProjections}
                  docLinks={displayDocLinks}
                  documents={documents}
                  versions={versions}
                  templateKey={displayMeta.template_key}
                  studioMeta={displayMeta}
                  locale={locale}
                  resolveUserName={resolveUserName}
                />
              </div>
            </>
          )}
        </div>
      )}

      {/* Tab Panel: Version-Specific Comments & Replies */}
      {activeTab === "comments" && (
        <section
          data-testid="agenda-comments-panel"
          style={{
            backgroundColor: "var(--color-surface)",
            border: "1px solid var(--color-border)",
            borderRadius: 10,
            padding: "16px 18px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", marginBottom: 14 }}>
            <h2 style={{ margin: 0, fontSize: "0.95rem", fontWeight: 700, color: "var(--color-text-primary)", display: "inline-flex", alignItems: "center", gap: 6 }}>
              <MessageSquare size={15} style={{ color: "var(--color-primary)" }} aria-hidden="true" />
              Comments &amp; Review Discussion
            </h2>
            <select
              aria-label="Filter comments by version"
              value={commentFilterVersion}
              onChange={(e) => setCommentFilterVersion(e.target.value)}
              style={{
                border: "1px solid var(--color-border)",
                borderRadius: 6,
                padding: "4px 8px",
                backgroundColor: "var(--color-input-background)",
                color: "var(--color-text-primary)",
                fontSize: "0.78rem",
              }}
            >
              <option value="current">Current v{projection.displayedVersionNumber}</option>
              <option value="all">All authorized versions ({projection.visibleComments.length})</option>
            </select>
          </div>

          {scope.canComment && !root.archived_at && !isHistoricalOnly && (
            <div style={{ padding: "12px", borderRadius: 8, backgroundColor: "var(--color-background-subtle)", border: "1px solid var(--color-border-subtle)", marginBottom: 16 }}>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8, alignItems: "center" }}>
                <select
                  aria-label="Reference agenda item"
                  value={commentItemId}
                  onChange={(e) => setCommentItemId(e.target.value)}
                  style={{
                    border: "1px solid var(--color-border)",
                    borderRadius: 6,
                    padding: "4px 8px",
                    backgroundColor: "var(--color-surface)",
                    color: "var(--color-text-primary)",
                    fontSize: "0.77rem",
                  }}
                >
                  <option value="">General agenda comment</option>
                  {outlineNodes.map((n) => (
                    <option key={n.item.id} value={n.item.id}>
                      {n.level === 1 ? "ROOT" : n.serial}: {n.item.agenda_title}
                    </option>
                  ))}
                </select>
                {replyToId && (
                  <button
                    type="button"
                    onClick={() => setReplyToId(null)}
                    style={{ border: "none", backgroundColor: "transparent", color: "var(--color-primary)", fontSize: "0.75rem", cursor: "pointer" }}
                  >
                    Replying to thread · Cancel reply
                  </button>
                )}
              </div>

              <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
                <div style={{ flex: 1 }}>
                  <AppTextArea
                    id="studio-review-comment-input"
                    label="Add Comment"
                    value={commentBody}
                    onChange={setCommentBody}
                    rows={2}
                    placeholder="Post a review note, question, or observation tied to this version…"
                    disabled={busy}
                  />
                </div>
                <Button
                  variant="primary"
                  size="sm"
                  leadingIcon={Send}
                  disabled={busy || !commentBody.trim()}
                  onClick={() => void handleSubmitComment()}
                >
                  Post Comment
                </Button>
              </div>
            </div>
          )}

          {topLevelComments.length === 0 ? (
            <p style={{ margin: 0, fontSize: "0.82rem", color: "var(--color-text-secondary)" }}>
              No comments on this version yet.
            </p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {topLevelComments.map((comment) => {
                const replies = repliesFor(comment.id);
                return (
                  <div
                    key={comment.id}
                    style={{
                      padding: "10px 12px",
                      borderRadius: 8,
                      border: "1px solid var(--color-border-subtle)",
                      backgroundColor: "var(--color-surface)",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <strong style={{ fontSize: "0.82rem", color: "var(--color-text-primary)" }}>{comment.author_name}</strong>
                        <span style={{ fontSize: "0.7rem", textTransform: "uppercase", padding: "1px 5px", borderRadius: 4, backgroundColor: "var(--color-surface-secondary)", color: "var(--color-text-secondary)", fontWeight: 600 }}>
                          {comment.author_capacity}
                        </span>
                        <span style={{ fontSize: "0.7rem", padding: "1px 5px", borderRadius: 4, backgroundColor: "var(--color-surface-selected)", color: "var(--color-primary)", fontWeight: 600 }}>
                          {comment.version_label}
                        </span>
                        {comment.item_title && (
                          <span style={{ fontSize: "0.72rem", color: "var(--color-text-secondary)" }}>
                            · Re: {comment.item_title}
                          </span>
                        )}
                      </div>
                      <span style={{ fontSize: "0.72rem", color: "var(--color-text-muted)" }}>
                        {formatAgendaHistoryTimestamp(comment.created_at)}
                      </span>
                    </div>
                    <p style={{ margin: "4px 0 6px", fontSize: "0.83rem", color: "var(--color-text-primary)", whiteSpace: "pre-wrap" }}>
                      {comment.body}
                    </p>
                    {scope.canComment && !root.archived_at && !isHistoricalOnly && (
                      <button
                        type="button"
                        onClick={() => setReplyToId(comment.id)}
                        style={{ border: "none", backgroundColor: "transparent", padding: 0, color: "var(--color-primary)", fontSize: "0.74rem", fontWeight: 600, cursor: "pointer" }}
                      >
                        Reply
                      </button>
                    )}

                    {replies.length > 0 && (
                      <div style={{ marginTop: 8, paddingLeft: 14, borderLeft: "2px solid var(--color-border)", display: "flex", flexDirection: "column", gap: 6 }}>
                        {replies.map((rep) => (
                          <div key={rep.id} style={{ fontSize: "0.8rem" }}>
                            <div style={{ display: "flex", gap: 6, alignItems: "center", color: "var(--color-text-secondary)", fontSize: "0.73rem" }}>
                              <strong style={{ color: "var(--color-text-primary)" }}>{rep.author_name}</strong>
                              <span>({rep.author_capacity})</span>
                              <span>· {formatAgendaHistoryTimestamp(rep.created_at)}</span>
                            </div>
                            <p style={{ margin: "2px 0 0", color: "var(--color-text-primary)" }}>{rep.body}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Tab Panel: Versions */}
      {activeTab === "versions" && (
        <AgendaVersionsView
          root={displayRoot}
          allAgendas={isHistoricalOnly ? [displayRoot, ...displayItems] : allAgendas}
          docLinks={isHistoricalOnly ? displayDocLinks : docLinks}
          documents={documents}
          versions={versions}
          studioMeta={displayMeta}
          locale={locale}
          canViewSnapshotVersion={scope.canViewSnapshotVersion}
          onFetchExactHistoricalSnapshot={onFetchExactHistoricalSnapshot}
          resolveUserName={resolveUserName}
        />
      )}

      {/* Tab Panel: Timeline */}
      {activeTab === "timeline" && <AgendaTimelineView root={displayRoot} studioMeta={displayMeta} />}
        </div>
      </div>
      {archiveDialogOpen && onArchiveAgenda && (
        <AgendaArchiveDialog
          title={displayRoot.agenda_title}
          locale={locale}
          busy={busy}
          onClose={() => setArchiveDialogOpen(false)}
          onConfirm={onArchiveAgenda}
        />
      )}
    </div>
  );
}

function decisionColor(decision: string): string {
  switch (decision) {
    case "approved":
      return "var(--color-success)";
    case "rejected":
      return "var(--color-error)";
    case "revision_requested":
      return "var(--color-warning)";
    default:
      return "var(--color-text-secondary)";
  }
}
