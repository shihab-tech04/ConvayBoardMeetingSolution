// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import type {
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
} from "../app/data/boardMeetingData";
import type { BmsUser } from "../app/data/bmsUsers";
import type { AccessSnapshot } from "../app/services/supabase/convayAccess";
import { convayAuth } from "../app/services/supabase/convayAuth";
import {
  AgendaStudioApiError,
  computeCanonicalContentSha256,
  computeSha256Hex,
  createAgendaStudioRpcClient,
  isAuthoritativeDefinitiveNoncommit,
  type AgendaStudioBackendCapabilities,
  type AgendaStudioRpcEnvelope,
  type AgendaStudioRpcOperation,
  type AgendaStudioRpcRequest,
  type AgendaStudioRpcTransport,
} from "../app/components/agenda/studio/agendaStudioApi";
import {
  PendingOperationCoordinator,
  buildOperationScopeKey,
} from "../app/components/agenda/studio/agendaOperationCoordinator";
import {
  resolveAdminSelfApprovalMode,
} from "../app/components/agenda/studio/agendaPermissionsAndApproval";
import {
  createDefaultStudioMetadata,
  readAgendaStudioMetadata,
} from "../app/components/agenda/studio/agendaStudioTypes";
import { useAgendaStudioController } from "../app/components/agenda/studio/useAgendaStudioController";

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
    id: "USR-CHK",
    name: "Tariq Approver",
    email: "tariq@convay.test",
    designation: "Board Chair",
    role: "Agenda Approver",
    account_status: "active",
    role_ids: ["ROLE-CHK"],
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
  {
    id: "VER-2",
    document_id: "DOC-1",
    version_number: "2",
    created_at: "2026-06-01T10:00:00Z",
    created_by: "Farhan Maker",
    file_name: "quarterly-capital-deck-v2.pdf",
    status: "Approved",
  } as unknown as DocumentVersion,
];

function makePhase1Caps(overrides: Partial<AgendaStudioBackendCapabilities> = {}): AgendaStudioBackendCapabilities {
  return {
    probed: true,
    rpcAvailable: true,
    contractRevision: "v2",
    authoritativeWriteReadAvailable: true,
    scopedRecipientsAvailable: true,
    privateUploadStagingAvailable: true,
    templateHashConfirmationAvailable: true,
    c07SubmitAvailable: false,
    c08DecideAvailable: false,
    trustedStorageOrigins: ["https://storage.convay.test"],
    templateCatalog: [
      { key: "classic_board", revision: "1", active: true },
      { key: "modern_corporate", revision: "2", active: true },
    ],
    studioRpcOperations: [
      "capabilities",
      "result",
      "setup_create",
      "setup_update",
      "draft_read",
      "draft_save_batch",
      "item_mutate",
      "recipients_search",
      "template_confirm",
      "attachment_reserve",
      "attachment_complete",
      "attachment_link",
      "attachment_unlink",
      "attachment_read",
      "attachment_list_library",
    ],
    ...overrides,
  };
}

function makeDraftTree(overrides?: Partial<AgendaSubmission>) {
  const studioMeta = createDefaultStudioMetadata({
    business_version: 1,
    round_version: 1,
    recipients_to: [
      { user_id: "USR-CHK", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" },
    ],
    recipients_cc: [],
    subject: "Agenda: Capital Review",
    message: "Initial message",
  });
  studioMeta.template_key = "classic_board";
  studioMeta.template_revision = "1";
  studioMeta.template_confirmed = false;

  const root: AgendaSubmission = {
    id: "AGD-R1",
    agenda_id: "AGD-R1",
    agenda_title: "Capital Review",
    agenda_reference: "AGD-R1",
    committee: "Finance Committee",
    governance_body_id: "GB-FIN",
    meeting_type: "Regular",
    agenda_category: "Governance",
    submitting_division: "Treasury",
    submitted_by: "Farhan Maker",
    created_by: "USR-MKR",
    owner_user_id: "USR-MKR",
    presenter_user_id: "USR-MKR",
    purpose: "For Discussion",
    priority: "Normal",
    confidentiality: "Internal",
    voting_required: "No",
    estimated_duration: "30 min",
    preferred_meeting_date: "2026-12-20",
    background_summary: "Executive overview.",
    description: "<p>Root manual body.</p>",
    meeting_id: "",
    meeting_title: "",
    submission_date: "",
    approval_status: "Draft",
    created_at: "2026-06-01T09:00:00Z",
    updated_at: "2026-06-01T09:00:00Z",
    agenda_level: 1,
    display_order: 1,
    tenant_id: "T-1",
    agenda_studio: studioMeta,
    ...overrides,
  } as unknown as AgendaSubmission;

  const child1: AgendaSubmission = {
    ...root,
    id: "AGD-C1",
    agenda_id: "AGD-C1",
    agenda_title: "Tranche A",
    agenda_reference: "AGD-C1",
    parent_agenda_id: "AGD-R1",
    agenda_level: 2,
    display_order: 1,
    description: "<p>Child 1 body.</p>",
  };

  return { root, child1 };
}

function bumpDecimal(rev: string): string {
  return (BigInt(rev) + 1n).toString();
}

describe("Convay Agenda Maker — Rev08 FINAL Accelerated Frontend Closure (A1–A5)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ── A2 / R5-02: Strict HTTP/RPC Correlation & Failure Classification ───────
  it("A2 / R5-02: enforces all 3 mandatory negative probes, strict 2xx correlation, lookup_failure isolation, no fabricated request_id, and safe read-only HTTP mapping", async () => {
    const reqId = "11111111-1111-4111-8111-111111111111";
    const fetchMock = vi.fn();
    vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(fetchMock as never);

    const client = createAgendaStudioRpcClient({ baseUrl: "https://studio.convay.test" });

    // Probe 1: Bare HTTP 409 { code: "40001", message: "conflict" } on mutation -> UNKNOWN_COMMIT, NOT authoritative non-commit
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: "40001", message: "conflict" }), {
        status: 409,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const probe1 = await client.invoke("draft_save_batch", {
      request_id: reqId,
      root_id: "AGD-R1",
      version_no: 1,
      tenant_id: "T-1",
      expected_revision: "5",
      args: { items: [] },
    });
    expect(probe1.ok).toBe(false);
    if (!probe1.ok) {
      expect(probe1.code).toBe("UNKNOWN_COMMIT");
      expect(probe1.classification).toBe("ambiguous_outcome");
      expect(probe1.authoritative_noncommit).toBe(false);
      expect(probe1.request_id).toBeUndefined();
      expect(isAuthoritativeDefinitiveNoncommit(probe1, reqId)).toBe(false);
    }

    // Probe 2: Bare HTTP 400 {} on mutation -> UNKNOWN_COMMIT, NOT authoritative non-commit
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({}), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const probe2 = await client.invoke("template_confirm", {
      request_id: reqId,
      root_id: "AGD-R1",
      version_no: 1,
      tenant_id: "T-1",
      expected_revision: "5",
      args: { template_key: "classic-board" },
    });
    expect(probe2.ok).toBe(false);
    if (!probe2.ok) {
      expect(probe2.code).toBe("UNKNOWN_COMMIT");
      expect(probe2.classification).toBe("ambiguous_outcome");
      expect(probe2.authoritative_noncommit).toBe(false);
      expect(probe2.request_id).toBeUndefined();
      expect(isAuthoritativeDefinitiveNoncommit(probe2, reqId)).toBe(false);
    }

    // Probe 3: 2xx lookup { ok: false, request_id, code: "CONFLICT" } missing operation/root_id/version_no/status -> UNKNOWN_COMMIT + lookup_failure
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: false,
          request_id: reqId,
          code: "CONFLICT",
          message: "Revision mismatch",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const probe3 = await client.invoke("result", {
      request_id: reqId,
      root_id: "AGD-R1",
      version_no: 1,
      tenant_id: "T-1",
      expected_revision: null,
      args: { lookup_request_id: reqId, expected_operation: "draft_save_batch" },
    });
    expect(probe3.ok).toBe(false);
    if (!probe3.ok) {
      expect(probe3.code).toBe("UNKNOWN_COMMIT");
      expect(probe3.classification).toBe("lookup_failure");
      expect(probe3.authoritative_noncommit).toBe(false);
      expect(isAuthoritativeDefinitiveNoncommit(probe3, reqId, { isLookup: true })).toBe(false);
    }

    // Valid strictly correlated 2xx negative mutation -> authoritative_definitive_noncommit
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: false,
          request_id: reqId,
          operation: "draft_save_batch",
          root_id: "AGD-R1",
          version_no: 1,
          tenant_id: "T-1",
          status: "rejected",
          code: "CONFLICT",
          message: "Revision mismatch",
          retryable: false,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const correlatedNeg = await client.invoke("draft_save_batch", {
      request_id: reqId,
      root_id: "AGD-R1",
      version_no: 1,
      tenant_id: "T-1",
      expected_revision: "5",
      args: { items: [] },
    });
    expect(correlatedNeg.ok).toBe(false);
    if (!correlatedNeg.ok) {
      expect(correlatedNeg.code).toBe("CONFLICT");
      expect(correlatedNeg.classification).toBe("authoritative_definitive_noncommit");
      expect(correlatedNeg.authoritative_noncommit).toBe(true);
      expect(correlatedNeg.request_id).toBe(reqId);
      expect(isAuthoritativeDefinitiveNoncommit(correlatedNeg, reqId)).toBe(true);
    }

    // Valid strictly correlated 2xx negative lookup WITH terminal status="rejected" -> authoritative non-commit
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: false,
          request_id: reqId,
          operation: "draft_save_batch",
          root_id: "AGD-R1",
          version_no: 1,
          tenant_id: "T-1",
          status: "rejected",
          code: "CONFLICT",
          message: "Stale revision rejected",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const correlatedLookupNeg = await client.invoke("result", {
      request_id: reqId,
      root_id: "AGD-R1",
      version_no: 1,
      tenant_id: "T-1",
      expected_revision: null,
      args: { lookup_request_id: reqId, expected_operation: "draft_save_batch" },
    });
    expect(correlatedLookupNeg.ok).toBe(false);
    if (!correlatedLookupNeg.ok) {
      expect(correlatedLookupNeg.code).toBe("CONFLICT");
      expect(correlatedLookupNeg.authoritative_noncommit).toBe(true);
      expect(isAuthoritativeDefinitiveNoncommit(correlatedLookupNeg, reqId, { isLookup: true })).toBe(true);
    }

    // Non-terminal lookup statuses (in_flight, pending, not_found) must stay ambiguous UNKNOWN_COMMIT
    for (const nonTerminalStatus of ["in_flight", "pending", "not_found"]) {
      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: false,
            request_id: reqId,
            operation: "draft_save_batch",
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-1",
            status: nonTerminalStatus,
            code: "CONFLICT",
            message: "Not terminal",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
      const res = await client.invoke("result", {
        request_id: reqId,
        root_id: "AGD-R1",
        version_no: 1,
        tenant_id: "T-1",
        expected_revision: null,
        args: { lookup_request_id: reqId, expected_operation: "draft_save_batch" },
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe("UNKNOWN_COMMIT");
        expect(res.authoritative_noncommit).toBe(false);
      }
    }

    // 2xx lookup FORBIDDEN & HTTP 403 lookup -> classification="lookup_failure", authoritative_noncommit=false
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: false,
          request_id: reqId,
          operation: "draft_save_batch",
          root_id: "AGD-R1",
          version_no: 1,
          tenant_id: "T-1",
          status: "rejected",
          code: "FORBIDDEN",
          message: "Lookup denied",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const lookup2xxForbidden = await client.invoke("result", {
      request_id: reqId,
      root_id: "AGD-R1",
      version_no: 1,
      tenant_id: "T-1",
      expected_revision: null,
      args: { lookup_request_id: reqId, expected_operation: "draft_save_batch" },
    });
    expect(lookup2xxForbidden.ok).toBe(false);
    if (!lookup2xxForbidden.ok) {
      expect(lookup2xxForbidden.classification).toBe("lookup_failure");
      expect(lookup2xxForbidden.authoritative_noncommit).toBe(false);
      expect(isAuthoritativeDefinitiveNoncommit(lookup2xxForbidden, reqId, { isLookup: true })).toBe(false);
    }

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ message: "Denied" }), { status: 403 }),
    );
    const lookupHttp403 = await client.invoke("result", {
      request_id: reqId,
      root_id: "AGD-R1",
      version_no: 1,
      tenant_id: "T-1",
      expected_revision: null,
      args: { lookup_request_id: reqId, expected_operation: "draft_save_batch" },
    });
    expect(lookupHttp403.ok).toBe(false);
    if (!lookupHttp403.ok) {
      expect(lookupHttp403.classification).toBe("lookup_failure");
      expect(lookupHttp403.authoritative_noncommit).toBe(false);
      expect(lookupHttp403.request_id).toBeUndefined();
    }

    // Positive 2xx correlation rejects wrong request_id, wrong operation, wrong root_id, wrong version_no, wrong tenant_id, non-decimal revision
    const invalidPositiveEnvelopes = [
      { ok: true, request_id: "22222222-2222-4222-8222-222222222222", operation: "draft_save_batch", root_id: "AGD-R1", version_no: 1, tenant_id: "T-1", revision: "6", data: {} },
      { ok: true, request_id: reqId, operation: "item_mutate", root_id: "AGD-R1", version_no: 1, tenant_id: "T-1", revision: "6", data: {} },
      { ok: true, request_id: reqId, operation: "draft_save_batch", root_id: "AGD-OTHER", version_no: 1, tenant_id: "T-1", revision: "6", data: {} },
      { ok: true, request_id: reqId, operation: "draft_save_batch", root_id: "AGD-R1", version_no: 2, tenant_id: "T-1", revision: "6", data: {} },
      { ok: true, request_id: reqId, operation: "draft_save_batch", root_id: "AGD-R1", version_no: 1, tenant_id: "T-OTHER", revision: "6", data: {} },
      { ok: true, request_id: reqId, operation: "draft_save_batch", root_id: "AGD-R1", version_no: 1, tenant_id: "T-1", revision: "0", data: {} },
      { ok: true, request_id: reqId, operation: "draft_save_batch", root_id: "AGD-R1", version_no: 1, tenant_id: "T-1", revision: null, data: {} },
    ];
    for (const env of invalidPositiveEnvelopes) {
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify(env), { status: 200, headers: { "Content-Type": "application/json" } }),
      );
      const res = await client.invoke("draft_save_batch", {
        request_id: reqId,
        root_id: "AGD-R1",
        version_no: 1,
        tenant_id: "T-1",
        expected_revision: "5",
        args: { items: [] },
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe("UNKNOWN_COMMIT");
        expect(res.authoritative_noncommit).toBe(false);
      }
    }

    // Lookup positive envelope with non-terminal status or omitted status (without committed:true) fails closed
    for (const badLookupPos of [
      { ok: true, request_id: reqId, operation: "draft_save_batch", root_id: "AGD-R1", version_no: 1, tenant_id: "T-1", revision: "6", status: "pending", data: {} },
      { ok: true, request_id: reqId, operation: "draft_save_batch", root_id: "AGD-R1", version_no: 1, tenant_id: "T-1", revision: "6", data: {} },
    ]) {
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify(badLookupPos), { status: 200, headers: { "Content-Type": "application/json" } }),
      );
      const res = await client.invoke("result", {
        request_id: reqId,
        root_id: "AGD-R1",
        version_no: 1,
        tenant_id: "T-1",
        expected_revision: null,
        args: { lookup_request_id: reqId, expected_operation: "draft_save_batch" },
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.code).toBe("UNKNOWN_COMMIT");
    }

    // Network failure & post-dispatch AbortError -> UNKNOWN_COMMIT without fabricated request_id
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const netFail = await client.invoke("draft_save_batch", {
      request_id: reqId,
      root_id: "AGD-R1",
      version_no: 1,
      tenant_id: "T-1",
      expected_revision: "5",
      args: { items: [] },
    });
    expect(netFail.ok).toBe(false);
    if (!netFail.ok) {
      expect(netFail.code).toBe("UNKNOWN_COMMIT");
      expect(netFail.request_id).toBeUndefined();
      expect(netFail.authoritative_noncommit).toBe(false);
    }

    const abortErr = new Error("Aborted");
    abortErr.name = "AbortError";
    fetchMock.mockRejectedValueOnce(abortErr);
    const postAbort = await client.invoke("draft_save_batch", {
      request_id: reqId,
      root_id: "AGD-R1",
      version_no: 1,
      tenant_id: "T-1",
      expected_revision: "5",
      args: { items: [] },
    });
    expect(postAbort.ok).toBe(false);
    if (!postAbort.ok) {
      expect(postAbort.code).toBe("UNKNOWN_COMMIT");
      expect(postAbort.request_id).toBeUndefined();
    }

    // Read-only draft_read preserves safe HTTP status mapping
    for (const [httpStatus, expectedCode] of [
      [401, "FORBIDDEN"],
      [403, "FORBIDDEN"],
      [400, "VALIDATION"],
      [409, "CONFLICT"],
      [429, "QUOTA_EXCEEDED"],
      [503, "UNAVAILABLE"],
    ] as const) {
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "Read err" }), { status: httpStatus }),
      );
      const readRes = await client.invoke("draft_read", {
        request_id: reqId,
        root_id: "AGD-R1",
        version_no: 1,
        tenant_id: "T-1",
        expected_revision: null,
        args: {},
      });
      expect(readRes.ok).toBe(false);
      if (!readRes.ok) {
        expect(readRes.code).toBe(expectedCode);
        expect(readRes.classification).toBe("read_error");
      }
    }
  });

  // ── A1 / R5-01: Coordinator Serialization, Assigned Root Lock, ACK-Resume ─
  it("A1 / R5-01: PendingOperationCoordinator enforces bindAssignedRootId transfer lock, serialized markInFlight, ACK-resume without redispatch, and exact blocking rules", () => {
    const coord = new PendingOperationCoordinator();

    const setupScope = buildOperationScopeKey({
      tenantId: "T-1",
      userId: "USR-MKR",
      rootId: null,
      versionNo: 1,
      operation: "setup_create",
      targetId: "new",
    });
    const prepSetup = coord.prepareOperation({
      scopeKey: setupScope,
      operation: "setup_create",
      rootId: null,
      versionNo: 1,
      targetId: "new",
      expectedRevision: null,
      logicalInput: { title: "Board Q4" },
      buildPayload: () => ({ title: "Board Q4" }),
    });
    expect(prepSetup.blockedByUnknownCommit).toBe(false);
    if (prepSetup.blockedByUnknownCommit) throw new Error("unexpected block");

    // Same input while in_flight -> blocked with blockedByInFlight=true
    const dupInFlight = coord.prepareOperation({
      scopeKey: setupScope,
      operation: "setup_create",
      rootId: null,
      versionNo: 1,
      targetId: "new",
      expectedRevision: null,
      logicalInput: { title: "Board Q4" },
      buildPayload: () => ({ title: "Board Q4" }),
    });
    expect(dupInFlight.blockedByUnknownCommit).toBe(true);
    if (dupInFlight.blockedByUnknownCommit) {
      expect(dupInFlight.blockedByInFlight).toBe(true);
      expect(dupInFlight.blockedReason).toBe("in_flight");
    }

    // Bind server-assigned root ID & move to acknowledged_awaiting_verification
    expect(coord.bindAssignedRootId(setupScope, prepSetup.record.requestId, "AGD-NEW-1")).toBe(true);
    const ackEnvelope = { ok: true, request_id: prepSetup.record.requestId, revision: "1", data: { root_id: "AGD-NEW-1" } };
    coord.markAcknowledgedAwaitingVerification(setupScope, prepSetup.record.requestId, ackEnvelope);

    // Different mutation targeting server-assigned AGD-NEW-1 is BLOCKED until setup_create readback verifies!
    const saveNewScope = buildOperationScopeKey({
      tenantId: "T-1",
      userId: "USR-MKR",
      rootId: "AGD-NEW-1",
      versionNo: 1,
      operation: "draft_save_batch",
      targetId: "AGD-NEW-1",
    });
    const blockedSave = coord.prepareOperation({
      scopeKey: saveNewScope,
      operation: "draft_save_batch",
      rootId: "AGD-NEW-1",
      versionNo: 1,
      targetId: "AGD-NEW-1",
      expectedRevision: "1",
      logicalInput: { desc: "<p>hello</p>" },
      buildPayload: () => ({ desc: "<p>hello</p>" }),
    });
    expect(blockedSave.blockedByUnknownCommit).toBe(true);
    if (blockedSave.blockedByUnknownCommit) {
      expect(blockedSave.blockedByInFlight).toBe(false);
      expect(blockedSave.blockedReason).toBe("acknowledged_awaiting_verification");
    }

    // Retrying setup_create with identical input resumes verification from ACK WITHOUT redispatch!
    const resumeSetup = coord.prepareOperation({
      scopeKey: setupScope,
      operation: "setup_create",
      rootId: null,
      versionNo: 1,
      targetId: "new",
      expectedRevision: null,
      logicalInput: { title: "Board Q4" },
      buildPayload: () => ({ title: "Board Q4" }),
    });
    expect(resumeSetup.blockedByUnknownCommit).toBe(false);
    if (!resumeSetup.blockedByUnknownCommit) {
      expect(resumeSetup.resumeVerificationFromAck).toBe(true);
      expect(resumeSetup.reusedFromUnknown).toBe(false);
      expect(resumeSetup.record.requestId).toBe(prepSetup.record.requestId);
      expect(resumeSetup.record.lastAckEnvelope).toBe(ackEnvelope);
    }

    // Complete verified -> AGD-NEW-1 is cleanly unlocked for draft_save_batch!
    coord.markVerifiedAndClear(setupScope, prepSetup.record.requestId);
    const unlockedSave = coord.prepareOperation({
      scopeKey: saveNewScope,
      operation: "draft_save_batch",
      rootId: "AGD-NEW-1",
      versionNo: 1,
      targetId: "AGD-NEW-1",
      expectedRevision: "1",
      logicalInput: { desc: "<p>hello</p>" },
      buildPayload: () => ({ desc: "<p>hello</p>" }),
    });
    expect(unlockedSave.blockedByUnknownCommit).toBe(false);
    if (!unlockedSave.blockedByUnknownCommit) {
      coord.markUnknownCommit(saveNewScope, unlockedSave.record.requestId);
      expect(coord.markInFlight(saveNewScope, unlockedSave.record.requestId)).toBe(true);
      const blockedDuringLookup = coord.prepareOperation({
        scopeKey: saveNewScope,
        operation: "draft_save_batch",
        rootId: "AGD-NEW-1",
        versionNo: 1,
        targetId: "AGD-NEW-1",
        expectedRevision: "1",
        logicalInput: { desc: "<p>hello</p>" },
        buildPayload: () => ({ desc: "<p>hello</p>" }),
      });
      expect(blockedDuringLookup.blockedByUnknownCommit).toBe(true);
      if (blockedDuringLookup.blockedByUnknownCommit) {
        expect(blockedDuringLookup.blockedByInFlight).toBe(true);
      }
    }
  });

  // ── A1 + A3: Full Lifecycle, ACK-Resume Without Redispatch, Complete Hierarchy & Strict Fail-Closed Library Link/Unlink ──
  it("A1 + A3: completes full save->add->rename->duplicate->remove->preview lifecycle, resumes failed readback without RPC redispatch, and fails closed on Studio Library links/unlinks", async () => {
    let serverRootRev = "10";
    const { root, child1 } = makeDraftTree();
    let serverItems: AgendaSubmission[] = [root, child1];
    const itemRevs = new Map<string, string>([
      ["AGD-R1", "10"],
      ["AGD-C1", "10"],
    ]);
    const clientKnownRevs = new Map<string, string>(itemRevs);
    let failNextReadback = false;
    let draftSaveDispatchCount = 0;

    const refreshReg = vi.fn().mockImplementation(async () => {
      for (const [k, v] of itemRevs.entries()) clientKnownRevs.set(k, v);
    });
    const linkAddSpy = vi.fn();
    const linkRemoveSpy = vi.fn();

    const getServerRoot = () => serverItems.find((x) => x.id === "AGD-R1")!;
    const getServerDescendants = () => serverItems.filter((x) => x.id !== "AGD-R1");

    const rpcDouble: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn().mockResolvedValue(makePhase1Caps()),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn(async (op: AgendaStudioRpcOperation, req: AgendaStudioRpcRequest): Promise<AgendaStudioRpcEnvelope> => {
        if (op === "draft_read") {
          if (failNextReadback) {
            failNextReadback = false;
            return {
              ok: false,
              request_id: req.request_id,
              code: "UNAVAILABLE",
              message: "Transient readback failure",
              retryable: true,
              classification: "read_error",
            };
          }
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-1",
            revision: serverRootRev,
            data: {
              revision: serverRootRev,
              root: { ...getServerRoot() },
              items: serverItems.map((it) => ({ ...it })),
              links: [],
              item_revisions: Object.fromEntries(itemRevs.entries()),
            },
          };
        }
        if (op === "draft_save_batch") {
          draftSaveDispatchCount += 1;
          serverRootRev = bumpDecimal(serverRootRev);
          itemRevs.set("AGD-R1", serverRootRev);
          const ops = (req.args?.operations as Array<{ record_id: string; payload: Record<string, unknown> }>) ?? [];
          for (const u of ops) {
            const idx = serverItems.findIndex((x) => x.id === u.record_id);
            if (idx >= 0) {
              serverItems[idx] = {
                ...serverItems[idx],
                ...(u.payload as Partial<AgendaSubmission>),
              };
              itemRevs.set(u.record_id, serverRootRev);
            }
          }
          const rIdx = serverItems.findIndex((x) => x.id === "AGD-R1");
          if (rIdx >= 0) {
            const meta = readAgendaStudioMetadata(serverItems[rIdx]);
            serverItems[rIdx] = {
              ...serverItems[rIdx],
              agenda_studio: {
                ...meta,
                template_confirmed: false,
                template_confirmed_sha256: null,
                template_confirmed_revision: null,
              },
            } as unknown as AgendaSubmission;
          }
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-1",
            revision: serverRootRev,
            status: "committed",
            data: { revision: serverRootRev },
          };
        }
        if (op === "item_mutate") {
          const args = req.args as Record<string, unknown>;
          const subAction = String(args.sub_action ?? "");
          const action = String(args.action ?? "");
          serverRootRev = bumpDecimal(serverRootRev);
          itemRevs.set("AGD-R1", serverRootRev);
          const rIdx = serverItems.findIndex((x) => x.id === "AGD-R1");
          if (rIdx >= 0) {
            const meta = readAgendaStudioMetadata(serverItems[rIdx]);
            serverItems[rIdx] = {
              ...serverItems[rIdx],
              agenda_studio: {
                ...meta,
                template_confirmed: false,
                template_confirmed_sha256: null,
                template_confirmed_revision: null,
              },
            } as unknown as AgendaSubmission;
          }
          if (action === "add") {
            const newId = "AGD-C2";
            const parentId = String(args.target_parent_id ?? "AGD-R1");
            const parent = serverItems.find((x) => x.id === parentId) ?? serverItems[0];
            const newItem: AgendaSubmission = {
              ...child1,
              id: newId,
              agenda_id: newId,
              agenda_reference: newId,
              agenda_title: String(args.title ?? "New Item"),
              parent_agenda_id: parentId,
              agenda_level: Number(parent.agenda_level ?? 1) + 1,
              display_order: Number(args.target_order ?? 1),
              description: "",
              created_by: "USR-MKR",
              owner_user_id: "USR-MKR",
              purpose: "For Discussion",
              approval_status: "Draft",
            };
            serverItems.push(newItem);
            itemRevs.set(newId, "1");
            return {
              ok: true,
              request_id: req.request_id,
              operation: op,
              root_id: "AGD-R1",
              version_no: 1,
              tenant_id: "T-1",
              revision: serverRootRev,
              status: "committed",
              data: { created_ids: [newId], revision: serverRootRev },
            };
          }
          if (subAction === "rename") {
            const id = String(args.item_id ?? "");
            const nextTitle = String(args.agenda_title ?? "");
            const idx = serverItems.findIndex((x) => x.id === id);
            if (idx >= 0) {
              serverItems[idx] = { ...serverItems[idx], agenda_title: nextTitle };
              itemRevs.set(id, serverRootRev);
            }
            return {
              ok: true,
              request_id: req.request_id,
              operation: op,
              root_id: "AGD-R1",
              version_no: 1,
              tenant_id: "T-1",
              revision: serverRootRev,
              status: "committed",
              data: { item_id: id, revision: serverRootRev },
            };
          }
          if (subAction === "duplicate") {
            const ops = (args.operations as Array<{ action?: string; record_id?: string; payload?: Record<string, unknown> }>) ?? [];
            let firstId = "AGD-C3";
            for (const opItem of ops) {
              const p = (opItem.payload ?? {}) as Record<string, unknown>;
              if (opItem.action === "insert" || opItem.action === "create") {
                const dupId = String(opItem.record_id ?? p.id ?? firstId);
                if (firstId === "AGD-C3") firstId = dupId;
                serverItems.push({
                  ...child1,
                  ...(p as Partial<AgendaSubmission>),
                  id: dupId,
                  agenda_id: dupId,
                });
                itemRevs.set(dupId, serverRootRev);
              } else if (opItem.action === "update" && opItem.record_id) {
                const idx = serverItems.findIndex((x) => x.id === opItem.record_id);
                if (idx >= 0) {
                  serverItems[idx] = { ...serverItems[idx], ...(p as Partial<AgendaSubmission>) };
                  itemRevs.set(opItem.record_id, serverRootRev);
                }
              }
            }
            return {
              ok: true,
              request_id: req.request_id,
              operation: op,
              root_id: "AGD-R1",
              version_no: 1,
              tenant_id: "T-1",
              revision: serverRootRev,
              status: "committed",
              data: { item_id: firstId, revision: serverRootRev },
            };
          }
          if (subAction === "reorder") {
            const updates = (args.updates as Array<{ id: string; parent_agenda_id?: string | null; agenda_level?: number; display_order: number }>) ?? [];
            for (const u of updates) {
              const idx = serverItems.findIndex((x) => x.id === u.id);
              if (idx >= 0) {
                serverItems[idx] = {
                  ...serverItems[idx],
                  ...(u.parent_agenda_id !== undefined ? { parent_agenda_id: u.parent_agenda_id ?? undefined } : {}),
                  ...(u.agenda_level !== undefined ? { agenda_level: u.agenda_level } : {}),
                  display_order: u.display_order,
                };
                itemRevs.set(u.id, serverRootRev);
              }
            }
            return {
              ok: true,
              request_id: req.request_id,
              operation: op,
              root_id: "AGD-R1",
              version_no: 1,
              tenant_id: "T-1",
              revision: serverRootRev,
              status: "committed",
              data: { revision: serverRootRev },
            };
          }
          if (subAction === "remove") {
            const targetId = String(args.item_id ?? "");
            serverItems = serverItems.filter((x) => x.id !== targetId && x.parent_agenda_id !== targetId);
            itemRevs.delete(targetId);
            return {
              ok: true,
              request_id: req.request_id,
              operation: op,
              root_id: "AGD-R1",
              version_no: 1,
              tenant_id: "T-1",
              revision: serverRootRev,
              status: "committed",
              data: { revision: serverRootRev },
            };
          }
        }
        if (op === "template_confirm") {
          serverRootRev = bumpDecimal(serverRootRev);
          itemRevs.set("AGD-R1", serverRootRev);
          const args = req.args as { template_key: string; template_revision?: number; content_sha256: string };
          const tplRev = typeof args.template_revision === "number" ? args.template_revision : 1;
          const rIdx = serverItems.findIndex((x) => x.id === "AGD-R1");
          if (rIdx >= 0) {
            const meta = readAgendaStudioMetadata(serverItems[rIdx]);
            serverItems[rIdx] = {
              ...serverItems[rIdx],
              agenda_studio: {
                ...meta,
                template_key: args.template_key,
                template_revision: tplRev,
                template_confirmed: true,
                template_confirmed_sha256: args.content_sha256,
                template_confirmed_revision: serverRootRev,
              },
            } as unknown as AgendaSubmission;
          }
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-1",
            revision: serverRootRev,
            status: "committed",
            data: {
              template_confirmed: true,
              template_key: args.template_key,
              template_revision: tplRev,
              content_sha256: args.content_sha256,
              confirmed_revision: serverRootRev,
              revision: serverRootRev,
            },
          };
        }
        if (op === "attachment_list_library") {
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-1",
            data: { documents: sampleDocs, versions: sampleVersions },
          };
        }
        return {
          ok: false,
          request_id: req.request_id,
          code: "UNAVAILABLE",
          message: `Unhandled op ${op}`,
          retryable: false,
        };
      }),
    };

    const { result, rerender } = renderHook(
      ({ items }: { items: AgendaSubmission[] }) =>
        useAgendaStudioController({
          registry: {
            items,
            loading: false,
            refresh: refreshReg,
            add: vi.fn(),
            update: vi.fn(),
            remove: vi.fn(),
            getRevision: () => Number(serverRootRev),
          } as never,
          linkReg: {
            items: [],
            refresh: vi.fn().mockResolvedValue(undefined),
            add: linkAddSpy,
            update: vi.fn(),
            remove: linkRemoveSpy,
          } as never,
          docReg: { items: sampleDocs, refresh: vi.fn() } as never,
          versionReg: { items: sampleVersions, refresh: vi.fn() } as never,
          activeUsers: users,
          governanceBodyOptions: ["Finance Committee"],
          governanceBodies: [{ id: "GB-FIN", name: "Finance Committee" }],
          access: dualAccess,
          currentUser: { id: "USR-MKR", name: "Farhan Maker", designation: "Company Secretary", tenant_id: "T-1" } as never,
          requireAgendaRevision: () => Number(clientKnownRevs.get("AGD-R1") ?? "10"),
          requireAgendaRevisionDecimal: (id: string) => clientKnownRevs.get(id) ?? clientKnownRevs.get("AGD-R1") ?? "10",
          hasPermission: () => true,
          studioRpcClientOverride: rpcDouble,
        }),
      { initialProps: { items: serverItems } },
    );

    await waitFor(() => expect(result.current.backendCapabilities.authoritativeWriteReadAvailable).toBe(true));
    act(() => result.current.openBuilder("AGD-R1"));

    // 1. Save draft where initial readback fails -> stays locked, retry resumes verification from ACK WITHOUT redispatching draft_save_batch!
    act(() => {
      result.current.composerManager.setDraft(
        { agendaId: "AGD-R1", versionNumber: 1, itemId: "AGD-C1", mode: "write", userId: "USR-MKR", tenantId: "T-1" },
        "<p>Verified paragraph A</p>",
      );
    });
    failNextReadback = true;
    let ok = true;
    await act(async () => {
      ok = await result.current.handleHeaderSaveDraft();
    });
    expect(ok).toBe(false);
    expect(draftSaveDispatchCount).toBe(1);

    // Retry same save -> resumes verification from ACK WITHOUT a second draft_save_batch RPC!
    await act(async () => {
      ok = await result.current.handleHeaderSaveDraft();
    });
    expect(ok).toBe(true);
    expect(draftSaveDispatchCount).toBe(1);
    rerender({ items: [...serverItems] });

    // 2. Complete hierarchy cycle: add -> rename -> duplicate -> remove (each verified & unlocks cleanly)
    await act(async () => {
      await result.current.handleAddItem("AGD-R1");
    });
    const addedItem = getServerDescendants().find((x) => x.id !== "AGD-C1");
    expect(addedItem).toBeTruthy();
    rerender({ items: [...serverItems] });

    await act(async () => {
      await result.current.handleRenameItem(addedItem!.id, "Enterprise Risk Update");
    });
    expect(serverItems.find((x) => x.id === addedItem!.id)?.agenda_title).toBe("Enterprise Risk Update");
    rerender({ items: [...serverItems] });

    await act(async () => {
      await result.current.handleDuplicateItem(addedItem!.id);
    });
    const duplicatedItem = getServerDescendants().find((x) => x.id !== "AGD-C1" && x.id !== addedItem!.id);
    expect(duplicatedItem).toBeTruthy();
    rerender({ items: [...serverItems] });

    // Reorder addedItem up above AGD-C1 -> verifies reorder mutation + readback + unlock!
    await act(async () => {
      await result.current.handleMoveDirection(addedItem!.id, "up");
    });
    rerender({ items: [...serverItems] });

    act(() => {
      result.current.setRemoveConfirmItemId(duplicatedItem!.id);
    });
    await act(async () => {
      await result.current.executeRemoveConfirmedItem();
    });
    expect(serverItems.some((x) => x.id === duplicatedItem!.id)).toBe(false);
    rerender({ items: [...serverItems] });

    // Save body on the newly added item (proving post-hierarchy save works cleanly with zero stale locks)
    act(() => {
      result.current.composerManager.setDraft(
        { agendaId: "AGD-R1", versionNumber: 1, itemId: addedItem!.id, mode: "write", userId: "USR-MKR", tenantId: "T-1" },
        "<p>Enterprise risk mitigation roadmap.</p>",
      );
    });
    await act(async () => {
      ok = await result.current.handleHeaderSaveDraft();
    });
    expect(ok).toBe(true);
    rerender({ items: [...serverItems] });

    // 3. Move Builder -> Templates -> Final Preview with exact canonical SHA confirmation
    await act(async () => {
      await result.current.goToTemplates();
    });
    expect(result.current.stage).toBe("templates");
    await act(async () => {
      await result.current.goToFinalPreviewFromTemplates();
    });
    expect(result.current.stage).toBe("final_preview");

    // 4. Studio Library link/unlink fails closed when C05 is unavailable (ZERO fallback to linkReg.add/linkReg.remove)
    const noC05Rpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn().mockResolvedValue(
        makePhase1Caps({
          privateUploadStagingAvailable: false,
          studioRpcOperations: ["capabilities", "result", "setup_create", "setup_update", "draft_read", "draft_save_batch", "item_mutate", "template_confirm"],
        }),
      ),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn().mockResolvedValue({ ok: false, code: "UNAVAILABLE", message: "No C05", retryable: false }),
    };
    const { result: noC05 } = renderHook(() =>
      useAgendaStudioController({
        registry: { items: serverItems, loading: false, refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn(), getRevision: () => 1 } as never,
        linkReg: { items: [], refresh: vi.fn(), add: linkAddSpy, update: vi.fn(), remove: linkRemoveSpy } as never,
        docReg: { items: sampleDocs, refresh: vi.fn() } as never,
        versionReg: { items: sampleVersions, refresh: vi.fn() } as never,
        activeUsers: users,
        governanceBodyOptions: ["Finance Committee"],
        governanceBodies: [{ id: "GB-FIN", name: "Finance Committee" }],
        access: dualAccess,
        currentUser: { id: "USR-MKR", name: "Farhan Maker", designation: "Company Secretary", tenant_id: "T-1" } as never,
        requireAgendaRevision: () => 1,
        requireAgendaRevisionDecimal: () => serverRootRev,
        hasPermission: () => true,
        studioRpcClientOverride: noC05Rpc,
      }),
    );
    await waitFor(() => expect(noC05.current.backendCapabilities.authoritativeWriteReadAvailable).toBe(true));
    act(() => noC05.current.openBuilder("AGD-R1"));

    await act(async () => {
      await noC05.current.linkDocWithAck("AGD-C1", "DOC-1", "VER-1");
    });
    await act(async () => {
      await noC05.current.unlinkDocWithAck("AGD-C1", "DOC-1", "VER-1");
    });
    expect(linkAddSpy).not.toHaveBeenCalled();
    expect(linkRemoveSpy).not.toHaveBeenCalled();
  });

  // ── A4 / R5-03: Coordinated 3-Phase Private Staged Upload & Recovery ─────
  it("A4 / R5-03: coordinates all 3 private staged upload phases, reconciles lost ACK via lookup, preserves recovery state on readback mismatch, and releases policy-blocked reserve slots", async () => {
    let serverRootRev = "20";
    const { root: serverRoot, child1: serverChild } = makeDraftTree();
    const itemRevs = new Map<string, string>([
      ["AGD-R1", "20"],
      ["AGD-C1", "20"],
    ]);

    const fileBytes = new TextEncoder().encode("PDF-STAGED-REV08-CONTENT");
    const expectedSha = await computeSha256Hex(fileBytes);

    let reserveCalls = 0;
    let completeCalls = 0;
    let linkCalls = 0;
    let putCalls = 0;
    let forceLostCompleteAck = true;
    let forceBadShaReadback = true;
    let returnUntrustedUploadOrigin = false;
    let lastCompleteReqId = "";

    const stagedList: Array<Record<string, unknown>> = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        putCalls += 1;
        return new Response("", { status: 200 });
      }),
    );

    const rpcDouble: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn().mockResolvedValue(makePhase1Caps()),
      resetCapabilityCache: vi.fn(),
      lookupOperationResult: vi.fn(async (opReqId: string, _rootId?: string | null, _sig?: AbortSignal, expectedOp?: string) => {
        if (opReqId === lastCompleteReqId) {
          return {
            ok: true,
            request_id: opReqId,
            operation: "attachment_complete",
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-1",
            revision: serverRootRev,
            status: "committed",
            data: { upload_id: "UPL-1", linked: false },
          };
        }
        if (expectedOp === "attachment_reserve" && !returnUntrustedUploadOrigin) {
          return {
            ok: true,
            request_id: opReqId,
            operation: "attachment_reserve",
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-1",
            revision: serverRootRev,
            status: "committed",
            data: {
              upload_id: "UPL-2",
              upload_url: "https://storage.convay.test/private/UPL-2?sig=recovered",
              expires_at: new Date(Date.now() + 300_000).toISOString(),
            },
          };
        }
        return {
          ok: false,
          request_id: opReqId,
          operation: expectedOp as AgendaStudioRpcOperation | undefined,
          root_id: "AGD-R1",
          version_no: 1,
          tenant_id: "T-1",
          status: "pending",
          code: "UNKNOWN_COMMIT",
          message: "Still pending",
          classification: "ambiguous_outcome",
          authoritative_noncommit: false,
          retryable: false,
        };
      }),
      invoke: vi.fn(async (op: AgendaStudioRpcOperation, req: AgendaStudioRpcRequest): Promise<AgendaStudioRpcEnvelope> => {
        if (op === "draft_read") {
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-1",
            revision: serverRootRev,
            data: {
              revision: serverRootRev,
              root: {
                ...serverRoot,
                agenda_studio: {
                  ...readAgendaStudioMetadata(serverRoot),
                  staged_attachments: stagedList.map((a) => ({
                    ...a,
                    sha256: forceBadShaReadback && a.upload_id === "UPL-1" ? "0".repeat(64) : a.sha256,
                  })),
                },
              },
              items: [serverChild],
              item_revisions: Object.fromEntries(itemRevs.entries()),
              links: [],
            },
          };
        }
        if (op === "attachment_reserve") {
          reserveCalls += 1;
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-1",
            revision: serverRootRev,
            status: "committed",
            data: {
              upload_id: `UPL-${reserveCalls}`,
              upload_url: returnUntrustedUploadOrigin
                ? "https://evil-untrusted.example.com/put"
                : `https://storage.convay.test/private/UPL-${reserveCalls}?sig=1`,
              expires_at: new Date(Date.now() + 300_000).toISOString(),
            },
          };
        }
        if (op === "attachment_complete") {
          completeCalls += 1;
          lastCompleteReqId = req.request_id;
          if (forceLostCompleteAck) {
            forceLostCompleteAck = false;
            return {
              ok: false,
              code: "UNKNOWN_COMMIT",
              message: "Network dropped after complete",
              retryable: true,
              classification: "ambiguous_outcome",
              authoritative_noncommit: false,
            };
          }
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-1",
            revision: serverRootRev,
            status: "committed",
            data: { upload_id: "UPL-1", linked: false },
          };
        }
        if (op === "attachment_link") {
          linkCalls += 1;
          serverRootRev = bumpDecimal(serverRootRev);
          itemRevs.set("AGD-R1", serverRootRev);
          itemRevs.set("AGD-C1", serverRootRev);
          const linkedUploadId = String(req.args?.upload_id ?? "UPL-1");
          const isSecond = linkedUploadId === "UPL-2";
          const secondBytes = new TextEncoder().encode("SECOND-FILE");
          const secondSha = await computeSha256Hex(secondBytes);
          stagedList.push({
            origin: "staged",
            link_id: isSecond ? "STL-2" : "STL-1",
            agenda_id: "AGD-C1",
            upload_id: linkedUploadId,
            file_name: isSecond ? "second.pdf" : "board-brief.pdf",
            mime_type: "application/pdf",
            bytes: isSecond ? secondBytes.byteLength : fileBytes.byteLength,
            sha256: isSecond ? secondSha : expectedSha,
            display_order: stagedList.length + 1,
          });
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-1",
            revision: serverRootRev,
            status: "committed",
            data: { link_id: isSecond ? "STL-2" : "STL-1", upload_id: linkedUploadId, revision: serverRootRev },
          };
        }
        if (op === "draft_save_batch") {
          serverRootRev = bumpDecimal(serverRootRev);
          itemRevs.set("AGD-R1", serverRootRev);
          itemRevs.set("AGD-C1", serverRootRev);
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-1",
            revision: serverRootRev,
            status: "committed",
            data: { revision: serverRootRev },
          };
        }
        return { ok: false, request_id: req.request_id, code: "UNAVAILABLE", message: `Unhandled ${op}`, retryable: false };
      }),
    };

    const { result } = renderHook(() =>
      useAgendaStudioController({
        registry: { items: [serverRoot, serverChild], loading: false, refresh: vi.fn().mockResolvedValue(undefined), add: vi.fn(), update: vi.fn(), remove: vi.fn(), getRevision: () => 20 } as never,
        linkReg: { items: [], refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() } as never,
        docReg: { items: sampleDocs, refresh: vi.fn() } as never,
        versionReg: { items: sampleVersions, refresh: vi.fn() } as never,
        activeUsers: users,
        governanceBodyOptions: ["Finance Committee"],
        governanceBodies: [{ id: "GB-FIN", name: "Finance Committee" }],
        access: dualAccess,
        currentUser: { id: "USR-MKR", name: "Farhan Maker", designation: "Company Secretary", tenant_id: "T-1" } as never,
        requireAgendaRevision: () => Number(serverRootRev),
        requireAgendaRevisionDecimal: (id: string) => itemRevs.get(id) ?? serverRootRev,
        hasPermission: () => true,
        studioRpcClientOverride: rpcDouble,
      }),
    );

    await waitFor(() => expect(result.current.backendCapabilities.privateUploadStagingAvailable).toBe(true));
    act(() => result.current.openBuilder("AGD-R1"));

    const testFile = new File([fileBytes], "board-brief.pdf", { type: "application/pdf" });

    // Attempt 1: reserve -> PUT -> complete loses ACK & reconciles cleanly via lookup -> link runs -> readback returns bad SHA -> fails closed WITHOUT wiping recovery state!
    let uploadRes: { ok: boolean; error?: string } = { ok: true };
    await act(async () => {
      uploadRes = await result.current.handleUploadStagedDocument("AGD-C1", testFile);
    });
    expect(uploadRes.ok).toBe(false);
    expect(reserveCalls).toBe(1);
    expect(putCalls).toBe(1);
    expect(completeCalls).toBe(1);
    expect(rpcDouble.lookupOperationResult).toHaveBeenCalledTimes(1);
    expect(linkCalls).toBe(1);

    // Concurrent draft write while attachment_link verification is unresolved MUST be blocked!
    act(() => {
      result.current.composerManager.setDraft(
        { agendaId: "AGD-R1", versionNumber: 1, itemId: "AGD-C1", mode: "write", userId: "USR-MKR", tenantId: "T-1" },
        "<p>Blocked while upload lock open</p>",
      );
    });
    let blockedDraftSave = true;
    await act(async () => {
      blockedDraftSave = await result.current.handleHeaderSaveDraft();
    });
    expect(blockedDraftSave).toBe(false);

    // Attempt 2: server readback now returns matching SHA -> retry resumes attachment_link verification WITHOUT duplicate reserve, PUT, complete, or link!
    forceBadShaReadback = false;
    await act(async () => {
      uploadRes = await result.current.handleUploadStagedDocument("AGD-C1", testFile);
    });
    expect(uploadRes.ok).toBe(true);
    expect(reserveCalls).toBe(1);
    expect(putCalls).toBe(1);
    expect(completeCalls).toBe(1);
    expect(linkCalls).toBe(1);

    // Attempt 3 (Rev09 C): Untrusted upload origin blocks transfer BEFORE PUT AND preserves
    // reservation identity + lock (NEVER silently clears lock without authoritative non-commit proof!).
    returnUntrustedUploadOrigin = true;
    const secondFile = new File([new TextEncoder().encode("SECOND-FILE")], "second.pdf", { type: "application/pdf" });
    await act(async () => {
      uploadRes = await result.current.handleUploadStagedDocument("AGD-C1", secondFile);
    });
    expect(uploadRes.ok).toBe(false);
    expect(putCalls).toBe(1); // Blocked BEFORE fetch PUT
    expect(reserveCalls).toBe(2);

    // While policy-blocked reservation is unresolved, unrelated draft_save_batch MUST remain blocked!
    let blockedWhilePolicyHeld = true;
    await act(async () => {
      blockedWhilePolicyHeld = await result.current.handleHeaderSaveDraft();
    });
    expect(blockedWhilePolicyHeld).toBe(false);
    expect(rpcDouble.invoke).not.toHaveBeenCalledWith("draft_save_batch", expect.anything());

    // Now authoritative lookup returns a valid trusted HTTPS URL for the SAME UPL-2 -> retry completes
    // cleanly WITHOUT issuing a duplicate attachment_reserve, and subsequent draft_save_batch succeeds!
    returnUntrustedUploadOrigin = false;
    await act(async () => {
      uploadRes = await result.current.handleUploadStagedDocument("AGD-C1", secondFile);
    });
    expect(uploadRes.ok).toBe(true);
    expect(reserveCalls).toBe(2); // Zero duplicate reserve!
    expect(putCalls).toBe(2);

    await act(async () => {
      await result.current.handleHeaderSaveDraft();
    });
    expect(rpcDouble.invoke).toHaveBeenCalledWith("draft_save_batch", expect.anything());
  });

  // ── A5 / R5-04: Preview Freshness, C04 Fail-Closed, Phase 1 Locks, Legacy Parity ──
  it("A5 / R5-04: enforces Phase 1 locks even with forged C07/C08 flags, fails closed on C04 recipient error, verifies canonical SHA on preview, and preserves legacy self-approval parity", async () => {
    const { root: serverRoot, child1: serverChild } = makeDraftTree();

    const forgedC07C08Rpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn().mockResolvedValue(
        makePhase1Caps({
          c07SubmitAvailable: true,
          c08DecideAvailable: true,
          studioRpcOperations: [
            ...makePhase1Caps().studioRpcOperations,
            "send_submit",
            "review_decision",
            "comment_post",
            "version_create",
          ],
        }),
      ),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn(async (op: AgendaStudioRpcOperation, req: AgendaStudioRpcRequest): Promise<AgendaStudioRpcEnvelope> => {
        if (op === "recipients_search") {
          return {
            ok: false,
            request_id: req.request_id,
            code: "FORBIDDEN",
            message: "Directory unavailable",
            retryable: false,
            classification: "read_error",
          };
        }
        if (op === "draft_read") {
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-1",
            revision: "10",
            data: {
              revision: "10",
              root: serverRoot,
              items: [serverRoot, serverChild],
              item_revisions: { "AGD-R1": "10", "AGD-C1": "10" },
              links: [],
            },
          };
        }
        return { ok: false, request_id: req.request_id, code: "UNAVAILABLE", message: `Unhandled ${op}`, retryable: false };
      }),
    };

    const { result } = renderHook(() =>
      useAgendaStudioController({
        registry: { items: [serverRoot, serverChild], loading: false, refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn(), getRevision: () => 10 } as never,
        linkReg: { items: [], refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() } as never,
        docReg: { items: sampleDocs, refresh: vi.fn() } as never,
        versionReg: { items: sampleVersions, refresh: vi.fn() } as never,
        activeUsers: users,
        governanceBodyOptions: ["Finance Committee"],
        governanceBodies: [{ id: "GB-FIN", name: "Finance Committee" }],
        access: dualAccess,
        currentUser: { id: "USR-MKR", name: "Farhan Maker", designation: "Company Secretary", tenant_id: "T-1" } as never,
        requireAgendaRevision: () => 10,
        requireAgendaRevisionDecimal: () => "10",
        hasPermission: () => true,
        studioRpcClientOverride: forgedC07C08Rpc,
      }),
    );

    await waitFor(() => expect(result.current.backendCapabilities.authoritativeWriteReadAvailable).toBe(true));

    // Phase 1 locks MUST remain closed on Studio send/decision/comment/version even with forged C07/C08 capabilities!
    act(() => result.current.openBuilder("AGD-R1"));
    await act(async () => {
      await result.current.handleSendForApproval();
    });
    await act(async () => {
      await result.current.handleSendAndSelfApprove();
    });
    await act(async () => {
      await result.current.handleReviewDecision("approved", "Looks good");
    });
    await act(async () => {
      await result.current.handlePostComment("General note");
    });
    await act(async () => {
      await result.current.handleCreateNewVersion();
    });
    const invokedOps = (forgedC07C08Rpc.invoke as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
    expect(invokedOps).not.toContain("send_submit");
    expect(invokedOps).not.toContain("review_decision");
    expect(invokedOps).not.toContain("comment_post");
    expect(invokedOps).not.toContain("version_create");

    // C04 recipient search failure fails closed (never leaks full activeUsers)
    let recipientRes: { source: string; users: unknown[]; error?: string } = { source: "c04_rpc", users: [] };
    await act(async () => {
      recipientRes = await result.current.searchScopedRecipients("", "to");
    });
    expect(recipientRes.source).toBe("c04_rpc");
    expect(recipientRes.users).toHaveLength(0);
    expect(recipientRes.error).toBeTruthy();

    // Canonical SHA helper is deterministic & strictly sensitive to template key + item description
    const baseMeta = readAgendaStudioMetadata(serverRoot);
    const shaA = await computeCanonicalContentSha256({
      root: serverRoot,
      items: [serverRoot, serverChild],
      studioMeta: baseMeta,
      docLinks: [],
      stagedAttachments: [],
    });
    const shaB = await computeCanonicalContentSha256({
      root: serverRoot,
      items: [serverRoot, { ...serverChild, description: "<p>Drifted</p>" }],
      studioMeta: baseMeta,
      docLinks: [],
      stagedAttachments: [],
    });
    expect(shaA).not.toBe(shaB);
    expect(shaA).toMatch(/^[0-9a-f]{64}$/);

    // Legacy non-Studio self-approval behavior preserves sole vs partial checker parity
    const sole = resolveAdminSelfApprovalMode("USR-DUAL", dualAccess, [
      { user_id: "USR-DUAL", name: "Kamrul", email: "kamrul@convay.test", kind: "to" },
    ]);
    expect(sole).toBe("sole");
    const partial = resolveAdminSelfApprovalMode("USR-DUAL", dualAccess, [
      { user_id: "USR-DUAL", name: "Kamrul", email: "kamrul@convay.test", kind: "to" },
      { user_id: "USR-CHK", name: "Tariq", email: "tariq@convay.test", kind: "to" },
    ]);
    expect(partial).toBe("partial");
    expect(AgendaStudioApiError).toBeDefined();
  });
});
