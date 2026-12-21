import React, { useState } from "react";
import { ArrowLeft, ArrowRight, Users, X, ZoomIn, ZoomOut } from "lucide-react";
import type {
  AgendaDocumentLink,
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
} from "../../../data/boardMeetingData";
import { Button } from "../../buttons/Button";
import { IconButton } from "../../buttons/IconButton";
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
          gap: "0.625rem",
          padding: "0.625rem 1.25rem",
          backgroundColor: "var(--color-surface)",
          borderBottom: "1px solid var(--color-border)",
          flexShrink: 0,
          flexWrap: "nowrap",
          overflow: "hidden",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", minWidth: 0, flex: "1 1 auto", overflow: "hidden" }}>
          <Button
            variant="ghost"
            size="sm"
            leadingIcon={ArrowLeft}
            onClick={onBackToTemplates}
            disabled={saving}
          >
            {copy.backToTemplates}
          </Button>
          <p
            style={{
              margin: 0,
              fontSize: "0.875rem",
              fontWeight: 700,
              color: "var(--color-text-primary)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              minWidth: 0,
            }}
          >
            {root.agenda_title || "Untitled Agenda"}
          </p>
          <p
            style={{
              margin: 0,
              fontSize: "0.78rem",
              fontWeight: 500,
              fontVariantNumeric: "tabular-nums",
              color: "var(--color-text-secondary)",
              whiteSpace: "nowrap",
              flexShrink: 0,
            }}
          >
            · v{studioMeta.business_version} · {locale === "bn" ? tpl.titleBn : tpl.title} (rev {studioMeta.template_revision})
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexShrink: 0 }}>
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
            <IconButton
              variant="ghost"
              size="sm"
              icon={X}
              label={locale === "bn" ? "বন্ধ করুন" : "Close modal"}
              onClick={onCloseModal}
              disabled={saving}
            />
          )}
        </div>
      </header>

      <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
        <div style={{ maxWidth: "61.25rem", margin: "0 auto", padding: "1.25rem 1.5rem 3.5rem" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.75rem", marginBottom: "0.875rem", flexWrap: "wrap" }}>
            <h1 style={{ margin: 0, fontSize: "1.125rem", fontWeight: 700, color: "var(--color-text-primary)" }}>
              {copy.heading}
            </h1>

            <div
              data-testid="final-preview-zoom-controls"
              style={{
                display: "flex",
                alignItems: "center",
                gap: "0.375rem",
                fontSize: "0.75rem",
                color: "var(--color-text-secondary)",
              }}
            >
              <IconButton
                variant="default"
                size="xs"
                icon={ZoomOut}
                label={builderCopy.zoomOutAria}
                onClick={() => setZoom((z) => Math.max(0.75, +(z - 0.1).toFixed(2)))}
              />
              <p
                data-testid="final-preview-zoom-pct"
                style={{ margin: 0, fontVariantNumeric: "tabular-nums", minWidth: "2.375rem", textAlign: "center", fontWeight: 600 }}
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

          {errorMessage && (
            <div
              role="alert"
              data-testid="final-preview-error"
              className="studio-alert studio-alert--error"
              style={{ marginBottom: "0.875rem" }}
            >
              <p style={{ margin: 0 }}>{errorMessage}</p>
            </div>
          )}

          {/* Compact Recipient Summary */}
          <section
            aria-label={copy.recipientsSummaryLabel}
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: "0.5rem 1.125rem",
              padding: "0.625rem 0.875rem",
              borderRadius: "var(--radius-md)",
              border: "1px solid var(--color-border)",
              backgroundColor: "var(--color-surface)",
              marginBottom: "1.125rem",
              fontSize: "0.8125rem",
              color: "var(--color-text-secondary)",
            }}
          >
            <div style={{ display: "inline-flex", alignItems: "center", gap: "0.375rem" }}>
              <Users size={14} style={{ color: "var(--color-primary)" }} aria-hidden="true" />
              <p style={{ margin: 0, color: "var(--color-text-primary)", fontWeight: 600 }}>
                {locale === "bn" ? "অনুমোদনকারী (To):" : "To:"}
              </p>
              <p style={{ margin: 0, fontWeight: 500, color: "var(--color-text-secondary)" }}>
                {studioMeta.recipients_to.length > 0
                  ? studioMeta.recipients_to.map((r) => r.name).join(", ")
                  : (locale === "bn" ? "নির্বাচিত নয়" : "None selected")}
              </p>
            </div>
            <div style={{ display: "inline-flex", alignItems: "center", gap: "0.3125rem" }}>
              <p style={{ margin: 0, color: "var(--color-text-primary)", fontWeight: 700 }}>CC:</p>
              <p style={{ margin: 0 }}>
                {studioMeta.recipients_cc.length > 0
                  ? studioMeta.recipients_cc.map((r) => r.name).join(", ")
                  : (locale === "bn" ? "কোনোটি নয়" : "None")}
              </p>
            </div>
          </section>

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
