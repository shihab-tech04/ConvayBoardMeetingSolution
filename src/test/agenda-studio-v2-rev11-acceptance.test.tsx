import React from "react";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, renderHook, act } from "@testing-library/react";
import type {
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
} from "../app/data/boardMeetingData";
import type { BmsUser } from "../app/data/bmsUsers";
import type { AccessSnapshot } from "../app/services/supabase/convayAccess";
import { convayAuth } from "../app/services/supabase/convayAuth";
import {
  computeCanonicalContentSha256,
  createAgendaStudioRpcClient,
  isAuthoritativeDefinitiveNoncommit,
  validateCommittedEvidenceConsistency,
  createStudioRequestId,
  DEFAULT_FAIL_CLOSED_CAPABILITIES,
  type AgendaStudioBackendCapabilities,
  type AgendaStudioRpcTransport,
} from "../app/components/agenda/studio/agendaStudioApi";
import { isStudioManagedAgendaTree } from "../app/components/agenda/studio/agendaValidationAndReadiness";
import {
  AGENDA_AI_MAX_CONTEXT_CHARS,
  AGENDA_AI_MAX_INSTRUCTION_CHARS,
  AGENDA_AI_MAX_OUTPUT_TOKENS,
  AgendaAiRateLimiter,
  AgendaAiTransportError,
  createAuthenticatedAgendaAiTransport,
  validateAgendaAiRequestLimits,
  type AgendaAiCapabilityStatus,
  type AgendaAiRequest,
  type AgendaAiTransport,
} from "../app/components/agenda/studio/agendaAiAdapter";
import {
  ScopedComposerStateManager,
  isSuggestionContextCurrent,
} from "../app/components/agenda/studio/agendaComposerStore";
import { AgendaComposerWorkspace } from "../app/components/agenda/studio/AgendaComposerWorkspace";
import { AgendaReviewWorkspace } from "../app/components/agenda/studio/AgendaReviewWorkspace";
import { AgendaVersionsView } from "../app/components/agenda/studio/AgendaVersionsAndTimeline";
import { useAgendaStudioController } from "../app/components/agenda/studio/useAgendaStudioController";
import {
  createDefaultStudioMetadata,
  readAgendaStudioMetadata,
  type AgendaExtendedSubmission,
  type AgendaStudioMetadata,
  type AgendaVersionSnapshot,
} from "../app/components/agenda/studio/agendaStudioTypes";
import {
  bindApprovedAgendaVersionToMeeting,
  diffAgendaVersionsByStableId,
  fetchExactHistoricalVersionSnapshot,
  promoteTemporaryAgendaToStudio,
  resolveAgendaNotificationDeepLink,
  selectBindableApprovedAgendaVersion,
  validateHistoricalSnapshotIntegrity,
  validateTemporaryAgendaForPromotion,
  type TemporaryAgendaWithProvenance,
} from "../app/components/agenda/studio/agendaLifecycleIntegration";

// ── Shared Fixtures ──────────────────────────────────────────────────────────

const users: BmsUser[] = [
  {
    id: "USR-MKR",
    name: "Farhan Maker",
    email: "farhan@convay.test",
    designation: "Company Secretary",
    role: "Agenda Author",
    account_status: "active",
    role_ids: ["ROLE-MKR"],
    tenant_id: "T-1",
  } as BmsUser,
  {
    id: "USR-CHK-1",
    name: "Tariq Approver",
    email: "tariq@convay.test",
    designation: "Board Chair",
    role: "Agenda Approver",
    account_status: "active",
    role_ids: ["ROLE-CHK"],
    tenant_id: "T-1",
  } as BmsUser,
  {
    id: "USR-CHK-2",
    name: "Nadia Director",
    email: "nadia@convay.test",
    designation: "Independent Director",
    role: "Agenda Approver",
    account_status: "active",
    role_ids: ["ROLE-CHK"],
    tenant_id: "T-1",
  } as BmsUser,
  {
    id: "USR-CC",
    name: "Rashed Observer",
    email: "rashed@convay.test",
    designation: "Legal Counsel",
    role: "Observer",
    account_status: "active",
    role_ids: ["ROLE-VIEW"],
    tenant_id: "T-1",
  } as BmsUser,
  {
    id: "USR-DUAL",
    name: "Kamrul Dual Admin",
    email: "kamrul@convay.test",
    designation: "Admin",
    role: "Admin",
    account_status: "active",
    role_ids: ["ROLE-DUAL"],
    tenant_id: "T-1",
  } as BmsUser,
];

const roles = [
  { id: "ROLE-MKR", name: "Agenda Author", status: "Active" as const, permission_ids: ["agd_view", "agd_submit", "doc_view"] },
  { id: "ROLE-CHK", name: "Agenda Approver", status: "Active" as const, permission_ids: ["agd_view", "agd_review", "agd_approve", "doc_view"] },
  { id: "ROLE-VIEW", name: "Observer", status: "Active" as const, permission_ids: ["agd_view", "doc_view"] },
  { id: "ROLE-DUAL", name: "Dual Admin", status: "Active" as const, permission_ids: ["agd_view", "agd_submit", "agd_review", "agd_approve", "doc_view"] },
];

const dualAccess: AccessSnapshot = {
  loaded: true,
  error: null,
  is_super_admin: false,
  effective_permissions: ["agd_view", "agd_submit", "agd_review", "agd_approve", "doc_view"],
  user_role_ids: ["ROLE-DUAL"],
  roles,
  permissions: [],
  user_assignments: [],
};

const checkerAccess: AccessSnapshot = {
  loaded: true,
  error: null,
  is_super_admin: false,
  effective_permissions: ["agd_view", "agd_review", "agd_approve", "doc_view"],
  user_role_ids: ["ROLE-CHK"],
  roles,
  permissions: [],
  user_assignments: [],
};

const ccAccess: AccessSnapshot = {
  loaded: true,
  error: null,
  is_super_admin: false,
  effective_permissions: ["agd_view", "doc_view"],
  user_role_ids: ["ROLE-VIEW"],
  roles,
  permissions: [],
  user_assignments: [],
};

const sampleDocs: BoardDocument[] = [
  {
    id: "DOC-1",
    doc_id: "DOC-1",
    doc_name: "Quarterly Capital Deck.pdf",
    doc_type: "Board Paper",
    agenda_id: "",
    meeting_id: "",
    uploaded_by: "Farhan Maker",
    upload_date: "2026-06-01",
    file_size: "1.4 MB",
    file_name: "quarterly-capital-deck.pdf",
    mime_type: "application/pdf",
    version: "2",
    approval_status: "Approved",
    confidentiality: "Internal",
    tenant_id: "T-1",
  } as unknown as BoardDocument,
];

const sampleVersions: DocumentVersion[] = [
  {
    id: "VER-1",
    document_id: "DOC-1",
    version_number: "1",
    created_at: "2026-05-01T10:00:00Z",
    created_by: "Farhan Maker",
    file_name: "quarterly-capital-deck-v1.pdf",
    status: "Approved",
  } as unknown as DocumentVersion,
];

function makeStudioRoot(
  overrides: Partial<AgendaExtendedSubmission> = {},
  metaOverrides: Partial<AgendaStudioMetadata> = {},
): AgendaExtendedSubmission {
  const meta = createDefaultStudioMetadata({
    business_version: 1,
    round_version: 1,
    template_key: "classic_board",
    template_revision: 1,
    template_confirmed: true,
    template_confirmed_sha256: "abc123sha",
    recipients_to: [
      { user_id: "USR-CHK-1", name: "Tariq Approver", email: "tariq@convay.test", designation: "Board Chair" },
      { user_id: "USR-CHK-2", name: "Nadia Director", email: "nadia@convay.test", designation: "Independent Director" },
    ],
    recipients_cc: [
      { user_id: "USR-CC", name: "Rashed Observer", email: "rashed@convay.test", designation: "Legal Counsel" },
    ],
    subject: "Q4 Board Capital Plan",
    message: "Please review before Friday.",
    ...metaOverrides,
  });
  return {
    id: "AGD-100",
    agenda_id: "AGD-100",
    agenda_code: "AGD-100",
    agenda_reference: "AGD-100",
    agenda_title: "Q4 Board Capital Plan",
    committee: "Board of Directors",
    meeting_type: "Board Meeting",
    agenda_category: "Finance",
    submitting_division: "Treasury",
    meeting_id: "",
    submitted_by: "Farhan Maker",
    created_by: "USR-MKR",
    owner_user_id: "USR-MKR",
    presenter_user_id: "USR-MKR",
    submission_date: "2026-06-01",
    purpose: "For Decision",
    priority: "High",
    confidentiality: "Confidential",
    proposed_decision: "Approve FY27 capital reserve allocation.",
    financial_impact: "BDT 250M capex",
    description: "<p>Initial board proposal details for Q4 capital allocation.</p>",
    estimated_duration: "20 min",
    presenter: "Farhan Maker",
    approval_status: "Draft",
    tenant_id: "T-1",
    agenda_studio: meta,
    created_at: "2026-06-01T08:00:00Z",
    updated_at: "2026-06-01T08:30:00Z",
    ...overrides,
  } as unknown as AgendaExtendedSubmission;
}

function makeStudioChild(overrides: Partial<AgendaSubmission> = {}): AgendaSubmission {
  return {
    id: "AGD-101",
    agenda_id: "AGD-101",
    parent_agenda_id: "AGD-100",
    agenda_code: "AGD-100.1",
    agenda_title: "Treasury Liquidity Appendix",
    committee: "Board of Directors",
    meeting_type: "Board Meeting",
    agenda_category: "Finance",
    submitting_division: "Treasury",
    meeting_id: "",
    submitted_by: "Farhan Maker",
    owner_user_id: "USR-MKR",
    presenter_user_id: "USR-MKR",
    submission_date: "2026-06-01",
    purpose: "For Information",
    priority: "Medium",
    confidentiality: "Confidential",
    description: "<p>Liquidity coverage ratio remains above 135%.</p>",
    estimated_duration: "10",
    presenter: "Farhan Maker",
    approval_status: "Draft",
    display_order: 1,
    sort_order: 1,
    tenant_id: "T-1",
    ...overrides,
  } as unknown as AgendaSubmission;
}

function makeFrozenSnapshot(
  root: AgendaSubmission,
  children: AgendaSubmission[],
  versionNo = 1,
  status = "Approved",
  contentSha256 = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
): AgendaVersionSnapshot {
  return {
    version_number: versionNo,
    frozen_at: "2026-06-02T10:00:00Z",
    frozen_by: "Farhan Maker",
    approval_status: status,
    template_key: "classic_board",
    template_revision: 1,
    recipients_to: [
      { user_id: "USR-CHK-1", name: "Tariq Approver", email: "tariq@convay.test" },
      { user_id: "USR-CHK-2", name: "Nadia Director", email: "nadia@convay.test" },
    ],
    recipients_cc: [
      { user_id: "USR-CC", name: "Rashed Observer", email: "rashed@convay.test" },
    ],
    subject: "Q4 Board Capital Plan",
    message: "Please review before Friday.",
    decisions: [
      {
        user_id: "USR-CHK-1",
        name: "Tariq Approver",
        decision:
          status === "Approved"
            ? "approved"
            : status === "Rejected"
              ? "rejected"
              : status === "Revision Requested"
                ? "revision_requested"
                : "pending",
        round_version: versionNo,
      },
      {
        user_id: "USR-CHK-2",
        name: "Nadia Director",
        decision: status === "Approved" ? "approved" : "pending",
        round_version: versionNo,
      },
    ],
    root: { ...root } as unknown as Record<string, unknown>,
    items: children.map((c) => ({ ...c } as unknown as Record<string, unknown>)),
    attachment_links: [],
    content_sha256: contentSha256,
  } as AgendaVersionSnapshot;
}

function makeFullPhase2And3Caps(
  overrides: Partial<AgendaStudioBackendCapabilities> = {},
): AgendaStudioBackendCapabilities {
  return {
    ...DEFAULT_FAIL_CLOSED_CAPABILITIES,
    probed: true,
    rpcAvailable: true,
    contractRevision: "v2",
    authoritativeWriteReadAvailable: true,
    scopedRecipientsAvailable: true,
    privateUploadStagingAvailable: true,
    templateHashConfirmationAvailable: true,
    c07SubmitAvailable: true,
    c08DecideAvailable: true,
    c09CommentsAvailable: true,
    c10VersionCreateAvailable: true,
    c10LifecycleAvailable: true,
    c11HistoryAvailable: true,
    c14NotificationsAvailable: true,
    c15MeetingBindAvailable: true,
    c16TempPromoteAvailable: true,
    studioRpcOperations: [
      "setup_create",
      "setup_update",
      "draft_read",
      "draft_save_batch",
      "item_mutate",
      "result",
      "recipients_search",
      "template_confirm",
      "send_submit",
      "self_approve",
      "review_decision",
      "comment_post",
      "comment_reply",
      "comments_read",
      "version_create",
      "version_reopen",
      "version_archive",
      "version_restore",
      "version_read_exact",
      "version_list",
      "version_compare",
      "notifications_resolve",
      "meeting_bind_approved",
      "temp_agenda_promote",
    ],
    ...overrides,
  };
}

// ── BATCH 1A & 1B: Phase 1 Closure Hardening ─────────────────────────────────

describe("Rev11 Batch 1A: Contradictory commit evidence fail-closed across direct & lookup branches", () => {
  let authReqSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    authReqSpy = vi.spyOn(convayAuth, "authenticatedRequest");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("validates contradictory data.committed in both directions via validateCommittedEvidenceConsistency", () => {
    expect(
      validateCommittedEvidenceConsistency({
        ok: true,
        statusNorm: "committed",
        dataObj: { committed: false },
      }),
    ).toMatch(/contradictory data\.committed/i);

    expect(
      validateCommittedEvidenceConsistency({
        ok: false,
        statusNorm: "rejected",
        dataObj: { committed: true },
      }),
    ).toMatch(/contradictory data\.committed/i);

    expect(
      validateCommittedEvidenceConsistency({
        ok: true,
        statusNorm: "committed",
        dataObj: { committed: true },
      }),
    ).toBeNull();
    expect(
      validateCommittedEvidenceConsistency({
        ok: false,
        statusNorm: "rejected",
        dataObj: { committed: false },
      }),
    ).toBeNull();
  });

  it("Probe A1: rejects ok:true + status:'committed' + data:{committed:false} as UNKNOWN_COMMIT in BOTH direct mutation and result lookup", async () => {
    const client = createAgendaStudioRpcClient();
    const reqId = createStudioRequestId();

    // Direct mutation branch
    authReqSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          request_id: reqId,
          operation: "draft_save_batch",
          root_id: "AGD-100",
          version_no: 1,
          revision: "11",
          status: "committed",
          data: { committed: false },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const directRes = await client.invoke("draft_save_batch", {
      request_id: reqId,
      root_id: "AGD-100",
      version_no: 1,
      expected_revision: "10",
      args: { items: [] },
    });
    expect(directRes.ok).toBe(false);
    if (!directRes.ok) {
      expect(directRes.code).toBe("UNKNOWN_COMMIT");
      expect(directRes.authoritative_noncommit).toBe(false);
      expect(directRes.retryable).toBe(false);
      expect(isAuthoritativeDefinitiveNoncommit(directRes, reqId)).toBe(false);
    }

    // Result lookup branch
    authReqSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          request_id: reqId,
          operation: "result",
          root_id: "AGD-100",
          version_no: 1,
          revision: "11",
          status: "committed",
          data: { committed: false },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const lookupRes = await client.lookupOperationResult(reqId, "AGD-100", undefined, "draft_save_batch", 1);
    expect(lookupRes.ok).toBe(false);
    if (!lookupRes.ok) {
      expect(lookupRes.code).toBe("UNKNOWN_COMMIT");
      expect(lookupRes.authoritative_noncommit).toBe(false);
      expect(lookupRes.retryable).toBe(false);
      expect(isAuthoritativeDefinitiveNoncommit(lookupRes, reqId, { isLookup: true })).toBe(false);
    }
  });

  it("Probe A2: rejects ok:false + status:'rejected' + code:'CONFLICT' + data:{committed:true} as UNKNOWN_COMMIT in BOTH direct mutation and result lookup", async () => {
    const client = createAgendaStudioRpcClient();
    const reqId = createStudioRequestId();

    // Direct mutation branch
    authReqSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: false,
          request_id: reqId,
          operation: "draft_save_batch",
          root_id: "AGD-100",
          version_no: 1,
          status: "rejected",
          code: "CONFLICT",
          message: "Version conflict",
          data: { committed: true },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const directRes = await client.invoke("draft_save_batch", {
      request_id: reqId,
      root_id: "AGD-100",
      version_no: 1,
      expected_revision: "10",
      args: { items: [] },
    });
    expect(directRes.ok).toBe(false);
    if (!directRes.ok) {
      expect(directRes.code).toBe("UNKNOWN_COMMIT");
      expect(directRes.authoritative_noncommit).toBe(false);
      expect(directRes.retryable).toBe(false);
      expect(isAuthoritativeDefinitiveNoncommit(directRes, reqId)).toBe(false);
    }

    // Result lookup branch
    authReqSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: false,
          request_id: reqId,
          operation: "result",
          root_id: "AGD-100",
          version_no: 1,
          status: "rejected",
          code: "CONFLICT",
          message: "Version conflict",
          data: { committed: true },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const lookupRes = await client.lookupOperationResult(reqId, "AGD-100", undefined, "draft_save_batch", 1);
    expect(lookupRes.ok).toBe(false);
    if (!lookupRes.ok) {
      expect(lookupRes.code).toBe("UNKNOWN_COMMIT");
      expect(lookupRes.authoritative_noncommit).toBe(false);
      expect(lookupRes.retryable).toBe(false);
      expect(isAuthoritativeDefinitiveNoncommit(lookupRes, reqId, { isLookup: true })).toBe(false);
    }
  });

  it("preserves valid status:null + data:{committed:true} result lookup contract", async () => {
    const client = createAgendaStudioRpcClient();
    const reqId = createStudioRequestId();

    authReqSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          request_id: reqId,
          operation: "result",
          root_id: "AGD-100",
          version_no: 1,
          revision: "11",
          status: null,
          data: { committed: true, operation: "draft_save_batch" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const lookupRes = await client.lookupOperationResult(reqId, "AGD-100", undefined, "draft_save_batch", 1);
    expect(lookupRes.ok).toBe(true);
    if (lookupRes.ok) {
      expect(lookupRes.revision).toBe("11");
      expect((lookupRes.data as { committed?: boolean }).committed).toBe(true);
    }
  });
});

describe("Rev11 Batch 1B: isStudioManagedAgendaTree fails closed on partial/unresolved ancestor chains", () => {
  it("fails closed (returns true) when a non-temporary child references a missing parent in a partial readback", () => {
    const orphanChild = {
      id: "CHILD-ORPHAN",
      parent_agenda_id: "ROOT-MISSING-FROM-READBACK",
      agenda_title: "Sub-item with unloaded parent",
      is_temporary: false,
    } as unknown as AgendaSubmission;

    expect(isStudioManagedAgendaTree(orphanChild, [orphanChild])).toBe(true);
  });

  it("fails closed (returns true) on cyclic parent chains", () => {
    const a = { id: "CYC-A", parent_agenda_id: "CYC-B", is_temporary: false } as unknown as AgendaSubmission;
    const b = { id: "CYC-B", parent_agenda_id: "CYC-A", is_temporary: false } as unknown as AgendaSubmission;
    expect(isStudioManagedAgendaTree(a, [a, b])).toBe(true);
  });

  it("preserves valid legacy non-Studio root/children and temporary items (returns false)", () => {
    const legacyRoot = {
      id: "LEG-ROOT",
      agenda_title: "Legacy Board Agenda",
      is_temporary: false,
    } as unknown as AgendaSubmission;
    const legacyChild = {
      id: "LEG-CHILD",
      parent_agenda_id: "LEG-ROOT",
      agenda_title: "Legacy Child",
      is_temporary: false,
    } as unknown as AgendaSubmission;
    const tempItem = {
      id: "TEMP-1",
      parent_agenda_id: "MISSING-MEETING-PARENT",
      agenda_title: "Live Temporary Agenda",
      is_temporary: true,
    } as unknown as AgendaSubmission;

    expect(isStudioManagedAgendaTree(legacyRoot, [legacyRoot, legacyChild])).toBe(false);
    expect(isStudioManagedAgendaTree(legacyChild, [legacyRoot, legacyChild])).toBe(false);
    expect(isStudioManagedAgendaTree(tempItem, [tempItem])).toBe(false);
  });
});

// ── BATCH 2A: Actual AI Hardening (P2-A01..P2-A30) ──────────────────────────

describe("Rev11 Batch 2A: AI limits, rate limiter, strict SSE parser, and unified composer", () => {
  const baseAiReq = (overrides: Partial<AgendaAiRequest> = {}): AgendaAiRequest => ({
    requestId: createStudioRequestId(),
    agendaId: "AGD-100",
    versionNumber: 1,
    itemId: "AGD-100",
    action: "draft_description",
    message: "Draft a formal board summary.",
    contextScope: "current_item",
    provider: "gemini",
    model: "gemini-2.5-flash",
    maxOutputTokens: 1024,
    itemContext: {
      title: "Q4 Board Capital Plan",
      serial: "1",
      currentDescription: "Capital expenditure plan.",
    },
    ...overrides,
  });

  it("enforces §47/A10 Unicode instruction (8000), context (24000), maxOutputTokens (4096), and server-advertised policies", () => {
    const caps: AgendaAiCapabilityStatus = {
      available: true,
      models: [
        { provider: "gemini", model: "gemini-2.5-flash", label: "Gemini 2.5 Flash", isDefault: true },
        { provider: "openai", model: "gpt-4.1-mini", label: "OpenAI GPT-4.1 Mini" },
      ],
      attachmentAnalysisEnabled: false,
      allowedActions: ["draft_description", "formalize", "ask"],
      allowedContextScopes: ["current_item", "full_agenda"],
    };

    expect(validateAgendaAiRequestLimits(baseAiReq(), caps)).toBeNull();
    expect(
      validateAgendaAiRequestLimits(baseAiReq({ message: "a".repeat(AGENDA_AI_MAX_INSTRUCTION_CHARS + 1) }), caps),
    ).toMatch(/8,000/);
    expect(
      validateAgendaAiRequestLimits(
        baseAiReq({
          itemContext: {
            title: "Plan",
            serial: "1",
            currentDescription: "x".repeat(AGENDA_AI_MAX_CONTEXT_CHARS + 10),
          },
        }),
        caps,
      ),
    ).toMatch(/24,000/);
    expect(
      validateAgendaAiRequestLimits(baseAiReq({ maxOutputTokens: AGENDA_AI_MAX_OUTPUT_TOKENS + 1 }), caps),
    ).toMatch(/4096/);
    expect(validateAgendaAiRequestLimits(baseAiReq({ action: "translate_bn" }), caps)).toMatch(/not permitted/i);
    expect(
      validateAgendaAiRequestLimits(baseAiReq({ contextScope: "attachments_authorized" }), caps),
    ).toMatch(/not permitted|not enabled/i);
    expect(
      validateAgendaAiRequestLimits(
        baseAiReq({ contextScope: "full_agenda", contextDisclosureConfirmed: false }),
        caps,
      ),
    ).toMatch(/Confirm expanded context disclosure/i);
  });

  it("enforces 1 active generation per user and 10 requests/min rolling rate limit in-memory", () => {
    const limiter = new AgendaAiRateLimiter();
    const t0 = 1_700_000_000_000;
    const r1 = limiter.acquire("T-1::USR-MKR", "req-1", 10, t0);
    expect(r1.ok).toBe(true);

    const concurrent = limiter.acquire("T-1::USR-MKR", "req-2", 10, t0 + 100);
    expect(concurrent.ok).toBe(false);
    limiter.release("T-1::USR-MKR", "req-1");

    for (let i = 2; i <= 10; i++) {
      const ok = limiter.acquire("T-1::USR-MKR", `req-${i}`, 10, t0 + i * 1000);
      expect(ok.ok).toBe(true);
      limiter.release("T-1::USR-MKR", `req-${i}`);
    }
    const eleventh = limiter.acquire("T-1::USR-MKR", "req-11", 10, t0 + 20_000);
    expect(eleventh.ok).toBe(false);
    if (!eleventh.ok) {
      expect(eleventh.reason).toMatch(/rate limit/i);
    }

    const afterWindow = limiter.acquire("T-1::USR-MKR", "req-12", 10, t0 + 61_000);
    expect(afterWindow.ok).toBe(true);
  });

  it("strict SSE parser rejects truncated stream (missing [DONE]), malformed JSON, and mismatched requestId", async () => {
    const authReqSpy = vi.spyOn(convayAuth, "authenticatedRequest");
    const transport = createAuthenticatedAgendaAiTransport("/functions/v1/agenda-ai-assist");

    const makeSseResponse = (chunks: string[]) => {
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          for (const c of chunks) controller.enqueue(encoder.encode(c));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    };

    try {
      const req1 = baseAiReq();
      authReqSpy.mockResolvedValueOnce(
        makeSseResponse([`data: ${JSON.stringify({ requestId: req1.requestId, delta: "Partial output" })}\n\n`]),
      );
      await expect(transport.generate(req1, {})).rejects.toMatchObject({
        name: "AgendaAiTransportError",
        code: "NETWORK",
      });

      const req2 = baseAiReq();
      authReqSpy.mockResolvedValueOnce(makeSseResponse([`data: {not-valid-json\n\n`]));
      await expect(transport.generate(req2, {})).rejects.toMatchObject({
        name: "AgendaAiTransportError",
        code: "BAD_REQUEST",
      });

      const req3 = baseAiReq();
      authReqSpy.mockResolvedValueOnce(
        makeSseResponse([
          `data: ${JSON.stringify({ requestId: "00000000-0000-4000-8000-000000000099", delta: "Cross-stream leak" })}\n\n`,
          `data: [DONE]\n\n`,
        ]),
      );
      await expect(transport.generate(req3, {})).rejects.toMatchObject({
        name: "AgendaAiTransportError",
        code: "BAD_REQUEST",
      });

      const req4 = baseAiReq();
      authReqSpy.mockResolvedValueOnce(
        makeSseResponse([
          `data: ${JSON.stringify({ requestId: req4.requestId, deltaText: "Board approved " })}\n\n`,
          `data: ${JSON.stringify({ requestId: req4.requestId, deltaText: "the capital plan." })}\n\n`,
          `data: [DONE]\n\n`,
        ]),
      );
      const okRes = await transport.generate(req4, {});
      expect(okRes.text).toBe("Board approved the capital plan.");
      expect(okRes.requestId).toBe(req4.requestId);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("enforces expectedRevision + binding currency in isSuggestionContextCurrent", () => {
    const binding = {
      requestId: "req-1",
      itemId: "AGD-100",
      rootId: "AGD-100",
      versionNumber: 1,
      actorId: "USR-MKR",
      tenantId: "T-1",
      expectedRevision: "10",
      baselineHtml: "<p>Old</p>",
      createdAt: "2026-06-01T09:00:00Z",
    };
    expect(
      isSuggestionContextCurrent(binding, {
        itemId: "AGD-100",
        rootId: "AGD-100",
        versionNumber: 1,
        actorId: "USR-MKR",
        tenantId: "T-1",
        expectedRevision: "10",
      }),
    ).toBe(true);
    expect(
      isSuggestionContextCurrent(binding, {
        itemId: "AGD-100",
        rootId: "AGD-100",
        versionNumber: 1,
        actorId: "USR-MKR",
        tenantId: "T-1",
        expectedRevision: "11",
      }),
    ).toBe(false);
  });

  it("mounted AgendaComposerWorkspace: explicit expanded-context consent, drift-locked Apply until re-review, Stop/Cancel cleanup, zero localStorage leak, and no Write/Ask toggle", async () => {
    const storageBefore = window.localStorage.length;
    const root = makeStudioRoot({ confidentiality: "Internal" });
    const composerManager = new ScopedComposerStateManager();
    const onLiveDescriptionChange = vi.fn();
    let lastRequest: AgendaAiRequest | null = null;
    let resolveGenerate: ((val: { requestId: string; provider: "gemini"; model: string; text: string; html: string }) => void) | null = null;

    const mockTransport: AgendaAiTransport = {
      getCapabilities: vi.fn().mockResolvedValue({
        available: true,
        models: [
          { provider: "gemini", model: "gemini-2.5-flash", label: "Gemini 2.5 Flash", isDefault: true },
          { provider: "openai", model: "gpt-4.1-mini", label: "OpenAI GPT-4.1 Mini" },
        ],
        attachmentAnalysisEnabled: false,
        allowedActions: ["draft_description", "formalize", "ask"],
        allowedContextScopes: ["current_item", "full_agenda"],
      }),
      generate: vi.fn((req, opts) => {
        lastRequest = req;
        if (req.message.includes("STREAM_CANCEL_TEST")) {
          return new Promise((resolve, reject) => {
            resolveGenerate = resolve;
            opts.signal?.addEventListener("abort", () => {
              reject(new AgendaAiTransportError("ABORTED", "Stopped by user", false));
            });
          });
        }
        return Promise.resolve({
          requestId: req.requestId,
          provider: req.provider,
          model: req.model,
          text: "Formalized Q4 capital allocation proposal.",
          html: "<p>Formalized Q4 capital allocation proposal.</p>",
        });
      }),
    };

    const baseProps = {
      agendaId: "AGD-100",
      businessVersion: 1,
      selectedItem: root,
      authoritativeRevision: "2",
      selectedSerial: "1",
      isRootSelected: true,
      editable: true,
      locale: "en" as const,
      allOutlineText: "1. Q4 Board Capital Plan",
      activeUsers: users,
      governanceBodyOptions: ["Board of Directors"],
      docLinks: [],
      documents: sampleDocs,
      versions: sampleVersions,
      saving: false,
      docBusy: false,
      composerScope: { userId: "USR-MKR", tenantId: "T-1" },
      composerManager,
      aiTransport: mockTransport,
      onDirtyChange: vi.fn(),
      onLiveDescriptionChange,
      onSaveItemFields: vi.fn().mockResolvedValue(true),
      onSaveDescription: vi.fn().mockResolvedValue(true),
      onUploadDocument: vi.fn(),
      onToggleDocumentLink: vi.fn(),
      onUnlinkDocument: vi.fn(),
      onPreviewDocument: vi.fn(),
    };

    const { rerender } = render(<AgendaComposerWorkspace {...baseProps} />);

    // Single unified bottom composer; zero Write/Ask AI mode toggle tabs
    expect(screen.getByTestId("unified-bottom-composer")).toBeTruthy();
    expect(screen.queryByRole("tab", { name: /^Write$/i })).toBeNull();
    expect(screen.queryByRole("tab", { name: /^Ask AI$/i })).toBeNull();

    // Wait for AI capabilities to load, then open collapsible AI Settings panel
    await waitFor(() => {
      expect(screen.getByTestId("ai-settings-toggle")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("ai-settings-toggle"));
    expect(screen.getByLabelText("AI model")).toBeTruthy();

    // Server-advertised allowedActions filters out disallowed actions (e.g. Translate BN)
    expect(screen.queryByText(/Translate to Bangla/i)).toBeNull();

    // Switch scope to full_agenda -> must show explicit disclosure consent banner & block transmission until confirmed
    fireEvent.change(screen.getByLabelText("AI context scope"), { target: { value: "full_agenda" } });
    expect(screen.getByTestId("ai-context-consent-banner")).toBeTruthy();

    // Attempt quick action before confirming consent -> blocked cleanly!
    fireEvent.click(screen.getByRole("button", { name: "More AI actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Formalize/i }));
    expect(mockTransport.generate).not.toHaveBeenCalled();

    // Confirm expanded context disclosure -> pending Formalize resumes cleanly with contextDisclosureConfirmed: true
    fireEvent.click(screen.getByTestId("ai-context-consent-confirm"));
    await waitFor(() => {
      expect(mockTransport.generate).toHaveBeenCalledTimes(1);
    });
    expect(lastRequest?.contextDisclosureConfirmed).toBe(true);

    // Wait for suggestion apply button to appear
    const applyBtn = await screen.findByRole("button", { name: /^Apply$/i });
    expect((applyBtn as HTMLButtonElement).disabled).toBe(false);

    // Simulate baseline drift by updating the item's live description
    const driftedRoot = makeStudioRoot({
      confidentiality: "Internal",
      description: "<p>User manually edited paragraph after AI generation.</p>",
    });
    composerManager.setDraft(
      { agendaId: "AGD-100", versionNumber: 1, itemId: "AGD-100", mode: "write", userId: "USR-MKR", tenantId: "T-1" },
      "<p>User manually edited paragraph after AI generation.</p>",
    );
    rerender(<AgendaComposerWorkspace {...baseProps} selectedItem={driftedRoot} />);

    // Apply MUST now be disabled until deliberate re-review!
    await waitFor(() => {
      expect((screen.getByRole("button", { name: /^Apply$/i }) as HTMLButtonElement).disabled).toBe(true);
    });
    expect(screen.getByTestId("ai-drift-warning")).toBeTruthy();

    // Deliberate re-review unlocks Apply
    fireEvent.click(screen.getByTestId("ai-drift-acknowledge-btn"));
    expect((screen.getByRole("button", { name: /^Apply$/i }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /^Apply$/i }));
    await waitFor(() => {
      expect(onLiveDescriptionChange).toHaveBeenCalled();
    });

    // Stop/Cancel mid-stream via a hanging prompt leaves manual draft untouched and discards partial suggestion
    (mockTransport.generate as ReturnType<typeof vi.fn>).mockImplementationOnce((req, opts) => {
      lastRequest = req;
      return new Promise((resolve, reject) => {
        resolveGenerate = resolve;
        opts.signal?.addEventListener("abort", () => {
          reject(new AgendaAiTransportError("ABORTED", "Stopped by user", false));
        });
      });
    });
    fireEvent.change(screen.getByLabelText("AI context scope"), { target: { value: "current_item" } });
    fireEvent.click(screen.getByRole("button", { name: /Draft Description/i }));
    const stopBtn = await screen.findByRole("button", { name: /Stop/i });
    fireEvent.click(stopBtn);
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /Stop/i })).toBeNull();
    });
    expect(resolveGenerate).toBeTruthy();

    // Zero confidential AI prompt/content written to localStorage
    expect(window.localStorage.length).toBe(storageBefore);
  });
});

// ── BATCH 2B: Capability-Gated Approval, Comments, Version Create & Review UI ─

describe("Rev11 Batch 2B: Capability gating, coordinated C07/C08/C09/C10 flows, and Review Workspace", () => {
  it("probeCapabilities unlocks Phase 2/3 flags ONLY when phase2_workflow_enabled / phase3_lifecycle_enabled + full ops are declared", async () => {
    const authReqSpy = vi.spyOn(convayAuth, "authenticatedRequest");

    try {
      const client = createAgendaStudioRpcClient();

      // Without phase2_workflow_enabled:true, C07-C10 remain fail-closed false
      authReqSpy.mockImplementationOnce(async (_path, init) => {
        const parsed = JSON.parse(String((init as RequestInit)?.body ?? "{}"));
        return new Response(
          JSON.stringify({
            ok: true,
            request_id: parsed.p_request?.request_id,
            data: {
              contract_revision: "v2",
              operations: [
                "setup_create",
                "setup_update",
                "draft_read",
                "draft_save_batch",
                "item_mutate",
                "result",
                "send_submit",
                "review_decision",
                "comment_post",
                "version_create",
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      });
      const phase1Caps = await client.probeCapabilities("T1::U1", { forceRetry: true });
      expect(phase1Caps.authoritativeWriteReadAvailable).toBe(true);
      expect(phase1Caps.c07SubmitAvailable).toBe(false);
      expect(phase1Caps.c08DecideAvailable).toBe(false);
      expect(phase1Caps.c09CommentsAvailable).toBe(false);

      // With phase2_workflow_enabled:true + phase3_lifecycle_enabled:true + required ops -> unlocked
      authReqSpy.mockImplementationOnce(async (_path, init) => {
        const parsed = JSON.parse(String((init as RequestInit)?.body ?? "{}"));
        return new Response(
          JSON.stringify({
            ok: true,
            request_id: parsed.p_request?.request_id,
            data: {
              contract_revision: "v2",
              phase2_workflow_enabled: true,
              phase3_lifecycle_enabled: true,
              operations: [
                "setup_create",
                "setup_update",
                "recipients_search",
                "draft_read",
                "draft_save_batch",
                "item_mutate",
                "template_confirm",
                "result",
                "send_submit",
                "self_approve",
                "review_decision",
                "comment_post",
                "comment_reply",
                "comments_read",
                "version_create",
                "version_reopen",
                "version_archive",
                "version_restore",
                "version_read_exact",
                "version_list",
                "version_compare",
                "notifications_resolve",
                "meeting_bind_approved",
                "temp_agenda_promote",
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      });
      const fullCaps = await client.probeCapabilities("T1::U1", { forceRetry: true });
      expect(fullCaps.c07SubmitAvailable).toBe(true);
      expect(fullCaps.c08DecideAvailable).toBe(true);
      expect(fullCaps.c09CommentsAvailable).toBe(true);
      expect(fullCaps.c10VersionCreateAvailable).toBe(true);
      expect(fullCaps.c10LifecycleAvailable).toBe(true);
      expect(fullCaps.c11HistoryAvailable).toBe(true);
      expect(fullCaps.c14NotificationsAvailable).toBe(true);
      expect(fullCaps.c15MeetingBindAvailable).toBe(true);
      expect(fullCaps.c16TempPromoteAvailable).toBe(true);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("mounted useAgendaStudioController executes C07 submit, C08 decisions, C09 comments, C10 new version, and Batch 3 lifecycle strictly through coordinated Studio RPC (never applyAgendaBatch)", async () => {
    const legacyBatchSpy = vi.spyOn(convayAuth, "applyAgendaBatch");
    let serverRoot = makeStudioRoot();
    const serverChild = makeStudioChild();
    const initialSha = await computeCanonicalContentSha256({
      root: serverRoot,
      items: [serverChild],
      studioMeta: readAgendaStudioMetadata(serverRoot),
      docLinks: [],
    });
    serverRoot = {
      ...serverRoot,
      agenda_studio: createDefaultStudioMetadata({
        ...readAgendaStudioMetadata(serverRoot),
        template_confirmed: true,
        template_confirmed_sha256: initialSha,
      }),
    };
    let rev = 10;

    const invokedOps: string[] = [];
    const mockRpcClient: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn().mockResolvedValue(makeFullPhase2And3Caps()),
      lookupOperationResult: vi.fn().mockResolvedValue({
        ok: false,
        code: "UNKNOWN_COMMIT",
        message: "Not found",
        retryable: false,
      }),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn(async (op, req) => {
        invokedOps.push(op);
        if (op === "recipients_search") {
          const kind = (req.args as { kind?: string })?.kind;
          const eligible = kind === "to" ? users.filter((u) => u.role_ids?.includes("ROLE-CHK")) : users;
          return {
            ok: true, request_id: req.request_id, operation: op, revision: null,
            data: { recipients: eligible.map((u) => ({ user_id: u.id, name: u.name, role: u.role })), cursor: null },
          };
        }
        if (op === "draft_read") {
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: serverRoot.id,
            version_no: readAgendaStudioMetadata(serverRoot).business_version,
            revision: String(rev),
            data: {
              root: serverRoot,
              items: [serverRoot, serverChild],
              revisions: { [serverRoot.id]: String(rev), [serverChild.id]: String(rev) },
              links: [],
            },
          };
        }
        if (op === "send_submit") {
          rev += 1;
          const prevMeta = readAgendaStudioMetadata(serverRoot);
          const nextMeta = createDefaultStudioMetadata({
            ...prevMeta,
            round_decisions: [
              { user_id: "USR-CHK-1", name: "Tariq Approver", decision: "pending", round_version: 1 },
              { user_id: "USR-CHK-2", name: "Nadia Director", decision: "pending", round_version: 1 },
            ],
            snapshots: [makeFrozenSnapshot(serverRoot, [serverChild], 1, "Pending Approval", initialSha)],
          });
          serverRoot = {
            ...serverRoot,
            approval_status: "Pending Approval",
            agenda_studio: nextMeta,
          };
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: serverRoot.id,
            version_no: 1,
            revision: String(rev),
            status: "committed",
            data: { committed: true, approval_status: "Pending Approval", version_no: 1, round_version: 1 },
          };
        }
        if (op === "comment_post") {
          rev += 1;
          const prevMeta = readAgendaStudioMetadata(serverRoot);
          const args = req.args as { body?: string; item_id?: string | null };
          const nextMeta = createDefaultStudioMetadata({
            ...prevMeta,
            comments: [
              ...prevMeta.comments,
              {
                id: "CMT-1",
                author_id: "USR-CHK-1",
                author_name: "Tariq Approver",
                author_role: "Board Chair",
                body: args.body ?? "",
                created_at: "2026-06-02T11:00:00Z",
                version_number: 1,
                round_version: 1,
                item_id: args.item_id ?? null,
              },
            ],
          });
          serverRoot = { ...serverRoot, agenda_studio: nextMeta };
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: serverRoot.id,
            version_no: 1,
            revision: String(rev),
            status: "committed",
            data: { committed: true, comment_id: "CMT-1" },
          };
        }
        if (op === "review_decision") {
          rev += 1;
          const prevMeta = readAgendaStudioMetadata(serverRoot);
          const args = req.args as { decision?: "approved" | "rejected" | "revision_requested"; note?: string };
          const decision = args.decision ?? "approved";
          const nextStatus =
            decision === "approved"
              ? "Approved"
              : decision === "rejected"
                ? "Rejected"
                : "Revision Requested";
          const nextMeta = createDefaultStudioMetadata({
            ...prevMeta,
            approved_version: decision === "approved" ? 1 : null,
            round_decisions: prevMeta.round_decisions.map((d) =>
              d.user_id === "USR-CHK-1"
                ? { ...d, decision, note: args.note, decided_at: "2026-06-02T12:00:00Z" }
                : d,
            ),
            snapshots: [makeFrozenSnapshot(serverRoot, [serverChild], 1, nextStatus, initialSha)],
          });
          serverRoot = {
            ...serverRoot,
            approval_status: nextStatus,
            agenda_studio: nextMeta,
          };
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: serverRoot.id,
            version_no: 1,
            revision: String(rev),
            status: "committed",
            data: { committed: true, approval_status: nextStatus, decision },
          };
        }
        if (op === "version_create") {
          rev += 1;
          const prevMeta = readAgendaStudioMetadata(serverRoot);
          const nextMeta = createDefaultStudioMetadata({
            ...prevMeta,
            business_version: 2,
            round_version: 2,
            approved_version: 1,
            template_confirmed: false,
            template_confirmed_sha256: null,
          });
          serverRoot = {
            ...serverRoot,
            approval_status: "Draft",
            agenda_studio: nextMeta,
          };
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: serverRoot.id,
            version_no: 2,
            revision: String(rev),
            status: "committed",
            data: { committed: true, version_no: 2, approval_status: "Draft" },
          };
        }
        if (op === "version_archive" || op === "version_restore" || op === "version_reopen") {
          rev += 1;
          serverRoot = {
            ...serverRoot,
            approval_status: op === "version_archive" ? "Archived" : "Reopened",
            archived_at: op === "version_archive" ? "2026-06-05T10:00:00Z" : undefined,
          };
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: serverRoot.id,
            version_no: 2,
            revision: String(rev),
            status: "committed",
            data: { committed: true, approval_status: serverRoot.approval_status },
          };
        }
        return {
          ok: false,
          code: "UNAVAILABLE",
          message: `Unexpected op ${op}`,
          retryable: false,
        };
      }),
    };

    const refreshMock = vi.fn().mockResolvedValue(undefined);
    const { result, rerender } = renderHook(
      (props: { items: AgendaSubmission[]; userId: string; userName: string; access: AccessSnapshot }) =>
        useAgendaStudioController({
          registry: {
            items: props.items,
            loading: false,
            refresh: refreshMock,
            add: vi.fn(),
            update: vi.fn(),
            remove: vi.fn(),
            getRevision: () => rev,
            getRevisionDecimal: () => String(rev),
          } as never,
          linkReg: { items: [], refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() } as never,
          docReg: { items: sampleDocs, refresh: vi.fn() } as never,
          versionReg: { items: sampleVersions, refresh: vi.fn() } as never,
          activeUsers: users,
          governanceBodyOptions: ["Board of Directors"],
          access: props.access,
          currentUser: { id: props.userId, name: props.userName, designation: "Officer" },
          requireAgendaRevision: () => rev,
          hasPermission: () => true,
          studioRpcClientOverride: mockRpcClient as never,
        }),
      {
        initialProps: {
          items: [serverRoot, serverChild],
          userId: "USR-MKR",
          userName: "Farhan Maker",
          access: dualAccess,
        },
      },
    );

    await waitFor(() => {
      expect(result.current.backendCapabilities.c07SubmitAvailable).toBe(true);
    });

    act(() => {
      result.current.openBuilder("AGD-100");
    });

    // 1. C07 Submit for approval
    await act(async () => {
      await result.current.handleSendForApproval();
    });
    expect(result.current.actionError).toBeNull();
    expect(invokedOps).toContain("send_submit");
    expect(serverRoot.approval_status).toBe("Pending Approval");

    // Switch actor to Approver 1 with updated serverRoot
    rerender({
      items: [serverRoot, serverChild],
      userId: "USR-CHK-1",
      userName: "Tariq Approver",
      access: checkerAccess,
    });
    await waitFor(() => {
      expect(result.current.backendCapabilities.c09CommentsAvailable).toBe(true);
    });

    // 2. C09 Comment on active Pending Approval round
    let commentOk = false;
    await act(async () => {
      commentOk = await result.current.handlePostComment({
        body: "Please verify FX sensitivity on section 1.",
        itemId: "AGD-100",
      });
    });
    expect(commentOk).toBe(true);
    expect(invokedOps).toContain("comment_post");

    // 3. C08 Rejection requires non-empty reason (pre-dispatch guard)
    let emptyRejectOk = true;
    await act(async () => {
      emptyRejectOk = await result.current.handleReviewDecision("rejected", "", "");
    });
    expect(emptyRejectOk).toBe(false);

    // 4. C08 Approve -> server transitions to Approved
    let approveOk = false;
    await act(async () => {
      approveOk = await result.current.handleReviewDecision("approved", "Looks complete.");
    });
    expect(approveOk).toBe(true);
    expect(invokedOps).toContain("review_decision");
    expect(result.current.activeRoot?.approval_status).toBe("Approved");

    // Sync Approved state back as Maker
    rerender({
      items: [serverRoot, serverChild],
      userId: "USR-MKR",
      userName: "Farhan Maker",
      access: dualAccess,
    });
    await waitFor(() => {
      expect(result.current.backendCapabilities.c10VersionCreateAvailable).toBe(true);
    });

    // C09 Closed-round comment MUST be denied on Approved agenda
    let closedCommentOk = true;
    await act(async () => {
      closedCommentOk = await result.current.handlePostComment({ body: "Late comment" });
    });
    expect(closedCommentOk).toBe(false);

    // 5. C10 Create new version v2
    await act(async () => {
      await result.current.handleCreateNewVersion();
    });
    expect(invokedOps).toContain("version_create");
    expect(readAgendaStudioMetadata(serverRoot).business_version).toBe(2);

    // 6. Batch 3 C10 Soft archive & restore
    rerender({
      items: [serverRoot, serverChild],
      userId: "USR-MKR",
      userName: "Farhan Maker",
      access: dualAccess,
    });
    let archiveOk = false;
    await act(async () => {
      archiveOk = await result.current.handleArchiveAgenda("Archive completed test agenda");
    });
    expect(archiveOk).toBe(true);
    expect(invokedOps).toContain("version_archive");

    rerender({
      items: [serverRoot, serverChild],
      userId: "USR-MKR",
      userName: "Farhan Maker",
      access: dualAccess,
    });
    let restoreOk = false;
    await act(async () => {
      restoreOk = await result.current.handleRestoreAgenda();
    });
    expect(restoreOk).toBe(true);
    expect(invokedOps).toContain("version_restore");

    // CRITICAL: Zero legacy applyAgendaBatch calls on Studio-managed tree!
    expect(legacyBatchSpy).not.toHaveBeenCalled();
    legacyBatchSpy.mockRestore();
  });

  it("mounted AgendaReviewWorkspace renders document-first zoom/fit, section-anchored comment jump, CC read-only banner, and publication retry banner", () => {
    const baseRoot = makeStudioRoot({ approval_status: "Pending Approval" });
    const child = makeStudioChild();
    const meta = createDefaultStudioMetadata({
      ...readAgendaStudioMetadata(baseRoot),
      round_decisions: [
        { user_id: "USR-CHK-1", name: "Tariq Approver", decision: "pending", round_version: 1 },
        { user_id: "USR-CHK-2", name: "Nadia Director", decision: "pending", round_version: 1 },
      ],
      snapshots: [makeFrozenSnapshot(baseRoot, [child], 1, "Pending Approval")],
    });
    const root: AgendaExtendedSubmission = { ...baseRoot, agenda_studio: meta };
    const onRetryPublication = vi.fn();

    render(
      <AgendaReviewWorkspace
        root={root}
        childItems={[child]}
        allAgendas={[root, child]}
        studioMeta={meta}
        docLinks={[]}
        documents={sampleDocs}
        versions={sampleVersions}
        activeUsers={users}
        locale="en"
        currentUserId="USR-CC"
        currentUserName="Rashed Observer"
        access={ccAccess}
        busy={false}
        publicationStatus="failed"
        onRetryPublication={onRetryPublication}
        resolveUserName={(id) => users.find((u) => u.id === id)?.name ?? id}
        onBackToRegister={vi.fn()}
        onEditDraft={vi.fn()}
        onCreateNewVersion={vi.fn()}
        onApprove={vi.fn().mockResolvedValue(true)}
        onRequestRevision={vi.fn().mockResolvedValue(true)}
        onReject={vi.fn().mockResolvedValue(true)}
        onPostComment={vi.fn().mockResolvedValue(true)}
        onPreviewDocument={vi.fn()}
      />,
    );

    // CC read-only notice present and approval controls absent
    expect(screen.getByText(/Copied as CC/i)).toBeTruthy();
    expect(screen.queryByTestId("review-approval-controls")).toBeNull();

    // Publication failure banner & retry action
    expect(screen.getByTestId("review-publication-status-banner")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Retry Publication/i }));
    expect(onRetryPublication).toHaveBeenCalledTimes(1);

    // Document-first zoom toolbar with print:hidden chrome
    const docToolbar = screen.getByTestId("review-document-toolbar");
    expect(docToolbar.className).toContain("print:hidden");
    fireEvent.click(screen.getByRole("button", { name: "125%" }));
    expect(screen.getByTestId("review-document-zoom-frame")).toBeTruthy();

    // Section-anchored comment jump switches to comments tab & shows comment panel
    const sectionCommentBtns = screen.getAllByTestId("review-section-comment-btn");
    expect(sectionCommentBtns.length).toBeGreaterThan(0);
    fireEvent.click(sectionCommentBtns[0]);
    expect(screen.getByTestId("agenda-comments-panel")).toBeTruthy();
  });
});

// ── BATCH 3: Lifecycle, History Integrity, Deep Links, Meeting Binding & Temp Promotion ─

describe("Rev11 Batch 3: C11/C12 History Integrity, C14 Deep-Links, C15 Meeting Binding & C16 Temp Promotion", () => {
  it("C11/C12: fails closed on corrupt historical snapshot in validator, fetcher, and mounted AgendaVersionsView (never substitutes working draft)", async () => {
    const root = makeStudioRoot({ approval_status: "Approved" });
    const corruptSnap = {
      version_number: 1,
      frozen_at: "",
      frozen_by: "Farhan Maker",
      approval_status: "Approved",
      template_key: "corporate_executive",
      template_revision: 1,
      recipients_to: [],
      recipients_cc: [],
      subject: "Corrupt",
      message: "",
      decisions: [],
      root: null as unknown as Record<string, unknown>,
      items: [],
      attachment_links: [],
    } as AgendaVersionSnapshot;

    expect(validateHistoricalSnapshotIntegrity(corruptSnap, 1, "AGD-100").valid).toBe(false);

    const rpcClient: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn().mockResolvedValue(makeFullPhase2And3Caps()),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn().mockResolvedValue({
        ok: true,
        request_id: createStudioRequestId(),
        data: { snapshot: corruptSnap },
      }),
    };
    const fetchRes = await fetchExactHistoricalVersionSnapshot({
      rpcClient,
      capabilities: makeFullPhase2And3Caps(),
      rootId: "AGD-100",
      versionNo: 1,
    });
    expect(fetchRes.ok).toBe(false);
    if (!fetchRes.ok) {
      expect(fetchRes.code).toBe("INVALID_SNAPSHOT");
    }

    const metaWithCorruptSnap = createDefaultStudioMetadata({
      business_version: 2,
      snapshots: [corruptSnap],
    });
    render(
      <AgendaVersionsView
        root={root}
        allAgendas={[root]}
        docLinks={[]}
        documents={sampleDocs}
        versions={sampleVersions}
        studioMeta={metaWithCorruptSnap}
        resolveUserName={(id) => id}
      />,
    );
    expect(screen.getByTestId("historical-snapshot-corrupt-banner")).toBeTruthy();
  });

  it("C12: diffAgendaVersionsByStableId compares moved items by stable ID rather than positional index", () => {
    const root = makeStudioRoot();
    const itemA = makeStudioChild({ id: "ITEM-A", agenda_title: "Audit Review", display_order: 1 });
    const itemB = makeStudioChild({ id: "ITEM-B", agenda_title: "Budget Signoff", display_order: 2 });
    const snap1 = makeFrozenSnapshot(root, [itemA, itemB], 1, "Approved");
    const snap2 = makeFrozenSnapshot(
      root,
      [
        { ...itemB, display_order: 1 },
        { ...itemA, display_order: 2 },
      ],
      2,
      "Approved",
    );

    const diffs = diffAgendaVersionsByStableId(snap1, snap2, (id) => id);
    expect(diffs.some((d) => d.section === "order" && d.label.includes("Audit Review"))).toBe(true);
    expect(diffs.some((d) => d.section === "hierarchy")).toBe(false);
  });

  it("C14: resolveAgendaNotificationDeepLink enforces exact (rootId, versionNo, itemId) and blocks anonymous, cross-tenant, and non-maker unsent draft links", () => {
    const draftRoot = makeStudioRoot({ approval_status: "Draft" }, { snapshots: [] });
    const child = makeStudioChild();

    expect(
      resolveAgendaNotificationDeepLink(
        { rootId: "AGD-100", versionNo: 1 },
        {
          activeTenantId: "T-1",
          currentUserId: "",
          currentUserName: "",
          access: checkerAccess,
          root: draftRoot,
          childItems: [child],
          docLinks: [],
        },
      ).allowed,
    ).toBe(false);

    expect(
      resolveAgendaNotificationDeepLink(
        { rootId: "AGD-100", versionNo: 1, tenantId: "T-OTHER" },
        {
          activeTenantId: "T-1",
          currentUserId: "USR-MKR",
          currentUserName: "Farhan Maker",
          access: dualAccess,
          root: draftRoot,
          childItems: [child],
          docLinks: [],
        },
      ).allowed,
    ).toBe(false);

    expect(
      resolveAgendaNotificationDeepLink(
        { rootId: "AGD-100", versionNo: 1 },
        {
          activeTenantId: "T-1",
          currentUserId: "USR-CHK-1",
          currentUserName: "Tariq Approver",
          access: checkerAccess,
          root: draftRoot,
          childItems: [child],
          docLinks: [],
        },
      ).allowed,
    ).toBe(false);

    const submittedRoot = makeStudioRoot(
      { approval_status: "Pending Approval" },
      { snapshots: [makeFrozenSnapshot(draftRoot, [child], 1, "Pending Approval")] },
    );
    const resolved = resolveAgendaNotificationDeepLink(
      { rootId: "AGD-100", versionNo: 1, roundNo: 1, itemId: "AGD-101" },
      {
        activeTenantId: "T-1",
        currentUserId: "USR-CHK-1",
        currentUserName: "Tariq Approver",
        access: checkerAccess,
        root: submittedRoot,
        childItems: [child],
        docLinks: [],
      },
    );
    expect(resolved.allowed).toBe(true);
    expect(resolved.stage).toBe("review");
    expect(resolved.versionNo).toBe(1);
    expect(resolved.itemId).toBe("AGD-101");

    expect(
      resolveAgendaNotificationDeepLink(
        { rootId: "AGD-100", versionNo: 1, itemId: "NON-EXISTENT-ITEM" },
        {
          activeTenantId: "T-1",
          currentUserId: "USR-CHK-1",
          currentUserName: "Tariq Approver",
          access: checkerAccess,
          root: submittedRoot,
          childItems: [child],
          docLinks: [],
        },
      ).allowed,
    ).toBe(false);
  });

  it("C15: binds ONLY immutable approved version (rejects drafts/archived) and keeps approved v1 pinned even when maker opens working draft v2", async () => {
    const draftRoot = makeStudioRoot({ approval_status: "Draft" }, { approved_version: null, snapshots: [] });
    expect(selectBindableApprovedAgendaVersion(draftRoot).eligible).toBe(false);

    const archivedRoot = makeStudioRoot({ approval_status: "Archived", archived_at: "2026-06-05T00:00:00Z" });
    expect(selectBindableApprovedAgendaVersion(archivedRoot).eligible).toBe(false);

    const approvedSnapV1 = makeFrozenSnapshot(draftRoot, [makeStudioChild()], 1, "Approved");
    const rootWithNewWorkingDraft = makeStudioRoot(
      { approval_status: "Draft", agenda_title: "v2 Unapproved Working Title" },
      { business_version: 2, approved_version: 1, snapshots: [approvedSnapV1] },
    );

    const selection = selectBindableApprovedAgendaVersion(rootWithNewWorkingDraft);
    expect(selection.eligible).toBe(true);
    if (selection.eligible) {
      expect(selection.candidate.approvedVersionNo).toBe(1);
      expect(selection.candidate.title).toBe("Q4 Board Capital Plan");
    }

    const rpcClient: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn(),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn(async (_op, req) => ({
        ok: true,
        request_id: req.request_id,
        revision: "8",
        data: {
          meeting_id: "MTG-500",
          agenda_root_id: "AGD-100",
          bound_version_no: 1,
          bound_content_sha256: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
          meeting_revision: "8",
        },
      })),
    };
    const bindRes = await bindApprovedAgendaVersionToMeeting({
      rpcClient,
      capabilities: makeFullPhase2And3Caps(),
      root: rootWithNewWorkingDraft,
      meetingId: "MTG-500",
      expectedMeetingRevision: "7",
    });
    expect(bindRes.ok).toBe(true);
    expect(bindRes.binding?.boundVersionNo).toBe(1);
    expect(bindRes.binding?.meetingId).toBe("MTG-500");
  });

  it("C16: temporary live agenda promotion enforces provenance and blocks duplicate promotion", async () => {
    const tempItem: TemporaryAgendaWithProvenance = {
      id: "TEMP-LIVE-1",
      agenda_title: "Emergency Liquidity Facility",
      meeting_id: "MTG-900",
      source_meeting_id: "MTG-900",
      is_temporary: true,
      approval_status: "Draft",
    } as TemporaryAgendaWithProvenance;

    expect(validateTemporaryAgendaForPromotion(tempItem, [tempItem]).valid).toBe(true);

    const alreadyPromoted: TemporaryAgendaWithProvenance = {
      ...tempItem,
      promoted_agenda_id: "AGD-FORMAL-99",
    };
    expect(validateTemporaryAgendaForPromotion(alreadyPromoted, [alreadyPromoted]).valid).toBe(false);

    const rpcClient: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn(),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn(async (_op, req) => ({
        ok: true,
        request_id: req.request_id,
        revision: "2",
        data: {
          promoted_agenda_id: "AGD-FORMAL-99",
          source_temp_agenda_id: "TEMP-LIVE-1",
          source_meeting_id: "MTG-900",
          approval_status: "Draft",
          source_revision: "2",
        },
      })),
    };
    const promoRes = await promoteTemporaryAgendaToStudio({
      rpcClient,
      capabilities: makeFullPhase2And3Caps(),
      tempAgenda: tempItem,
      allAgendas: [tempItem],
      expectedRevision: "1",
    });
    expect(promoRes.ok).toBe(true);
    if (promoRes.ok) {
      expect(promoRes.promotedAgendaId).toBe("AGD-FORMAL-99");
      expect(promoRes.sourceTempAgendaId).toBe("TEMP-LIVE-1");
      expect(promoRes.sourceMeetingId).toBe("MTG-900");
    }
  });
});
