import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { ArrowLeft, CreditCard, FileText, Save } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../../components/buttons/Button";
import { AppTextField } from "../../components/forms/AppTextField";
import { AppSelectField } from "../../components/forms/AppSelectField";
import { SToggle } from "../../components/forms/SToggle";
import { SConfirmModal } from "../../components/modals/SConfirmModal";
import {
  ADDITIONAL_FEATURES,
  BILLING_CYCLE_OPTIONS,
  CONFIG_RESOURCES,
  calculateSubscriptionSummary,
  createEmptySubscriptionConfigForm,
  formatBdtMinor,
  prepareSubscriptionQuotePayload,
  type AdditionalFeatureKey,
  type ConfigResourceKey,
  type SubscriptionBillingCycle,
  type SubscriptionConfigForm,
} from "../../services/saas/subscriptionManagement";
import {
  assertSavedQuote,
  subscriptionAction,
  type SavedQuote,
  type SubscriptionDirectory,
} from "../../services/saas/subscriptionQuotes";
import { listCompanies, type CompanySummary } from "../../services/saas/companyDirectory";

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
            "Draft quote was saved in SQL, but quotation issuance was not confirmed. Review the record in Subscriptions.",
          );
        }
        toast.success("Quotation generated and issued in SQL");
        if (onSaved) {
          onSaved(issuedQuote);
        } else {
          navigate("/subscribers/overview");
        }
        return;
      }

      toast.success("Subscription draft saved in SQL");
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
            ? "Unable to generate quotation in SQL"
            : "Unable to save subscription draft in SQL",
      );
    } finally {
      setSavingMode(null);
    }
  };

  const fieldError = (key: string): string | undefined =>
    touched || form.companyName || form.subscriptionName ? summary.fieldErrors[key] : undefined;

  return (
    <main className="sub-config-page">
      {/* Header */}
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

      {/* Two-Column Workspace */}
      <div className="sub-config-layout">
        {/* Left Column: Subscription Info, Resources, Additional Features */}
        <div className="sub-config-left">
          {/* Subscription Information */}
          <section className="sub-card" aria-labelledby="sub-info-heading">
            <div className="sub-card__header">
              <div>
                <h2 id="sub-info-heading" className="sub-card__title">
                  Subscription information
                </h2>
                <p className="sub-card__subtitle">
                  Subscriber organization identity and billing cadence.
                </p>
              </div>
            </div>

            <div className="sub-form-grid">
              <div className="sub-form-grid__span">
                <AppTextField
                  id="sub-company-name"
                  label="Company Name"
                  value={form.companyName}
                  onChange={(v) => updateForm((prev) => ({ ...prev, companyName: v }))}
                  placeholder="Enter registered company name"
                  required
                  disabled={savingMode !== null}
                  error={touched ? summary.fieldErrors.companyName : undefined}
                />
                {companies.length > 0 && (
                  <div className="sub-company-pills" style={{ marginTop: 8 }} aria-label="Registered companies">
                    {companies.slice(0, 6).map((company) => (
                      <button
                        key={company.id}
                        type="button"
                        className="sub-company-pick-btn"
                        disabled={savingMode !== null}
                        onClick={() =>
                          updateForm((prev) => ({ ...prev, companyName: company.display_name }))
                        }
                      >
                        {company.display_name}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <AppTextField
                id="sub-plan-name"
                label="Subscription Name"
                value={form.subscriptionName}
                onChange={(v) => updateForm((prev) => ({ ...prev, subscriptionName: v }))}
                placeholder="e.g., Enterprise Governance Plan"
                required
                disabled={savingMode !== null}
                error={touched ? summary.fieldErrors.subscriptionName : undefined}
              />

              <AppTextField
                id="sub-contact-email"
                label="Company Contact Email"
                value={form.contactEmail}
                onChange={(v) => updateForm((prev) => ({ ...prev, contactEmail: v }))}
                placeholder="billing@company.com"
                required
                disabled={savingMode !== null}
                error={touched ? summary.fieldErrors.contactEmail : undefined}
                helper="Required for SQL quotation generation"
              />

              <AppSelectField
                id="sub-billing-cycle"
                label="Billing Cycle"
                value={form.billingCycle}
                onChange={(v) =>
                  updateForm((prev) => ({
                    ...prev,
                    billingCycle: v as SubscriptionBillingCycle,
                  }))
                }
                options={BILLING_CYCLE_OPTIONS}
                required
                disabled={savingMode !== null}
              />

              <AppSelectField
                id="sub-quota-policy"
                label="Usage Policy"
                value={form.quotaPolicy}
                onChange={(v) =>
                  updateForm((prev) => ({
                    ...prev,
                    quotaPolicy: v as SubscriptionConfigForm["quotaPolicy"],
                  }))
                }
                options={[
                  { value: "soft", label: "Soft limit / alert" },
                  { value: "hard", label: "Hard limit" },
                ]}
                disabled={savingMode !== null}
              />

              {form.billingCycle === "Custom" && (
                <div className="sub-form-grid__span">
                  <AppTextField
                    id="sub-custom-cycle-days"
                    label="Custom Cycle Duration (Days)"
                    value={form.customCycleDays}
                    onChange={(v) => updateForm((prev) => ({ ...prev, customCycleDays: v }))}
                    inputMode="numeric"
                    required
                    disabled={savingMode !== null}
                    error={touched ? summary.fieldErrors.customCycleDays : undefined}
                  />
                </div>
              )}
            </div>
          </section>

          {/* Resource Configuration */}
          <section className="sub-card" aria-labelledby="sub-resources-heading">
            <div className="sub-card__header">
              <div>
                <h2 id="sub-resources-heading" className="sub-card__title">
                  Resource configuration
                </h2>
                <p className="sub-card__subtitle">
                  Specify allocated units and negotiated unit price (৳) for each resource.
                </p>
              </div>
            </div>

            <div className="sub-resource-list">
              {CONFIG_RESOURCES.map((resource) => {
                const state = form.resources[resource.key];
                const line = summary.resourceLines.find((l) => l.key === resource.key);
                return (
                  <div key={resource.key} className="sub-resource-row">
                    <div className="sub-resource-row__head">
                      <span className="sub-resource-row__title">{resource.label}</span>
                      <span className="sub-resource-row__total">
                        {line ? `${line.quantity.toLocaleString()} × ${formatBdtMinor(line.unitPriceMinor)} = ${formatBdtMinor(line.totalMinor)}` : "৳0.00"}
                      </span>
                    </div>
                    <div className="sub-resource-row__inputs">
                      <AppTextField
                        id={`sub-res-qty-${resource.key}`}
                        label={`Quantity (${resource.unitLabel})`}
                        value={state.quantity}
                        onChange={(v) => setResourceField(resource.key, "quantity", v)}
                        inputMode="numeric"
                        disabled={savingMode !== null}
                        error={fieldError(`resource.${resource.key}.quantity`)}
                      />
                      <AppTextField
                        id={`sub-res-price-${resource.key}`}
                        label={resource.priceLabel}
                        value={state.unitPrice}
                        onChange={(v) => setResourceField(resource.key, "unitPrice", v)}
                        inputMode="decimal"
                        disabled={savingMode !== null}
                        error={fieldError(`resource.${resource.key}.unitPrice`)}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Additional Features */}
          <section className="sub-card" aria-labelledby="sub-features-heading">
            <div className="sub-card__header">
              <div>
                <h2 id="sub-features-heading" className="sub-card__title">
                  Additional features
                </h2>
                <p className="sub-card__subtitle">
                  Enable optional capabilities and configure flat cycle charges (৳) where applicable.
                </p>
              </div>
            </div>

            <div className="sub-feature-list">
              {ADDITIONAL_FEATURES.map((feature) => {
                const state = form.features[feature.key];
                return (
                  <div
                    key={feature.key}
                    className={`sub-feature-row${state.enabled ? " sub-feature-row--enabled" : ""}`}
                  >
                    <div className="sub-feature-row__info">
                      <SToggle
                        id={`sub-feat-${feature.key}`}
                        label={feature.label}
                        checked={state.enabled}
                        onChange={(checked) => toggleFeature(feature.key, checked)}
                      />
                      <span className="sub-feature-row__desc">{feature.description}</span>
                    </div>
                    {state.enabled && (
                      <div className="sub-feature-row__price">
                        <AppTextField
                          id={`sub-feat-price-${feature.key}`}
                          label="Charge (৳)"
                          value={state.price}
                          onChange={(v) => setFeaturePrice(feature.key, v)}
                          inputMode="decimal"
                          compact
                          disabled={savingMode !== null}
                          error={fieldError(`feature.${feature.key}.price`)}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        </div>

        {/* Right Column: Dynamic Subscription Summary */}
        <aside className="sub-config-right" aria-label="Dynamic subscription summary">
          <div className="sub-card">
            <div className="sub-card__header">
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <CreditCard size={19} aria-hidden="true" style={{ color: "var(--color-primary)" }} />
                <div>
                  <h2 className="sub-card__title">Dynamic subscription summary</h2>
                  <p className="sub-card__subtitle">
                    {form.billingCycle === "Custom"
                      ? `Custom (${form.customCycleDays || "—"} days)`
                      : form.billingCycle}{" "}
                    billing · Currency ৳ (BDT)
                  </p>
                </div>
              </div>
            </div>

            {/* Individual resource costs */}
            <div className="sub-summary-section" aria-label="Individual resource costs">
              <span className="sub-summary-section__label">Resource costs</span>
              {summary.resourceLines.map((line) => (
                <div key={line.key} className="sub-summary-line">
                  <div className="sub-summary-line__name">
                    <span>{line.label}</span>
                    <span className="sub-summary-line__meta">
                      {line.quantity.toLocaleString()} {line.unitLabel} × {formatBdtMinor(line.unitPriceMinor)}
                    </span>
                  </div>
                  <span className="sub-summary-line__value">{formatBdtMinor(line.totalMinor)}</span>
                </div>
              ))}
            </div>

            {/* Additional feature charges, where configured */}
            {summary.configuredFeatures.length > 0 && (
              <>
                <hr className="sub-summary-divider" />
                <div className="sub-summary-section" aria-label="Additional feature charges">
                  <span className="sub-summary-section__label">Additional feature charges</span>
                  {summary.configuredFeatures.map((feat) => (
                    <div key={feat.key} className="sub-summary-line">
                      <span className="sub-summary-line__name">{feat.label}</span>
                      <span className="sub-summary-line__value">
                        {formatBdtMinor(feat.priceMinor)}
                      </span>
                    </div>
                  ))}
                </div>
              </>
            )}

            <hr className="sub-summary-divider" />

            {/* Discount & VAT inputs */}
            <div className="sub-summary-rates">
              <AppTextField
                id="sub-discount-pct"
                label="Discount (%)"
                value={form.discountPercent}
                onChange={(v) => updateForm((prev) => ({ ...prev, discountPercent: v }))}
                inputMode="decimal"
                compact
                disabled={savingMode !== null}
                error={fieldError("discountPercent")}
              />
              <AppTextField
                id="sub-vat-pct"
                label="VAT (%)"
                value={form.vatPercent}
                onChange={(v) => updateForm((prev) => ({ ...prev, vatPercent: v }))}
                inputMode="decimal"
                compact
                disabled={savingMode !== null}
                error={fieldError("vatPercent")}
              />
            </div>

            {/* Totals breakdown */}
            <div className="sub-summary-section">
              <div className="sub-summary-line">
                <span>Subtotal</span>
                <span className="sub-summary-line__value" data-testid="summary-subtotal">
                  {formatBdtMinor(summary.subtotalMinor)}
                </span>
              </div>
              <div className="sub-summary-line">
                <span>Discount ({summary.discountPercent.toFixed(2).replace(/\.00$/, "")}%)</span>
                <span className="sub-summary-line__value" data-testid="summary-discount">
                  -{formatBdtMinor(summary.discountMinor)}
                </span>
              </div>
              <div className="sub-summary-line">
                <span>VAT ({summary.vatPercent.toFixed(2).replace(/\.00$/, "")}%)</span>
                <span className="sub-summary-line__value" data-testid="summary-vat">
                  {formatBdtMinor(summary.vatMinor)}
                </span>
              </div>
            </div>

            <div className="sub-summary-total-box">
              <span className="sub-summary-total-box__label">Total subscription amount</span>
              <strong className="sub-summary-total-box__value" data-testid="summary-total">
                {formatBdtMinor(summary.totalMinor)}
              </strong>
            </div>

            {(form.billingCycle === "Quarterly" || form.billingCycle === "Custom") && (
              <p className="sub-info-note">
                Live pricing preview is active for {form.billingCycle} cycles. Verified Supabase SQL persistence currently supports Monthly and Yearly quotation contracts.
              </p>
            )}

            {submitError && (
              <div className="sub-alert" role="alert">
                {submitError}
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* Footer Actions */}
      <footer className="sub-config-footer" aria-label="Subscription configuration actions">
        <span className="table-page__desc" style={{ marginTop: 0 }}>
          {summary.hasValidationErrors && touched
            ? "Resolve the highlighted validation fields before saving."
            : "Quotations are persisted and verified in Supabase SQL."}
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
