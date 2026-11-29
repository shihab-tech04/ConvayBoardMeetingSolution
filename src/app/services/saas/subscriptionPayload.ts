import type { PriceMetric } from "./subscriptionQuotes";
import {
  calculateSubscriptionSummary,
  type AdditionalFeatureKey,
  type ConfigResourceKey,
  type ResourceCostLine,
  type SubscriptionConfigForm,
  type SubscriptionSummary,
} from "./subscriptionPricing";

export const createEmptySubscriptionConfigForm = (): SubscriptionConfigForm => ({
  companyId: null,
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

/** Current SQL-verified payload accepted by `public.convay_subscription_manage('create_quote', ...)`. */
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

/**
 * Proposed Cycle 05 durable SQL/RPC extension contract (for backend implementation).
 * Frontend MUST NOT emit these unsupported keys to `create_quote` until SQL supports them.
 */
export interface ProposedQuoteFeatureItem {
  key: AdditionalFeatureKey;
  label: string;
  enabled: boolean;
  price_minor: number;
}

export interface ProposedDurableQuotePayload {
  request_id: string;
  company_id: string | null;
  organization_name: string;
  subscription_name: string;
  contact_email: string;
  billing_cycle: "monthly" | "quarterly" | "annually" | "custom";
  custom_cycle_days: number | null;
  currency: "BDT";
  quota_policy: "soft" | "hard";
  quantities: Record<PriceMetric, number>;
  rates_minor: Record<PriceMetric, number>;
  features: ProposedQuoteFeatureItem[];
  base_minor: number;
  discount_bps: number;
  tax_bps: number;
}

export interface ProposedQuoteByIdRequest {
  quote_id: string;
}

export interface ProposedDirectoryPageRequest {
  limit: number;
  offset: number;
  status_filter?: string;
}

export type UnpersistedConfigField =
  | "company_id"
  | "subscription_name"
  | "itemized_features";

export function getUnpersistedConfigurationFields(
  form: SubscriptionConfigForm,
  summary: SubscriptionSummary,
): UnpersistedConfigField[] {
  const fields: UnpersistedConfigField[] = [];
  if (form.companyId) fields.push("company_id");
  if (form.subscriptionName.trim()) fields.push("subscription_name");
  if (summary.configuredFeatures.length > 0) fields.push("itemized_features");
  return fields;
}

export function buildProposedDurableQuotePayload(
  form: SubscriptionConfigForm,
  requestId: string,
): { ok: true; payload: ProposedDurableQuotePayload; summary: SubscriptionSummary } | { ok: false; error: string; summary: SubscriptionSummary } {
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
  const byKey = Object.fromEntries(summary.resourceLines.map((l) => [l.key, l])) as Record<
    ConfigResourceKey,
    ResourceCostLine
  >;
  const apiCycle: ProposedDurableQuotePayload["billing_cycle"] =
    form.billingCycle === "Yearly"
      ? "annually"
      : form.billingCycle === "Quarterly"
        ? "quarterly"
        : form.billingCycle === "Custom"
          ? "custom"
          : "monthly";
  const customDays = apiCycle === "custom" ? Number(form.customCycleDays.trim()) : null;

  return {
    ok: true,
    summary,
    payload: {
      request_id: requestId,
      company_id: form.companyId,
      organization_name: form.companyName.trim(),
      subscription_name: form.subscriptionName.trim(),
      contact_email: emailTrim,
      billing_cycle: apiCycle,
      custom_cycle_days: customDays,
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
      features: summary.featureLines.map((f) => ({
        key: f.key,
        label: f.label,
        enabled: f.enabled,
        price_minor: f.priceMinor,
      })),
      base_minor: summary.featuresSubtotalMinor,
      discount_bps: summary.discountBps,
      tax_bps: summary.vatBps,
    },
  };
}

export function serializeVerifiedQuoteInput(payload: VerifiedQuotePayload): string {
  const { request_id: _req, ...rest } = payload;
  return JSON.stringify(rest);
}

export type PersistencePreparationResult =
  | {
      ok: true;
      payload: VerifiedQuotePayload;
      summary: SubscriptionSummary;
      unpersistedFields: UnpersistedConfigField[];
    }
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

  return {
    ok: true,
    payload,
    summary,
    unpersistedFields: getUnpersistedConfigurationFields(form, summary),
  };
}
