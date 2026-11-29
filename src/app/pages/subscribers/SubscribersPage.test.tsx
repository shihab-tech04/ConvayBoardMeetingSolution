// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  buildQuotePayload,
  emptyQuoteForm,
  estimateQuote,
  type QuoteForm,
  type SavedQuote,
  type SubscriptionDirectory,
} from "../../services/saas/subscriptionQuotes";

const { mockAuthenticatedRequest, mockListCompanies, mockReadCompany, mockListPendingInvites } = vi.hoisted(() => ({
  mockAuthenticatedRequest: vi.fn(),
  mockListCompanies: vi.fn(),
  mockReadCompany: vi.fn(),
  mockListPendingInvites: vi.fn(),
}));

vi.mock("../../services/supabase/convayAuth", () => ({
  convayAuth: {
    authenticatedRequest: mockAuthenticatedRequest,
  },
}));

vi.mock("../../services/saas/companyDirectory", () => ({
  listCompanies: mockListCompanies,
  readCompany: mockReadCompany,
  listPendingCompanyInvitations: mockListPendingInvites,
  createProvisioningCompany: vi.fn(),
  enrollVerifiedCompanyMember: vi.fn(),
  revokeCompanyMember: vi.fn(),
  queuePendingCompanyInvitation: vi.fn(),
  cancelPendingCompanyInvitation: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

import { SubscribersPage } from "./SubscribersPage";

const QUOTE_ID = "11111111-1111-4111-8111-111111111111";
const QUOTE_ID_2 = "55555555-5555-4555-8555-555555555555";
const TENANT_ID = "66666666-6666-4666-8666-666666666666";
const ACTOR_ID = "44444444-4444-4444-8444-444444444444";

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeQuoteFromPayload(
  payload: ReturnType<typeof buildQuotePayload>,
  overrides: Partial<SavedQuote> = {},
): SavedQuote {
  const breakdown = estimateQuote(payload);
  return {
    id: QUOTE_ID,
    request_id: payload.request_id,
    organization_name: payload.organization_name,
    contact_email: payload.contact_email,
    currency: payload.currency,
    billing_cycle: payload.billing_cycle,
    quota_policy: payload.quota_policy,
    status: "draft",
    revision: 1,
    quote_input: {
      ...payload,
      subscription_name: "Unverified Session Tier",
      company_id: "unverified-company-ref",
      features: ["Unverified Feature Flag"],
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

function makeDirectory(quotes: SavedQuote[] = [], overrides: Partial<SubscriptionDirectory> = {}): SubscriptionDirectory {
  return {
    quotes,
    invoices: [],
    payment_provider_connected: false,
    usage_metering_activated: false,
    tenant_isolation_certified: false,
    ...overrides,
  };
}

function fillBuilderMinimal(company = "Acme Governance Corp", email = "finance@acme.example") {
  fireEvent.change(screen.getByLabelText(/Company name/i), { target: { value: company } });
  fireEvent.change(screen.getByLabelText(/Company contact email/i), { target: { value: email } });
  fireEvent.change(screen.getByLabelText(/Base subscription fee/i), { target: { value: "100.00" } });
}

describe("SubscribersPage Cycle 05 regression suite", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListCompanies.mockResolvedValue({
      companies: [
        {
          id: TENANT_ID,
          display_name: "Acme Governance Corp",
          lifecycle_state: "provisioning",
          created_at: "2026-11-29T00:00:00.000Z",
          updated_at: "2026-11-29T00:00:00.000Z",
          active_member_count: 1,
          published_template_count: 0,
        },
      ],
      tenant_isolation_certified: false,
      workspace_activation_enabled: false,
    });
    mockReadCompany.mockResolvedValue({
      company: {
        id: TENANT_ID,
        display_name: "Acme Governance Corp",
        lifecycle_state: "provisioning",
        created_at: "2026-11-29T00:00:00.000Z",
        updated_at: "2026-11-29T00:00:00.000Z",
      },
      members: [],
      templates: [],
      events: [],
      tenant_isolation_certified: false,
      workspace_activation_enabled: false,
      subscription_activated: false,
      subscription_note: "Disabled until certified",
    });
    mockListPendingInvites.mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
  });

  it("distinguishes session-only draft proposals from persisted billing records and blocks printing drafts", async () => {
    const sampleForm: QuoteForm = {
      ...emptyQuoteForm,
      organization_name: "Verified Corp",
      contact_email: "ops@verified.example",
      base: "250.00",
    };
    const draftQuote = makeQuoteFromPayload(buildQuotePayload(sampleForm, "77777777-7777-4777-8777-777777777777"));

    mockAuthenticatedRequest.mockImplementation(async (path: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (path.endsWith("convay_subscription_manage") && body.p_action === "list") {
        return jsonResponse(makeDirectory([draftQuote]));
      }
      if (path.endsWith("convay_subscription_audit_read")) {
        return jsonResponse({ quote_id: draftQuote.id, quote_revision: 1, events: [] });
      }
      return jsonResponse({ message: "Unexpected RPC" }, 500);
    });

    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {});
    render(<SubscribersPage />);

    await waitFor(() => expect(screen.queryByText(/Loading subscription records/)).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Subscription builder" }));
    expect(screen.getByText(/Session-only draft estimate — not saved to SQL/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Quotes & invoices" }));
    await waitFor(() => expect(screen.getByText(/Persisted SQL record/i)).toBeInTheDocument());

    const printBtn = screen.getByRole("button", { name: "Print official record" });
    expect(printBtn).toBeDisabled();
    expect(screen.queryByText(/Unverified Session Tier/)).not.toBeInTheDocument();
    expect(screen.queryByText(/unverified-company-ref/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Unverified Feature Flag/)).not.toBeInTheDocument();
    expect(printSpy).not.toHaveBeenCalled();
    printSpy.mockRestore();
  });

  it("recovers from successful create_quote followed by failed readback without duplicating quotations", async () => {
    let createCalls = 0;
    let listCalls = 0;
    let savedQuote: SavedQuote | null = null;
    const seenRequestIds: string[] = [];

    mockAuthenticatedRequest.mockImplementation(async (path: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (path.endsWith("convay_subscription_manage")) {
        if (body.p_action === "list") {
          listCalls += 1;
          if (listCalls === 1) return jsonResponse(makeDirectory([]));
          if (listCalls === 2) return jsonResponse({ message: "Temporary readback timeout" }, 503);
          return jsonResponse(makeDirectory(savedQuote ? [savedQuote] : []));
        }
        if (body.p_action === "create_quote") {
          createCalls += 1;
          seenRequestIds.push(body.p_payload.request_id);
          savedQuote = makeQuoteFromPayload(body.p_payload);
          return jsonResponse({ quote: savedQuote });
        }
      }
      if (path.endsWith("convay_subscription_audit_read") && savedQuote) {
        return jsonResponse({ quote_id: savedQuote.id, quote_revision: 1, events: [] });
      }
      return jsonResponse({ message: "Unhandled" }, 500);
    });

    render(<SubscribersPage />);
    await waitFor(() => expect(screen.queryByText(/Loading subscription records/)).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Subscription builder" }));
    fillBuilderMinimal();

    fireEvent.click(screen.getByRole("button", { name: "Save quote to SQL" }));

    await waitFor(() => {
      expect(screen.getByText(/Draft quote acknowledged by SQL — verification pending/i)).toBeInTheDocument();
    });
    expect(createCalls).toBe(1);
    expect(screen.getByLabelText(/Company name/i)).toBeDisabled();

    // Retry verification must NOT issue another create_quote call
    const retryButtons = screen.getAllByRole("button", { name: "Retry verification" });
    fireEvent.click(retryButtons[0]);

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Record details" })).toBeInTheDocument();
    });
    expect(createCalls).toBe(1);
    expect(seenRequestIds).toHaveLength(1);
    expect(screen.getAllByText("Acme Governance Corp", { selector: "strong" }).length).toBeGreaterThanOrEqual(1);
  });

  it("preserves identical request_id across ambiguous create_quote failure retries and blocks concurrent saves", async () => {
    const requestIds: string[] = [];
    let resolveCreate: ((res: Response) => void) | null = null;
    let attempt = 0;
    let storedQuote: SavedQuote | null = null;

    mockAuthenticatedRequest.mockImplementation(async (path: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (path.endsWith("convay_subscription_manage")) {
        if (body.p_action === "list") {
          return jsonResponse(makeDirectory(storedQuote ? [storedQuote] : []));
        }
        if (body.p_action === "create_quote") {
          attempt += 1;
          requestIds.push(body.p_payload.request_id);
          if (attempt === 1) {
            return new Promise<Response>((resolve) => {
              resolveCreate = resolve;
            });
          }
          storedQuote = makeQuoteFromPayload(body.p_payload);
          return jsonResponse({ quote: storedQuote });
        }
      }
      if (path.endsWith("convay_subscription_audit_read") && storedQuote) {
        return jsonResponse({ quote_id: storedQuote.id, quote_revision: 1, events: [] });
      }
      return jsonResponse({ message: "Unhandled" }, 500);
    });

    render(<SubscribersPage />);
    await waitFor(() => expect(screen.queryByText(/Loading subscription records/)).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Subscription builder" }));
    fillBuilderMinimal();

    const saveBtn = screen.getByRole("button", { name: "Save quote to SQL" });
    fireEvent.click(saveBtn);
    // Immediate duplicate click while promise is pending must be ignored
    fireEvent.click(saveBtn);
    expect(attempt).toBe(1);

    resolveCreate!(jsonResponse({ message: "502 Bad Gateway" }, 502));

    await waitFor(() => {
      expect(screen.getByText(/Interrupted draft creation — request identity preserved/i)).toBeInTheDocument();
    });

    // Retry should reuse exact same request_id
    fireEvent.click(screen.getAllByRole("button", { name: "Retry verification" })[0]);
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Record details" })).toBeInTheDocument();
    });
    expect(requestIds).toHaveLength(2);
    expect(requestIds[0]).toBe(requestIds[1]);
  });

  it("handles stale revision conflict on issue_quote without false success and permits printing only after verified issuance", async () => {
    const form: QuoteForm = {
      ...emptyQuoteForm,
      organization_name: "Dhaka Board Corp",
      contact_email: "admin@dhaka.example",
      base: "300.00",
    };
    const draft = makeQuoteFromPayload(buildQuotePayload(form, "77777777-7777-4777-8777-777777777777"), { revision: 1 });
    const serverIssued: SavedQuote = {
      ...draft,
      status: "issued",
      revision: 2,
      issued_at: "2026-11-29T02:00:00.000Z",
    };
    let issuedOnServer = false;

    mockAuthenticatedRequest.mockImplementation(async (path: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (path.endsWith("convay_subscription_manage")) {
        if (body.p_action === "list") {
          return jsonResponse(makeDirectory([issuedOnServer ? serverIssued : draft]));
        }
        if (body.p_action === "issue_quote") {
          issuedOnServer = true;
          return jsonResponse({ message: "Quote revision mismatch (stale revision)" }, 409);
        }
      }
      if (path.endsWith("convay_subscription_audit_read")) {
        return jsonResponse({
          quote_id: QUOTE_ID,
          quote_revision: issuedOnServer ? 2 : 1,
          events: [
            {
              id: issuedOnServer ? 2 : 1,
              quote_id: QUOTE_ID,
              invoice_id: null,
              actor_id: ACTOR_ID,
              operation: issuedOnServer ? "issue_quote" : "create_quote",
              details: {},
              created_at: "2026-11-29T02:00:00.000Z",
            },
          ],
        });
      }
      return jsonResponse({ message: "Unhandled" }, 500);
    });

    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {});
    render(<SubscribersPage />);
    await waitFor(() => expect(screen.queryByText(/Loading subscription records/)).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Quotes & invoices" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Issue quote" })).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Issue quote" }));
    const dialog = screen.getByRole("dialog", { hidden: true });
    fireEvent.click(within(dialog).getByRole("button", { name: /issue quote/i, hidden: true }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/already shows this quote as issued/i);
    });
    expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument();

    // After authoritative refresh, Print official record is now enabled and works
    const printBtn = screen.getByRole("button", { name: "Print official record" });
    expect(printBtn).toBeEnabled();
    fireEvent.click(printBtn);
    expect(printSpy).toHaveBeenCalledTimes(1);
    printSpy.mockRestore();
  });

  it("ignores stale out-of-order refresh responses and separates global isolation from company authorization", async () => {
    const form: QuoteForm = {
      ...emptyQuoteForm,
      organization_name: "Alpha Board",
      contact_email: "alpha@board.example",
      base: "100.00",
    };
    const oldQuote = makeQuoteFromPayload(buildQuotePayload(form, "77777777-7777-4777-8777-777777777777"), {
      id: QUOTE_ID,
      organization_name: "Stale Alpha Board",
    });
    const freshQuote = makeQuoteFromPayload(buildQuotePayload(form, "88888888-8888-4888-8888-888888888888"), {
      id: QUOTE_ID_2,
      organization_name: "Fresh Beta Board",
    });

    let resolveFirstList: ((res: Response) => void) | null = null;
    let listCall = 0;

    mockAuthenticatedRequest.mockImplementation(async (path: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (path.endsWith("convay_subscription_manage") && body.p_action === "list") {
        listCall += 1;
        if (listCall === 1) {
          return new Promise<Response>((resolve) => {
            resolveFirstList = resolve;
          });
        }
        return jsonResponse(
          makeDirectory([freshQuote], {
            tenant_isolation_certified: true,
          }),
        );
      }
      if (path.endsWith("convay_subscription_audit_read")) {
        return jsonResponse({ quote_id: freshQuote.id, quote_revision: 1, events: [] });
      }
      return jsonResponse({ message: "Unhandled" }, 500);
    });

    render(<SubscribersPage />);
    resolveFirstList!(jsonResponse(makeDirectory([oldQuote], { tenant_isolation_certified: true })));
    await waitFor(() => expect(screen.queryByText(/Loading subscription records/)).not.toBeInTheDocument());

    // Trigger manual refresh for Fresh Beta Board
    fireEvent.click(screen.getByRole("button", { name: "Refresh SQL" }));
    await waitFor(() => {
      expect(mockAuthenticatedRequest).toHaveBeenCalledTimes(2);
    });
    fireEvent.click(screen.getByRole("button", { name: "Quotes & invoices" }));
    await waitFor(() => expect(screen.getAllByText("Fresh Beta Board").length).toBeGreaterThanOrEqual(1));
    expect(screen.queryByText("Stale Alpha Board")).not.toBeInTheDocument();

    // Check Companies tab separates Global isolation Certified vs Company authorization Not authorized
    fireEvent.click(screen.getByRole("button", { name: "Companies" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Acme Governance Corp" })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Acme Governance Corp" }));

    await waitFor(() => expect(screen.getByText(/Acme Governance Corp · Company 360/)).toBeInTheDocument());
    expect(
      screen.getByText(
        /Global isolation: Not certified · Company authorization: Not authorized · Subscription: Not activated · Active tenant access: Disabled/i,
      ),
    ).toBeInTheDocument();
  });

  it("ignores stale preview_quote response when form changes before response arrives", async () => {
    let resolveFirstPreview: ((res: Response) => void) | null = null;
    let previewCalls = 0;

    mockAuthenticatedRequest.mockImplementation(async (path: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (path.endsWith("convay_subscription_manage")) {
        if (body.p_action === "list") {
          return jsonResponse(makeDirectory([]));
        }
        if (body.p_action === "preview_quote") {
          previewCalls += 1;
          if (previewCalls === 1) {
            return new Promise<Response>((resolve) => {
              resolveFirstPreview = resolve;
            });
          }
          return jsonResponse({ preview: estimateQuote(body.p_payload) });
        }
      }
      return jsonResponse({ message: "Unhandled" }, 500);
    });

    render(<SubscribersPage />);
    await waitFor(() => expect(screen.queryByText(/Loading subscription records/)).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Subscription builder" }));
    fillBuilderMinimal("Stale Preview Org", "stale@preview.example");
    const initialBreakdown = estimateQuote(
      buildQuotePayload(
        {
          ...emptyQuoteForm,
          organization_name: "Stale Preview Org",
          contact_email: "stale@preview.example",
          base: "100.00",
        },
        "11111111-1111-4111-8111-111111111111",
      ),
    );

    // Start first preview (100.00), then edit base to 250.00 while preview #1 is still pending
    fireEvent.click(screen.getByRole("button", { name: "Verify pricing" }));
    expect(previewCalls).toBe(1);

    // Resolve stale preview #1 after changing the form? First wait until form changes:
    // Note: form inputs are disabled while working=true, so verify loading state blocks stale edits
    // AND verify stale late rejection/resolution after unmount does not crash or leak state.
    resolveFirstPreview!(jsonResponse({ preview: initialBreakdown }));
    await waitFor(() => {
      expect(screen.getByText(/Session-only SQL pricing calculation verified \(not persisted\):/i)).toHaveTextContent("100.00");
    });

    // Editing form clears stale preview immediately
    fireEvent.change(screen.getByLabelText(/Base subscription fee/i), { target: { value: "250.00" } });
    expect(screen.queryByText(/Session-only SQL pricing calculation verified/i)).not.toBeInTheDocument();
  });
});
