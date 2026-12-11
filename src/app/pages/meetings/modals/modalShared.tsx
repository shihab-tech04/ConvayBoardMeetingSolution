import React, { useCallback, useContext, useEffect, useId, useRef, useState } from "react";
import { ReactReduxContext } from "react-redux";
import { toast } from "sonner";
import type { TableRow } from "../../modulePageUtils";
import {
  type DurableActionIntent,
  type DurableActionScope,
  acquireDurableActionLease,
  beginDurableActionIntent,
  clearDurableActionIntent,
  computeActionFingerprint,
  createActionRequestId,
  markDurableActionFailed,
  readDurableActionIntent,
  releaseDurableActionLease,
  resolveActorScopeId,
  resolveMeetingTenantId,
  subscribeDurableActionChanges,
} from "../../../services/meetings/durableActionRecovery";

export const meetingRef = (m: TableRow) => ({
  recordId: String(m.id ?? m.meeting_id ?? ""),
  meetingId: String(m.meeting_id ?? m.id ?? ""),
  meetingTitle: String(m.meeting_title ?? ""),
  committee: String(m.committee ?? ""),
  tenantId: resolveMeetingTenantId(undefined, m as Record<string, unknown>),
});

export const matchesSource = (sourceMeeting: unknown, meetingId: string, meetingTitle: string) =>
  sourceMeeting === meetingId ||
  sourceMeeting === meetingTitle ||
  String(sourceMeeting ?? "").includes(meetingId);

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

function isLabelableControl(
  node: React.ReactNode,
): node is React.ReactElement<{ id?: string }> {
  if (!React.isValidElement(node)) return false;
  return (
    node.type === "input" ||
    node.type === "select" ||
    node.type === "textarea" ||
    node.type === Input ||
    node.type === Select ||
    node.type === Textarea
  );
}

export function Field({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor?: string;
  children: React.ReactNode;
}) {
  const generatedId = useId();
  if (isLabelableControl(children)) {
    const controlId = htmlFor ?? children.props.id ?? generatedId;
    return (
      <div className="entry-form__field">
        <label className="entry-form__label" htmlFor={controlId}>
          {label}
        </label>
        {React.cloneElement(children, { id: controlId })}
      </div>
    );
  }
  if (htmlFor) {
    return (
      <div className="entry-form__field">
        <label className="entry-form__label" htmlFor={htmlFor}>
          {label}
        </label>
        {children}
      </div>
    );
  }
  return (
    <div className="entry-form__field">
      <span className="entry-form__label">{label}</span>
      {children}
    </div>
  );
}

export interface ParticipantOptionLike {
  participant_id: string;
  name: string;
  role?: string;
  designation?: string;
  email?: string;
}

/**
 * Formats a participant option label with disambiguating role/designation/email/ID
 * whenever two or more participants in the same meeting share a display name.
 */
export function formatParticipantOptionLabel(
  participant: ParticipantOptionLike,
  allParticipants: readonly ParticipantOptionLike[],
): string {
  const normName = participant.name.trim().toLowerCase();
  const hasDuplicateName =
    allParticipants.filter((p) => p.name.trim().toLowerCase() === normName).length > 1;
  const roleOrDesignation = (participant.designation || participant.role || "").trim();
  if (!hasDuplicateName) {
    return roleOrDesignation ? `${participant.name} (${roleOrDesignation})` : participant.name;
  }
  const detailParts = [
    roleOrDesignation,
    (participant.email || "").trim(),
    participant.participant_id,
  ].filter(Boolean);
  return `${participant.name} — ${detailParts.join(" · ")}`;
}

export interface AgendaOptionLike {
  agenda_id?: string;
  id?: string;
  agenda_title: string;
  item_number?: string | number;
}

/**
 * Formats an agenda option label with item number or agenda_id disambiguation
 * whenever two or more agenda items share a title.
 */
export function formatAgendaOptionLabel(
  agenda: AgendaOptionLike,
  allAgendas: readonly AgendaOptionLike[],
): string {
  const normTitle = agenda.agenda_title.trim().toLowerCase();
  const hasDuplicateTitle =
    allAgendas.filter((a) => a.agenda_title.trim().toLowerCase() === normTitle).length > 1;
  if (!hasDuplicateTitle) return agenda.agenda_title;
  const suffix = agenda.item_number
    ? `Item ${agenda.item_number}`
    : agenda.agenda_id || agenda.id || "";
  return suffix ? `${agenda.agenda_title} (${suffix})` : agenda.agenda_title;
}

export function RegistryLookupNotice({
  loading,
  error,
  emptyMessage,
  onRetry,
  disabled,
}: {
  loading?: boolean;
  error?: string | null;
  emptyMessage: string;
  onRetry?: () => void;
  disabled?: boolean;
}) {
  if (loading) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="mcm-box"
        style={{ fontSize: "0.813rem", color: "var(--color-text-secondary)" }}
      >
        Loading meeting roster…
      </div>
    );
  }
  if (error) {
    return (
      <div
        role="alert"
        className="mcm-box"
        style={{
          fontSize: "0.813rem",
          color: "var(--color-error)",
          background: "var(--color-error-bg)",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: "0.5rem",
          flexWrap: "wrap",
        }}
      >
        <span>Could not load roster: {error}</span>
        {onRetry && (
          <button
            type="button"
            className="mcm-add-btn"
            disabled={disabled}
            onClick={onRetry}
          >
            Retry
          </button>
        )}
      </div>
    );
  }
  return (
    <div
      role="status"
      aria-live="polite"
      className="mcm-box"
      style={{
        fontSize: "0.813rem",
        color: "var(--color-text-secondary)",
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        gap: "0.5rem",
        flexWrap: "wrap",
      }}
    >
      <span>{emptyMessage}</span>
      {onRetry && (
        <button
          type="button"
          className="mcm-add-btn"
          disabled={disabled}
          onClick={onRetry}
        >
          Refresh
        </button>
      )}
    </div>
  );
}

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

export function ErrorAlert({
  message,
  recoveredIntent,
}: {
  message: string;
  recoveredIntent?: DurableActionIntent | null;
}) {
  const showRecovery =
    recoveredIntent &&
    (recoveredIntent.status === "ambiguous" || recoveredIntent.status === "submitting");
  if (!message && !showRecovery) return null;
  return (
    <div style={{ display: "grid", gap: "0.35rem" }}>
      {showRecovery && (
        <p
          role="status"
          style={{
            color: "var(--color-warning)",
            fontSize: "0.78rem",
            margin: 0,
          }}
        >
          Pending attempt detected (request {recoveredIntent.requestId.slice(0, 8)}…). Retrying will safely reuse the same request ID to prevent duplicate records.
        </p>
      )}
      {message && (
        <p
          role="alert"
          style={{ color: "var(--color-error)", fontSize: "0.813rem", margin: 0 }}
        >
          {message}
        </p>
      )}
    </div>
  );
}

export async function refreshRegistries(
  ...regs: Array<{ refresh?: () => Promise<void> | void } | undefined>
): Promise<void> {
  await Promise.all(regs.map((r) => (r?.refresh ? Promise.resolve(r.refresh()) : Promise.resolve())));
}

export interface ModalActionScopeConfig {
  actionKey: string;
  recordId: string;
  tenantId?: string | null;
  actorUserId?: string;
}

function buildDurableScope(config?: ModalActionScopeConfig): DurableActionScope | null {
  if (!config || !config.actionKey.trim() || !config.recordId.trim()) return null;
  const actorUserId = resolveActorScopeId(config.actorUserId);
  if (!actorUserId) return null;
  return {
    tenantId: config.tenantId ?? null,
    actorUserId,
    recordId: config.recordId.trim(),
    actionKey: config.actionKey.trim(),
  };
}

/**
 * Centralized single-flight modal mutation hook with durable actor/tenant/record-scoped
 * request-ID recovery across page reloads, modal reopenings, interrupted requests,
 * and lost HTTP responses.
 *
 * - Persists the active `requestId` in sessionStorage + localStorage before the request
 *   leaves the browser whenever a durable scope (tenantId, actorUserId, recordId, actionKey)
 *   is provided.
 * - Reuses the exact `requestId` on retry after failure, reload, or modal reopen.
 * - Clears and rotates `requestId` ONLY upon confirmed server success.
 */
export function useIdempotentModalAction(scopeConfig?: ModalActionScopeConfig) {
  const reduxCtx = useContext(ReactReduxContext);
  const reduxUserId = (
    reduxCtx?.store?.getState() as { currentUser?: { id?: string } } | undefined
  )?.currentUser?.id;
  const resolvedActorId = resolveActorScopeId(scopeConfig?.actorUserId ?? reduxUserId);
  const effectiveConfig = scopeConfig
    ? { ...scopeConfig, actorUserId: resolvedActorId || scopeConfig.actorUserId }
    : undefined;

  const scopeKey = effectiveConfig
    ? `${effectiveConfig.tenantId ?? "__global__"}:${resolvedActorId}:${effectiveConfig.recordId}:${effectiveConfig.actionKey}`
    : "";

  const scopeRef = useRef<DurableActionScope | null>(buildDurableScope(effectiveConfig));
  scopeRef.current = buildDurableScope(effectiveConfig);

  const initialRecovered = scopeRef.current ? readDurableActionIntent(scopeRef.current) : null;

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [recoveredIntent, setRecoveredIntent] = useState<DurableActionIntent | null>(initialRecovered);
  const inFlight = useRef(false);
  const requestIdRef = useRef<string>(initialRecovered?.requestId || createActionRequestId());

  useEffect(() => {
    const sync = () => {
      const activeScope = scopeRef.current;
      if (!activeScope) {
        setRecoveredIntent(null);
        return;
      }
      const stored = readDurableActionIntent(activeScope);
      setRecoveredIntent(stored);
      if (stored?.requestId) {
        requestIdRef.current = stored.requestId;
      }
    };
    sync();
    return subscribeDurableActionChanges(sync);
  }, [scopeKey]);

  const rotateRequestId = useCallback(() => {
    if (scopeRef.current) {
      clearDurableActionIntent(scopeRef.current);
      setRecoveredIntent(null);
    }
    requestIdRef.current = createActionRequestId();
  }, []);

  const run = useCallback(
    async <T,>(
      executor: (requestId: string) => Promise<T>,
      fallbackError: string,
      options?: { payload?: unknown; expectedRevision?: number | null },
    ): Promise<T | undefined> => {
      if (inFlight.current) return undefined;
      inFlight.current = true;
      setSaving(true);
      setError("");

      const activeScope = scopeRef.current;
      let activeRequestId = requestIdRef.current;
      let leaseAcquired = false;

      try {
        if (activeScope) {
          if (!acquireDurableActionLease(activeScope)) {
            throw new Error(
              "This action is currently being submitted in another browser tab. Wait for it to finish before retrying.",
            );
          }
          leaseAcquired = true;
          const intent = beginDurableActionIntent(activeScope, {
            payloadFingerprint:
              options?.payload !== undefined ? computeActionFingerprint(options.payload) : undefined,
            expectedRevision: options?.expectedRevision,
            fallbackRequestId: activeRequestId,
          });
          activeRequestId = intent.requestId;
          requestIdRef.current = activeRequestId;
          setRecoveredIntent(intent);
        }

        const result = await executor(activeRequestId);

        if (activeScope) {
          clearDurableActionIntent(activeScope);
          setRecoveredIntent(null);
        }
        requestIdRef.current = createActionRequestId();
        return result;
      } catch (err) {
        if (activeScope && leaseAcquired) {
          const failedIntent = markDurableActionFailed(activeScope, err);
          setRecoveredIntent(failedIntent);
          if (failedIntent?.requestId) {
            requestIdRef.current = failedIntent.requestId;
          }
        }
        const msg = err instanceof Error ? err.message : fallbackError;
        setError(msg);
        toast.error(msg);
        return undefined;
      } finally {
        if (activeScope && leaseAcquired) {
          releaseDurableActionLease(activeScope);
        }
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
    recoveredIntent,
    run,
    rotateRequestId,
    getRequestId: () => requestIdRef.current,
  };
}
