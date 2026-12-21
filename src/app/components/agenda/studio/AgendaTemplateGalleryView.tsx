import React from "react";
import { ArrowLeft, ArrowRight, Check, X } from "lucide-react";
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
          gap: "0.625rem",
          padding: "0.625rem 1.25rem",
          backgroundColor: "var(--color-surface)",
          borderBottom: "1px solid var(--color-border)",
          flexShrink: 0,
          flexWrap: "nowrap",
          overflow: "hidden",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "0.625rem", minWidth: 0, flex: "1 1 auto", overflow: "hidden" }}>
          <Button
            variant="ghost"
            size="sm"
            leadingIcon={ArrowLeft}
            onClick={onBackToBuilder}
            disabled={saving}
          >
            {copy.backToBuilder}
          </Button>
          <p style={{ margin: 0, fontSize: "0.875rem", fontWeight: 700, color: "var(--color-text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>
            {root.agenda_title || "Untitled Agenda"}
          </p>
          <p
            style={{
              margin: 0,
              fontSize: "0.75rem",
              fontWeight: 600,
              fontVariantNumeric: "tabular-nums",
              color: "var(--color-text-secondary)",
              flexShrink: 0,
            }}
          >
            · v{studioMeta.business_version}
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
            {copy.continueToPreview}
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
        <div style={{ maxWidth: "73.75rem", margin: "0 auto", padding: "1.25rem 1.5rem 3rem" }}>
          <div style={{ marginBottom: "1.125rem" }}>
            <h1 style={{ margin: 0, fontSize: "1.125rem", fontWeight: 700, color: "var(--color-text-primary)" }}>
              {copy.heading}
            </h1>
            {errorMessage && (
              <div
                role="alert"
                data-testid="template-gallery-error"
                className="studio-alert studio-alert--error"
                style={{ marginTop: "0.75rem" }}
              >
                <p style={{ margin: 0 }}>{errorMessage}</p>
              </div>
            )}
          </div>

          <div
            role="radiogroup"
            aria-label={copy.heading}
            onKeyDown={handleGroupKeyDown}
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(16.25rem, 1fr))",
              gap: "1.125rem",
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
                    borderRadius: "var(--radius-lg)",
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
                      minHeight: "12.5rem",
                      maxHeight: "15rem",
                      overflow: "hidden",
                      backgroundColor: "var(--color-background-subtle)",
                      borderBottom: "1px solid var(--color-border)",
                      padding: "0.75rem",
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

                  <div style={{ padding: "0.75rem 0.875rem" }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.5rem", marginBottom: "0.25rem" }}>
                      <h2 style={{ margin: 0, fontSize: "0.875rem", fontWeight: 700, color: "var(--color-text-primary)" }}>
                        {copy.items[tpl.key]?.title ?? tpl.title}
                      </h2>
                      {selected && (
                        <Check size={16} style={{ color: "var(--color-primary)", flexShrink: 0 }} aria-hidden="true" />
                      )}
                    </div>
                    <p style={{ margin: 0, fontSize: "0.78rem", color: "var(--color-text-secondary)", lineHeight: 1.45 }}>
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
