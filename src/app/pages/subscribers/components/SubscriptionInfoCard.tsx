import { AppSelectField } from "../../../components/forms/AppSelectField";
import { AppTextField } from "../../../components/forms/AppTextField";
import {
  BILLING_CYCLE_OPTIONS,
  type SubscriptionBillingCycle,
  type SubscriptionConfigForm,
  type SubscriptionSummary,
} from "../../../services/saas/subscriptionManagement";
import type { CompanySummary } from "../../../services/saas/companyDirectory";

interface SubscriptionInfoCardProps {
  form: SubscriptionConfigForm;
  summary: SubscriptionSummary;
  companies: CompanySummary[];
  touched: boolean;
  disabled: boolean;
  onUpdate: (updater: (prev: SubscriptionConfigForm) => SubscriptionConfigForm) => void;
}

export function SubscriptionInfoCard({
  form,
  summary,
  companies,
  touched,
  disabled,
  onUpdate,
}: SubscriptionInfoCardProps) {
  return (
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
            onChange={(v) => onUpdate((prev) => ({ ...prev, companyName: v }))}
            placeholder="Enter registered company name"
            required
            disabled={disabled}
            error={touched ? summary.fieldErrors.companyName : undefined}
          />
          {companies.length > 0 && (
            <div className="sub-company-pills" style={{ marginTop: 8 }} aria-label="Registered companies">
              {companies.slice(0, 6).map((company) => (
                <button
                  key={company.id}
                  type="button"
                  className="sub-company-pick-btn"
                  disabled={disabled}
                  onClick={() =>
                    onUpdate((prev) => ({ ...prev, companyName: company.display_name }))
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
          onChange={(v) => onUpdate((prev) => ({ ...prev, subscriptionName: v }))}
          placeholder="e.g., Enterprise Governance Plan"
          required
          disabled={disabled}
          error={touched ? summary.fieldErrors.subscriptionName : undefined}
        />

        <AppTextField
          id="sub-contact-email"
          label="Company Contact Email"
          value={form.contactEmail}
          onChange={(v) => onUpdate((prev) => ({ ...prev, contactEmail: v }))}
          placeholder="billing@company.com"
          required
          disabled={disabled}
          error={touched ? summary.fieldErrors.contactEmail : undefined}
          helper="Required for quotation and billing correspondence"
        />

        <AppSelectField
          id="sub-billing-cycle"
          label="Billing Cycle"
          value={form.billingCycle}
          onChange={(v) =>
            onUpdate((prev) => ({
              ...prev,
              billingCycle: v as SubscriptionBillingCycle,
            }))
          }
          options={BILLING_CYCLE_OPTIONS}
          required
          disabled={disabled}
        />

        <AppSelectField
          id="sub-quota-policy"
          label="Usage Policy"
          value={form.quotaPolicy}
          onChange={(v) =>
            onUpdate((prev) => ({
              ...prev,
              quotaPolicy: v as SubscriptionConfigForm["quotaPolicy"],
            }))
          }
          options={[
            { value: "soft", label: "Soft limit / alert" },
            { value: "hard", label: "Hard limit" },
          ]}
          disabled={disabled}
        />

        {form.billingCycle === "Custom" && (
          <div className="sub-form-grid__span">
            <AppTextField
              id="sub-custom-cycle-days"
              label="Custom Cycle Duration (Days)"
              value={form.customCycleDays}
              onChange={(v) => onUpdate((prev) => ({ ...prev, customCycleDays: v }))}
              inputMode="numeric"
              required
              disabled={disabled}
              error={touched ? summary.fieldErrors.customCycleDays : undefined}
            />
          </div>
        )}
      </div>
    </section>
  );
}
