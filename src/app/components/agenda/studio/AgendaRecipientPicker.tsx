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
    <div ref={wrapperRef} style={{ display: "flex", flexDirection: "column", gap: 6, position: "relative" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <label htmlFor={id} style={{ fontSize: "0.82rem", fontWeight: 600, color: "var(--color-text-primary)" }}>
          {label} {required && <span style={{ color: "var(--color-error)" }}>*</span>}
        </label>
        {selected.length > 0 && (
          <span style={{ fontSize: "0.73rem", color: "var(--color-text-secondary)", fontVariantNumeric: "tabular-nums" }}>
            {selected.length} selected
          </span>
        )}
      </div>

      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 6,
          padding: "7px 10px",
          borderRadius: 8,
          border: `1.5px solid ${error ? "var(--color-error)" : open ? "var(--color-primary)" : "var(--color-border)"}`,
          backgroundColor: disabled ? "var(--color-input-disabled)" : "var(--color-input-background)",
          alignItems: "center",
          minHeight: 44,
        }}
        onClick={() => {
          if (!disabled) setOpen(true);
        }}
      >
        {selected.map((recipient) => (
          <span
            key={recipient.user_id}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              padding: "3px 8px",
              borderRadius: 6,
              backgroundColor: "var(--color-surface-selected)",
              border: "1px solid var(--color-border-strong)",
              color: "var(--color-text-primary)",
              fontSize: "0.78rem",
              fontWeight: 500,
            }}
          >
            <span>{recipient.name}</span>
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
                  padding: 2,
                  display: "flex",
                }}
              >
                <X size={12} />
              </button>
            )}
          </span>
        ))}
        <div style={{ display: "flex", alignItems: "center", gap: 6, flex: 1, minWidth: 160 }}>
          <Search size={13} style={{ color: "var(--color-text-muted)", flexShrink: 0 }} aria-hidden="true" />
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
            style={{
              flex: 1,
              border: "none",
              outline: "none",
              backgroundColor: "transparent",
              color: "var(--color-text-primary)",
              fontSize: "0.84rem",
              minWidth: 120,
            }}
          />
        </div>
      </div>

      {open && !disabled && (
        <div
          role="listbox"
          aria-label={`${label} options`}
          style={{
            border: "1px solid var(--color-border)",
            borderRadius: 8,
            backgroundColor: "var(--color-surface)",
            boxShadow: "var(--shadow-md)",
            maxHeight: 200,
            overflowY: "auto",
            zIndex: 40,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "6px 10px", borderBottom: "1px solid var(--color-border-subtle)", fontSize: "0.72rem", color: "var(--color-text-muted)" }}>
            <span>{filtered.length} eligible active user{filtered.length === 1 ? "" : "s"}</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              style={{ border: "none", backgroundColor: "transparent", color: "var(--color-primary)", cursor: "pointer", fontSize: "0.72rem", fontWeight: 600 }}
            >
              Done
            </button>
          </div>
          {filtered.length === 0 ? (
            <div style={{ padding: "12px 14px", fontSize: "0.8rem", color: "var(--color-text-secondary)" }}>
              No matching eligible users available.
            </div>
          ) : (
            filtered.map((user, idx) => (
              <button
                key={user.id}
                type="button"
                role="option"
                aria-selected={idx === highlightIndex}
                onClick={() => addCandidate(user)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  width: "100%",
                  textAlign: "left",
                  padding: "8px 12px",
                  border: "none",
                  borderBottom: "1px solid var(--color-border-subtle)",
                  backgroundColor: idx === highlightIndex ? "var(--color-surface-hover)" : "transparent",
                  cursor: "pointer",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: "0.83rem", fontWeight: 600, color: "var(--color-text-primary)" }}>
                    {user.name}
                  </div>
                  <div style={{ fontSize: "0.72rem", color: "var(--color-text-secondary)" }}>
                    {[user.designation || user.role, user.email, filtered.some((other) => other.id !== user.id && other.name === user.name) ? user.id.slice(0, 8) : ""].filter(Boolean).join(" · ")}
                  </div>
                </div>
                <Check size={13} style={{ opacity: 0.35, color: "var(--color-primary)" }} aria-hidden="true" />
              </button>
            ))
          )}
        </div>
      )}

      {error && (
        <p role="alert" style={{ margin: 0, fontSize: "0.75rem", color: "var(--color-error)" }}>
          {error}
        </p>
      )}
      {helperText && !error && (
        <p style={{ margin: 0, fontSize: "0.74rem", color: "var(--color-text-secondary)" }}>
          {helperText}
        </p>
      )}
    </div>
  );
}
