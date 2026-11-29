import test from "node:test";
import assert from "node:assert/strict";
import {
  buildQuotationDocumentModel,
  buildQuotationPdfBytes,
} from "../src/app/services/saas/quotationDocument.ts";
import type { SavedInvoice, SavedQuote } from "../src/app/services/saas/subscriptionQuotes.ts";

const sampleQuote: SavedQuote = {
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  organization_name: "Sonali Bank PLC",
  contact_email: "billing@sonalibank.example.com",
  currency: "BDT",
  billing_cycle: "annually",
  quota_policy: "hard",
  status: "issued",
  revision: 2,
  quote_input: {},
  quote_breakdown: {
    lines: [
      { key: "users", quantity: 25, rate_minor: 100_000, total_minor: 2_500_000 },
      { key: "meeting_minutes", quantity: 5000, rate_minor: 50, total_minor: 250_000 },
      { key: "recording_minutes", quantity: 1000, rate_minor: 100, total_minor: 100_000 },
      { key: "storage_gb", quantity: 200, rate_minor: 1500, total_minor: 300_000 },
      { key: "participant_minutes", quantity: 0, rate_minor: 0, total_minor: 0 },
    ],
    base_minor: 400_000,
    subtotal_minor: 3_550_000,
    discount_minor: 355_000,
    tax_minor: 479_250,
    total_minor: 3_674_250,
  },
  subtotal_minor: 3_550_000,
  discount_minor: 355_000,
  tax_minor: 479_250,
  total_minor: 3_674_250,
  created_at: "2026-11-28T09:00:00Z",
  issued_at: "2026-11-28T09:05:00Z",
};

test("buildQuotationDocumentModel builds accurate metadata, features, and invoice flags", () => {
  const model = buildQuotationDocumentModel(sampleQuote, null, {
    subscriptionName: "Enterprise Board Suite",
    configuredFeatures: [
      { key: "transcription", label: "Transcription", enabled: true, priceMinor: 250_000, valid: true },
      { key: "ai_meeting_summary", label: "AI meeting summary", enabled: true, priceMinor: 150_000, valid: true },
    ],
  });

  assert.equal(model.quotationNumber, "QTE-BBBBBBBB");
  assert.equal(model.statusLabel, "Issued");
  assert.equal(model.billingCycleLabel, "Yearly");
  assert.equal(model.subscriptionName, "Enterprise Board Suite");
  assert.equal(model.configuredFeatures.length, 2);
  assert.equal(model.discountPercentLabel, "10%");
  assert.equal(model.vatPercentLabel, "15%");
  assert.equal(model.canGenerateInvoice, true);
  assert.equal(model.canIssueInvoice, false);
});

test("buildQuotationDocumentModel switches eligibility flags when draft invoice exists without inventing subscriptionName", () => {
  const draftInvoice: SavedInvoice = {
    id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    quote_id: sampleQuote.id,
    status: "draft",
    currency: "BDT",
    total_minor: sampleQuote.total_minor,
    amount_paid_minor: 0,
    created_at: "2026-11-28T10:00:00Z",
    issued_at: null,
  };
  const model = buildQuotationDocumentModel(sampleQuote, draftInvoice);
  assert.equal(model.subscriptionName, null);
  assert.equal(model.featuresItemized, false);
  assert.equal(model.invoiceNumber, "INV-CCCCCCCC");
  assert.equal(model.invoiceStatus, "draft");
  assert.equal(model.configuredFeatures[0]?.label, "Additional features bundle");
  assert.equal(model.canGenerateInvoice, false);
  assert.equal(model.canIssueInvoice, true);
});

test("buildQuotationPdfBytes produces valid WinAnsi-safe PDF binary bytes with and without subscriptionName", async () => {
  const modelWithOptions = buildQuotationDocumentModel(sampleQuote, null, {
    subscriptionName: "Enterprise Board Suite",
    configuredFeatures: [
      { key: "meeting_recording", label: "Meeting recording", enabled: true, priceMinor: 400_000, valid: true },
    ],
  });
  assert.equal(modelWithOptions.featuresItemized, true);
  const pdf1 = await buildQuotationPdfBytes(modelWithOptions);
  assert.ok(pdf1.length > 500);
  assert.equal(new TextDecoder().decode(pdf1.slice(0, 5)), "%PDF-");

  const directModel = buildQuotationDocumentModel(sampleQuote, null);
  const pdf2 = await buildQuotationPdfBytes(directModel);
  assert.ok(pdf2.length > 500);
  assert.equal(new TextDecoder().decode(pdf2.slice(0, 5)), "%PDF-");
});

test("buildQuotationDocumentModel distinguishes persisted readback from session preview and separates lifecycles", () => {
  const quoteWithPersistedContract: SavedQuote = {
    ...sampleQuote,
    company_id: "12345678-1234-4123-8123-123456789012",
    subscription_name: "Persisted Governance Suite",
    billing_cycle: "custom",
    custom_cycle_days: 45,
    status: "draft",
    revision: 1,
    issued_at: null,
    quote_input: {
      discount_bps: 1000,
      tax_bps: 1500,
      features: [
        { key: "transcription", label: "Transcription", enabled: true, price_minor: 250_000 },
      ],
    },
  };
  const zeroIssuedInvoice: SavedInvoice = {
    id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    quote_id: sampleQuote.id,
    status: "issued",
    currency: "BDT",
    total_minor: 0,
    amount_paid_minor: 0,
    created_at: "2026-11-28T10:00:00Z",
    issued_at: "2026-11-28T10:05:00Z",
  };
  const model = buildQuotationDocumentModel(quoteWithPersistedContract, zeroIssuedInvoice, {
    tenantIsolationCertified: false,
  });
  assert.equal(model.companyLinkPersisted, true);
  assert.equal(model.subscriptionNamePersisted, true);
  assert.equal(model.featuresPersistedItemized, true);
  assert.equal(model.billingCycleLabel, "Custom (45 days)");
  assert.equal(model.discountPercentLabel, "10%");
  assert.equal(model.vatPercentLabel, "15%");
  assert.equal(model.paymentStatusLabel, "Unpaid");
  assert.equal(model.subscriptionStatusLabel, "Pending Activation");
  assert.equal(model.tenantAccessLabel, "Not activated");
  assert.equal(model.canIssueQuote, true);
});
