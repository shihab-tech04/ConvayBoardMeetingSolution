import React, { useEffect, useMemo, useRef, useState } from "react";
import { Check, Search, X } from "lucide-react";
import type { AgendaRecipient } from "./agendaStudioTypes";

export interface AgendaRecipientCandidate {
  id: string;
  name: string;
  email?: string;
  designation?: string;
  role?: string;
}

export interface AgendaRecipientPickerProps {
  id: string;
  label: string;
  required?: boolean;
  placeholder: string;
  selected: readonly AgendaRecipient[];
  excludedIds: ReadonlySet<string>;
  candidates: readonly AgendaRecipientCandidate[];
  kind: "to" | "cc";
  disabled?: boolean;
  error?: string;
  helperText?: string;
  onChange: (next: AgendaRecipient[]) => void;
}

export function SearchableRecipientMultiSelect({
  id,
  label,
  required,
  placeholder,
  selected,
  excludedIds,
  candidates,
  kind,
  disabled = false,
  error,
  helperText,
  onChange,
}: AgendaRecipientPickerProps) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(0);
  const wrapperRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: Event) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("focusin", handleOutside);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("focusin", handleOutside);
    };
  }, [open]);

  const selectedIds = useMemo(() => new Set(selected.map((r) => r.user_id)), [selected]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return candidates.filter((u) => {
      if (selectedIds.has(u.id)) return false;
      if (excludedIds.has(u.id)) return false;
      if (!q) return true;
      return (
        u.name.toLowerCase().includes(q) ||
        (u.email ?? "").toLowerCase().includes(q) ||
        (u.designation ?? "").toLowerCase().includes(q) ||
        (u.role ?? "").toLowerCase().includes(q)
      );
    });
  }, [candidates, excludedIds, query, selectedIds]);

  const addCandidate = (u: AgendaRecipientCandidate) => {
    if (disabled || selectedIds.has(u.id) || excludedIds.has(u.id)) return;
    onChange([
      ...selected,
      {
        user_id: u.id,
        name: u.name,
        email: u.email ?? "",
        designation: u.designation,
        role: u.role,
        kind,
      },
    ]);
    setQuery("");
    setHighlightIndex(0);
    setOpen(false);
  };

  const removeRecipient = (userId: string) => {
    if (disabled) return;
    onChange(selected.filter((r) => r.user_id !== userId));
  };

  return (
    <div ref={wrapperRef} className="studio-field" style={{ position: "relative" }}>
      <label
        htmlFor={id}
        className="studio-field__label"
        style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem" }}
      >
        <p style={{ margin: 0 }}>{label}</p>
        {required && <p style={{ margin: 0, color: "var(--color-error)" }}>*</p>}
      </label>

      <div
        className={[
          "studio-multi",
          open ? "studio-multi--open" : "",
          error ? "studio-multi--error" : "",
          disabled ? "studio-multi--disabled" : "",
        ]
          .filter(Boolean)
          .join(" ")}
        onClick={() => {
          if (!disabled) setOpen(true);
        }}
      >
        {selected.map((recipient) => (
          <div
            key={recipient.user_id}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "0.25rem",
              padding: "0.125rem 0.4375rem",
              borderRadius: "var(--radius-sm)",
              backgroundColor: "var(--color-surface-secondary)",
              border: "1px solid var(--color-border)",
              color: "var(--color-text-primary)",
              fontSize: "0.78rem",
              fontWeight: 500,
              lineHeight: 1.35,
            }}
          >
            <p style={{ margin: 0 }}>{recipient.name}</p>
            {!disabled && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  removeRecipient(recipient.user_id);
                }}
                aria-label={`Remove ${recipient.name}`}
                style={{
                  border: "none",
                  backgroundColor: "transparent",
                  color: "var(--color-text-secondary)",
                  cursor: "pointer",
                  padding: "0.0625rem",
                  display: "inline-flex",
                  alignItems: "center",
                }}
              >
                <X size={12} />
              </button>
            )}
          </div>
        ))}
        <div style={{ display: "flex", alignItems: "center", gap: "0.375rem", flex: 1, minWidth: "9.375rem" }}>
          <Search size={14} style={{ color: "var(--color-text-secondary)", flexShrink: 0 }} aria-hidden="true" />
          <input
            id={id}
            type="text"
            role="combobox"
            disabled={disabled}
            aria-expanded={open}
            aria-autocomplete="list"
            value={query}
            onFocus={() => {
              if (!disabled) setOpen(true);
            }}
            onChange={(e) => {
              setQuery(e.target.value);
              setOpen(true);
              setHighlightIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setOpen(true);
                setHighlightIndex((i) => Math.min(i + 1, Math.max(0, filtered.length - 1)));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setHighlightIndex((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter" && open && filtered[highlightIndex]) {
                e.preventDefault();
                addCandidate(filtered[highlightIndex]);
              } else if (e.key === "Escape") {
                setOpen(false);
              } else if (e.key === "Backspace" && !query && selected.length > 0) {
                removeRecipient(selected[selected.length - 1].user_id);
              }
            }}
            placeholder={selected.length === 0 ? placeholder : "Add another…"}
            className="studio-multi__input"
          />
        </div>
      </div>

      {open && !disabled && (
        <div role="listbox" aria-label={`${label} options`} className="studio-dropdown">
          {filtered.length === 0 ? (
            <p style={{ margin: 0, padding: "0.625rem 0.75rem", fontSize: "0.8125rem", color: "var(--color-text-secondary)" }}>
              No matching users.
            </p>
          ) : (
            filtered.map((user, idx) => (
              <button
                key={user.id}
                type="button"
                role="option"
                aria-selected={idx === highlightIndex}
                onClick={() => addCandidate(user)}
                className={[
                  "studio-dropdown__option",
                  idx === highlightIndex ? "studio-dropdown__option--active" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
              >
                <div style={{ minWidth: 0 }}>
                  <p style={{ margin: 0, fontSize: "0.84rem", fontWeight: 600, color: "var(--color-text-primary)" }}>
                    {user.name}
                  </p>
                  {(user.designation || user.role || user.email) && (
                    <p style={{ margin: 0, fontSize: "0.75rem", color: "var(--color-text-secondary)" }}>
                      {[
                        user.designation || user.role,
                        user.email,
                        filtered.some((other) => other.id !== user.id && other.name === user.name)
                          ? user.id.slice(0, 8)
                          : "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  )}
                </div>
                <Check size={14} style={{ opacity: idx === highlightIndex ? 0.85 : 0.35, color: "var(--color-primary)" }} aria-hidden="true" />
              </button>
            ))
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="studio-field__error">
          {error}
        </p>
      )}
      {helperText && !error && (
        <p style={{ margin: 0, fontSize: "0.75rem", color: "var(--color-text-secondary)" }}>
          {helperText}
        </p>
      )}
    </div>
  );
}
