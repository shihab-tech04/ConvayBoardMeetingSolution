import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { ArrowLeft, FileText, Save } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../../components/buttons/Button";
import { SConfirmModal } from "../../components/modals/SConfirmModal";
import {
  calculateSubscriptionSummary,
  createEmptySubscriptionConfigForm,
  prepareSubscriptionQuotePayload,
  serializeVerifiedQuoteInput,
  type AdditionalFeatureKey,
  type ConfigResourceKey,
  type SubscriptionConfigForm,
} from "../../services/saas/subscriptionManagement";
import {
  assertIssuedQuote,
  assertSavedQuote,
  subscriptionAction,
  type SavedQuote,
  type SubscriptionDirectory,
} from "../../services/saas/subscriptionQuotes";
import { listCompanies, type CompanySummary } from "../../services/saas/companyDirectory";
import { SubscriptionInfoCard } from "./components/SubscriptionInfoCard";
import { SubscriptionResourceCard } from "./components/SubscriptionResourceCard";
import { SubscriptionFeaturesCard } from "./components/SubscriptionFeaturesCard";
import { SubscriptionSummaryCard } from "./components/SubscriptionSummaryCard";

interface SubscriptionConfigPageProps {
  onCancel?: () => void;
  onSaved?: (quote: SavedQuote) => void;
}

export function SubscriptionConfigPage({ onCancel, onSaved }: SubscriptionConfigPageProps) {
  const navigate = useNavigate();
  const [form, setForm] = useState<SubscriptionConfigForm>(createEmptySubscriptionConfigForm);
  const [touched, setTouched] = useState(false);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [companies, setCompanies] = useState<CompanySummary[]>([]);
  const [savingMode, setSavingMode] = useState<"draft" | "quotation" | null>(null);
  const [submitError, setSubmitError] = useState("");
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  const [persistedDraftQuote, setPersistedDraftQuote] = useState<SavedQuote | null>(null);
  const [persistedDraftKey, setPersistedDraftKey] = useState<string | null>(null);
  const submitInFlightRef = useRef(false);

  useEffect(() => {
    let active = true;
    void listCompanies()
      .then((directory) => {
        if (active && Array.isArray(directory.companies)) {
          setCompanies(directory.companies);
        }
      })
      .catch(() => {
        // Free-text company name entry stays available if the directory cannot load.
      });
    return () => {
      active = false;
    };
  }, []);

  const summary = useMemo(() => calculateSubscriptionSummary(form), [form]);

  const updateForm = (updater: (prev: SubscriptionConfigForm) => SubscriptionConfigForm) => {
    setForm(updater);
    setTouched(true);
    setRequestId(crypto.randomUUID());
    setSubmitError("");
    if (persistedDraftQuote) {
      setPersistedDraftQuote(null);
      setPersistedDraftKey(null);
    }
  };

  const setResourceField = (
    key: ConfigResourceKey,
    field: "quantity" | "unitPrice",
    value: string,
  ) => {
    updateForm((prev) => ({
      ...prev,
      resources: {
        ...prev.resources,
        [key]: { ...prev.resources[key], [field]: value },
      },
    }));
  };

  const toggleFeature = (key: AdditionalFeatureKey, enabled: boolean) => {
    updateForm((prev) => ({
      ...prev,
      features: {
        ...prev.features,
        [key]: { ...prev.features[key], enabled },
      },
    }));
  };

  const setFeaturePrice = (key: AdditionalFeatureKey, price: string) => {
    updateForm((prev) => ({
      ...prev,
      features: {
        ...prev.features,
        [key]: { ...prev.features[key], price },
      },
    }));
  };

  const goBackToListing = () => {
    if (onCancel) {
      onCancel();
      return;
    }
    navigate("/subscribers/overview");
  };

  const handleCancelClick = () => {
    if (savingMode || submitInFlightRef.current) return;
    if (touched) {
      setConfirmCancelOpen(true);
      return;
    }
    goBackToListing();
  };

  const finishWithIssuedQuote = (issuedQuote: SavedQuote) => {
    toast.success("Quotation generated and issued");
    setPersistedDraftQuote(null);
    setPersistedDraftKey(null);
    if (onSaved) {
      onSaved(issuedQuote);
    } else {
      navigate(`/subscribers/overview/quotations/${issuedQuote.id}`, {
        state: {
          quote: issuedQuote,
          invoice: null,
          configuredFeatures: summary.configuredFeatures,
          subscriptionName: form.subscriptionName.trim(),
          companyId: form.companyId,
        },
      });
    }
  };

  const handlePersist = async (mode: "draft" | "quotation") => {
    if (savingMode || submitInFlightRef.current) return;
    setTouched(true);
    setSubmitError("");

    const prep = prepareSubscriptionQuotePayload(form, requestId);
    if (!prep.ok) {
      setSubmitError(prep.error);
      return;
    }

    const inputKey = serializeVerifiedQuoteInput(prep.payload);
    submitInFlightRef.current = true;
    setSavingMode(mode);
    try {
      let draftToPersist: SavedQuote | null =
        persistedDraftQuote && persistedDraftKey === inputKey ? persistedDraftQuote : null;

      if (!draftToPersist) {
        const created = await subscriptionAction<{ quote?: SavedQuote }>(
          "create_quote",
          prep.payload as unknown as Record<string, unknown>,
        );
        const afterCreate = await subscriptionAction<SubscriptionDirectory>("list");
        draftToPersist = assertSavedQuote(created, prep.payload, afterCreate);
        setPersistedDraftQuote(draftToPersist);
        setPersistedDraftKey(inputKey);
      } else if (mode === "draft") {
        const check = await subscriptionAction<SubscriptionDirectory>("list");
        const matched = check.quotes?.find((q) => q.id === draftToPersist!.id && q.status === "draft");
        if (!matched) {
          throw new Error("Retained subscription draft could not be verified on the server. Refresh and try again.");
        }
        toast.success("Subscription draft already saved");
        if (onSaved) {
          onSaved(matched);
        } else {
          navigate("/subscribers/overview");
        }
        return;
      }

      if (mode === "quotation") {
        try {
          await subscriptionAction("issue_quote", {
            quote_id: draftToPersist.id,
            expected_revision: draftToPersist.revision,
          });
        } catch (issueErr) {
          const fallbackRead = await subscriptionAction<SubscriptionDirectory>("list").catch(() => null);
          const refreshed = fallbackRead?.quotes?.find((q) => q.id === draftToPersist!.id);
          if (refreshed?.status === "issued" && refreshed.issued_at) {
            finishWithIssuedQuote(refreshed);
            return;
          }
          if (refreshed && refreshed.status === "draft") {
            setPersistedDraftQuote(refreshed);
            setPersistedDraftKey(inputKey);
          }
          throw issueErr;
        }

        const afterIssue = await subscriptionAction<SubscriptionDirectory>("list");
        const issuedQuote = assertIssuedQuote(
          draftToPersist.id,
          draftToPersist.revision + 1,
          afterIssue,
        );
        finishWithIssuedQuote(issuedQuote);
        return;
      }

      toast.success("Subscription draft saved");
      setPersistedDraftQuote(null);
      setPersistedDraftKey(null);
      if (onSaved) {
        onSaved(draftToPersist);
      } else {
        navigate("/subscribers/overview");
      }
    } catch (reason) {
      setSubmitError(
        reason instanceof Error
          ? reason.message
          : mode === "quotation"
            ? "Unable to generate quotation"
            : "Unable to save subscription draft",
      );
    } finally {
      submitInFlightRef.current = false;
      setSavingMode(null);
    }
  };

  const fieldError = (key: string): string | undefined =>
    touched || form.companyName || form.subscriptionName ? summary.fieldErrors[key] : undefined;

  const retainedDraftNumber = persistedDraftQuote
    ? `QTE-${persistedDraftQuote.id.slice(0, 8).toUpperCase()}`
    : null;

  return (
    <main className="sub-config-page">
      <div className="sub-config-header">
        <div className="sub-config-header__left">
          <button
            type="button"
            className="sub-config-back"
            onClick={handleCancelClick}
            disabled={savingMode !== null}
          >
            <ArrowLeft size={15} aria-hidden="true" />
            <span>Back to Subscriptions</span>
          </button>
          <h1 className="table-page__title">Subscription Configuration</h1>
          <p className="table-page__desc">
            Configure company subscription allowances, optional features, and pricing summary in BDT (৳).
          </p>
        </div>
      </div>

      <div className="sub-config-layout">
        <div className="sub-config-left">
          <SubscriptionInfoCard
            form={form}
            summary={summary}
            companies={companies}
            touched={touched}
            disabled={savingMode !== null}
            onUpdate={updateForm}
          />
          <SubscriptionResourceCard
            form={form}
            summary={summary}
            disabled={savingMode !== null}
            fieldError={fieldError}
            onChangeResource={setResourceField}
          />
          <SubscriptionFeaturesCard
            form={form}
            disabled={savingMode !== null}
            fieldError={fieldError}
            onToggleFeature={toggleFeature}
            onChangeFeaturePrice={setFeaturePrice}
          />
        </div>

        <SubscriptionSummaryCard
          form={form}
          summary={summary}
          disabled={savingMode !== null}
          submitError={submitError}
          retainedDraftNumber={retainedDraftNumber}
          fieldError={fieldError}
          onUpdate={updateForm}
        />
      </div>

      <footer className="sub-config-footer" aria-label="Subscription configuration actions">
        <span className="table-page__desc" style={{ marginTop: 0 }}>
          {summary.hasValidationErrors && touched
            ? "Resolve the highlighted validation fields before saving."
            : "Review subscription details and pricing before saving or generating a quotation."}
        </span>
        <div className="sub-config-footer__actions">
          <Button
            variant="secondary"
            size="md"
            onClick={handleCancelClick}
            disabled={savingMode !== null}
          >
            Cancel
          </Button>
          <Button
            variant="secondary"
            size="md"
            leadingIcon={Save}
            loading={savingMode === "draft"}
            disabled={savingMode !== null}
            onClick={() => void handlePersist("draft")}
          >
            Save as Draft
          </Button>
          <Button
            variant="primary"
            size="md"
            leadingIcon={FileText}
            loading={savingMode === "quotation"}
            disabled={savingMode !== null}
            onClick={() => void handlePersist("quotation")}
          >
            Generate Quotation
          </Button>
        </div>
      </footer>

      {confirmCancelOpen && (
        <SConfirmModal
          title="Discard subscription configuration?"
          message="Your unsaved subscription configuration changes will be lost."
          confirmLabel="Discard changes"
          danger
          onClose={() => setConfirmCancelOpen(false)}
          onConfirm={() => {
            setConfirmCancelOpen(false);
            goBackToListing();
          }}
        />
      )}
    </main>
  );
}
