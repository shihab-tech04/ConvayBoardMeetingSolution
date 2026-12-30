import React, { type ReactNode } from "react";

/** The common live-meeting dock control, usable without board-meeting data. */
export function MeetingDockButton({ children, label, active, danger, disabled, onClick, ariaLabel, pressed }: {
  children: ReactNode;
  label: string;
  active?: boolean;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
  ariaLabel?: string;
  pressed?: boolean;
}) {
  const bg = danger ? "rgba(239,68,68,0.18)" : active ? "rgba(96,165,250,0.16)" : "#1e293b";
  const color = danger ? "#f87171" : active ? "#93c5fd" : "#94a3b8";
  const border = danger ? "1px solid rgba(239,68,68,0.42)" : active ? "1px solid rgba(96,165,250,0.38)" : "1px solid transparent";
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      title={label}
      aria-label={ariaLabel}
      aria-pressed={pressed}
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: "0.28rem",
        padding: "0.45rem 0.65rem",
        borderRadius: "10px",
        background: bg,
        color,
        border,
        cursor: disabled ? "not-allowed" : "pointer",
        opacity: disabled ? 0.48 : 1,
        position: "relative",
        minWidth: 52,
        whiteSpace: "nowrap",
        transition: "background 0.15s, color 0.15s, border-color 0.15s",
      }}
    >
      {children}
      <span style={{ fontSize: "0.64rem", lineHeight: 1, fontWeight: active ? 600 : 500, whiteSpace: "nowrap" }}>{label}</span>
    </button>
  );
}
