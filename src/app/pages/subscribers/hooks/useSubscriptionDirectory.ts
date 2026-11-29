import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  assertSubscriptionAuditReadback,
  SUBSCRIPTION_DIRECTORY_WINDOW_LIMIT,
  subscriptionAction,
  subscriptionAuditRead,
  type SavedInvoice,
  type SavedQuote,
  type SubscriptionAuditEvent,
} from "../../../services/saas/subscriptionQuotes";
import type { ExtendedSubscriptionDirectory } from "../../../services/saas/subscriptionManagement";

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

export function useSubscriptionDirectory(initialDirectory?: ExtendedSubscriptionDirectory) {
  const [directory, setDirectory] = useState<ExtendedSubscriptionDirectory>(
    initialDirectory ?? emptyDirectory,
  );
  const [loading, setLoading] = useState(!initialDirectory);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingBillingAction | null>(null);
  const listSeqRef = useRef(0);
  const workingRef = useRef(false);

  const refresh = useCallback(async () => {
    const seq = ++listSeqRef.current;
    const result = await subscriptionAction<ExtendedSubscriptionDirectory>("list");
    if (!Array.isArray(result.quotes) || !Array.isArray(result.invoices)) {
      throw new Error("Unable to verify subscription records from the server.");
    }
    if (seq === listSeqRef.current) {
      setDirectory(result);
      setError("");
    }
    return result;
  }, []);

  const loadDirectory = useCallback(() => {
    setLoading(true);
    setError("");
    void refresh()
      .catch((reason) => {
        setError(reason instanceof Error ? reason.message : "Unable to load subscriptions");
      })
      .finally(() => {
        setLoading(false);
      });
  }, [refresh]);

  useEffect(() => {
    if (initialDirectory) return;
    let active = true;
    const seq = ++listSeqRef.current;
    setLoading(true);
    void subscriptionAction<ExtendedSubscriptionDirectory>("list")
      .then((result) => {
        if (!active || seq !== listSeqRef.current) return;
        if (!Array.isArray(result.quotes) || !Array.isArray(result.invoices)) {
          throw new Error("Invalid subscription directory");
        }
        setDirectory(result);
        setError("");
      })
      .catch((reason) => {
        if (active && seq === listSeqRef.current) {
          setError(reason instanceof Error ? reason.message : "Unable to load subscriptions");
        }
      })
      .finally(() => {
        if (active && seq === listSeqRef.current) setLoading(false);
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
    const { quote, action } = pendingAction;
    try {
      const payload =
        action === "issue_quote" || action === "void_quote"
          ? { quote_id: quote.id, expected_revision: quote.revision }
          : { quote_id: quote.id };
      await subscriptionAction(action, payload);
      const after = await refresh();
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
      setPendingAction(null);
      toast.success("Billing status updated");
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : "Unable to update billing status");
      setPendingAction(null);
      void refresh().catch(() => {});
    } finally {
      workingRef.current = false;
      setWorking(false);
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

  useEffect(() => {
    let active = true;
    setAuditEvents(null);
    setAuditError("");
    if (!selectedQuote) {
      setAuditLoading(false);
      return () => {
        active = false;
      };
    }
    setAuditLoading(true);
    void subscriptionAuditRead(selectedQuote.id)
      .then((result) => {
        const events = assertSubscriptionAuditReadback(result, selectedQuote.id, selectedQuote.revision);
        if (active) setAuditEvents(events);
      })
      .catch((reason) => {
        if (active) setAuditError(reason instanceof Error ? reason.message : "Unable to load billing history");
      })
      .finally(() => {
        if (active) setAuditLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedQuote?.id, selectedQuote?.revision, selectedInvoiceStatus]);

  return { auditEvents, auditLoading, auditError };
}
