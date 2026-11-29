import React from "react";
import { createRoot } from "react-dom/client";
import App from "./app/App.tsx";
import "./styles/index.css";

const PROTOTYPE_CLEANUP_VERSION_KEY = "bms.prototype.cleanup.version";
const CURRENT_CLEANUP_VERSION = 1;

function removeBrokenPrototypeState() {
  try {
    const rawVersion = localStorage.getItem(PROTOTYPE_CLEANUP_VERSION_KEY);
    const version = rawVersion ? parseInt(rawVersion, 10) : 0;
    if (version >= CURRENT_CLEANUP_VERSION) return;

    const root = document.documentElement;

    // Remove stale classes previously added by the document-only prototype.
    root.classList.remove("dark", "light");

    // Remove only generic prototype theme variables that may remain inline
    // after hot reload. Do not remove the Board Meeting Solution --color-* tokens.
    [
      "--background",
      "--foreground",
      "--card",
      "--card-foreground",
      "--popover",
      "--popover-foreground",
      "--primary",
      "--primary-foreground",
      "--secondary",
      "--secondary-foreground",
      "--muted",
      "--muted-foreground",
      "--accent",
      "--accent-foreground",
      "--destructive",
      "--border",
      "--input",
      "--ring",
      "--sidebar",
      "--sidebar-foreground",
      "--sidebar-primary",
      "--sidebar-primary-foreground",
      "--sidebar-accent",
      "--sidebar-accent-foreground",
      "--sidebar-border",
      "--sidebar-ring",
    ].forEach((property) => root.style.removeProperty(property));

    // Remove only storage created by the temporary prototype.
    // Preserve all canonical bms.*, gov_ui_*, nbr.*, document content,
    // versions, relationships, settings, authentication, and user data.
    const prototypePrefixes = [
      "bms_reg_",
      "bms_doc_reg_",
      "bms_doc_content_",
    ];

    const prototypeExactKeys = new Set([
      "sidebar_state",
      "next-themes",
      "theme",
    ]);

    for (let index = localStorage.length - 1; index >= 0; index -= 1) {
      const key = localStorage.key(index);
      if (!key) continue;

      const isPrototypeKey =
        prototypePrefixes.some((prefix) => key.startsWith(prefix)) ||
        prototypeExactKeys.has(key);

      if (isPrototypeKey) {
        localStorage.removeItem(key);
      }
    }

    // Remove the old document-prototype hash route.
    if (
      window.location.hash === "#library" ||
      window.location.hash.startsWith("#workspace/")
    ) {
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${window.location.search}`,
      );
    }

    localStorage.setItem(PROTOTYPE_CLEANUP_VERSION_KEY, String(CURRENT_CLEANUP_VERSION));
  } catch {
    // Fail safe if storage is unavailable or restricted
  }
}

removeBrokenPrototypeState();

const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error("Application root element was not found.");
}

createRoot(rootElement).render(<App />);
