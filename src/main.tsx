import { createRoot } from "react-dom/client";
import App from "./app/App.tsx";
import "./styles/index.css";

function removeBrokenPrototypeState() {
  const root = document.documentElement;
  root.classList.remove("dark", "light");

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
}

removeBrokenPrototypeState();

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Application root element was not found.");
}

createRoot(rootElement).render(<App />);
