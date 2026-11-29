import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  SubscriptionRpcError,
  assertIssuedQuote,
  assertOfficialPrintableBillingRecord,
  assertQuoteMatchesExpected,
  assertQuoteTransitionAckAndReadback,
  assertQuotesEquivalent,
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
  parseMoneyMinor,
  parsePercentBps,
  recoverSavedQuoteFromDirectory,
} from "../app/services/saas/subscriptionQuotes";

const request = "11111111-1111-4111-8111-111111111111";
const valid = () => ({
  ...emptyQuoteForm,
  organization_name: "Example Board Company",
  contact_email: "admin@example.org",
  quantities: { ...emptyQuoteForm.quantities, users: "20", meeting_minutes: "120" },
  rates: { ...emptyQuoteForm.rates, users: "300.00", meeting_minutes: "2.00" },
  base: "1000.00",
  discount: "10",
  tax: "15",
});

function readControlPlaneSql(): string {
  return readFileSync(resolve(process.cwd(), "supabase/sql/convay_subscription_quote_control_plane.sql"), "utf8");
}

describe("root-managed SaaS subscription quote contract", () => {
  it("requires company email and valid negotiated amounts", () => {
    expect(() => buildQuotePayload(valid(), request)).not.toThrow();
    expect(() => buildQuotePayload({ ...valid(), contact_email: "bad" }, request)).toThrow();
    expect(() => buildQuotePayload({ ...valid(), organization_name: "X" }, request)).toThrow();
    expect(() => parseMoneyMinor("0.001")).toThrow();
    expect(() => parsePercentBps("101")).toThrow();
  });

  it("uses integer minor units and tax after discount", () => {
    const form = valid();
    const payload = buildQuotePayload(form, request);
    const quote = estimateQuote(payload);
    expect(payload.rates_minor.users).toBe(30000);
    expect(quote.subtotal_minor).toBe(724000);
    expect(quote.discount_minor).toBe(72400);
    expect(quote.tax_minor).toBe(97740);
    expect(quote.total_minor).toBe(749340);
  });

  it("rejects unsafe client prices and excessive quantities", () => {
    expect(() => buildQuotePayload({ ...valid(), quantities: { ...valid().quantities, users: "1000001" } }, request)).toThrow();
    expect(() => buildQuotePayload({ ...valid(), rates: { ...valid().rates, users: "1000001.00" } }, request)).toThrow();
  });

  it("requires SQL list readback before claiming a quote saved or issued", () => {
    const payload = buildQuotePayload(valid(), request);
    const est = estimateQuote(payload);
    const quote = {
      id: "22222222-2222-4222-8222-222222222222",
      contact_email: payload.contact_email,
      organization_name: payload.organization_name,
      status: "draft" as const,
      revision: 1,
      currency: payload.currency,
      billing_cycle: payload.billing_cycle,
      quota_policy: payload.quota_policy,
      subtotal_minor: est.subtotal_minor,
      discount_minor: est.discount_minor,
      tax_minor: est.tax_minor,
      total_minor: est.total_minor,
      quote_breakdown: est,
    };
    const records = {
      quotes: [quote],
      invoices: [],
      payment_provider_connected: false,
      usage_metering_activated: false,
      tenant_isolation_certified: false,
    };
    expect(() => assertSavedQuote({ quote: quote as never }, payload, records as never)).not.toThrow();
    expect(() => assertSavedQuote({ quote: quote as never }, payload, { ...records, quotes: [] } as never)).toThrow();
    expect(() => assertSavedQuote({ quote: { ...quote, total_minor: 999 } as never }, payload, records as never)).toThrow();
    expect(() => assertSavedQuote({ quote: { ...quote, subtotal_minor: 1 } as never }, payload, records as never)).toThrow();
    expect(() =>
      assertSavedQuote({ quote: { ...quote, quote_breakdown: { ...est, base_minor: 1 } } as never }, payload, records as never),
    ).toThrow();
    expect(() =>
      assertIssuedQuote(
        quote.id,
        2,
        { ...records, quotes: [{ ...quote, status: "issued", revision: 2, issued_at: "2026-11-28T10:00:00Z" }] } as never,
      ),
    ).not.toThrow();
    expect(() => assertIssuedQuote(quote.id, 2, records as never)).toThrow();
  });

  it("protects private finance tables with RLS, no browser privileges and immutable audit", () => {
    const sql = readControlPlaneSql();
    for (const table of ["subscription_quotes", "subscription_invoices", "subscription_audit"]) {
      expect(sql).toContain("alter table convay_private." + table + " enable row level security;");
      expect(sql).toContain("revoke all on convay_private." + table + " from public,anon,authenticated;");
    }
    expect(sql).toContain("prevent_subscription_audit_mutation");
    expect(sql).toContain("account_role='super_admin'");
    expect(sql).toContain("auth.uid()");
    expect(sql).toContain("Quote changed. Reload before retrying");
    expect(sql).toContain("grant execute on function public.convay_subscription_manage(text,jsonb)");
    expect(sql).not.toContain("grant select on convay_private.subscription_quotes to authenticated");
  });

  it("never forges payments or tenant activation", () => {
    const sql = readControlPlaneSql();
    expect(sql).toContain("amount_paid_minor bigint not null default 0 check (amount_paid_minor = 0)");
    expect(sql).toContain("'tenant_isolation_certified',false");
    expect(sql).toContain("'payment_provider_connected',false");
    expect(sql).not.toMatch(/p_action='capture_payment'/);
  });
});

describe("Cycle 05 authoritative quote & invoice validation, recovery, and isolation", () => {
  function makeQuote(overrides: Record<string, unknown> = {}) {
    const payload = buildQuotePayload(valid(), request);
    const est = estimateQuote(payload);
    return {
      payload,
      est,
      quote: {
        id: "22222222-2222-4222-8222-222222222222",
        request_id: request,
        organization_name: payload.organization_name,
        contact_email: payload.contact_email,
        currency: payload.currency,
        billing_cycle: payload.billing_cycle,
        quota_policy: payload.quota_policy,
        status: "draft" as const,
        revision: 1,
        quote_input: { request_id: request },
        quote_breakdown: est,
        subtotal_minor: est.subtotal_minor,
        discount_minor: est.discount_minor,
        tax_minor: est.tax_minor,
        total_minor: est.total_minor,
        created_at: "2026-11-29T01:00:00Z",
        issued_at: null as string | null,
        ...overrides,
      },
    };
  }

  it("rejects tampered breakdowns, feature charges, VAT mismatch, request_id mismatch, and invalid draft/issued timestamps", () => {
    const { payload, est, quote } = makeQuote();

    expect(() => assertValidQuoteBreakdown({ ...est, vat_minor: est.tax_minor })).not.toThrow();
    expect(() => assertValidQuoteBreakdown({ ...est, vat_minor: est.tax_minor + 1 })).toThrow(/VAT/i);
    expect(() =>
      assertValidQuoteBreakdown({
        ...est,
        lines: est.lines.map((l) => (l.key === "users" ? { ...l, total_minor: l.total_minor + 100 } : l)),
      }),
    ).toThrow(/quantity and unit price/i);
    expect(() => assertValidQuoteBreakdown({ ...est, feature_charges_minor: 500 }, payload)).toThrow(/resource and feature charges/i);
    expect(() =>
      assertValidQuoteBreakdown({ ...est, base_minor: est.base_minor - 500, feature_charges_minor: 500 }, payload),
    ).toThrow(/submitted configuration/i);

    expect(() => assertValidQuoteRecord({ ...quote, status: "draft", issued_at: "2026-11-29T02:00:00Z" })).toThrow(
      /draft cannot have an issued timestamp/i,
    );
    expect(() => assertValidQuoteRecord({ ...quote, status: "issued", issued_at: null })).toThrow(/missing issued timestamp/i);
    expect(() => assertQuoteMatchesExpected({ ...quote, request_id: "99999999-9999-4999-8999-999999999999" }, payload)).toThrow(
      /request identity/i,
    );

    const listedMismatch = { ...quote, revision: 2 };
    expect(() => assertQuotesEquivalent(quote as never, listedMismatch as never)).toThrow(/SQL readback/i);
  });

  it("validates directory integrity and links invoice amounts/status against linked quote", () => {
    const { quote } = makeQuote({ status: "issued", revision: 2, issued_at: "2026-11-29T02:00:00Z" });
    const draftQuote = makeQuote({ id: "33333333-3333-4333-8333-333333333333" }).quote;
    const validInvoice = {
      id: "44444444-4444-4444-8444-444444444444",
      quote_id: quote.id,
      status: "issued" as const,
      currency: quote.currency,
      total_minor: quote.total_minor,
      amount_paid_minor: 0,
      created_at: "2026-11-29T02:01:00Z",
      issued_at: "2026-11-29T02:02:00Z",
    };

    expect(() =>
      assertValidSubscriptionDirectory({
        quotes: [quote],
        invoices: [validInvoice],
        payment_provider_connected: false,
        usage_metering_activated: false,
        tenant_isolation_certified: false,
      }),
    ).not.toThrow();

    expect(() =>
      assertValidInvoiceRecord({ ...validInvoice, total_minor: validInvoice.total_minor + 50 }, [quote as never]),
    ).toThrow(/do not match/i);

    expect(() =>
      assertValidInvoiceRecord(
        { ...validInvoice, quote_id: draftQuote.id, total_minor: draftQuote.total_minor },
        [draftQuote as never],
      ),
    ).toThrow(/cannot be issued while linked quote is draft/i);
  });

  it("verifies transition ack + readback, recovers saved drafts by request_id, and classifies stale vs deterministic errors", () => {
    const { payload, quote } = makeQuote();
    const issuedQuote = { ...quote, status: "issued" as const, revision: 2, issued_at: "2026-11-29T02:00:00Z" };
    const dirWithDraft = {
      quotes: [quote],
      invoices: [],
      payment_provider_connected: false,
      usage_metering_activated: false,
      tenant_isolation_certified: false,
    };
    const dirWithIssued = { ...dirWithDraft, quotes: [issuedQuote] };

    expect(recoverSavedQuoteFromDirectory(null, payload, dirWithDraft as never)?.id).toBe(quote.id);
    expect(recoverSavedQuoteFromDirectory(quote as never, payload, { ...dirWithDraft, quotes: [] } as never)).toBeNull();

    expect(assertQuoteTransitionAckAndReadback("issue_quote", { quote: issuedQuote as never }, dirWithIssued as never, quote as never).quote.status).toBe(
      "issued",
    );
    expect(() =>
      assertQuoteTransitionAckAndReadback("issue_quote", { quote: { ...issuedQuote, revision: 1 } as never }, dirWithIssued as never, quote as never),
    ).toThrow(/stale quote revision/i);

    const staleInspection = inspectTransitionRecovery("issue_quote", quote as never, null, false, dirWithIssued as never);
    expect(staleInspection.outcome).toBe("stale_revision");
    const notAppliedInspection = inspectTransitionRecovery("issue_quote", quote as never, null, false, dirWithDraft as never);
    expect(notAppliedInspection.outcome).toBe("not_applied");

    const err409 = new SubscriptionRpcError("Quote changed", { status: 409, staleRevision: true, retryable: false });
    const err422 = new SubscriptionRpcError("Invalid payload", { status: 422, retryable: false });
    const err503 = new SubscriptionRpcError("Gateway timeout", { status: 503, retryable: true });
    expect(isStaleRevisionError(err409)).toBe(true);
    expect(isDeterministicRejectionError(err422)).toBe(true);
    expect(isDeterministicRejectionError(err503)).toBe(false);
  });

  it("blocks draft/void/unverified documents from official print/PDF export and separates tenant authorization dimensions", () => {
    const { quote } = makeQuote({
      quote_input: {
        request_id: request,
        subscription_name: "Unpersisted Session Plan",
        company_id: "55555555-5555-4555-8555-555555555555",
        features: [{ key: "transcription", label: "Transcription", enabled: true, price_minor: 50000 }],
      },
    });
    const issued = { ...quote, status: "issued" as const, revision: 2, issued_at: "2026-11-29T02:00:00Z" };

    const draftDoc = buildVerifiedQuotationDocument(quote as never, null, { directoryVerified: true });
    expect(draftDoc?.officialBillingRecord).toBe(false);
    expect(() => assertOfficialPrintableBillingRecord(draftDoc)).toThrow(/proposals only/i);

    const unverifiedIssuedDoc = buildVerifiedQuotationDocument(issued as never, null, { directoryVerified: false });
    expect(unverifiedIssuedDoc?.officialBillingRecord).toBe(false);
    expect(() => assertOfficialPrintableBillingRecord(unverifiedIssuedDoc)).toThrow(/verification is pending/i);

    const verifiedIssuedDoc = buildVerifiedQuotationDocument(issued as never, null, { directoryVerified: true });
    expect(verifiedIssuedDoc?.officialBillingRecord).toBe(true);
    expect(assertOfficialPrintableBillingRecord(verifiedIssuedDoc).quotationNumber).toBe("QTE-22222222");

    // Global isolation alone must never imply company authorization, activation, payment, or active tenant access
    const provisioningSummary = deriveTenantAuthorizationSummary({
      directory: { tenant_isolation_certified: true, payment_provider_connected: false },
      company: {
        lifecycle_state: "provisioning",
        workspace_activation_enabled: false,
        subscription_activated: false,
      },
      invoice: null,
    });
    expect(provisioningSummary).toEqual({
      globalIsolationCertified: true,
      companyAuthorized: false,
      subscriptionActivated: false,
      paymentStatus: "provider_not_connected",
      activeTenantAccess: false,
    });

    const activeSummary = deriveTenantAuthorizationSummary({
      directory: { tenant_isolation_certified: true, payment_provider_connected: true },
      company: {
        lifecycle_state: "active",
        workspace_activation_enabled: true,
        subscription_activated: true,
      },
      invoice: {
        id: "66666666-6666-4666-8666-666666666666",
        quote_id: issued.id,
        status: "issued",
        currency: "BDT",
        total_minor: issued.total_minor,
        amount_paid_minor: issued.total_minor,
        created_at: "2026-11-29T02:01:00Z",
        issued_at: "2026-11-29T02:02:00Z",
      },
    });
    expect(activeSummary).toEqual({
      globalIsolationCertified: true,
      companyAuthorized: true,
      subscriptionActivated: true,
      paymentStatus: "paid",
      activeTenantAccess: true,
    });
  });

  it("validates immutable audit readback revision alignment and descending event ordering", () => {
    const qid = "22222222-2222-4222-8222-222222222222";
    const goodAudit = {
      quote_id: qid,
      quote_revision: 2,
      events: [
        { id: 12, quote_id: qid, invoice_id: null, actor_id: "u1", operation: "issue_quote", details: {}, created_at: "2026-11-29T02:00:00Z" },
        { id: 11, quote_id: qid, invoice_id: null, actor_id: "u1", operation: "create_quote", details: {}, created_at: "2026-11-29T01:00:00Z" },
      ],
    };
    expect(assertSubscriptionAuditReadback(goodAudit, qid, 2)).toHaveLength(2);
    expect(() => assertSubscriptionAuditReadback(goodAudit, qid, 3)).toThrow(/did not match this quote revision/i);
    expect(() =>
      assertSubscriptionAuditReadback({ ...goodAudit, events: [...goodAudit.events].reverse() }, qid, 2),
    ).toThrow(/invalid event record/i);
  });
});

