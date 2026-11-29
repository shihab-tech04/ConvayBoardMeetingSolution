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
  assertIssuedQuote,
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
  const hasQuoteRef = useRef(Boolean(initialQuote ?? routeState?.quote));
  hasQuoteRef.current = Boolean(quote);

  const loadSeqRef = useRef(0);
  const workingActionRef = useRef(false);

  const [loading, setLoading] = useState(() => !(initialQuote ?? routeState?.quote));
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [confirmAction, setConfirmAction] = useState<"issue_quote" | "create_invoice" | "issue_invoice" | null>(null);
  const [workingAction, setWorkingAction] = useState(false);

  const targetQuoteId = quoteId ?? quote?.id ?? "";

  useEffect(() => {
    if (!quoteId) return;
    const stateQuote = routeState?.quote?.id === quoteId ? routeState.quote : null;
    const stateInvoice = stateQuote && routeState?.invoice?.quote_id === quoteId ? routeState.invoice : null;
    if (quote && quote.id !== quoteId) {
      setQuote(stateQuote);
      setInvoice(stateInvoice);
      setError("");
      hasQuoteRef.current = Boolean(stateQuote);
      setLoading(!stateQuote);
    }
  }, [quoteId, quote, routeState?.quote, routeState?.invoice]);

  const loadQuotation = useCallback(async () => {
    const seq = ++loadSeqRef.current;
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
      if (seq !== loadSeqRef.current) return;
      const quotes = Array.isArray(directory.quotes) ? directory.quotes : [];
      const invoices = Array.isArray(directory.invoices) ? directory.invoices : [];
      setTenantCertified(Boolean(directory.tenant_isolation_certified));
      const foundQuote = quotes.find((q) => q.id === targetQuoteId) ?? null;
      if (!foundQuote) {
        if (!initialQuote) {
          setQuote(null);
          setInvoice(null);
        }
        setError(
          quotes.length >= SUBSCRIPTION_DIRECTORY_WINDOW_LIMIT
            ? `This quotation was not found within the latest ${SUBSCRIPTION_DIRECTORY_WINDOW_LIMIT} subscription records currently returned by the billing directory.`
            : "Quotation record could not be found.",
        );
        return;
      }
      const foundInvoice = invoices.find((inv) => inv.quote_id === foundQuote.id) ?? null;
      setQuote(foundQuote);
      setInvoice(foundInvoice);
    } catch (reason) {
      if (seq !== loadSeqRef.current) return;
      setError(reason instanceof Error ? reason.message : "Unable to load quotation details.");
    } finally {
      if (seq === loadSeqRef.current) {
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
          })
        : null,
    [quote, invoice, scopedFeatures, scopedSubscriptionName, scopedCompanyId, tenantCertified],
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

  const handleConfirmBillingAction = async () => {
    if (!quote || !confirmAction || workingAction || workingActionRef.current) return;
    workingActionRef.current = true;
    setWorkingAction(true);
    setError("");
    try {
      if (confirmAction === "issue_quote") {
        await subscriptionAction("issue_quote", {
          quote_id: quote.id,
          expected_revision: quote.revision,
        });
        const afterIssue = await subscriptionAction<SubscriptionDirectory>("list");
        setTenantCertified(Boolean(afterIssue.tenant_isolation_certified));
        const issuedQuote = assertIssuedQuote(quote.id, quote.revision + 1, afterIssue);
        const invoices = Array.isArray(afterIssue.invoices) ? afterIssue.invoices : [];
        setQuote(issuedQuote);
        setInvoice(invoices.find((inv) => inv.quote_id === issuedQuote.id) ?? null);
        toast.success(`Quotation QTE-${issuedQuote.id.slice(0, 8).toUpperCase()} issued`);
      } else if (confirmAction === "create_invoice") {
        await subscriptionAction("create_invoice", { quote_id: quote.id });
        const afterCreate = await subscriptionAction<SubscriptionDirectory>("list");
        setTenantCertified(Boolean(afterCreate.tenant_isolation_certified));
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
        setTenantCertified(Boolean(afterIssue.tenant_isolation_certified));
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
      const message = reason instanceof Error ? reason.message : "Billing action could not be completed";
      setError(message);
      setConfirmAction(null);
      if (/changed|revision|already/i.test(message)) {
        const seq = ++loadSeqRef.current;
        void subscriptionAction<SubscriptionDirectory>("list")
          .then((directory) => {
            if (seq !== loadSeqRef.current) return;
            const quotes = Array.isArray(directory.quotes) ? directory.quotes : [];
            const invoices = Array.isArray(directory.invoices) ? directory.invoices : [];
            const refreshedQuote = quotes.find((q) => q.id === quote.id);
            if (refreshedQuote) {
              setQuote(refreshedQuote);
              setInvoice(invoices.find((inv) => inv.quote_id === refreshedQuote.id) ?? null);
              setTenantCertified(Boolean(directory.tenant_isolation_certified));
            }
          })
          .catch(() => {
            // Keep original error visible when refresh is unavailable.
          });
      }
    } finally {
      workingActionRef.current = false;
      setWorkingAction(false);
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
