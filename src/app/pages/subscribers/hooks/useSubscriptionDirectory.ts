import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  assertSubscriptionAuditReadback,
  subscriptionAction,
  subscriptionAuditRead,
  type SavedInvoice,
  type SavedQuote,
  type SubscriptionAuditEvent,
} from "../../../services/saas/subscriptionQuotes";
import {
  SUBSCRIPTION_DIRECTORY_WINDOW_LIMIT,
  assertQuoteTransitionAckAndReadback,
  assertValidSubscriptionDirectory,
  inspectTransitionRecovery,
  isStaleRevisionError,
  type ExtendedSubscriptionDirectory,
} from "../../../services/saas/subscriptionManagement";

export type PendingBillingAction = {
  action: "issue_quote" | "void_quote" | "create_invoice" | "issue_invoice";
  quote: SavedQuote;
  invoice?: SavedInvoice;
};

const emptyDirectory: ExtendedSubscriptionDirectory = {
  quotes: [],
  invoices: [],
  subscriptions: [],
  payment_provider_connected: false,
  usage_metering_activated: false,
  tenant_isolation_certified: false,
};

function validateDirectorySafely(raw: ExtendedSubscriptionDirectory): ExtendedSubscriptionDirectory {
  if (!Array.isArray(raw?.quotes) || !Array.isArray(raw?.invoices)) {
    throw new Error("Unable to verify subscription records from the server.");
  }
  if (typeof assertValidSubscriptionDirectory === "function") {
    assertValidSubscriptionDirectory(raw);
  }
  return raw;
}

export function useSubscriptionDirectory(initialDirectory?: ExtendedSubscriptionDirectory) {
  const [directory, setDirectory] = useState<ExtendedSubscriptionDirectory>(
    initialDirectory ?? emptyDirectory,
  );
  const [loading, setLoading] = useState(!initialDirectory);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingBillingAction | null>(null);
  const mountedRef = useRef(true);
  const listSeqRef = useRef(0);
  const workingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      listSeqRef.current += 1;
    };
  }, []);

  const refresh = useCallback(async () => {
    const seq = ++listSeqRef.current;
    const result = validateDirectorySafely(
      await subscriptionAction<ExtendedSubscriptionDirectory>("list"),
    );
    if (mountedRef.current && seq === listSeqRef.current) {
      setDirectory(result);
      setError("");
    }
    return result;
  }, []);

  const loadDirectory = useCallback(() => {
    const seq = listSeqRef.current + 1;
    setLoading(true);
    setError("");
    void refresh()
      .catch((reason) => {
        if (mountedRef.current && listSeqRef.current === seq) {
          setError(reason instanceof Error ? reason.message : "Unable to load subscriptions");
        }
      })
      .finally(() => {
        if (mountedRef.current && listSeqRef.current === seq) {
          setLoading(false);
        }
      });
  }, [refresh]);

  useEffect(() => {
    if (initialDirectory) return;
    let active = true;
    const seq = ++listSeqRef.current;
    setLoading(true);
    void subscriptionAction<ExtendedSubscriptionDirectory>("list")
      .then((raw) => validateDirectorySafely(raw))
      .then((result) => {
        if (!active || !mountedRef.current || seq !== listSeqRef.current) return;
        setDirectory(result);
        setError("");
      })
      .catch((reason) => {
        if (active && mountedRef.current && seq === listSeqRef.current) {
          setError(reason instanceof Error ? reason.message : "Unable to load subscriptions");
        }
      })
      .finally(() => {
        if (active && mountedRef.current && seq === listSeqRef.current) setLoading(false);
      });
    return () => {
      active = false;
      listSeqRef.current += 1;
    };
  }, [initialDirectory]);

  const confirmBillingTransition = useCallback(async () => {
    if (!pendingAction || working || workingRef.current) return;
    workingRef.current = true;
    setWorking(true);
    const { quote, invoice, action } = pendingAction;
    let ackReceived = false;
    try {
      const payload =
        action === "issue_quote" || action === "void_quote"
          ? { quote_id: quote.id, expected_revision: quote.revision }
          : { quote_id: quote.id };
      const ack = await subscriptionAction<{ quote?: SavedQuote; invoice?: SavedInvoice }>(
        action,
        payload,
      );
      ackReceived = true;
      if (!mountedRef.current) return;

      const after = await refresh();
      if (!mountedRef.current) return;

      if (typeof assertQuoteTransitionAckAndReadback === "function") {
        assertQuoteTransitionAckAndReadback(action, ack, after, quote, invoice ?? null);
      } else {
        const q = after.quotes.find((x) => x.id === quote.id);
        const inv = after.invoices.find((x) => x.quote_id === quote.id);
        if (
          (action === "issue_quote" && q?.status !== "issued") ||
          (action === "void_quote" && q?.status !== "void") ||
          (action === "create_invoice" && inv?.status !== "draft") ||
          (action === "issue_invoice" && inv?.status !== "issued")
        ) {
          throw new Error("The status update could not be confirmed. Refresh and try again.");
        }
      }
      setPendingAction(null);
      toast.success("Billing status updated");
    } catch (reason) {
      if (!mountedRef.current) return;
      const fallbackMessage =
        reason instanceof Error ? reason.message : "Unable to update billing status";

      if ((ackReceived || isStaleRevisionError(reason)) && typeof inspectTransitionRecovery === "function") {
        try {
          const after = await refresh();
          if (!mountedRef.current) return;
          const recovery = inspectTransitionRecovery(action, quote, invoice ?? null, ackReceived, after);
          toast.error(recovery.message || fallbackMessage);
        } catch {
          toast.error(fallbackMessage);
        }
      } else {
        toast.error(fallbackMessage);
        void refresh().catch(() => {});
      }
      setPendingAction(null);
    } finally {
      workingRef.current = false;
      if (mountedRef.current) {
        setWorking(false);
      }
    }
  }, [pendingAction, working, refresh]);

  const isDirectoryWindowFull = directory.quotes.length >= SUBSCRIPTION_DIRECTORY_WINDOW_LIMIT;

  return {
    directory,
    loading,
    error,
    working,
    pendingAction,
    setPendingAction,
    loadDirectory,
    confirmBillingTransition,
    isDirectoryWindowFull,
  };
}

export function useQuoteAuditHistory(
  selectedQuote: SavedQuote | null,
  selectedInvoiceStatus?: SavedInvoice["status"] | null,
) {
  const [auditEvents, setAuditEvents] = useState<SubscriptionAuditEvent[] | null>(null);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState("");
  const auditSeqRef = useRef(0);

  useEffect(() => {
    let active = true;
    const seq = ++auditSeqRef.current;
    setAuditEvents(null);
    setAuditError("");
    if (!selectedQuote) {
      setAuditLoading(false);
      return () => {
        active = false;
        auditSeqRef.current += 1;
      };
    }
    const quoteId = selectedQuote.id;
    const revision = selectedQuote.revision;
    setAuditLoading(true);
    void subscriptionAuditRead(quoteId)
      .then((result) => {
        if (!active || seq !== auditSeqRef.current) return;
        const events = assertSubscriptionAuditReadback(result, quoteId, revision);
        setAuditEvents(events);
      })
      .catch((reason) => {
        if (active && seq === auditSeqRef.current) {
          setAuditError(reason instanceof Error ? reason.message : "Unable to load billing history");
        }
      })
      .finally(() => {
        if (active && seq === auditSeqRef.current) setAuditLoading(false);
      });
    return () => {
      active = false;
      auditSeqRef.current += 1;
    };
  }, [selectedQuote?.id, selectedQuote?.revision, selectedInvoiceStatus]);

  return { auditEvents, auditLoading, auditError };
}
