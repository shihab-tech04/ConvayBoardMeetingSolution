import React from "react";
import { ArrowLeft, ArrowRight, Check, LayoutTemplate, X } from "lucide-react";
import type {
  AgendaDocumentLink,
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
} from "../../../data/boardMeetingData";
import { Button } from "../../buttons/Button";
import { AgendaDocumentRenderer } from "./AgendaDocumentRenderer";
import {
  AGENDA_TEMPLATES,
  type AgendaStudioMetadata,
  type AgendaTemplateKey,
} from "./agendaStudioTypes";
import { AGENDA_STUDIO_COPY, type AgendaUiLocale } from "./agendaLocalization";

export interface AgendaTemplateGalleryViewProps {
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
  onSelectTemplate: (templateKey: AgendaTemplateKey) => void;
  onBackToBuilder: () => void;
  onContinueToSend: () => void;
  onCloseModal?: () => void;
}

export function AgendaTemplateGalleryView({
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
  onSelectTemplate,
  onBackToBuilder,
  onContinueToSend,
  onCloseModal,
}: AgendaTemplateGalleryViewProps) {
  const copy = AGENDA_STUDIO_COPY[locale].templates;
  const activeIndex = Math.max(
    0,
    AGENDA_TEMPLATES.findIndex((t) => t.key === studioMeta.template_key),
  );

  const handleGroupKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1;
    const nextIdx = (activeIndex + step + AGENDA_TEMPLATES.length) % AGENDA_TEMPLATES.length;
    onSelectTemplate(AGENDA_TEMPLATES[nextIdx].key);
  };

  return (
    <div
      data-testid="agenda-template-gallery"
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
            onClick={onBackToBuilder}
            disabled={saving}
          >
            {copy.backToBuilder}
          </Button>
          <span style={{ fontSize: "0.88rem", fontWeight: 700, color: "var(--color-text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>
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
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
          <Button
            variant="primary"
            size="sm"
            trailingIcon={ArrowRight}
            onClick={onContinueToSend}
            disabled={saving}
          >
            {copy.continueToPreview}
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
        <div style={{ maxWidth: 1180, margin: "0 auto", padding: "20px 24px 48px" }}>
          <div style={{ marginBottom: 20 }}>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "var(--color-primary)", fontSize: "0.78rem", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.04em" }}>
              <LayoutTemplate size={14} aria-hidden="true" />
              <span>{locale === "bn" ? "ডকুমেন্ট ফরম্যাটিং" : "Document Formatting"}</span>
            </div>
            <h1 style={{ margin: "4px 0 6px", fontSize: "1.25rem", fontWeight: 700, color: "var(--color-text-primary)" }}>
              {copy.heading}
            </h1>
            <p style={{ margin: 0, fontSize: "0.85rem", color: "var(--color-text-secondary)", maxWidth: 720 }}>
              {copy.subheading}
            </p>
            {errorMessage && (
              <div
                role="alert"
                data-testid="template-gallery-error"
                style={{
                  marginTop: 12,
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

          <div
            role="radiogroup"
            aria-label={copy.heading}
            onKeyDown={handleGroupKeyDown}
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
          gap: 18,
        }}
      >
        {AGENDA_TEMPLATES.map((tpl) => {
          const selected = studioMeta.template_key === tpl.key;
          return (
            <button
              key={tpl.key}
              type="button"
              role="radio"
              aria-checked={selected}
              data-template-card={tpl.key}
              onClick={() => onSelectTemplate(tpl.key)}
              disabled={saving}
              style={{
                display: "flex",
                flexDirection: "column",
                textAlign: "left",
                padding: 0,
                borderRadius: 10,
                border: selected
                  ? "2px solid var(--color-primary)"
                  : "1px solid var(--color-border)",
                backgroundColor: "var(--color-surface)",
                boxShadow: selected ? "var(--shadow-md)" : "var(--shadow-xs)",
                cursor: "pointer",
                overflow: "hidden",
                transition: "border-color 140ms ease, box-shadow 140ms ease",
              }}
            >
              {/* Scaled Live Thumbnail without clipping edge details */}
              <div
                style={{
                  position: "relative",
                  aspectRatio: "4 / 3",
                  width: "100%",
                  minHeight: 200,
                  maxHeight: 240,
                  overflow: "hidden",
                  backgroundColor: "var(--color-background-subtle)",
                  borderBottom: "1px solid var(--color-border)",
                  padding: 12,
                }}
              >
                <div
                  style={{
                    transform: "scale(0.58)",
                    transformOrigin: "top left",
                    width: "172%",
                    pointerEvents: "none",
                  }}
                >
                  <AgendaDocumentRenderer
                    root={root}
                    items={childItems.slice(0, 3)}
                    docLinks={docLinks}
                    stagedAttachments={studioMeta.staged_attachments}
                    documents={documents}
                    versions={versions}
                    templateKey={tpl.key}
                    studioMeta={{ ...studioMeta, template_key: tpl.key, template_revision: tpl.revision }}
                    locale={locale}
                    resolveUserName={resolveUserName}
                    compactThumbnail
                  />
                </div>
              </div>

              <div style={{ padding: "14px 16px" }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 4 }}>
                  <span style={{ fontSize: "0.95rem", fontWeight: 700, color: "var(--color-text-primary)" }}>
                    {copy.items[tpl.key]?.title ?? tpl.title}
                  </span>
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    {selected && (
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 3,
                          padding: "2px 7px",
                          borderRadius: 5,
                          backgroundColor: "var(--color-primary)",
                          color: "var(--color-text-on-primary)",
                          fontSize: "0.7rem",
                          fontWeight: 700,
                        }}
                      >
                        <Check size={11} aria-hidden="true" /> {locale === "bn" ? "নির্বাচিত" : "Selected"}
                      </span>
                    )}
                    <span style={{ fontSize: "0.7rem", color: "var(--color-text-muted)", textTransform: "capitalize" }}>
                      {tpl.density}
                    </span>
                  </div>
                </div>
                <p style={{ margin: 0, fontSize: "0.79rem", color: "var(--color-text-secondary)", lineHeight: 1.5 }}>
                  {copy.items[tpl.key]?.summary ?? tpl.summary}
                </p>
              </div>
            </button>
          );
        })}
          </div>
        </div>
      </div>
    </div>
  );
}
