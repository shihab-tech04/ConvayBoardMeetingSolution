import type {
  BillingCurrency,
  QuoteBreakdown,
  SavedInvoice,
  SavedQuote,
  SubscriptionDirectory,
} from "./subscriptionQuotes";
import { formatSubscriptionMoney } from "./subscriptionPricing";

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

export type SubscriptionLifecycleStatus = "Active" | "Inactive" | "Pending Activation" | "Expired";
export type SubscriptionPaymentStatus = "Paid" | "Payment Due" | "Unpaid" | "Partially Paid" | "Draft";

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
  company_id?: string | null;
  custom_cycle_days?: number | null;
  quota_policy?: "soft" | "hard" | null;
}

export interface ExtendedSubscriptionDirectory extends SubscriptionDirectory {
  subscriptions?: RawSqlSubscription[];
}

export interface SubscriptionListRow {
  id: string;
  subscription_id: string;
  company_id: string | null;
  company_name: string;
  subscription_name: string;
  number_of_users: number;
  subscription_amount: string;
  amount_minor: number;
  currency: BillingCurrency;
  billing_cycle: string;
  custom_cycle_days: number | null;
  quota_policy: "soft" | "hard" | null;
  quota_policy_label: string;
  start_date: string;
  expiry_date: string;
  payment_status: SubscriptionPaymentStatus;
  subscription_status: SubscriptionLifecycleStatus;
  is_payment_due: boolean;
  contact_email: string;
  created_at: string;
  quote_id: string | null;
  invoice_id: string | null;
  invoice_number: string | null;
  quote_status: SavedQuote["status"] | null;
  quote_status_label: string;
  invoice_status: SavedInvoice["status"] | null;
  invoice_status_label: string;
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
  return { status: explicitDue ? "Payment Due" : "Unpaid", isDue: Boolean(explicitDue) };
}

function extractUserCountFromQuote(quote: SavedQuote): number {
  const rawInput = quote.quote_input as { quantities?: Record<string, unknown> } | undefined;
  const fromInput = Number(rawInput?.quantities?.users ?? NaN);
  if (Number.isFinite(fromInput) && fromInput >= 0) return fromInput;
  const fromBreakdown = quote.quote_breakdown?.lines?.find((l) => l.key === "users")?.quantity ?? 0;
  return Number.isFinite(fromBreakdown) ? fromBreakdown : 0;
}

export function formatBillingCycleLabel(
  cycle: string | null | undefined,
  customCycleDays?: number | null,
): string {
  const v = (cycle ?? "").toLowerCase();
  if (v === "monthly") return "Monthly";
  if (v === "quarterly") return "Quarterly";
  if (v === "annually" || v === "yearly") return "Yearly";
  if (v === "custom") {
    return typeof customCycleDays === "number" && Number.isFinite(customCycleDays) && customCycleDays > 0
      ? `Custom (${customCycleDays} days)`
      : "Custom";
  }
  return cycle || "—";
}

function formatQuotaPolicyLabel(policy: "soft" | "hard" | null | undefined): string {
  if (policy === "hard") return "Hard limit";
  if (policy === "soft") return "Soft limit / alert";
  return "—";
}

function formatLifecycleDocStatus(status: SavedQuote["status"] | SavedInvoice["status"] | null | undefined, fallback: string): string {
  if (status === "draft") return "Draft";
  if (status === "issued") return "Issued";
  if (status === "void") return "Void";
  return fallback;
}

function readSubscriptionNameFromQuote(quote: SavedQuote | undefined): string {
  if (!quote) return "—";
  if (typeof quote.subscription_name === "string" && quote.subscription_name.trim()) {
    return quote.subscription_name.trim();
  }
  const raw = (quote.quote_input as { subscription_name?: unknown } | undefined)?.subscription_name;
  return typeof raw === "string" && raw.trim() ? raw.trim() : "—";
}

export function deriveInvoicePaymentCondition(
  invoice: SavedInvoice | null | undefined,
): { paymentStatus: SubscriptionPaymentStatus; isPaymentDue: boolean } {
  if (!invoice) {
    return { paymentStatus: "Draft", isPaymentDue: false };
  }
  if (invoice.status === "void") {
    return { paymentStatus: "Unpaid", isPaymentDue: false };
  }
  if (invoice.status === "draft") {
    return { paymentStatus: "Unpaid", isPaymentDue: false };
  }
  if (invoice.total_minor > 0 && invoice.amount_paid_minor >= invoice.total_minor) {
    return { paymentStatus: "Paid", isPaymentDue: false };
  }
  if (invoice.amount_paid_minor > 0) {
    return { paymentStatus: "Partially Paid", isPaymentDue: true };
  }
  if (invoice.total_minor > 0) {
    return { paymentStatus: "Payment Due", isPaymentDue: true };
  }
  return { paymentStatus: "Unpaid", isPaymentDue: false };
}

export function mapDirectoryToSubscriptions(directory: ExtendedSubscriptionDirectory): SubscriptionListRow[] {
  const quotes = Array.isArray(directory.quotes) ? directory.quotes : [];
  const invoices = Array.isArray(directory.invoices) ? directory.invoices : [];
  const invoiceByQuote = new Map(invoices.map((inv) => [inv.quote_id, inv]));
  const quoteById = new Map(quotes.map((q) => [q.id, q]));

  const rows: SubscriptionListRow[] = [];
  const coveredQuoteIds = new Set<string>();

  for (const sub of directory.subscriptions ?? []) {
    const linkedQuote = sub.quote_id ? quoteById.get(sub.quote_id) : undefined;
    const linkedInvoice = sub.invoice_id
      ? invoices.find((i) => i.id === sub.invoice_id)
      : sub.quote_id ? invoiceByQuote.get(sub.quote_id) : undefined;
    if (sub.quote_id) coveredQuoteIds.add(sub.quote_id);
    const currency: BillingCurrency = sub.currency ?? linkedQuote?.currency ?? "BDT";
    const amountMinor = Number(sub.total_minor ?? sub.amount_minor ?? linkedQuote?.total_minor ?? 0);
    const usersCount = Number(sub.number_of_users ?? (linkedQuote ? extractUserCountFromQuote(linkedQuote) : 0));
    const payment = normalizePaymentStatus(sub.payment_status, sub.is_payment_due);
    const quotaPolicy = sub.quota_policy ?? linkedQuote?.quota_policy ?? null;
    const customCycleDays = sub.custom_cycle_days ?? linkedQuote?.custom_cycle_days ?? null;

    rows.push({
      id: sub.id,
      subscription_id: sub.subscription_code || `SUB-${sub.id.slice(0, 8).toUpperCase()}`,
      company_id: sub.company_id ?? linkedQuote?.company_id ?? null,
      company_name: sub.company_name || sub.organization_name || linkedQuote?.organization_name || "—",
      subscription_name: sub.subscription_name?.trim() || readSubscriptionNameFromQuote(linkedQuote),
      number_of_users: usersCount,
      subscription_amount: formatSubscriptionMoney(amountMinor, currency),
      amount_minor: amountMinor,
      currency,
      billing_cycle: formatBillingCycleLabel(sub.billing_cycle ?? linkedQuote?.billing_cycle, customCycleDays),
      custom_cycle_days: customCycleDays,
      quota_policy: quotaPolicy,
      quota_policy_label: formatQuotaPolicyLabel(quotaPolicy),
      start_date: formatDateOnly(sub.start_date),
      expiry_date: formatDateOnly(sub.expiry_date),
      payment_status: payment.status,
      subscription_status: normalizeLifecycleStatus(sub.subscription_status ?? sub.status),
      is_payment_due: payment.isDue,
      contact_email: sub.contact_email || linkedQuote?.contact_email || "—",
      created_at: linkedQuote?.created_at ?? sub.start_date ?? "",
      quote_id: sub.quote_id ?? null,
      invoice_id: sub.invoice_id ?? linkedInvoice?.id ?? null,
      invoice_number: (sub.invoice_id ?? linkedInvoice?.id)
        ? `INV-${(sub.invoice_id ?? linkedInvoice!.id).slice(0, 8).toUpperCase()}`
        : null,
      quote_status: linkedQuote?.status ?? null,
      quote_status_label: formatLifecycleDocStatus(linkedQuote?.status, "—"),
      invoice_status: linkedInvoice?.status ?? null,
      invoice_status_label: formatLifecycleDocStatus(linkedInvoice?.status, "Not generated"),
      quote_revision: linkedQuote?.revision ?? null,
      quote_breakdown: linkedQuote?.quote_breakdown ?? null,
    });
  }

  for (const quote of quotes) {
    if (coveredQuoteIds.has(quote.id)) continue;
    const invoice = invoiceByQuote.get(quote.id);
    const currency: BillingCurrency = quote.currency ?? "BDT";
    const { paymentStatus, isPaymentDue } = deriveInvoicePaymentCondition(invoice);
    const customCycleDays =
      typeof quote.custom_cycle_days === "number"
        ? quote.custom_cycle_days
        : typeof (quote.quote_input as { custom_cycle_days?: unknown })?.custom_cycle_days === "number"
          ? ((quote.quote_input as { custom_cycle_days: number }).custom_cycle_days)
          : null;

    rows.push({
      id: quote.id,
      subscription_id: `QTE-${quote.id.slice(0, 8).toUpperCase()}`,
      company_id: quote.company_id ?? null,
      company_name: quote.organization_name,
      subscription_name: readSubscriptionNameFromQuote(quote),
      number_of_users: extractUserCountFromQuote(quote),
      subscription_amount: formatSubscriptionMoney(quote.total_minor, currency),
      amount_minor: quote.total_minor,
      currency,
      billing_cycle: formatBillingCycleLabel(quote.billing_cycle, customCycleDays),
      custom_cycle_days: customCycleDays,
      quota_policy: quote.quota_policy ?? null,
      quota_policy_label: formatQuotaPolicyLabel(quote.quota_policy),
      start_date: "—",
      expiry_date: "—",
      payment_status: paymentStatus,
      subscription_status: quote.status === "void" ? "Inactive" : "Pending Activation",
      is_payment_due: isPaymentDue,
      contact_email: quote.contact_email,
      created_at: quote.created_at ?? "",
      quote_id: quote.id,
      invoice_id: invoice?.id ?? null,
      invoice_number: invoice ? `INV-${invoice.id.slice(0, 8).toUpperCase()}` : null,
      quote_status: quote.status,
      quote_status_label: formatLifecycleDocStatus(quote.status, "—"),
      invoice_status: invoice?.status ?? null,
      invoice_status_label: formatLifecycleDocStatus(invoice?.status, "Not generated"),
      quote_revision: quote.revision,
      quote_breakdown: quote.quote_breakdown,
    });
  }
  return rows;
}

export function matchesSubscriptionTab(row: SubscriptionListRow, tabId: SubscriptionTabId): boolean {
  if (tabId === "all") return true;
  if (tabId === "active") return row.subscription_status === "Active";
  if (tabId === "inactive") return row.subscription_status === "Inactive";
  if (tabId === "pending_activation") return row.subscription_status === "Pending Activation";
  if (tabId === "payment_due") return row.is_payment_due === true;
  return row.subscription_status === "Expired";
}

export function computeSubscriptionTabCounts(rows: SubscriptionListRow[]): Record<SubscriptionTabId, number> {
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
  return bMissing ? -1 : a.localeCompare(b);
}

export function filterAndSortSubscriptions(rows: SubscriptionListRow[], options: SubscriptionQueryOptions): SubscriptionListRow[] {
  const q = options.search.trim().toLowerCase();
  const { subscription_status: fSub, payment_status: fPay, billing_cycle: fCycle, from: fFrom, to: fTo } = options.filters;
  const filtered = rows.filter((row) => {
    if (!matchesSubscriptionTab(row, options.tab)) return false;
    if (fSub && fSub !== "All" && row.subscription_status !== fSub) return false;
    if (fPay && fPay !== "All" && row.payment_status !== fPay) return false;
    if (
      fCycle &&
      fCycle !== "All" &&
      row.billing_cycle !== fCycle &&
      !(fCycle === "Custom" && row.billing_cycle.startsWith("Custom"))
    ) {
      return false;
    }
    if (fFrom && (row.start_date === "—" || row.start_date < fFrom)) return false;
    if (fTo && (row.start_date === "—" || row.start_date > fTo)) return false;
    if (!q) return true;
    return [row.subscription_id, row.company_name, row.subscription_name, row.contact_email, row.payment_status, row.subscription_status, row.billing_cycle]
      .join(" ").toLowerCase().includes(q);
  });

  if (!options.sortKey) return filtered;
  const dir = options.sortDir === "desc" ? -1 : 1;
  const key = options.sortKey;
  return [...filtered].sort((a, b) => {
    let cmp = 0;
    if (key === "number_of_users") cmp = a.number_of_users - b.number_of_users;
    else if (key === "subscription_amount") cmp = a.amount_minor - b.amount_minor;
    else if (key === "start_date") cmp = compareDateValue(a.start_date, b.start_date);
    else if (key === "expiry_date") cmp = compareDateValue(a.expiry_date, b.expiry_date);
    else cmp = String((a as unknown as Record<string, unknown>)[key] ?? "").localeCompare(
      String((b as unknown as Record<string, unknown>)[key] ?? ""), undefined, { numeric: true, sensitivity: "base" },
    );
    return cmp * dir;
  });
}

export const SUBSCRIPTION_DIRECTORY_WINDOW_LIMIT = 100;

const DIR_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIR_REQUIRED_METRICS = [
  "users",
  "meeting_minutes",
  "recording_minutes",
  "storage_gb",
  "participant_minutes",
] as const;
const DIR_VALID_CURRENCIES = new Set<BillingCurrency>(["BDT", "USD"]);
const DIR_VALID_CYCLES = new Set<string>(["monthly", "quarterly", "annually", "custom"]);
const DIR_VALID_POLICIES = new Set<string>(["soft", "hard"]);
const DIR_VALID_DOC_STATUSES = new Set<string>(["draft", "issued", "void"]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export class SubscriptionRpcError extends Error {
  status?: number;
  retryable: boolean;
  staleRevision: boolean;
  code?: string;

  constructor(
    message: string,
    options: { status?: number; retryable?: boolean; staleRevision?: boolean; code?: string } = {},
  ) {
    super(message);
    this.name = "SubscriptionRpcError";
    this.status = options.status;
    this.staleRevision = Boolean(options.staleRevision);
    this.retryable =
      options.retryable !== undefined
        ? options.retryable
        : !this.staleRevision && (options.status === undefined || options.status >= 500 || options.status === 408 || options.status === 429);
    this.code = options.code;
  }
}

export function isStaleRevisionError(error: unknown): boolean {
  if (error instanceof SubscriptionRpcError && error.staleRevision) return true;
  const msg = error instanceof Error ? error.message : String(error ?? "");
  return /revision|stale|changed\.?\s*reload|already\s+(?:issued|void|created)|conflict/i.test(msg);
}

export function isDeterministicRejectionError(error: unknown): boolean {
  if (error instanceof SubscriptionRpcError) {
    return !error.retryable && error.status !== undefined && error.status >= 400 && error.status < 500;
  }
  return false;
}

export function assertValidQuoteBreakdownCore(breakdown: QuoteBreakdown): QuoteBreakdown {
  if (!isPlainRecord(breakdown) || !Array.isArray(breakdown.lines)) {
    throw new Error("Quotation financial breakdown is missing.");
  }
  if (
    !isNonNegSafeInt(breakdown.base_minor) ||
    !isNonNegSafeInt(breakdown.subtotal_minor) ||
    !isNonNegSafeInt(breakdown.discount_minor) ||
    !isNonNegSafeInt(breakdown.tax_minor) ||
    !isNonNegSafeInt(breakdown.total_minor)
  ) {
    throw new Error("Quotation financial totals are invalid.");
  }
  if (breakdown.feature_charges_minor !== undefined && !isNonNegSafeInt(breakdown.feature_charges_minor)) {
    throw new Error("Quotation feature charges are invalid.");
  }
  if (breakdown.vat_minor !== undefined && breakdown.vat_minor !== breakdown.tax_minor) {
    throw new Error("Saved quotation VAT amount did not match tax_minor.");
  }

  const lineMap = new Map<string, QuoteBreakdown["lines"][number]>();
  for (const line of breakdown.lines) {
    if (
      !isPlainRecord(line) ||
      typeof line.key !== "string" ||
      !DIR_REQUIRED_METRICS.includes(line.key as (typeof DIR_REQUIRED_METRICS)[number]) ||
      lineMap.has(line.key)
    ) {
      throw new Error("Quotation usage metrics are missing or duplicated.");
    }
    if (
      !isNonNegSafeInt(line.quantity) ||
      !isNonNegSafeInt(line.rate_minor) ||
      !isNonNegSafeInt(line.total_minor) ||
      line.quantity * line.rate_minor !== line.total_minor
    ) {
      throw new Error("Quotation line totals did not match quantity and unit price.");
    }
    lineMap.set(line.key, line);
  }
  if (lineMap.size !== DIR_REQUIRED_METRICS.length) {
    throw new Error("Quotation breakdown is missing required usage metrics.");
  }

  const linesTotal = breakdown.lines.reduce((sum, l) => sum + l.total_minor, 0);
  const featureCharges = breakdown.feature_charges_minor ?? 0;
  if (breakdown.base_minor + featureCharges + linesTotal !== breakdown.subtotal_minor) {
    throw new Error("Quotation subtotal did not match resource and feature charges.");
  }
  if (breakdown.discount_minor > breakdown.subtotal_minor) {
    throw new Error("Quotation discount cannot exceed subtotal.");
  }
  if (breakdown.subtotal_minor - breakdown.discount_minor + breakdown.tax_minor !== breakdown.total_minor) {
    throw new Error("Quotation total did not match subtotal, discount, and VAT arithmetic.");
  }
  return breakdown;
}

export function assertValidQuoteRecord(quote: unknown, contextLabel = "Quotation"): SavedQuote {
  if (!isPlainRecord(quote)) {
    throw new Error(`${contextLabel} record is missing or malformed.`);
  }
  if (typeof quote.id !== "string" || !DIR_UUID_RE.test(quote.id)) {
    throw new Error(`${contextLabel} identifier is invalid.`);
  }
  if (typeof quote.organization_name !== "string" || quote.organization_name.trim().length < 3) {
    throw new Error(`${contextLabel} company name is invalid.`);
  }
  if (typeof quote.contact_email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(quote.contact_email.trim())) {
    throw new Error(`${contextLabel} contact email is invalid.`);
  }
  if (!DIR_VALID_CURRENCIES.has(quote.currency as BillingCurrency)) {
    throw new Error(`${contextLabel} currency is unsupported.`);
  }
  if (typeof quote.billing_cycle !== "string" || !DIR_VALID_CYCLES.has(quote.billing_cycle)) {
    throw new Error(`${contextLabel} billing cycle is invalid.`);
  }
  if (typeof quote.quota_policy !== "string" || !DIR_VALID_POLICIES.has(quote.quota_policy)) {
    throw new Error(`${contextLabel} quota policy is invalid.`);
  }
  if (typeof quote.status !== "string" || !DIR_VALID_DOC_STATUSES.has(quote.status)) {
    throw new Error(`${contextLabel} status is invalid.`);
  }
  if (typeof quote.revision !== "number" || !Number.isSafeInteger(quote.revision) || quote.revision < 1) {
    throw new Error(`${contextLabel} revision is invalid.`);
  }
  if (quote.status === "draft" && quote.issued_at !== null && quote.issued_at !== undefined) {
    throw new Error(`${contextLabel} in draft cannot have an issued timestamp.`);
  }
  if (quote.status === "issued" && (typeof quote.issued_at !== "string" || !quote.issued_at.trim())) {
    throw new Error(`${contextLabel} is marked issued but is missing issued timestamp.`);
  }

  const breakdown = assertValidQuoteBreakdownCore(quote.quote_breakdown as QuoteBreakdown);
  if (
    quote.subtotal_minor !== breakdown.subtotal_minor ||
    quote.discount_minor !== breakdown.discount_minor ||
    quote.tax_minor !== breakdown.tax_minor ||
    quote.total_minor !== breakdown.total_minor ||
    (quote.vat_minor !== undefined && quote.vat_minor !== quote.tax_minor) ||
    (quote.feature_charges_minor !== undefined &&
      quote.feature_charges_minor !== (breakdown.feature_charges_minor ?? 0))
  ) {
    throw new Error(`${contextLabel} summary totals did not match financial breakdown.`);
  }
  return quote as unknown as SavedQuote;
}

export function assertQuotesEquivalent(ackQuote: SavedQuote, listedQuote: SavedQuote): void {
  if (
    ackQuote.id !== listedQuote.id ||
    ackQuote.status !== listedQuote.status ||
    ackQuote.revision !== listedQuote.revision ||
    ackQuote.organization_name !== listedQuote.organization_name ||
    ackQuote.contact_email !== listedQuote.contact_email ||
    ackQuote.currency !== listedQuote.currency ||
    ackQuote.billing_cycle !== listedQuote.billing_cycle ||
    ackQuote.quota_policy !== listedQuote.quota_policy ||
    ackQuote.subtotal_minor !== listedQuote.subtotal_minor ||
    ackQuote.discount_minor !== listedQuote.discount_minor ||
    ackQuote.tax_minor !== listedQuote.tax_minor ||
    ackQuote.total_minor !== listedQuote.total_minor ||
    (ackQuote.issued_at ?? null) !== (listedQuote.issued_at ?? null) ||
    ackQuote.quote_breakdown.base_minor !== listedQuote.quote_breakdown.base_minor
  ) {
    throw new Error("Mutation acknowledgement did not match authoritative SQL readback.");
  }
  const listedLines = new Map(listedQuote.quote_breakdown.lines.map((l) => [l.key, l]));
  for (const ackLine of ackQuote.quote_breakdown.lines) {
    const listedLine = listedLines.get(ackLine.key);
    if (
      !listedLine ||
      ackLine.quantity !== listedLine.quantity ||
      ackLine.rate_minor !== listedLine.rate_minor ||
      ackLine.total_minor !== listedLine.total_minor
    ) {
      throw new Error("Mutation acknowledgement line items did not match authoritative SQL readback.");
    }
  }
}

export function assertValidInvoiceRecord(invoice: unknown, quotes?: SavedQuote[]): SavedInvoice {
  if (!isPlainRecord(invoice)) {
    throw new Error("Invoice record is missing or malformed.");
  }
  if (typeof invoice.id !== "string" || !DIR_UUID_RE.test(invoice.id)) {
    throw new Error("Invoice identifier is invalid.");
  }
  if (typeof invoice.quote_id !== "string" || !DIR_UUID_RE.test(invoice.quote_id)) {
    throw new Error("Invoice linked quotation identifier is invalid.");
  }
  if (typeof invoice.status !== "string" || !DIR_VALID_DOC_STATUSES.has(invoice.status)) {
    throw new Error("Invoice status is invalid.");
  }
  if (!DIR_VALID_CURRENCIES.has(invoice.currency as BillingCurrency)) {
    throw new Error("Invoice currency is invalid.");
  }
  if (!isNonNegSafeInt(invoice.total_minor) || !isNonNegSafeInt(invoice.amount_paid_minor)) {
    throw new Error("Invoice monetary amounts are invalid.");
  }
  if (invoice.status === "draft" && invoice.issued_at !== null && invoice.issued_at !== undefined) {
    throw new Error("Invoice in draft cannot have an issued timestamp.");
  }
  if (invoice.status === "issued" && (typeof invoice.issued_at !== "string" || !invoice.issued_at.trim())) {
    throw new Error("Issued invoice is missing issued timestamp.");
  }

  if (quotes) {
    const linked = quotes.find((q) => q.id === invoice.quote_id);
    if (linked) {
      if (invoice.total_minor !== linked.total_minor || invoice.currency !== linked.currency) {
        throw new Error("Invoice totals or currency do not match the linked quotation.");
      }
      if (invoice.status === "issued" && linked.status === "draft") {
        throw new Error("Invoice cannot be issued while linked quote is draft.");
      }
    }
  }
  return invoice as unknown as SavedInvoice;
}

export function assertValidSubscriptionDirectory<T extends SubscriptionDirectory>(raw: unknown): T {
  if (!isPlainRecord(raw) || !Array.isArray(raw.quotes) || !Array.isArray(raw.invoices)) {
    throw new Error("Subscription directory readback is malformed.");
  }
  const quoteIds = new Set<string>();
  const validatedQuotes: SavedQuote[] = [];
  for (const item of raw.quotes) {
    const q = assertValidQuoteRecord(item, "Directory quotation");
    if (quoteIds.has(q.id)) {
      throw new Error("Duplicate quotation identifier in directory readback.");
    }
    quoteIds.add(q.id);
    validatedQuotes.push(q);
  }
  const invoiceIds = new Set<string>();
  for (const invItem of raw.invoices) {
    const inv = assertValidInvoiceRecord(invItem, validatedQuotes);
    if (invoiceIds.has(inv.id)) {
      throw new Error("Duplicate invoice identifier in directory readback.");
    }
    invoiceIds.add(inv.id);
  }
  return raw as unknown as T;
}

export type QuoteTransitionAction = "issue_quote" | "void_quote" | "create_invoice" | "issue_invoice";

export function assertQuoteTransitionAckAndReadback(
  action: QuoteTransitionAction,
  ack: { quote?: SavedQuote; invoice?: SavedInvoice } | null | undefined,
  directory: SubscriptionDirectory,
  currentQuote: SavedQuote,
  currentInvoice?: SavedInvoice | null,
): { quote: SavedQuote; invoice: SavedInvoice | null } {
  const verifiedDirectory = assertValidSubscriptionDirectory(directory);
  const listedQuote = verifiedDirectory.quotes.find((q) => q.id === currentQuote.id);
  if (!listedQuote) {
    throw new Error("Updated quotation could not be found in authoritative SQL readback.");
  }
  const listedInvoice =
    verifiedDirectory.invoices.find(
      (inv) => inv.quote_id === currentQuote.id && (!currentInvoice || inv.id === currentInvoice.id),
    ) ?? null;

  if (action === "issue_quote" || action === "void_quote") {
    const targetStatus = action === "issue_quote" ? "issued" : "void";
    if (ack?.quote) {
      const validAck = assertValidQuoteRecord(ack.quote, "Transition acknowledgement");
      if (validAck.id !== currentQuote.id) {
        throw new Error("Mutation acknowledgement referenced a different quotation.");
      }
      if (validAck.revision < currentQuote.revision + 1) {
        throw new Error("Mutation acknowledgement returned a stale quote revision.");
      }
      if (validAck.status !== targetStatus) {
        throw new Error(`Mutation acknowledgement did not confirm ${targetStatus} status.`);
      }
      assertQuotesEquivalent(validAck, listedQuote);
    }
    if (listedQuote.revision < currentQuote.revision + 1) {
      throw new Error("Authoritative SQL readback returned a stale quote revision.");
    }
    if (listedQuote.status !== targetStatus) {
      throw new Error(`Authoritative SQL readback did not confirm ${targetStatus} status.`);
    }
    return { quote: listedQuote, invoice: listedInvoice };
  }

  if (action === "create_invoice") {
    if (listedQuote.status !== "issued") {
      throw new Error("Cannot generate an invoice for a quotation that is not issued.");
    }
    if (ack?.invoice) {
      const validAckInv = assertValidInvoiceRecord(ack.invoice, [listedQuote]);
      if (validAckInv.quote_id !== currentQuote.id || validAckInv.status !== "draft") {
        throw new Error("Invoice creation acknowledgement did not match a draft invoice for this quote.");
      }
      if (!listedInvoice || listedInvoice.id !== validAckInv.id) {
        throw new Error("Created invoice is missing from authoritative SQL readback.");
      }
      if (
        listedInvoice.total_minor !== validAckInv.total_minor ||
        listedInvoice.status !== validAckInv.status ||
        listedInvoice.currency !== validAckInv.currency
      ) {
        throw new Error("Created invoice acknowledgement did not match authoritative SQL readback.");
      }
    }
    if (!listedInvoice || listedInvoice.status !== "draft") {
      throw new Error("Invoice creation could not be verified in SQL readback.");
    }
    return { quote: listedQuote, invoice: listedInvoice };
  }

  if (listedQuote.status !== "issued") {
    throw new Error("Cannot issue an invoice while the linked quotation is not issued.");
  }
  if (ack?.invoice) {
    const validAckInv = assertValidInvoiceRecord(ack.invoice, [listedQuote]);
    if (
      validAckInv.quote_id !== currentQuote.id ||
      validAckInv.status !== "issued" ||
      !validAckInv.issued_at ||
      (currentInvoice && validAckInv.id !== currentInvoice.id)
    ) {
      throw new Error("Invoice issuance acknowledgement did not confirm issued state.");
    }
    if (!listedInvoice || listedInvoice.id !== validAckInv.id) {
      throw new Error("Issued invoice could not be found in authoritative SQL readback.");
    }
    if (
      listedInvoice.status !== "issued" ||
      !listedInvoice.issued_at ||
      listedInvoice.total_minor !== validAckInv.total_minor
    ) {
      throw new Error("Issued invoice acknowledgement did not match authoritative SQL readback.");
    }
  }
  if (!listedInvoice || listedInvoice.status !== "issued" || !listedInvoice.issued_at) {
    throw new Error("Invoice issuance could not be confirmed in SQL readback.");
  }
  return { quote: listedQuote, invoice: listedInvoice };
}

export type TransitionRecoveryInspection = {
  outcome: "verified" | "stale_revision" | "not_applied" | "missing";
  quote: SavedQuote | null;
  invoice: SavedInvoice | null;
  message: string;
};

export function inspectTransitionRecovery(
  action: QuoteTransitionAction,
  currentQuote: SavedQuote,
  currentInvoice: SavedInvoice | null,
  ackReceived: boolean,
  directory: SubscriptionDirectory,
): TransitionRecoveryInspection {
  const quotes = Array.isArray(directory?.quotes) ? directory.quotes : [];
  const invoices = Array.isArray(directory?.invoices) ? directory.invoices : [];
  const foundQuote = quotes.find((q) => q.id === currentQuote.id) ?? null;
  if (!foundQuote) {
    return {
      outcome: "missing",
      quote: null,
      invoice: null,
      message: "Quotation record was not found in the current directory window. Refresh to inspect.",
    };
  }
  let validQuote: SavedQuote;
  try {
    validQuote = assertValidQuoteRecord(foundQuote, "Recovered quotation");
  } catch (err) {
    return {
      outcome: "not_applied",
      quote: null,
      invoice: null,
      message: err instanceof Error ? err.message : "Recovered quotation failed integrity check.",
    };
  }
  const foundInvoice =
    invoices.find((inv) => inv.quote_id === validQuote.id && (!currentInvoice || inv.id === currentInvoice.id)) ??
    null;

  if (action === "issue_quote" || action === "void_quote") {
    const targetStatus = action === "issue_quote" ? "issued" : "void";
    if (validQuote.status === targetStatus && validQuote.revision >= currentQuote.revision + 1) {
      return {
        outcome: ackReceived ? "verified" : "stale_revision",
        quote: validQuote,
        invoice: foundInvoice,
        message: ackReceived
          ? `Quotation confirmed ${targetStatus} in SQL readback.`
          : `Server readback already shows this quote as ${targetStatus} (revision ${validQuote.revision}). Review the updated record.`,
      };
    }
    if (validQuote.revision > currentQuote.revision || validQuote.status !== currentQuote.status) {
      return {
        outcome: "stale_revision",
        quote: validQuote,
        invoice: foundInvoice,
        message: `Quotation changed concurrently to ${validQuote.status} (revision ${validQuote.revision}). Review before retrying.`,
      };
    }
    return {
      outcome: "not_applied",
      quote: validQuote,
      invoice: foundInvoice,
      message: `Quotation remains in ${validQuote.status} status (revision ${validQuote.revision}); the update was not applied.`,
    };
  }

  if (action === "create_invoice") {
    if (foundInvoice && foundInvoice.status === "draft") {
      return {
        outcome: ackReceived ? "verified" : "stale_revision",
        quote: validQuote,
        invoice: foundInvoice,
        message: ackReceived
          ? "Draft invoice confirmed in SQL readback."
          : "A draft invoice already exists for this quotation in SQL readback.",
      };
    }
    if (foundInvoice && foundInvoice.status === "issued") {
      return {
        outcome: "stale_revision",
        quote: validQuote,
        invoice: foundInvoice,
        message: "Server readback already shows an issued invoice for this quotation.",
      };
    }
    return {
      outcome: "not_applied",
      quote: validQuote,
      invoice: null,
      message: "No invoice record was found in SQL readback.",
    };
  }

  if (foundInvoice && foundInvoice.status === "issued" && foundInvoice.issued_at) {
    return {
      outcome: ackReceived ? "verified" : "stale_revision",
      quote: validQuote,
      invoice: foundInvoice,
      message: ackReceived
        ? "Issued invoice confirmed in SQL readback."
        : "Server readback already shows this invoice as issued.",
    };
  }
  return {
    outcome: "not_applied",
    quote: validQuote,
    invoice: foundInvoice,
    message: "Invoice remains unissued in SQL readback; retry after refreshing.",
  };
}

export interface TenantAuthorizationSummary {
  globalIsolationCertified: boolean;
  companyAuthorized: boolean;
  subscriptionActivated: boolean;
  paymentStatus: "provider_not_connected" | "not_billed" | "paid" | "partially_paid" | "unpaid";
  activeTenantAccess: boolean;
}

export function deriveTenantAuthorizationSummary(input: {
  directory?: Pick<SubscriptionDirectory, "tenant_isolation_certified" | "payment_provider_connected"> | null;
  company?: {
    lifecycle_state?: string | null;
    workspace_activation_enabled?: boolean | null;
    subscription_activated?: boolean | null;
    tenant_isolation_certified?: boolean | null;
  } | null;
  invoice?: SavedInvoice | null;
}): TenantAuthorizationSummary {
  const globalIsolationCertified = Boolean(
    input.directory
      ? input.directory.tenant_isolation_certified === true
      : input.company?.tenant_isolation_certified === true,
  );

  const companyAuthorized = Boolean(
    input.company &&
      input.company.lifecycle_state === "active" &&
      input.company.workspace_activation_enabled === true,
  );
  const subscriptionActivated = Boolean(input.company && input.company.subscription_activated === true);

  let paymentStatus: TenantAuthorizationSummary["paymentStatus"] = "not_billed";
  if (input.directory?.payment_provider_connected !== true) {
    paymentStatus = "provider_not_connected";
  } else if (input.invoice) {
    if (
      input.invoice.status === "issued" &&
      input.invoice.total_minor > 0 &&
      input.invoice.amount_paid_minor >= input.invoice.total_minor
    ) {
      paymentStatus = "paid";
    } else if (input.invoice.status === "issued" && input.invoice.amount_paid_minor > 0) {
      paymentStatus = "partially_paid";
    } else {
      paymentStatus = "unpaid";
    }
  }

  const activeTenantAccess = globalIsolationCertified && companyAuthorized && subscriptionActivated;
  return {
    globalIsolationCertified,
    companyAuthorized,
    subscriptionActivated,
    paymentStatus,
    activeTenantAccess,
  };
}


