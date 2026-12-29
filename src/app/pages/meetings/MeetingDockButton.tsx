import React, { type ReactNode } from "react";

/** The common live-meeting dock control, usable without board-meeting data. */
export function MeetingDockButton({ children, label, active, danger, onClick, ariaLabel, pressed }: {
  children: ReactNode;
  label: string;
  active?: boolean;
  danger?: boolean;
  onClick: () => void;
  ariaLabel?: string;
  pressed?: boolean;
}) {
  const bg = danger ? "rgba(239,68,68,0.18)" : active ? "rgba(96,165,250,0.14)" : "#1e293b";
  const color = danger ? "#f87171" : active ? "#93c5fd" : "#64748b";
  const border = danger ? "1px solid rgba(239,68,68,0.38)" : active ? "1px solid rgba(96,165,250,0.32)" : "1px solid transparent";
  return (
    <button type="button" onClick={onClick} title={label} aria-label={ariaLabel} aria-pressed={pressed} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "0.25rem", padding: "0.45rem 0.65rem", borderRadius: "10px", background: bg, color, border, cursor: "pointer", position: "relative", minWidth: 48, transition: "background 0.15s, color 0.15s, border-color 0.15s" }}>
      {children}
      <span style={{ fontSize: "0.6rem", lineHeight: 1, fontWeight: 500 }}>{label}</span>
    </button>
  );
}
