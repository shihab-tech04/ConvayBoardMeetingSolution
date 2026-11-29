import type { BillingCurrency } from "./subscriptionQuotes";

export type SubscriptionBillingCycle = "Monthly" | "Quarterly" | "Yearly" | "Custom";

export const BILLING_CYCLE_OPTIONS: Array<{ value: SubscriptionBillingCycle; label: string }> = [
  { value: "Monthly", label: "Monthly" },
  { value: "Quarterly", label: "Quarterly" },
  { value: "Yearly", label: "Yearly" },
  { value: "Custom", label: "Custom" },
];

export const CONFIG_RESOURCES = [
  { key: "users" as const, label: "Number of users", unitLabel: "user", priceLabel: "Unit price (৳ / user)" },
  { key: "meeting_minutes" as const, label: "Meeting minutes", unitLabel: "minute", priceLabel: "Unit price (৳ / minute)" },
  { key: "recording_minutes" as const, label: "Recording minutes", unitLabel: "minute", priceLabel: "Unit price (৳ / minute)" },
  { key: "storage_gb" as const, label: "Storage capacity (GB)", unitLabel: "GB", priceLabel: "Unit price (৳ / GB)" },
] as const;

export type ConfigResourceKey = (typeof CONFIG_RESOURCES)[number]["key"];

export const ADDITIONAL_FEATURES = [
  { key: "meeting_recording" as const, label: "Meeting recording", description: "Cloud meeting recording capture and archival playback" },
  { key: "transcription" as const, label: "Transcription", description: "Automated verbatim meeting speech-to-text transcripts" },
  { key: "ai_meeting_summary" as const, label: "AI meeting summary", description: "Structured post-meeting executive summary generation" },
  { key: "ai_action_items" as const, label: "AI action items", description: "Automated extraction of assigned tasks and follow-ups" },
  { key: "ai_assisted_meeting_minutes" as const, label: "AI-assisted meeting minutes", description: "Assisted drafting for formal board meeting minutes" },
] as const;

export type AdditionalFeatureKey = (typeof ADDITIONAL_FEATURES)[number]["key"];

export interface ResourceInputState {
  quantity: string;
  unitPrice: string;
}

export interface FeatureInputState {
  enabled: boolean;
  price: string;
}

export const SUPPORTED_PERSISTED_BILLING_CYCLES = ["Monthly", "Yearly"] as const;
export const CUSTOM_CYCLE_MIN_DAYS = 1;
export const CUSTOM_CYCLE_MAX_DAYS = 3650;

export interface SubscriptionConfigForm {
  companyId: string | null;
  companyName: string;
  contactEmail: string;
  subscriptionName: string;
  billingCycle: SubscriptionBillingCycle;
  customCycleDays: string;
  quotaPolicy: "soft" | "hard";
  resources: Record<ConfigResourceKey, ResourceInputState>;
  features: Record<AdditionalFeatureKey, FeatureInputState>;
  discountPercent: string;
  vatPercent: string;
}

export interface ResourceCostLine {
  key: ConfigResourceKey;
  label: string;
  unitLabel: string;
  quantity: number;
  unitPriceMinor: number;
  totalMinor: number;
  valid: boolean;
}

export interface FeatureCostLine {
  key: AdditionalFeatureKey;
  label: string;
  enabled: boolean;
  priceMinor: number;
  valid: boolean;
}

export interface SubscriptionSummary {
  resourceLines: ResourceCostLine[];
  featureLines: FeatureCostLine[];
  configuredFeatures: FeatureCostLine[];
  resourcesSubtotalMinor: number;
  featuresSubtotalMinor: number;
  subtotalMinor: number;
  discountPercent: number;
  discountBps: number;
  discountMinor: number;
  taxableMinor: number;
  vatPercent: number;
  vatBps: number;
  vatMinor: number;
  totalMinor: number;
  fieldErrors: Record<string, string>;
  hasValidationErrors: boolean;
  isValidForDraft: boolean;
  isValidForQuotation: boolean;
}

const MAX_MINOR_UNITS = 10_000_000_000;

function groupThousands(intDigits: string): string {
  return intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Formats minor units (paisa) as BDT with ৳ symbol and 2-decimal precision. */
export function formatBdtMinor(minor: number): string {
  const safe = Number.isFinite(minor) ? Math.round(minor) : 0;
  const negative = safe < 0;
  const abs = Math.abs(safe);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, "0");
  return `${negative ? "-" : ""}৳${groupThousands(String(whole))}.${frac}`;
}

/** ASCII currency formatter safe for Helvetica WinAnsi PDF generation. */
export function formatPdfMoney(minor: number, currency: BillingCurrency = "BDT"): string {
  const safe = Number.isFinite(minor) ? Math.round(minor) : 0;
  const negative = safe < 0;
  const abs = Math.abs(safe);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, "0");
  const code = currency === "USD" ? "USD " : "BDT ";
  return `${negative ? "-" : ""}${code}${groupThousands(String(whole))}.${frac}`;
}

export function formatSubscriptionMoney(minor: number, currency: BillingCurrency = "BDT"): string {
  if (currency === "BDT") return formatBdtMinor(minor);
  const safe = Number.isFinite(minor) ? minor / 100 : 0;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(safe);
}

export function parseMoneyMinorInput(raw: string): { minor: number | null; error: string | null } {
  const trimmed = raw.trim();
  if (trimmed === "") return { minor: 0, error: null };
  if (trimmed.startsWith("-")) return { minor: null, error: "Amount cannot be negative" };
  if (!/^[0-9]{1,8}(?:\.[0-9]{1,2})?$/.test(trimmed)) {
    return { minor: null, error: "Enter a non-negative price with up to 2 decimals" };
  }
  const [whole, frac = ""] = trimmed.split(".");
  const minor = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  if (!Number.isSafeInteger(minor) || minor > 1_000_000_000) {
    return { minor: null, error: "Amount exceeds allowed limit" };
  }
  return { minor, error: null };
}

export function parseQuantityInput(raw: string, max = 1_000_000): { value: number | null; error: string | null } {
  const trimmed = raw.trim();
  if (trimmed === "") return { value: 0, error: null };
  if (trimmed.startsWith("-")) return { value: null, error: "Quantity cannot be negative" };
  if (!/^[0-9]{1,7}$/.test(trimmed)) return { value: null, error: "Enter a whole number" };
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num > max) {
    return { value: null, error: `Quantity cannot exceed ${max.toLocaleString()}` };
  }
  return { value: num, error: null };
}

export function parsePercentInputBps(raw: string): { bps: number | null; percent: number; error: string | null } {
  const trimmed = raw.trim();
  if (trimmed === "") return { bps: 0, percent: 0, error: null };
  if (trimmed.startsWith("-")) return { bps: null, percent: 0, error: "Percentage cannot be negative" };
  if (!/^[0-9]{1,3}(?:\.[0-9]{1,2})?$/.test(trimmed)) {
    return { bps: null, percent: 0, error: "Enter 0 to 100 (up to 2 decimals)" };
  }
  const [whole, frac = ""] = trimmed.split(".");
  const bps = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  if (!Number.isSafeInteger(bps) || bps > 10_000) {
    return { bps: null, percent: 0, error: "Percentage cannot exceed 100%" };
  }
  return { bps, percent: bps / 100, error: null };
}

export function calculateSubscriptionSummary(form: SubscriptionConfigForm): SubscriptionSummary {
  const fieldErrors: Record<string, string> = {};
  if (
    form.companyId !== null &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(form.companyId)
  ) {
    fieldErrors.companyId = "Selected registered company identifier is invalid";
  }
  const companyTrim = form.companyName.trim();
  if (!companyTrim) fieldErrors.companyName = "Company name is required";
  else if (companyTrim.length < 3 || companyTrim.length > 160) fieldErrors.companyName = "Company name must be 3–160 characters";

  const subTrim = form.subscriptionName.trim();
  if (!subTrim) fieldErrors.subscriptionName = "Subscription name is required";
  else if (subTrim.length < 2 || subTrim.length > 120) fieldErrors.subscriptionName = "Subscription name must be 2–120 characters";

  const emailTrim = form.contactEmail.trim();
  if (emailTrim && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrim) || emailTrim.length > 254)) {
    fieldErrors.contactEmail = "Enter a valid company contact email";
  }
  if (form.billingCycle === "Custom") {
    const daysParsed = parseQuantityInput(form.customCycleDays || "0", CUSTOM_CYCLE_MAX_DAYS);
    if (daysParsed.error || (daysParsed.value ?? 0) < CUSTOM_CYCLE_MIN_DAYS) {
      fieldErrors.customCycleDays = `Enter custom cycle duration (${CUSTOM_CYCLE_MIN_DAYS}–${CUSTOM_CYCLE_MAX_DAYS} days)`;
    }
  }

  const resourceLines: ResourceCostLine[] = CONFIG_RESOURCES.map((meta) => {
    const input = form.resources[meta.key];
    const qtyRes = parseQuantityInput(input.quantity);
    const priceRes = parseMoneyMinorInput(input.unitPrice);
    if (qtyRes.error) fieldErrors[`resource.${meta.key}.quantity`] = qtyRes.error;
    if (priceRes.error) fieldErrors[`resource.${meta.key}.unitPrice`] = priceRes.error;
    const quantity = qtyRes.value ?? 0;
    const unitPriceMinor = priceRes.minor ?? 0;
    const product = quantity * unitPriceMinor;
    const valid = !qtyRes.error && !priceRes.error && Number.isSafeInteger(product) && product <= MAX_MINOR_UNITS;
    if (!qtyRes.error && !priceRes.error && !valid) fieldErrors[`resource.${meta.key}.unitPrice`] = "Line total exceeds maximum supported amount";
    return { key: meta.key, label: meta.label, unitLabel: meta.unitLabel, quantity, unitPriceMinor, totalMinor: valid ? product : 0, valid };
  });

  const featureLines: FeatureCostLine[] = ADDITIONAL_FEATURES.map((meta) => {
    const input = form.features[meta.key];
    if (!input.enabled) return { key: meta.key, label: meta.label, enabled: false, priceMinor: 0, valid: true };
    const priceRes = parseMoneyMinorInput(input.price);
    if (priceRes.error) fieldErrors[`feature.${meta.key}.price`] = priceRes.error;
    return { key: meta.key, label: meta.label, enabled: true, priceMinor: priceRes.minor ?? 0, valid: !priceRes.error };
  });

  const configuredFeatures = featureLines.filter((f) => f.enabled);
  const discountRes = parsePercentInputBps(form.discountPercent);
  if (discountRes.error) fieldErrors.discountPercent = discountRes.error;
  const vatRes = parsePercentInputBps(form.vatPercent);
  if (vatRes.error) fieldErrors.vatPercent = vatRes.error;

  const resourcesSubtotalMinor = resourceLines.reduce((sum, l) => sum + l.totalMinor, 0);
  const featuresSubtotalMinor = configuredFeatures.reduce((sum, f) => sum + f.priceMinor, 0);
  const subtotalMinor = resourcesSubtotalMinor + featuresSubtotalMinor;
  const discountBps = discountRes.bps ?? 0;
  const vatBps = vatRes.bps ?? 0;
  const discountMinor = Math.round((subtotalMinor * discountBps) / 10_000);
  const taxableMinor = Math.max(0, subtotalMinor - discountMinor);
  const vatMinor = Math.round((taxableMinor * vatBps) / 10_000);
  const totalMinor = taxableMinor + vatMinor;
  if (!Number.isSafeInteger(totalMinor) || totalMinor > MAX_MINOR_UNITS) {
    fieldErrors.total = "Total subscription amount exceeds maximum supported value";
  }

  const hasValidationErrors = Object.keys(fieldErrors).length > 0;
  const hasContactEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrim) && emailTrim.length <= 254;

  return {
    resourceLines, featureLines, configuredFeatures,
    resourcesSubtotalMinor, featuresSubtotalMinor, subtotalMinor,
    discountPercent: discountRes.percent, discountBps, discountMinor,
    taxableMinor, vatPercent: vatRes.percent, vatBps, vatMinor, totalMinor,
    fieldErrors, hasValidationErrors,
    isValidForDraft: !hasValidationErrors,
    isValidForQuotation: !hasValidationErrors && hasContactEmail,
  };
}
