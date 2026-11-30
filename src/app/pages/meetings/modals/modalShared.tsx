import React, { useCallback, useRef, useState } from "react";
import { toast } from "sonner";
import type { TableRow } from "../../modulePageUtils";
import { createActionRequestId } from "../../../services/meetings/meetingLifecycleService";

export const meetingRef = (m: TableRow) => ({
  recordId: String(m.id ?? m.meeting_id ?? ""),
  meetingId: String(m.meeting_id ?? m.id ?? ""),
  meetingTitle: String(m.meeting_title ?? ""),
  committee: String(m.committee ?? ""),
});

export const matchesSource = (sourceMeeting: unknown, meetingId: string, meetingTitle: string) =>
  sourceMeeting === meetingId ||
  sourceMeeting === meetingTitle ||
  String(sourceMeeting ?? "").includes(meetingId);

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="entry-form__field">
      <label className="entry-form__label">{label}</label>
      {children}
    </div>
  );
}

export const Input = (props: React.InputHTMLAttributes<HTMLInputElement>) => (
  <input
    {...props}
    className={`entry-form__input${props.className ? ` ${props.className}` : ""}`}
  />
);

export const Select = ({
  options,
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement> & { options: string[] }) => (
  <select {...props} className="entry-form__select">
    {options.map((o) => (
      <option key={o} value={o}>
        {o}
      </option>
    ))}
  </select>
);

export const Textarea = (props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) => (
  <textarea {...props} className="entry-form__textarea" rows={props.rows ?? 3} />
);

export function StatusBadge({ value }: { value: string }) {
  const tone =
    value === "Accepted" || value === "Published" || value === "Active" || value === "Ready"
      ? "success"
      : value === "Declined" || value === "Rejected"
        ? "error"
        : value === "Pending" || value === "Draft" || value === "Queued"
          ? "neutral"
          : "primary";
  return <span className={`status-badge status-badge--${tone}`}>{value}</span>;
}

export function EmptyState({
  icon: Icon,
  message,
}: {
  icon: React.ComponentType<{ size?: number; className?: string }>;
  message: string;
}) {
  return (
    <div
      className="empty-state"
      style={{ padding: "2rem 0", textAlign: "center", color: "var(--color-text-secondary)" }}
    >
      <Icon size={32} className="empty-state__icon" />
      <p className="mcm-muted--md" style={{ marginTop: "0.5rem" }}>
        {message}
      </p>
    </div>
  );
}

export function ErrorAlert({ message }: { message: string }) {
  if (!message) return null;
  return (
    <p role="alert" style={{ color: "var(--color-danger, #dc2626)", fontSize: "0.813rem", margin: 0 }}>
      {message}
    </p>
  );
}

export async function refreshRegistries(
  ...regs: Array<{ refresh?: () => Promise<void> | void } | undefined>
): Promise<void> {
  await Promise.all(regs.map((r) => (r?.refresh ? Promise.resolve(r.refresh()) : Promise.resolve())));
}

/**
 * Centralized single-flight modal mutation hook with stable request-scoped idempotency.
 *
 * - Keeps the exact same `requestId` across retries after a failure so deterministic record
 *   IDs prevent duplicate creation on retry or lost-response recovery.
 * - Rotates `requestId` ONLY after a confirmed success (or explicit `rotateRequestId()`).
 * - Prevents duplicate concurrent submissions via `inFlight` ref lock.
 */
export function useIdempotentModalAction() {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const requestIdRef = useRef<string>(createActionRequestId());

  const rotateRequestId = useCallback(() => {
    requestIdRef.current = createActionRequestId();
  }, []);

  const run = useCallback(
    async <T,>(
      executor: (requestId: string) => Promise<T>,
      fallbackError: string,
    ): Promise<T | undefined> => {
      if (inFlight.current) return undefined;
      inFlight.current = true;
      setSaving(true);
      setError("");
      try {
        const result = await executor(requestIdRef.current);
        requestIdRef.current = createActionRequestId();
        return result;
      } catch (err) {
        const msg = err instanceof Error ? err.message : fallbackError;
        setError(msg);
        toast.error(msg);
        return undefined;
      } finally {
        inFlight.current = false;
        setSaving(false);
      }
    },
    [],
  );

  return {
    saving,
    error,
    setError,
    run,
    rotateRequestId,
    getRequestId: () => requestIdRef.current,
  };
}
