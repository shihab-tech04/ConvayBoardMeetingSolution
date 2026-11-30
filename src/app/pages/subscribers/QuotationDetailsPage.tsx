import React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router";
import { ArrowLeft, Download, FileCheck2, Printer, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../../components/buttons/Button";
import { SConfirmModal } from "../../components/modals/SConfirmModal";
import {
  buildQuotationDocumentModel,
  buildQuotationPdfBytes,
} from "../../services/saas/quotationDocument";
import type { FeatureCostLine } from "../../services/saas/subscriptionPricing";
import {
  SUBSCRIPTION_DIRECTORY_WINDOW_LIMIT,
  assertQuoteTransitionAckAndReadback,
  assertValidSubscriptionDirectory,
  inspectTransitionRecovery,
  isStaleRevisionError,
  subscriptionAction,
  type SavedInvoice,
  type SavedQuote,
  type SubscriptionDirectory,
} from "../../services/saas/subscriptionQuotes";
import { QuotationDocumentSheet } from "./components/QuotationDocumentSheet";

interface QuotationRouteState {
  quote?: SavedQuote | null;
  invoice?: SavedInvoice | null;
  configuredFeatures?: FeatureCostLine[];
  subscriptionName?: string;
  companyId?: string | null;
}

export function QuotationDetailsPage({
  initialQuote,
  initialInvoice,
  onBack,
}: {
  initialQuote?: SavedQuote | null;
  initialInvoice?: SavedInvoice | null;
  onBack?: () => void;
} = {}) {
  const { quoteId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const routeState = (location.state as QuotationRouteState | null) ?? null;

  const [quote, setQuote] = useState<SavedQuote | null>(
    () => initialQuote ?? routeState?.quote ?? null,
  );
  const [invoice, setInvoice] = useState<SavedInvoice | null>(
    () => initialInvoice ?? routeState?.invoice ?? null,
  );
  const [tenantCertified, setTenantCertified] = useState(false);
  const [directoryVerified, setDirectoryVerified] = useState(() => Boolean(initialQuote));
  const hasQuoteRef = useRef(Boolean(initialQuote ?? routeState?.quote));
  hasQuoteRef.current = Boolean(quote);

  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const actionSeqRef = useRef(0);
  const workingActionRef = useRef(false);

  const [loading, setLoading] = useState(() => !(initialQuote ?? routeState?.quote));
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [confirmAction, setConfirmAction] = useState<"issue_quote" | "create_invoice" | "issue_invoice" | null>(null);
  const [workingAction, setWorkingAction] = useState(false);

  const targetQuoteId = quoteId ?? quote?.id ?? "";
  const targetQuoteIdRef = useRef(targetQuoteId);
  targetQuoteIdRef.current = targetQuoteId;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadSeqRef.current += 1;
      actionSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!quoteId) return;
    const stateQuote = routeState?.quote?.id === quoteId ? routeState.quote : null;
    const stateInvoice = stateQuote && routeState?.invoice?.quote_id === quoteId ? routeState.invoice : null;
    if (quote && quote.id !== quoteId) {
      actionSeqRef.current += 1;
      setConfirmAction(null);
      setQuote(stateQuote);
      setInvoice(stateInvoice);
      setDirectoryVerified(false);
      setError("");
      hasQuoteRef.current = Boolean(stateQuote);
      setLoading(!stateQuote);
    }
  }, [quoteId, quote, routeState?.quote, routeState?.invoice]);

  const loadQuotation = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    const activeTargetId = targetQuoteId;
    if (!activeTargetId) {
      setLoading(false);
      setRefreshing(false);
      setError("Quotation identifier is missing.");
      return;
    }
    if (!hasQuoteRef.current) setLoading(true);
    else setRefreshing(true);
    setError("");
    try {
      const rawDirectory = await subscriptionAction<SubscriptionDirectory>("list");
      if (!mountedRef.current || seq !== loadSeqRef.current || targetQuoteIdRef.current !== activeTargetId) {
        return;
      }
      const directory = assertValidSubscriptionDirectory(rawDirectory);
      setTenantCertified(Boolean(directory.tenant_isolation_certified));
      const foundQuote = directory.quotes.find((q) => q.id === activeTargetId) ?? null;
      if (!foundQuote) {
        setDirectoryVerified(false);
        if (!initialQuote) {
          setQuote(null);
          setInvoice(null);
        }
        setError(
          directory.quotes.length >= SUBSCRIPTION_DIRECTORY_WINDOW_LIMIT
            ? `This quotation was not found within the latest ${SUBSCRIPTION_DIRECTORY_WINDOW_LIMIT} subscription records currently returned by the billing directory.`
            : "Quotation record could not be found.",
        );
        return;
      }
      const foundInvoice = directory.invoices.find((inv) => inv.quote_id === foundQuote.id) ?? null;
      setQuote(foundQuote);
      setInvoice(foundInvoice);
      setDirectoryVerified(true);
    } catch (reason) {
      if (!mountedRef.current || seq !== loadSeqRef.current || targetQuoteIdRef.current !== activeTargetId) {
        return;
      }
      setError(reason instanceof Error ? reason.message : "Unable to load quotation details.");
    } finally {
      if (mountedRef.current && seq === loadSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [targetQuoteId, initialQuote]);

  useEffect(() => {
    void loadQuotation();
    return () => {
      loadSeqRef.current += 1;
    };
  }, [loadQuotation]);

  const scopedFeatures =
    routeState?.quote?.id && quote?.id === routeState.quote.id
      ? routeState.configuredFeatures
      : undefined;
  const scopedSubscriptionName =
    routeState?.quote?.id && quote?.id === routeState.quote.id
      ? routeState.subscriptionName
      : undefined;
  const scopedCompanyId =
    routeState?.quote?.id && quote?.id === routeState.quote.id
      ? routeState.companyId
      : undefined;

  const model = useMemo(
    () =>
      quote
        ? buildQuotationDocumentModel(quote, invoice, {
            configuredFeatures: scopedFeatures,
            subscriptionName: scopedSubscriptionName,
            companyId: scopedCompanyId,
            tenantIsolationCertified: tenantCertified,
            directoryVerified,
          })
        : null,
    [quote, invoice, scopedFeatures, scopedSubscriptionName, scopedCompanyId, tenantCertified, directoryVerified],
  );

  const handleBack = () => {
    if (onBack) {
      onBack();
      return;
    }
    navigate("/subscribers/overview");
  };

  const handlePrint = () => {
    if (!model || !model.officialBillingRecord) {
      toast.error(
        "Draft, void, or unverified quotations cannot be printed as official billing records.",
      );
      return;
    }
    window.print();
  };

  const handleDownloadPdf = async () => {
    if (!model || downloadingPdf) return;
    if (!model.officialBillingRecord) {
      toast.error(
        "Draft, void, or unverified quotations cannot be exported as official billing PDFs.",
      );
      return;
    }
    setDownloadingPdf(true);
    try {
      const pdfBytes = await buildQuotationPdfBytes(model);
      if (!mountedRef.current) return;
      const blob = new Blob([new Uint8Array(pdfBytes)], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${model.quotationNumber}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (reason) {
      if (mountedRef.current) {
        toast.error(reason instanceof Error ? reason.message : "Unable to generate quotation PDF");
      }
    } finally {
      if (mountedRef.current) {
        setDownloadingPdf(false);
      }
    }
  };

  const handleConfirmBillingAction = async () => {
    if (!quote || !confirmAction || workingAction || workingActionRef.current) return;
    const activeAction = confirmAction;
    const currentQuote = quote;
    const currentInvoice = invoice;
    const actionSeq = ++actionSeqRef.current;
    const loadSeq = ++loadSeqRef.current;

    workingActionRef.current = true;
    setWorkingAction(true);
    setError("");
    let ackReceived = false;

    try {
      const payload =
        activeAction === "issue_quote"
          ? { quote_id: currentQuote.id, expected_revision: currentQuote.revision }
          : { quote_id: currentQuote.id };

      const ack = await subscriptionAction<{ quote?: SavedQuote; invoice?: SavedInvoice }>(
        activeAction,
        payload,
      );
      ackReceived = true;

      if (!mountedRef.current || actionSeq !== actionSeqRef.current || targetQuoteIdRef.current !== currentQuote.id) {
        return;
      }

      const rawAfter = await subscriptionAction<SubscriptionDirectory>("list");
      if (!mountedRef.current || actionSeq !== actionSeqRef.current || targetQuoteIdRef.current !== currentQuote.id) {
        return;
      }

      const verified = assertQuoteTransitionAckAndReadback(
        activeAction,
        ack,
        rawAfter,
        currentQuote,
        currentInvoice,
      );

      setTenantCertified(Boolean(rawAfter.tenant_isolation_certified));
      setQuote(verified.quote);
      setInvoice(verified.invoice);
      setDirectoryVerified(true);
      setConfirmAction(null);

      if (activeAction === "issue_quote") {
        toast.success(`Quotation QTE-${verified.quote.id.slice(0, 8).toUpperCase()} issued`);
      } else if (activeAction === "create_invoice" && verified.invoice) {
        toast.success(`Invoice INV-${verified.invoice.id.slice(0, 8).toUpperCase()} generated`);
      } else if (activeAction === "issue_invoice" && verified.invoice) {
        toast.success(`Invoice INV-${verified.invoice.id.slice(0, 8).toUpperCase()} issued`);
      }
    } catch (reason) {
      if (!mountedRef.current || actionSeq !== actionSeqRef.current || targetQuoteIdRef.current !== currentQuote.id) {
        return;
      }
      const message = reason instanceof Error ? reason.message : "Billing action could not be completed";
      setConfirmAction(null);

      if (ackReceived || isStaleRevisionError(reason)) {
        try {
          const refreshedRaw = await subscriptionAction<SubscriptionDirectory>("list");
          if (
            !mountedRef.current ||
            actionSeq !== actionSeqRef.current ||
            loadSeq !== loadSeqRef.current ||
            targetQuoteIdRef.current !== currentQuote.id
          ) {
            return;
          }
          const refreshedDir = assertValidSubscriptionDirectory(refreshedRaw);
          const recovery = inspectTransitionRecovery(
            activeAction,
            currentQuote,
            currentInvoice,
            ackReceived,
            refreshedDir,
          );
          setTenantCertified(Boolean(refreshedDir.tenant_isolation_certified));
          if (recovery.quote) {
            setQuote(recovery.quote);
            setInvoice(recovery.invoice);
            setDirectoryVerified(true);
          }
          setError(ackReceived && recovery.outcome === "verified" ? recovery.message : recovery.message || message);
        } catch {
          if (mountedRef.current && actionSeq === actionSeqRef.current) {
            setError(
              ackReceived
                ? `${message}. The update may have succeeded; refresh before retrying.`
                : message,
            );
          }
        }
      } else {
        setError(message);
      }
    } finally {
      workingActionRef.current = false;
      if (mountedRef.current && actionSeq === actionSeqRef.current) {
        setWorkingAction(false);
      }
    }
  };

  return (
    <main className="sub-quote-page">
      <div className="sub-config-header sub-quote-no-print">
        <div className="sub-config-header__left">
          <button
            type="button"
            className="sub-config-back"
            onClick={handleBack}
            disabled={workingAction}
          >
            <ArrowLeft size={15} aria-hidden="true" />
            <span>Back to Subscriptions</span>
          </button>
          <h1 className="table-page__title">Quotation Details</h1>
          <p className="table-page__desc">
            Review itemized resource allocations, pricing totals, and quotation billing actions.
          </p>
        </div>

        <div className="sub-quote-actions">
          <Button
            variant="secondary"
            size="md"
            leadingIcon={RefreshCw}
            loading={refreshing}
            disabled={loading || workingAction}
            onClick={() => void loadQuotation()}
          >
            Refresh
          </Button>
          {model && (
            <>
              <Button
                variant="secondary"
                size="md"
                leadingIcon={Printer}
                disabled={!model.officialBillingRecord || workingAction}
                onClick={handlePrint}
              >
                Print
              </Button>
              <Button
                variant="secondary"
                size="md"
                leadingIcon={Download}
                loading={downloadingPdf}
                disabled={!model.officialBillingRecord || workingAction}
                onClick={() => void handleDownloadPdf()}
              >
                Download PDF
              </Button>
              {model.canIssueQuote && (
                <Button
                  variant="primary"
                  size="md"
                  leadingIcon={FileCheck2}
                  loading={workingAction}
                  disabled={loading || refreshing}
                  onClick={() => setConfirmAction("issue_quote")}
                >
                  Issue Quotation
                </Button>
              )}
              {model.canGenerateInvoice && (
                <Button
                  variant="primary"
                  size="md"
                  leadingIcon={FileCheck2}
                  loading={workingAction}
                  disabled={loading || refreshing}
                  onClick={() => setConfirmAction("create_invoice")}
                >
                  Generate Invoice
                </Button>
              )}
              {model.canIssueInvoice && (
                <Button
                  variant="primary"
                  size="md"
                  leadingIcon={FileCheck2}
                  loading={workingAction}
                  disabled={loading || refreshing}
                  onClick={() => setConfirmAction("issue_invoice")}
                >
                  Issue Invoice
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      {loading && (
        <section className="sub-card" role="status">
          <p className="table-page__desc" style={{ marginTop: 0 }}>
            Loading quotation details…
          </p>
        </section>
      )}

      {error && (
        <div
          className="sub-alert"
          role="alert"
          style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}
        >
          <span>{error}</span>
          <Button
            variant="secondary"
            size="sm"
            loading={loading || refreshing}
            disabled={workingAction}
            onClick={() => void loadQuotation()}
          >
            Retry
          </Button>
        </div>
      )}

      {model && <QuotationDocumentSheet model={model} />}

      {confirmAction && (
        <SConfirmModal
          title={
            confirmAction === "issue_quote"
              ? "Issue quotation?"
              : confirmAction === "create_invoice"
                ? "Generate invoice?"
                : "Issue invoice?"
          }
          message={
            confirmAction === "issue_quote"
              ? "Issue this quotation? Once issued, pricing terms cannot be edited."
              : confirmAction === "create_invoice"
                ? "Generate an invoice from this issued quotation?"
                : "Issue this invoice to finalize the billing document?"
          }
          confirmLabel={
            confirmAction === "issue_quote"
              ? "Issue Quotation"
              : confirmAction === "create_invoice"
                ? "Generate Invoice"
                : "Issue Invoice"
          }
          onClose={() => {
            if (!workingAction && !workingActionRef.current) setConfirmAction(null);
          }}
          onConfirm={() => void handleConfirmBillingAction()}
        />
      )}
    </main>
  );
}
