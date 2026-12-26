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
import { IconButton } from "../../buttons/IconButton";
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
      versions,
    ),
    [frozenSnapshot, displayDocLinks, displayMeta.staged_attachments, treeIds, documents, versions],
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
          <p>{projection.snapshotIntegrityError || "You do not have permission to view this agenda."}</p>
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
          <h2 style={{ fontSize: "0.88rem", fontWeight: 700, color: "var(--color-text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0, flex: "1 1 auto" }}>
            {displayRoot.agenda_title || "Untitled Agenda"}
          </h2>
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
            <IconButton
              variant="ghost"
              size="sm"
              icon={X}
              label={locale === "bn" ? "বন্ধ করুন" : "Close modal"}
              onClick={onCloseModal}
              disabled={busy}
            />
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
          <div style={{ display: "inline-flex", alignItems: "center", gap: "0.5rem" }}>
            <AlertTriangle size={15} aria-hidden="true" />
            <p>
              Version v{studioMeta.business_version} is submitted (Pending Approval), but your self-approval did not complete: {partialRecovery.error}
            </p>
          </div>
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
          <p>
            {publicationStatus === "failed"
              ? "Document library publication failed after approval. The approval decision is preserved; retry publication without re-voting."
              : "Document library publication is queued in the background."}
          </p>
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
            gap: "0.625rem",
            padding: "0.75rem 0.875rem",
            borderRadius: "var(--radius-md)",
            border: "1px solid var(--color-error)",
            backgroundColor: "var(--color-error-alpha-8)",
            color: "var(--color-error)",
            fontSize: "0.84rem",
            marginBottom: "0.75rem",
          }}
        >
          <AlertTriangle size={16} style={{ flexShrink: 0 }} aria-hidden="true" />
          <p>{projection.snapshotIntegrityError}</p>
        </div>
      )}

      {!progress.validSet && progress.integrityError && !isHistoricalOnly && (
        <div
          role="alert"
          data-testid="round-integrity-error-banner"
          style={{
            display: "flex",
            alignItems: "center",
            gap: "0.625rem",
            padding: "0.625rem 0.875rem",
            borderRadius: "var(--radius-md)",
            border: "1px solid var(--color-error)",
            backgroundColor: "var(--color-error-alpha-8)",
            color: "var(--color-error)",
            fontSize: "0.83rem",
            marginBottom: "0.75rem",
          }}
        >
          <AlertTriangle size={15} style={{ flexShrink: 0 }} aria-hidden="true" />
          <p>Approval round integrity error: {progress.integrityError}</p>
        </div>
      )}

      {ineligibleApprovers.length > 0 && (
        <div
          role="alert"
          style={{
            display: "flex",
            alignItems: "center",
            gap: "0.5rem",
            padding: "0.625rem 0.875rem",
            borderRadius: "var(--radius-md)",
            border: "1px solid var(--color-error)",
            backgroundColor: "var(--color-error-alpha-8)",
            color: "var(--color-error)",
            fontSize: "0.83rem",
            marginBottom: "0.75rem",
          }}
        >
          <AlertTriangle size={15} aria-hidden="true" />
          <p>
            Assigned approver(s) no longer eligible or deactivated: {ineligibleApprovers.map((c) => c.name).join(", ")}.
          </p>
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          style={{
            display: "flex",
            alignItems: "center",
            gap: "0.5rem",
            padding: "0.625rem 0.875rem",
            borderRadius: "var(--radius-md)",
            border: "1px solid var(--color-error)",
            backgroundColor: "var(--color-error-alpha-8)",
            color: "var(--color-error)",
            fontSize: "0.83rem",
            marginBottom: "0.75rem",
          }}
        >
          <AlertTriangle size={15} aria-hidden="true" />
          <p>{errorMessage}</p>
        </div>
      )}

      {/* Status, Maker, Version & Parallel Unanimous Progress Header */}
      <section
        style={{
          backgroundColor: "var(--color-surface)",
          border: "1px solid var(--color-border)",
          borderRadius: 10,
          padding: "0.875rem 1rem",
          marginBottom: "0.875rem",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "0.625rem", flexWrap: "wrap" }}>
          <div style={{ minWidth: 0, width: "100%" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap", marginBottom: "0.25rem", fontSize: "0.78rem", color: "var(--color-text-secondary)" }}>
              <p style={{ fontWeight: 600, color: "var(--color-text-primary)", fontVariantNumeric: "tabular-nums" }}>
                {isHistoricalOnly
                  ? `Snapshot: v${projection.displayedVersionNumber}`
                  : `Current: v${projection.displayedVersionNumber}`}
              </p>
              {displayMeta.approved_version && (
                <p style={{ fontWeight: 600, color: "var(--color-success)", fontVariantNumeric: "tabular-nums" }}>
                  · Approved: v{displayMeta.approved_version}
                </p>
              )}
              <StatusBadge value={isArchivedRoot && !isHistoricalOnly ? "Archived" : projection.displayedStatus} />
              {roundDecisions.length > 0 && (
                <p style={{ fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>
                  · Progress: <strong>{progress.label}</strong> approved
                </p>
              )}
            </div>
            <h1 style={{ margin: "0 0 0.25rem", fontSize: "1.0625rem", fontWeight: 700, color: "var(--color-text-primary)", overflowWrap: "anywhere" }}>
              {displayRoot.agenda_title || "Untitled Agenda"}
            </h1>
            <p style={{ fontSize: "0.78rem", color: "var(--color-text-secondary)", overflowWrap: "anywhere", lineHeight: 1.45 }}>
              Maker: <strong>{displayRoot.submitted_by || resolveUserName(displayRoot.owner_user_id ?? "") || "—"}</strong>
              {" · "}Submitted: {formatAgendaHistoryTimestamp(displayRoot.updated_at || displayRoot.created_at)}
              {" · "}Next action: <strong>{scope.nextActionText}</strong>
            </p>
          </div>
        </div>

        {/* Per-Approver Decisions & CC Roster */}
        {(roundDecisions.length > 0 || displayMeta.recipients_to.length > 0 || displayMeta.recipients_cc.length > 0) && (
          <div style={{ marginTop: "0.625rem", paddingTop: "0.625rem", borderTop: "1px solid var(--color-border-subtle)", display: "flex", flexDirection: "column", gap: "0.375rem", fontSize: "0.8125rem" }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "0.25rem 0.75rem", alignItems: "center" }}>
              <p style={{ fontSize: "0.75rem", fontWeight: 600, color: "var(--color-text-secondary)" }}>
                To:
              </p>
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
                  <p
                    key={decKey}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "0.25rem",
                      fontSize: "0.8125rem",
                    }}
                  >
                    <strong style={{ color: "var(--color-text-primary)", fontWeight: 600 }}>{decName}</strong>
                    <strong style={{ color: decisionColor(dec.decision), fontWeight: 600, fontSize: "0.75rem", textTransform: "capitalize" }}>
                      ({dec.decision.replace(/_/g, " ")})
                    </strong>
                  </p>
                );
              })}
            </div>

            {displayMeta.recipients_cc.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: "0.375rem", alignItems: "center", fontSize: "0.8125rem" }}>
                <p style={{ fontSize: "0.75rem", fontWeight: 600, color: "var(--color-text-secondary)" }}>
                  CC:
                </p>
                <p style={{ color: "var(--color-text-secondary)" }}>
                  {displayMeta.recipients_cc.map((r) => r.name).join(", ")}
                </p>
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
              marginTop: "0.625rem",
              display: "flex",
              alignItems: "center",
              gap: "0.5rem",
              padding: "0.4375rem 0.625rem",
              borderRadius: "var(--radius-md)",
              backgroundColor: "var(--color-surface-secondary)",
              border: "1px solid var(--color-border)",
              fontSize: "0.78rem",
              color: "var(--color-text-secondary)",
            }}
          >
            <Info size={14} style={{ color: "var(--color-primary)", flexShrink: 0 }} aria-hidden="true" />
            <p>
              {isHistoricalOnly
                ? `You are viewing your authorized historical snapshot (v${projection.displayedVersionNumber}${requestedRoundNumber ? ` · Round r${requestedRoundNumber}` : ""}${focusedItemId && focusedItemId !== displayRoot.id ? ` · Item ${focusedItemId}` : ""}) in read-only mode.`
                : requestedVersionNumber != null
                  ? `Viewing version v${projection.displayedVersionNumber}${requestedRoundNumber ? ` · Round r${requestedRoundNumber}` : ""}${focusedItemId && focusedItemId !== displayRoot.id ? ` · Item ${focusedItemId}` : ""}.`
                  : copy.ccReadOnlyNotice}
            </p>
          </div>
        )}


        {/* Inline Approval Controls — ONLY for Undecided Authorized To Approvers */}
        {showDecisionControls && (
          <div
            data-testid="review-approval-controls"
            style={{
              marginTop: "0.625rem",
              padding: "0.625rem 0.75rem",
              borderRadius: "var(--radius-md)",
              border: "1px solid var(--color-border-strong)",
              backgroundColor: "var(--color-background-subtle)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.5rem", flexWrap: "wrap" }}>
              <h3 style={{ fontSize: "0.8rem", fontWeight: 700, color: "var(--color-text-primary)" }}>
                Your Approval Decision for v{projection.displayedVersionNumber}
              </h3>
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
                padding: "0.4375rem 0.625rem",
                border: "none",
                borderBottom: active ? "2px solid var(--color-primary)" : "2px solid transparent",
                backgroundColor: "transparent",
                color: active ? "var(--color-primary)" : "var(--color-text-secondary)",
                fontWeight: active ? 700 : 500,
                fontSize: "0.81rem",
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: "0.3125rem",
                whiteSpace: "nowrap",
                flexShrink: 0,
              }}
            >
              <p style={{ margin: 0 }}>{label}</p>
              {count !== null && (
                <p style={{ margin: 0, fontSize: "0.72rem", opacity: 0.75, fontVariantNumeric: "tabular-nums" }}>
                  ({count})
                </p>
              )}
            </button>
          );
        })}
      </div>

      {/* Tab Panel: Frozen Agenda Document */}
      {activeTab === "agenda" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {projection.snapshotIntegrityError ? (
            <p
              data-testid="snapshot-missing-document-placeholder"
              style={{
                padding: "1.5rem 1.125rem",
                borderRadius: "var(--radius-md)",
                border: "1px dashed var(--color-error)",
                backgroundColor: "var(--color-surface)",
                color: "var(--color-text-secondary)",
                fontSize: "0.85rem",
                textAlign: "center",
              }}
            >
              Document rendering is withheld because the required frozen snapshot for v{projection.displayedVersionNumber} is missing. Live mutable draft data is never substituted in Review mode.
            </p>
          ) : (
            <>
              {reviewAttachments.length > 0 && (
                <div
                  style={{
                    padding: "0.625rem 0.875rem",
                    borderRadius: "var(--radius-md)",
                    backgroundColor: "var(--color-surface)",
                    border: "1px solid var(--color-border)",
                  }}
                >
                  <h3 style={{ fontSize: "0.78rem", fontWeight: 700, color: "var(--color-text-secondary)", marginBottom: "0.375rem" }}>
                    {locale === "bn" ? "সহায়ক নথি" : "Supporting documents"} ({reviewAttachments.length})
                  </h3>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "0.375rem" }}>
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
                            gap: "0.375rem",
                            padding: "0.25rem 0.5625rem",
                            borderRadius: "var(--radius-sm)",
                            border: "1px solid var(--color-border)",
                            backgroundColor: "var(--color-surface-secondary)",
                            color: canOpen ? "var(--color-text-primary)" : "var(--color-text-muted)",
                            fontSize: "0.76rem",
                            cursor: canOpen ? "pointer" : "not-allowed",
                          }}
                        >
                          <FileText size={12} aria-hidden="true" />
                          {attachment.fileName}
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
                  gap: "0.5rem",
                  flexWrap: "wrap",
                  padding: "0.4375rem 0.75rem",
                  borderRadius: "var(--radius-md)",
                  backgroundColor: "var(--color-surface)",
                  border: "1px solid var(--color-border)",
                  fontSize: "0.75rem",
                }}
              >
                <div style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem" }}>
                  <p style={{ color: "var(--color-text-secondary)", fontWeight: 600, marginRight: "0.25rem" }}>
                    {locale === "bn" ? "জুম:" : "Zoom:"}
                  </p>
                  {(["fit", 75, 100, 125] as const).map((z) => {
                    const active = docZoom === z;
                    return (
                      <Button
                        key={String(z)}
                        variant={active ? "secondary" : "ghost"}
                        size="xs"
                        aria-pressed={active}
                        onClick={() => setDocZoom(z)}
                      >
                        {z === "fit" ? (locale === "bn" ? "ফিট" : "Fit") : `${z}%`}
                      </Button>
                    );
                  })}
                </div>

                {scope.canComment && !root.archived_at && !isHistoricalOnly && outlineNodes.length > 0 && (
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <select
                      aria-label="Jump to section comment"
                      value={commentItemId}
                      onChange={(e) => setCommentItemId(e.target.value)}
                      className="studio-select studio-select--compact"
                      style={{ width: "auto" }}
                    >
                      <option value="">{locale === "bn" ? "সাধারণ মন্তব্য" : "General agenda"}</option>
                      {outlineNodes.map((n) => (
                        <option key={n.item.id} value={n.item.id}>
                          {n.level === 1 ? "ROOT" : n.serial}: {n.item.agenda_title}
                        </option>
                      ))}
                    </select>
                    <Button
                      variant="secondary"
                      size="xs"
                      leadingIcon={MessageSquare}
                      data-testid="review-section-comment-btn"
                      onClick={() => setActiveTab("comments")}
                    >
                      {locale === "bn" ? "মন্তব্য করুন" : "Comment on section"}
                    </Button>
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
            <h2 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: "var(--color-text-primary)", display: "inline-flex", alignItems: "center", gap: 6 }}>
              <MessageSquare size={15} style={{ color: "var(--color-primary)" }} aria-hidden="true" />
              Comments &amp; Review Discussion
            </h2>
            <select
              aria-label="Filter comments by version"
              value={commentFilterVersion}
              onChange={(e) => setCommentFilterVersion(e.target.value)}
              className="studio-select studio-select--compact"
              style={{ width: "auto" }}
            >
              <option value="current">Current v{projection.displayedVersionNumber}</option>
              <option value="all">All authorized versions ({projection.visibleComments.length})</option>
            </select>
          </div>

          {scope.canComment && !root.archived_at && !isHistoricalOnly && (
            <div style={{ padding: "12px", borderRadius: "var(--radius-md)", backgroundColor: "var(--color-background-subtle)", border: "1px solid var(--color-border-subtle)", marginBottom: 16 }}>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8, alignItems: "center" }}>
                <select
                  aria-label="Reference agenda item"
                  value={commentItemId}
                  onChange={(e) => setCommentItemId(e.target.value)}
                  className="studio-select studio-select--compact"
                  style={{ width: "auto" }}
                >
                  <option value="">General agenda comment</option>
                  {outlineNodes.map((n) => (
                    <option key={n.item.id} value={n.item.id}>
                      {n.level === 1 ? "ROOT" : n.serial}: {n.item.agenda_title}
                    </option>
                  ))}
                </select>
                {replyToId && (
                  <Button variant="tertiary" size="xs" onClick={() => setReplyToId(null)}>
                    Replying to thread · Cancel reply
                  </Button>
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
                    placeholder="Add a comment…"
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
            <p style={{ margin: 0, fontSize: "0.8125rem", color: "var(--color-text-secondary)" }}>
              No comments on this version yet.
            </p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "0.625rem" }}>
              {topLevelComments.map((comment) => {
                const replies = repliesFor(comment.id);
                return (
                  <div
                    key={comment.id}
                    style={{
                      padding: "0.625rem 0.75rem",
                      borderRadius: "var(--radius-md)",
                      border: "1px solid var(--color-border-subtle)",
                      backgroundColor: "var(--color-surface)",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem", flexWrap: "wrap", marginBottom: "0.25rem" }}>
                      <p style={{ display: "inline-flex", alignItems: "center", gap: "0.375rem", flexWrap: "wrap", fontSize: "0.78rem", color: "var(--color-text-secondary)" }}>
                        <strong style={{ fontSize: "0.84rem", color: "var(--color-text-primary)" }}>{comment.author_name}</strong>
                        {` (${comment.author_capacity}) · ${comment.version_label}`}
                        {comment.item_title ? ` · Re: ${comment.item_title}` : ""}
                      </p>
                      <p style={{ fontSize: "0.75rem", color: "var(--color-text-secondary)" }}>
                        {formatAgendaHistoryTimestamp(comment.created_at)}
                      </p>
                    </div>
                    <p style={{ margin: "0.25rem 0 0.375rem", fontSize: "0.84rem", color: "var(--color-text-primary)", whiteSpace: "pre-wrap" }}>
                      {comment.body}
                    </p>
                    {scope.canComment && !root.archived_at && !isHistoricalOnly && (
                      <Button variant="tertiary" size="xs" onClick={() => setReplyToId(comment.id)}>
                        Reply
                      </Button>
                    )}

                    {replies.length > 0 && (
                      <div style={{ marginTop: "0.5rem", paddingLeft: "0.875rem", borderLeft: "2px solid var(--color-border)", display: "flex", flexDirection: "column", gap: "0.375rem" }}>
                        {replies.map((rep) => (
                          <div key={rep.id} style={{ fontSize: "0.8rem" }}>
                            <p style={{ display: "flex", gap: "0.375rem", alignItems: "center", color: "var(--color-text-secondary)", fontSize: "0.73rem" }}>
                              <strong style={{ color: "var(--color-text-primary)" }}>{rep.author_name}</strong>
                              {` (${rep.author_capacity}) · ${formatAgendaHistoryTimestamp(rep.created_at)}`}
                            </p>
                            <p style={{ margin: "0.125rem 0 0", color: "var(--color-text-primary)" }}>{rep.body}</p>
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
