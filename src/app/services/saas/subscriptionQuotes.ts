import { convayAuth } from "../supabase/convayAuth";
import {
  SUBSCRIPTION_DIRECTORY_WINDOW_LIMIT,
  SubscriptionRpcError,
  assertQuoteTransitionAckAndReadback,
  assertQuotesEquivalent,
  assertValidInvoiceRecord,
  assertValidQuoteBreakdownCore,
  assertValidQuoteRecord,
  assertValidSubscriptionDirectory,
  deriveTenantAuthorizationSummary,
  inspectTransitionRecovery,
  isDeterministicRejectionError,
  isStaleRevisionError,
  type QuoteTransitionAction,
  type TenantAuthorizationSummary,
  type TransitionRecoveryInspection,
} from "./subscriptionDirectory";

export {
  SUBSCRIPTION_DIRECTORY_WINDOW_LIMIT,
  SubscriptionRpcError,
  assertQuoteTransitionAckAndReadback,
  assertQuotesEquivalent,
  assertValidInvoiceRecord,
  assertValidQuoteRecord,
  assertValidSubscriptionDirectory,
  deriveTenantAuthorizationSummary,
  inspectTransitionRecovery,
  isDeterministicRejectionError,
  isStaleRevisionError,
  type QuoteTransitionAction,
  type TenantAuthorizationSummary,
  type TransitionRecoveryInspection,
};

/** Platform-side proposals only. These records do not activate tenant access or charge money. */
export const PRICE_METRICS = [
  { key: "users", label: "User seats", unit: "seat" },
  { key: "meeting_minutes", label: "Meeting time", unit: "minute" },
  { key: "recording_minutes", label: "Recording time", unit: "minute" },
  { key: "storage_gb", label: "Storage", unit: "GB" },
  { key: "participant_minutes", label: "LiveKit participant time", unit: "participant-minute" },
] as const;

export type PriceMetric = (typeof PRICE_METRICS)[number]["key"];
export type BillingCurrency = "BDT" | "USD";
export type QuoteStatus = "draft" | "issued" | "void";
export type InvoiceStatus = "draft" | "issued" | "void";

export interface QuoteForm {
  organization_name: string;
  contact_email: string;
  currency: BillingCurrency;
  billing_cycle: "monthly" | "annually";
  quota_policy: "soft" | "hard";
  quantities: Record<PriceMetric, string>;
  rates: Record<PriceMetric, string>;
  base: string;
  discount: string;
  tax: string;
}

export interface QuoteBreakdown {
  lines: Array<{ key: PriceMetric; quantity: number; rate_minor: number; total_minor: number }>;
  base_minor: number;
  feature_charges_minor?: number;
  subtotal_minor: number;
  discount_minor: number;
  tax_minor: number;
  vat_minor?: number;
  total_minor: number;
}

export interface SavedQuote {
  id: string;
  request_id?: string | null;
  company_id?: string | null;
  organization_name: string;
  subscription_name?: string | null;
  contact_email: string;
  currency: BillingCurrency;
  billing_cycle: QuoteForm["billing_cycle"] | "quarterly" | "custom";
  custom_cycle_days?: number | null;
  quota_policy: QuoteForm["quota_policy"];
  status: QuoteStatus;
  revision: number;
  quote_input?: Record<string, unknown>;
  quote_breakdown: QuoteBreakdown;
  subtotal_minor: number;
  discount_minor: number;
  tax_minor: number;
  vat_minor?: number;
  feature_charges_minor?: number;
  total_minor: number;
  created_at?: string;
  issued_at?: string | null;
}

export interface SavedInvoice {
  id: string;
  quote_id: string;
  status: InvoiceStatus;
  currency: BillingCurrency;
  total_minor: number;
  amount_paid_minor: number;
  created_at: string;
  issued_at: string | null;
}

export interface SubscriptionDirectory {
  quotes: SavedQuote[];
  invoices: SavedInvoice[];
  payment_provider_connected: boolean;
  usage_metering_activated: boolean;
  tenant_isolation_certified: boolean;
}

export const emptyQuoteForm: QuoteForm = {
  organization_name: "",
  contact_email: "",
  currency: "BDT",
  billing_cycle: "monthly",
  quota_policy: "soft",
  base: "0.00",
  discount: "0",
  tax: "0",
  quantities: { users: "0", meeting_minutes: "0", recording_minutes: "0", storage_gb: "0", participant_minutes: "0" },
  rates: {
    users: "0.00",
    meeting_minutes: "0.00",
    recording_minutes: "0.00",
    storage_gb: "0.00",
    participant_minutes: "0.00",
  },
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseMoneyMinor(value: string): number {
  if (!/^[0-9]{1,8}(?:\.[0-9]{1,2})?$/.test(value.trim())) throw new Error("Enter a valid price with up to two decimals");
  const [whole, decimal = ""] = value.trim().split(".");
  const minor = Number(whole) * 100 + Number(decimal.padEnd(2, "0"));
  if (!Number.isSafeInteger(minor) || minor > 1000000000) throw new Error("Price exceeds allowed limit");
  return minor;
}

export function parsePercentBps(value: string): number {
  if (!/^[0-9]{1,3}(?:\.[0-9]{1,2})?$/.test(value.trim())) throw new Error("Enter a percentage between 0 and 100");
  const [whole, fractional = ""] = value.trim().split(".");
  const bps = Number(whole) * 100 + Number(fractional.padEnd(2, "0"));
  if (bps > 10000) throw new Error("Percentage cannot exceed 100");
  return bps;
}

export function buildQuotePayload(form: QuoteForm, requestId: string) {
  const name = form.organization_name.trim();
  const email = form.contact_email.trim().toLowerCase();
  if (name.length < 3 || name.length > 160) throw new Error("Company name must be 3–160 characters");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new Error("Enter a valid contact email");
  const quantities = {} as Record<PriceMetric, number>;
  const rates_minor = {} as Record<PriceMetric, number>;
  for (const metric of PRICE_METRICS) {
    const raw = form.quantities[metric.key].trim();
    if (!/^[0-9]{1,7}$/.test(raw) || Number(raw) > 1000000) throw new Error("Invalid quantity for " + metric.label);
    quantities[metric.key] = Number(raw);
    rates_minor[metric.key] = parseMoneyMinor(form.rates[metric.key]);
    if (rates_minor[metric.key] > 100000000) throw new Error("Rate exceeds permitted limit for " + metric.label);
  }
  return {
    request_id: requestId,
    organization_name: name,
    contact_email: email,
    billing_cycle: form.billing_cycle,
    currency: form.currency,
    quota_policy: form.quota_policy,
    quantities,
    rates_minor,
    base_minor: parseMoneyMinor(form.base),
    discount_bps: parsePercentBps(form.discount),
    tax_bps: parsePercentBps(form.tax),
  };
}

export function estimateQuote(payload: ReturnType<typeof buildQuotePayload>): QuoteBreakdown {
  const lines = PRICE_METRICS.map((m) => ({
    key: m.key,
    quantity: payload.quantities[m.key],
    rate_minor: payload.rates_minor[m.key],
    total_minor: payload.quantities[m.key] * payload.rates_minor[m.key],
  }));
  const subtotal_minor = payload.base_minor + lines.reduce((sum, l) => sum + l.total_minor, 0);
  const discount_minor = Math.round((subtotal_minor * payload.discount_bps) / 10000);
  const tax_minor = Math.round(((subtotal_minor - discount_minor) * payload.tax_bps) / 10000);
  const total_minor = subtotal_minor - discount_minor + tax_minor;
  if (![subtotal_minor, discount_minor, tax_minor, total_minor].every(Number.isSafeInteger)) {
    throw new Error("Price exceeds safe range");
  }
  return { lines, base_minor: payload.base_minor, subtotal_minor, discount_minor, tax_minor, total_minor };
}

export function displayMoney(minor: number, currency: BillingCurrency) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(minor / 100);
}

export async function subscriptionAction<T>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
  let res: Response;
  try {
    res = await convayAuth.authenticatedRequest("/rest/v1/rpc/convay_subscription_manage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ p_action: action, p_payload: payload }),
    });
  } catch (err) {
    throw new SubscriptionRpcError(
      err instanceof Error ? err.message : "Subscription service could not be reached. Retry safely.",
      { retryable: true },
    );
  }
  const body: unknown = await res.json().catch(() => null);
  // A PostgREST error object is JSON too. Never treat a rejected financial
  // mutation as an accepted quote, invoice, or subscription read.
  if (!res.ok) {
    const message =
      isPlainObject(body) && typeof body.message === "string"
        ? body.message
        : "Subscription request failed. Retry after checking your permissions.";
    const code = isPlainObject(body) && typeof body.code === "string" ? body.code : undefined;
    const staleRevision =
      res.status === 409 ||
      res.status === 412 ||
      /revision|stale|changed\.?\s*reload|already\s+(?:issued|void)/i.test(message);
    const retryable = !staleRevision && (res.status >= 500 || res.status === 408 || res.status === 429);
    throw new SubscriptionRpcError(message, { status: res.status, retryable, staleRevision, code });
  }
  if (!isPlainObject(body)) {
    throw new SubscriptionRpcError("Unexpected response from subscription service.", {
      status: res.status,
      retryable: true,
    });
  }
  return body as T;
}

export function assertValidQuoteBreakdown(
  breakdown: QuoteBreakdown,
  expected?: ReturnType<typeof buildQuotePayload>,
): QuoteBreakdown {
  const verified = assertValidQuoteBreakdownCore(breakdown);
  if (expected) {
    const estimated = estimateQuote(expected);
    const featureCharges = verified.feature_charges_minor ?? 0;
    if (
      verified.base_minor !== estimated.base_minor ||
      featureCharges !== 0 ||
      verified.subtotal_minor !== estimated.subtotal_minor ||
      verified.discount_minor !== estimated.discount_minor ||
      verified.tax_minor !== estimated.tax_minor ||
      verified.total_minor !== estimated.total_minor
    ) {
      throw new Error("Saved quotation financial calculation did not match submitted configuration.");
    }
    const lineMap = new Map(verified.lines.map((l) => [l.key, l]));
    for (const expLine of estimated.lines) {
      const actualLine = lineMap.get(expLine.key);
      if (
        !actualLine ||
        actualLine.quantity !== expLine.quantity ||
        actualLine.rate_minor !== expLine.rate_minor ||
        actualLine.total_minor !== expLine.total_minor
      ) {
        throw new Error("Saved quotation financial calculation did not match submitted resource rates.");
      }
    }
  }
  return verified;
}

export function assertQuoteMatchesExpected(
  quote: SavedQuote,
  expected: ReturnType<typeof buildQuotePayload>,
): SavedQuote {
  assertValidQuoteRecord(quote, "Saved quotation");
  const ackRequestId =
    typeof quote.request_id === "string" && quote.request_id.trim()
      ? quote.request_id.trim()
      : isPlainObject(quote.quote_input) && typeof quote.quote_input.request_id === "string"
        ? quote.quote_input.request_id.trim()
        : null;
  if (ackRequestId && ackRequestId !== expected.request_id) {
    throw new Error("Saved quotation request identity did not match submitted request.");
  }
  if (
    quote.organization_name !== expected.organization_name ||
    quote.contact_email !== expected.contact_email ||
    quote.currency !== expected.currency ||
    quote.billing_cycle !== expected.billing_cycle ||
    quote.quota_policy !== expected.quota_policy
  ) {
    throw new Error("Saved quotation metadata did not match submitted configuration.");
  }
  assertValidQuoteBreakdown(quote.quote_breakdown, expected);
  return quote;
}

export function assertSavedQuote(
  result: { quote?: SavedQuote },
  expected: ReturnType<typeof buildQuotePayload>,
  list: SubscriptionDirectory,
): SavedQuote {
  if (!result?.quote) {
    throw new Error("Mutation acknowledgement did not include a saved quotation.");
  }
  const ackQuote = assertQuoteMatchesExpected(result.quote, expected);
  if (ackQuote.status !== "draft") {
    throw new Error("Unable to confirm saved draft quotation.");
  }
  const quotes = Array.isArray(list?.quotes) ? list.quotes : [];
  const listed = quotes.find((q) => q.id === ackQuote.id);
  if (!listed) {
    throw new Error("Saved quotation is missing from authoritative SQL readback. Refresh before retrying.");
  }
  const verifiedListed = assertQuoteMatchesExpected(listed, expected);
  if (verifiedListed.status !== "draft") {
    throw new Error("Saved quotation status changed unexpectedly during verification. Refresh before retrying.");
  }
  assertQuotesEquivalent(ackQuote, verifiedListed);
  return verifiedListed;
}

export function assertIssuedQuote(
  quoteId: string,
  expectedMinRevision: number,
  list: SubscriptionDirectory,
): SavedQuote {
  const quotes = Array.isArray(list?.quotes) ? list.quotes : [];
  const listed = quotes.find((q) => q.id === quoteId);
  if (!listed) {
    throw new Error(
      "Subscription draft was saved, but quotation issuance was not confirmed. Review the record in Subscriptions.",
    );
  }
  const validListed = assertValidQuoteRecord(listed, "Issued quotation");
  if (validListed.status !== "issued" || !validListed.issued_at || validListed.revision < expectedMinRevision) {
    throw new Error(
      "Subscription draft was saved, but quotation issuance was not confirmed. Review the record in Subscriptions.",
    );
  }
  return validListed;
}

export function recoverSavedQuoteFromDirectory(
  ackQuote: SavedQuote | null | undefined,
  expected: ReturnType<typeof buildQuotePayload>,
  directory: SubscriptionDirectory,
): SavedQuote | null {
  const quotes = Array.isArray(directory?.quotes) ? directory.quotes : [];
  const candidates: SavedQuote[] = [];
  if (ackQuote?.id) {
    const byId = quotes.find((q) => q.id === ackQuote.id);
    if (byId) candidates.push(byId);
  }
  for (const q of quotes) {
    const reqId =
      typeof q.request_id === "string" && q.request_id.trim()
        ? q.request_id.trim()
        : isPlainObject(q.quote_input) && typeof q.quote_input.request_id === "string"
          ? q.quote_input.request_id.trim()
          : null;
    if (reqId === expected.request_id && !candidates.some((c) => c.id === q.id)) {
      candidates.push(q);
    }
  }
  for (const candidate of candidates) {
    try {
      const valid = assertQuoteMatchesExpected(candidate, expected);
      if (!ackQuote || valid.id === ackQuote.id) {
        return valid;
      }
    } catch {
      // Continue checking candidates
    }
  }
  return null;
}

export interface VerifiedQuotationDocument {
  quoteId: string;
  quotationNumber: string;
  status: QuoteStatus;
  revision: number;
  organizationName: string;
  contactEmail: string;
  currency: BillingCurrency;
  billingCycle: SavedQuote["billing_cycle"];
  quotaPolicy: SavedQuote["quota_policy"];
  breakdown: QuoteBreakdown;
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
  createdAt: string | null;
  issuedAt: string | null;
  invoice: SavedInvoice | null;
  directoryVerified: boolean;
  stale: boolean;
  officialBillingRecord: boolean;
}

export function buildVerifiedQuotationDocument(
  quote: SavedQuote | null | undefined,
  invoice: SavedInvoice | null | undefined,
  options: { directoryVerified?: boolean; stale?: boolean } = {},
): VerifiedQuotationDocument | null {
  if (!quote) return null;
  const directoryVerified = Boolean(options.directoryVerified);
  const stale = Boolean(options.stale);
  let validQuote: SavedQuote;
  try {
    validQuote = assertValidQuoteRecord(quote, "Quotation document");
  } catch {
    return null;
  }
  let validInvoice: SavedInvoice | null = null;
  if (invoice) {
    try {
      validInvoice = assertValidInvoiceRecord(invoice, [validQuote]);
    } catch {
      validInvoice = null;
    }
  }
  const officialBillingRecord =
    validQuote.status === "issued" && Boolean(validQuote.issued_at) && directoryVerified && !stale;

  return {
    quoteId: validQuote.id,
    quotationNumber: `QTE-${validQuote.id.slice(0, 8).toUpperCase()}`,
    status: validQuote.status,
    revision: validQuote.revision,
    organizationName: validQuote.organization_name,
    contactEmail: validQuote.contact_email,
    currency: validQuote.currency,
    billingCycle: validQuote.billing_cycle,
    quotaPolicy: validQuote.quota_policy,
    breakdown: {
      base_minor: validQuote.quote_breakdown.base_minor,
      lines: validQuote.quote_breakdown.lines.map((l) => ({ ...l })),
      subtotal_minor: validQuote.quote_breakdown.subtotal_minor,
      discount_minor: validQuote.quote_breakdown.discount_minor,
      tax_minor: validQuote.quote_breakdown.tax_minor,
      total_minor: validQuote.quote_breakdown.total_minor,
    },
    subtotalMinor: validQuote.subtotal_minor,
    discountMinor: validQuote.discount_minor,
    taxMinor: validQuote.tax_minor,
    totalMinor: validQuote.total_minor,
    createdAt: validQuote.created_at ?? null,
    issuedAt: validQuote.issued_at ?? null,
    invoice: validInvoice ? { ...validInvoice } : null,
    directoryVerified,
    stale,
    officialBillingRecord,
  };
}

export function assertOfficialPrintableBillingRecord(
  doc: VerifiedQuotationDocument | null | undefined,
): VerifiedQuotationDocument {
  if (!doc) {
    throw new Error("Quotation record is unavailable for printing or export.");
  }
  if (doc.status !== "issued" || !doc.issuedAt) {
    throw new Error("Draft and void quotations are proposals only and cannot be printed or exported as official billing records.");
  }
  if (!doc.directoryVerified || doc.stale || !doc.officialBillingRecord) {
    throw new Error("Authoritative server verification is pending; refresh before printing or exporting.");
  }
  return doc;
}


/** Only immutable database events count as verified billing administration history. */
export type SubscriptionAuditEvent = {
  id: number;
  quote_id: string;
  invoice_id: string | null;
  actor_id: string;
  operation: string;
  details: Record<string, unknown>;
  created_at: string;
};

export type SubscriptionAuditReadback = {
  quote_id: string;
  quote_revision: number;
  events: SubscriptionAuditEvent[];
};

export function assertSubscriptionAuditReadback(
  payload: SubscriptionAuditReadback,
  quoteId: string,
  revision: number,
): SubscriptionAuditEvent[] {
  if (!payload || payload.quote_id !== quoteId || payload.quote_revision !== revision || !Array.isArray(payload.events)) {
    throw new Error("Billing history did not match this quote revision. Refresh before retrying.");
  }
  let previousId = Number.POSITIVE_INFINITY;
  for (const event of payload.events) {
    if (
      !Number.isSafeInteger(event.id) ||
      event.id <= 0 ||
      event.id >= previousId ||
      event.quote_id !== quoteId ||
      !event.operation ||
      !event.created_at
    ) {
      throw new Error("Billing history returned an invalid event record.");
    }
    previousId = event.id;
  }
  return payload.events;
}

export async function subscriptionAuditRead(quoteId: string): Promise<SubscriptionAuditReadback> {
  if (!UUID_RE.test(quoteId)) {
    throw new Error("Invalid subscription quote identifier");
  }
  const response = await convayAuth.authenticatedRequest("/rest/v1/rpc/convay_subscription_audit_read", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ p_quote_id: quoteId }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(typeof data?.message === "string" ? data.message : "Unable to load billing history.");
  }
  return data as SubscriptionAuditReadback;
}
