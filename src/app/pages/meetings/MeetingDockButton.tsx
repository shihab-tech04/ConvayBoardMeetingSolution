import React, { type ReactNode } from "react";

/** The common live-meeting dock control, visually identical across Regular, Quick Host, and Quick Guest. */
export function MeetingDockButton({
  children,
  label,
  active,
  danger,
  disabled,
  onClick,
  ariaLabel,
  pressed,
}: {
  children: ReactNode;
  label: string;
  active?: boolean;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
  ariaLabel?: string;
  pressed?: boolean;
}) {
  const classes = [
    "convay-dock-btn",
    danger ? "is-danger" : active ? "is-active" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      title={label}
      aria-label={ariaLabel}
      aria-pressed={pressed}
      className={classes}
    >
      {children}
      <span className="convay-dock-btn__label">{label}</span>
    </button>
  );
}
