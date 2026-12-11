import { useEffect } from "react";

function isSafelyFocusable(el: HTMLElement | null): el is HTMLElement {
  if (!el || el === document.body || !el.isConnected) return false;
  if (el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true") return false;
  if (el.hidden || el.hasAttribute("inert")) return false;
  if (el.closest("[hidden], [inert], [aria-hidden='true']")) return false;
  return true;
}

function findSafeFallbackTarget(): HTMLElement | null {
  const panels = Array.from(document.querySelectorAll<HTMLElement>(".app-modal-panel"));
  if (panels.length > 0) {
    const topLayer = panels.filter((candidate) =>
      candidate.parentElement?.classList.contains("app-modal-backdrop--top")
    );
    const activePanel = topLayer.at(-1) ?? panels.at(-1) ?? null;
    if (activePanel) {
      const closeBtn = activePanel.querySelector<HTMLElement>(".app-modal-close");
      if (isSafelyFocusable(closeBtn)) return closeBtn;
      if (activePanel.isConnected) return activePanel;
    }
  }
  const main = document.querySelector<HTMLElement>("main");
  if (main && main.isConnected) return main;
  return null;
}

/**
 * When `active` transitions true → false, returns focus to whatever element
 * was focused when `active` first became true, falling back safely if that
 * element was unmounted, disabled, or hidden.
 */
export function useReturnFocus(active: boolean) {
  useEffect(() => {
    if (!active) return;
    // Capture the element that had focus when the overlay opened
    const previousElement = document.activeElement as HTMLElement | null;
    return () => {
      requestAnimationFrame(() => {
        const target = isSafelyFocusable(previousElement)
          ? previousElement
          : findSafeFallbackTarget();
        if (!target) return;
        try {
          if (target.tagName === "MAIN" && !target.hasAttribute("tabindex")) {
            target.setAttribute("tabindex", "-1");
          }
          target.focus({ preventScroll: true });
        } catch {
          /* ignore */
        }
      });
    };
  }, [active]);
}
