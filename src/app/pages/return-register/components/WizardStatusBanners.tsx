import React from "react";
import { AlertTriangle, Eye, RefreshCw } from "lucide-react";

export interface WizardStatusBannersProps {
  isPreview: boolean;
  previewStats: {
    fieldCount: number;
    conditionalCount: number;
    readinessBlocker: string | null;
  };
  showConditionalInPreview: boolean;
  onShowConditionalChange: (checked: boolean) => void;
  previewLayoutMode: "step" | "all";
  onPreviewLayoutModeChange: (mode: "step" | "all") => void;
  crossTabActiveSubmit: boolean;
  activeIntentState: {
    status: string;
    ambiguous?: boolean;
    meetingId?: string;
    rejectionCode?: string;
    errorMessage?: string;
  } | null;
  isLockedUnresolved: boolean;
}

export function WizardStatusBanners({
  isPreview,
  previewStats,
  showConditionalInPreview,
  onShowConditionalChange,
  previewLayoutMode,
  onPreviewLayoutModeChange,
  crossTabActiveSubmit,
  activeIntentState,
  isLockedUnresolved,
}: WizardStatusBannersProps) {
  return (
    <>
      {isPreview && (
        <div
          role="status"
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            marginBottom: 14,
            padding: "10px 14px",
            borderRadius: 10,
            background: "color-mix(in srgb, var(--primary) 8%, transparent)",
            border: "1px solid color-mix(in srgb, var(--primary) 25%, transparent)",
            fontSize: 12.5,
            color: "var(--foreground)",
          }}
        >
          <div style={{ display: "flex", alignItems: "flex-start", gap: 8, minWidth: 0, flex: "1 1 260px" }}>
            <Eye size={15} style={{ color: "var(--primary)", flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
            <div style={{ display: "grid", gap: 2 }}>
              <span>
                <strong>Preview Mode (Read-Only)</strong> — no meetings, drafts, or invitations are saved.
              </span>
              {previewStats.readinessBlocker && (
                <span style={{ fontSize: 11.5, color: "var(--color-warning)", fontWeight: 500 }}>
                  Pre-publish check: {previewStats.readinessBlocker}
                </span>
              )}
            </div>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
            {previewStats.conditionalCount > 0 && (
              <label
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  fontSize: 12,
                  color: "var(--foreground)",
                  cursor: "pointer",
                }}
              >
                <input
                  type="checkbox"
                  checked={showConditionalInPreview}
                  onChange={(e) => onShowConditionalChange(e.target.checked)}
                />
                Show conditional fields ({previewStats.conditionalCount})
              </label>
            )}
            <div className="seg-radio" role="group" aria-label="Preview layout mode">
              <button
                type="button"
                className={`seg-radio__btn${previewLayoutMode === "step" ? " seg-radio__btn--active" : ""}`}
                aria-pressed={previewLayoutMode === "step"}
                onClick={() => onPreviewLayoutModeChange("step")}
              >
                Step-by-Step
              </button>
              <button
                type="button"
                className={`seg-radio__btn${previewLayoutMode === "all" ? " seg-radio__btn--active" : ""}`}
                aria-pressed={previewLayoutMode === "all"}
                onClick={() => onPreviewLayoutModeChange("all")}
              >
                All Steps Layout
              </button>
            </div>
          </div>
        </div>
      )}

      {!isPreview && crossTabActiveSubmit && (
        <div
          role="status"
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: 8,
            marginBottom: 14,
            padding: "10px 14px",
            borderRadius: 10,
            background: "color-mix(in srgb, var(--primary) 8%, transparent)",
            border: "1px solid color-mix(in srgb, var(--primary) 30%, transparent)",
            fontSize: 12.5,
            color: "var(--foreground)",
          }}
        >
          <RefreshCw size={15} style={{ color: "var(--primary)", flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
          <span>
            <strong>Submission in progress in another tab</strong> — actions are paused here until it completes.
          </span>
        </div>
      )}

      {!isPreview && activeIntentState?.status === "rejected" && !activeIntentState.ambiguous && (
        <div
          role="alert"
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: 8,
            marginBottom: 14,
            padding: "10px 14px",
            borderRadius: 10,
            background: "color-mix(in srgb, var(--color-warning) 12%, transparent)",
            border: "1px solid color-mix(in srgb, var(--color-warning) 35%, transparent)",
            fontSize: 12.5,
            color: "var(--foreground)",
          }}
        >
          <AlertTriangle size={15} style={{ color: "var(--color-warning)", flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
          <span>
            <strong>Submission rejected before save</strong>
            {activeIntentState.rejectionCode ? ` (${activeIntentState.rejectionCode})` : ""}:{" "}
            {activeIntentState.errorMessage || "Update your entries and resubmit."}
          </span>
        </div>
      )}

      {!isPreview && !crossTabActiveSubmit && isLockedUnresolved && (
        <div
          role="alert"
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: 8,
            marginBottom: 14,
            padding: "10px 14px",
            borderRadius: 10,
            background: "color-mix(in srgb, var(--color-error) 10%, transparent)",
            border: "1px solid color-mix(in srgb, var(--color-error) 35%, transparent)",
            fontSize: 12.5,
            color: "var(--foreground)",
          }}
        >
          <AlertTriangle size={15} style={{ color: "var(--color-error)", flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
          <span>
            <strong>Unresolved submission pending recovery ({activeIntentState?.meetingId})</strong> —{" "}
            {activeIntentState?.errorMessage || "Previous submission status is uncertain."}{" "}
            Click Schedule Meeting to verify or replay safely without duplicates.
          </span>
        </div>
      )}
    </>
  );
}
