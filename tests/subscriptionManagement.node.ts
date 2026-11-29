import test from "node:test";
import assert from "node:assert/strict";
import {
  SUBSCRIPTION_TABS,
  buildProposedDurableQuotePayload,
  calculateSubscriptionSummary,
  computeSubscriptionTabCounts,
  createEmptySubscriptionConfigForm,
  deriveInvoicePaymentCondition,
  filterAndSortSubscriptions,
  formatBdtMinor,
  mapDirectoryToSubscriptions,
  matchesSubscriptionTab,
  prepareSubscriptionQuotePayload,
  type ExtendedSubscriptionDirectory,
} from "../src/app/services/saas/subscriptionManagement";

test("formatBdtMinor renders BDT currency with ৳ and 2-decimal precision", () => {
  assert.equal(formatBdtMinor(0), "৳0.00");
  assert.equal(formatBdtMinor(125050), "৳1,250.50");
  assert.equal(formatBdtMinor(-50000), "-৳500.00");
  assert.equal(formatBdtMinor(123456789), "৳1,234,567.89");
});

test("SUBSCRIPTION_TABS preserve exact Cycle 01 order", () => {
  assert.deepEqual(
    SUBSCRIPTION_TABS.map((t) => t.label),
    [
      "All Subscriptions",
      "Active",
      "Inactive",
      "Pending Activation",
      "Payment Due",
      "Expired",
    ],
  );
});

test("calculateSubscriptionSummary computes resource lines, feature add-ons, discount, and VAT accurately", () => {
  const form = createEmptySubscriptionConfigForm();
  form.companyName = "Sonali Bank Governance Ltd.";
  form.contactEmail = "board@sonali.example.com";
  form.subscriptionName = "Board Enterprise Suite";
  form.billingCycle = "Yearly";

  form.resources.users = { quantity: "25", unitPrice: "400.00" }; // 10,000.00
  form.resources.meeting_minutes = { quantity: "1000", unitPrice: "2.50" }; // 2,500.00
  form.resources.recording_minutes = { quantity: "200", unitPrice: "5.00" }; // 1,000.00
  form.resources.storage_gb = { quantity: "50", unitPrice: "30.00" }; // 1,500.00
  // Resources = 15,000.00 (1,500,000 minor)

  form.features.meeting_recording = { enabled: true, price: "2000.00" }; // 2,000.00
  form.features.ai_meeting_summary = { enabled: true, price: "3000.00" }; // 3,000.00
  form.features.transcription = { enabled: false, price: "9999.00" }; // disabled -> ignored!
  // Features = 5,000.00 (500,000 minor)
  // Subtotal = 20,000.00 (2,000,000 minor)

  form.discountPercent = "10"; // -2,000.00 (-200,000 minor) => taxable = 18,000.00
  form.vatPercent = "15"; // +2,700.00 (+270,000 minor) => total = 20,700.00

  const summary = calculateSubscriptionSummary(form);
  assert.equal(summary.hasValidationErrors, false);
  assert.equal(summary.resourcesSubtotalMinor, 1_500_000);
  assert.equal(summary.featuresSubtotalMinor, 500_000);
  assert.equal(summary.subtotalMinor, 2_000_000);
  assert.equal(summary.discountMinor, 200_000);
  assert.equal(summary.vatMinor, 270_000);
  assert.equal(summary.totalMinor, 2_070_000);
  assert.equal(formatBdtMinor(summary.totalMinor), "৳20,700.00");
  assert.equal(summary.configuredFeatures.length, 2);
});

test("calculateSubscriptionSummary flags negative values, over-100% rates, and missing names", () => {
  const form = createEmptySubscriptionConfigForm();
  form.companyName = "AB";
  form.subscriptionName = "";
  form.billingCycle = "Custom";
  form.customCycleDays = "0";
  form.resources.users = { quantity: "-5", unitPrice: "10.123" };
  form.discountPercent = "120";
  form.vatPercent = "-2";

  const summary = calculateSubscriptionSummary(form);
  assert.equal(summary.hasValidationErrors, true);
  assert.ok(summary.fieldErrors.companyName);
  assert.ok(summary.fieldErrors.subscriptionName);
  assert.ok(summary.fieldErrors.customCycleDays);
  assert.ok(summary.fieldErrors["resource.users.quantity"]);
  assert.ok(summary.fieldErrors["resource.users.unitPrice"]);
  assert.ok(summary.fieldErrors.discountPercent);
  assert.ok(summary.fieldErrors.vatPercent);

  form.customCycleDays = "3651";
  const overMaxSummary = calculateSubscriptionSummary(form);
  assert.ok(overMaxSummary.fieldErrors.customCycleDays);
});

test("prepareSubscriptionQuotePayload enforces SQL RPC boundary for Quarterly/Custom cycles and omits unsupported keys", () => {
  const form = createEmptySubscriptionConfigForm();
  form.companyId = "12345678-1234-4123-8123-123456789012";
  form.companyName = "Apex Holdings PLC";
  form.contactEmail = "finance@apex.example.com";
  form.subscriptionName = "Quarterly Governance";
  form.billingCycle = "Quarterly";
  form.resources.users = { quantity: "10", unitPrice: "500" };

  const quarterlyPrep = prepareSubscriptionQuotePayload(form, "req-1");
  assert.equal(quarterlyPrep.ok, false);
  if (!quarterlyPrep.ok) {
    assert.match(quarterlyPrep.error, /Quarterly billing cycle/i);
  }

  form.billingCycle = "Custom";
  form.customCycleDays = "45";
  const customPrep = prepareSubscriptionQuotePayload(form, "req-custom");
  assert.equal(customPrep.ok, false);
  if (!customPrep.ok) {
    assert.match(customPrep.error, /Custom billing cycle/i);
  }

  const proposedCustom = buildProposedDurableQuotePayload(form, "req-custom");
  assert.equal(proposedCustom.ok, true);
  if (proposedCustom.ok) {
    assert.equal(proposedCustom.payload.company_id, "12345678-1234-4123-8123-123456789012");
    assert.equal(proposedCustom.payload.subscription_name, "Quarterly Governance");
    assert.equal(proposedCustom.payload.billing_cycle, "custom");
    assert.equal(proposedCustom.payload.custom_cycle_days, 45);
    assert.equal(proposedCustom.payload.features.length, 5);
  }

  form.billingCycle = "Yearly";
  form.features.ai_action_items = { enabled: true, price: "1000" };
  const yearlyPrep = prepareSubscriptionQuotePayload(form, "req-2");
  assert.equal(yearlyPrep.ok, true);
  if (yearlyPrep.ok) {
    assert.equal(yearlyPrep.payload.billing_cycle, "annually");
    assert.equal(yearlyPrep.payload.base_minor, 100_000);
    assert.equal(yearlyPrep.payload.quantities.users, 10);
    assert.equal(yearlyPrep.payload.rates_minor.users, 50_000);
    assert.equal("company_id" in yearlyPrep.payload, false);
    assert.equal("subscription_name" in yearlyPrep.payload, false);
    assert.equal("features" in yearlyPrep.payload, false);
    assert.deepEqual(yearlyPrep.unpersistedFields, [
      "company_id",
      "subscription_name",
      "itemized_features",
    ]);
  }
});

test("Payment Due tab acts as an independent billing condition across lifecycle statuses", () => {
  const dir: ExtendedSubscriptionDirectory = {
    payment_provider_connected: false,
    usage_metering_activated: false,
    tenant_isolation_certified: false,
    quotes: [],
    invoices: [],
    subscriptions: [
      {
        id: "sub-1",
        subscription_code: "SUB-101",
        company_name: "Alpha Corp",
        number_of_users: 40,
        currency: "BDT",
        total_minor: 500_000,
        billing_cycle: "monthly",
        start_date: "2026-01-01",
        expiry_date: "2027-01-01",
        payment_status: "Payment Due",
        is_payment_due: true,
        subscription_status: "Active",
      },
      {
        id: "sub-2",
        subscription_code: "SUB-102",
        company_name: "Beta Ltd",
        number_of_users: 15,
        currency: "BDT",
        total_minor: 200_000,
        billing_cycle: "annually",
        start_date: "2025-01-01",
        expiry_date: "2026-01-01",
        payment_status: "Paid",
        is_payment_due: false,
        subscription_status: "Expired",
      },
      {
        id: "sub-3",
        subscription_code: "SUB-103",
        company_name: "Gamma Group",
        number_of_users: 100,
        currency: "BDT",
        total_minor: 1_200_000,
        billing_cycle: "custom",
        custom_cycle_days: 45,
        start_date: "2026-03-01",
        expiry_date: "2027-03-01",
        payment_status: "Paid",
        is_payment_due: false,
        subscription_status: "Inactive",
      },
    ],
  };

  const rows = mapDirectoryToSubscriptions(dir);
  const counts = computeSubscriptionTabCounts(rows);
  assert.equal(counts.all, 3);
  assert.equal(counts.active, 1);
  assert.equal(counts.inactive, 1);
  assert.equal(counts.expired, 1);
  assert.equal(counts.payment_due, 1);

  // Custom cycle displays day duration and matches Custom filter
  assert.equal(rows[2].billing_cycle, "Custom (45 days)");
  const customFiltered = filterAndSortSubscriptions(rows, {
    tab: "all",
    search: "",
    filters: { billing_cycle: "Custom" },
    sortKey: null,
    sortDir: "asc",
  });
  assert.deepEqual(
    customFiltered.map((r) => r.subscription_id),
    ["SUB-103"],
  );

  // Alpha Corp is BOTH Active AND Payment Due (independent billing condition)
  assert.equal(matchesSubscriptionTab(rows[0], "active"), true);
  assert.equal(matchesSubscriptionTab(rows[0], "payment_due"), true);

  // Numeric sorting on subscription_amount and number_of_users
  const sortedByAmountDesc = filterAndSortSubscriptions(rows, {
    tab: "all",
    search: "",
    filters: {},
    sortKey: "subscription_amount",
    sortDir: "desc",
  });
  assert.deepEqual(
    sortedByAmountDesc.map((r) => r.subscription_id),
    ["SUB-103", "SUB-101", "SUB-102"],
  );
});

test("deriveInvoicePaymentCondition never treats issued zero-payment invoices as Paid", () => {
  const issuedZero = deriveInvoicePaymentCondition({
    id: "inv-zero",
    quote_id: "q-zero",
    status: "issued",
    currency: "BDT",
    total_minor: 0,
    amount_paid_minor: 0,
    created_at: "2026-11-28T00:00:00Z",
    issued_at: "2026-11-28T00:01:00Z",
  });
  assert.equal(issuedZero.paymentStatus, "Unpaid");
  assert.equal(issuedZero.isPaymentDue, false);

  const issuedDue = deriveInvoicePaymentCondition({
    id: "inv-due",
    quote_id: "q-due",
    status: "issued",
    currency: "BDT",
    total_minor: 50_000,
    amount_paid_minor: 0,
    created_at: "2026-11-28T00:00:00Z",
    issued_at: "2026-11-28T00:01:00Z",
  });
  assert.equal(issuedDue.paymentStatus, "Payment Due");
  assert.equal(issuedDue.isPaymentDue, true);
});
