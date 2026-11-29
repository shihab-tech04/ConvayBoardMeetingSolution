import type { PriceMetric } from "./subscriptionQuotes";
import {
  calculateSubscriptionSummary,
  type ConfigResourceKey,
  type ResourceCostLine,
  type SubscriptionConfigForm,
  type SubscriptionSummary,
} from "./subscriptionPricing";

export const createEmptySubscriptionConfigForm = (): SubscriptionConfigForm => ({
  companyName: "",
  contactEmail: "",
  subscriptionName: "",
  billingCycle: "Monthly",
  customCycleDays: "30",
  quotaPolicy: "soft",
  resources: {
    users: { quantity: "0", unitPrice: "0.00" },
    meeting_minutes: { quantity: "0", unitPrice: "0.00" },
    recording_minutes: { quantity: "0", unitPrice: "0.00" },
    storage_gb: { quantity: "0", unitPrice: "0.00" },
  },
  features: {
    meeting_recording: { enabled: false, price: "0.00" },
    transcription: { enabled: false, price: "0.00" },
    ai_meeting_summary: { enabled: false, price: "0.00" },
    ai_action_items: { enabled: false, price: "0.00" },
    ai_assisted_meeting_minutes: { enabled: false, price: "0.00" },
  },
  discountPercent: "0",
  vatPercent: "0",
});

export type VerifiedQuotePayload = {
  request_id: string;
  organization_name: string;
  contact_email: string;
  billing_cycle: "monthly" | "annually";
  currency: "BDT";
  quota_policy: "soft" | "hard";
  quantities: Record<PriceMetric, number>;
  rates_minor: Record<PriceMetric, number>;
  base_minor: number;
  discount_bps: number;
  tax_bps: number;
};

export type PersistencePreparationResult =
  | { ok: true; payload: VerifiedQuotePayload; summary: SubscriptionSummary }
  | { ok: false; error: string; summary: SubscriptionSummary };

export function prepareSubscriptionQuotePayload(
  form: SubscriptionConfigForm,
  requestId: string,
): PersistencePreparationResult {
  const summary = calculateSubscriptionSummary(form);

  if (summary.hasValidationErrors) {
    const firstMsg = Object.values(summary.fieldErrors)[0] ?? "Please resolve the highlighted fields before continuing.";
    return { ok: false, error: firstMsg, summary };
  }

  const emailTrim = form.contactEmail.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrim) || emailTrim.length > 254) {
    return {
      ok: false,
      error: "Company contact email is required to save or generate a quotation.",
      summary,
    };
  }

  if (form.billingCycle === "Quarterly" || form.billingCycle === "Custom") {
    return {
      ok: false,
      error: `${form.billingCycle} billing cycle is not yet supported for saving quotations. Select Monthly or Yearly to continue.`,
      summary,
    };
  }

  const apiBillingCycle: "monthly" | "annually" =
    form.billingCycle === "Yearly" ? "annually" : "monthly";

  const byKey = Object.fromEntries(summary.resourceLines.map((l) => [l.key, l])) as Record<
    ConfigResourceKey,
    ResourceCostLine
  >;

  const payload: VerifiedQuotePayload = {
    request_id: requestId,
    organization_name: form.companyName.trim(),
    contact_email: emailTrim,
    billing_cycle: apiBillingCycle,
    currency: "BDT",
    quota_policy: form.quotaPolicy,
    quantities: {
      users: byKey.users.quantity,
      meeting_minutes: byKey.meeting_minutes.quantity,
      recording_minutes: byKey.recording_minutes.quantity,
      storage_gb: byKey.storage_gb.quantity,
      participant_minutes: 0,
    },
    rates_minor: {
      users: byKey.users.unitPriceMinor,
      meeting_minutes: byKey.meeting_minutes.unitPriceMinor,
      recording_minutes: byKey.recording_minutes.unitPriceMinor,
      storage_gb: byKey.storage_gb.unitPriceMinor,
      participant_minutes: 0,
    },
    base_minor: summary.featuresSubtotalMinor,
    discount_bps: summary.discountBps,
    tax_bps: summary.vatBps,
  };

  return { ok: true, payload, summary };
}
