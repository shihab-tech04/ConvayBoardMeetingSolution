import React from "react";

export function fmt(iso?: string) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
}

export function fmtDate(iso?: string) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-GB", { dateStyle: "medium" });
}

const STATUS_COLORS: Record<string, string> = {
  Approved: "#22c55e",
  Completed: "#22c55e",
  Signed: "#22c55e",
  "Minutes Approved": "#22c55e",
  Met: "#22c55e",
  Passed: "#22c55e",
  "In Progress": "#3b82f6",
  "Awaiting Minutes": "#f59e0b",
  Rejected: "#ef4444",
  "Not Met": "#ef4444",
  Failed: "#ef4444",
  "Revision Requested": "#f59e0b",
  Abstained: "#f59e0b",
  Draft: "#94a3b8",
  Pending: "#94a3b8",
  "Pending Review": "#f59e0b",
  Archived: "#6b7280",
};

export function StatusPill({ value }: { value?: string }) {
  if (!value) return null;
  const bg = STATUS_COLORS[value] ?? "#94a3b8";
  return (
    <span style={{
      display: "inline-block",
      padding: "2px 8px",
      borderRadius: 999,
      fontSize: "0.7rem",
      fontWeight: 600,
      background: bg + "22",
      color: bg,
      border: `1px solid ${bg}44`,
      whiteSpace: "nowrap",
    }}>
      {value}
    </span>
  );
}

export function EmptyState({ icon: Icon, message }: { icon: React.ElementType; message: string }) {
  return (
    <div style={{ textAlign: "center", padding: "2.5rem 1.5rem", color: "var(--color-muted-foreground)" }}>
      <Icon size={36} style={{ margin: "0 auto 0.75rem", opacity: 0.4, display: "block" }} />
      <p style={{ fontSize: "0.875rem", margin: 0 }}>{message}</p>
    </div>
  );
}

export function SectionCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{
      background: "var(--color-card)",
      border: "1px solid var(--color-border)",
      borderRadius: "0.625rem",
      padding: "clamp(0.875rem, 2.5vw, 1.25rem)",
      marginBottom: "1rem",
      minWidth: 0,
      overflowX: "auto",
    }}>
      <h3 style={{
        fontSize: "var(--text-h4-size)",
        fontWeight: 700,
        color: "var(--color-text-secondary)",
        marginBottom: "0.85rem",
      }}>
        {title}
      </h3>
      {children}
    </div>
  );
}

export function relatedCount(
  count: number,
  ...registries: Array<{ loading?: boolean; error?: unknown }>
): string {
  if (registries.some(r => r.error)) return "Unavailable";
  if (registries.some(r => r.loading)) return "Loading…";
  return String(count);
}

export function KV({ label, value }: { label: string; value?: string | number | null }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: "0.25rem 0.5rem", marginBottom: "0.45rem", fontSize: "0.82rem" }}>
      <span style={{ color: "var(--color-muted-foreground)", minWidth: "min(160px, 100%)", flexShrink: 0 }}>{label}</span>
      <span style={{ color: "var(--color-foreground)", fontWeight: 500, minWidth: 0, wordBreak: "break-word" }}>{value ?? "—"}</span>
    </div>
  );
}

export function TH({ children }: { children: string }) {
  return (
    <th style={{
      padding: "0.5rem",
      textAlign: "left",
      color: "var(--color-muted-foreground)",
      fontWeight: 600,
      fontSize: "0.78rem",
      borderBottom: "1px solid var(--color-border)",
      whiteSpace: "nowrap",
    }}>
      {children}
    </th>
  );
}

export function TD({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <td style={{
      padding: "0.5rem",
      fontSize: "0.82rem",
      borderBottom: "1px solid var(--color-border)",
      ...style,
    }}>
      {children}
    </td>
  );
}
