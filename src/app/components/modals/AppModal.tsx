import React from "react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, Check, ChevronRight } from "lucide-react";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { useReturnFocus } from "../../hooks/useReturnFocus";
import { SecondaryButton } from "../buttons/SecondaryButton";
import { DangerButton } from "../buttons/DangerButton";

export interface AppModalProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  /** Footer slot — render your action buttons here */
  footer?: React.ReactNode;
  /** Width preset (ignored when fullPage is true) */
  size?: "sm" | "md" | "lg" | "xl";
  /** Icon shown in the header beside the title */
  icon?: React.ReactNode;
  /** ID of element that describes the dialog content (aria-describedby) */
  describedBy?: string;
  /** "top" raises z-index above drawers (use for modals opened from inside a drawer) */
  layer?: "default" | "top";
  /** Full-viewport mode — sticky header, scrollable body, sticky footer */
  fullPage?: boolean;
  /** Warn before close if the form has unsaved changes */
  hasUnsavedChanges?: boolean;
  /** Step labels for multi-step wizard. When provided, renders a stepper below the header. */
  steps?: string[];
  /** Current active step index (0-based). */
  currentStep?: number;
  /** Called when the user clicks a completed step to jump back. */
  onStepClick?: (step: number) => void;
  /** Optional icon component for each step (same order as steps). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  stepIcons?: React.ElementType<any>[];
  /** Optional error flag per step — shows error indicator on that card. */
  stepErrors?: boolean[];
  /** Optional subtitle shown below the title in the header. */
  subtitle?: string;
  /** Short visible labels for each step (same order as steps). When provided, displayed in the card; full steps[] names are used as aria-labels. */
  stepShortLabels?: string[];
  /** Hide default modal header when child renders its own compact workspace header (keeps accessible sr-only title). */
  hideHeader?: boolean;
  /** Remove default body padding/scroll wrapper for custom multi-pane flex layouts. */
  flushBody?: boolean;
}

const SIZE_CLASS: Record<string, string> = {
  sm: "app-modal--sm",
  md: "app-modal--md",
  lg: "app-modal--lg",
  xl: "app-modal--xl",
};

/** Match the existing backdrop layer order; only the visible top AppModal handles Escape. */
function isTopAppModal(panel: HTMLDivElement | null): boolean {
  if (!panel) return false;
  const panels = Array.from(document.querySelectorAll<HTMLDivElement>(".app-modal-panel"));
  const topLayer = panels.filter((candidate) => candidate.parentElement?.classList.contains("app-modal-backdrop--top"));
  return panel === (topLayer.at(-1) ?? panels.at(-1));
}

let activeScrollLockCount = 0;
let savedBodyOverflow = "";
let savedBodyPaddingRight = "";

function acquireBodyScrollLock() {
  if (activeScrollLockCount === 0) {
    savedBodyOverflow = document.body.style.overflow;
    savedBodyPaddingRight = document.body.style.paddingRight;
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;
    document.body.style.overflow = "hidden";
    if (scrollbarWidth > 0) document.body.style.paddingRight = `${scrollbarWidth}px`;
  }
  activeScrollLockCount += 1;
}

function releaseBodyScrollLock() {
  if (activeScrollLockCount <= 0) return;
  activeScrollLockCount -= 1;
  if (activeScrollLockCount === 0) {
    document.body.style.overflow = savedBodyOverflow;
    document.body.style.paddingRight = savedBodyPaddingRight;
  }
}

export function AppModal({
  open,
  title,
  onClose,
  children,
  footer,
  size = "md",
  icon,
  describedBy,
  layer = "default",
  fullPage = false,
  hasUnsavedChanges = false,
  steps,
  currentStep = 0,
  onStepClick,
  subtitle,
  stepIcons,
  stepErrors,
  stepShortLabels,
  hideHeader = false,
  flushBody = false,
}: AppModalProps) {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const handleClose = () => {
    if (confirmDiscard) return;
    if (hasUnsavedChanges) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  useEffect(() => {
    if (!open || !hasUnsavedChanges) setConfirmDiscard(false);
  }, [open, hasUnsavedChanges]);

  useFocusTrap(panelRef, open);
  useReturnFocus(open);

  // Escape key
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || !isTopAppModal(panelRef.current)) return;
      e.preventDefault();
      handleClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, hasUnsavedChanges, confirmDiscard, onClose]);

  // Auto-focus close button (or panel when header is custom)
  useEffect(() => {
    if (open) {
      const t = setTimeout(() => {
        if (isTopAppModal(panelRef.current)) {
          (closeRef.current ?? panelRef.current)?.focus();
        }
      }, 60);
      return () => clearTimeout(t);
    }
  }, [open, hideHeader]);

  // Body scroll lock (ref-counted for nested/stacked modals)
  useEffect(() => {
    if (!open) return;
    acquireBodyScrollLock();
    return () => {
      releaseBodyScrollLock();
    };
  }, [open]);

  if (!open) return null;

  const panelClass = [
    "app-modal-panel",
    !fullPage ? "modal-enter" : "",
    fullPage ? "app-modal-panel--fullpage" : SIZE_CLASS[size],
  ].filter(Boolean).join(" ");

  const backdropClass = [
    "app-modal-backdrop",
    !fullPage ? "overlay-enter" : "",
    layer === "top" ? "app-modal-backdrop--top" : "",
    fullPage ? "app-modal-backdrop--fullpage" : "",
  ].filter(Boolean).join(" ");

  return createPortal(
    <div
      className={backdropClass}
      onClick={fullPage ? undefined : handleClose}
      role="presentation"
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={describedBy}
        tabIndex={-1}
        className={panelClass}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        {hideHeader ? (
          <h2 id={titleId} className="sr-only">{title}</h2>
        ) : (
          <div className="app-modal-header">
            <div className="app-modal-header__leading">
              {icon && <span className="app-modal-header__icon" aria-hidden="true">{icon}</span>}
              <div className="app-modal-header__title-group">
                <h2 id={titleId} className="app-modal-header__title">{title}</h2>
                {subtitle && <p className="app-modal-header__subtitle">{subtitle}</p>}
              </div>
            </div>
            <button
              ref={closeRef}
              onClick={handleClose}
              className="app-modal-close"
              type="button"
              aria-label="Close modal"
            >
              <X size={16} strokeWidth={2} aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Card-based stepper */}
        {steps && steps.length > 1 && (
          <nav className="wiz-stepper" aria-label="Form steps">
            {/* Mobile progress bar */}
            <div className="wiz-stepper__mobile" aria-hidden="true">
              <div className="wiz-stepper__mobile-info">
                {stepIcons?.[currentStep] && (() => { const MI = stepIcons[currentStep]; return <MI size={14} strokeWidth={2} />; })()}
                <span>Step {currentStep + 1} of {steps.length}</span>
                <span className="wiz-stepper__mobile-title">&middot; {stepShortLabels?.[currentStep] ?? steps[currentStep]}</span>
              </div>
              <div className="wiz-stepper__mobile-bar">
                <div className="wiz-stepper__mobile-fill" style={{ width: `${((currentStep + 1) / steps.length) * 100}%` }} />
              </div>
            </div>
            <ol className="wiz-stepper__rail">
              {steps.map((label, idx) => {
                const isCompleted = idx < currentStep;
                const isActive    = idx === currentStep;
                const isError     = !!(stepErrors?.[idx]);
                const isUpcoming  = idx > currentStep;
                const StepIcon    = stepIcons?.[idx];
                const isPrevDone  = idx > 0 && (idx - 1) < currentStep;
                const cardMod = isActive ? "wiz-stepper__card--active"
                  : isError     ? "wiz-stepper__card--error"
                  : isCompleted ? "wiz-stepper__card--completed"
                  : "wiz-stepper__card--upcoming";
                return (
                  <li key={idx} className="wiz-stepper__item">
                    {idx > 0 && (
                      <span
                        className={`wiz-stepper__conn${isPrevDone ? " wiz-stepper__conn--done" : ""}`}
                        aria-hidden="true"
                      >
                        <span className="wiz-stepper__conn-line" />
                        <ChevronRight size={10} strokeWidth={2.5} />
                        <span className="wiz-stepper__conn-line" />
                      </span>
                    )}
                    <button
                      type="button"
                      className={`wiz-stepper__card ${cardMod}`}
                      onClick={() => (isCompleted || isError) && onStepClick?.(idx)}
                      disabled={isUpcoming}
                      aria-current={isActive ? "step" : undefined}
                      aria-disabled={isUpcoming}
                      aria-label={label}
                    >
                      <span className="wiz-stepper__icon" aria-hidden="true">
                        {isCompleted && !isError
                          ? <Check size={13} strokeWidth={2.5} />
                          : StepIcon
                            ? <StepIcon size={13} strokeWidth={2} />
                            : <span className="wiz-stepper__num">{idx + 1}</span>
                        }
                      </span>
                      <span className="wiz-stepper__body">
                        <span className="wiz-stepper__step-num">Step {idx + 1}</span>
                        <span className="wiz-stepper__title">{stepShortLabels?.[idx] ?? label}</span>
                      </span>
                      {isError && <span className="wiz-stepper__error-dot" aria-label="Has errors" />}
                    </button>
                  </li>
                );
              })}
            </ol>
          </nav>
        )}

        {/* Body */}
        <div className={flushBody ? "app-modal-body app-modal-body--flush" : "app-modal-body"}>{children}</div>

        {/* Footer */}
        {footer && <div className="app-modal-footer">{footer}</div>}
      </div>
      {confirmDiscard && (
        <AppModal
          open
          title="Discard unsaved changes?"
          onClose={() => setConfirmDiscard(false)}
          size="sm"
          layer="top"
          footer={
            <>
              <SecondaryButton onClick={() => setConfirmDiscard(false)} size="md">
                Cancel
              </SecondaryButton>
              <DangerButton
                onClick={() => {
                  setConfirmDiscard(false);
                  onClose();
                }}
                size="md"
              >
                Discard Changes
              </DangerButton>
            </>
          }
        >
          <p className="app-modal-confirm__message">You have unsaved changes. Are you sure you want to close?</p>
        </AppModal>
      )}
    </div>,
    document.body
  );
}
