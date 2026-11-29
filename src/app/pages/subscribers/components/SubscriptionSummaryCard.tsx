import { CreditCard } from "lucide-react";
import { AppTextField } from "../../../components/forms/AppTextField";
import {
  formatBdtMinor,
  type SubscriptionConfigForm,
  type SubscriptionSummary,
} from "../../../services/saas/subscriptionManagement";

interface SubscriptionSummaryCardProps {
  form: SubscriptionConfigForm;
  summary: SubscriptionSummary;
  disabled: boolean;
  submitError: string;
  fieldError: (key: string) => string | undefined;
  onUpdate: (updater: (prev: SubscriptionConfigForm) => SubscriptionConfigForm) => void;
}

export function SubscriptionSummaryCard({
  form,
  summary,
  disabled,
  submitError,
  fieldError,
  onUpdate,
}: SubscriptionSummaryCardProps) {
  return (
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

        <div className="sub-summary-rates">
          <AppTextField
            id="sub-discount-pct"
            label="Discount (%)"
            value={form.discountPercent}
            onChange={(v) => onUpdate((prev) => ({ ...prev, discountPercent: v }))}
            inputMode="decimal"
            compact
            disabled={disabled}
            error={fieldError("discountPercent")}
          />
          <AppTextField
            id="sub-vat-pct"
            label="VAT (%)"
            value={form.vatPercent}
            onChange={(v) => onUpdate((prev) => ({ ...prev, vatPercent: v }))}
            inputMode="decimal"
            compact
            disabled={disabled}
            error={fieldError("vatPercent")}
          />
        </div>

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
            Live pricing preview is shown for {form.billingCycle} cycles. Saving and issuing quotations currently supports Monthly and Yearly billing cycles.
          </p>
        )}

        {submitError && (
          <div className="sub-alert" role="alert">
            {submitError}
          </div>
        )}
      </div>
    </aside>
  );
}
