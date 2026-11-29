import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import type { BillingCurrency, SavedInvoice, SavedQuote } from "./subscriptionQuotes";
import { CONFIG_RESOURCES, formatPdfMoney, formatSubscriptionMoney, type FeatureCostLine } from "./subscriptionPricing";
import { formatBillingCycleLabel } from "./subscriptionDirectory";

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
  companyName: string;
  contactEmail: string;
  subscriptionName: string | null;
  billingCycleLabel: string;
  quotaPolicyLabel: string;
  currency: BillingCurrency;
  createdDateLabel: string;
  issuedDateLabel: string;
  resourceRows: QuotationResourceRow[];
  configuredFeatures: QuotationFeatureRow[];
  featuresItemized: boolean;
  additionalFeaturesMinor: number;
  subtotalMinor: number;
  discountMinor: number;
  discountPercentLabel: string;
  vatMinor: number;
  vatPercentLabel: string;
  totalMinor: number;
  invoiceNumber: string | null;
  invoiceStatus: SavedInvoice["status"] | null;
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

export function buildQuotationDocumentModel(
  quote: SavedQuote,
  invoice: SavedInvoice | null,
  options?: { configuredFeatures?: FeatureCostLine[]; subscriptionName?: string },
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
  const hasItemizedFeatures = Boolean(options?.configuredFeatures && options.configuredFeatures.length > 0);
  const configuredFeatures: QuotationFeatureRow[] = hasItemizedFeatures
    ? options!.configuredFeatures!.map((f) => ({ label: f.label, amountMinor: f.priceMinor }))
    : baseMinor > 0
      ? [{ label: "Additional features bundle", amountMinor: baseMinor }]
      : [];

  const persistedSubscriptionName =
    typeof (quote.quote_input as { subscription_name?: unknown })?.subscription_name === "string"
      ? (quote.quote_input as { subscription_name: string }).subscription_name.trim()
      : "";
  const subscriptionName = options?.subscriptionName?.trim() || persistedSubscriptionName || null;

  const cycleLabel = formatBillingCycleLabel(quote.billing_cycle);
  const taxableMinor = Math.max(0, quote.subtotal_minor - quote.discount_minor);

  return {
    quoteId: quote.id,
    quotationNumber: `QTE-${quote.id.slice(0, 8).toUpperCase()}`,
    revision: quote.revision,
    statusLabel: quote.status === "issued" ? "Issued" : quote.status === "void" ? "Void" : "Draft",
    companyName: quote.organization_name,
    contactEmail: quote.contact_email,
    subscriptionName,
    billingCycleLabel: cycleLabel,
    quotaPolicyLabel: quote.quota_policy === "hard" ? "Hard limit" : "Soft limit / alert",
    currency: quote.currency,
    createdDateLabel: formatQuoteDate(quote.created_at),
    issuedDateLabel: formatQuoteDate(quote.issued_at),
    resourceRows,
    configuredFeatures,
    featuresItemized: hasItemizedFeatures,
    additionalFeaturesMinor: baseMinor,
    subtotalMinor: quote.subtotal_minor,
    discountMinor: quote.discount_minor,
    discountPercentLabel: deriveRateLabel(quote.discount_minor, quote.subtotal_minor),
    vatMinor: quote.tax_minor,
    vatPercentLabel: deriveRateLabel(quote.tax_minor, taxableMinor),
    totalMinor: quote.total_minor,
    invoiceNumber: invoice ? `INV-${invoice.id.slice(0, 8).toUpperCase()}` : null,
    invoiceStatus: invoice?.status ?? null,
    canGenerateInvoice: quote.status === "issued" && !invoice,
    canIssueInvoice: invoice?.status === "draft",
  };
}

/** Generates a structured, printable Quotation PDF binary using pdf-lib. */
export async function buildQuotationPdfBytes(model: QuotationDocumentModel): Promise<Uint8Array> {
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
  drawText(model.quotationNumber, right - 120, y, { bold: true, size: 12, color: accent });
  drawText(`Status: ${model.statusLabel} (Rev ${model.revision})`, right - 120, y - 16, { size: 9.5, color: muted });
  y -= 44;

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
  drawText(
    model.subscriptionName ? `Plan: ${model.subscriptionName}` : `Usage Policy: ${model.quotaPolicyLabel}`,
    left,
    y,
  );
  drawText(`Billing Cycle: ${model.billingCycleLabel}`, 330, y);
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

  if (model.configuredFeatures.length > 0) {
    y -= 10;
    drawText("Configured Additional Features", left, y, { bold: true, size: 10.5, color: accent });
    y -= 16;
    for (const feat of model.configuredFeatures) {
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
