// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import "@testing-library/jest-dom/vitest";

import { SubscribersPage } from "./SubscribersPage";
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
