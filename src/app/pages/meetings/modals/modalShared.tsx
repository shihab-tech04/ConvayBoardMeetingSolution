/**
 * Shared utilities & durable idempotent submission hook for Meeting Contextual Modals.
 */
import React, { useCallback, useRef, useState } from "react";
import { useSelector } from "react-redux";
import type { RootState } from "../../../store/store";
import type { TableRow } from "../../modulePageUtils";
import {
  acquireDurableActionLease,
  beginDurableActionIntent,
  clearDurableActionIntent,
  createActionRequestId,
  markDurableActionFailed,
  readDurableActionIntent,
  releaseDurableActionLease,
  type DurableActionIntent,
  type DurableActionScope,
} from "../../../services/meetings/durableActionRecovery";

const MODAL_TAB_ID =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? `modal-tab-${crypto.randomUUID()}`
    : `modal-tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export function meetingRecordIdOf(meeting: TableRow): string {
  return String(meeting.id ?? meeting.meeting_id ?? "").trim();
}

export function meetingIdOf(meeting: TableRow): string {
  return String(meeting.meeting_id ?? meeting.id ?? "").trim();
}

export function meetingTitleOf(meeting: TableRow): string {
  return String(meeting.meeting_title ?? meeting.title ?? meetingIdOf(meeting)).trim();
}

export function meetingTenantOf(meeting: TableRow): string | null {
  const raw = meeting.tenant_id;
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

export function useCurrentActor() {
  return useSelector((state: RootState) => state.currentUser);
}

export interface UseIdempotentModalActionOptions {
  actionKey: string;
  recordId: string;
  tenantId?: string | null;
  actorUserId?: string;
}

export function useIdempotentModalAction(options: UseIdempotentModalActionOptions) {
  const currentUser = useSelector((state: RootState) => state.currentUser);
  const actorUserId = (options.actorUserId || currentUser?.id || "anonymous").trim();

  const scope: DurableActionScope = {
    tenantId: options.tenantId ?? null,
    actorUserId,
    recordId: options.recordId,
    actionKey: options.actionKey,
  };

  const initialRecovered = readDurableActionIntent(scope);
  const [requestId, setRequestId] = useState<string>(
    () => initialRecovered?.requestId || createActionRequestId(),
  );
  const [recoveredIntent, setRecoveredIntent] = useState<DurableActionIntent | null>(
    () => initialRecovered,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);

  const getRequestId = useCallback(() => requestId, [requestId]);

  const run = useCallback(
    async <T,>(
      executor: (reqId: string) => Promise<T>,
      fallbackErrorMessage: string,
      payloadFingerprint?: string,
    ): Promise<T | undefined> => {
      if (busyRef.current) return undefined;

      const leased = acquireDurableActionLease(scope, MODAL_TAB_ID);
      if (!leased) {
        setError(
          "Another tab is currently submitting this action. Please wait for it to finish before retrying.",
        );
        return undefined;
      }

      busyRef.current = true;
      setBusy(true);
      setError(null);

      const intent = beginDurableActionIntent(scope, {
        requestId,
        payloadFingerprint,
      });
      setRequestId(intent.requestId);

      try {
        const result = await executor(intent.requestId);
        clearDurableActionIntent(scope);
        setRecoveredIntent(null);
        setRequestId(createActionRequestId());
        return result;
      } catch (err) {
        const failed = markDurableActionFailed(scope, err);
        if (failed) {
          setRecoveredIntent(failed);
          setRequestId(failed.requestId);
        }
        const message =
          err instanceof Error && err.message ? err.message : fallbackErrorMessage;
        setError(message);
        return undefined;
      } finally {
        releaseDurableActionLease(scope, MODAL_TAB_ID);
        busyRef.current = false;
        setBusy(false);
      }
    },
    [scope.tenantId, scope.actorUserId, scope.recordId, scope.actionKey, requestId],
  );

  return {
    busy,
    error,
    setError,
    recoveredIntent,
    getRequestId,
    run,
  };
}

export function ModalErrorBanner({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="mb-3 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs font-medium text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300"
    >
      {message}
    </div>
  );
}
