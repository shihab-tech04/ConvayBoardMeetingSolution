import { useEffect, type RefObject } from "react";

const FOCUSABLE_SELECTORS = [
  "a[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

function isElementVisibleForFocus(el: HTMLElement): boolean {
  if (el.hidden || el.hasAttribute("inert")) return false;
  if (el.closest("[aria-hidden='true'], [hidden], [inert]")) return false;
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
  }
  return true;
}

function isTopMostModalContainer(container: HTMLElement): boolean {
  if (!container.classList.contains("app-modal-panel")) return true;
  const panels = Array.from(document.querySelectorAll<HTMLElement>(".app-modal-panel"));
  if (panels.length <= 1) return true;
  const topLayer = panels.filter((candidate) =>
    candidate.parentElement?.classList.contains("app-modal-backdrop--top")
  );
  return container === (topLayer.at(-1) ?? panels.at(-1));
}

/**
 * Traps keyboard focus inside `containerRef` while `active` is true.
 * Tab cycles forward through visible focusable descendants; Shift+Tab cycles backward.
 * In nested AppModal stacks, only the topmost modal handles Tab trapping.
 */
export function useFocusTrap(containerRef: RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    if (!active) return;
    const container = containerRef.current;
    if (!container) return;

    const getFocusable = (): HTMLElement[] =>
      Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTORS)).filter(
        isElementVisibleForFocus
      );

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      if (!isTopMostModalContainer(container)) return;

      const focusable = getFocusable();
      if (focusable.length === 0) {
        e.preventDefault();
        container.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      if (e.shiftKey) {
        if (document.activeElement === first || !container.contains(document.activeElement)) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (document.activeElement === last || !container.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    container.addEventListener("keydown", handleKeyDown);
    return () => container.removeEventListener("keydown", handleKeyDown);
  }, [active, containerRef]);
}
