import React from "react";

/** Shared view selector used by regular and Quick Meeting stages. */
export function MeetingViewModeButton({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return <button type="button" aria-pressed={active} onClick={onClick} style={{ padding: "0.2rem 0.6rem", borderRadius: "4px", background: active ? "var(--color-primary)" : "none", color: active ? "var(--color-text-on-primary, #fff)" : "#64748b", border: "none", cursor: "pointer", fontSize: "0.72rem", fontWeight: active ? 600 : 400, textTransform: "capitalize" }}>{label}</button>;
}
