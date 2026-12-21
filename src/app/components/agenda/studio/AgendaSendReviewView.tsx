import React from "react";
import { ArrowLeft, CheckCircle2, Info, Mail, RefreshCw, Save, Send, ShieldCheck, AlertTriangle, X } from "lucide-react";
import type {
  AgendaDocumentLink,
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
} from "../../../data/boardMeetingData";
import type { BmsUser } from "../../../data/bmsUsers";
import type { AccessSnapshot } from "../../../services/supabase/convayAccess";
import { Button } from "../../buttons/Button";
import { AppTextField } from "../../forms/AppTextField";
import { AppTextArea } from "../../forms/AppTextArea";
import { AgendaDocumentRenderer } from "./AgendaDocumentRenderer";
import {
  findIneligibleRoundApprovers,
  resolveAdminSelfApprovalMode,
} from "./agendaPermissionsAndApproval";
import type { AgendaStudioMetadata } from "./agendaStudioTypes";
import { buildDefaultAgendaSubject } from "./agendaValidationAndReadiness";
import { AGENDA_STUDIO_COPY, type AgendaUiLocale } from "./agendaLocalization";

export interface AgendaSendReviewViewProps {
  root: AgendaSubmission;
  childItems: readonly AgendaSubmission[];
  studioMeta: AgendaStudioMetadata;
  docLinks: readonly AgendaDocumentLink[];
  documents: readonly BoardDocument[];
  versions: readonly DocumentVersion[];
  activeUsers?: readonly BmsUser[];
  directoryIsServerScoped?: boolean;
  locale: AgendaUiLocale;
  currentUserId: string;
  access: AccessSnapshot;
  busy: boolean;
  rendererPreparing?: boolean;
  errorMessage?: string | null;
  partialRecovery?: { rootId: string; mode: "sole" | "partial"; error: string } | null;
  resolveUserName: (id: string) => string;
  onChangeSubject: (subject: string) => void;
  onChangeMessage: (message: string) => void;
  onBack: () => void;
  onEditSetupRecipients: () => void;
  onSaveDraft: () => void;
  onSendForApproval: () => void;
  onSendAndSelfApprove: (mode: "sole" | "partial") => void;
  onRetrySelfApproval?: () => void;
  onCloseModal?: () => void;
}

export function AgendaSendReviewView({
  root,
  childItems,
  studioMeta,
  docLinks,
  documents,
  versions,
  activeUsers = [],
  directoryIsServerScoped = false,
  locale,
  currentUserId,
  access,
  busy,
  rendererPreparing = false,
  errorMessage,
  partialRecovery,
  resolveUserName,
  onChangeSubject,
  onChangeMessage,
  onBack,
  onEditSetupRecipients,
  onSaveDraft,
  onSendForApproval,
  onSendAndSelfApprove,
  onRetrySelfApproval,
  onCloseModal,
}: AgendaSendReviewViewProps) {
  const copy = AGENDA_STUDIO_COPY[locale].send;
  const selfApprovalMode = resolveAdminSelfApprovalMode(
    currentUserId,
    access,
    studioMeta.recipients_to,
  );
  const hasTo = studioMeta.recipients_to.length > 0;
  const compromisedApprovers =
    !directoryIsServerScoped && activeUsers.length > 0
      ? findIneligibleRoundApprovers(studioMeta, activeUsers, access, root.confidentiality)
      : [];
  const hasRecovery = Boolean(partialRecovery && partialRecovery.rootId === root.id);

  return (
    <div
      data-testid="agenda-send-review"
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
        backgroundColor: "var(--color-background)",
      }}
    >
      {/* Top Action Bar */}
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
        <div style={{ flexShrink: 0 }}>
          <Button variant="ghost" size="sm" leadingIcon={ArrowLeft} onClick={onBack} disabled={busy}>
            {copy.backToFinalPreview}
          </Button>
        </div>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 8, minWidth: 0, flex: "1 1 auto", flexWrap: "wrap" }}>
          <Button
            variant="secondary"
            size="sm"
            leadingIcon={Save}
            onClick={onSaveDraft}
            disabled={busy}
          >
            {copy.saveDraft}
          </Button>

          <Button
            variant={selfApprovalMode === "none" ? "primary" : "secondary"}
            size="sm"
            leadingIcon={Send}
            onClick={onSendForApproval}
            disabled={busy || !hasTo || compromisedApprovers.length > 0}
          >
            {busy ? (locale === "bn" ? "পাঠানো হচ্ছে…" : "Sending…") : copy.sendForApproval}
          </Button>

          {selfApprovalMode === "sole" && (
            <Button
              variant="primary"
              size="sm"
              leadingIcon={CheckCircle2}
              onClick={() => onSendAndSelfApprove("sole")}
              disabled={busy || !hasTo || compromisedApprovers.length > 0}
            >
              {copy.sendAndApproveOwn}
            </Button>
          )}

          {selfApprovalMode === "partial" && (
            <Button
              variant="primary"
              size="sm"
              leadingIcon={ShieldCheck}
              onClick={() => onSendAndSelfApprove("partial")}
              disabled={busy || !hasTo || compromisedApprovers.length > 0}
            >
              {copy.sendAndApprovePart}
            </Button>
          )}
        </div>

        {onCloseModal && (
          <div style={{ flexShrink: 0 }}>
            <button
              type="button"
              onClick={onCloseModal}
              disabled={busy}
              className="app-modal-close"
              aria-label={locale === "bn" ? "বন্ধ করুন" : "Close modal"}
            >
              <X size={16} strokeWidth={2} aria-hidden="true" />
            </button>
          </div>
        )}
      </header>

      <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
        <div style={{ maxWidth: 1120, margin: "0 auto", padding: "20px clamp(12px, 2.5vw, 24px) 56px" }}>

      {rendererPreparing && (
        <div role="status" style={{ padding: "10px 14px", marginBottom: 14, color: "var(--color-text-secondary)" }}>
          {locale === "bn"
            ? "নথি তৈরির সেবা প্রস্তুত হচ্ছে। আপনার খসড়া সংরক্ষিত আছে।"
            : "Preparing the document renderer. Your draft remains saved."}
        </div>
      )}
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
              {copy.selfApprovalPartialFailure.replace("{version}", String(studioMeta.business_version))}
              {partialRecovery.error}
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
              {copy.retryRecordingApproval}
            </Button>
          )}
        </div>
      )}

      {compromisedApprovers.length > 0 && (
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
            {copy.ineligibleApproversPrefix}
            {compromisedApprovers.map((c) => c.name).join(", ")}
            {copy.ineligibleApproversSuffix}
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
            marginBottom: 16,
          }}
        >
          <AlertTriangle size={15} aria-hidden="true" />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* Email-Style Composition Card */}
      <section
        style={{
          backgroundColor: "var(--color-surface)",
          border: "1px solid var(--color-border)",
          borderRadius: 10,
          padding: "20px 22px",
          marginBottom: 20,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 14, flexWrap: "wrap" }}>
          <h1 style={{ margin: 0, fontSize: "1.12rem", fontWeight: 700, color: "var(--color-text-primary)", display: "inline-flex", alignItems: "center", gap: 8 }}>
            <Mail size={16} style={{ color: "var(--color-primary)" }} aria-hidden="true" />
            <span>{copy.heading} (v{studioMeta.business_version})</span>
          </h1>
          <button
            type="button"
            onClick={onEditSetupRecipients}
            disabled={busy}
            style={{
              border: "none",
              backgroundColor: "transparent",
              color: "var(--color-primary)",
              fontSize: "0.8rem",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            {copy.editRecipientsSetup}
          </button>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "grid", gridTemplateColumns: "150px 1fr", gap: 10, alignItems: "start", paddingBottom: 10, borderBottom: "1px solid var(--color-border-subtle)" }}>
            <span style={{ fontSize: "0.78rem", fontWeight: 600, color: "var(--color-text-secondary)", paddingTop: 4 }}>
              {copy.toLabel}
            </span>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {!hasTo ? (
                <span style={{ fontSize: "0.82rem", color: "var(--color-error)", fontWeight: 500 }}>
                  {copy.noApproversSelected}
                </span>
              ) : (
                studioMeta.recipients_to.map((r) => (
                  <span
                    key={r.user_id}
                    style={{
                      padding: "3px 9px",
                      borderRadius: 6,
                      backgroundColor: "var(--color-surface-selected)",
                      border: "1px solid var(--color-border-strong)",
                      fontSize: "0.78rem",
                      color: "var(--color-text-primary)",
                      fontWeight: 500,
                    }}
                  >
                    {r.name}
                    {r.user_id === currentUserId ? copy.youSuffix : ""}
                  </span>
                ))
              )}
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "150px 1fr", gap: 10, alignItems: "start", paddingBottom: 10, borderBottom: "1px solid var(--color-border-subtle)" }}>
            <span style={{ fontSize: "0.78rem", fontWeight: 600, color: "var(--color-text-secondary)", paddingTop: 4 }}>
              {copy.ccLabel}
            </span>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {studioMeta.recipients_cc.length === 0 ? (
                <span style={{ fontSize: "0.79rem", color: "var(--color-text-muted)" }}>{copy.none}</span>
              ) : (
                studioMeta.recipients_cc.map((r) => (
                  <span
                    key={r.user_id}
                    style={{
                      padding: "3px 9px",
                      borderRadius: 6,
                      backgroundColor: "var(--color-surface-secondary)",
                      border: "1px solid var(--color-border)",
                      fontSize: "0.78rem",
                      color: "var(--color-text-secondary)",
                    }}
                  >
                    {r.name}
                  </span>
                ))
              )}
            </div>
          </div>

          <AppTextField
            id="studio-send-subject"
            label={copy.subjectLabel}
            value={studioMeta.subject || buildDefaultAgendaSubject(root.agenda_title)}
            onChange={onChangeSubject}
            disabled={busy}
          />

          <AppTextArea
            id="studio-send-message"
            label={copy.messageLabel}
            value={studioMeta.message}
            onChange={onChangeMessage}
            rows={3}
            placeholder={copy.messagePlaceholder}
            disabled={busy}
          />

          <div
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: 8,
              padding: "9px 12px",
              borderRadius: 8,
              backgroundColor: "var(--color-background-subtle)",
              border: "1px solid var(--color-border-subtle)",
              fontSize: "0.79rem",
              color: "var(--color-text-secondary)",
            }}
          >
            <Info size={14} style={{ color: "var(--color-primary)", marginTop: 2, flexShrink: 0 }} aria-hidden="true" />
            <div>
              <div>{copy.unanimousNotice}</div>
              <div style={{ marginTop: 4, fontSize: "0.75rem", color: "var(--color-text-muted)" }}>
                {copy.approvalRecordingNotice}
              </div>
              {selfApprovalMode === "sole" && (
                <div style={{ marginTop: 4, color: "var(--color-text-primary)", fontWeight: 500 }}>
                  {copy.soleSelfApproveNotice}
                </div>
              )}
              {selfApprovalMode === "partial" && (
                <div style={{ marginTop: 4, color: "var(--color-text-primary)", fontWeight: 500 }}>
                  {copy.partialSelfApproveNotice.replace("{count}", String(studioMeta.recipients_to.length))}
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Live Document Preview of Frozen Snapshot Payload */}
      <div style={{ marginBottom: 10, fontSize: "0.78rem", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.04em", color: "var(--color-text-secondary)" }}>
        {copy.versionSnapshotPreview.replace("{version}", String(studioMeta.business_version))}
      </div>
      <AgendaDocumentRenderer
        root={root}
        items={childItems}
        docLinks={docLinks}
        documents={documents}
        versions={versions}
        templateKey={studioMeta.template_key}
        studioMeta={studioMeta}
        stagedAttachments={studioMeta.staged_attachments}
        locale={locale}
        resolveUserName={resolveUserName}
      />
        </div>
      </div>
    </div>
  );
}
