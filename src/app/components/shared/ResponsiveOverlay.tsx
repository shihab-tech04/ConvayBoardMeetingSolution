import React from "react";
import { useEffect, useId, useRef, ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { useUIState } from "../../hooks/useUI";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { useReturnFocus } from "../../hooks/useReturnFocus";

interface ResponsiveOverlayProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
  footer?: ReactNode;
  /** Desktop drawer width (default: 480px) */
  desktopWidth?: string;
  /** Mobile max height (default: 90vh) */
  mobileMaxHeight?: string;
  /** Show close button in header (default: true) */
  showCloseButton?: boolean;
  /** Additional CSS class for wrapper */
  className?: string;
  /** Close button aria label */
  closeLabel?: string;
  /** Prevent dismissal while a confirmed mutation is in flight. */
  closeDisabled?: boolean;
  /** Accessible dialog label when the visible title is omitted */
  ariaLabel?: string;
  /** ID of element that describes the dialog content (aria-describedby) */
  describedBy?: string;
}

export function ResponsiveOverlay({
  open,
  onClose,
  title,
  children,
  footer,
  desktopWidth = "480px",
  mobileMaxHeight = "90vh",
  showCloseButton = true,
  className = "",
  closeLabel = "Close",
  closeDisabled = false,
  ariaLabel,
  describedBy,
}: ResponsiveOverlayProps) {
  const { isDesktop } = useUIState();
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useFocusTrap(panelRef, open);
  useReturnFocus(open);

  // Body scroll lock
  useEffect(() => {
    if (!open) return;
    const originalOverflow = document.body.style.overflow;
    const originalPaddingRight = document.body.style.paddingRight;
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;
    document.body.style.overflow = "hidden";
    if (scrollbarWidth > 0) document.body.style.paddingRight = `${scrollbarWidth}px`;
    return () => {
      document.body.style.overflow = originalOverflow;
      document.body.style.paddingRight = originalPaddingRight;
    };
  }, [open]);

  // Keep keyboard focus inside the dialog even when the close button is hidden.
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      (closeButtonRef.current ?? panelRef.current)?.focus();
    }, 50);
    return () => clearTimeout(timer);
  }, [open]);

  // Escape key handler
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (!closeDisabled) onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose, closeDisabled]);

  if (!open) return null;

  const content = (
    <>
      {/* Backdrop */}
      <div
        className="responsive-overlay__backdrop"
        onClick={closeDisabled ? undefined : onClose}
        aria-hidden="true"
      />

      {/* Overlay Panel */}
      <div
        ref={panelRef}
        className={`responsive-overlay ${className}`}
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-label={title ? undefined : ariaLabel ?? "Details panel"}
        aria-describedby={describedBy}
        style={{
          "--overlay-desktop-width": desktopWidth,
          "--overlay-mobile-max-height": mobileMaxHeight,
        } as React.CSSProperties}
      >
        {/* Header */}
        {(title || showCloseButton) && (
          <div className="responsive-overlay__header">
            {title && (
              <h2 id={titleId} className="responsive-overlay__title">
                {title}
              </h2>
            )}
            {showCloseButton && (
              <button
                ref={closeButtonRef}
                onClick={onClose}
                disabled={closeDisabled}
                className="responsive-overlay__close"
                aria-label={closeLabel}
                type="button"
              >
                <X size={16} strokeWidth={2} aria-hidden="true" />
              </button>
            )}
          </div>
        )}

        {/* Body */}
        <div className="responsive-overlay__body">
          {children}
        </div>

        {/* Footer */}
        {footer && (
          <div className="responsive-overlay__footer">
            {footer}
          </div>
        )}
      </div>
    </>
  );

  return typeof document !== "undefined" ? createPortal(content, document.body) : null;
}
