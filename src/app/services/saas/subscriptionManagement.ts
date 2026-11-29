import type {
  BillingCurrency,
  PriceMetric,
  QuoteBreakdown,
  SavedInvoice,
  SavedQuote,
  SubscriptionDirectory,
} from "./subscriptionQuotes";

// ── Tabs & Status Types ──────────────────────────────────────────────────────

export type SubscriptionTabId =
  | "all"
  | "active"
  | "inactive"
  | "pending_activation"
  | "payment_due"
  | "expired";

export interface SubscriptionTabDef {
  id: SubscriptionTabId;
  label: string;
}

export const SUBSCRIPTION_TABS: SubscriptionTabDef[] = [
  { id: "all", label: "All Subscriptions" },
  { id: "active", label: "Active" },
  { id: "inactive", label: "Inactive" },
  { id: "pending_activation", label: "Pending Activation" },
  { id: "payment_due", label: "Payment Due" },
  { id: "expired", label: "Expired" },
];

export type SubscriptionLifecycleStatus =
  | "Active"
  | "Inactive"
  | "Pending Activation"
  | "Expired";

export type SubscriptionPaymentStatus =
  | "Paid"
  | "Payment Due"
  | "Unpaid"
  | "Partially Paid"
  | "Draft";

export type SubscriptionBillingCycle = "Monthly" | "Quarterly" | "Yearly" | "Custom";

export const BILLING_CYCLE_OPTIONS: Array<{ value: SubscriptionBillingCycle; label: string }> = [
  { value: "Monthly", label: "Monthly" },
  { value: "Quarterly", label: "Quarterly" },
  { value: "Yearly", label: "Yearly" },
  { value: "Custom", label: "Custom" },
];

// ── Resource & Feature Configuration Definitions ─────────────────────────────

export const CONFIG_RESOURCES = [
  {
    key: "users" as const,
    label: "Number of users",
    unitLabel: "user",
    priceLabel: "Unit price (৳ / user)",
  },
  {
    key: "meeting_minutes" as const,
    label: "Meeting minutes",
    unitLabel: "minute",
    priceLabel: "Unit price (৳ / minute)",
  },
  {
    key: "recording_minutes" as const,
    label: "Recording minutes",
    unitLabel: "minute",
    priceLabel: "Unit price (৳ / minute)",
  },
  {
    key: "storage_gb" as const,
    label: "Storage capacity (GB)",
    unitLabel: "GB",
    priceLabel: "Unit price (৳ / GB)",
  },
] as const;

export type ConfigResourceKey = (typeof CONFIG_RESOURCES)[number]["key"];

export const ADDITIONAL_FEATURES = [
  {
    key: "meeting_recording" as const,
    label: "Meeting recording",
    description: "Cloud meeting recording capture and archival playback",
  },
  {
    key: "transcription" as const,
    label: "Transcription",
    description: "Automated verbatim meeting speech-to-text transcripts",
  },
  {
    key: "ai_meeting_summary" as const,
    label: "AI meeting summary",
    description: "Structured post-meeting executive summary generation",
  },
  {
    key: "ai_action_items" as const,
    label: "AI action items",
    description: "Automated extraction of assigned tasks and follow-ups",
  },
  {
    key: "ai_assisted_meeting_minutes" as const,
    label: "AI-assisted meeting minutes",
    description: "Assisted drafting for formal board meeting minutes",
  },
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

export interface SubscriptionConfigForm {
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

// ── Currency Formatting & Monetary Parsing ───────────────────────────────────

const MAX_MINOR_UNITS = 10_000_000_000; // ৳100,000,000.00 ceiling for safe integers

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
  if (trimmed.startsWith("-")) {
    return { minor: null, error: "Amount cannot be negative" };
  }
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
  if (trimmed.startsWith("-")) {
    return { value: null, error: "Quantity cannot be negative" };
  }
  if (!/^[0-9]{1,7}$/.test(trimmed)) {
    return { value: null, error: "Enter a whole number" };
  }
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num > max) {
    return { value: null, error: `Quantity cannot exceed ${max.toLocaleString()}` };
  }
  return { value: num, error: null };
}

export function parsePercentInputBps(raw: string): { bps: number | null; percent: number; error: string | null } {
  const trimmed = raw.trim();
  if (trimmed === "") return { bps: 0, percent: 0, error: null };
  if (trimmed.startsWith("-")) {
    return { bps: null, percent: 0, error: "Percentage cannot be negative" };
  }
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

// ── Dynamic Subscription Summary Calculation ─────────────────────────────────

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

export function calculateSubscriptionSummary(form: SubscriptionConfigForm): SubscriptionSummary {
  const fieldErrors: Record<string, string> = {};

  const companyTrim = form.companyName.trim();
  if (!companyTrim) {
    fieldErrors.companyName = "Company name is required";
  } else if (companyTrim.length < 3 || companyTrim.length > 160) {
    fieldErrors.companyName = "Company name must be 3–160 characters";
  }

  const subTrim = form.subscriptionName.trim();
  if (!subTrim) {
    fieldErrors.subscriptionName = "Subscription name is required";
  } else if (subTrim.length < 2 || subTrim.length > 120) {
    fieldErrors.subscriptionName = "Subscription name must be 2–120 characters";
  }

  const emailTrim = form.contactEmail.trim();
  if (emailTrim && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrim) || emailTrim.length > 254)) {
    fieldErrors.contactEmail = "Enter a valid company contact email";
  }

  if (form.billingCycle === "Custom") {
    const daysParsed = parseQuantityInput(form.customCycleDays || "0", 3650);
    if (daysParsed.error || (daysParsed.value ?? 0) < 1) {
      fieldErrors.customCycleDays = "Enter custom cycle duration (1–3650 days)";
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
    const lineValid = !qtyRes.error && !priceRes.error && Number.isSafeInteger(product) && product <= MAX_MINOR_UNITS;
    if (!qtyRes.error && !priceRes.error && !lineValid) {
      fieldErrors[`resource.${meta.key}.unitPrice`] = "Line total exceeds maximum supported amount";
    }

    return {
      key: meta.key,
      label: meta.label,
      unitLabel: meta.unitLabel,
      quantity,
      unitPriceMinor,
      totalMinor: lineValid ? product : 0,
      valid: lineValid,
    };
  });

  const featureLines: FeatureCostLine[] = ADDITIONAL_FEATURES.map((meta) => {
    const input = form.features[meta.key];
    if (!input.enabled) {
      return {
        key: meta.key,
        label: meta.label,
        enabled: false,
        priceMinor: 0,
        valid: true,
      };
    }
    const priceRes = parseMoneyMinorInput(input.price);
    if (priceRes.error) fieldErrors[`feature.${meta.key}.price`] = priceRes.error;
    return {
      key: meta.key,
      label: meta.label,
      enabled: true,
      priceMinor: priceRes.minor ?? 0,
      valid: !priceRes.error,
    };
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
    resourceLines,
    featureLines,
    configuredFeatures,
    resourcesSubtotalMinor,
    featuresSubtotalMinor,
    subtotalMinor,
    discountPercent: discountRes.percent,
    discountBps,
    discountMinor,
    taxableMinor,
    vatPercent: vatRes.percent,
    vatBps,
    vatMinor,
    totalMinor,
    fieldErrors,
    hasValidationErrors,
    isValidForDraft: !hasValidationErrors,
    isValidForQuotation: !hasValidationErrors && hasContactEmail,
  };
}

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

/**
 * Validates the configuration against the verified Supabase `convay_subscription_manage`
 * RPC contract without fabricating missing backend billing cycles or unverified persistence.
 */
export function prepareSubscriptionQuotePayload(
  form: SubscriptionConfigForm,
  requestId: string,
): PersistencePreparationResult {
  const summary = calculateSubscriptionSummary(form);

  if (summary.hasValidationErrors) {
    const firstMsg = Object.values(summary.fieldErrors)[0] ?? "Please fix validation errors before continuing.";
    return { ok: false, error: firstMsg, summary };
  }

  const emailTrim = form.contactEmail.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrim) || emailTrim.length > 254) {
    return {
      ok: false,
      error: "Company contact email is required by the verified SQL quotation contract.",
      summary,
    };
  }

  if (form.billingCycle === "Quarterly" || form.billingCycle === "Custom") {
    return {
      ok: false,
      error:
        `${form.billingCycle} billing cycle is not yet supported by the verified Supabase billing RPC (convay_subscription_manage supports Monthly and Yearly only). Select Monthly or Yearly to persist via SQL.`,
      summary,
    };
  }

  const sqlBillingCycle: "monthly" | "annually" =
    form.billingCycle === "Yearly" ? "annually" : "monthly";

  const byKey = Object.fromEntries(summary.resourceLines.map((l) => [l.key, l])) as Record<
    ConfigResourceKey,
    ResourceCostLine
  >;

  const payload: VerifiedQuotePayload = {
    request_id: requestId,
    organization_name: form.companyName.trim(),
    contact_email: emailTrim,
    billing_cycle: sqlBillingCycle,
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

// ── Subscriptions Listing Mapping, Filtering & Sorting ───────────────────────

export interface RawSqlSubscription {
  id: string;
  subscription_code?: string | null;
  organization_name?: string | null;
  company_name?: string | null;
  subscription_name?: string | null;
  contact_email?: string | null;
  number_of_users?: number | null;
  currency?: BillingCurrency | null;
  total_minor?: number | null;
  amount_minor?: number | null;
  billing_cycle?: string | null;
  start_date?: string | null;
  expiry_date?: string | null;
  payment_status?: string | null;
  is_payment_due?: boolean | null;
  subscription_status?: string | null;
  status?: string | null;
  quote_id?: string | null;
  invoice_id?: string | null;
}

export interface ExtendedSubscriptionDirectory extends SubscriptionDirectory {
  subscriptions?: RawSqlSubscription[];
}

export interface SubscriptionListRow {
  id: string;
  subscription_id: string;
  company_name: string;
  subscription_name: string;
  number_of_users: number;
  subscription_amount: string;
  amount_minor: number;
  currency: BillingCurrency;
  billing_cycle: string;
  start_date: string;
  expiry_date: string;
  payment_status: SubscriptionPaymentStatus;
  subscription_status: SubscriptionLifecycleStatus;
  is_payment_due: boolean;
  contact_email: string;
  created_at: string;
  quote_id: string | null;
  invoice_id: string | null;
  quote_status: SavedQuote["status"] | null;
  invoice_status: SavedInvoice["status"] | null;
  quote_revision: number | null;
  quote_breakdown: QuoteBreakdown | null;
}

function formatDateOnly(iso: string | null | undefined): string {
  if (!iso) return "—";
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(iso);
  if (m) return m[1];
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toISOString().slice(0, 10);
}

function normalizeLifecycleStatus(raw: string | null | undefined): SubscriptionLifecycleStatus {
  const val = (raw ?? "").trim().toLowerCase();
  if (val === "active") return "Active";
  if (val === "inactive" || val === "void" || val === "cancelled" || val === "suspended") return "Inactive";
  if (val === "expired") return "Expired";
  return "Pending Activation";
}

function normalizePaymentStatus(
  rawStatus: string | null | undefined,
  explicitDue?: boolean | null,
): { status: SubscriptionPaymentStatus; isDue: boolean } {
  const val = (rawStatus ?? "").trim().toLowerCase();
  if (val === "paid") return { status: "Paid", isDue: false };
  if (val === "partially paid" || val === "partial") return { status: "Partially Paid", isDue: true };
  if (val === "payment due" || val === "due" || val === "overdue") return { status: "Payment Due", isDue: true };
  if (val === "unpaid") return { status: "Unpaid", isDue: true };
  if (val === "draft") return { status: "Draft", isDue: Boolean(explicitDue) };
  return {
    status: explicitDue ? "Payment Due" : "Unpaid",
    isDue: Boolean(explicitDue),
  };
}

function extractUserCountFromQuote(quote: SavedQuote): number {
  const rawInput = quote.quote_input as { quantities?: Record<string, unknown> } | undefined;
  const fromInput = Number(rawInput?.quantities?.users ?? NaN);
  if (Number.isFinite(fromInput) && fromInput >= 0) return fromInput;
  const fromBreakdown = quote.quote_breakdown?.lines?.find((l) => l.key === "users")?.quantity ?? 0;
  return Number.isFinite(fromBreakdown) ? fromBreakdown : 0;
}

function formatSqlCycleLabel(cycle: string | null | undefined): string {
  const v = (cycle ?? "").toLowerCase();
  if (v === "monthly") return "Monthly";
  if (v === "quarterly") return "Quarterly";
  if (v === "annually" || v === "yearly") return "Yearly";
  if (v === "custom") return "Custom";
  return cycle || "—";
}

export function mapDirectoryToSubscriptions(directory: ExtendedSubscriptionDirectory): SubscriptionListRow[] {
  const quotes = Array.isArray(directory.quotes) ? directory.quotes : [];
  const invoices = Array.isArray(directory.invoices) ? directory.invoices : [];
  const invoiceByQuote = new Map<string, SavedInvoice>();
  for (const inv of invoices) {
    invoiceByQuote.set(inv.quote_id, inv);
  }
  const quoteById = new Map<string, SavedQuote>();
  for (const q of quotes) {
    quoteById.set(q.id, q);
  }

  const rows: SubscriptionListRow[] = [];
  const coveredQuoteIds = new Set<string>();

  if (Array.isArray(directory.subscriptions)) {
    for (const sub of directory.subscriptions) {
      const linkedQuote = sub.quote_id ? quoteById.get(sub.quote_id) : undefined;
      const linkedInvoice = sub.invoice_id
        ? invoices.find((i) => i.id === sub.invoice_id)
        : sub.quote_id
          ? invoiceByQuote.get(sub.quote_id)
          : undefined;
      if (sub.quote_id) coveredQuoteIds.add(sub.quote_id);

      const currency: BillingCurrency = sub.currency ?? linkedQuote?.currency ?? "BDT";
      const amountMinor = Number(sub.total_minor ?? sub.amount_minor ?? linkedQuote?.total_minor ?? 0);
      const usersCount = Number(
        sub.number_of_users ?? (linkedQuote ? extractUserCountFromQuote(linkedQuote) : 0),
      );
      const payment = normalizePaymentStatus(sub.payment_status, sub.is_payment_due);

      rows.push({
        id: sub.id,
        subscription_id: sub.subscription_code || `SUB-${sub.id.slice(0, 8).toUpperCase()}`,
        company_name: sub.company_name || sub.organization_name || linkedQuote?.organization_name || "—",
        subscription_name: sub.subscription_name || `${formatSqlCycleLabel(sub.billing_cycle)} Plan`,
        number_of_users: usersCount,
        subscription_amount: formatSubscriptionMoney(amountMinor, currency),
        amount_minor: amountMinor,
        currency,
        billing_cycle: formatSqlCycleLabel(sub.billing_cycle ?? linkedQuote?.billing_cycle),
        start_date: formatDateOnly(sub.start_date),
        expiry_date: formatDateOnly(sub.expiry_date),
        payment_status: payment.status,
        subscription_status: normalizeLifecycleStatus(sub.subscription_status ?? sub.status),
        is_payment_due: payment.isDue,
        contact_email: sub.contact_email || linkedQuote?.contact_email || "—",
        created_at: linkedQuote?.created_at ?? sub.start_date ?? "",
        quote_id: sub.quote_id ?? null,
        invoice_id: sub.invoice_id ?? linkedInvoice?.id ?? null,
        quote_status: linkedQuote?.status ?? null,
        invoice_status: linkedInvoice?.status ?? null,
        quote_revision: linkedQuote?.revision ?? null,
        quote_breakdown: linkedQuote?.quote_breakdown ?? null,
      });
    }
  }

  for (const quote of quotes) {
    if (coveredQuoteIds.has(quote.id)) continue;
    const invoice = invoiceByQuote.get(quote.id);
    const currency: BillingCurrency = quote.currency ?? "BDT";

    let paymentStatus: SubscriptionPaymentStatus = "Draft";
    let isPaymentDue = false;
    if (invoice) {
      if (invoice.status === "issued") {
        if (invoice.total_minor > 0 && invoice.amount_paid_minor >= invoice.total_minor) {
          paymentStatus = "Paid";
          isPaymentDue = false;
        } else if (invoice.amount_paid_minor > 0 && invoice.amount_paid_minor < invoice.total_minor) {
          paymentStatus = "Partially Paid";
          isPaymentDue = true;
        } else if (invoice.total_minor === 0) {
          paymentStatus = "Paid";
          isPaymentDue = false;
        } else {
          paymentStatus = "Payment Due";
          isPaymentDue = true;
        }
      } else if (invoice.status === "draft") {
        paymentStatus = "Unpaid";
        isPaymentDue = false;
      } else {
        paymentStatus = "Draft";
        isPaymentDue = false;
      }
    }

    const lifecycleStatus: SubscriptionLifecycleStatus =
      quote.status === "void" ? "Inactive" : "Pending Activation";

    rows.push({
      id: quote.id,
      subscription_id: `QTE-${quote.id.slice(0, 8).toUpperCase()}`,
      company_name: quote.organization_name,
      subscription_name: `${formatSqlCycleLabel(quote.billing_cycle)} Proposal`,
      number_of_users: extractUserCountFromQuote(quote),
      subscription_amount: formatSubscriptionMoney(quote.total_minor, currency),
      amount_minor: quote.total_minor,
      currency,
      billing_cycle: formatSqlCycleLabel(quote.billing_cycle),
      start_date: "—",
      expiry_date: "—",
      payment_status: paymentStatus,
      subscription_status: lifecycleStatus,
      is_payment_due: isPaymentDue,
      contact_email: quote.contact_email,
      created_at: quote.created_at,
      quote_id: quote.id,
      invoice_id: invoice?.id ?? null,
      quote_status: quote.status,
      invoice_status: invoice?.status ?? null,
      quote_revision: quote.revision,
      quote_breakdown: quote.quote_breakdown,
    });
  }

  return rows;
}

export function matchesSubscriptionTab(
  row: SubscriptionListRow,
  tabId: SubscriptionTabId,
): boolean {
  switch (tabId) {
    case "all":
      return true;
    case "active":
      return row.subscription_status === "Active";
    case "inactive":
      return row.subscription_status === "Inactive";
    case "pending_activation":
      return row.subscription_status === "Pending Activation";
    case "payment_due":
      return row.is_payment_due === true;
    case "expired":
      return row.subscription_status === "Expired";
  }
}

export function computeSubscriptionTabCounts(
  rows: SubscriptionListRow[],
): Record<SubscriptionTabId, number> {
  return {
    all: rows.length,
    active: rows.filter((r) => matchesSubscriptionTab(r, "active")).length,
    inactive: rows.filter((r) => matchesSubscriptionTab(r, "inactive")).length,
    pending_activation: rows.filter((r) => matchesSubscriptionTab(r, "pending_activation")).length,
    payment_due: rows.filter((r) => matchesSubscriptionTab(r, "payment_due")).length,
    expired: rows.filter((r) => matchesSubscriptionTab(r, "expired")).length,
  };
}

export interface SubscriptionQueryOptions {
  tab: SubscriptionTabId;
  search: string;
  filters: Record<string, string>;
  sortKey: string | null;
  sortDir: "asc" | "desc";
}

function compareDateValue(a: string, b: string): number {
  const aMissing = !a || a === "—";
  const bMissing = !b || b === "—";
  if (aMissing && bMissing) return 0;
  if (aMissing) return 1;
  if (bMissing) return -1;
  return a.localeCompare(b);
}

export function filterAndSortSubscriptions(
  rows: SubscriptionListRow[],
  options: SubscriptionQueryOptions,
): SubscriptionListRow[] {
  const q = options.search.trim().toLowerCase();
  const fSubStatus = options.filters.subscription_status;
  const fPayStatus = options.filters.payment_status;
  const fCycle = options.filters.billing_cycle;
  const fFrom = options.filters.from;
  const fTo = options.filters.to;

  const filtered = rows.filter((row) => {
    if (!matchesSubscriptionTab(row, options.tab)) return false;

    if (fSubStatus && fSubStatus !== "All" && row.subscription_status !== fSubStatus) {
      return false;
    }
    if (fPayStatus && fPayStatus !== "All" && row.payment_status !== fPayStatus) {
      return false;
    }
    if (fCycle && fCycle !== "All" && row.billing_cycle !== fCycle) {
      return false;
    }
    if (fFrom && (row.start_date === "—" || row.start_date < fFrom)) {
      return false;
    }
    if (fTo && (row.start_date === "—" || row.start_date > fTo)) {
      return false;
    }

    if (q) {
      const hay = [
        row.subscription_id,
        row.company_name,
        row.subscription_name,
        row.contact_email,
        row.payment_status,
        row.subscription_status,
        row.billing_cycle,
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }

    return true;
  });

  if (!options.sortKey) return filtered;

  const dir = options.sortDir === "desc" ? -1 : 1;
  const key = options.sortKey;

  return [...filtered].sort((a, b) => {
    let cmp = 0;
    if (key === "number_of_users") {
      cmp = a.number_of_users - b.number_of_users;
    } else if (key === "subscription_amount") {
      cmp = a.amount_minor - b.amount_minor;
    } else if (key === "start_date") {
      cmp = compareDateValue(a.start_date, b.start_date);
    } else if (key === "expiry_date") {
      cmp = compareDateValue(a.expiry_date, b.expiry_date);
    } else {
      const av = String((a as unknown as Record<string, unknown>)[key] ?? "");
      const bv = String((b as unknown as Record<string, unknown>)[key] ?? "");
      cmp = av.localeCompare(bv, undefined, { numeric: true, sensitivity: "base" });
    }
    return cmp * dir;
  });
}
