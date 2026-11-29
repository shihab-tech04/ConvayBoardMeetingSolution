import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { ArrowLeft, FileText, Save } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../../components/buttons/Button";
import { SConfirmModal } from "../../components/modals/SConfirmModal";
import {
  calculateSubscriptionSummary,
  createEmptySubscriptionConfigForm,
  prepareSubscriptionQuotePayload,
  type AdditionalFeatureKey,
  type ConfigResourceKey,
  type SubscriptionConfigForm,
} from "../../services/saas/subscriptionManagement";
import {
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
    if (savingMode) return;
    if (touched) {
      setConfirmCancelOpen(true);
      return;
    }
    goBackToListing();
  };

  const handlePersist = async (mode: "draft" | "quotation") => {
    if (savingMode) return;
    setTouched(true);
    setSubmitError("");

    const prep = prepareSubscriptionQuotePayload(form, requestId);
    if (!prep.ok) {
      setSubmitError(prep.error);
      return;
    }

    setSavingMode(mode);
    try {
      const created = await subscriptionAction<{ quote?: SavedQuote }>(
        "create_quote",
        prep.payload as unknown as Record<string, unknown>,
      );
      const afterCreate = await subscriptionAction<SubscriptionDirectory>("list");
      const savedQuote = assertSavedQuote(created, prep.payload, afterCreate);

      if (mode === "quotation") {
        await subscriptionAction("issue_quote", {
          quote_id: savedQuote.id,
          expected_revision: savedQuote.revision,
        });
        const afterIssue = await subscriptionAction<SubscriptionDirectory>("list");
        const issuedQuote = afterIssue.quotes.find((q) => q.id === savedQuote.id);
        if (!issuedQuote || issuedQuote.status !== "issued") {
          throw new Error(
            "Subscription draft was saved, but quotation issuance was not confirmed. Review the record in Subscriptions.",
          );
        }
        toast.success("Quotation generated and issued");
        if (onSaved) {
          onSaved(issuedQuote);
        } else {
          navigate(`/subscribers/overview/quotations/${issuedQuote.id}`, {
            state: {
              quote: issuedQuote,
              invoice: null,
              configuredFeatures: summary.configuredFeatures,
              subscriptionName: form.subscriptionName.trim(),
            },
          });
        }
        return;
      }

      toast.success("Subscription draft saved");
      if (onSaved) {
        onSaved(savedQuote);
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
      setSavingMode(null);
    }
  };

  const fieldError = (key: string): string | undefined =>
    touched || form.companyName || form.subscriptionName ? summary.fieldErrors[key] : undefined;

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
