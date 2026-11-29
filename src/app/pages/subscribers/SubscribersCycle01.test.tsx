import React from "react";
// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import "@testing-library/jest-dom/vitest";

import { SubscribersPage } from "./SubscribersPage";
import { SubscriberPlatformTools } from "./SubscriberPlatformTools";
import { SubscriptionConfigPage } from "./SubscriptionConfigPage";
import { QuotationDetailsPage } from "./QuotationDetailsPage";
import type { ExtendedSubscriptionDirectory } from "../../services/saas/subscriptionManagement";
import { convayAuth } from "../../services/supabase/convayAuth";

beforeAll(() => {
  if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = vi.fn();
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const uiStubStore = configureStore({
  reducer: {
    ui: () => ({
      isDesktop: true,
      sidebarCollapsed: false,
      mobileDrawerOpen: false,
      theme: "light",
    }),
  },
});

function renderWithAppProviders(ui: React.ReactElement, initialEntries: string[] = ["/"]) {
  return render(
    <Provider store={uiStubStore}>
      <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
    </Provider>,
  );
}

const sampleDirectory: ExtendedSubscriptionDirectory = {
  payment_provider_connected: false,
  usage_metering_activated: false,
  tenant_isolation_certified: false,
  quotes: [],
  invoices: [],
  subscriptions: [
    {
      id: "11111111-1111-4111-8111-111111111111",
      subscription_code: "SUB-001",
      company_name: "Dhaka Bank PLC",
      number_of_users: 50,
      currency: "BDT",
      total_minor: 2_500_000,
      billing_cycle: "annually",
      start_date: "2026-01-10",
      expiry_date: "2027-01-10",
      payment_status: "Payment Due",
      is_payment_due: true,
      subscription_status: "Active",
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      subscription_code: "SUB-002",
      company_name: "Apex Pharma Ltd.",
      number_of_users: 12,
      currency: "BDT",
      total_minor: 600_000,
      billing_cycle: "monthly",
      start_date: "2025-02-01",
      expiry_date: "2026-02-01",
      payment_status: "Paid",
      is_payment_due: false,
      subscription_status: "Expired",
    },
  ],
};

describe("SubscribersPage (Cycle 01/02 listing)", () => {
  it("renders Subscriptions heading, Add New Subscription CTA, ordered tabs, and all columns", () => {
    const onAddNew = vi.fn();
    renderWithAppProviders(
      <SubscribersPage onAddNew={onAddNew} initialDirectory={sampleDirectory} />,
    );

    expect(screen.getByRole("heading", { level: 1, name: "Subscriptions" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Add New Subscription/i })).toBeInTheDocument();

    const tablist = screen.getByRole("tablist");
    const tabs = within(tablist).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent?.replace(/\d+$/, "").trim())).toEqual([
      "All Subscriptions",
      "Active",
      "Inactive",
      "Pending Activation",
      "Payment Due",
      "Expired",
    ]);

    const table = screen.getByRole("table");
    const headers = within(table).getAllByRole("columnheader").map((h) => h.textContent?.trim());
    expect(headers).toEqual([
      "Subscription ID",
      "Company Name",
      "Number of Users",
      "Subscription Amount",
      "Start Date",
      "Expiry Date",
      "Payment Status",
      "Subscription Status",
      "Actions",
    ]);
  });

  it("filters Payment Due tab independently, sorts columns, searches, and opens Details drawer", async () => {
    const user = userEvent.setup();
    renderWithAppProviders(<SubscribersPage initialDirectory={sampleDirectory} />);

    const table = screen.getByRole("table");
    expect(within(table).getByText("SUB-001")).toBeInTheDocument();
    expect(within(table).getByText("SUB-002")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Number of Users" }));
    const bodyRows = within(table).getAllByRole("row").slice(1);
    expect(bodyRows[0]).toHaveTextContent("SUB-002");
    expect(bodyRows[1]).toHaveTextContent("SUB-001");

    await user.click(screen.getByRole("tab", { name: /Payment Due/i }));
    expect(within(table).getByText("SUB-001")).toBeInTheDocument();
    expect(within(table).queryByText("SUB-002")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Details — 11111111/i }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Dhaka Bank PLC · SUB-001");
    await user.click(screen.getByRole("button", { name: "Close details" }));

    await user.click(screen.getByRole("tab", { name: /All Subscriptions/i }));
    const searchInput = screen.getByPlaceholderText(/Search by Subscription ID/i);
    await user.type(searchInput, "Apex");
    expect(within(table).queryByText("SUB-001")).not.toBeInTheDocument();
    expect(within(table).getByText("SUB-002")).toBeInTheDocument();
  });
});

describe("SubscriptionConfigPage & QuotationDetailsPage (Cycle 02)", () => {
  it("recalculates summary dynamically in ৳ without exposing developer wording", async () => {
    const user = userEvent.setup();
    vi.spyOn(convayAuth, "authenticatedRequest").mockRejectedValue(new Error("offline"));
    const { container } = renderWithAppProviders(<SubscriptionConfigPage />);

    expect(container.textContent).not.toMatch(/\bSQL\b|Supabase/i);

    const usersQty = screen.getByLabelText("Quantity (user)");
    const usersPrice = screen.getByLabelText("Unit price (৳ / user)");
    await user.clear(usersQty);
    await user.type(usersQty, "10");
    await user.clear(usersPrice);
    await user.type(usersPrice, "500");

    await user.click(screen.getByRole("switch", { name: "Meeting recording" }));
    const featCharge = screen.getByLabelText("Charge (৳)");
    await user.clear(featCharge);
    await user.type(featCharge, "1000");

    const discountField = screen.getByLabelText("Discount (%)");
    const vatField = screen.getByLabelText("VAT (%)");
    await user.clear(discountField);
    await user.type(discountField, "10");
    await user.clear(vatField);
    await user.type(vatField, "15");

    expect(screen.getByTestId("summary-subtotal")).toHaveTextContent("৳6,000.00");
    expect(screen.getByTestId("summary-discount")).toHaveTextContent("-৳600.00");
    expect(screen.getByTestId("summary-vat")).toHaveTextContent("৳810.00");
    expect(screen.getByTestId("summary-total")).toHaveTextContent("৳6,210.00");
  });

  it("shows honest contract boundary error when attempting to persist Quarterly cycle", async () => {
    const user = userEvent.setup();
    vi.spyOn(convayAuth, "authenticatedRequest").mockRejectedValue(new Error("offline"));
    renderWithAppProviders(<SubscriptionConfigPage />);

    await user.type(screen.getByLabelText(/Company Name/i), "Prime Bank PLC");
    await user.type(screen.getByLabelText(/Subscription Name/i), "Board Core");
    await user.type(screen.getByLabelText(/Company Contact Email/i), "admin@primebank.example.com");

    await user.click(screen.getByRole("combobox", { name: /Billing Cycle/i }));
    await user.click(screen.getByRole("option", { name: "Quarterly" }));

    await user.click(screen.getByRole("button", { name: "Generate Quotation" }));

    expect(screen.getByRole("alert")).toHaveTextContent(/Quarterly billing cycle is not yet supported/i);
  });

  it("generates quotation, opens Quotation Details, and generates invoice after readback validation", async () => {
    const user = userEvent.setup();
    let quoteRecord: Record<string, unknown> | null = null;
    let invoiceRecord: Record<string, unknown> | null = null;

    vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async (path, init) => {
      if (path.includes("convay_company_directory")) {
        return new Response(JSON.stringify({ companies: [] }), { status: 200 });
      }
      if (path.includes("convay_subscription_manage")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          p_action: string;
          p_payload?: Record<string, unknown>;
        };
        if (body.p_action === "create_quote") {
          quoteRecord = {
            id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            organization_name: body.p_payload?.organization_name,
            contact_email: body.p_payload?.contact_email,
            currency: "BDT",
            billing_cycle: "monthly",
            quota_policy: "soft",
            status: "draft",
            revision: 1,
            quote_input: body.p_payload ?? {},
            quote_breakdown: {
              lines: [
                { key: "users", quantity: 5, rate_minor: 20000, total_minor: 100000 },
                { key: "meeting_minutes", quantity: 0, rate_minor: 0, total_minor: 0 },
                { key: "recording_minutes", quantity: 0, rate_minor: 0, total_minor: 0 },
                { key: "storage_gb", quantity: 0, rate_minor: 0, total_minor: 0 },
                { key: "participant_minutes", quantity: 0, rate_minor: 0, total_minor: 0 },
              ],
              base_minor: 50000,
              subtotal_minor: 150000,
              discount_minor: 0,
              tax_minor: 0,
              total_minor: 150000,
            },
            subtotal_minor: 150000,
            discount_minor: 0,
            tax_minor: 0,
            total_minor: 150000,
            created_at: "2026-11-28T10:00:00Z",
            issued_at: null,
          };
          return new Response(JSON.stringify({ quote: quoteRecord }), { status: 200 });
        }
        if (body.p_action === "issue_quote" && quoteRecord) {
          quoteRecord = {
            ...quoteRecord,
            status: "issued",
            revision: 2,
            issued_at: "2026-11-28T10:05:00Z",
          };
          return new Response(JSON.stringify({ quote: quoteRecord }), { status: 200 });
        }
        if (body.p_action === "create_invoice" && quoteRecord) {
          invoiceRecord = {
            id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
            quote_id: quoteRecord.id,
            status: "draft",
            currency: "BDT",
            total_minor: 150000,
            amount_paid_minor: 0,
            created_at: "2026-11-28T10:06:00Z",
            issued_at: null,
          };
          return new Response(JSON.stringify({ invoice: invoiceRecord }), { status: 200 });
        }
        if (body.p_action === "list") {
          return new Response(
            JSON.stringify({
              quotes: quoteRecord ? [quoteRecord] : [],
              invoices: invoiceRecord ? [invoiceRecord] : [],
              payment_provider_connected: false,
              usage_metering_activated: false,
              tenant_isolation_certified: false,
            }),
            { status: 200 },
          );
        }
      }
      return new Response(JSON.stringify({ message: "Unexpected RPC" }), { status: 400 });
    });

    const { container } = renderWithAppProviders(
      <Routes>
        <Route path="/subscribers/overview/new" element={<SubscriptionConfigPage />} />
        <Route path="/subscribers/overview/quotations/:quoteId" element={<QuotationDetailsPage />} />
        <Route path="/subscribers/overview" element={<div>Subscriptions Home</div>} />
      </Routes>,
      ["/subscribers/overview/new"],
    );

    await user.type(screen.getByLabelText(/Company Name/i), "BRAC Bank PLC");
    await user.type(screen.getByLabelText(/Subscription Name/i), "Monthly Governance");
    await user.type(screen.getByLabelText(/Company Contact Email/i), "ops@bracbank.example.com");

    const usersQty = screen.getByLabelText("Quantity (user)");
    const usersPrice = screen.getByLabelText("Unit price (৳ / user)");
    await user.clear(usersQty);
    await user.type(usersQty, "5");
    await user.clear(usersPrice);
    await user.type(usersPrice, "200");

    await user.click(screen.getByRole("switch", { name: "Transcription" }));
    const featCharge = screen.getByLabelText("Charge (৳)");
    await user.clear(featCharge);
    await user.type(featCharge, "500");

    await user.click(screen.getByRole("button", { name: "Generate Quotation" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Quotation Details" })).toBeInTheDocument();
    expect(screen.getByText("QTE-AAAAAAAA")).toBeInTheDocument();
    expect(screen.getByText("BRAC Bank PLC")).toBeInTheDocument();
    expect(screen.getByText("ops@bracbank.example.com")).toBeInTheDocument();
    expect(screen.getByText("Transcription")).toBeInTheDocument();
    expect(screen.getAllByText("৳1,500.00").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole("button", { name: "Download PDF" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Print" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Back to Subscriptions" })).toBeInTheDocument();

    // Generate Invoice from issued Quotation Details
    await user.click(screen.getByRole("button", { name: "Generate Invoice" }));
    const modal = screen.getByRole("dialog");
    await user.click(within(modal).getByRole("button", { name: "Generate Invoice" }));

    expect(await screen.findByText(/INV-DDDDDDDD/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Issue Invoice" })).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/\bSQL\b|Supabase/i);
  });

  it("issues draft invoice with quote_id payload, confirms readback, and supports direct-link load, failure recovery, and PDF export", async () => {
    const user = userEvent.setup();
    const quoteId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const invoiceId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const issuePayloads: Array<Record<string, unknown>> = [];
    let listAttempts = 0;
    let failIssueOnce = true;

    const directQuote = {
      id: quoteId,
      organization_name: "City Bank PLC",
      contact_email: "treasury@citybank.example.com",
      currency: "BDT",
      billing_cycle: "annually",
      quota_policy: "soft",
      status: "issued",
      revision: 2,
      quote_input: {},
      quote_breakdown: {
        lines: [
          { key: "users", quantity: 10, rate_minor: 50_000, total_minor: 500_000 },
          { key: "meeting_minutes", quantity: 0, rate_minor: 0, total_minor: 0 },
          { key: "recording_minutes", quantity: 0, rate_minor: 0, total_minor: 0 },
          { key: "storage_gb", quantity: 0, rate_minor: 0, total_minor: 0 },
          { key: "participant_minutes", quantity: 0, rate_minor: 0, total_minor: 0 },
        ],
        base_minor: 25_000,
        subtotal_minor: 525_000,
        discount_minor: 0,
        tax_minor: 0,
        total_minor: 525_000,
      },
      subtotal_minor: 525_000,
      discount_minor: 0,
      tax_minor: 0,
      total_minor: 525_000,
      created_at: "2026-11-28T08:00:00Z",
      issued_at: "2026-11-28T08:10:00Z",
    };

    let currentInvoice = {
      id: invoiceId,
      quote_id: quoteId,
      status: "draft",
      currency: "BDT",
      total_minor: 525_000,
      amount_paid_minor: 0,
      created_at: "2026-11-28T08:15:00Z",
      issued_at: null as string | null,
    };

    vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async (path, init) => {
      if (path.includes("convay_subscription_manage")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          p_action: string;
          p_payload?: Record<string, unknown>;
        };
        if (body.p_action === "list") {
          listAttempts += 1;
          if (listAttempts === 1) {
            return new Response(JSON.stringify({ message: "Temporary directory outage" }), { status: 503 });
          }
          return new Response(
            JSON.stringify({
              quotes: [directQuote],
              invoices: [currentInvoice],
              payment_provider_connected: false,
              usage_metering_activated: false,
              tenant_isolation_certified: false,
            }),
            { status: 200 },
          );
        }
        if (body.p_action === "issue_invoice") {
          issuePayloads.push(body.p_payload ?? {});
          if (failIssueOnce) {
            failIssueOnce = false;
            return new Response(JSON.stringify({ message: "Invoice gateway busy" }), { status: 503 });
          }
          currentInvoice = {
            ...currentInvoice,
            status: "issued",
            issued_at: "2026-11-28T08:20:00Z",
          };
          return new Response(JSON.stringify({ invoice: currentInvoice }), { status: 200 });
        }
      }
      return new Response(JSON.stringify({ message: "Unexpected RPC" }), { status: 400 });
    });

    const createObjectUrlSpy = vi.fn(() => "blob:quotation-test");
    const revokeObjectUrlSpy = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectUrlSpy });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectUrlSpy });

    renderWithAppProviders(
      <Routes>
        <Route path="/subscribers/overview/quotations/:quoteId" element={<QuotationDetailsPage />} />
        <Route path="/subscribers/overview" element={<div>Subscriptions Home</div>} />
      </Routes>,
      [`/subscribers/overview/quotations/${quoteId}`],
    );

    // First direct-link load fails; alert and Retry recover cleanly
    expect(await screen.findByRole("alert")).toHaveTextContent("Temporary directory outage");
    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("QTE-EEEEEEEE")).toBeInTheDocument();
    expect(screen.getByText("City Bank PLC")).toBeInTheDocument();
    // Never invent a plan name when unpersisted
    expect(screen.queryByText(/Yearly Plan/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Monthly Plan/i)).not.toBeInTheDocument();
    expect(screen.getByText("Additional features bundle")).toBeInTheDocument();

    // First issue_invoice attempt fails cleanly, then retry succeeds with quote_id payload
    await user.click(screen.getByRole("button", { name: "Issue Invoice" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Issue Invoice" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Invoice gateway busy");

    await user.click(screen.getByRole("button", { name: "Issue Invoice" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Issue Invoice" }));

    expect(issuePayloads).toEqual([{ quote_id: quoteId }, { quote_id: quoteId }]);
    expect(await screen.findByText(/INV-FFFFFFFF/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Issue Invoice" })).not.toBeInTheDocument();

    // PDF download works without error
    await user.click(screen.getByRole("button", { name: "Download PDF" }));
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);

    // Refresh updates cleanly and Back to Subscriptions navigates home
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText("QTE-EEEEEEEE")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back to Subscriptions" }));
    expect(await screen.findByText("Subscriptions Home")).toBeInTheDocument();
  });
});

describe("Subscriptions Cycle 05 corrections", () => {
  it("binds registered companyId on pill selection, unlinks on manual edit, and validates Custom cycle duration", async () => {
    const user = userEvent.setup();
    const companyUuid = "12121212-1212-4121-8121-121212121212";
    const createdPayloads: Array<Record<string, unknown>> = [];
    vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async (path, init) => {
      if (path.includes("convay_company_directory")) {
        return new Response(
          JSON.stringify({
            tenant_isolation_certified: false,
            workspace_activation_enabled: false,
            companies: [
              {
                id: companyUuid,
                display_name: "Islami Bank PLC",
                lifecycle_state: "provisioning",
                created_at: "2026-11-29T00:00:00Z",
                updated_at: "2026-11-29T00:00:00Z",
                active_member_count: 0,
                published_template_count: 0,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (path.includes("convay_subscription_manage")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          p_action: string;
          p_payload?: Record<string, unknown>;
        };
        if (body.p_action === "create_quote") {
          createdPayloads.push(body.p_payload ?? {});
        }
      }
      return new Response(JSON.stringify({ message: "Unexpected RPC" }), { status: 400 });
    });

    const { container } = renderWithAppProviders(<SubscriptionConfigPage />);
    const companyPill = await screen.findByRole("button", { name: "Islami Bank PLC" });
    await user.click(companyPill);
    expect(companyPill).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/Linked to registered company \(12121212\)/i)).toBeInTheDocument();

    // Editing Company Name clears the registered companyId link rather than guessing by name
    const companyInput = screen.getByLabelText(/Company Name/i);
    await user.type(companyInput, " Prospective");
    expect(companyPill).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText(/enter an unregistered organization name/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/Subscription Name/i), "Custom Term Plan");
    await user.type(screen.getByLabelText(/Company Contact Email/i), "billing@islami.example.com");

    await user.click(screen.getByRole("combobox", { name: /Billing Cycle/i }));
    await user.click(screen.getByRole("option", { name: "Custom" }));

    const daysInput = screen.getByLabelText(/Custom Cycle Duration/i);
    await user.clear(daysInput);
    await user.type(daysInput, "0");
    expect(screen.getByText(/1–3650 days/i)).toBeInTheDocument();

    await user.clear(daysInput);
    await user.type(daysInput, "45");
    expect(screen.getByText(/Custom \(45 days\) billing/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Save as Draft" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/Custom billing cycle is not yet supported/i);
    expect(createdPayloads).toHaveLength(0);
    expect(container.textContent).not.toMatch(/\bSQL\b|Supabase/i);
  });

  it("retains saved draft ID after partial issue failure and retries issue_quote without creating a duplicate quotation", async () => {
    const user = userEvent.setup();
    const createPayloads: Array<Record<string, unknown>> = [];
    const issuePayloads: Array<Record<string, unknown>> = [];
    let quoteRecord: Record<string, unknown> | null = null;
    let failIssueOnce = true;

    vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async (path, init) => {
      if (path.includes("convay_company_directory")) {
        return new Response(JSON.stringify({ companies: [] }), { status: 200 });
      }
      if (path.includes("convay_subscription_manage")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          p_action: string;
          p_payload?: Record<string, unknown>;
        };
        if (body.p_action === "create_quote") {
          createPayloads.push(body.p_payload ?? {});
          quoteRecord = {
            id: "10101010-1010-4010-8010-101010101010",
            organization_name: body.p_payload?.organization_name,
            contact_email: body.p_payload?.contact_email,
            currency: "BDT",
            billing_cycle: "monthly",
            quota_policy: "soft",
            status: "draft",
            revision: 1,
            quote_input: body.p_payload ?? {},
            quote_breakdown: {
              lines: [
                { key: "users", quantity: 0, rate_minor: 0, total_minor: 0 },
                { key: "meeting_minutes", quantity: 0, rate_minor: 0, total_minor: 0 },
                { key: "recording_minutes", quantity: 0, rate_minor: 0, total_minor: 0 },
                { key: "storage_gb", quantity: 0, rate_minor: 0, total_minor: 0 },
                { key: "participant_minutes", quantity: 0, rate_minor: 0, total_minor: 0 },
              ],
              base_minor: 0,
              subtotal_minor: 0,
              discount_minor: 0,
              tax_minor: 0,
              total_minor: 0,
            },
            subtotal_minor: 0,
            discount_minor: 0,
            tax_minor: 0,
            total_minor: 0,
            created_at: "2026-11-29T00:00:00Z",
            issued_at: null,
          };
          return new Response(JSON.stringify({ quote: quoteRecord }), { status: 200 });
        }
        if (body.p_action === "issue_quote" && quoteRecord) {
          issuePayloads.push(body.p_payload ?? {});
          if (failIssueOnce) {
            failIssueOnce = false;
            return new Response(JSON.stringify({ message: "Transient quotation issue timeout" }), { status: 503 });
          }
          quoteRecord = {
            ...quoteRecord,
            status: "issued",
            revision: 2,
            issued_at: "2026-11-29T00:01:00Z",
          };
          return new Response(JSON.stringify({ quote: quoteRecord }), { status: 200 });
        }
        if (body.p_action === "list") {
          return new Response(
            JSON.stringify({
              quotes: quoteRecord ? [quoteRecord] : [],
              invoices: [],
              payment_provider_connected: false,
              usage_metering_activated: false,
              tenant_isolation_certified: false,
            }),
            { status: 200 },
          );
        }
      }
      return new Response(JSON.stringify({ message: "Unexpected RPC" }), { status: 400 });
    });

    const { container } = renderWithAppProviders(
      <Routes>
        <Route path="/subscribers/overview/new" element={<SubscriptionConfigPage />} />
        <Route path="/subscribers/overview/quotations/:quoteId" element={<QuotationDetailsPage />} />
      </Routes>,
      ["/subscribers/overview/new"],
    );

    await user.type(screen.getByLabelText(/Company Name/i), "Pubali Bank PLC");
    await user.type(screen.getByLabelText(/Subscription Name/i), "Starter Governance");
    await user.type(screen.getByLabelText(/Company Contact Email/i), "admin@pubalibank.example.com");

    await user.click(screen.getByRole("button", { name: "Generate Quotation" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Transient quotation issue timeout");
    expect(screen.getByRole("status")).toHaveTextContent(/Draft QTE-10101010 is saved/i);
    expect(createPayloads).toHaveLength(1);
    expect(issuePayloads).toEqual([{ quote_id: "10101010-1010-4010-8010-101010101010", expected_revision: 1 }]);

    // Retrying Generate Quotation reuses the saved draft ID without calling create_quote again
    await user.click(screen.getByRole("button", { name: "Generate Quotation" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Quotation Details" })).toBeInTheDocument();
    expect(createPayloads).toHaveLength(1);
    expect(issuePayloads).toEqual([
      { quote_id: "10101010-1010-4010-8010-101010101010", expected_revision: 1 },
      { quote_id: "10101010-1010-4010-8010-101010101010", expected_revision: 1 },
    ]);
    expect(container.textContent).not.toMatch(/\bSQL\b|Supabase/i);
  });

  it("ignores stale directory list responses, handles 100-record window boundaries, and keeps zero-paid issued invoices unpaid", async () => {
    const user = userEvent.setup();
    const quoteId = "20202020-2020-4020-8020-202020202020";
    const missingQuoteId = "30303030-3030-4030-8030-303030303030";

    const quoteRev2 = {
      id: quoteId,
      organization_name: "Trust Bank PLC",
      contact_email: "board@trustbank.example.com",
      currency: "BDT",
      billing_cycle: "monthly",
      quota_policy: "hard",
      status: "issued",
      revision: 2,
      quote_input: {},
      quote_breakdown: {
        lines: [
          { key: "users", quantity: 0, rate_minor: 0, total_minor: 0 },
          { key: "meeting_minutes", quantity: 0, rate_minor: 0, total_minor: 0 },
          { key: "recording_minutes", quantity: 0, rate_minor: 0, total_minor: 0 },
          { key: "storage_gb", quantity: 0, rate_minor: 0, total_minor: 0 },
          { key: "participant_minutes", quantity: 0, rate_minor: 0, total_minor: 0 },
        ],
        base_minor: 0,
        subtotal_minor: 0,
        discount_minor: 0,
        tax_minor: 0,
        total_minor: 0,
      },
      subtotal_minor: 0,
      discount_minor: 0,
      tax_minor: 0,
      total_minor: 0,
      created_at: "2026-11-29T00:00:00Z",
      issued_at: "2026-11-29T00:02:00Z",
    };

    const zeroIssuedInvoice = {
      id: "40404040-4040-4040-8040-404040404040",
      quote_id: quoteId,
      status: "issued",
      currency: "BDT",
      total_minor: 0,
      amount_paid_minor: 0,
      created_at: "2026-11-29T00:03:00Z",
      issued_at: "2026-11-29T00:04:00Z",
    };

    const staleQuoteId = "15151515-1515-4151-8151-151515151515";
    let resolveFirstList!: (value: Response) => void;
    let callCount = 0;

    vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async (path, init) => {
      if (path.includes("convay_subscription_manage")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { p_action: string };
        if (body.p_action === "list") {
          callCount += 1;
          if (callCount === 1) {
            return new Promise<Response>((resolve) => {
              resolveFirstList = resolve;
            });
          }
          return new Response(
            JSON.stringify({
              quotes: [{ ...quoteRev2, revision: 3 }],
              invoices: [zeroIssuedInvoice],
              payment_provider_connected: false,
              usage_metering_activated: false,
              tenant_isolation_certified: false,
            }),
            { status: 200 },
          );
        }
      }
      return new Response(JSON.stringify({ message: "Unexpected RPC" }), { status: 400 });
    });

    function SwitchQuoteHarness() {
      const navigate = useNavigate();
      return (
        <>
          <button type="button" onClick={() => navigate(`/subscribers/overview/quotations/${quoteId}`)}>
            Switch Quote
          </button>
          <QuotationDetailsPage />
        </>
      );
    }

    const { unmount } = renderWithAppProviders(
      <Routes>
        <Route path="/subscribers/overview/quotations/:quoteId" element={<SwitchQuoteHarness />} />
      </Routes>,
      [`/subscribers/overview/quotations/${staleQuoteId}`],
    );

    // Navigate to quoteId while staleQuoteId list call is still in flight
    await user.click(screen.getByRole("button", { name: "Switch Quote" }));
    expect(await screen.findByText(/Revision 3/)).toBeInTheDocument();

    // Now resolve the older in-flight list response with Revision 1 — must be ignored!
    resolveFirstList(
      new Response(
        JSON.stringify({
          quotes: [{ ...quoteRev2, id: staleQuoteId, revision: 1 }],
          invoices: [],
          payment_provider_connected: false,
          usage_metering_activated: false,
          tenant_isolation_certified: false,
        }),
        { status: 200 },
      ),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByText(/Revision 3/)).toBeInTheDocument();
    expect(screen.queryByText(/Revision 1/)).not.toBeInTheDocument();

    // Zero-amount issued invoice MUST show Unpaid, NOT Paid, and Tenant remains Not activated
    expect(screen.getByText("Unpaid")).toBeInTheDocument();
    expect(screen.queryByText("Paid")).not.toBeInTheDocument();
    expect(screen.getByText("Pending Activation")).toBeInTheDocument();
    expect(screen.getByText(/Not activated/i)).toBeInTheDocument();
    unmount();

    // Verify 100-record directory window boundary message when target quoteId is absent
    const hundredQuotes = Array.from({ length: 100 }, (_, i) => ({
      ...quoteRev2,
      id: `99999999-9999-4999-8999-${String(i).padStart(12, "0")}`,
    }));
    vi.spyOn(convayAuth, "authenticatedRequest").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          quotes: hundredQuotes,
          invoices: [],
          payment_provider_connected: false,
          usage_metering_activated: false,
          tenant_isolation_certified: false,
        }),
        { status: 200 },
      ),
    );
    renderWithAppProviders(
      <Routes>
        <Route path="/subscribers/overview/quotations/:quoteId" element={<QuotationDetailsPage />} />
      </Routes>,
      [`/subscribers/overview/quotations/${missingQuoteId}`],
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(/latest 100 subscription records/i);
  });

  it("recovers from failed post-create readback without duplicating create_quote and blocks draft print/PDF export", async () => {
    const user = userEvent.setup();
    const createRequests: Array<Record<string, unknown>> = [];
    let quoteRecord: Record<string, unknown> | null = null;
    let failListAfterCreate = true;

    vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async (path, init) => {
      if (path.includes("convay_company_directory")) {
        return new Response(JSON.stringify({ companies: [] }), { status: 200 });
      }
      if (path.includes("convay_subscription_manage")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          p_action: string;
          p_payload?: Record<string, unknown>;
        };
        if (body.p_action === "create_quote") {
          createRequests.push(body.p_payload ?? {});
          quoteRecord = {
            id: "50505050-5050-4050-8050-505050505050",
            request_id: body.p_payload?.request_id,
            organization_name: body.p_payload?.organization_name,
            contact_email: body.p_payload?.contact_email,
            currency: "BDT",
            billing_cycle: "monthly",
            quota_policy: "soft",
            status: "draft",
            revision: 1,
            quote_input: body.p_payload ?? {},
            quote_breakdown: {
              lines: [
                { key: "users", quantity: 0, rate_minor: 0, total_minor: 0 },
                { key: "meeting_minutes", quantity: 0, rate_minor: 0, total_minor: 0 },
                { key: "recording_minutes", quantity: 0, rate_minor: 0, total_minor: 0 },
                { key: "storage_gb", quantity: 0, rate_minor: 0, total_minor: 0 },
                { key: "participant_minutes", quantity: 0, rate_minor: 0, total_minor: 0 },
              ],
              base_minor: 0,
              subtotal_minor: 0,
              discount_minor: 0,
              tax_minor: 0,
              total_minor: 0,
            },
            subtotal_minor: 0,
            discount_minor: 0,
            tax_minor: 0,
            total_minor: 0,
            created_at: "2026-11-29T01:00:00Z",
            issued_at: null,
          };
          return new Response(JSON.stringify({ quote: quoteRecord }), { status: 200 });
        }
        if (body.p_action === "list") {
          if (failListAfterCreate) {
            failListAfterCreate = false;
            return new Response(JSON.stringify({ message: "Readback network interruption" }), { status: 503 });
          }
          return new Response(
            JSON.stringify({
              quotes: quoteRecord ? [quoteRecord] : [],
              invoices: [],
              payment_provider_connected: false,
              usage_metering_activated: false,
              tenant_isolation_certified: true,
            }),
            { status: 200 },
          );
        }
      }
      return new Response(JSON.stringify({ message: "Unexpected RPC" }), { status: 400 });
    });

    const configRender = renderWithAppProviders(
      <Routes>
        <Route path="/subscribers/overview/new" element={<SubscriptionConfigPage />} />
        <Route path="/subscribers/overview" element={<div>Subscriptions Listing</div>} />
      </Routes>,
      ["/subscribers/overview/new"],
    );

    await user.type(screen.getByLabelText(/Company Name/i), "Mutual Trust Bank");
    await user.type(screen.getByLabelText(/Subscription Name/i), "Board Plus");
    await user.type(screen.getByLabelText(/Company Contact Email/i), "admin@mtb.example.com");

    await user.click(screen.getByRole("button", { name: "Save as Draft" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/verification readback failed/i);
    expect(screen.getByRole("status")).toHaveTextContent(/readback verification pending/i);
    expect(createRequests).toHaveLength(1);

    // Retrying recovers existing draft via list readback and never fires a second create_quote
    await user.click(screen.getByRole("button", { name: "Save as Draft" }));
    expect(await screen.findByText("Subscriptions Listing")).toBeInTheDocument();
    expect(createRequests).toHaveLength(1);
    configRender.unmount();

    // Verify Draft QuotationDetailsPage locks Print & Download PDF and surfaces stale revision recovery without false success
    const draftQuote = quoteRecord as unknown as Record<string, unknown>;
    expect(draftQuote).toBeTruthy();
    vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async (path, init) => {
      if (path.includes("convay_subscription_manage")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { p_action: string };
        if (body.p_action === "list") {
          return new Response(
            JSON.stringify({
              quotes: [draftQuote],
              invoices: [],
              payment_provider_connected: false,
              usage_metering_activated: false,
              tenant_isolation_certified: true,
            }),
            { status: 200 },
          );
        }
        if (body.p_action === "issue_quote") {
          return new Response(JSON.stringify({ message: "Quote changed. Reload before retrying" }), { status: 409 });
        }
      }
      return new Response(JSON.stringify({ message: "Unexpected RPC" }), { status: 400 });
    });

    renderWithAppProviders(
      <Routes>
        <Route path="/subscribers/overview/quotations/:quoteId" element={<QuotationDetailsPage />} />
      </Routes>,
      [`/subscribers/overview/quotations/${String(draftQuote.id)}`],
    );

    expect(await screen.findByText("QTE-50505050")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Print" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Download PDF" })).toBeDisabled();
    // Isolation Certified must still never show Tenant Access as activated
    expect(screen.getByText(/Isolation: Certified/i)).toBeInTheDocument();
    expect(screen.getByText(/Not activated/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Issue Quotation" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Issue Quotation" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/remains in draft status/i);
  });

  it("separates global tenant isolation from company authorization, activation, and active tenant access", async () => {
    const user = userEvent.setup();
    const companyUuid = "60606060-6060-4060-8060-606060606060";
    vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async (path, init) => {
      if (path.includes("convay_company_directory")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { p_action?: string };
        if (body.p_action === "read") {
          return new Response(
            JSON.stringify({
              tenant_isolation_certified: false,
              workspace_activation_enabled: false,
              subscription_activated: false,
              subscription_note: "Inactive",
              company: {
                id: companyUuid,
                display_name: "Meghna Bank PLC",
                lifecycle_state: "provisioning",
                created_at: "2026-11-29T00:00:00Z",
                updated_at: "2026-11-29T00:00:00Z",
                active_member_count: 0,
                published_template_count: 0,
              },
              members: [],
              templates: [],
              events: [],
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            tenant_isolation_certified: false,
            workspace_activation_enabled: false,
            companies: [
              {
                id: companyUuid,
                display_name: "Meghna Bank PLC",
                lifecycle_state: "provisioning",
                created_at: "2026-11-29T00:00:00Z",
                updated_at: "2026-11-29T00:00:00Z",
                active_member_count: 0,
                published_template_count: 0,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (path.includes("convay_company_invitation")) {
        return new Response(JSON.stringify({ tenant_id: companyUuid, invites: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ message: "Unexpected RPC" }), { status: 400 });
    });

    renderWithAppProviders(
      <SubscriberPlatformTools
        mode="companies"
        directory={{ ...sampleDirectory, tenant_isolation_certified: true }}
        onClose={vi.fn()}
      />,
    );
    await user.click(await screen.findByRole("button", { name: "Meghna Bank PLC" }));

    expect(
      await screen.findByText(
        /Global isolation: Certified · Company authorization: Not authorized · Subscription: Not activated · Active tenant access: Disabled/i,
      ),
    ).toBeInTheDocument();
  });
});

