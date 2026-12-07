import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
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
  Send,
  XCircle,
} from "lucide-react";
import type {
  AgendaDocumentLink,
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
} from "../../../data/boardMeetingData";
import type { BmsUser } from "../../../data/bmsUsers";
import type { AccessSnapshot } from "../../../services/supabase/convayAccess";
import { hasAccess } from "../../../services/supabase/convayAccess";
import { formatAgendaHistoryTimestamp } from "../../../pages/register-stock/agendaHistoryPresentation";
import { Button } from "../../buttons/Button";
import { StatusBadge } from "../../badges/StatusBadge";
import { AppTextArea } from "../../forms/AppTextArea";
import { AgendaDocumentRenderer } from "./AgendaDocumentRenderer";
import { AgendaTimelineView, AgendaVersionsView } from "./AgendaVersionsAndTimeline";
import {
  deriveActorScopeForAgenda,
  findIneligibleRoundApprovers,
  summarizeApprovalProgress,
} from "./agendaPermissionsAndApproval";
import { buildStudioOutlineNodes } from "./agendaHierarchyEngine";
import {
  createDefaultStudioMetadata,
  type AgendaStudioMetadata,
} from "./agendaStudioTypes";
import { AGENDA_STUDIO_COPY, type AgendaUiLocale } from "./agendaLocalization";

export interface AgendaReviewWorkspaceProps {
  root: AgendaSubmission;
  childItems: readonly AgendaSubmission[];
  allAgendas: readonly AgendaSubmission[];
  studioMeta: AgendaStudioMetadata;
  docLinks: readonly AgendaDocumentLink[];
  documents: readonly BoardDocument[];
  versions: readonly DocumentVersion[];
  activeUsers?: readonly BmsUser[];
  locale: AgendaUiLocale;
  currentUserId: string;
  currentUserName: string;
  access: AccessSnapshot;
  busy: boolean;
  errorMessage?: string | null;
  partialRecovery?: { rootId: string; mode: "sole" | "partial"; error: string } | null;
  resolveUserName: (id: string) => string;
  onBackToRegister: () => void;
  onEditDraft: () => void;
  onCreateNewVersion: () => void;
  onRetrySelfApproval?: () => void;
  onApprove: (note: string) => Promise<boolean> | boolean | void;
  onRequestRevision: (reason: string) => Promise<boolean> | boolean | void;
  onReject: (reason: string, impact: string) => Promise<boolean> | boolean | void;
  onPostComment: (input: {
    body: string;
    itemId?: string | null;
    itemTitle?: string | null;
    parentCommentId?: string | null;
  }) => Promise<boolean> | boolean | void;
  onPreviewDocument: (docId: string, versionId?: string) => void;
}

type ReviewTab = "agenda" | "comments" | "versions" | "timeline";

export function AgendaReviewWorkspace({
  root,
  childItems,
  allAgendas,
  studioMeta,
  docLinks,
  documents,
  versions,
  activeUsers = [],
  locale,
  currentUserId,
  currentUserName,
  access,
  busy,
  errorMessage,
  partialRecovery,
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
}: AgendaReviewWorkspaceProps) {
  const copy = AGENDA_STUDIO_COPY[locale].review;
  const [activeTab, setActiveTab] = useState<ReviewTab>("agenda");
  const [decisionMode, setDecisionMode] = useState<"none" | "approve" | "revision" | "reject">("none");
  const [reasonInput, setReasonInput] = useState("");
  const [noteInput, setNoteInput] = useState("");
  const [impactInput, setImpactInput] = useState("");
  const [decisionError, setDecisionError] = useState("");

  // Commenting state
  const [commentBody, setCommentBody] = useState("");
  const [commentItemId, setCommentItemId] = useState<string>("");
  const [replyToId, setReplyToId] = useState<string | null>(null);
  const [commentFilterVersion, setCommentFilterVersion] = useState<string>(
    String(studioMeta.business_version),
  );

  // R08: Render strictly from the frozen snapshot once submitted beyond Draft/Incomplete
  const currentFrozenSnapshot = useMemo(() => {
    if (["Draft", "Incomplete"].includes(root.approval_status ?? "Draft")) return null;
    return studioMeta.snapshots.find((s) => s.version_number === studioMeta.business_version) ?? null;
  }, [root.approval_status, studioMeta.business_version, studioMeta.snapshots]);

  const displayRoot = useMemo(() => {
    if (!currentFrozenSnapshot) return root;
    return {
      ...(currentFrozenSnapshot.root as unknown as AgendaSubmission),
      approval_status: root.approval_status,
      archived_at: root.archived_at,
    };
  }, [currentFrozenSnapshot, root]);

  const displayItems = useMemo(() => {
    if (!currentFrozenSnapshot) return childItems;
    return currentFrozenSnapshot.items as unknown as readonly AgendaSubmission[];
  }, [currentFrozenSnapshot, childItems]);

  const displayDocLinks = useMemo(() => {
    if (!currentFrozenSnapshot) return docLinks;
    return currentFrozenSnapshot.attachment_links as unknown as readonly AgendaDocumentLink[];
  }, [currentFrozenSnapshot, docLinks]);

  const displayMeta = useMemo(() => {
    if (!currentFrozenSnapshot) return studioMeta;
    return createDefaultStudioMetadata({
      ...studioMeta,
      business_version: currentFrozenSnapshot.version_number,
      template_key: currentFrozenSnapshot.template_key,
      template_revision: currentFrozenSnapshot.template_revision,
      recipients_to: currentFrozenSnapshot.recipients_to,
      recipients_cc: currentFrozenSnapshot.recipients_cc,
      subject: currentFrozenSnapshot.subject ?? studioMeta.subject,
      message: currentFrozenSnapshot.message ?? studioMeta.message,
    });
  }, [currentFrozenSnapshot, studioMeta]);

  const scope = useMemo(
    () => deriveActorScopeForAgenda(root, currentUserId, currentUserName, access, studioMeta),
    [root, currentUserId, currentUserName, access, studioMeta],
  );
  const progress = useMemo(() => summarizeApprovalProgress(studioMeta), [studioMeta]);
  const ineligibleApprovers = useMemo(
    () =>
      activeUsers.length > 0
        ? findIneligibleRoundApprovers(studioMeta, activeUsers, access, root.confidentiality)
        : [],
    [studioMeta, activeUsers, access, root.confidentiality],
  );
  const outlineNodes = useMemo(
    () => buildStudioOutlineNodes(displayRoot.id, "0", [displayRoot, ...displayItems]),
    [displayRoot, displayItems],
  );

  const canReadDocs = !access.error && hasAccess("doc_view", access);
  const treeLinks = useMemo(() => {
    const ids = new Set([displayRoot.id, ...displayItems.map((c) => c.id)]);
    return displayDocLinks.filter((l) => ids.has(l.agenda_id));
  }, [displayDocLinks, displayRoot.id, displayItems]);

  const roundDecisions = studioMeta.round_decisions.filter(
    (d) => d.round_version === studioMeta.round_version,
  );

  const visibleComments = useMemo(() => {
    const ver = commentFilterVersion === "all" ? null : Number(commentFilterVersion);
    return studioMeta.comments.filter((c) => (ver === null ? true : c.round_version === ver));
  }, [studioMeta.comments, commentFilterVersion]);

  const topLevelComments = visibleComments.filter((c) => !c.parent_comment_id);
  const repliesFor = (id: string) => visibleComments.filter((c) => c.parent_comment_id === id);

  const resetDecisionPanel = () => {
    setDecisionMode("none");
    setReasonInput("");
    setNoteInput("");
    setImpactInput("");
    setDecisionError("");
  };

  // R18: Preserve user's typed remark/reason if the async RPC/API action returns false
  const submitInlineDecision = async () => {
    setDecisionError("");
    if (decisionMode === "approve") {
      const ok = await onApprove(noteInput);
      if (ok !== false) resetDecisionPanel();
      return;
    }
    if (decisionMode === "revision") {
      if (!reasonInput.trim()) {
        setDecisionError("Revision reason is required.");
        return;
      }
      const ok = await onRequestRevision(reasonInput.trim());
      if (ok !== false) resetDecisionPanel();
      return;
    }
    if (decisionMode === "reject") {
      if (!reasonInput.trim()) {
        setDecisionError("Rejection reason is required.");
        return;
      }
      const ok = await onReject(reasonInput.trim(), impactInput.trim());
      if (ok !== false) resetDecisionPanel();
    }
  };

  const handleSubmitComment = async () => {
    if (!commentBody.trim()) return;
    const chosenNode = outlineNodes.find((n) => n.item.id === commentItemId);
    const ok = await onPostComment({
      body: commentBody.trim(),
      itemId: chosenNode?.item.id ?? null,
      itemTitle: chosenNode?.item.agenda_title ?? null,
      parentCommentId: replyToId,
    });
    if (ok !== false) {
      setCommentBody("");
      setReplyToId(null);
    }
  };

  const showDecisionControls =
    !scope.isCcRecipient &&
    (scope.canApproveRound || scope.canRequestRevisionRound || scope.canRejectRound);
  const hasRecovery = Boolean(partialRecovery && partialRecovery.rootId === root.id);

  return (
    <div
      data-testid="agenda-review-workspace"
      style={{
        boxSizing: "border-box",
        width: "100%",
        maxWidth: 1180,
        margin: "0 auto",
        padding: "16px clamp(12px, 3vw, 24px) 56px",
        overflowX: "hidden",
      }}
    >
      {/* Top Action Header */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          marginBottom: 16,
          flexWrap: "wrap",
        }}
      >
        <Button variant="ghost" size="sm" leadingIcon={ArrowLeft} onClick={onBackToRegister}>
          {locale === "bn" ? "তালিকায় ফিরুন" : "Back to Register"}
        </Button>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          {scope.canEditDraft && (
            <Button variant="secondary" size="sm" leadingIcon={Edit2} onClick={onEditDraft} disabled={busy}>
              Edit in Builder
            </Button>
          )}
          {scope.canCreateNewVersion && (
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
        </div>
      </div>

      {hasRecovery && partialRecovery && (
        <div
          role="alert"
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
            fontSize: "0.84rem",
            marginBottom: 14,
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
            fontSize: "0.84rem",
            marginBottom: 14,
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
            fontSize: "0.84rem",
            marginBottom: 14,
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
          padding: "18px 20px",
          marginBottom: 16,
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
          <div style={{ minWidth: 0, width: "100%" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
              <span style={{ fontSize: "0.76rem", fontWeight: 700, padding: "2px 8px", borderRadius: 4, backgroundColor: "var(--color-surface-selected)", color: "var(--color-primary)" }}>
                Current: v{studioMeta.business_version}
              </span>
              {studioMeta.approved_version && (
                <span style={{ fontSize: "0.76rem", fontWeight: 700, padding: "2px 8px", borderRadius: 4, backgroundColor: "var(--color-success-alpha-10)", color: "var(--color-success)" }}>
                  Approved: v{studioMeta.approved_version}
                </span>
              )}
              <StatusBadge value={root.approval_status || "Draft"} />
              {roundDecisions.length > 0 && (
                <span style={{ fontSize: "0.78rem", fontWeight: 600, color: "var(--color-text-secondary)", fontVariantNumeric: "tabular-nums" }}>
                  Progress: <strong>{progress.label}</strong> approved
                </span>
              )}
            </div>
            <h1 style={{ margin: "0 0 4px", fontSize: "1.2rem", fontWeight: 700, color: "var(--color-text-primary)", overflowWrap: "anywhere" }}>
              {displayRoot.agenda_title || "Untitled Agenda"}
            </h1>
            <div style={{ fontSize: "0.8rem", color: "var(--color-text-secondary)", overflowWrap: "anywhere", lineHeight: 1.5 }}>
              Maker: <strong>{displayRoot.submitted_by || resolveUserName(displayRoot.owner_user_id ?? "") || "—"}</strong>
              {" · "}Submitted: {formatAgendaHistoryTimestamp(root.updated_at || root.created_at)}
              {" · "}Next action: <strong>{scope.nextActionText}</strong>
            </div>
          </div>
        </div>

        {/* Per-Approver Decisions & CC Roster */}
        {(roundDecisions.length > 0 || studioMeta.recipients_to.length > 0 || studioMeta.recipients_cc.length > 0) && (
          <div style={{ marginTop: 14, paddingTop: 12, borderTop: "1px solid var(--color-border-subtle)", display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
              <span style={{ fontSize: "0.75rem", fontWeight: 700, color: "var(--color-text-secondary)" }}>
                To Approvers:
              </span>
              {(roundDecisions.length > 0 ? roundDecisions : studioMeta.recipients_to.map((r) => ({ ...r, round_version: studioMeta.round_version, decision: "pending" as const }))).map((dec) => (
                <span
                  key={dec.user_id}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "3px 9px",
                    borderRadius: 6,
                    border: "1px solid var(--color-border)",
                    backgroundColor: "var(--color-surface-secondary)",
                    fontSize: "0.76rem",
                  }}
                >
                  <strong style={{ color: "var(--color-text-primary)" }}>{dec.name}</strong>
                  <span style={{ color: decisionColor(dec.decision), fontWeight: 600, textTransform: "capitalize" }}>
                    {dec.decision.replace(/_/g, " ")}
                  </span>
                </span>
              ))}
            </div>

            {studioMeta.recipients_cc.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                <span style={{ fontSize: "0.75rem", fontWeight: 700, color: "var(--color-text-secondary)" }}>
                  CC:
                </span>
                {studioMeta.recipients_cc.map((r) => (
                  <span key={r.user_id} style={{ fontSize: "0.76rem", color: "var(--color-text-secondary)", padding: "2px 7px", borderRadius: 5, backgroundColor: "var(--color-background-subtle)", border: "1px solid var(--color-border-subtle)" }}>
                    {r.name}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* CC Read-Only & Comment-Only Explicit Banner */}
        {scope.isCcRecipient && (
          <div
            role="status"
            style={{
              marginTop: 12,
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "8px 12px",
              borderRadius: 8,
              backgroundColor: "var(--color-surface-secondary)",
              border: "1px solid var(--color-border)",
              fontSize: "0.8rem",
              color: "var(--color-text-secondary)",
            }}
          >
            <Info size={14} style={{ color: "var(--color-primary)", flexShrink: 0 }} aria-hidden="true" />
            <span>{copy.ccReadOnlyNotice}</span>
          </div>
        )}

        {/* Inline Approval Controls — ONLY for Undecided Authorized To Approvers */}
        {showDecisionControls && (
          <div
            data-testid="review-approval-controls"
            style={{
              marginTop: 14,
              padding: "12px 14px",
              borderRadius: 8,
              border: "1px solid var(--color-border-strong)",
              backgroundColor: "var(--color-background-subtle)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
              <span style={{ fontSize: "0.83rem", fontWeight: 700, color: "var(--color-text-primary)" }}>
                Your Approval Decision for v{studioMeta.business_version}
              </span>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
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
              <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 10 }}>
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
          gap: "2px 4px",
          borderBottom: "1px solid var(--color-border)",
          marginBottom: 18,
          flexWrap: "wrap",
        }}
      >
        {(
          [
            ["agenda", copy.agendaTab, null],
            ["comments", copy.commentsTab, studioMeta.comments.length],
            ["versions", copy.versionsTab, Math.max(1, studioMeta.snapshots.length)],
            ["timeline", copy.timelineTab, studioMeta.timeline.length],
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
                padding: "8px 10px",
                border: "none",
                borderBottom: active ? "2px solid var(--color-primary)" : "2px solid transparent",
                backgroundColor: "transparent",
                color: active ? "var(--color-primary)" : "var(--color-text-secondary)",
                fontWeight: active ? 700 : 500,
                fontSize: "0.82rem",
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                whiteSpace: "nowrap",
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
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {treeLinks.length > 0 && (
            <div
              style={{
                padding: "12px 16px",
                borderRadius: 10,
                backgroundColor: "var(--color-surface)",
                border: "1px solid var(--color-border)",
              }}
            >
              <div style={{ fontSize: "0.8rem", fontWeight: 700, color: "var(--color-text-secondary)", marginBottom: 8 }}>
                Supporting Documents ({treeLinks.length})
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {treeLinks.map((link) => {
                  const doc = documents.find((d) => d.id === link.document_id || d.doc_id === link.document_id);
                  return (
                    <button
                      key={link.id}
                      type="button"
                      disabled={!canReadDocs}
                      onClick={() => onPreviewDocument(link.document_id, link.document_version_id)}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                        padding: "5px 10px",
                        borderRadius: 6,
                        border: "1px solid var(--color-border)",
                        backgroundColor: "var(--color-surface-secondary)",
                        color: canReadDocs ? "var(--color-text-primary)" : "var(--color-text-muted)",
                        fontSize: "0.78rem",
                        cursor: canReadDocs ? "pointer" : "not-allowed",
                      }}
                    >
                      <FileText size={12} aria-hidden="true" />
                      <span>{doc?.doc_name ?? doc?.file_name ?? link.document_id}</span>
                      {canReadDocs && <Eye size={12} aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <AgendaDocumentRenderer
            root={displayRoot}
            items={displayItems}
            docLinks={displayDocLinks}
            documents={documents}
            versions={versions}
            templateKey={displayMeta.template_key}
            studioMeta={displayMeta}
            locale={locale}
            resolveUserName={resolveUserName}
          />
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
              <option value={String(studioMeta.business_version)}>Current v{studioMeta.business_version}</option>
              <option value="all">All versions ({studioMeta.comments.length})</option>
            </select>
          </div>

          {scope.canComment && !root.archived_at && (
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
                    {scope.canComment && !root.archived_at && (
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
          root={root}
          allAgendas={allAgendas}
          docLinks={docLinks}
          documents={documents}
          versions={versions}
          studioMeta={studioMeta}
          locale={locale}
          canViewSnapshotVersion={scope.canViewSnapshotVersion}
          resolveUserName={resolveUserName}
        />
      )}

      {/* Tab Panel: Timeline */}
      {activeTab === "timeline" && <AgendaTimelineView root={root} studioMeta={studioMeta} />}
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
