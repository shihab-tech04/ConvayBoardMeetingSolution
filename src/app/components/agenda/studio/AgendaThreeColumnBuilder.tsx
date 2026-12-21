import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Save,
  X,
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
import { isAiPermittedConfidentiality } from "./agendaAiAdapter";
import { buildStudioOutlineNodes, type DropPlacement } from "./agendaHierarchyEngine";
import { normalizeComparableHtml, type ScopedComposerStateManager } from "./agendaComposerStore";
import type { AgendaAiTransport } from "./agendaAiAdapter";
import type { AgendaStudioBackendCapabilities } from "./agendaStudioApi";
import type {
  AgendaExtendedSubmission,
  AgendaGovernanceBodyOption,
  AgendaStudioMetadata,
} from "./agendaStudioTypes";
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
  governanceBodies?: readonly AgendaGovernanceBodyOption[];
  locale: AgendaUiLocale;
  selectedItemId: string;
  saving: boolean;
  docBusy: boolean;
  saveStatusText: string;
  errorMessage?: string | null;
  backendCapabilities?: AgendaStudioBackendCapabilities;
  validationFocus?: { itemId: string; fieldKey?: string; message?: string; nonce: number } | null;
  composerScope?: { userId?: string; tenantId?: string };
  composerManager: ScopedComposerStateManager;
  getItemRevision?: (itemId: string) => string | null;
  aiTransport: AgendaAiTransport;
  resolveUserName: (id: string) => string;
  onSelectItem: (itemId: string) => void;
  onBackToSetup: () => void;
  onBackToRegister: () => void;
  onSaveDraft: () => void;
  onGoToTemplates: () => void;
  onAddItem: (parentId: string) => Promise<boolean>;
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
  onUnlinkDocument: (itemId: string, docId: string, linkId?: string, versionId?: string) => void;
  onPreviewDocument: (itemId: string, docId: string, versionId?: string) => void;
  onUnlinkStagedAttachment?: (itemId: string, linkId: string, uploadId: string) => void;
  onPreviewStagedAttachment?: (uploadId: string, fileName: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  onMetaDirtyChange?: (itemId: string, patch: Record<string, unknown> | null) => void;
}

type MobilePane = "outline" | "compose" | "preview";

export function AgendaThreeColumnBuilder({
  root,
  childItems,
  studioMeta,
  docLinks,
  documents,
  versions,
  activeUsers,
  governanceBodyOptions,
  governanceBodies,
  locale,
  selectedItemId,
  saving,
  docBusy,
  saveStatusText,
  errorMessage,
  backendCapabilities,
  validationFocus,
  composerScope,
  composerManager,
  getItemRevision,
  aiTransport,
  resolveUserName,
  onSelectItem,
  onBackToSetup,
  onBackToRegister,
  onSaveDraft,
  onGoToTemplates,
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
  onUnlinkStagedAttachment,
  onPreviewStagedAttachment,
  onDirtyChange,
  onMetaDirtyChange,
}: AgendaThreeColumnBuilderProps) {
  const copy = AGENDA_STUDIO_COPY[locale].builder;
  const containerRef = useRef<HTMLDivElement>(null);

  const initialW = typeof window !== "undefined" ? window.innerWidth : 1280;
  const [containerWidth, setContainerWidth] = useState(initialW);
  useEffect(() => {
    const el = containerRef.current;
    const updateFromWindow = () => setContainerWidth(window.innerWidth);
    if (el && typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver((entries) => {
        const w = entries[0]?.contentRect.width;
        if (typeof w === "number" && w > 0) setContainerWidth(w);
      });
      ro.observe(el);
      if (el.clientWidth > 0) setContainerWidth(el.clientWidth);
      return () => ro.disconnect();
    }
    updateFromWindow();
    window.addEventListener("resize", updateFromWindow);
    return () => window.removeEventListener("resize", updateFromWindow);
  }, []);

  const isMobile = containerWidth < 1024;
  const isCompactHeader = containerWidth < 768;
  const [mobilePane, setMobilePane] = useState<MobilePane>("compose");
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);

  // V2.0 B02 column widths: Left Outline (~20%), Center Composer (flex: 1, >=380px), Right Preview (~36%)
  const [leftPct, setLeftPct] = useState(20);
  const [rightPct, setRightPct] = useState(36);
  const [zoom, setZoom] = useState(1);

  // R2-07: Live working-draft overlays derived from scoped composerManager + local edits.
  // Never wiped by unrelated registry refreshes while unsaved edits still differ from persisted records.
  const [liveOverrides, setLiveOverrides] = useState<Record<string, Partial<AgendaExtendedSubmission>>>({});

  const allRows = useMemo(
    () => [root, ...childItems.filter((c) => c.id !== root.id)],
    [root, childItems],
  );

  // Reconcile local liveOverrides only when an item's persisted record matches or switches agenda/version
  const lastScopeKeyRef = useRef<string>(`${root.id}:${studioMeta.business_version}`);
  useEffect(() => {
    const scopeKey = `${root.id}:${studioMeta.business_version}`;
    if (lastScopeKeyRef.current !== scopeKey) {
      lastScopeKeyRef.current = scopeKey;
      setLiveOverrides({});
      return;
    }
    setLiveOverrides((prev) => {
      const next: Record<string, Partial<AgendaExtendedSubmission>> = {};
      let changed = false;
      for (const [itemId, ov] of Object.entries(prev)) {
        const persisted = allRows.find((r) => r.id === itemId) as AgendaExtendedSubmission | undefined;
        if (!persisted) {
          changed = true;
          continue;
        }
        const remaining: Partial<AgendaExtendedSubmission> = {};
        for (const [k, v] of Object.entries(ov)) {
          if (k === "description") {
            if (normalizeComparableHtml(String(v ?? "")) !== normalizeComparableHtml(persisted.description ?? "")) {
              remaining.description = v as string;
            } else {
              changed = true;
            }
          } else {
            const persistedVal = (persisted as unknown as Record<string, unknown>)[k];
            if (persistedVal !== v) {
              (remaining as Record<string, unknown>)[k] = v;
            } else {
              changed = true;
            }
          }
        }
        if (Object.keys(remaining).length > 0) {
          next[itemId] = remaining;
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [allRows, root.id, studioMeta.business_version]);

  // Merge scoped composerManager pending drafts + meta patches with liveOverrides so Preview stays strictly synced
  const mergedLiveOverrides = useMemo(() => {
    const out: Record<string, Partial<AgendaExtendedSubmission>> = { ...liveOverrides };
    for (const row of allRows) {
      const storedDraft = composerManager.getDraft(
        {
          agendaId: root.id,
          versionNumber: studioMeta.business_version,
          itemId: row.id,
          mode: "write",
          userId: composerScope?.userId,
          tenantId: composerScope?.tenantId,
        },
        row.description ?? "",
      );
      if (normalizeComparableHtml(storedDraft) !== normalizeComparableHtml(row.description ?? "")) {
        out[row.id] = { ...(out[row.id] ?? {}), description: storedDraft };
      }
      const pendingMeta = composerManager.getPendingMetaPatch(
        root.id,
        studioMeta.business_version,
        row.id,
        composerScope,
      );
      if (pendingMeta) {
        out[row.id] = { ...(out[row.id] ?? {}), ...(pendingMeta as Partial<AgendaExtendedSubmission>) };
      }
    }
    return out;
  }, [allRows, composerManager, composerScope, liveOverrides, root.id, studioMeta.business_version]);

  const handleLiveDescriptionChange = useCallback((itemId: string, html: string) => {
    setLiveOverrides((prev) => ({
      ...prev,
      [itemId]: { ...(prev[itemId] ?? {}), description: html },
    }));
  }, []);

  const handleMetaDirtyWithPreview = useCallback(
    (itemId: string, patch: Record<string, unknown> | null) => {
      onMetaDirtyChange?.(itemId, patch);
      setLiveOverrides((prev) => {
        const currentDesc = prev[itemId]?.description;
        if (!patch) {
          if (currentDesc === undefined) {
            const next = { ...prev };
            delete next[itemId];
            return next;
          }
          return { ...prev, [itemId]: { description: currentDesc } };
        }
        return {
          ...prev,
          [itemId]: {
            ...(currentDesc !== undefined ? { description: currentDesc } : {}),
            ...(patch as Partial<AgendaExtendedSubmission>),
          },
        };
      });
    },
    [onMetaDirtyChange],
  );

  // Track active pointer resize listeners so they always clean up on unmount
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => {
    resizeCleanupRef.current?.();
  }, []);

  const outlineNodes = useMemo(
    () => buildStudioOutlineNodes(root.id, "0", allRows),
    [root.id, allRows],
  );

  const selectedNode =
    outlineNodes.find((n) => n.level > 1 && n.item.id === selectedItemId) ??
    outlineNodes.find((n) => n.level > 1) ?? outlineNodes[0];

  useEffect(() => {
    if (selectedNode.level > 1 && selectedNode.item.id !== selectedItemId) {
      onSelectItem(selectedNode.item.id);
    }
  }, [selectedNode.level, selectedNode.item.id, selectedItemId, onSelectItem]);

  const allOutlineText = useMemo(
    () =>
      outlineNodes
        .map((n) => `${n.level === 1 ? "ROOT" : n.serial}: ${n.item.agenda_title}`)
        .join("\n"),
    [outlineNodes],
  );

  // Enforce container-aware clamping so center Writing & AI column never drops below 380px on desktop
  const minCenterPx = 380;
  const minCenterPct =
    containerWidth >= 1024 ? Math.ceil((minCenterPx / Math.max(containerWidth, 1024)) * 100) : 34;
  const maxSideBudget = Math.max(28, 100 - minCenterPct);

  const clampSide = (side: "left" | "right", candidatePct: number): number => {
    const otherPct = side === "left" ? (rightOpen ? rightPct : 4) : (leftOpen ? leftPct : 4);
    const hardMin = side === "left" ? 15 : 24;
    const hardMax = side === "left" ? 32 : 48;
    const budgetMax = Math.max(hardMin, Math.min(hardMax, maxSideBudget - otherPct));
    return Math.max(hardMin, Math.min(budgetMax, Math.round(candidatePct)));
  };

  const startResize = (side: "left" | "right", e: React.PointerEvent | React.MouseEvent) => {
    e.preventDefault();
    resizeCleanupRef.current?.();
    const startX = e.clientX;
    const startVal = side === "left" ? leftPct : rightPct;
    const width = Math.max(containerWidth, 1024);

    const onMove = (ev: PointerEvent | MouseEvent) => {
      const deltaPct = ((ev.clientX - startX) / width) * 100;
      if (side === "left") {
        setLeftPct(clampSide("left", startVal + deltaPct));
      } else {
        setRightPct(clampSide("right", startVal - deltaPct));
      }
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", cleanup);
      if (resizeCleanupRef.current === cleanup) resizeCleanupRef.current = null;
    };
    resizeCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", cleanup);
  };

  const handleSeparatorKeyDown = (side: "left" | "right", e: React.KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const delta = e.key === "ArrowLeft" ? -2 : 2;
    if (side === "left") {
      setLeftPct((p) => clampSide("left", p + delta));
    } else {
      setRightPct((p) => clampSide("right", p - delta));
    }
  };

  const headerSaveLabel = saving ? copy.savingState : saveStatusText;

  return (
    <div
      ref={containerRef}
      data-testid="agenda-three-column-builder"
      style={{
        display: "flex",
        flexDirection: "column",
        flex: 1,
        height: "100%",
        minHeight: 0,
        width: "100%",
        backgroundColor: "var(--color-background)",
      }}
    >
      {/* ── V2.0 Single Non-Wrapping Builder Header (NO panel/focus/fullscreen/back/discard icons) ── */}
      <header
        data-testid="agenda-builder-header"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          padding: isCompactHeader ? "8px 10px" : "8px 16px",
          backgroundColor: "var(--color-surface)",
          borderBottom: "1px solid var(--color-border)",
          flexShrink: 0,
          flexWrap: "nowrap",
          minHeight: 48,
          overflow: "hidden",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: isCompactHeader ? 6 : 10,
            minWidth: 0,
            flex: "1 1 auto",
            overflow: "hidden",
          }}
        >
          <h1
            data-testid="builder-header-title"
            style={{
              margin: 0,
              padding: "2px 4px",
              fontSize: isCompactHeader ? "0.82rem" : "0.88rem",
              fontWeight: 700,
              color: "var(--color-text-primary)",
              minWidth: 0,
              flex: "0 1 auto",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
            title={root.agenda_title || "Untitled Agenda"}
          >
            {root.agenda_title || "Untitled Agenda"}
          </h1>
          <span
            style={{
              fontSize: "0.72rem",
              fontWeight: 700,
              fontVariantNumeric: "tabular-nums",
              color: "var(--color-text-secondary)",
              padding: "2px 6px",
              borderRadius: 4,
              backgroundColor: "var(--color-surface-secondary)",
              flexShrink: 0,
            }}
          >
            v{studioMeta.business_version}
          </span>
          {!isCompactHeader && (
            <span style={{ flexShrink: 0 }}>
              <StatusBadge value={root.approval_status ?? "Draft"} />
            </span>
          )}
          <span
            data-testid="builder-save-status"
            style={{
              fontSize: "0.73rem",
              color:
                headerSaveLabel === copy.saveFailedState
                  ? "var(--color-error)"
                  : headerSaveLabel === copy.unsavedChanges
                    ? "var(--color-warning)"
                    : "var(--color-text-muted)",
              fontWeight: headerSaveLabel === copy.unsavedChanges || headerSaveLabel === copy.saveFailedState ? 600 : 400,
              fontVariantNumeric: "tabular-nums",
              whiteSpace: "nowrap",
              flexShrink: 0,
            }}
          >
            {headerSaveLabel}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: isCompactHeader ? 4 : 8, flexShrink: 0 }}>
          <button
            type="button"
            onClick={onBackToSetup}
            disabled={saving}
            style={{ border: "1px solid var(--color-border)", borderRadius: 6, background: "var(--color-surface)", color: "var(--color-primary)", padding: "6px 8px", fontSize: "0.75rem", cursor: "pointer" }}
          >
            {locale === "bn" ? "প্রাপক সম্পাদনা" : "Edit recipients"}
          </button>
          <Button
            variant="secondary"
            size="sm"
            leadingIcon={isCompactHeader ? undefined : Save}
            onClick={onSaveDraft}
            disabled={saving}
            aria-label={copy.saveDraft}
          >
            {copy.saveDraft}
          </Button>

          <Button
            variant="primary"
            size="sm"
            trailingIcon={ArrowRight}
            onClick={onGoToTemplates}
            disabled={saving}
            aria-label={copy.saveAndProceed}
          >
            {isCompactHeader ? copy.saveAndProceedShort : copy.saveAndProceed}
          </Button>

          <button
            type="button"
            className="app-modal-close"
            onClick={onBackToRegister}
            aria-label={locale === "bn" ? "বন্ধ করুন" : "Close modal"}
            title={locale === "bn" ? "তালিকায় ফিরুন" : "Close modal"}
            style={{ flexShrink: 0 }}
          >
            <X size={16} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
      </header>

      {errorMessage && (
        <div
          role="alert"
          data-testid="agenda-builder-error"
          style={{
            padding: "8px 16px",
            borderBottom: "1px solid var(--color-error)",
            backgroundColor: "var(--color-error-alpha-8)",
            color: "var(--color-error)",
            fontSize: "0.875rem",
            flexShrink: 0,
          }}
        >
          {errorMessage}
        </div>
      )}

      {/* ── Mobile / Tablet View Switcher (<1024px): Outline | Writing & AI | Preview ── */}
      {isMobile && (
        <div
          role="tablist"
          aria-label="Builder panels"
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr 1fr",
            backgroundColor: "var(--color-surface)",
            borderBottom: "1px solid var(--color-border)",
            flexShrink: 0,
          }}
        >
          {(
            [
              ["outline", copy.tabOutline],
              ["compose", copy.tabWritingAi],
              ["preview", copy.tabPreview],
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
                backgroundColor: "transparent",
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

      {/* ── V2.0 B02 Three-Column Body: LEFT Outline | CENTER Writing & AI | RIGHT Live Preview ── */}
      <div style={{ flex: 1, display: "flex", minHeight: 0, overflow: "hidden" }}>
        {/* LEFT COLUMN: Outline (with local collapse rail on desktop) */}
        {!isMobile && !leftOpen && (
          <div
            data-testid="outline-collapsed-rail"
            style={{
              width: 40,
              flexShrink: 0,
              backgroundColor: "var(--color-surface)",
              borderRight: "1px solid var(--color-border)",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              paddingTop: 8,
            }}
          >
            <button
              type="button"
              aria-label={copy.expandOutline}
              title={copy.expandOutline}
              onClick={() => setLeftOpen(true)}
              style={railBtnStyle}
            >
              <PanelLeftOpen size={15} aria-hidden="true" />
            </button>
          </div>
        )}

        {(!isMobile ? leftOpen : mobilePane === "outline") && (
          <aside
            data-testid="builder-column-outline"
            style={{
              width: isMobile ? "100%" : `${leftPct}%`,
              minWidth: isMobile ? undefined : 210,
              flexShrink: 0,
              backgroundColor: "var(--color-surface)",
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
              onCollapsePanel={!isMobile ? () => setLeftOpen(false) : undefined}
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

        {!isMobile && leftOpen && (
          <div
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
            aria-label={copy.resizeOutline}
            aria-valuenow={leftPct}
            aria-valuemin={15}
            aria-valuemax={32}
            onPointerDown={(e) => startResize("left", e)}
            onKeyDown={(e) => handleSeparatorKeyDown("left", e)}
            style={dividerStyle}
          />
        )}

        {/* CENTER COLUMN: Context + Single Unified Rich-Text & Ask AI Composer */}
        {(!isMobile || mobilePane === "compose") && (
          <main
            data-testid="builder-column-composer"
            style={{
              flex: "1 1 0%",
              minWidth: isMobile ? 0 : minCenterPx,
              display: "flex",
              flexDirection: "column",
              minHeight: 0,
              backgroundColor: "var(--color-surface)",
            }}
          >
            {selectedNode.level === 1 ? (
              <div style={{ padding: 24, color: "var(--color-text-secondary)" }}>
                <p>{locale === "bn" ? "এজেন্ডা তৈরি করতে প্রথম আইটেম যোগ করুন।" : "Add your first item to prepare the agenda."}</p>
                <Button variant="primary" size="sm" onClick={() => void onAddItem(root.id)} disabled={saving}>
                  {locale === "bn" ? "আইটেম যোগ করুন" : "Add item"}
                </Button>
              </div>
            ) : <AgendaComposerWorkspace
              agendaId={root.id}
              businessVersion={studioMeta.business_version}
              selectedItem={selectedNode.item}
              authoritativeRevision={getItemRevision?.(selectedNode.item.id) ?? null}
              selectedSerial={selectedNode.serial}
              isRootSelected={false}
              editable={selectedNode.editable}
              locale={locale}
              allOutlineText={allOutlineText}
              rootConfidentiality={root.confidentiality}
              fullAgendaAiEligible={outlineNodes.every((node) => isAiPermittedConfidentiality(node.item.confidentiality))}
              agendaContextFingerprint={JSON.stringify(outlineNodes.map(({ item, level }) => [
                item.id, level, item.agenda_title, item.description, item.purpose, item.confidentiality,
                item.proposed_decision, item.financial_impact,
              ]))}
              activeUsers={activeUsers}
              governanceBodyOptions={governanceBodyOptions}
              governanceBodies={governanceBodies}
              docLinks={docLinks}
              stagedAttachments={studioMeta.staged_attachments}
              documents={documents}
              versions={versions}
              saving={saving}
              docBusy={docBusy}
              backendCapabilities={backendCapabilities}
              validationFocus={validationFocus}
              composerScope={composerScope}
              composerManager={composerManager}
              aiTransport={aiTransport}
              onEditRecipients={onBackToSetup}
              onDirtyChange={onDirtyChange}
              onLiveDescriptionChange={handleLiveDescriptionChange}
              onMetaDirtyChange={handleMetaDirtyWithPreview}
              onSaveItemFields={onSaveItemFields}
              onSaveDescription={onSaveDescription}
              onUploadDocument={onUploadDocument}
              onToggleDocumentLink={onToggleDocumentLink}
              onUnlinkDocument={onUnlinkDocument}
              onPreviewDocument={onPreviewDocument}
              onUnlinkStagedAttachment={onUnlinkStagedAttachment}
              onPreviewStagedAttachment={onPreviewStagedAttachment}
            />}
          </main>
        )}

        {!isMobile && rightOpen && (
          <div
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
            aria-label={copy.resizePreview}
            aria-valuenow={rightPct}
            aria-valuemin={24}
            aria-valuemax={48}
            onPointerDown={(e) => startResize("right", e)}
            onKeyDown={(e) => handleSeparatorKeyDown("right", e)}
            style={dividerStyle}
          />
        )}

        {/* RIGHT COLUMN: Live Document Preview (with local collapse button & restore rail) */}
        {(!isMobile ? rightOpen : mobilePane === "preview") && (
          <aside
            data-testid="builder-column-preview"
            style={{
              width: isMobile ? "100%" : `${rightPct}%`,
              minWidth: isMobile ? undefined : 290,
              flexShrink: 0,
              borderLeft: isMobile ? "none" : "1px solid var(--color-border)",
              display: "flex",
              flexDirection: "column",
              minHeight: 0,
              backgroundColor: "var(--color-background)",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "6px 12px",
                borderBottom: "1px solid var(--color-border-subtle)",
                backgroundColor: "var(--color-surface)",
                fontSize: "0.74rem",
                color: "var(--color-text-secondary)",
                flexShrink: 0,
              }}
            >
              <span style={{ fontWeight: 600 }}>{copy.previewTitle}</span>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                <button
                  type="button"
                  aria-label={copy.zoomOutAria}
                  onClick={() => setZoom((z) => Math.max(0.75, +(z - 0.1).toFixed(2)))}
                  style={topIconBtnStyle}
                >
                  <ZoomOut size={13} />
                </button>
                <span style={{ fontVariantNumeric: "tabular-nums", minWidth: 36, textAlign: "center" }}>
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  aria-label={copy.zoomInAria}
                  onClick={() => setZoom((z) => Math.min(1.25, +(z + 0.1).toFixed(2)))}
                  style={topIconBtnStyle}
                >
                  <ZoomIn size={13} />
                </button>
                <button
                  type="button"
                  onClick={() => setZoom(1)}
                  style={{ border: "none", backgroundColor: "transparent", color: "var(--color-primary)", fontSize: "0.72rem", cursor: "pointer", fontWeight: 600 }}
                >
                  {copy.zoomFitLabel}
                </button>
                {!isMobile && (
                  <button
                    type="button"
                    aria-label={copy.collapsePreview}
                    title={copy.collapsePreview}
                    onClick={() => setRightOpen(false)}
                    style={topIconBtnStyle}
                  >
                    <PanelRightClose size={13} aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>

            <div style={{ flex: 1, overflowY: "auto", padding: isMobile ? "14px 10px" : "18px 18px" }}>
              <AgendaDocumentRenderer
                root={root}
                items={childItems}
                docLinks={docLinks}
                documents={documents}
                versions={versions}
                templateKey={studioMeta.template_key}
                studioMeta={studioMeta}
                locale={locale}
                selectedItemId={selectedNode.item.id}
                liveOverridesByItemId={mergedLiveOverrides}
                stagedAttachments={studioMeta.staged_attachments}
                onSelectItem={(id) => {
                  onSelectItem(id);
                  if (isMobile) setMobilePane("compose");
                }}
                resolveUserName={resolveUserName}
                zoom={zoom}
              />
            </div>
          </aside>
        )}

        {!isMobile && !rightOpen && (
          <div
            data-testid="preview-collapsed-rail"
            style={{
              width: 40,
              flexShrink: 0,
              backgroundColor: "var(--color-surface)",
              borderLeft: "1px solid var(--color-border)",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              paddingTop: 8,
            }}
          >
            <button
              type="button"
              aria-label={copy.expandPreview}
              title={copy.expandPreview}
              onClick={() => setRightOpen(true)}
              style={railBtnStyle}
            >
              <PanelRightOpen size={15} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

const dividerStyle: React.CSSProperties = {
  width: 6,
  cursor: "col-resize",
  backgroundColor: "transparent",
  flexShrink: 0,
  touchAction: "none",
};

const topIconBtnStyle: React.CSSProperties = {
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

const railBtnStyle: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  width: 28,
  height: 28,
  borderRadius: 6,
  border: "1px solid var(--color-border)",
  backgroundColor: "var(--color-surface)",
  color: "var(--color-text-secondary)",
  cursor: "pointer",
};
