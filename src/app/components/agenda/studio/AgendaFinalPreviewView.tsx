import React, { useState } from "react";
import { ArrowLeft, ArrowRight, Eye, Users, X, ZoomIn, ZoomOut } from "lucide-react";
import type {
  AgendaDocumentLink,
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
} from "../../../data/boardMeetingData";
import { Button } from "../../buttons/Button";
import { AgendaDocumentRenderer } from "./AgendaDocumentRenderer";
import {
  getAgendaTemplateDefinition,
  type AgendaStudioMetadata,
} from "./agendaStudioTypes";
import { AGENDA_STUDIO_COPY, type AgendaUiLocale } from "./agendaLocalization";

export interface AgendaFinalPreviewViewProps {
  root: AgendaSubmission;
  childItems: readonly AgendaSubmission[];
  studioMeta: AgendaStudioMetadata;
  docLinks: readonly AgendaDocumentLink[];
  documents: readonly BoardDocument[];
  versions: readonly DocumentVersion[];
  locale: AgendaUiLocale;
  saving: boolean;
  errorMessage?: string | null;
  resolveUserName: (id: string) => string;
  onBackToTemplates: () => void;
  onContinueToSend: () => void;
  onCloseModal?: () => void;
}

/**
 * V2.0 B05 Dedicated Final Preview Stage inside the persistent fullPage AppModal.
 * Renders the complete formatted document with exact selected template & revision
 * plus a compact recipient summary — no editor and no duplicate preview controls.
 */
export function AgendaFinalPreviewView({
  root,
  childItems,
  studioMeta,
  docLinks,
  documents,
  versions,
  locale,
  saving,
  errorMessage,
  resolveUserName,
  onBackToTemplates,
  onContinueToSend,
  onCloseModal,
}: AgendaFinalPreviewViewProps) {
  const copy = AGENDA_STUDIO_COPY[locale].finalPreview;
  const builderCopy = AGENDA_STUDIO_COPY[locale].builder;
  const tpl = getAgendaTemplateDefinition(studioMeta.template_key);
  const [zoom, setZoom] = useState(1);

  return (
    <div
      data-testid="agenda-final-preview"
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
        backgroundColor: "var(--color-background)",
      }}
    >
      <header
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          padding: "10px 20px",
          backgroundColor: "var(--color-surface)",
          borderBottom: "1px solid var(--color-border)",
          flexShrink: 0,
          flexWrap: "nowrap",
          overflow: "hidden",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: "1 1 auto", overflow: "hidden" }}>
          <Button
            variant="ghost"
            size="sm"
            leadingIcon={ArrowLeft}
            onClick={onBackToTemplates}
            disabled={saving}
          >
            {copy.backToTemplates}
          </Button>
          <span
            style={{
              fontSize: "0.88rem",
              fontWeight: 700,
              color: "var(--color-text-primary)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              minWidth: 0,
            }}
          >
            {root.agenda_title || "Untitled Agenda"}
          </span>
          <span
            style={{
              fontSize: "0.73rem",
              fontWeight: 700,
              fontVariantNumeric: "tabular-nums",
              color: "var(--color-text-secondary)",
              padding: "2px 7px",
              borderRadius: 4,
              backgroundColor: "var(--color-surface-secondary)",
              flexShrink: 0,
            }}
          >
            v{studioMeta.business_version}
          </span>
          <span
            style={{
              fontSize: "0.73rem",
              color: "var(--color-primary)",
              padding: "2px 7px",
              borderRadius: 4,
              backgroundColor: "var(--color-surface-selected)",
              fontWeight: 600,
              whiteSpace: "nowrap",
              flexShrink: 0,
            }}
          >
            {locale === "bn" ? tpl.titleBn : tpl.title} · rev {studioMeta.template_revision}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
          <Button
            variant="primary"
            size="sm"
            trailingIcon={ArrowRight}
            onClick={onContinueToSend}
            disabled={saving}
          >
            {copy.continueToSend}
          </Button>
          {onCloseModal && (
            <button
              type="button"
              onClick={onCloseModal}
              disabled={saving}
              className="app-modal-close"
              aria-label={locale === "bn" ? "বন্ধ করুন" : "Close modal"}
            >
              <X size={16} strokeWidth={2} aria-hidden="true" />
            </button>
          )}
        </div>
      </header>

      <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
        <div style={{ maxWidth: 980, margin: "0 auto", padding: "20px 24px 56px" }}>
          <div style={{ marginBottom: 14 }}>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "var(--color-primary)", fontSize: "0.76rem", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.04em" }}>
              <Eye size={13} aria-hidden="true" />
              <span>{copy.heading}</span>
            </div>
            <p style={{ margin: "4px 0 0", fontSize: "0.84rem", color: "var(--color-text-secondary)" }}>
              {copy.subheading}
            </p>
            {errorMessage && (
              <div
                role="alert"
                data-testid="final-preview-error"
                style={{
                  marginTop: 10,
                  padding: "10px 14px",
                  borderRadius: 8,
                  border: "1px solid var(--color-error)",
                  backgroundColor: "var(--color-error-alpha-12)",
                  color: "var(--color-error)",
                  fontSize: "0.82rem",
                  lineHeight: 1.45,
                }}
              >
                {errorMessage}
              </div>
            )}
          </div>

          {/* Compact Recipient Summary */}
          <section
            aria-label={copy.recipientsSummaryLabel}
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: "8px 18px",
              padding: "10px 14px",
              borderRadius: 8,
              border: "1px solid var(--color-border)",
              backgroundColor: "var(--color-surface)",
              marginBottom: 18,
              fontSize: "0.8rem",
              color: "var(--color-text-secondary)",
            }}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "var(--color-text-primary)", fontWeight: 600 }}>
              <Users size={13} style={{ color: "var(--color-primary)" }} aria-hidden="true" />
              <span>{locale === "bn" ? "অনুমোদনকারী (To):" : "Approvers (To):"}</span>
              <span style={{ fontWeight: 500 }}>
                {studioMeta.recipients_to.length > 0
                  ? studioMeta.recipients_to.map((r) => r.name).join(", ")
                  : (locale === "bn" ? "নির্বাচিত নয়" : "None selected")}
              </span>
            </span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
              <strong style={{ color: "var(--color-text-primary)" }}>CC:</strong>
              <span>
                {studioMeta.recipients_cc.length > 0
                  ? studioMeta.recipients_cc.map((r) => r.name).join(", ")
                  : (locale === "bn" ? "কোনোটি নয়" : "None")}
              </span>
            </span>
          </section>

          <div
            data-testid="final-preview-zoom-controls"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
              gap: 6,
              marginBottom: 12,
              fontSize: "0.75rem",
              color: "var(--color-text-secondary)",
            }}
          >
            <button
              type="button"
              aria-label={builderCopy.zoomOutAria}
              onClick={() => setZoom((z) => Math.max(0.75, +(z - 0.1).toFixed(2)))}
              style={previewZoomBtnStyle}
            >
              <ZoomOut size={13} aria-hidden="true" />
            </button>
            <span
              data-testid="final-preview-zoom-pct"
              style={{ fontVariantNumeric: "tabular-nums", minWidth: 38, textAlign: "center", fontWeight: 600 }}
            >
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              aria-label={builderCopy.zoomInAria}
              onClick={() => setZoom((z) => Math.min(1.25, +(z + 0.1).toFixed(2)))}
              style={previewZoomBtnStyle}
            >
              <ZoomIn size={13} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(1)}
              style={{
                border: "1px solid var(--color-border)",
                backgroundColor: "var(--color-surface)",
                color: "var(--color-primary)",
                fontSize: "0.72rem",
                cursor: "pointer",
                fontWeight: 600,
                padding: "3px 9px",
                borderRadius: 6,
              }}
            >
              {builderCopy.zoomFitLabel}
            </button>
          </div>

          <AgendaDocumentRenderer
            root={root}
            items={childItems}
            docLinks={docLinks}
            stagedAttachments={studioMeta.staged_attachments}
            documents={documents}
            versions={versions}
            templateKey={studioMeta.template_key}
            studioMeta={studioMeta}
            locale={locale}
            resolveUserName={resolveUserName}
            zoom={zoom}
          />
        </div>
      </div>
    </div>
  );
}

const previewZoomBtnStyle: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  width: 26,
  height: 26,
  borderRadius: 6,
  border: "1px solid var(--color-border)",
  backgroundColor: "var(--color-surface)",
  color: "var(--color-text-secondary)",
  cursor: "pointer",
};
