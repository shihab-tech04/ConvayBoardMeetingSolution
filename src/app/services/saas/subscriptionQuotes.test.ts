import { describe, expect, it } from "vitest";
import {
  assertOfficialPrintableBillingRecord,
  assertQuoteMatchesExpected,
  assertQuotesEquivalent,
  assertQuoteTransitionAckAndReadback,
  assertSavedQuote,
  assertSubscriptionAuditReadback,
  assertValidInvoiceRecord,
  assertValidQuoteBreakdown,
  assertValidQuoteRecord,
  assertValidSubscriptionDirectory,
  buildQuotePayload,
  buildVerifiedQuotationDocument,
  deriveTenantAuthorizationSummary,
  emptyQuoteForm,
  estimateQuote,
  inspectTransitionRecovery,
  isDeterministicRejectionError,
  isStaleRevisionError,
  recoverSavedQuoteFromDirectory,
  SubscriptionRpcError,
  type QuoteForm,
  type SavedInvoice,
  type SavedQuote,
  type SubscriptionDirectory,
} from "./subscriptionQuotes";

const QUOTE_ID = "11111111-1111-4111-8111-111111111111";
const INVOICE_ID = "22222222-2222-4222-8222-222222222222";
const REQUEST_ID = "33333333-3333-4333-8333-333333333333";
const ACTOR_ID = "44444444-4444-4444-8444-444444444444";

function makeForm(overrides: Partial<QuoteForm> = {}): QuoteForm {
  return {
    ...emptyQuoteForm,
    organization_name: "Dhaka Board Holdings Ltd",
    contact_email: "billing@dhakaboard.example",
    currency: "BDT",
    billing_cycle: "monthly",
    quota_policy: "soft",
    base: "100.00",
    discount: "10",
    tax: "15",
    quantities: {
      users: "10",
      meeting_minutes: "100",
      recording_minutes: "0",
      storage_gb: "5",
      participant_minutes: "0",
    },
    rates: {
      users: "5.00",
      meeting_minutes: "0.50",
      recording_minutes: "0.00",
      storage_gb: "2.00",
      participant_minutes: "0.00",
    },
    ...overrides,
  };
}

function makeQuote(overrides: Partial<SavedQuote> = {}): SavedQuote {
  const payload = buildQuotePayload(makeForm(), REQUEST_ID);
  const breakdown = estimateQuote(payload);
  return {
    id: QUOTE_ID,
    request_id: REQUEST_ID,
    organization_name: payload.organization_name,
    contact_email: payload.contact_email,
    currency: payload.currency,
    billing_cycle: payload.billing_cycle,
    quota_policy: payload.quota_policy,
    status: "draft",
    revision: 1,
    quote_input: {
      ...payload,
      vat_bps: payload.tax_bps,
      subscription_name: "Unverified Session Plan Name",
      company_id: "unverified-session-company-id",
      features: ["Custom unverified feature"],
    },
    quote_breakdown: breakdown,
    subtotal_minor: breakdown.subtotal_minor,
    discount_minor: breakdown.discount_minor,
    tax_minor: breakdown.tax_minor,
    vat_minor: breakdown.tax_minor,
    feature_charges_minor: 0,
    total_minor: breakdown.total_minor,
    created_at: "2026-11-29T00:00:00.000Z",
    issued_at: null,
    ...overrides,
  };
}

function makeInvoice(quote: SavedQuote, overrides: Partial<SavedInvoice> = {}): SavedInvoice {
  return {
    id: INVOICE_ID,
    quote_id: quote.id,
    status: "draft",
    currency: quote.currency,
    total_minor: quote.total_minor,
    amount_paid_minor: 0,
    created_at: "2026-11-29T01:00:00.000Z",
    issued_at: null,
    ...overrides,
  };
}

function makeDirectory(overrides: Partial<SubscriptionDirectory> = {}): SubscriptionDirectory {
  return {
    quotes: [],
    invoices: [],
    payment_provider_connected: false,
    usage_metering_activated: false,
    tenant_isolation_certified: false,
    ...overrides,
  };
}

describe("subscriptionQuotes authoritative financial readback", () => {
  it("validates matching mutation acknowledgement and authoritative SQL readback", () => {
    const payload = buildQuotePayload(makeForm(), REQUEST_ID);
    const saved = makeQuote();
    const directory = makeDirectory({ quotes: [saved] });

    const verified = assertSavedQuote({ quote: saved }, payload, directory);
    expect(verified.id).toBe(QUOTE_ID);
    expect(verified.total_minor).toBe(saved.total_minor);
  });

  it("rejects saved quote when mutation acknowledgement is missing", () => {
    const payload = buildQuotePayload(makeForm(), REQUEST_ID);
    const saved = makeQuote();
    const directory = makeDirectory({ quotes: [saved] });

    expect(() => assertSavedQuote({}, payload, directory)).toThrow(/Mutation acknowledgement/);
  });

  it("rejects saved quote when quote is missing from authoritative directory readback", () => {
    const payload = buildQuotePayload(makeForm(), REQUEST_ID);
    const saved = makeQuote();
    const directory = makeDirectory({ quotes: [] });

    expect(() => assertSavedQuote({ quote: saved }, payload, directory)).toThrow(/missing from authoritative SQL readback/);
  });

  it("rejects tampered unit prices, quantities, feature charges, discount, VAT, or totals", () => {
    const payload = buildQuotePayload(makeForm(), REQUEST_ID);
    const baseQuote = makeQuote();

    // Mismatched line total
    expect(() =>
      assertValidQuoteBreakdown({
        ...baseQuote.quote_breakdown,
        lines: baseQuote.quote_breakdown.lines.map((l, idx) =>
          idx === 0 ? { ...l, total_minor: l.total_minor + 1 } : l,
        ),
      }),
    ).toThrow(/line totals/);

    // Missing metric line
    expect(() =>
      assertValidQuoteBreakdown({
        ...baseQuote.quote_breakdown,
        lines: baseQuote.quote_breakdown.lines.slice(0, 4),
      }),
    ).toThrow(/missing required usage metrics/);

    // Mismatched VAT vs tax_minor
    expect(() =>
      assertValidQuoteBreakdown({
        ...baseQuote.quote_breakdown,
        vat_minor: baseQuote.tax_minor + 100,
      }),
    ).toThrow(/VAT amount/);

    // Unexpected feature charges against client payload
    expect(() =>
      assertValidQuoteBreakdown(
        {
          ...baseQuote.quote_breakdown,
          feature_charges_minor: 500,
          subtotal_minor: baseQuote.subtotal_minor + 500,
          total_minor: baseQuote.total_minor + 500,
        },
        payload,
      ),
    ).toThrow(/financial calculation/);

    // Summary total mismatch vs breakdown
    expect(() =>
      assertValidQuoteRecord({
        ...baseQuote,
        total_minor: baseQuote.total_minor + 1,
      }),
    ).toThrow(/summary totals/);

    // Request identity mismatch
    expect(() =>
      assertQuoteMatchesExpected(
        { ...baseQuote, request_id: "99999999-9999-4999-8999-999999999999" },
        payload,
      ),
    ).toThrow(/request identity/);

    // Ack vs readback total mismatch
    const mismatchedReadback = makeQuote({ revision: 2 });
    expect(() => assertQuotesEquivalent(baseQuote, mismatchedReadback)).toThrow(/authoritative SQL readback/);
  });

  it("rejects draft quotes with issued_at or issued quotes missing issued_at", () => {
    expect(() =>
      assertValidQuoteRecord(makeQuote({ status: "draft", issued_at: "2026-11-29T02:00:00.000Z" })),
    ).toThrow(/draft cannot have an issued timestamp/);

    expect(() =>
      assertValidQuoteRecord(makeQuote({ status: "issued", issued_at: null })),
    ).toThrow(/missing issued timestamp/);
  });

  it("validates directory invoices against linked quotes and rejects inconsistent totals or premature issuance", () => {
    const draftQuote = makeQuote({ status: "draft" });
    const badIssuedInvoice = makeInvoice(draftQuote, {
      status: "issued",
      issued_at: "2026-11-29T02:00:00.000Z",
    });

    expect(() =>
      assertValidSubscriptionDirectory(makeDirectory({ quotes: [draftQuote], invoices: [badIssuedInvoice] })),
    ).toThrow(/cannot be issued while linked quote is draft/);

    const issuedQuote = makeQuote({
      status: "issued",
      revision: 2,
      issued_at: "2026-11-29T01:00:00.000Z",
    });
    const wrongTotalInvoice = makeInvoice(issuedQuote, { total_minor: issuedQuote.total_minor + 10 });
    expect(() =>
      assertValidInvoiceRecord(wrongTotalInvoice, [issuedQuote]),
    ).toThrow(/totals or currency do not match/);
  });
});

describe("subscriptionQuotes transition ack, readback & recovery", () => {
  it("verifies issue_quote, create_invoice, and issue_invoice transitions against directory readback", () => {
    const draftQuote = makeQuote();
    const issuedQuote = makeQuote({
      status: "issued",
      revision: 2,
      issued_at: "2026-11-29T01:00:00.000Z",
    });

    const issuedResult = assertQuoteTransitionAckAndReadback(
      "issue_quote",
      { quote: issuedQuote },
      makeDirectory({ quotes: [issuedQuote] }),
      draftQuote,
    );
    expect(issuedResult.quote.status).toBe("issued");
    expect(issuedResult.quote.revision).toBe(2);

    const draftInvoice = makeInvoice(issuedQuote);
    const createdInvResult = assertQuoteTransitionAckAndReadback(
      "create_invoice",
      { invoice: draftInvoice },
      makeDirectory({ quotes: [issuedQuote], invoices: [draftInvoice] }),
      issuedQuote,
    );
    expect(createdInvResult.invoice?.status).toBe("draft");

    const issuedInvoice = makeInvoice(issuedQuote, {
      status: "issued",
      issued_at: "2026-11-29T02:00:00.000Z",
    });
    const issuedInvResult = assertQuoteTransitionAckAndReadback(
      "issue_invoice",
      { invoice: issuedInvoice },
      makeDirectory({ quotes: [issuedQuote], invoices: [issuedInvoice] }),
      issuedQuote,
      draftInvoice,
    );
    expect(issuedInvResult.invoice?.status).toBe("issued");
  });

  it("rejects stale transition revisions and mismatched directory state", () => {
    const currentQuote = makeQuote({ revision: 3 });
    const staleAck = makeQuote({ status: "issued", revision: 2, issued_at: "2026-11-29T01:00:00.000Z" });
    expect(() =>
      assertQuoteTransitionAckAndReadback(
        "issue_quote",
        { quote: staleAck },
        makeDirectory({ quotes: [staleAck] }),
        currentQuote,
      ),
    ).toThrow(/stale quote revision/);
  });

  it("recovers saved drafts by ack ID or preserved request_id without creating duplicates", () => {
    const payload = buildQuotePayload(makeForm(), REQUEST_ID);
    const saved = makeQuote();
    const directory = makeDirectory({ quotes: [saved] });

    expect(recoverSavedQuoteFromDirectory(saved, payload, directory)?.id).toBe(QUOTE_ID);
    expect(recoverSavedQuoteFromDirectory(null, payload, directory)?.id).toBe(QUOTE_ID);
    expect(recoverSavedQuoteFromDirectory(null, payload, makeDirectory())).toBeNull();
  });

  it("inspects interrupted issuance and stale revisions truthfully without false success", () => {
    const draftQuote = makeQuote({ revision: 1 });
    const issuedQuote = makeQuote({
      status: "issued",
      revision: 2,
      issued_at: "2026-11-29T01:00:00.000Z",
    });

    // Interrupted after ack => verified when readback confirms issuance
    const ackVerified = inspectTransitionRecovery(
      "issue_quote",
      draftQuote,
      null,
      true,
      makeDirectory({ quotes: [issuedQuote] }),
    );
    expect(ackVerified.outcome).toBe("verified");

    // Unacknowledged conflict => surfaces stale_revision so user sees refreshed state without silent false success
    const unackConflict = inspectTransitionRecovery(
      "issue_quote",
      draftQuote,
      null,
      false,
      makeDirectory({ quotes: [issuedQuote] }),
    );
    expect(unackConflict.outcome).toBe("stale_revision");
    expect(unackConflict.quote?.revision).toBe(2);

    // Still draft in SQL => not_applied
    const notApplied = inspectTransitionRecovery(
      "issue_quote",
      draftQuote,
      null,
      true,
      makeDirectory({ quotes: [draftQuote] }),
    );
    expect(notApplied.outcome).toBe("not_applied");
  });

  it("classifies deterministic HTTP rejections vs retryable/stale errors accurately", () => {
    const badReq = new SubscriptionRpcError("Invalid discount", { status: 400, retryable: false });
    const conflict = new SubscriptionRpcError("Quote revision mismatch", {
      status: 409,
      retryable: false,
      staleRevision: true,
    });
    const transient = new SubscriptionRpcError("Gateway timeout", { status: 504, retryable: true });

    expect(isDeterministicRejectionError(badReq)).toBe(true);
    expect(isDeterministicRejectionError(transient)).toBe(false);
    expect(isStaleRevisionError(conflict)).toBe(true);
    expect(isStaleRevisionError(badReq)).toBe(false);
  });
});

describe("subscriptionQuotes document integrity & tenant authorization separation", () => {
  it("blocks draft, void, unverified directory, or stale quotes from printing and strips unverified quote_input fields", () => {
    const draft = makeQuote({ status: "draft" });
    const draftDoc = buildVerifiedQuotationDocument(draft, null, { directoryVerified: true });
    expect(draftDoc?.officialBillingRecord).toBe(false);
    expect(() => assertOfficialPrintableBillingRecord(draftDoc)).toThrow(/proposals only/);

    const issued = makeQuote({
      status: "issued",
      revision: 2,
      issued_at: "2026-11-29T01:00:00.000Z",
    });
    const unverifiedDirDoc = buildVerifiedQuotationDocument(issued, null, { directoryVerified: false });
    expect(unverifiedDirDoc?.officialBillingRecord).toBe(false);
    expect(() => assertOfficialPrintableBillingRecord(unverifiedDirDoc)).toThrow(/verification is pending/);

    const staleDoc = buildVerifiedQuotationDocument(issued, null, { directoryVerified: true, stale: true });
    expect(staleDoc?.officialBillingRecord).toBe(false);

    const officialDoc = buildVerifiedQuotationDocument(issued, null, { directoryVerified: true });
    expect(officialDoc?.officialBillingRecord).toBe(true);
    expect(assertOfficialPrintableBillingRecord(officialDoc).quoteId).toBe(QUOTE_ID);

    // Ensure unverified quote_input fields (subscription_name, company_id, features) are never exported
    const serialized = JSON.stringify(officialDoc);
    expect(serialized).not.toContain("Unverified Session Plan Name");
    expect(serialized).not.toContain("unverified-session-company-id");
    expect(serialized).not.toContain("Custom unverified feature");
  });

  it("separates global isolation certification from individual company authorization, subscription activation, and payment status", () => {
    const issuedQuote = makeQuote({
      status: "issued",
      revision: 2,
      issued_at: "2026-11-29T01:00:00.000Z",
    });
    const paidInvoice = makeInvoice(issuedQuote, {
      status: "issued",
      issued_at: "2026-11-29T02:00:00.000Z",
      amount_paid_minor: issuedQuote.total_minor,
    });

    // Global isolation certified + paid invoice, yet provisioning company has NO workspace activation or subscription
    const provisioningSummary = deriveTenantAuthorizationSummary({
      directory: { tenant_isolation_certified: true, payment_provider_connected: true },
      company: {
        lifecycle_state: "provisioning",
        workspace_activation_enabled: false,
        subscription_activated: false,
        tenant_isolation_certified: false,
      },
      invoice: paidInvoice,
    });

    expect(provisioningSummary.globalIsolationCertified).toBe(false);
    expect(provisioningSummary.companyAuthorized).toBe(false);
    expect(provisioningSummary.subscriptionActivated).toBe(false);
    expect(provisioningSummary.paymentStatus).toBe("paid");
    expect(provisioningSummary.activeTenantAccess).toBe(false);

    // Even when company tenant_isolation_certified is omitted/true and globally certified, provisioning stays unauthorized
    const globalOnlySummary = deriveTenantAuthorizationSummary({
      directory: { tenant_isolation_certified: true, payment_provider_connected: false },
      company: {
        lifecycle_state: "provisioning",
        workspace_activation_enabled: false,
        subscription_activated: false,
      },
      invoice: paidInvoice,
    });
    expect(globalOnlySummary.globalIsolationCertified).toBe(true);
    expect(globalOnlySummary.companyAuthorized).toBe(false);
    expect(globalOnlySummary.subscriptionActivated).toBe(false);
    expect(globalOnlySummary.paymentStatus).toBe("provider_not_connected");
    expect(globalOnlySummary.activeTenantAccess).toBe(false);

    // Active tenant access only when every gate is verified
    const activeSummary = deriveTenantAuthorizationSummary({
      directory: { tenant_isolation_certified: true, payment_provider_connected: true },
      company: {
        lifecycle_state: "active",
        workspace_activation_enabled: true,
        subscription_activated: true,
        tenant_isolation_certified: true,
      },
      invoice: paidInvoice,
    });
    expect(activeSummary.activeTenantAccess).toBe(true);
    expect(activeSummary.paymentStatus).toBe("paid");
  });

  it("validates immutable SQL audit readback ordering and identity", () => {
    const events = assertSubscriptionAuditReadback(
      {
        quote_id: QUOTE_ID,
        quote_revision: 2,
        events: [
          {
            id: 10,
            quote_id: QUOTE_ID,
            invoice_id: null,
            actor_id: ACTOR_ID,
            operation: "issue_quote",
            details: {},
            created_at: "2026-11-29T01:00:00.000Z",
          },
          {
            id: 5,
            quote_id: QUOTE_ID,
            invoice_id: null,
            actor_id: ACTOR_ID,
            operation: "create_quote",
            details: {},
            created_at: "2026-11-29T00:00:00.000Z",
          },
        ],
      },
      QUOTE_ID,
      2,
    );
    expect(events).toHaveLength(2);

    expect(() =>
      assertSubscriptionAuditReadback(
        {
          quote_id: QUOTE_ID,
          quote_revision: 1,
          events: [],
        },
        QUOTE_ID,
        2,
      ),
    ).toThrow(/did not match this quote/);
  });
});
