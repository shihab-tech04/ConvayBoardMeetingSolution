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
      created_at: quote.created_at,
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
