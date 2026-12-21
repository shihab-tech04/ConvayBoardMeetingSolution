import React, { useState } from "react";
import { ArrowLeft, CheckCircle2, Mail, RefreshCw, Save, Send, ShieldCheck, AlertTriangle, X, ZoomIn, ZoomOut } from "lucide-react";
import type {
  AgendaDocumentLink,
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
} from "../../../data/boardMeetingData";
import type { BmsUser } from "../../../data/bmsUsers";
import type { AccessSnapshot } from "../../../services/supabase/convayAccess";
import { Button } from "../../buttons/Button";
import { IconButton } from "../../buttons/IconButton";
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
  const builderCopy = AGENDA_STUDIO_COPY[locale].builder;
  const [zoom, setZoom] = useState(1);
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
          padding: "10px clamp(12px, 2vw, 20px)",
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
            <IconButton
              variant="ghost"
              size="sm"
              icon={X}
              label={locale === "bn" ? "বন্ধ করুন" : "Close modal"}
              onClick={onCloseModal}
              disabled={busy}
            />
          </div>
        )}
      </header>

      {rendererPreparing && (
        <div role="status" style={{ padding: "10px 14px", color: "var(--color-text-secondary)" }}>
          {locale === "bn"
            ? "নথি তৈরির সেবা প্রস্তুত হচ্ছে। আপনার খসড়া সংরক্ষিত আছে।"
            : "Preparing the document renderer. Your draft remains saved."}
        </div>
      )}

      {/* 2-Column Workspace: Left Live Preview + Right Send Agenda Form */}
      <div className="studio-send-layout">
        <aside className="studio-send-layout__preview" aria-label={copy.versionSnapshotPreview.replace("{version}", String(studioMeta.business_version))}>
          <div className="studio-preview-bar">
            <h2 style={{ margin: 0, fontSize: "0.875rem", fontWeight: 600, color: "var(--color-text-primary)" }}>
              {copy.versionSnapshotPreview.replace("{version}", String(studioMeta.business_version))}
            </h2>
            <div style={{ display: "flex", alignItems: "center", gap: "0.375rem" }}>
              <IconButton
                variant="default"
                size="xs"
                icon={ZoomOut}
                label={builderCopy.zoomOutAria}
                onClick={() => setZoom((z) => Math.max(0.75, +(z - 0.1).toFixed(2)))}
              />
              <p
                style={{
                  margin: 0,
                  fontSize: "0.75rem",
                  fontVariantNumeric: "tabular-nums",
                  minWidth: "2.375rem",
                  textAlign: "center",
                  fontWeight: 600,
                  color: "var(--color-text-secondary)",
                }}
              >
                {Math.round(zoom * 100)}%
              </p>
              <IconButton
                variant="default"
                size="xs"
                icon={ZoomIn}
                label={builderCopy.zoomInAria}
                onClick={() => setZoom((z) => Math.min(1.25, +(z + 0.1).toFixed(2)))}
              />
              <Button variant="tertiary" size="xs" onClick={() => setZoom(1)}>
                {builderCopy.zoomFitLabel}
              </Button>
            </div>
          </div>

          <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "1.125rem 1.25rem" }}>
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
              zoom={zoom}
            />
          </div>
        </aside>

        <section className="studio-send-layout__form" aria-label={copy.heading}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.625rem" }}>
            <h1
              style={{
                margin: 0,
                fontSize: "1rem",
                fontWeight: 700,
                color: "var(--color-text-primary)",
                display: "inline-flex",
                alignItems: "center",
                gap: "0.5rem",
              }}
            >
              <Mail size={16} style={{ color: "var(--color-primary)" }} aria-hidden="true" />
              {`${copy.heading} · v${studioMeta.business_version}`}
            </h1>
            <Button
              variant="tertiary"
              size="sm"
              onClick={onEditSetupRecipients}
              disabled={busy}
            >
              {copy.editRecipientsSetup}
            </Button>
          </div>

          {hasRecovery && partialRecovery && (
            <div role="alert" className="studio-alert studio-alert--warning">
              <div style={{ display: "inline-flex", alignItems: "center", gap: "0.5rem" }}>
                <AlertTriangle size={15} aria-hidden="true" />
                <p style={{ margin: 0 }}>
                  {copy.selfApprovalPartialFailure.replace("{version}", String(studioMeta.business_version))}
                  {partialRecovery.error}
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
                  {copy.retryRecordingApproval}
                </Button>
              )}
            </div>
          )}

          {compromisedApprovers.length > 0 && (
            <div role="alert" className="studio-alert studio-alert--error">
              <div style={{ display: "inline-flex", alignItems: "center", gap: "0.5rem" }}>
                <AlertTriangle size={15} aria-hidden="true" />
                <p style={{ margin: 0 }}>
                  {copy.ineligibleApproversPrefix}
                  {compromisedApprovers.map((c) => c.name).join(", ")}
                  {copy.ineligibleApproversSuffix}
                </p>
              </div>
            </div>
          )}

          {errorMessage && (
            <div role="alert" className="studio-alert studio-alert--error">
              <div style={{ display: "inline-flex", alignItems: "center", gap: "0.5rem" }}>
                <AlertTriangle size={15} aria-hidden="true" />
                <p style={{ margin: 0 }}>{errorMessage}</p>
              </div>
            </div>
          )}

          <div style={{ display: "flex", flexDirection: "column" }}>
            <div className="studio-recipient-row">
              <p style={{ margin: 0, fontSize: "0.75rem", fontWeight: 600, color: "var(--color-text-secondary)" }}>
                {copy.toLabel}
              </p>
              <p style={{ margin: 0, color: hasTo ? "var(--color-text-primary)" : "var(--color-error)", fontWeight: 500 }}>
                {!hasTo
                  ? copy.noApproversSelected
                  : studioMeta.recipients_to
                      .map((r) => `${r.name}${r.user_id === currentUserId ? copy.youSuffix : ""}`)
                      .join(", ")}
              </p>
            </div>

            <div className="studio-recipient-row">
              <p style={{ margin: 0, fontSize: "0.75rem", fontWeight: 600, color: "var(--color-text-secondary)" }}>
                {copy.ccLabel}
              </p>
              <p style={{ margin: 0, color: "var(--color-text-secondary)" }}>
                {studioMeta.recipients_cc.length === 0
                  ? copy.none
                  : studioMeta.recipients_cc.map((r) => r.name).join(", ")}
              </p>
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
            rows={4}
            placeholder={copy.messagePlaceholder}
            disabled={busy}
          />
        </section>
      </div>
    </div>
  );
}
