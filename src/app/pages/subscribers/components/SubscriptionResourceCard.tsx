import React from "react";
import { AppTextField } from "../../../components/forms/AppTextField";
import {
  CONFIG_RESOURCES,
  formatBdtMinor,
  type ConfigResourceKey,
  type SubscriptionConfigForm,
  type SubscriptionSummary,
} from "../../../services/saas/subscriptionManagement";

interface SubscriptionResourceCardProps {
  form: SubscriptionConfigForm;
  summary: SubscriptionSummary;
  disabled: boolean;
  fieldError: (key: string) => string | undefined;
  onChangeResource: (key: ConfigResourceKey, field: "quantity" | "unitPrice", value: string) => void;
}

export function SubscriptionResourceCard({
  form,
  summary,
  disabled,
  fieldError,
  onChangeResource,
}: SubscriptionResourceCardProps) {
  return (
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
                  {line
                    ? `${line.quantity.toLocaleString()} × ${formatBdtMinor(line.unitPriceMinor)} = ${formatBdtMinor(line.totalMinor)}`
                    : "৳0.00"}
                </span>
              </div>
              <div className="sub-resource-row__inputs">
                <AppTextField
                  id={`sub-res-qty-${resource.key}`}
                  label={`Quantity (${resource.unitLabel})`}
                  value={state.quantity}
                  onChange={(v) => onChangeResource(resource.key, "quantity", v)}
                  inputMode="numeric"
                  disabled={disabled}
                  error={fieldError(`resource.${resource.key}.quantity`)}
                />
                <AppTextField
                  id={`sub-res-price-${resource.key}`}
                  label={resource.priceLabel}
                  value={state.unitPrice}
                  onChange={(v) => onChangeResource(resource.key, "unitPrice", v)}
                  inputMode="decimal"
                  disabled={disabled}
                  error={fieldError(`resource.${resource.key}.unitPrice`)}
                />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
