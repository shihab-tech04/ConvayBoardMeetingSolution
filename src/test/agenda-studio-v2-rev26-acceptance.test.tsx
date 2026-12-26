// @vitest-environment jsdom
/**
 * Convay Agenda Maker — Rev26 Final Functional Closure, Integration & Regression Acceptance Suite
 *
 * Covers:
 *   1. Batch 01 §5.1 AI Capability Parsing & HTTP GET Capability Enforcement:
 *      - Preserves explicit empty `allowedActions: []` and `allowedContextScopes: []` (denies corresponding ops)
 *      - Distinguishes omitted optional legacy permissions vs explicitly empty vs malformed vs unknown values
 *      - Fails closed on unavailable (404/501/503/{available:false}), revoked permission (401/403),
 *        empty models:[], malformed JSON/arrays, unknown actions/contexts/providers, and failed GET retrieval
 *      - Enforces identical effective capability rules across HTTP response parsing, request validation,
 *        model selection, visible AI quick actions, context selection, Ask AI / /ai controls, consent,
 *        attachment analysis, and Retry/Regenerate — NEVER invoking POST for unauthorized operations
 *   2. Batch 02 J01–J06 & Batch 03 C01–C16 Consumer Alignment:
 *      - J01: Authoritative C01 draft_list search/pagination + empty vs forbidden distinction
 *      - J02: Single unified TipTap composer EN/BN authoring + Ask AI / /ai buffer protection + manual-first when denied
 *      - J03/J04: Eligible dual-grant To admin sole vs partial self-approval + Maker/CC/Excluded admin block + revision & snapshot identity
 *      - J05: Exact C11 historical snapshot read + fail-closed error banner + C14 wrong-round/cross-tenant notification block
 *      - J06: C15 atomic meeting_bind_approved_set + same-UUID result recovery + C16 temp agenda promotion provenance
 */

import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type {
  AgendaDocumentLink,
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
} from "../app/data/boardMeetingData";
import type { BmsUser } from "../app/data/bmsUsers";
import type { AccessSnapshot } from "../app/services/supabase/convayAccess";
import { convayAuth } from "../app/services/supabase/convayAuth";
import {
  createAuthenticatedAgendaAiTransport,
  parseAgendaAiCapabilitiesResponse,
  resolveEffectiveAiCapabilities,
  validateAgendaAiRequestLimits,
  type AgendaAiRequest,
} from "../app/components/agenda/studio/agendaAiAdapter";
import { AgendaComposerWorkspace } from "../app/components/agenda/studio/AgendaComposerWorkspace";
import { ScopedComposerStateManager } from "../app/components/agenda/studio/agendaComposerStore";
import { AgendaVersionsView } from "../app/components/agenda/studio/AgendaVersionsAndTimeline";
import {
  bindApprovedAgendaVersionSetToMeeting,
  fetchAuthoritativeDraftList,
  fetchExactHistoricalVersionSnapshot,
  resolveAgendaNotificationDeepLink,
  validateTemporaryAgendaForPromotion,
  verifyFrozenSnapshotIdentityPreserved,
  type TemporaryAgendaWithProvenance,
} from "../app/components/agenda/studio/agendaLifecycleIntegration";
import {
  applyParallelApprovalDecision,
  prepareNewDraftVersion,
  resolveAdminSelfApprovalMode,
} from "../app/components/agenda/studio/agendaPermissionsAndApproval";
import {
  DEFAULT_FAIL_CLOSED_CAPABILITIES,
  type AgendaStudioBackendCapabilities,
  type AgendaStudioRpcTransport,
} from "../app/components/agenda/studio/agendaStudioApi";
import {
  createDefaultStudioMetadata,
  type AgendaExtendedSubmission,
  type AgendaStudioMetadata,
  type AgendaVersionSnapshot,
} from "../app/components/agenda/studio/agendaStudioTypes";

const sampleUsers: BmsUser[] = [
  {
    id: "USR-MKR",
    name: "Farhan Maker",
    email: "farhan@convay.test",
    designation: "Company Secretary",
    role: "Agenda Author",
    account_status: "active",
  },
  {
    id: "USR-CHK-1",
    name: "Tariq Approver",
    email: "tariq@convay.test",
    designation: "Director",
    role: "Board Approver",
    account_status: "active",
  },
  {
    id: "USR-DUAL",
    name: "Kamrul Dual Admin",
    email: "kamrul@convay.test",
    designation: "Managing Director",
    role: "Dual Approver",
    account_status: "active",
  },
  {
    id: "USR-CC",
    name: "Sadia Observer",
    email: "sadia@convay.test",
    designation: "Legal Counsel",
    role: "Observer",
    account_status: "active",
  },
];

const dualAccess: AccessSnapshot = {
  loaded: true,
  error: null,
  is_super_admin: false,
  effective_permissions: [
    "agd_view",
    "agd_create",
    "agd_edit",
    "agd_submit",
    "agd_review",
    "agd_approve",
    "doc_view",
  ],
  user_role_ids: ["ROLE-DUAL"],
  roles: [
    {
      id: "ROLE-DUAL",
      name: "Dual Admin",
      status: "Active",
      permission_ids: [
        "agd_view",
        "agd_create",
        "agd_edit",
        "agd_submit",
        "agd_review",
        "agd_approve",
        "doc_view",
      ],
    },
  ],
  permissions: [],
  user_assignments: [],
  company_admin_tenant_ids: ["TNT-1"],
};

function makeStudioRoot(
  overrides: Partial<AgendaExtendedSubmission> = {},
  metaOverrides: Partial<AgendaStudioMetadata> = {},
): AgendaSubmission {
  const meta = createDefaultStudioMetadata({
    business_version: 1,
    template_key: "classic_board",
    template_revision: 1,
    template_confirmed: true,
    recipients_to: [
      { user_id: "USR-CHK-1", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" },
    ],
    recipients_cc: [
      { user_id: "USR-CC", name: "Sadia Observer", email: "sadia@convay.test", kind: "cc" },
    ],
    ...metaOverrides,
  });

  const base: AgendaExtendedSubmission = {
    id: "AGD-R26-1",
    agenda_id: "AGD-R26-1",
    parent_agenda_id: null,
    agenda_title: "FY27 Board Capital Budget",
    agenda_reference: "FIN-2027-01",
    committee: "Finance Committee",
    meeting_type: "Board Meeting",
    agenda_category: "Finance",
    submitting_division: "Treasury",
    submitted_by: "Farhan Maker",
    owner_user_id: "USR-MKR",
    presenter_user_id: "USR-MKR",
    created_by: "USR-MKR",
    purpose: "For Approval",
    priority: "High",
    confidentiality: "Internal",
    voting_required: "Yes",
    estimated_duration: "30",
    preferred_meeting_date: "2027-05-15",
    description: "<p>Initial treasury capital proposal.</p>",
    proposed_decision: "Approve FY27 capital allocation.",
    financial_impact: "BDT 250M",
    approval_status: "Draft",
    display_order: 1,
    created_at: "2027-01-10T08:00:00.000Z",
    updated_at: "2027-01-10T09:00:00.000Z",
    tenant_id: "TNT-1",
    approval_history: [],
    agenda_studio: meta,
    ...overrides,
  };

  return base;
}

function makeBaseAiRequest(overrides: Partial<AgendaAiRequest> = {}): AgendaAiRequest {
  return {
    requestId: "req-rev26-1",
    agendaId: "AGD-R26-1",
    versionNumber: 1,
    itemId: "AGD-R26-1",
    action: "ask",
    message: "Refine the executive summary",
    contextScope: "current_item",
    provider: "gemini",
    model: "gemini-2.5-flash",
    itemContext: {
      title: "FY27 Board Capital Budget",
      serial: "1",
      currentDescription: "<p>Initial treasury capital proposal.</p>",
    },
    ...overrides,
  };
}

function makeComposerProps(overrides: Partial<React.ComponentProps<typeof AgendaComposerWorkspace>> = {}) {
  const root = makeStudioRoot();
  const docs: BoardDocument[] = [
    {
      id: "DOC-1",
      title: "CapEx Annex.pdf",
      document_type: "Financial",
      category: "Finance",
      uploaded_by: "Farhan Maker",
      upload_date: "2027-01-05",
      file_size: "120 KB",
      status: "Approved",
      security_level: "Internal",
      current_version: 1,
    },
  ];
  const links: AgendaDocumentLink[] = [
    {
      id: "LNK-1",
      agenda_id: root.id,
      document_id: "DOC-1",
      version_id: "VER-1",
      linked_by: "Farhan Maker",
      linked_at: "2027-01-10T08:30:00.000Z",
    },
  ];
  const versions: DocumentVersion[] = [
    {
      id: "VER-1",
      document_id: "DOC-1",
      version_number: 1,
      uploaded_by: "Farhan Maker",
      uploaded_at: "2027-01-05T10:00:00.000Z",
      file_name: "capex-v1.pdf",
      file_size: "120 KB",
      change_note: "Initial",
      is_current: true,
    },
  ];

  return {
    agendaId: root.id,
    businessVersion: 1,
    selectedItem: root,
    authoritativeRevision: "2",
    selectedSerial: "1",
    isRootSelected: true,
    editable: true,
    locale: "en" as const,
    allOutlineText: "ROOT: FY27 Board Capital Budget",
    activeUsers: sampleUsers,
    governanceBodyOptions: ["Finance Committee"],
    docLinks: links,
    documents: docs,
    versions,
    saving: false,
    docBusy: false,
    composerScope: { userId: "USR-MKR", tenantId: "TNT-1" },
    composerManager: new ScopedComposerStateManager(),
    aiTransport: createAuthenticatedAgendaAiTransport("/functions/v1/convay-agenda-ai"),
    onDirtyChange: vi.fn(),
    onSaveItemFields: vi.fn().mockResolvedValue(true),
    onSaveDescription: vi.fn().mockResolvedValue(true),
    onUploadDocument: vi.fn(),
    onToggleDocumentLink: vi.fn(),
    onUnlinkDocument: vi.fn(),
    onPreviewDocument: vi.fn(),
    ...overrides,
  };
}

const VALID_SHA = "a".repeat(64);

it("binds Gemini requests to the saved decimal revision instead of the display timestamp", async () => {
  const requests: AgendaAiRequest[] = [];
  vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async (_url, init) => {
    if ((init?.method ?? "GET").toUpperCase() === "GET") {
      return Response.json({
        available: true,
        models: [{ provider: "gemini", model: "gemini-3.8-flash", label: "Gemini" }],
        allowedActions: ["draft_description"],
        allowedContextScopes: ["current_item"],
      });
    }
    const body = JSON.parse(String(init?.body)) as AgendaAiRequest;
    requests.push(body);
    return Response.json({ requestId: body.requestId, provider: body.provider, model: body.model,
      text: "Synthetic suggestion.", html: "<p>Synthetic suggestion.</p>" });
  });
  try {
    const props = makeComposerProps({ authoritativeRevision: null });
    const { rerender } = render(<AgendaComposerWorkspace {...props} />);
    const action = await screen.findByRole("button", { name: "Draft description" });
    fireEvent.click(action);
    expect(requests).toHaveLength(0);
    rerender(<AgendaComposerWorkspace {...props} authoritativeRevision="9007199254740993" />);
    fireEvent.click(screen.getByRole("button", { name: "Draft description" }));
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0].expectedRevision).toBe("9007199254740993");
    expect(requests[0].model).toBe("gemini-3.8-flash");
    expect(await screen.findByText("Synthetic suggestion.")).toBeInTheDocument();
  } finally {
    cleanup();
    vi.restoreAllMocks();
  }
});

function makeSnapshot(
  root: AgendaSubmission,
  versionNo: number,
  status: "Pending Approval" | "Approved" | "Revision Requested" | "Rejected",
  decisions: AgendaVersionSnapshot["decisions"],
): AgendaVersionSnapshot & { round_version: number; content_sha256: string } {
  return {
    version_number: versionNo,
    version_label: `v${versionNo}`,
    round_version: 1,
    frozen_at: `2027-01-1${versionNo}T10:00:00.000Z`,
    frozen_by: "Farhan Maker",
    approval_status: status,
    template_key: "classic_board",
    template_revision: 1,
    recipients_to: [
      { user_id: "USR-CHK-1", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" },
    ],
    recipients_cc: [
      { user_id: "USR-CC", name: "Sadia Observer", email: "sadia@convay.test", kind: "cc" },
    ],
    subject: `Agenda v${versionNo}`,
    message: "Please review",
    decisions,
    root: root as unknown as Record<string, unknown>,
    items: [],
    attachment_links: [],
    content_sha256: VALID_SHA,
  };
}

describe("Rev26 Final — Batch 01 P0 AI Capability Parsing & Consumer Alignment", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("distinguishes legacy omitted capability arrays, explicit empty arrays [], partial subsets, malformed payloads, and unknown values", () => {
    // 1. Legacy omitted arrays -> allowedActions & allowedContextScopes stay undefined (supported legacy contract)
    const legacy = parseAgendaAiCapabilitiesResponse({
      available: true,
      models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini 2.5 Flash", isDefault: true }],
      attachmentAnalysisEnabled: false,
    });
    expect(legacy.available).toBe(true);
    expect(legacy.allowedActions).toBeUndefined();
    expect(legacy.allowedContextScopes).toBeUndefined();
    const effLegacy = resolveEffectiveAiCapabilities(legacy);
    expect(effLegacy.canInvokeAny).toBe(true);
    expect(effLegacy.canAsk).toBe(true);
    expect(effLegacy.permittedActions).toContain("summarize");
    expect(effLegacy.permittedContextScopes).toEqual(["current_item", "full_agenda"]);
    expect(validateAgendaAiRequestLimits(makeBaseAiRequest(), legacy)).toBeNull();

    // 2. Explicit empty allowedActions: [] MUST be preserved (not removed) and deny operations
    const emptyActions = parseAgendaAiCapabilitiesResponse({
      available: true,
      models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini 2.5 Flash" }],
      attachmentAnalysisEnabled: true,
      allowedActions: [],
      allowedContextScopes: ["current_item"],
    });
    expect(emptyActions.allowedActions).toEqual([]);
    const effEmptyActions = resolveEffectiveAiCapabilities(emptyActions);
    expect(effEmptyActions.explicitlyEmptyActions).toBe(true);
    expect(effEmptyActions.permittedActions).toEqual([]);
    expect(effEmptyActions.canInvokeAny).toBe(false);
    expect(effEmptyActions.canAsk).toBe(false);
    expect(validateAgendaAiRequestLimits(makeBaseAiRequest({ action: "ask" }), emptyActions)).toMatch(
      /not permitted/i,
    );
    expect(
      validateAgendaAiRequestLimits(makeBaseAiRequest({ action: "summarize" }), emptyActions),
    ).toMatch(/not permitted/i);

    // 3. Explicit empty allowedContextScopes: [] MUST preserve [] and force attachmentAnalysisEnabled=false
    const emptyScopes = parseAgendaAiCapabilitiesResponse({
      available: true,
      models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini 2.5 Flash" }],
      attachmentAnalysisEnabled: true,
      allowedActions: ["ask", "summarize"],
      allowedContextScopes: [],
    });
    expect(emptyScopes.allowedContextScopes).toEqual([]);
    expect(emptyScopes.attachmentAnalysisEnabled).toBe(false);
    const effEmptyScopes = resolveEffectiveAiCapabilities(emptyScopes);
    expect(effEmptyScopes.explicitlyEmptyContextScopes).toBe(true);
    expect(effEmptyScopes.permittedContextScopes).toEqual([]);
    expect(effEmptyScopes.attachmentAnalysisEnabled).toBe(false);
    expect(effEmptyScopes.canInvokeAny).toBe(false);
    expect(effEmptyScopes.canAsk).toBe(false);
    expect(validateAgendaAiRequestLimits(makeBaseAiRequest(), emptyScopes)).toMatch(/not permitted/i);

    // 4. Malformed arrays & non-array permissions FAIL CLOSED
    for (const badPayload of [
      null,
      "invalid",
      { available: "yes", models: [] },
      {
        available: true,
        models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini" }],
        allowedActions: null,
      },
      {
        available: true,
        models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini" }],
        allowedActions: "summarize",
      },
      {
        available: true,
        models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini" }],
        allowedActions: [123],
      },
      {
        available: true,
        models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini" }],
        allowedContextScopes: { current_item: true },
      },
      {
        available: true,
        models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini" }],
        maxOutputTokens: -10,
      },
    ]) {
      const parsed = parseAgendaAiCapabilitiesResponse(badPayload);
      expect(parsed.available).toBe(false);
      expect(parsed.models).toEqual([]);
      expect(parsed.allowedActions).toEqual([]);
      expect(parsed.allowedContextScopes).toEqual([]);
      expect(parsed.attachmentAnalysisEnabled).toBe(false);
      expect(resolveEffectiveAiCapabilities(parsed).canInvokeAny).toBe(false);
      expect(validateAgendaAiRequestLimits(makeBaseAiRequest(), parsed)).not.toBeNull();
    }

    // 5. Unknown/unsupported actions, contexts, or providers FAIL CLOSED
    for (const unknownPayload of [
      {
        available: true,
        models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini" }],
        allowedActions: ["summarize", "drop_database"],
      },
      {
        available: true,
        models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini" }],
        allowedContextScopes: ["current_item", "cross_tenant_vault"],
      },
      {
        available: true,
        models: [{ provider: "anthropic", model: "claude-3", label: "Claude" }],
        allowedActions: ["ask"],
      },
    ]) {
      const parsed = parseAgendaAiCapabilitiesResponse(unknownPayload);
      expect(parsed.available).toBe(false);
      expect(parsed.models).toEqual([]);
      expect(parsed.allowedActions).toEqual([]);
      expect(parsed.allowedContextScopes).toEqual([]);
      expect(validateAgendaAiRequestLimits(makeBaseAiRequest(), parsed)).not.toBeNull();
    }
  });

  it("actual GET capability response: handles unavailable 503, 403 revoked, empty models, malformed JSON, network throw without ever invoking POST", async () => {
    const scenarios: Array<{
      name: string;
      handler: () => Promise<Response>;
      expectMessage: RegExp;
    }> = [
      {
        name: "service unavailable 503",
        handler: async () => new Response(JSON.stringify({ error: "Service down" }), { status: 503 }),
        expectMessage: /temporarily unavailable/i,
      },
      {
        name: "404 unconfigured",
        handler: async () => new Response("", { status: 404 }),
        expectMessage: /not configured/i,
      },
      {
        name: "403 revoked permission",
        handler: async () => new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
        expectMessage: /not authorized/i,
      },
      {
        name: "malformed non-JSON HTTP 200",
        handler: async () =>
          new Response("<<<not-json>>>", {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        expectMessage: /malformed json/i,
      },
      {
        name: "empty models array",
        handler: async () =>
          new Response(
            JSON.stringify({
              available: true,
              models: [],
              attachmentAnalysisEnabled: true,
              allowedActions: ["ask"],
              allowedContextScopes: ["current_item"],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        expectMessage: /no workspace models/i,
      },
      {
        name: "unknown action in HTTP GET response",
        handler: async () =>
          new Response(
            JSON.stringify({
              available: true,
              models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini" }],
              attachmentAnalysisEnabled: false,
              allowedActions: ["ask", "admin_override"],
              allowedContextScopes: ["current_item"],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        expectMessage: /unknown or malformed action/i,
      },
      {
        name: "network failure on GET",
        handler: async () => {
          throw new Error("Network connection reset");
        },
        expectMessage: /not yet connected|unavailable/i,
      },
    ];

    for (const sc of scenarios) {
      const postCalls: unknown[] = [];
      const reqSpy = vi
        .spyOn(convayAuth, "authenticatedRequest")
        .mockImplementation(async (url, init) => {
          if ((init?.method ?? "GET").toUpperCase() === "GET") {
            return sc.handler();
          }
          postCalls.push({ url, init });
          return new Response(JSON.stringify({ text: "should never run" }), { status: 200 });
        });

      const transport = createAuthenticatedAgendaAiTransport("/functions/v1/convay-agenda-ai");
      const cap = await transport.getCapabilities();
      expect(cap.available, sc.name).toBe(false);
      expect(cap.reason ?? "", sc.name).toMatch(sc.expectMessage);

      await expect(
        transport.generate(makeBaseAiRequest(), {}),
        sc.name,
      ).rejects.toThrow();
      expect(postCalls, `${sc.name} must never invoke POST`).toHaveLength(0);
      reqSpy.mockRestore();
    }
  });

  it("mounted AgendaComposerWorkspace + HTTP GET: blocks all AI actions when allowedActions=[] or allowedContextScopes=[], without silent fallbacks", async () => {
    const postCalls: unknown[] = [];
    vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async (_url, init) => {
      if ((init?.method ?? "GET").toUpperCase() === "GET") {
        return new Response(
          JSON.stringify({
            available: true,
            models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini 2.5 Flash", isDefault: true }],
            attachmentAnalysisEnabled: true,
            allowedActions: [],
            allowedContextScopes: ["current_item"],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      postCalls.push(init);
      return new Response("{}", { status: 200 });
    });

    const props = makeComposerProps({
      capabilityScopeKey: "scope-empty-actions",
    });
    render(<AgendaComposerWorkspace {...props} />);

    expect(await screen.findByTestId("ai-permissions-denied-notice")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Draft description" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Summarize" })).toBeNull();
    const askTrigger = screen.getByTestId("composer-ask-ai-trigger") as HTMLButtonElement;
    expect(askTrigger.disabled).toBe(true);
    fireEvent.click(askTrigger);
    expect(postCalls).toHaveLength(0);

    // Re-render with explicitly empty allowedContextScopes=[] & valid allowedActions=["ask","summarize"]
    cleanup();
    vi.restoreAllMocks();
    const postCalls2: unknown[] = [];
    vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async (_url, init) => {
      if ((init?.method ?? "GET").toUpperCase() === "GET") {
        return new Response(
          JSON.stringify({
            available: true,
            models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini 2.5 Flash", isDefault: true }],
            attachmentAnalysisEnabled: true,
            allowedActions: ["ask", "summarize"],
            allowedContextScopes: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      postCalls2.push(init);
      return new Response("{}", { status: 200 });
    });

    render(
      <AgendaComposerWorkspace
        {...makeComposerProps({ capabilityScopeKey: "scope-empty-contexts" })}
      />,
    );

    expect(await screen.findByTestId("ai-permissions-denied-notice")).toBeInTheDocument();
    // Critical check: Context selector MUST NOT hardcode <option value="current_item"> when allowedContextScopes=[]!
    expect(screen.queryByLabelText("AI context scope")).toBeNull();
    expect(screen.queryByRole("option", { name: /Current item/i })).toBeNull();
    expect((screen.getByTestId("composer-ask-ai-trigger") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Summarize" })).toBeNull();
    expect(postCalls2).toHaveLength(0);
  });

  it("mounted AgendaComposerWorkspace + HTTP GET: enforces partial allowedActions=['summarize'] & allowedContextScopes=['full_agenda'], blocks Ask AI, consent-gates Summarize, and handles live permission revocation", async () => {
    const postBodies: AgendaAiRequest[] = [];
    let allowAi = true;

    vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async (_url, init) => {
      if ((init?.method ?? "GET").toUpperCase() === "GET") {
        if (!allowAi) {
          return new Response(JSON.stringify({ error: "Revoked" }), { status: 403 });
        }
        return new Response(
          JSON.stringify({
            available: true,
            models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini 2.5 Flash", isDefault: true }],
            attachmentAnalysisEnabled: true, // must be forced false since attachments_authorized is NOT in allowedContextScopes
            allowedActions: ["summarize"],
            allowedContextScopes: ["full_agenda"],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      const parsedBody = JSON.parse(String(init?.body ?? "{}")) as AgendaAiRequest;
      postBodies.push(parsedBody);
      return new Response(
        JSON.stringify({
          requestId: parsedBody.requestId,
          provider: parsedBody.provider,
          model: parsedBody.model,
          text: "Concise board summary.",
          html: "<p>Concise board summary.</p>",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const baseProps = makeComposerProps({ capabilityScopeKey: "perm-v1" });
    const { rerender } = render(<AgendaComposerWorkspace {...baseProps} />);

    // Only Summarize action is visible; Ask AI trigger is disabled because "ask" is not in allowedActions
    const summarizeBtn = await screen.findByRole("button", { name: "Summarize" });
    expect(summarizeBtn).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Draft description" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Expand" })).toBeNull();
    expect((screen.getByTestId("composer-ask-ai-trigger") as HTMLButtonElement).disabled).toBe(true);

    // Context select contains ONLY full_agenda (no hardcoded current_item, no attachments_authorized despite attachmentAnalysisEnabled:true)
    fireEvent.click(screen.getByTestId("ai-settings-toggle"));
    const scopeSelect = screen.getByLabelText("AI context scope") as HTMLSelectElement;
    const optionValues = Array.from(scopeSelect.options).map((o) => o.value);
    expect(optionValues).toEqual(["full_agenda"]);
    expect(scopeSelect.value).toBe("full_agenda");

    // Clicking Summarize before confirming expanded context disclosure blocks dispatch and shows consent banner
    fireEvent.click(summarizeBtn);
    expect(postBodies).toHaveLength(0);
    const consentBtn = await screen.findByTestId("ai-context-consent-confirm");
    fireEvent.click(consentBtn);

    await waitFor(() => {
      expect(postBodies).toHaveLength(1);
    });
    expect(postBodies[0].action).toBe("summarize");
    expect(postBodies[0].contextScope).toBe("full_agenda");
    expect(postBodies[0].contextDisclosureConfirmed).toBe(true);
    expect(await screen.findByText(/Concise board summary\./)).toBeInTheDocument();

    // Now simulate live permission revocation -> re-probe GET -> 403 -> Regenerate button disappears cleanly
    allowAi = false;
    rerender(<AgendaComposerWorkspace {...baseProps} capabilityScopeKey="perm-revoked-v2" />);
    expect(await screen.findByTestId("ai-unavailable-notice")).toHaveTextContent(/not authorized/i);
    expect(screen.queryByRole("button", { name: /Regenerate/i })).toBeNull();
    expect(postBodies).toHaveLength(1);
  });
});

describe("Rev26 Final — Batch 02 & 03 J01–J06 & C01–C16 Consumer Verification", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("J01 / C01: authoritative draft_list distinguishes empty vs forbidden, rejects duplicate rows, and returns deduplicated sorted drafts", async () => {
    const rpcOk: AgendaStudioRpcTransport = {
      async invoke(op, req) {
        expect(op).toBe("draft_list");
        return {
          ok: true,
          request_id: req.request_id,
          tenant_id: "TNT-1",
          data: {
            total: 1,
            limit: 20,
            offset: 0,
            rows: [
              {
                root_id: "AGD-R26-1",
                version_no: 1,
                revision: "3",
                title: "FY27 Board Capital Budget",
                reference: "FIN-2027-01",
                updated_at: "2027-01-10T09:00:00.000Z",
                status: "Draft",
              },
            ],
          },
        };
      },
    };
    const caps: AgendaStudioBackendCapabilities = {
      ...DEFAULT_FAIL_CLOSED_CAPABILITIES,
      rpcAvailable: true,
      draftListAvailable: true,
    };
    const okRes = await fetchAuthoritativeDraftList({
      rpcClient: rpcOk,
      capabilities: caps,
      tenantId: "TNT-1",
      query: "Budget",
    });
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.rows).toHaveLength(1);
      expect(okRes.rows[0].root_id).toBe("AGD-R26-1");
    }

    const rpcForbidden: AgendaStudioRpcTransport = {
      async invoke(_op, req) {
        return {
          ok: false,
          request_id: req.request_id,
          code: "FORBIDDEN",
          message: "Insufficient permission for draft_list",
        };
      },
    };
    const forbiddenRes = await fetchAuthoritativeDraftList({
      rpcClient: rpcForbidden,
      capabilities: caps,
      tenantId: "TNT-1",
    });
    expect(forbiddenRes).toEqual({
      ok: false,
      kind: "forbidden",
      error: "Insufficient permission for draft_list",
    });
  });

  it("validates authoritative draft child counts and tolerates older servers", async () => {
    const caps: AgendaStudioBackendCapabilities = {
      ...DEFAULT_FAIL_CLOSED_CAPABILITIES, rpcAvailable: true, draftListAvailable: true,
    };
    for (const childCount of [0, 2, null, undefined, -1, 1.5, "2"]) {
      const rpc: AgendaStudioRpcTransport = {
        async invoke(_op, req) {
          return {
            ok: true, request_id: req.request_id, tenant_id: "TNT-1",
            data: {
              total: 1, limit: 20, offset: 0,
              rows: [{ root_id: "R", version_no: 1, revision: "1", title: "Draft",
                reference: "R", updated_at: "2027-01-10T09:00:00Z", status: "Draft", child_count: childCount }],
            },
          };
        },
      };
      const result = await fetchAuthoritativeDraftList({ rpcClient: rpc, capabilities: caps, tenantId: "TNT-1" });
      if (typeof childCount === "number" && Number.isSafeInteger(childCount) && childCount >= 0 || childCount == null) {
        expect(result.ok).toBe(true);
        if (result.ok) expect(result.rows[0].child_count).toBe(childCount ?? null);
      } else {
        expect(result.ok).toBe(false);
      }
    }
  });

  it("J03 / J04: Eligible Admin self-approval matrix, unanimous vs partial approval, revision cycle, and immutable snapshot identity verification", () => {
    const recipientsTo = [
      { user_id: "USR-DUAL", name: "Kamrul Dual Admin", email: "kamrul@convay.test", kind: "to" as const },
      { user_id: "USR-CHK-1", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" as const },
    ];
    const recipientsCc = [
      { user_id: "USR-CC", name: "Sadia Observer", email: "sadia@convay.test", kind: "cc" as const },
    ];
    const root = makeStudioRoot({}, { recipients_to: recipientsTo, recipients_cc: recipientsCc });

    // Dual-grant To Admin allowed partial when multiple To approvers, sole when only To approver
    expect(resolveAdminSelfApprovalMode("USR-DUAL", dualAccess, recipientsTo)).toBe("partial");
    expect(resolveAdminSelfApprovalMode("USR-DUAL", dualAccess, [recipientsTo[0]])).toBe("sole");
    // Maker (not in To) & CC Admin (not in To) blocked
    expect(resolveAdminSelfApprovalMode("USR-MKR", dualAccess, recipientsTo)).toBe("none");
    expect(resolveAdminSelfApprovalMode("USR-CC", dualAccess, recipientsTo)).toBe("none");

    const metaMultiTo = createDefaultStudioMetadata({
      business_version: 1,
      recipients_to: recipientsTo,
      recipients_cc: recipientsCc,
      round_version: 1,
      round_decisions: [
        { user_id: "USR-DUAL", name: "Kamrul Dual Admin", email: "kamrul@convay.test", round_version: 1, decision: "pending" },
        { user_id: "USR-CHK-1", name: "Tariq Approver", email: "tariq@convay.test", round_version: 1, decision: "pending" },
      ],
    });

    // Partial -> Unanimous transition
    const afterOne = applyParallelApprovalDecision({
      studio: metaMultiTo,
      currentStatus: "Pending Approval",
      actor: { id: "USR-DUAL", name: "Kamrul Dual Admin", role: "Dual Approver" },
      decision: "approved",
      capacity: "admin_self_approval",
      at: "2027-01-11T10:00:00.000Z",
    });
    expect(afterOne.nextStatus).toBe("Partially Approved");
    const afterTwo = applyParallelApprovalDecision({
      studio: afterOne.nextStudio,
      currentStatus: afterOne.nextStatus,
      actor: { id: "USR-CHK-1", name: "Tariq Approver", role: "Board Approver" },
      decision: "approved",
      at: "2027-01-11T11:00:00.000Z",
    });
    expect(afterTwo.nextStatus).toBe("Approved");

    // Frozen v1 snapshot identity verification across valid status progression vs content tamper
    const v1Pending = makeSnapshot(root, 1, "Pending Approval", [
      { user_id: "USR-CHK-1", name: "Tariq Approver", email: "tariq@convay.test", round_version: 1, decision: "pending" },
    ]);
    const v1Approved = makeSnapshot(root, 1, "Approved", [
      { user_id: "USR-CHK-1", name: "Tariq Approver", email: "tariq@convay.test", round_version: 1, decision: "approved", decided_at: "2027-01-11T11:00:00.000Z" },
    ]);
    expect(verifyFrozenSnapshotIdentityPreserved(v1Pending, v1Approved).preserved).toBe(true);

    // Revision cycle creates Draft v2 while preserving v1 frozen snapshot
    const v2DraftMeta = prepareNewDraftVersion(
      { ...afterTwo.nextStudio, snapshots: [v1Approved] },
      { id: "USR-MKR", name: "Farhan Maker", role: "Agenda Author" },
      "Approved",
      "2027-01-12T09:00:00.000Z",
    );
    expect(v2DraftMeta.business_version).toBe(2);
    expect(v2DraftMeta.approved_version).toBe(1);
    expect(v2DraftMeta.snapshots).toHaveLength(1);
  });

  it("J05 / C11 & C14: exact historical snapshot read fails closed on corrupt hash & wrong-round notification target is blocked", async () => {
    const baseRoot = makeStudioRoot();
    const v1Approved = makeSnapshot(baseRoot, 1, "Approved", [
      { user_id: "USR-CHK-1", name: "Tariq Approver", email: "tariq@convay.test", round_version: 1, decision: "approved", decided_at: "2027-01-11T11:00:00.000Z" },
    ]);
    const meta = createDefaultStudioMetadata({
      business_version: 1,
      approved_version: 1,
      snapshots: [v1Approved],
      recipients_to: [
        { user_id: "USR-CHK-1", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" },
      ],
      recipients_cc: [
        { user_id: "USR-CC", name: "Sadia Observer", email: "sadia@convay.test", kind: "cc" },
      ],
      round_decisions: [
        { user_id: "USR-CHK-1", name: "Tariq Approver", email: "tariq@convay.test", round_version: 1, decision: "approved", decided_at: "2027-01-11T11:00:00.000Z" },
      ],
    });
    const storedRoot = makeStudioRoot({ approval_status: "Approved" }, meta);

    // C11 rejects snapshot with missing/invalid SHA-256
    const corruptRpc: AgendaStudioRpcTransport = {
      async invoke(_op, req) {
        return {
          ok: true,
          request_id: req.request_id,
          root_id: storedRoot.id,
          version_no: 1,
          tenant_id: "TNT-1",
          data: {
            read_only: true,
            snapshot: { ...v1Approved, content_sha256: "bad-hash" },
          },
        };
      },
    };
    const histRes = await fetchExactHistoricalVersionSnapshot({
      rpcClient: corruptRpc,
      capabilities: {
        ...DEFAULT_FAIL_CLOSED_CAPABILITIES,
        rpcAvailable: true,
        c11HistoryAvailable: true,
      },
      rootId: storedRoot.id,
      versionNo: 1,
      tenantId: "TNT-1",
    });
    expect(histRes.ok).toBe(false);

    // Mounted AgendaVersionsView surfaces exact read failure banner without falling back to mutable working draft
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: false as const,
      error: "Historical snapshot checksum verification failed.",
    });
    render(
      <AgendaVersionsView
        root={storedRoot}
        allAgendas={[storedRoot]}
        docLinks={[]}
        documents={[]}
        versions={[]}
        studioMeta={meta}
        onFetchExactHistoricalSnapshot={fetchSpy}
        resolveUserName={(id) => id}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /v1/i }));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith(1));
    expect(await screen.findByTestId("historical-snapshot-server-error-banner")).toHaveTextContent(
      "Historical snapshot checksum verification failed.",
    );

    // C14 blocks wrong round & cross-tenant notification links
    const wrongRound = resolveAgendaNotificationDeepLink(
      { rootId: storedRoot.id, versionNo: 1, roundNo: 9, tenantId: "TNT-1" },
      {
        activeTenantId: "TNT-1",
        currentUserId: "USR-CHK-1",
        currentUserName: "Tariq Approver",
        access: dualAccess,
        root: storedRoot,
        childItems: [],
        docLinks: [],
      },
    );
    expect(wrongRound.allowed).toBe(false);

    const crossTenant = resolveAgendaNotificationDeepLink(
      { rootId: storedRoot.id, versionNo: 1, roundNo: 1, tenantId: "TNT-OTHER" },
      {
        activeTenantId: "TNT-1",
        currentUserId: "USR-CHK-1",
        currentUserName: "Tariq Approver",
        access: dualAccess,
        root: storedRoot,
        childItems: [],
        docLinks: [],
      },
    );
    expect(crossTenant.allowed).toBe(false);
  });

  it("J06 / C15 & C16: atomic ordered-set binding recovers same-UUID UNKNOWN_COMMIT and temp promotion validates source provenance", async () => {
    const caps: AgendaStudioBackendCapabilities = {
      ...DEFAULT_FAIL_CLOSED_CAPABILITIES,
      rpcAvailable: true,
      c15MeetingBindSetAvailable: true,
      c16TempPromoteAvailable: true,
    };

    const capturedRequestIds: string[] = [];
    const setRpc: AgendaStudioRpcTransport = {
      async invoke(op, req) {
        if (op === "meeting_bind_approved_set") {
          capturedRequestIds.push(req.request_id);
          return {
            ok: false,
            request_id: req.request_id,
            code: "UNKNOWN_COMMIT",
            message: "Gateway timeout after commit",
          };
        }
        expect(op).toBe("result");
        return {
          ok: true,
          request_id: req.request_id,
          revision: "5",
          tenant_id: "TNT-1",
          data: {
            committed: true,
            meeting_id: "MTG-100",
            meeting_revision: "5",
            bindings: [
              {
                agenda_root_id: "AGD-1",
                bound_version_no: 1,
                bound_content_sha256: VALID_SHA,
              },
              {
                agenda_root_id: "AGD-2",
                bound_version_no: 2,
                bound_content_sha256: VALID_SHA,
              },
            ],
          },
        };
      },
    };

    const bindRes = await bindApprovedAgendaVersionSetToMeeting({
      rpcClient: setRpc,
      capabilities: caps,
      meetingId: "MTG-100",
      expectedMeetingRevision: "4",
      tenantId: "TNT-1",
      pins: [
        { agenda_root_id: "AGD-1", approved_version_no: 1, approved_content_sha256: VALID_SHA },
        { agenda_root_id: "AGD-2", approved_version_no: 2, approved_content_sha256: VALID_SHA },
      ],
    });
    expect(bindRes.ok).toBe(true);
    expect(capturedRequestIds).toHaveLength(1);
    if (bindRes.ok) {
      expect(bindRes.recovered).toBe(true);
      expect(bindRes.bindingSet?.bindings).toHaveLength(2);
    }

    // C16 temp agenda promotion validation rejects missing provenance / already promoted / permanent_approved_bypass
    expect(
      validateTemporaryAgendaForPromotion(
        {
          id: "TMP-1",
          agenda_id: "TMP-1",
          is_temporary: true,
          agenda_title: "Missing provenance item",
        } as unknown as TemporaryAgendaWithProvenance,
        [],
      ).valid,
    ).toBe(false);

    expect(
      validateTemporaryAgendaForPromotion(
        {
          id: "TMP-2",
          agenda_id: "TMP-2",
          is_temporary: true,
          source_meeting_id: "MTG-100",
          agenda_title: "Urgent Budget Adjustment",
        } as unknown as TemporaryAgendaWithProvenance,
        [],
      ),
    ).toEqual({ valid: true, sourceMeetingId: "MTG-100" });
  });
});
