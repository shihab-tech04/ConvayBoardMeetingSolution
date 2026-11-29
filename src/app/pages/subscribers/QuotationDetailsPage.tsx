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
  const hasQuoteRef = useRef(Boolean(initialQuote ?? routeState?.quote));
  hasQuoteRef.current = Boolean(quote);

  const [loading, setLoading] = useState(() => !(initialQuote ?? routeState?.quote));
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [confirmAction, setConfirmAction] = useState<"create_invoice" | "issue_invoice" | null>(null);
  const [workingAction, setWorkingAction] = useState(false);

  const targetQuoteId = quoteId ?? quote?.id ?? "";

  useEffect(() => {
    if (!quoteId) return;
    const stateQuote = routeState?.quote?.id === quoteId ? routeState.quote : null;
    const stateInvoice = stateQuote && routeState?.invoice?.quote_id === quoteId ? routeState.invoice : null;
    if (quote && quote.id !== quoteId) {
      setQuote(stateQuote);
      setInvoice(stateInvoice);
      hasQuoteRef.current = Boolean(stateQuote);
      setLoading(!stateQuote);
    }
  }, [quoteId, quote, routeState?.quote, routeState?.invoice]);

  const loadQuotation = useCallback(async () => {
    if (!targetQuoteId) {
      setLoading(false);
      setRefreshing(false);
      setError("Quotation identifier is missing.");
      return;
    }
    if (!hasQuoteRef.current) setLoading(true);
    else setRefreshing(true);
    setError("");
    try {
      const directory = await subscriptionAction<SubscriptionDirectory>("list");
      const quotes = Array.isArray(directory.quotes) ? directory.quotes : [];
      const invoices = Array.isArray(directory.invoices) ? directory.invoices : [];
      const foundQuote = quotes.find((q) => q.id === targetQuoteId) ?? null;
      if (!foundQuote) {
        if (!initialQuote) {
          setQuote(null);
          setInvoice(null);
        }
        setError("Quotation record could not be found.");
        return;
      }
      const foundInvoice = invoices.find((inv) => inv.quote_id === foundQuote.id) ?? null;
      setQuote(foundQuote);
      setInvoice(foundInvoice);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to load quotation details.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [targetQuoteId, initialQuote]);

  useEffect(() => {
    void loadQuotation();
  }, [loadQuotation]);

  const scopedFeatures =
    routeState?.quote?.id && quote?.id === routeState.quote.id
      ? routeState.configuredFeatures
      : undefined;
  const scopedSubscriptionName =
    routeState?.quote?.id && quote?.id === routeState.quote.id
      ? routeState.subscriptionName
      : undefined;

  const model = useMemo(
    () =>
      quote
        ? buildQuotationDocumentModel(quote, invoice, {
            configuredFeatures: scopedFeatures,
            subscriptionName: scopedSubscriptionName,
          })
        : null,
    [quote, invoice, scopedFeatures, scopedSubscriptionName],
  );

  const handleBack = () => {
    if (onBack) {
      onBack();
      return;
    }
    navigate("/subscribers/overview");
  };

  const handleDownloadPdf = async () => {
    if (!model || downloadingPdf) return;
    setDownloadingPdf(true);
    try {
      const pdfBytes = await buildQuotationPdfBytes(model);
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
      toast.error(reason instanceof Error ? reason.message : "Unable to generate quotation PDF");
    } finally {
      setDownloadingPdf(false);
    }
  };

  const handleConfirmInvoiceAction = async () => {
    if (!quote || !confirmAction || workingAction) return;
    setWorkingAction(true);
    setError("");
    try {
      if (confirmAction === "create_invoice") {
        await subscriptionAction("create_invoice", { quote_id: quote.id });
        const afterCreate = await subscriptionAction<SubscriptionDirectory>("list");
        const invoices = Array.isArray(afterCreate.invoices) ? afterCreate.invoices : [];
        const quotes = Array.isArray(afterCreate.quotes) ? afterCreate.quotes : [];
        const createdInvoice = invoices.find((inv) => inv.quote_id === quote.id) ?? null;
        if (!createdInvoice) {
          throw new Error("Invoice creation could not be verified. Refresh and inspect the billing list.");
        }
        setQuote(quotes.find((q) => q.id === quote.id) ?? quote);
        setInvoice(createdInvoice);
        toast.success(`Invoice INV-${createdInvoice.id.slice(0, 8).toUpperCase()} generated`);
      } else if (invoice) {
        await subscriptionAction("issue_invoice", { quote_id: quote.id });
        const afterIssue = await subscriptionAction<SubscriptionDirectory>("list");
        const invoices = Array.isArray(afterIssue.invoices) ? afterIssue.invoices : [];
        const quotes = Array.isArray(afterIssue.quotes) ? afterIssue.quotes : [];
        const issuedInvoice =
          invoices.find((inv) => inv.quote_id === quote.id && inv.status === "issued") ??
          invoices.find((inv) => inv.id === invoice.id) ??
          null;
        if (!issuedInvoice || issuedInvoice.status !== "issued") {
          throw new Error("Invoice issuance could not be confirmed. Review billing status before retrying.");
        }
        setQuote(quotes.find((q) => q.id === quote.id) ?? quote);
        setInvoice(issuedInvoice);
        toast.success(`Invoice INV-${issuedInvoice.id.slice(0, 8).toUpperCase()} issued`);
      }
      setConfirmAction(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Billing action could not be completed");
      setConfirmAction(null);
    } finally {
      setWorkingAction(false);
    }
  };

  return (
    <main className="sub-quote-page">
      <div className="sub-config-header sub-quote-no-print">
        <div className="sub-config-header__left">
          <button type="button" className="sub-config-back" onClick={handleBack}>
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
              <Button variant="secondary" size="md" leadingIcon={Printer} onClick={() => window.print()}>
                Print
              </Button>
              <Button
                variant="secondary"
                size="md"
                leadingIcon={Download}
                loading={downloadingPdf}
                onClick={() => void handleDownloadPdf()}
              >
                Download PDF
              </Button>
              {model.canGenerateInvoice && (
                <Button
                  variant="primary"
                  size="md"
                  leadingIcon={FileCheck2}
                  loading={workingAction}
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
          title={confirmAction === "create_invoice" ? "Generate invoice?" : "Issue invoice?"}
          message={
            confirmAction === "create_invoice"
              ? "Generate an invoice from this issued quotation?"
              : "Issue this invoice to finalize the billing document?"
          }
          confirmLabel={confirmAction === "create_invoice" ? "Generate Invoice" : "Issue Invoice"}
          onClose={() => {
            if (!workingAction) setConfirmAction(null);
          }}
          onConfirm={() => void handleConfirmInvoiceAction()}
        />
      )}
    </main>
  );
}
