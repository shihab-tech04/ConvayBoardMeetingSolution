import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import type { BillingCurrency, SavedInvoice, SavedQuote } from "./subscriptionQuotes";
import { CONFIG_RESOURCES, formatPdfMoney, formatSubscriptionMoney, type FeatureCostLine } from "./subscriptionPricing";
import { deriveInvoicePaymentCondition, formatBillingCycleLabel } from "./subscriptionDirectory";

export interface QuotationResourceRow {
  key: string;
  label: string;
  unitLabel: string;
  quantity: number;
  unitPriceMinor: number;
  totalMinor: number;
}

export interface QuotationFeatureRow {
  label: string;
  amountMinor: number;
}

export interface QuotationDocumentModel {
  quoteId: string;
  quotationNumber: string;
  revision: number;
  statusLabel: string;
  companyId: string | null;
  companyLinkPersisted: boolean;
  companyName: string;
  contactEmail: string;
  subscriptionName: string | null;
  subscriptionNamePersisted: boolean;
  billingCycleLabel: string;
  quotaPolicyLabel: string;
  currency: BillingCurrency;
  createdDateLabel: string;
  issuedDateLabel: string;
  resourceRows: QuotationResourceRow[];
  configuredFeatures: QuotationFeatureRow[];
  featuresItemized: boolean;
  featuresPersistedItemized: boolean;
  additionalFeaturesMinor: number;
  subtotalMinor: number;
  discountMinor: number;
  discountPercentLabel: string;
  vatMinor: number;
  vatPercentLabel: string;
  totalMinor: number;
  invoiceNumber: string | null;
  invoiceStatus: SavedInvoice["status"] | null;
  paymentStatusLabel: string;
  subscriptionStatusLabel: string;
  globalIsolationLabel: string;
  tenantAccessLabel: string;
  directoryVerified: boolean;
  officialBillingRecord: boolean;
  canIssueQuote: boolean;
  canGenerateInvoice: boolean;
  canIssueInvoice: boolean;
}

function formatQuoteDate(iso: string | null | undefined): string {
  if (!iso) return "Not issued";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10) || "—";
  return d.toLocaleDateString("en-GB", { year: "numeric", month: "short", day: "2-digit" });
}

function deriveRateLabel(numerator: number, denominator: number): string {
  if (denominator <= 0 || numerator <= 0) return "0%";
  const pct = (numerator / denominator) * 100;
  return `${pct.toFixed(2).replace(/\.?0+$/, "")}%`;
}

function formatBpsLabel(rawBps: unknown, numerator: number, denominator: number): string {
  if (typeof rawBps === "number" && Number.isSafeInteger(rawBps) && rawBps >= 0 && rawBps <= 10_000) {
    return `${(rawBps / 100).toFixed(2).replace(/\.?0+$/, "")}%`;
  }
  return deriveRateLabel(numerator, denominator);
}

function readPersistedFeatures(quote: SavedQuote): QuotationFeatureRow[] | null {
  const rawFeatures = (quote.quote_input as { features?: unknown } | undefined)?.features;
  if (!Array.isArray(rawFeatures)) return null;
  const rows: QuotationFeatureRow[] = [];
  for (const item of rawFeatures) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (rec.enabled !== true || typeof rec.label !== "string" || !rec.label.trim()) continue;
    const minor = Number(rec.price_minor ?? 0);
    rows.push({
      label: rec.label.trim(),
      amountMinor: Number.isFinite(minor) && minor >= 0 ? Math.round(minor) : 0,
    });
  }
  return rows.length > 0 ? rows : null;
}

export function buildQuotationDocumentModel(
  quote: SavedQuote,
  invoice: SavedInvoice | null,
  options?: {
    configuredFeatures?: FeatureCostLine[];
    subscriptionName?: string;
    companyId?: string | null;
    tenantIsolationCertified?: boolean;
    directoryVerified?: boolean;
    stale?: boolean;
  },
): QuotationDocumentModel {
  const lines = Array.isArray(quote.quote_breakdown?.lines) ? quote.quote_breakdown.lines : [];
  const lineMap = new Map(lines.map((l) => [l.key, l]));

  const resourceRows: QuotationResourceRow[] = CONFIG_RESOURCES.map((meta) => {
    const line = lineMap.get(meta.key);
    return {
      key: meta.key,
      label: meta.label,
      unitLabel: meta.unitLabel,
      quantity: line?.quantity ?? 0,
      unitPriceMinor: line?.rate_minor ?? 0,
      totalMinor: line?.total_minor ?? 0,
    };
  });

  const extraParticipant = lineMap.get("participant_minutes");
  if (extraParticipant && (extraParticipant.quantity > 0 || extraParticipant.total_minor > 0)) {
    resourceRows.push({
      key: "participant_minutes",
      label: "LiveKit participant time",
      unitLabel: "participant-minute",
      quantity: extraParticipant.quantity,
      unitPriceMinor: extraParticipant.rate_minor,
      totalMinor: extraParticipant.total_minor,
    });
  }

  const baseMinor = quote.quote_breakdown?.base_minor ?? 0;
  const persistedFeatures = readPersistedFeatures(quote);
  const hasSessionFeatures = Boolean(options?.configuredFeatures && options.configuredFeatures.length > 0);
  const featuresItemized = Boolean(persistedFeatures && persistedFeatures.length > 0) || hasSessionFeatures;
  const featuresPersistedItemized = Boolean(persistedFeatures && persistedFeatures.length > 0);
  const configuredFeatures: QuotationFeatureRow[] = featuresPersistedItemized
    ? persistedFeatures!
    : hasSessionFeatures
      ? options!.configuredFeatures!.map((f) => ({ label: f.label, amountMinor: f.priceMinor }))
      : baseMinor > 0
        ? [{ label: "Additional features bundle", amountMinor: baseMinor }]
        : [];

  const quoteInput = quote.quote_input as Record<string, unknown> | undefined;
  const persistedSubscriptionName =
    typeof quote.subscription_name === "string" && quote.subscription_name.trim()
      ? quote.subscription_name.trim()
      : typeof quoteInput?.subscription_name === "string"
        ? quoteInput.subscription_name.trim()
        : "";
  const subscriptionNamePersisted = Boolean(persistedSubscriptionName);
  const subscriptionName = persistedSubscriptionName || options?.subscriptionName?.trim() || null;

  const persistedCompanyId =
    typeof quote.company_id === "string" && quote.company_id.trim()
      ? quote.company_id.trim()
      : typeof quoteInput?.company_id === "string" && quoteInput.company_id.trim()
        ? quoteInput.company_id.trim()
        : null;
  const companyLinkPersisted = Boolean(persistedCompanyId);
  const companyId = persistedCompanyId ?? options?.companyId ?? null;

  const customCycleDays =
    typeof quote.custom_cycle_days === "number"
      ? quote.custom_cycle_days
      : typeof quoteInput?.custom_cycle_days === "number"
        ? quoteInput.custom_cycle_days
        : null;
  const cycleLabel = formatBillingCycleLabel(quote.billing_cycle, customCycleDays);
  const taxableMinor = Math.max(0, quote.subtotal_minor - quote.discount_minor);

  const paymentCondition = invoice
    ? deriveInvoicePaymentCondition(invoice).paymentStatus
    : "Not billed";
  const subscriptionStatusLabel = quote.status === "void" ? "Inactive" : "Pending Activation";
  const globalIsolationLabel = options?.tenantIsolationCertified ? "Certified" : "Not certified";
  // Tenant isolation certification alone never activates an individual tenant subscription.
  const tenantAccessLabel = "Not activated";
  const directoryVerified = options?.directoryVerified !== false;
  const officialBillingRecord =
    quote.status === "issued" &&
    Boolean(quote.issued_at) &&
    directoryVerified &&
    !options?.stale;

  return {
    quoteId: quote.id,
    quotationNumber: `QTE-${quote.id.slice(0, 8).toUpperCase()}`,
    revision: quote.revision,
    statusLabel: quote.status === "issued" ? "Issued" : quote.status === "void" ? "Void" : "Draft",
    companyId,
    companyLinkPersisted,
    companyName: quote.organization_name,
    contactEmail: quote.contact_email,
    subscriptionName,
    subscriptionNamePersisted,
    billingCycleLabel: cycleLabel,
    quotaPolicyLabel: quote.quota_policy === "hard" ? "Hard limit" : "Soft limit / alert",
    currency: quote.currency,
    createdDateLabel: formatQuoteDate(quote.created_at),
    issuedDateLabel: formatQuoteDate(quote.issued_at),
    resourceRows,
    configuredFeatures,
    featuresItemized,
    featuresPersistedItemized,
    additionalFeaturesMinor: baseMinor,
    subtotalMinor: quote.subtotal_minor,
    discountMinor: quote.discount_minor,
    discountPercentLabel: formatBpsLabel(quoteInput?.discount_bps, quote.discount_minor, quote.subtotal_minor),
    vatMinor: quote.tax_minor,
    vatPercentLabel: formatBpsLabel(quoteInput?.tax_bps, quote.tax_minor, taxableMinor),
    totalMinor: quote.total_minor,
    invoiceNumber: invoice ? `INV-${invoice.id.slice(0, 8).toUpperCase()}` : null,
    invoiceStatus: invoice?.status ?? null,
    paymentStatusLabel: paymentCondition,
    subscriptionStatusLabel,
    globalIsolationLabel,
    tenantAccessLabel,
    directoryVerified,
    officialBillingRecord,
    canIssueQuote: quote.status === "draft",
    canGenerateInvoice: quote.status === "issued" && !invoice,
    canIssueInvoice: invoice?.status === "draft",
  };
}

/** Generates a structured, printable Quotation PDF binary using pdf-lib.
 * Never exports draft/void/unverified quotations or unpersisted session-only preview fields.
 */
export async function buildQuotationPdfBytes(model: QuotationDocumentModel): Promise<Uint8Array> {
  if (model.statusLabel !== "Issued" || !model.officialBillingRecord) {
    throw new Error(
      "Draft, void, or unverified quotations cannot be exported as official billing PDFs.",
    );
  }

  const doc = await PDFDocument.create();
  const page = doc.addPage([595.28, 841.89]); // A4
  const fontRegular = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);

  const ink = rgb(0.13, 0.11, 0.2);
  const muted = rgb(0.38, 0.36, 0.45);
  const accent = rgb(0.22, 0.17, 0.51);
  const lineColor = rgb(0.88, 0.87, 0.94);

  let y = 785;
  const left = 48;
  const right = 547;

  const drawText = (text: string, x: number, posY: number, opts?: { bold?: boolean; size?: number; color?: ReturnType<typeof rgb> }) => {
    page.drawText(text, {
      x,
      y: posY,
      size: opts?.size ?? 10,
      font: opts?.bold ? fontBold : fontRegular,
      color: opts?.color ?? ink,
    });
  };

  drawText("CONVAY", left, y, { bold: true, size: 12, color: accent });
  drawText("SUBSCRIPTION QUOTATION", left, y - 22, { bold: true, size: 18, color: ink });
  drawText(model.quotationNumber, right - 150, y, { bold: true, size: 12, color: accent });
  drawText(`Quote: ${model.statusLabel} (Rev ${model.revision})`, right - 150, y - 16, { size: 9.5, color: muted });
  drawText(`Payment: ${model.paymentStatusLabel} · Sub: ${model.subscriptionStatusLabel}`, right - 220, y - 30, { size: 8.5, color: muted });
  y -= 50;

  page.drawLine({ start: { x: left, y }, end: { x: right, y }, thickness: 1, color: lineColor });
  y -= 20;

  drawText("Company & Contact", left, y, { bold: true, size: 10.5, color: accent });
  drawText("Quotation Schedule", 330, y, { bold: true, size: 10.5, color: accent });
  y -= 16;
  drawText(`Company: ${model.companyName}`, left, y);
  drawText(`Created Date: ${model.createdDateLabel}`, 330, y);
  y -= 15;
  drawText(`Contact Email: ${model.contactEmail}`, left, y);
  drawText(`Issued Date: ${model.issuedDateLabel}`, 330, y);
  y -= 15;
  drawText(`Usage Policy: ${model.quotaPolicyLabel}`, left, y);
  drawText(`Billing Cycle: ${model.billingCycleLabel}`, 330, y);
  if (model.companyLinkPersisted && model.companyId) {
    y -= 15;
    drawText(`Company ID: ${model.companyId}`, left, y);
  }
  if (model.subscriptionNamePersisted && model.subscriptionName) {
    y -= 15;
    drawText(`Plan: ${model.subscriptionName}`, left, y);
  }
  y -= 28;

  drawText("Resource Allocation", left, y, { bold: true, size: 10.5, color: accent });
  y -= 14;
  page.drawRectangle({ x: left, y: y - 4, width: right - left, height: 20, color: rgb(0.96, 0.96, 0.99) });
  drawText("Resource", left + 6, y + 2, { bold: true, size: 9.5 });
  drawText("Quantity", 260, y + 2, { bold: true, size: 9.5 });
  drawText("Unit Price", 345, y + 2, { bold: true, size: 9.5 });
  drawText("Amount", 455, y + 2, { bold: true, size: 9.5 });
  y -= 22;

  for (const row of model.resourceRows) {
    drawText(`${row.label}`, left + 6, y, { size: 9.5 });
    drawText(`${row.quantity.toLocaleString()} ${row.unitLabel}`, 260, y, { size: 9.5 });
    drawText(formatPdfMoney(row.unitPriceMinor, model.currency), 345, y, { size: 9.5 });
    drawText(formatPdfMoney(row.totalMinor, model.currency), 455, y, { bold: true, size: 9.5 });
    y -= 18;
  }

  const officialFeatures: QuotationFeatureRow[] = model.featuresPersistedItemized
    ? model.configuredFeatures
    : model.additionalFeaturesMinor > 0
      ? [{ label: "Additional features bundle", amountMinor: model.additionalFeaturesMinor }]
      : [];

  if (officialFeatures.length > 0) {
    y -= 10;
    drawText("Configured Additional Features", left, y, { bold: true, size: 10.5, color: accent });
    y -= 16;
    for (const feat of officialFeatures) {
      drawText(`- ${feat.label}`, left + 6, y, { size: 9.5 });
      drawText(formatPdfMoney(feat.amountMinor, model.currency), 455, y, { bold: true, size: 9.5 });
      y -= 16;
    }
  }

  y -= 14;
  page.drawLine({ start: { x: 310, y }, end: { x: right, y }, thickness: 1, color: lineColor });
  y -= 18;

  drawText("Subtotal", 320, y, { size: 10, color: muted });
  drawText(formatPdfMoney(model.subtotalMinor, model.currency), 455, y, { bold: true, size: 10 });
  y -= 16;
  drawText(`Discount (${model.discountPercentLabel})`, 320, y, { size: 10, color: muted });
  drawText(`-${formatPdfMoney(model.discountMinor, model.currency)}`, 455, y, { bold: true, size: 10 });
  y -= 16;
  drawText(`VAT (${model.vatPercentLabel})`, 320, y, { size: 10, color: muted });
  drawText(formatPdfMoney(model.vatMinor, model.currency), 455, y, { bold: true, size: 10 });
  y -= 20;

  page.drawRectangle({ x: 310, y: y - 6, width: right - 310, height: 24, color: rgb(0.94, 0.93, 0.98) });
  drawText("Total Amount", 320, y + 2, { bold: true, size: 11, color: ink });
  drawText(formatPdfMoney(model.totalMinor, model.currency), 455, y + 2, { bold: true, size: 11, color: accent });

  return doc.save();
}

export { formatSubscriptionMoney };
