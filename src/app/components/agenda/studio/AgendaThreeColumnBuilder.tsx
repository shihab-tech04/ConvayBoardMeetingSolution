import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Columns,
  LayoutTemplate,
  Maximize2,
  Minimize2,
  PanelLeft,
  PanelRight,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type {
  AgendaDocumentLink,
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
} from "../../../data/boardMeetingData";
import type { BmsUser } from "../../../data/bmsUsers";
import { Button } from "../../buttons/Button";
import { StatusBadge } from "../../badges/StatusBadge";
import { AgendaOutlinePanel } from "./AgendaOutlinePanel";
import { AgendaDocumentRenderer } from "./AgendaDocumentRenderer";
import { AgendaComposerWorkspace } from "./AgendaComposerWorkspace";
import { buildStudioOutlineNodes, type DropPlacement } from "./agendaHierarchyEngine";
import type { ScopedComposerStateManager } from "./agendaComposerStore";
import type { AgendaAiTransport } from "./agendaAiAdapter";
import type { AgendaStudioMetadata } from "./agendaStudioTypes";
import { AGENDA_STUDIO_COPY, type AgendaUiLocale } from "./agendaLocalization";

export interface AgendaThreeColumnBuilderProps {
  root: AgendaSubmission;
  childItems: readonly AgendaSubmission[];
  studioMeta: AgendaStudioMetadata;
  docLinks: readonly AgendaDocumentLink[];
  documents: readonly BoardDocument[];
  versions: readonly DocumentVersion[];
  activeUsers: readonly BmsUser[];
  governanceBodyOptions: readonly string[];
  locale: AgendaUiLocale;
  selectedItemId: string;
  saving: boolean;
  docBusy: boolean;
  saveStatusText: string;
  composerManager: ScopedComposerStateManager;
  aiTransport: AgendaAiTransport;
  resolveUserName: (id: string) => string;
  onSelectItem: (itemId: string) => void;
  onBackToSetup: () => void;
  onBackToRegister: () => void;
  onGoToTemplates: () => void;
  onGoToSend: () => void;
  onAddItem: (parentId: string) => void;
  onRenameItem: (itemId: string, nextTitle: string) => void;
  onDuplicateItem: (itemId: string) => void;
  onMoveDrop: (sourceId: string, targetId: string, placement: DropPlacement) => void;
  onMoveDirection: (itemId: string, direction: "up" | "down") => void;
  onMoveToParent: (itemId: string, targetParentId: string) => void;
  onRequestRemoveItem: (itemId: string) => void;
  onSaveItemFields: (itemId: string, patch: Record<string, unknown>) => Promise<boolean>;
  onSaveDescription: (itemId: string, html: string) => Promise<boolean>;
  onUploadDocument: (itemId: string) => void;
  onToggleDocumentLink: (itemId: string, docId: string) => void;
  onUnlinkDocument: (itemId: string, docId: string) => void;
  onPreviewDocument: (itemId: string, docId: string) => void;
  onDirtyChange: (dirty: boolean) => void;
}

type MobilePane = "outline" | "document" | "compose";

export function AgendaThreeColumnBuilder({
  root,
  childItems,
  studioMeta,
  docLinks,
  documents,
  versions,
  activeUsers,
  governanceBodyOptions,
  locale,
  selectedItemId,
  saving,
  docBusy,
  saveStatusText,
  composerManager,
  aiTransport,
  resolveUserName,
  onSelectItem,
  onBackToSetup,
  onBackToRegister,
  onGoToTemplates,
  onGoToSend,
  onAddItem,
  onRenameItem,
  onDuplicateItem,
  onMoveDrop,
  onMoveDirection,
  onMoveToParent,
  onRequestRemoveItem,
  onSaveItemFields,
  onSaveDescription,
  onUploadDocument,
  onToggleDocumentLink,
  onUnlinkDocument,
  onPreviewDocument,
  onDirtyChange,
}: AgendaThreeColumnBuilderProps) {
  const copy = AGENDA_STUDIO_COPY[locale].builder;

  // Responsive viewport detection
  const [isMobile, setIsMobile] = useState(
    typeof window !== "undefined" ? window.innerWidth < 1024 : false,
  );
  useEffect(() => {
    const sync = () => setIsMobile(window.innerWidth < 1024);
    sync();
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, []);

  const [mobilePane, setMobilePane] = useState<MobilePane>("compose");
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [focusMode, setFocusMode] = useState(false);

  // Percentage widths matching ~21% / 45% / 34% starting layout
  const [leftPct, setLeftPct] = useState(21);
  const [rightPct, setRightPct] = useState(34);
  const [zoom, setZoom] = useState(1);

  const allRows = useMemo(
    () => [root, ...childItems.filter((c) => c.id !== root.id)],
    [root, childItems],
  );
  const outlineNodes = useMemo(
    () => buildStudioOutlineNodes(root.id, "0", allRows),
    [root.id, allRows],
  );

  const selectedNode =
    outlineNodes.find((n) => n.item.id === selectedItemId) ?? outlineNodes[0];

  const allOutlineText = useMemo(
    () =>
      outlineNodes
        .map((n) => `${n.level === 1 ? "ROOT" : n.serial}: ${n.item.agenda_title}`)
        .join("\n"),
    [outlineNodes],
  );

  const startResize = (side: "left" | "right", e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startLeft = leftPct;
    const startRight = rightPct;
    const width = Math.max(window.innerWidth, 900);

    const onMove = (ev: MouseEvent) => {
      const deltaPct = ((ev.clientX - startX) / width) * 100;
      if (side === "left") {
        setLeftPct(Math.max(15, Math.min(34, Math.round(startLeft + deltaPct))));
      } else {
        setRightPct(Math.max(24, Math.min(46, Math.round(startRight - deltaPct))));
      }
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const showLeft = !focusMode && leftOpen;
  const showRight = !focusMode && rightOpen;
  const centerPct = Math.max(
    30,
    100 - (showLeft ? leftPct : 0) - (showRight ? rightPct : 0),
  );

  return (
    <div
      data-testid="agenda-three-column-builder"
      style={{
        display: "flex",
        flexDirection: "column",
        height: "calc(100vh - 110px)",
        minHeight: 560,
        background: "var(--color-background)",
        borderTop: "1px solid var(--color-border)",
      }}
    >
      {/* ── Single Compact Top Bar ────────────────────────────────────────── */}
      <header
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          padding: "8px 16px",
          background: "var(--color-surface)",
          borderBottom: "1px solid var(--color-border)",
          flexShrink: 0,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flexWrap: "wrap" }}>
          <Button variant="ghost" size="sm" leadingIcon={ArrowLeft} onClick={onBackToRegister}>
            Register
          </Button>
          <span style={{ color: "var(--color-border-strong)" }}>/</span>
          <button
            type="button"
            onClick={onBackToSetup}
            style={{
              border: "none",
              background: "transparent",
              padding: "2px 4px",
              cursor: "pointer",
              fontSize: "0.88rem",
              fontWeight: 700,
              color: "var(--color-text-primary)",
              maxWidth: 260,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
            title="Edit Setup & Recipients"
          >
            {root.agenda_title || "Untitled Agenda"}
          </button>
          <span
            style={{
              fontSize: "0.74rem",
              fontWeight: 700,
              fontVariantNumeric: "tabular-nums",
              color: "var(--color-text-secondary)",
              padding: "2px 7px",
              borderRadius: 4,
              background: "var(--color-surface-secondary)",
            }}
          >
            v{studioMeta.business_version}
          </span>
          <StatusBadge value={root.approval_status ?? "Draft"} />
          <span style={{ fontSize: "0.74rem", color: "var(--color-text-muted)", fontVariantNumeric: "tabular-nums" }}>
            {saving ? "Saving…" : saveStatusText}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          {!isMobile && (
            <>
              <button
                type="button"
                aria-label="Toggle outline panel"
                aria-pressed={showLeft}
                onClick={() => {
                  setFocusMode(false);
                  setLeftOpen((v) => !v);
                }}
                style={topIconBtnStyle(showLeft)}
              >
                <PanelLeft size={14} />
              </button>
              <button
                type="button"
                aria-label="Toggle composer panel"
                aria-pressed={showRight}
                onClick={() => {
                  setFocusMode(false);
                  setRightOpen((v) => !v);
                }}
                style={topIconBtnStyle(showRight)}
              >
                <PanelRight size={14} />
              </button>
              <button
                type="button"
                aria-label={focusMode ? copy.exitFocusMode : copy.focusMode}
                aria-pressed={focusMode}
                onClick={() => setFocusMode((f) => !f)}
                style={topIconBtnStyle(focusMode)}
                title={focusMode ? copy.exitFocusMode : copy.focusMode}
              >
                {focusMode ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              </button>
            </>
          )}

          <Button variant="secondary" size="sm" leadingIcon={LayoutTemplate} onClick={onGoToTemplates}>
            Templates
          </Button>
          <Button variant="primary" size="sm" trailingIcon={ArrowRight} onClick={onGoToSend}>
            {copy.sendAction}
          </Button>
        </div>
      </header>

      {/* ── Mobile / Tablet View Switcher ─────────────────────────────────── */}
      {isMobile && (
        <div
          role="tablist"
          aria-label="Builder panels"
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr 1fr",
            background: "var(--color-surface)",
            borderBottom: "1px solid var(--color-border)",
            flexShrink: 0,
          }}
        >
          {(
            [
              ["outline", "Outline"],
              ["document", "Document"],
              ["compose", "Write & AI"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={mobilePane === id}
              onClick={() => setMobilePane(id)}
              style={{
                minHeight: 44,
                border: "none",
                borderBottom: mobilePane === id ? "2px solid var(--color-primary)" : "2px solid transparent",
                background: "transparent",
                color: mobilePane === id ? "var(--color-primary)" : "var(--color-text-secondary)",
                fontWeight: 600,
                fontSize: "0.82rem",
                cursor: "pointer",
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {/* ── Three-Column Body ─────────────────────────────────────────────── */}
      <div style={{ flex: 1, display: "flex", minHeight: 0, overflow: "hidden" }}>
        {/* LEFT: Google Docs-inspired Outline */}
        {(!isMobile ? showLeft : mobilePane === "outline") && (
          <aside
            style={{
              width: isMobile ? "100%" : `${leftPct}%`,
              minWidth: isMobile ? undefined : 210,
              background: "var(--color-surface)",
              borderRight: isMobile ? "none" : "1px solid var(--color-border)",
              display: "flex",
              flexDirection: "column",
              minHeight: 0,
            }}
          >
            <AgendaOutlinePanel
              rootId={root.id}
              nodes={outlineNodes}
              allItems={allRows}
              selectedItemId={selectedNode.item.id}
              locale={locale}
              busy={saving}
              onSelectItem={(id) => {
                onSelectItem(id);
                if (isMobile) setMobilePane("compose");
              }}
              onAddItem={onAddItem}
              onRenameItem={onRenameItem}
              onDuplicateItem={onDuplicateItem}
              onMoveDrop={onMoveDrop}
              onMoveDirection={onMoveDirection}
              onMoveToParent={onMoveToParent}
              onRequestRemoveItem={onRequestRemoveItem}
            />
          </aside>
        )}

        {!isMobile && showLeft && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize outline panel"
            onMouseDown={(e) => startResize("left", e)}
            style={dividerStyle}
          />
        )}

        {/* MIDDLE: Live Document Preview */}
        {(!isMobile || mobilePane === "document") && (
          <main
            style={{
              width: isMobile ? "100%" : `${centerPct}%`,
              flex: 1,
              minWidth: isMobile ? undefined : 320,
              display: "flex",
              flexDirection: "column",
              minHeight: 0,
              background: "var(--color-background)",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "6px 14px",
                borderBottom: "1px solid var(--color-border-subtle)",
                fontSize: "0.74rem",
                color: "var(--color-text-secondary)",
                flexShrink: 0,
              }}
            >
              <span>{copy.previewTitle}</span>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <button
                  type="button"
                  aria-label="Zoom out"
                  onClick={() => setZoom((z) => Math.max(0.75, +(z - 0.1).toFixed(2)))}
                  style={topIconBtnStyle(false)}
                >
                  <ZoomOut size={13} />
                </button>
                <span style={{ fontVariantNumeric: "tabular-nums", minWidth: 38, textAlign: "center" }}>
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  aria-label="Zoom in"
                  onClick={() => setZoom((z) => Math.min(1.25, +(z + 0.1).toFixed(2)))}
                  style={topIconBtnStyle(false)}
                >
                  <ZoomIn size={13} />
                </button>
                <button
                  type="button"
                  onClick={() => setZoom(1)}
                  style={{ border: "none", background: "transparent", color: "var(--color-primary)", fontSize: "0.72rem", cursor: "pointer", fontWeight: 600 }}
                >
                  Fit
                </button>
                {focusMode && (
                  <Button variant="secondary" size="sm" leadingIcon={Columns} onClick={() => setFocusMode(false)}>
                    {copy.exitFocusMode}
                  </Button>
                )}
              </div>
            </div>

            <div style={{ flex: 1, overflowY: "auto", padding: isMobile ? "14px 10px" : "22px 24px" }}>
              <AgendaDocumentRenderer
                root={root}
                items={childItems}
                docLinks={docLinks}
                documents={documents}
                versions={versions}
                templateKey={studioMeta.template_key}
                studioMeta={studioMeta}
                selectedItemId={selectedNode.item.id}
                onSelectItem={(id) => {
                  onSelectItem(id);
                  if (isMobile) setMobilePane("compose");
                }}
                resolveUserName={resolveUserName}
                zoom={zoom}
              />
            </div>
          </main>
        )}

        {!isMobile && showRight && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize writing panel"
            onMouseDown={(e) => startResize("right", e)}
            style={dividerStyle}
          />
        )}

        {/* RIGHT: Context + Unified Write / Ask AI Composer */}
        {(!isMobile ? showRight : mobilePane === "compose") && (
          <aside
            style={{
              width: isMobile ? "100%" : `${rightPct}%`,
              minWidth: isMobile ? undefined : 290,
              borderLeft: isMobile ? "none" : "1px solid var(--color-border)",
              display: "flex",
              flexDirection: "column",
              minHeight: 0,
            }}
          >
            <AgendaComposerWorkspace
              agendaId={root.id}
              businessVersion={studioMeta.business_version}
              selectedItem={selectedNode.item}
              selectedSerial={selectedNode.serial}
              isRootSelected={selectedNode.level === 1}
              editable={selectedNode.editable}
              locale={locale}
              allOutlineText={allOutlineText}
              activeUsers={activeUsers}
              governanceBodyOptions={governanceBodyOptions}
              docLinks={docLinks}
              documents={documents}
              versions={versions}
              saving={saving}
              docBusy={docBusy}
              composerManager={composerManager}
              aiTransport={aiTransport}
              onDirtyChange={onDirtyChange}
              onSaveItemFields={onSaveItemFields}
              onSaveDescription={onSaveDescription}
              onUploadDocument={onUploadDocument}
              onToggleDocumentLink={onToggleDocumentLink}
              onUnlinkDocument={onUnlinkDocument}
              onPreviewDocument={onPreviewDocument}
            />
          </aside>
        )}
      </div>
    </div>
  );
}

const dividerStyle: React.CSSProperties = {
  width: 5,
  cursor: "col-resize",
  background: "transparent",
  flexShrink: 0,
};

function topIconBtnStyle(active: boolean): React.CSSProperties {
  return {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: 28,
    height: 28,
    borderRadius: 6,
    border: `1px solid ${active ? "var(--color-primary)" : "var(--color-border)"}`,
    background: active ? "var(--color-surface-selected)" : "var(--color-surface)",
    color: active ? "var(--color-primary)" : "var(--color-text-secondary)",
    cursor: "pointer",
  };
}
