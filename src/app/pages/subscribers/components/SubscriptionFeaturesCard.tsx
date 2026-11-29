import React from "react";
import { AppTextField } from "../../../components/forms/AppTextField";
import { SToggle } from "../../../components/forms/SToggle";
import {
  ADDITIONAL_FEATURES,
  type AdditionalFeatureKey,
  type SubscriptionConfigForm,
} from "../../../services/saas/subscriptionManagement";

interface SubscriptionFeaturesCardProps {
  form: SubscriptionConfigForm;
  disabled: boolean;
  fieldError: (key: string) => string | undefined;
  onToggleFeature: (key: AdditionalFeatureKey, enabled: boolean) => void;
  onChangeFeaturePrice: (key: AdditionalFeatureKey, price: string) => void;
}

export function SubscriptionFeaturesCard({
  form,
  disabled,
  fieldError,
  onToggleFeature,
  onChangeFeaturePrice,
}: SubscriptionFeaturesCardProps) {
  return (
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
                  onChange={(checked) => onToggleFeature(feature.key, checked)}
                />
                <span className="sub-feature-row__desc">{feature.description}</span>
              </div>
              {state.enabled && (
                <div className="sub-feature-row__price">
                  <AppTextField
                    id={`sub-feat-price-${feature.key}`}
                    label="Charge (৳)"
                    value={state.price}
                    onChange={(v) => onChangeFeaturePrice(feature.key, v)}
                    inputMode="decimal"
                    compact
                    disabled={disabled}
                    error={fieldError(`feature.${feature.key}.price`)}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
