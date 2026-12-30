import React, { useEffect, useState, type ReactNode } from "react";
import {
  ArrowLeft, ChevronRight, MoreHorizontal, PanelRightClose, PanelRightOpen,
  Vote, X,
} from "lucide-react";
import "../../../styles/live-meeting-responsive.css";

export interface UniversalLiveTab {
  id: string;
  label: string;
  icon: ReactNode;
  badge?: number;
  highlight?: boolean;
}

export interface UniversalViewOption {
  id: string;
  label: string;
  icon?: ReactNode;
  hidden?: boolean;
}

export interface UniversalLiveMeetingShellProps {
  /** Root data attribute for testing and mode identification */
  mode: "regular" | "quick-host" | "quick-guest";
  title: string;
  subtitle?: string;
  /** Compact status badge shown on desktop & mobile */
  statusLabel?: string;
  statusColor?: string;
  /** Live elapsed timer (HH:MM:SS or MM:SS) */
  timerText?: string;
  /** Compact quorum chip shown in header when relevant (regular meetings only) */
  quorumChip?: {
    label: string;
    met: boolean;
    configured?: boolean;
    onClick?: () => void;
  };
  /** Clickable open-vote alert chip (regular meetings only) */
  activeVoteAlert?: {
    label: string;
    onClick: () => void;
  };
  /** Back / exit button in top bar */
  onBack?: () => void;
  backAriaLabel?: string;
  /** Desktop top-bar right actions (lock, fullscreen, pause, break, adjourn, end, leave, etc.) */
  topBarActions?: ReactNode;
  /** Optional persistent alert banner below top bar (e.g. Quorum Loss warning) */
  alertBanner?: ReactNode;
  /** View switcher options (Speaker / Gallery / Present) */
  viewOptions?: UniversalViewOption[];
  activeView?: string;
  onViewChange?: (viewId: string) => void;
  /** Optional indicator in viewbar (e.g. "Sharing screen" pill) */
  viewBarIndicator?: ReactNode;
  /**
   * Stable media/video stage content.
   * Always rendered inside one fixed DOM path so LiveMeetingMedia never remounts
   * when toggling layouts, sidebars, or mobile sheets.
   */
  stageContent: ReactNode;
  /** Overlays positioned inside the stage container (e.g. floating reactions, toasts) */
  stageOverlays?: ReactNode;
  /** Desktop bottom dock controls (excluding Leave, or complete dock) */
  dockContent: ReactNode;
  /** Optional sticky Leave button rendered at right end of desktop dock */
  dockLeaveButton?: ReactNode;
  /**
   * Optional dedicated native-app mobile bottom bar (<768px).
   * If provided, renders a clean thumb-friendly native mobile bar instead of a scrolling desktop dock.
   */
  mobileDockContent?: ReactNode;
  /**
   * Optional mobile slide-up overflow sheet content (host lifecycle actions + extra tools).
   * Triggered by the mobile header overflow button or via controlled open state.
   */
  mobileOverflowContent?: ReactNode;
  mobileOverflowTitle?: string;
  mobileOverflowOpen?: boolean;
  onMobileOverflowOpenChange?: (open: boolean) => void;
  /** Right workspace panel (desktop) / slide-up native bottom sheet (mobile). Omit for Quick Guest. */
  panelTitle?: string;
  panelOpen?: boolean;
  onPanelOpenChange?: (open: boolean) => void;
  panelTabs?: UniversalLiveTab[];
  activeTab?: string;
  onTabChange?: (tabId: string) => void;
  /** Optional pinned context bar above panel body (e.g. current active agenda item) */
  panelContextBar?: ReactNode;
  panelContent?: ReactNode;
  /** Optional aria-label for the right workspace sidebar */
  panelAriaLabel?: string;
  /** Global modals/dialogs/toasts rendered at root level */
  overlays?: ReactNode;
  /** Optional ref for fullscreen container */
  rootRef?: React.RefObject<HTMLDivElement | null>;
}

export function UniversalLiveMeetingShell({
  mode,
  title,
  subtitle,
  statusLabel,
  statusColor = "#22c55e",
  timerText,
  quorumChip,
  activeVoteAlert,
  onBack,
  backAriaLabel = "Back",
  topBarActions,
  alertBanner,
  viewOptions,
  activeView,
  onViewChange,
  viewBarIndicator,
  stageContent,
  stageOverlays,
  dockContent,
  dockLeaveButton,
  mobileDockContent,
  mobileOverflowContent,
  mobileOverflowTitle = "Meeting Controls",
  mobileOverflowOpen: controlledOverflowOpen,
  onMobileOverflowOpenChange,
  panelTitle = "Board Workspace",
  panelOpen = false,
  onPanelOpenChange,
  panelTabs,
  activeTab,
  onTabChange,
  panelContextBar,
  panelContent,
  panelAriaLabel = "Meeting workspace panel",
  overlays,
  rootRef,
}: UniversalLiveMeetingShellProps) {
  const [internalOverflowOpen, setInternalOverflowOpen] = useState(false);
  const overflowOpen = controlledOverflowOpen ?? internalOverflowOpen;
  const setOverflowOpen = (next: boolean) => {
    if (onMobileOverflowOpenChange) onMobileOverflowOpenChange(next);
    else setInternalOverflowOpen(next);
  };

  const hasPanel = Boolean(panelContent && panelTabs && panelTabs.length > 0);
  const visibleViewOptions = (viewOptions ?? []).filter(v => !v.hidden);
  const activeTabMeta = panelTabs?.find(t => t.id === activeTab);

  // Close mobile sheets on Escape for clean keyboard navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (overflowOpen) setOverflowOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [overflowOpen]);

  return (
    <div
      ref={rootRef}
      className="convay-live-root"
      data-live-meeting-shell="universal"
      data-live-meeting-mode={mode}
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: "100dvh",
        background: "#08101e",
        color: "#f8fafc",
        overflow: "hidden",
      }}
    >
      {/* ─── Unified Top Bar (Clean Desktop + Compact Native Mobile Header) ─── */}
      <header
        className="convay-live-topbar"
        style={{
          height: 54,
          background: "#0f172a",
          borderBottom: "1px solid #1e293b",
          display: "flex",
          alignItems: "center",
          padding: "0 0.85rem",
          gap: "0.65rem",
          flexShrink: 0,
          zIndex: 12,
        }}
      >
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            aria-label={backAriaLabel}
            className="convay-live-back-btn"
            style={{
              background: "rgba(30,41,59,0.7)",
              border: "1px solid #26364d",
              borderRadius: 9,
              color: "#cbd5e1",
              cursor: "pointer",
              width: 34,
              height: 34,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <ArrowLeft size={16} />
          </button>
        )}

        <div className="convay-live-heading" style={{ flex: 1, minWidth: 0 }}>
          <p
            style={{
              margin: 0,
              fontSize: "0.88rem",
              fontWeight: 700,
              color: "#f8fafc",
              letterSpacing: "-0.01em",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {title}
          </p>
          {/* Desktop metadata subtitle */}
          {subtitle && (
            <p
              className="convay-live-subtitle-desktop"
              style={{
                margin: "0.05rem 0 0",
                fontSize: "0.68rem",
                color: "#94a3b8",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {subtitle}
            </p>
          )}
          {/* Compact native-mobile live status + timer subtitle */}
          <div className="convay-live-subtitle-mobile">
            {statusLabel && (
              <span style={{ display: "inline-flex", alignItems: "center", gap: "0.28rem", fontSize: "0.66rem", fontWeight: 700, color: statusColor }}>
                <span style={{ width: 6, height: 6, borderRadius: "50%", background: statusColor }} />
                {statusLabel}
              </span>
            )}
            {timerText && (
              <span style={{ fontSize: "0.66rem", color: "#94a3b8", fontVariantNumeric: "tabular-nums" }}>
                {statusLabel ? "· " : ""}{timerText}
              </span>
            )}
            {!statusLabel && !timerText && subtitle && (
              <span style={{ fontSize: "0.66rem", color: "#94a3b8", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {subtitle}
              </span>
            )}
          </div>
        </div>

        {/* Desktop Status + Timer + Quorum + Vote Alert */}
        <div className="convay-live-topbar-meta">
          {statusLabel && (
            <span
              className="convay-live-status"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "0.35rem",
                fontSize: "0.7rem",
                fontWeight: 700,
                padding: "0.22rem 0.6rem",
                borderRadius: 9999,
                background: `${statusColor}20`,
                border: `1px solid ${statusColor}45`,
                color: statusColor,
                whiteSpace: "nowrap",
              }}
            >
              <span style={{ width: 6, height: 6, borderRadius: "50%", background: statusColor }} />
              {statusLabel}
            </span>
          )}

          {timerText && (
            <span
              style={{
                fontSize: "0.76rem",
                fontWeight: 600,
                color: "#cbd5e1",
                fontVariantNumeric: "tabular-nums",
                padding: "0.2rem 0.5rem",
                borderRadius: 7,
                background: "#162033",
                border: "1px solid #26364d",
                whiteSpace: "nowrap",
              }}
            >
              {timerText}
            </span>
          )}

          {quorumChip && (
            <button
              type="button"
              onClick={quorumChip.onClick}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "0.32rem",
                fontSize: "0.7rem",
                fontWeight: 700,
                padding: "0.24rem 0.6rem",
                borderRadius: 9999,
                border: `1px solid ${quorumChip.met ? "rgba(34,197,94,0.38)" : "rgba(245,158,11,0.42)"}`,
                background: quorumChip.met ? "rgba(34,197,94,0.14)" : "rgba(245,158,11,0.14)",
                color: quorumChip.met ? "#86efac" : "#fcd34d",
                cursor: quorumChip.onClick ? "pointer" : "default",
                whiteSpace: "nowrap",
              }}
            >
              <span style={{ width: 6, height: 6, borderRadius: "50%", background: quorumChip.met ? "#22c55e" : "#f59e0b" }} />
              {quorumChip.label}
            </button>
          )}

          {activeVoteAlert && (
            <button
              type="button"
              onClick={activeVoteAlert.onClick}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "0.35rem",
                fontSize: "0.72rem",
                fontWeight: 700,
                padding: "0.25rem 0.65rem",
                borderRadius: 9999,
                background: "#d97706",
                color: "#fff",
                border: "none",
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              <Vote size={13} />
              <span>{activeVoteAlert.label}</span>
            </button>
          )}
        </div>

        {/* Desktop Host / Session Actions */}
        {topBarActions && (
          <div className="convay-live-topbar-actions">
            {topBarActions}
          </div>
        )}

        {/* Mobile Compact Right Controls (Quorum dot + Host Overflow Sheet trigger) */}
        <div className="convay-live-mobile-header-actions">
          {quorumChip && (
            <button
              type="button"
              onClick={quorumChip.onClick}
              aria-label={quorumChip.label}
              title={quorumChip.label}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "0.25rem",
                minHeight: 32,
                padding: "0.2rem 0.5rem",
                borderRadius: 9999,
                border: `1px solid ${quorumChip.met ? "rgba(34,197,94,0.4)" : "rgba(245,158,11,0.45)"}`,
                background: quorumChip.met ? "rgba(34,197,94,0.16)" : "rgba(245,158,11,0.16)",
                color: quorumChip.met ? "#86efac" : "#fcd34d",
                fontSize: "0.64rem",
                fontWeight: 700,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              <span style={{ width: 6, height: 6, borderRadius: "50%", background: quorumChip.met ? "#22c55e" : "#f59e0b" }} />
              <span>{quorumChip.met ? "Quorum" : "No Quorum"}</span>
            </button>
          )}
          {mobileOverflowContent && (
            <button
              type="button"
              onClick={() => setOverflowOpen(true)}
              aria-label={mobileOverflowTitle}
              style={{
                width: 36,
                height: 36,
                borderRadius: 10,
                border: "1px solid #26364d",
                background: "#162033",
                color: "#f1f5f9",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
                flexShrink: 0,
              }}
            >
              <MoreHorizontal size={18} />
            </button>
          )}
        </div>
      </header>

      {/* ─── Optional Persistent Alert Banner (e.g. Quorum Not Met) ─── */}
      {alertBanner && <div className="convay-live-alert-slot">{alertBanner}</div>}

      {/* ─── Main Body (Stage Column + Desktop Sidebar / Mobile Bottom Sheet) ─── */}
      <div className="convay-live-main" style={{ flex: 1, display: "flex", overflow: "hidden", position: "relative" }}>
        <div className="convay-live-stage-column" style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", position: "relative" }}>
          {/* View Mode Bar (Desktop bar + Clean Mobile Segmented Pill) */}
          {(visibleViewOptions.length > 0 || viewBarIndicator || hasPanel) && (
            <div
              className="convay-live-viewbar"
              style={{
                height: 40,
                background: "#0b1322",
                borderBottom: "1px solid #1e293b",
                display: "flex",
                alignItems: "center",
                padding: "0 0.85rem",
                gap: "0.35rem",
                flexShrink: 0,
              }}
            >
              {visibleViewOptions.length > 0 && (
                <div
                  className="convay-live-view-segmented"
                  role="tablist"
                  aria-label="Meeting layout"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "0.2rem",
                    background: "#111b2e",
                    border: "1px solid #1e293b",
                    borderRadius: 8,
                    padding: 3,
                  }}
                >
                  {visibleViewOptions.map(opt => {
                    const active = activeView === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => onViewChange?.(opt.id)}
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "0.3rem",
                          padding: "0.24rem 0.65rem",
                          borderRadius: 6,
                          border: "none",
                          cursor: "pointer",
                          fontSize: "0.73rem",
                          fontWeight: active ? 700 : 600,
                          background: active ? "var(--color-primary)" : "transparent",
                          color: active ? "var(--color-text-on-primary, #fff)" : "#94a3b8",
                          transition: "background 0.15s, color 0.15s",
                        }}
                      >
                        {opt.icon}
                        <span>{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {viewBarIndicator && <div style={{ marginLeft: "0.35rem" }}>{viewBarIndicator}</div>}

              {hasPanel && onPanelOpenChange && (
                <button
                  type="button"
                  className="convay-live-board-trigger"
                  onClick={() => onPanelOpenChange(!panelOpen)}
                  aria-label={panelOpen ? "Hide workspace panel" : "Show workspace panel"}
                  style={{
                    marginLeft: "auto",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "0.35rem",
                    padding: "0.25rem 0.6rem",
                    borderRadius: 7,
                    background: panelOpen ? "rgba(59,130,246,0.14)" : "#111b2e",
                    border: `1px solid ${panelOpen ? "rgba(59,130,246,0.35)" : "#26364d"}`,
                    color: panelOpen ? "#93c5fd" : "#cbd5e1",
                    cursor: "pointer",
                    fontSize: "0.72rem",
                    fontWeight: 600,
                  }}
                >
                  {panelOpen ? <PanelRightClose size={14} /> : <PanelRightOpen size={14} />}
                  <span>{panelOpen ? "Hide Panel" : panelTitle}</span>
                </button>
              )}
            </div>
          )}

          {/* Mobile Floating Active Vote Alert Pill (Tappable directly on stage) */}
          {activeVoteAlert && (
            <button
              type="button"
              className="convay-mobile-vote-banner"
              onClick={activeVoteAlert.onClick}
            >
              <Vote size={15} />
              <span style={{ flex: 1, textAlign: "left", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {activeVoteAlert.label}
              </span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: "0.15rem", fontSize: "0.7rem", opacity: 0.9 }}>
                Vote <ChevronRight size={14} />
              </span>
            </button>
          )}

          {/* ONE STABLE STAGE SLOT — LiveMeetingMedia never remounts */}
          <div
            className="convay-live-stage"
            style={{
              flex: 1,
              padding: "0.85rem",
              overflow: "hidden",
              display: "flex",
              flexDirection: "column",
              gap: "0.65rem",
              position: "relative",
            }}
          >
            {stageContent}
            {stageOverlays}
          </div>

          {/* Desktop Bottom Control Dock */}
          <div
            className={`convay-live-dock${mobileDockContent ? " convay-live-dock--desktop-only" : ""}`}
            role="toolbar"
            aria-label="Meeting controls"
            style={{
              height: 68,
              background: "#0f172a",
              borderTop: "1px solid #1e293b",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: "0.45rem",
              padding: "0 1rem",
              flexShrink: 0,
            }}
          >
            {dockContent}
          </div>
          {dockLeaveButton && (
            <div className={mobileDockContent ? "convay-live-leave-desktop-only" : undefined}>
              {dockLeaveButton}
            </div>
          )}

          {/* Native-App Mobile Bottom Bar (<768px) */}
          {mobileDockContent && (
            <nav
              className="convay-mobile-dock"
              aria-label="Mobile meeting controls"
            >
              {mobileDockContent}
            </nav>
          )}
        </div>

        {/* ─── Right Workspace Panel (Desktop) / Native Bottom Sheet Drawer (Mobile) ─── */}
        {hasPanel && panelOpen && (
          <>
            {/* Mobile Sheet Dimmed Backdrop */}
            <div
              className="convay-mobile-sheet-backdrop"
              onClick={() => onPanelOpenChange?.(false)}
              aria-hidden="true"
            />
            <aside
              className="convay-live-sidebar"
              aria-label={panelAriaLabel}
              style={{
                width: 396,
                background: "#0f172a",
                borderLeft: "1px solid #1e293b",
                display: "flex",
                flexDirection: "column",
                flexShrink: 0,
                overflow: "hidden",
              }}
            >
              {/* Mobile Native Bottom-Sheet Handle & Header */}
              <div className="convay-live-mobile-sidebar-header">
                <div className="convay-mobile-sheet-handle" aria-hidden="true" />
                <div className="convay-mobile-sheet-titlebar">
                  <div style={{ minWidth: 0 }}>
                    <p style={{ margin: 0, fontSize: "0.92rem", fontWeight: 700, color: "#f8fafc", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {activeTabMeta?.label || panelTitle}
                    </p>
                    <p style={{ margin: "0.05rem 0 0", fontSize: "0.68rem", color: "#94a3b8", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {title}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label="Close panel"
                    onClick={() => onPanelOpenChange?.(false)}
                  >
                    <X size={18} />
                  </button>
                </div>
              </div>

              {/* Scrollable Single-Line Tab Bar with Icons + Badges */}
              <div
                className="convay-live-sidebar-tabs"
                role="tablist"
                aria-label="Workspace sections"
                style={{
                  display: "flex",
                  alignItems: "stretch",
                  borderBottom: "1px solid #1e293b",
                  background: "#0b1322",
                  flexShrink: 0,
                  overflowX: "auto",
                  scrollbarWidth: "none",
                }}
              >
                {panelTabs!.map(tab => {
                  const isActive = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => onTabChange?.(tab.id)}
                      className={isActive ? "is-active" : undefined}
                      style={{
                        position: "relative",
                        flex: "1 0 auto",
                        minWidth: 48,
                        padding: "0.52rem 0.28rem",
                        background: isActive ? "rgba(59,130,246,0.12)" : "transparent",
                        border: "none",
                        borderBottom: `2px solid ${isActive ? "var(--color-primary)" : "transparent"}`,
                        color: isActive ? "#f8fafc" : tab.highlight ? "#fbbf24" : "#94a3b8",
                        cursor: "pointer",
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: "0.2rem",
                        fontSize: "0.62rem",
                        fontWeight: isActive ? 700 : 600,
                        whiteSpace: "nowrap",
                        transition: "color 0.15s, background 0.15s",
                      }}
                    >
                      <span style={{ position: "relative", display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
                        {tab.icon}
                        {tab.badge !== undefined && tab.badge > 0 && (
                          <span
                            style={{
                              position: "absolute",
                              top: -5,
                              right: -9,
                              minWidth: 15,
                              height: 15,
                              padding: "0 4px",
                              borderRadius: 9999,
                              background: isActive ? "rgba(255,255,255,0.24)" : tab.highlight ? "#f59e0b" : "var(--color-primary)",
                              color: isActive ? "#ffffff" : tab.highlight ? "#0f172a" : "#fff",
                              fontSize: "0.56rem",
                              fontWeight: 800,
                              fontVariantNumeric: "tabular-nums",
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            {tab.badge > 99 ? "99+" : tab.badge}
                          </span>
                        )}
                      </span>
                      <span>{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Optional Pinned Active Agenda Context Strip */}
              {panelContextBar && (
                <div
                  style={{
                    flexShrink: 0,
                    padding: "0.45rem 0.85rem",
                    background: "#0c1526",
                    borderBottom: "1px solid #1e293b",
                  }}
                >
                  {panelContextBar}
                </div>
              )}

              {/* Scrollable Panel Body */}
              <div
                className="convay-live-sidebar-body"
                style={{
                  flex: 1,
                  minHeight: 0,
                  overflowY: "auto",
                  padding: "0.85rem",
                  display: "flex",
                  flexDirection: "column",
                }}
              >
                {panelContent}
              </div>
            </aside>
          </>
        )}
      </div>

      {/* ─── Native-App Mobile Overflow / Host Action Sheet (<768px) ─── */}
      {mobileOverflowContent && overflowOpen && (
        <div className="convay-mobile-overflow-layer" role="dialog" aria-modal="true" aria-label={mobileOverflowTitle}>
          <div className="convay-mobile-sheet-backdrop" onClick={() => setOverflowOpen(false)} aria-hidden="true" />
          <div className="convay-mobile-overflow-sheet">
            <div className="convay-mobile-sheet-handle" aria-hidden="true" />
            <div className="convay-mobile-sheet-titlebar" style={{ padding: "0.2rem 1rem 0.7rem", borderBottom: "1px solid #1e293b" }}>
              <span style={{ fontSize: "0.94rem", fontWeight: 700, color: "#f8fafc" }}>{mobileOverflowTitle}</span>
              <button
                type="button"
                aria-label="Close controls"
                onClick={() => setOverflowOpen(false)}
                style={{
                  width: 34, height: 34, borderRadius: 9999,
                  background: "#1e293b", border: "1px solid #334155",
                  color: "#e2e8f0", display: "inline-flex", alignItems: "center", justifyContent: "center", cursor: "pointer",
                }}
              >
                <X size={16} />
              </button>
            </div>
            <div style={{ padding: "0.9rem 1rem", overflowY: "auto", display: "flex", flexDirection: "column", gap: "0.85rem" }}>
              {mobileOverflowContent}
            </div>
          </div>
        </div>
      )}

      {/* Global Modals, Toasts, Confirm Dialogs */}
      {overlays}
    </div>
  );
}
