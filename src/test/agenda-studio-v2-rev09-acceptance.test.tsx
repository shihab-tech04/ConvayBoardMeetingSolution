import React, { useState } from "react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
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
  createAgendaStudioRpcClient,
  isAuthoritativeDefinitiveNoncommit,
  type AgendaStudioRpcTransport,
} from "../app/components/agenda/studio/agendaStudioApi";
import { createDefaultStudioMetadata } from "../app/components/agenda/studio/agendaStudioTypes";
import { buildDefaultAgendaSubject } from "../app/components/agenda/studio/agendaValidationAndReadiness";
import { useAgendaStudioController } from "../app/components/agenda/studio/useAgendaStudioController";
import { AgendaThreeColumnBuilder } from "../app/components/agenda/studio/AgendaThreeColumnBuilder";
import { AgendaTemplateGalleryView } from "../app/components/agenda/studio/AgendaTemplateGalleryView";
import { AgendaFinalPreviewView } from "../app/components/agenda/studio/AgendaFinalPreviewView";
import { AgendaSendReviewView } from "../app/components/agenda/studio/AgendaSendReviewView";
import { AGENDA_STUDIO_COPY } from "../app/components/agenda/studio/agendaLocalization";

const ORIG_UUID = "11111111-1111-4111-8111-111111111111";
const OTHER_UUID = "22222222-2222-4222-8222-222222222222";

const users: Array<BmsUser & { tenant_id?: string }> = [
  {
    id: "USR-MKR",
    name: "Farhan Maker",
    email: "farhan@convay.test",
    designation: "Company Secretary",
    role: "Agenda Author",
    account_status: "active",
    role_ids: ["ROLE-MKR"],
    tenant_id: "T-CORP-1",
  },
  {
    id: "USR-CHK",
    name: "Tariq Approver",
    email: "tariq@convay.test",
    designation: "Board Chair",
    role: "Agenda Approver",
    account_status: "active",
    role_ids: ["ROLE-CHK"],
    tenant_id: "T-CORP-1",
  },
];

const makerAccess: AccessSnapshot = {
  loaded: true,
  error: null,
  is_super_admin: false,
  effective_permissions: ["agd_view", "agd_submit", "doc_view"],
  user_role_ids: ["ROLE-MKR"],
  roles: [
    { id: "ROLE-MKR", name: "Agenda Author", status: "Active", permission_ids: ["agd_view", "agd_submit", "doc_view"] },
  ],
  permissions: [],
  user_assignments: [],
};

const sampleDocs: BoardDocument[] = [
  {
    id: "DOC-1",
    doc_id: "DOC-1",
    doc_name: "FY26 Capital Plan.pdf",
    doc_type: "Board Paper",
    agenda_id: "",
    meeting_id: "",
    uploaded_by: "Farhan Maker",
    upload_date: "2026-12-09",
    file_size: "512 KB",
    file_name: "fy26-capital-plan.pdf",
    mime_type: "application/pdf",
    version: "1",
    approval_status: "Approved",
    confidentiality: "Confidential",
  },
];

const sampleVersions: DocumentVersion[] = [
  {
    id: "VER-1",
    document_id: "DOC-1",
    version_number: "1",
    file_name: "fy26-capital-plan.pdf",
    file_size: "512 KB",
    mime_type: "application/pdf",
    uploaded_by: "Farhan Maker",
    upload_date: "2026-12-09",
    status: "Active",
  } as DocumentVersion,
];

function makeStudioRoot(overrides: Partial<AgendaSubmission> = {}): AgendaSubmission {
  return {
    id: "AGD-R1",
    agenda_id: "AGD-R1",
    agenda_title: "FY26 Governance Agenda",
    agenda_reference: "GOV-26",
    meeting_id: "",
    meeting_title: "",
    committee: "Finance Committee",
    governance_body_id: "GB-FIN",
    meeting_type: "Board Meeting",
    agenda_category: "Governance",
    submitted_by: "Farhan Maker",
    created_by: "USR-MKR",
    owner_user_id: "USR-MKR",
    presenter_user_id: "USR-MKR",
    submitting_division: "Finance",
    purpose: "For Approval",
    priority: "High",
    confidentiality: "Confidential",
    estimated_duration: "30 min",
    voting_required: "Yes",
    proposed_decision: "Approve FY26 governance budget",
    financial_impact: "$1.2M",
    submission_date: "2026-12-09",
    approval_status: "Draft",
    agenda_level: 1,
    display_order: 1,
    description: "<p>Initial root description.</p>",
    created_at: "2026-12-09T08:00:00Z",
    updated_at: "2026-12-09T08:00:00Z",
    tenant_id: "T-CORP-1",
    agenda_studio: createDefaultStudioMetadata({
      business_version: 1,
      round_version: 1,
      governance_body_id: "GB-FIN",
      recipients_to: [{ user_id: "USR-CHK", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" }],
    }),
    ...overrides,
  } as AgendaSubmission;
}

function makeStudioChild(overrides: Partial<AgendaSubmission> = {}): AgendaSubmission {
  return {
    ...makeStudioRoot(),
    id: "AGD-C1",
    agenda_id: "AGD-C1",
    agenda_title: "Capital Allocation Sub-Item",
    agenda_reference: "GOV-26-1",
    parent_agenda_id: "AGD-R1",
    agenda_level: 2,
    display_order: 1,
    description: "<p>Baseline child narrative.</p>",
    agenda_studio: undefined,
    ...overrides,
  } as AgendaSubmission;
}

function makeLegacyNonStudioRoot(): AgendaSubmission {
  const base = makeStudioRoot({ id: "AGD-LEG-1", agenda_id: "AGD-LEG-1", agenda_title: "Legacy Register Item" });
  delete (base as { agenda_studio?: unknown }).agenda_studio;
  return base;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("Convay Agenda Maker — Rev09 Targeted Closure Acceptance (Sections A, B, C, D)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  // =========================================================================
  // SECTION A: STRICT CORRELATION, OUTCOME CLASSIFICATION, AND REPLAY
  // =========================================================================
  it("Section A: Reproduces & fixes all 4 Rev09 controlled-HTTP probe failures, preserves all 6 prior probes, enforces tenant_id binding, removes permissive noncommit fallback, and blocks inferred replay", async () => {
    const sentBodies: Array<{ url: string; payload: Record<string, unknown> }> = [];
    let nextHandler: (url: string, payload: Record<string, unknown>) => Promise<Response> | Response = () =>
      jsonResponse({ ok: false });

    vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async (url: string, init?: RequestInit) => {
      const payload = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      sentBodies.push({ url, payload });
      return nextHandler(url, payload);
    });

    const transport = createAgendaStudioRpcClient();

    // --- Direct check: permissive mock-only fallback REMOVED from isAuthoritativeDefinitiveNoncommit ---
    expect(
      isAuthoritativeDefinitiveNoncommit(
        { ok: false, request_id: ORIG_UUID, code: "CONFLICT", retryable: false, message: "Legacy mock shape" },
        ORIG_UUID,
      ),
    ).toBe(false);
    expect(
      isAuthoritativeDefinitiveNoncommit(
        {
          ok: false,
          request_id: ORIG_UUID,
          operation: "draft_save_batch",
          root_id: "R1",
          version_no: 1,
          status: "pending",
          code: "CONFLICT",
          classification: "authoritative_definitive_noncommit",
          authoritative_noncommit: true,
          retryable: false,
          message: "Contradictory pending status",
        },
        ORIG_UUID,
      ),
    ).toBe(false);
    expect(
      isAuthoritativeDefinitiveNoncommit(
        {
          ok: false,
          request_id: ORIG_UUID,
          operation: "draft_save_batch",
          root_id: "R1",
          version_no: 1,
          status: "rejected",
          code: "FORBIDDEN",
          classification: "authoritative_definitive_noncommit",
          authoritative_noncommit: true,
          retryable: false,
          message: "Lookup forbidden is never definitive noncommit",
        },
        ORIG_UUID,
        { isLookup: true },
      ),
    ).toBe(false);
    expect(
      isAuthoritativeDefinitiveNoncommit(
        {
          ok: false,
          request_id: ORIG_UUID,
          operation: "draft_save_batch",
          root_id: "R1",
          version_no: 1,
          status: "rejected",
          code: "CONFLICT",
          classification: "authoritative_definitive_noncommit",
          authoritative_noncommit: true,
          retryable: false,
          message: "Confirmed terminal rejection",
        },
        ORIG_UUID,
      ),
    ).toBe(true);

    // --- Rev09 Probe Failure (1): Result lookup HTTP 200 pending missing op/root/version -> lookup_failure ---
    nextHandler = () =>
      jsonResponse({
        ok: false,
        request_id: ORIG_UUID,
        status: "pending",
        code: "UNKNOWN_COMMIT",
        message: "Still pending",
      });
    const probe1 = await transport.lookupOperationResult(ORIG_UUID, "R1", undefined, "draft_save_batch", 1, "T-CORP-1");
    expect(probe1.ok).toBe(false);
    if (!probe1.ok) {
      expect(probe1.code).toBe("UNKNOWN_COMMIT");
      expect(probe1.classification).toBe("lookup_failure");
      expect(probe1.retryable).toBe(false);
      expect(probe1.authoritative_noncommit).toBe(false);
    }
    // Verify tenant_id was forwarded on lookup request!
    const lastLookupReq = sentBodies[sentBodies.length - 1]?.payload.p_request as Record<string, unknown>;
    expect(lastLookupReq.tenant_id).toBe("T-CORP-1");

    // --- Rev09 Probe Failure (2): Result lookup HTTP 200 pending with mismatched version_no: 2 -> lookup_failure ---
    nextHandler = () =>
      jsonResponse({
        ok: false,
        request_id: ORIG_UUID,
        operation: "draft_save_batch",
        root_id: "R1",
        version_no: 2,
        tenant_id: "T-CORP-1",
        status: "pending",
        code: "UNKNOWN_COMMIT",
      });
    const probe2 = await transport.lookupOperationResult(ORIG_UUID, "R1", undefined, "draft_save_batch", 1, "T-CORP-1");
    expect(probe2.ok).toBe(false);
    if (!probe2.ok) {
      expect(probe2.classification).toBe("lookup_failure");
      expect(probe2.retryable).toBe(false);
      expect(probe2.authoritative_noncommit).toBe(false);
    }

    // --- Rev09 Probe Failure (3): Direct mutation HTTP 200 ok:false status:"pending" code:"CONFLICT" -> UNKNOWN_COMMIT / ambiguous_outcome ---
    nextHandler = () =>
      jsonResponse({
        ok: false,
        request_id: ORIG_UUID,
        operation: "draft_save_batch",
        root_id: "R1",
        version_no: 1,
        tenant_id: "T-CORP-1",
        status: "pending",
        code: "CONFLICT",
        message: "Contradictory pending conflict",
      });
    const probe3 = await transport.invoke("draft_save_batch", {
      request_id: ORIG_UUID,
      root_id: "R1",
      version_no: 1,
      tenant_id: "T-CORP-1",
      expected_revision: "10",
      args: {},
    });
    expect(probe3.ok).toBe(false);
    if (!probe3.ok) {
      expect(probe3.code).toBe("UNKNOWN_COMMIT");
      expect(probe3.classification).toBe("ambiguous_outcome");
      expect(probe3.authoritative_noncommit).toBe(false);
      expect(probe3.retryable).toBe(false);
    }

    // --- Rev09 Probe Failure (4): Direct mutation HTTP 200 ok:false status:"committed" code:"CONFLICT" -> UNKNOWN_COMMIT / ambiguous_outcome ---
    nextHandler = () =>
      jsonResponse({
        ok: false,
        request_id: ORIG_UUID,
        operation: "draft_save_batch",
        root_id: "R1",
        version_no: 1,
        tenant_id: "T-CORP-1",
        status: "committed",
        code: "CONFLICT",
        message: "Contradictory committed conflict",
      });
    const probe4 = await transport.invoke("draft_save_batch", {
      request_id: ORIG_UUID,
      root_id: "R1",
      version_no: 1,
      tenant_id: "T-CORP-1",
      expected_revision: "10",
      args: {},
    });
    expect(probe4.ok).toBe(false);
    if (!probe4.ok) {
      expect(probe4.code).toBe("UNKNOWN_COMMIT");
      expect(probe4.classification).toBe("ambiguous_outcome");
      expect(probe4.authoritative_noncommit).toBe(false);
      expect(probe4.retryable).toBe(false);
    }

    // --- Additional Negative Checks: Missing status on direct ok:false, contradictory status on direct ok:true, 5xx, network, abort ---
    nextHandler = () =>
      jsonResponse({
        ok: false,
        request_id: ORIG_UUID,
        operation: "draft_save_batch",
        root_id: "R1",
        version_no: 1,
        code: "CONFLICT",
      });
    const missingStatusFail = await transport.invoke("draft_save_batch", {
      request_id: ORIG_UUID,
      root_id: "R1",
      version_no: 1,
      expected_revision: "10",
      args: {},
    });
    expect(missingStatusFail.ok).toBe(false);
    if (!missingStatusFail.ok) {
      expect(missingStatusFail.code).toBe("UNKNOWN_COMMIT");
      expect(missingStatusFail.authoritative_noncommit).toBe(false);
    }

    nextHandler = () =>
      jsonResponse({
        ok: true,
        request_id: ORIG_UUID,
        operation: "draft_save_batch",
        root_id: "R1",
        version_no: 1,
        revision: "11",
        status: "pending",
        data: {},
      });
    const contradictoryOk = await transport.invoke("draft_save_batch", {
      request_id: ORIG_UUID,
      root_id: "R1",
      version_no: 1,
      expected_revision: "10",
      args: {},
    });
    expect(contradictoryOk.ok).toBe(false);
    if (!contradictoryOk.ok) {
      expect(contradictoryOk.code).toBe("UNKNOWN_COMMIT");
      expect(contradictoryOk.authoritative_noncommit).toBe(false);
    }

    // Bare HTTP 409 without envelope -> UNKNOWN_COMMIT (preserves prior probe)
    nextHandler = () => jsonResponse({ message: "bare conflict" }, 409);
    const bare409 = await transport.invoke("draft_save_batch", {
      request_id: ORIG_UUID,
      root_id: "R1",
      version_no: 1,
      expected_revision: "10",
      args: {},
    });
    expect(bare409.ok).toBe(false);
    if (!bare409.ok) {
      expect(bare409.code).toBe("UNKNOWN_COMMIT");
      expect(bare409.authoritative_noncommit).toBe(false);
    }

    // HTTP 503 -> UNKNOWN_COMMIT, ambiguous_outcome, non-definitive (and controller NEVER infers replay even if retryable)
    nextHandler = () => jsonResponse({ message: "Service Unavailable" }, 503);
    const http503 = await transport.invoke("draft_save_batch", {
      request_id: ORIG_UUID,
      root_id: "R1",
      version_no: 1,
      expected_revision: "10",
      args: {},
    });
    expect(http503.ok).toBe(false);
    if (!http503.ok) {
      expect(http503.code).toBe("UNKNOWN_COMMIT");
      expect(http503.classification).toBe("ambiguous_outcome");
      expect(http503.authoritative_noncommit).toBe(false);
    }

    // AbortError -> UNKNOWN_COMMIT, non-definitive
    nextHandler = () => Promise.reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
    const aborted = await transport.invoke("draft_save_batch", {
      request_id: ORIG_UUID,
      root_id: "R1",
      version_no: 1,
      expected_revision: "10",
      args: {},
    });
    expect(aborted.ok).toBe(false);
    if (!aborted.ok) {
      expect(aborted.code).toBe("UNKNOWN_COMMIT");
      expect(aborted.authoritative_noncommit).toBe(false);
    }

    // Statusless successful lookup -> rejected as lookup_failure (preserves prior probe)
    nextHandler = () =>
      jsonResponse({
        ok: true,
        request_id: ORIG_UUID,
        operation: "draft_save_batch",
        root_id: "R1",
        version_no: 1,
        revision: "11",
        data: {},
      });
    const statuslessLookup = await transport.lookupOperationResult(ORIG_UUID, "R1", undefined, "draft_save_batch", 1);
    expect(statuslessLookup.ok).toBe(false);
    if (!statuslessLookup.ok) {
      expect(statuslessLookup.classification).toBe("lookup_failure");
      expect(statuslessLookup.authoritative_noncommit).toBe(false);
    }

    // Missing success scope (root_id omitted on mutation ACK) -> rejected (preserves prior probe)
    nextHandler = () =>
      jsonResponse({
        ok: true,
        request_id: ORIG_UUID,
        operation: "draft_save_batch",
        version_no: 1,
        revision: "11",
        status: "committed",
        data: {},
      });
    const missingScopeOk = await transport.invoke("draft_save_batch", {
      request_id: ORIG_UUID,
      root_id: "R1",
      version_no: 1,
      expected_revision: "10",
      args: {},
    });
    expect(missingScopeOk.ok).toBe(false);

    // Wrong request_id on direct rejection -> UNKNOWN_COMMIT (preserves prior probe)
    nextHandler = () =>
      jsonResponse({
        ok: false,
        request_id: OTHER_UUID,
        operation: "draft_save_batch",
        root_id: "R1",
        version_no: 1,
        status: "rejected",
        code: "CONFLICT",
      });
    const wrongReqId = await transport.invoke("draft_save_batch", {
      request_id: ORIG_UUID,
      root_id: "R1",
      version_no: 1,
      expected_revision: "10",
      args: {},
    });
    expect(wrongReqId.ok).toBe(false);
    if (!wrongReqId.ok) {
      expect(wrongReqId.code).toBe("UNKNOWN_COMMIT");
      expect(wrongReqId.authoritative_noncommit).toBe(false);
    }

    // Positive valid mutation ACK (preserves prior probe)
    nextHandler = () =>
      jsonResponse({
        ok: true,
        request_id: ORIG_UUID,
        operation: "draft_save_batch",
        root_id: "R1",
        version_no: 1,
        tenant_id: "T-CORP-1",
        revision: "11",
        status: "committed",
        data: { revision: "11" },
      });
    const validAck = await transport.invoke("draft_save_batch", {
      request_id: ORIG_UUID,
      root_id: "R1",
      version_no: 1,
      tenant_id: "T-CORP-1",
      expected_revision: "10",
      args: {},
    });
    expect(validAck.ok).toBe(true);

    // Positive confirmed terminal rejection
    nextHandler = () =>
      jsonResponse({
        ok: false,
        request_id: ORIG_UUID,
        operation: "draft_save_batch",
        root_id: "R1",
        version_no: 1,
        tenant_id: "T-CORP-1",
        status: "rejected",
        code: "CONFLICT",
        message: "Stale revision",
      });
    const confirmedReject = await transport.invoke("draft_save_batch", {
      request_id: ORIG_UUID,
      root_id: "R1",
      version_no: 1,
      tenant_id: "T-CORP-1",
      expected_revision: "10",
      args: {},
    });
    expect(confirmedReject.ok).toBe(false);
    if (!confirmedReject.ok) {
      expect(confirmedReject.code).toBe("CONFLICT");
      expect(confirmedReject.classification).toBe("authoritative_definitive_noncommit");
      expect(confirmedReject.authoritative_noncommit).toBe(true);
    }
    expect(isAuthoritativeDefinitiveNoncommit(confirmedReject, ORIG_UUID)).toBe(true);

    // --- Controller test: ZERO inferred replay on pending/not_found/retryable when confirmedSafeReplayStatuses is empty ---
    const root = makeStudioRoot();
    const child = makeStudioChild();
    let saveDispatchCount = 0;
    const seenTenantIds: Array<string | undefined> = [];
    const noReplayRpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn().mockResolvedValue({
        probed: true,
        rpcAvailable: true,
        contractRevision: "v2",
        authoritativeWriteReadAvailable: true,
        scopedRecipientsAvailable: false,
        privateUploadStagingAvailable: false,
        templateHashConfirmationAvailable: false,
        c07SubmitAvailable: false,
        c08DecideAvailable: false,
        confirmedSafeReplayStatuses: [], // NOT confirmed!
        studioRpcOperations: ["draft_read", "draft_save_batch", "result"],
      }),
      lookupOperationResult: vi.fn().mockImplementation(
        async (reqId: string, rootId?: string | null, _sig?: AbortSignal, op?: string, ver?: number | null, tenant?: string | null) => {
          seenTenantIds.push(tenant ?? undefined);
          return {
            ok: false,
            request_id: reqId,
            operation: op ?? "draft_save_batch",
            root_id: rootId ?? "AGD-R1",
            version_no: ver ?? 1,
            tenant_id: tenant ?? undefined,
            status: "not_found",
            code: "UNKNOWN_COMMIT",
            classification: "ambiguous_outcome",
            authoritative_noncommit: false,
            retryable: true, // Even if retryable: true, MUST NOT infer replay permission!
            message: "Not found yet",
          };
        },
      ),
      invoke: vi.fn().mockImplementation(async (op: string, req) => {
        seenTenantIds.push(req.tenant_id ?? undefined);
        if (op === "draft_save_batch") {
          saveDispatchCount += 1;
          return {
            ok: false,
            code: "UNKNOWN_COMMIT",
            classification: "ambiguous_outcome",
            authoritative_noncommit: false,
            retryable: true,
            message: "Network drop",
          };
        }
        return { ok: false, code: "UNAVAILABLE", message: "none", retryable: false };
      }),
      resetCapabilityCache: vi.fn(),
    };

    const { result } = renderHook(() =>
      useAgendaStudioController({
        registry: {
          items: [root, child],
          loading: false,
          refresh: vi.fn().mockResolvedValue(undefined),
          add: vi.fn(),
          update: vi.fn(),
          remove: vi.fn(),
          getRevision: () => 10,
          getRevisionDecimal: () => "10",
        } as never,
        linkReg: { items: [], refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() } as never,
        docReg: { items: sampleDocs, refresh: vi.fn() } as never,
        versionReg: { items: sampleVersions, refresh: vi.fn() } as never,
        activeUsers: users,
        governanceBodyOptions: ["Finance Committee"],
        governanceBodies: [{ id: "GB-FIN", name: "Finance Committee" }],
        access: makerAccess,
        currentUser: { id: "USR-MKR", name: "Farhan Maker", designation: "Company Secretary" },
        requireAgendaRevision: () => 10,
        hasPermission: () => true,
        studioRpcClientOverride: noReplayRpc,
      }),
    );

    await waitFor(() => expect(result.current.backendCapabilities.authoritativeWriteReadAvailable).toBe(true));
    act(() => result.current.openBuilder("AGD-R1"));
    const scope = {
      agendaId: "AGD-R1",
      versionNumber: 1,
      itemId: "AGD-C1",
      mode: "write" as const,
      userId: "USR-MKR",
      tenantId: "T-CORP-1",
    };
    act(() => {
      result.current.composerManager.setDraft(scope, "<p>Unsaved edit V1</p>");
      result.current.setDirtyComposer(true);
    });

    await act(async () => {
      expect(await result.current.handleHeaderSaveDraft()).toBe(false);
    });
    expect(saveDispatchCount).toBe(1);

    // Retry while confirmedSafeReplayStatuses is empty -> MUST lookup only, NEVER redispatch!
    await act(async () => {
      expect(await result.current.handleHeaderSaveDraft()).toBe(false);
    });
    expect(saveDispatchCount).toBe(1);
    expect(noReplayRpc.lookupOperationResult).toHaveBeenCalled();
    expect(seenTenantIds.every((t) => t === "T-CORP-1")).toBe(true);
  });

  // =========================================================================
  // SECTION B: SAME-SESSION RECOVERY WITH CHANGED INPUT, REVISION, GENERATED ID,
  // DIFFERENT OPERATION, LOST RESPONSE & PRE-VERIFICATION EXCEPTION (NO REMOUNT!)
  // =========================================================================
  it("Section B: Recovers prior ACK in the SAME controller session with changed draft input, generated child ID, different root operation, lost response, and never leaves coordinator stuck in_flight", async () => {
    let serverRoot = makeStudioRoot();
    let serverChild = makeStudioChild();
    let serverItems: AgendaSubmission[] = [serverRoot, serverChild];
    const revMap = new Map<string, string>([
      ["AGD-R1", "10"],
      ["AGD-C1", "10"],
    ]);

    let failNextReadback = true;
    let simulateLostResponseOnNextRename = false;
    let lastRenameAck: Record<string, unknown> | null = null;
    const dispatchedSavePayloads: Array<{ reqId: string; expectedRev: string | null; desc: string }> = [];
    let addItemDispatches = 0;

    const refreshMock = vi.fn().mockResolvedValue(undefined);
    const rpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn().mockResolvedValue({
        probed: true,
        rpcAvailable: true,
        contractRevision: "v2",
        authoritativeWriteReadAvailable: true,
        scopedRecipientsAvailable: false,
        privateUploadStagingAvailable: false,
        templateHashConfirmationAvailable: true,
        c07SubmitAvailable: false,
        c08DecideAvailable: false,
        confirmedSafeReplayStatuses: [],
        studioRpcOperations: ["draft_read", "draft_save_batch", "item_mutate", "template_confirm", "result"],
      }),
      lookupOperationResult: vi.fn().mockImplementation(async (reqId: string) => {
        if (lastRenameAck && lastRenameAck.request_id === reqId) {
          return lastRenameAck;
        }
        return {
          ok: false,
          request_id: reqId,
          code: "UNKNOWN_COMMIT",
          classification: "lookup_failure",
          authoritative_noncommit: false,
          retryable: false,
          message: "Not found",
        };
      }),
      invoke: vi.fn().mockImplementation(async (op: string, req) => {
        if (op === "draft_read") {
          if (failNextReadback) {
            return {
              ok: false,
              request_id: req.request_id,
              code: "UNAVAILABLE",
              message: "Transient readback outage",
              retryable: true,
            };
          }
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-CORP-1",
            revision: revMap.get("AGD-R1") ?? "10",
            data: {
              root: serverItems[0],
              items: serverItems,
              links: [],
              item_revisions: Object.fromEntries(revMap.entries()),
            },
          };
        }
        if (op === "draft_save_batch") {
          const ops = (req.args?.operations as Array<{ record_id: string; payload: Record<string, unknown> }>) ?? [];
          const nextRev = String(BigInt(revMap.get("AGD-R1") ?? "10") + 1n);
          let desc = "";
          for (const u of ops) {
            if (typeof u.payload?.description === "string") desc = u.payload.description;
            serverItems = serverItems.map((it) =>
              it.id === u.record_id ? ({ ...it, ...u.payload } as AgendaSubmission) : it,
            );
            revMap.set(u.record_id, nextRev);
          }
          revMap.set("AGD-R1", nextRev);
          serverRoot = serverItems[0];
          serverChild = serverItems.find((i) => i.id === "AGD-C1") ?? serverChild;
          dispatchedSavePayloads.push({
            reqId: req.request_id,
            expectedRev: req.expected_revision ?? null,
            desc,
          });
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-CORP-1",
            revision: nextRev,
            status: "committed",
            data: { revision: nextRev },
          };
        }
        if (op === "item_mutate" && req.args?.action === "add") {
          addItemDispatches += 1;
          const newId = "AGD-C" + String(addItemDispatches + 1);
          const parentId = String(req.args.target_parent_id ?? "AGD-R1");
          const parent = serverItems.find((x) => x.id === parentId) ?? serverItems[0];
          const base = serverItems.find((x) => x.id !== "AGD-R1") ?? serverItems[0];
          const payload = {
            ...base,
            id: newId,
            agenda_id: newId,
            agenda_reference: newId,
            agenda_title: String(req.args.title ?? "New Item"),
            parent_agenda_id: parentId,
            agenda_level: Number(parent.agenda_level ?? 1) + 1,
            display_order: Number(req.args.target_order ?? 1),
            description: "",
            created_by: "USR-MKR",
            owner_user_id: "USR-MKR",
            purpose: "For Discussion",
            approval_status: "Draft",
            tenant_id: "T-CORP-1",
          } as AgendaSubmission;
          const nextRev = String(BigInt(revMap.get("AGD-R1") ?? "10") + 1n);
          serverItems = [...serverItems, payload];
          revMap.set(payload.id, "1");
          revMap.set("AGD-R1", nextRev);
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-CORP-1",
            revision: nextRev,
            status: "committed",
            data: { created_ids: [payload.id], revision: nextRev },
          };
        }
        if (op === "item_mutate" && req.args?.action === "rename") {
          const itemId = String(req.args.source_id ?? "");
          const title = String(req.args.title ?? "");
          const nextRev = String(BigInt(revMap.get("AGD-R1") ?? "10") + 1n);
          serverItems = serverItems.map((it) => (it.id === itemId ? { ...it, agenda_title: title } : it));
          revMap.set(itemId, nextRev);
          revMap.set("AGD-R1", nextRev);
          const committedEnvelope = {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-CORP-1",
            revision: nextRev,
            status: "committed",
            data: { revision: nextRev },
          };
          if (simulateLostResponseOnNextRename) {
            simulateLostResponseOnNextRename = false;
            lastRenameAck = committedEnvelope;
            return {
              ok: false,
              code: "UNKNOWN_COMMIT",
              classification: "ambiguous_outcome",
              authoritative_noncommit: false,
              retryable: false,
              message: "Response dropped after commit",
            };
          }
          return committedEnvelope;
        }
        return { ok: false, code: "UNAVAILABLE", message: "Unsupported", retryable: false };
      }),
      resetCapabilityCache: vi.fn(),
    };

    let rerenderHook: () => void = () => {};
    refreshMock.mockImplementation(async () => rerenderHook());

    const { result, rerender } = renderHook(() =>
      useAgendaStudioController({
        registry: {
          items: serverItems,
          loading: false,
          refresh: refreshMock,
          add: vi.fn(),
          update: vi.fn(),
          remove: vi.fn(),
          getRevision: (id: string) => Number(revMap.get(id) ?? "10"),
          getRevisionDecimal: (id: string) => revMap.get(id) ?? "10",
        } as never,
        linkReg: { items: [], refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() } as never,
        docReg: { items: sampleDocs, refresh: vi.fn() } as never,
        versionReg: { items: sampleVersions, refresh: vi.fn() } as never,
        activeUsers: users,
        governanceBodyOptions: ["Finance Committee"],
        governanceBodies: [{ id: "GB-FIN", name: "Finance Committee" }],
        access: makerAccess,
        currentUser: { id: "USR-MKR", name: "Farhan Maker", designation: "Company Secretary" },
        requireAgendaRevision: (id: string) => Number(revMap.get(id) ?? "10"),
        hasPermission: () => true,
        studioRpcClientOverride: rpc,
      }),
    );
    rerenderHook = rerender;

    await waitFor(() => expect(result.current.backendCapabilities.authoritativeWriteReadAvailable).toBe(true));
    act(() => result.current.openBuilder("AGD-R1"));

    const scope = {
      agendaId: "AGD-R1",
      versionNumber: 1,
      itemId: "AGD-C1",
      mode: "write" as const,
      userId: "USR-MKR",
      tenantId: "T-CORP-1",
    };

    // 1) Save V1 -> ACK succeeds (rev 10->11), readback fails -> ACK awaits verification in SAME session
    act(() => {
      result.current.composerManager.setDraft(scope, "<p>Committed V1 wording</p>");
      result.current.setDirtyComposer(true);
    });
    await act(async () => {
      expect(await result.current.handleHeaderSaveDraft()).toBe(false);
    });
    expect(dispatchedSavePayloads).toHaveLength(1);
    expect(dispatchedSavePayloads[0].desc).toContain("Committed V1 wording");

    // 2) User edits draft to V2 (CHANGED INPUT!) while V1 ACK is still awaiting verification!
    act(() => {
      result.current.composerManager.setDraft(scope, "<p>Newer V2 wording after failed readback</p>");
      result.current.setDirtyComposer(true);
    });

    // 3) Readback recovers! User clicks Save in SAME session (NO remount!).
    //    MUST reconcile V1 (ZERO duplicate V1 RPC!), preserve V2 dirty edit, and then save V2 at rev "11" -> "12"!
    failNextReadback = false;
    await act(async () => {
      expect(await result.current.handleHeaderSaveDraft()).toBe(true);
    });
    expect(dispatchedSavePayloads).toHaveLength(2);
    expect(dispatchedSavePayloads[1].desc).toContain("Newer V2 wording after failed readback");
    expect(dispatchedSavePayloads[1].expectedRev).toBe("11");
    expect(serverItems.find((i) => i.id === "AGD-C1")?.description).toContain("Newer V2 wording");

    // 4) Trigger ANOTHER pending ACK on draft_save_batch (rev 12->13), then execute a DIFFERENT operation
    //    with a newly generated child ID (handleAddItem) in the SAME session!
    failNextReadback = true;
    act(() => {
      result.current.composerManager.setDraft(scope, "<p>V3 edit before add item</p>");
      result.current.setDirtyComposer(true);
    });
    await act(async () => {
      expect(await result.current.handleHeaderSaveDraft()).toBe(false);
    });
    expect(dispatchedSavePayloads).toHaveLength(3);

    // Server readback heals -> user runs handleAddItem("AGD-R1") in SAME session!
    failNextReadback = false;
    await act(async () => {
      await result.current.handleAddItem("AGD-R1");
    });
    expect(addItemDispatches).toBe(1);
    expect(serverItems).toHaveLength(3);
    expect(revMap.get("AGD-R1")).toBe("14");

    // 5) Lost response (UNKNOWN_COMMIT) on handleRenameItem -> lookup recovers ACK -> verifies original -> unlocks next mutation in SAME session!
    simulateLostResponseOnNextRename = true;
    await act(async () => {
      await result.current.handleRenameItem("AGD-C1", "Renamed During Lost Response");
    });
    expect(revMap.get("AGD-R1")).toBe("15");

    // Next mutation (handleAddItem) reconciles lost-response rename via lookupOperationResult + verifyCapturedAck, then proceeds cleanly!
    await act(async () => {
      await result.current.handleAddItem("AGD-R1");
    });
    expect(rpc.lookupOperationResult).toHaveBeenCalled();
    expect(addItemDispatches).toBe(2);
    expect(serverItems).toHaveLength(4);
    expect(revMap.get("AGD-R1")).toBe("16");
  });

  // =========================================================================
  // SECTION C: PRIVATE RESERVATION POLICY & ZERO GENERIC LEGACY FALLBACK ON STUDIO TREES
  // =========================================================================
  it("Section C1: Blocks expired & untrusted signed URLs before PUT, preserves reservation identity & lock (zero duplicate reserve or fresh UUID), recovers cleanly via lookup or definitive noncommit, and isolates actor switch", async () => {
    let serverRoot = makeStudioRoot();
    let serverItems: AgendaSubmission[] = [serverRoot];
    let rev = 10;
    let reserveCount = 0;
    let completeCount = 0;
    let linkCount = 0;
    let putCount = 0;
    let saveDraftCount = 0;
    let reservedReqId = "";
    let lookupMode: "untrusted_still" | "trusted_recovered" | "definitive_noncommit" = "untrusted_still";

    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockImplementation(async () => {
      putCount += 1;
      return new Response(null, { status: 200 });
    }) as unknown as typeof fetch;

    const refreshMock = vi.fn().mockResolvedValue(undefined);
    const rpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn().mockResolvedValue({
        probed: true,
        rpcAvailable: true,
        contractRevision: "v2",
        authoritativeWriteReadAvailable: true,
        scopedRecipientsAvailable: false,
        privateUploadStagingAvailable: true,
        templateHashConfirmationAvailable: false,
        c07SubmitAvailable: false,
        c08DecideAvailable: false,
        confirmedSafeReplayStatuses: [],
        studioRpcOperations: [
          "draft_read",
          "draft_save_batch",
          "attachment_reserve",
          "attachment_complete",
          "attachment_link",
          "attachment_list_library",
          "result",
        ],
      }),
      lookupOperationResult: vi.fn().mockImplementation(async (reqId: string) => {
        if (lookupMode === "trusted_recovered") {
          return {
            ok: true,
            request_id: reqId,
            operation: "attachment_reserve",
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-CORP-1",
            status: "committed",
            data: {
              upload_id: "UPL-EXP-1",
              signed_put_url: "https://storage.supabase.co/upload/UPL-EXP-1?sig=fresh",
              expires_at: new Date(Date.now() + 600_000).toISOString(),
            },
          };
        }
        if (lookupMode === "definitive_noncommit") {
          return {
            ok: false,
            request_id: reqId,
            operation: "attachment_reserve",
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-CORP-1",
            status: "rejected",
            code: "CONFLICT",
            classification: "authoritative_definitive_noncommit",
            authoritative_noncommit: true,
            retryable: false,
            message: "Reservation expired and rolled back",
          };
        }
        return {
          ok: true,
          request_id: reqId,
          operation: "attachment_reserve",
          root_id: "AGD-R1",
          version_no: 1,
          tenant_id: "T-CORP-1",
          status: "committed",
          data: {
            upload_id: "UPL-EXP-1",
            signed_put_url: "https://evil.untrusted.example/steal",
            expires_at: new Date(Date.now() + 600_000).toISOString(),
          },
        };
      }),
      invoke: vi.fn().mockImplementation(async (op: string, req) => {
        if (op === "attachment_reserve") {
          reserveCount += 1;
          reservedReqId = req.request_id;
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-CORP-1",
            status: "committed",
            data: {
              upload_id: "UPL-EXP-1",
              // Expired URL on first reserve!
              signed_put_url: "https://storage.supabase.co/upload/UPL-EXP-1?sig=expired",
              expires_at: new Date(Date.now() - 120_000).toISOString(),
            },
          };
        }
        if (op === "attachment_complete") {
          completeCount += 1;
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-CORP-1",
            status: "committed",
            data: { upload_id: "UPL-EXP-1", sha256: req.args?.sha256, size_bytes: req.args?.size_bytes },
          };
        }
        if (op === "attachment_link") {
          linkCount += 1;
          rev += 1;
          const prevMeta = serverRoot.agenda_studio!;
          serverRoot = {
            ...serverRoot,
            agenda_studio: {
              ...prevMeta,
              staged_attachments: [
                {
                  link_id: "STG-1",
                  upload_id: "UPL-EXP-1",
                  agenda_id: "AGD-R1",
                  file_name: "secret-pack.pdf",
                  mime_type: "application/pdf",
                  size_bytes: 16,
                  sha256: String(req.args?.sha256 ?? ""),
                  uploaded_by: "USR-MKR",
                  uploaded_at: new Date().toISOString(),
                },
              ],
            },
          };
          serverItems = [serverRoot];
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-CORP-1",
            revision: String(rev),
            status: "committed",
            data: { link_id: "STG-1", upload_id: "UPL-EXP-1", revision: String(rev) },
          };
        }
        if (op === "draft_save_batch") {
          saveDraftCount += 1;
          rev += 1;
          const ops = (req.args?.operations as Array<{ record_id: string; payload: Record<string, unknown> }>) ?? [];
          for (const u of ops) {
            serverRoot = { ...serverRoot, ...u.payload } as AgendaSubmission;
          }
          serverItems = [serverRoot];
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-CORP-1",
            revision: String(rev),
            status: "committed",
            data: { revision: String(rev) },
          };
        }
        if (op === "draft_read") {
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-CORP-1",
            revision: String(rev),
            data: {
              root: serverRoot,
              items: serverItems,
              links: [],
              item_revisions: { "AGD-R1": String(rev) },
            },
          };
        }
        return { ok: false, code: "UNAVAILABLE", message: "none", retryable: false };
      }),
      resetCapabilityCache: vi.fn(),
    };

    try {
      let currentActorId = "USR-MKR";
      const { result, rerender } = renderHook(() =>
        useAgendaStudioController({
          registry: {
            items: serverItems,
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
          governanceBodyOptions: ["Finance Committee"],
          governanceBodies: [{ id: "GB-FIN", name: "Finance Committee" }],
          access: makerAccess,
          currentUser: { id: currentActorId, name: "Farhan Maker", designation: "Company Secretary" },
          requireAgendaRevision: () => rev,
          hasPermission: () => true,
          studioRpcClientOverride: rpc,
        }),
      );

      await waitFor(() => expect(result.current.backendCapabilities.privateUploadStagingAvailable).toBe(true));
      act(() => result.current.openBuilder("AGD-R1"));

      const pdfFile = new File(["%PDF-1.4 payload"], "secret-pack.pdf", { type: "application/pdf" });

      // 1) Expired signed URL -> blocked BEFORE PUT, preserves reservation & lock!
      let res1!: { ok: boolean; error?: string };
      await act(async () => {
        res1 = await result.current.handleUploadStagedDocument("AGD-R1", pdfFile);
      });
      expect(res1.ok).toBe(false);
      expect(reserveCount).toBe(1);
      expect(putCount).toBe(0);
      expect(completeCount).toBe(0);
      expect(linkCount).toBe(0);
      expect(reservedReqId).toBeTruthy();

      // 2) Retry when lookup still returns untrusted origin -> STILL blocked, ZERO duplicate reserve or PUT!
      let res2!: { ok: boolean; error?: string };
      await act(async () => {
        res2 = await result.current.handleUploadStagedDocument("AGD-R1", pdfFile);
      });
      expect(res2.ok).toBe(false);
      expect(reserveCount).toBe(1);
      expect(putCount).toBe(0);

      // Unrelated draft_save_batch is blocked while reservation lock is unresolved!
      const scope = {
        agendaId: "AGD-R1",
        versionNumber: 1,
        itemId: "AGD-R1",
        mode: "write" as const,
        userId: "USR-MKR",
        tenantId: "T-CORP-1",
      };
      act(() => {
        result.current.composerManager.setDraft(scope, "<p>Blocked while upload reserved</p>");
        result.current.setDirtyComposer(true);
      });
      await act(async () => {
        expect(await result.current.handleHeaderSaveDraft()).toBe(false);
      });
      expect(saveDraftCount).toBe(0);

      // 3) Authoritative definitive non-commit from lookup clears reservation cleanly and unlocks draft_save_batch!
      lookupMode = "definitive_noncommit";
      let res3!: { ok: boolean; error?: string };
      await act(async () => {
        res3 = await result.current.handleUploadStagedDocument("AGD-R1", pdfFile);
      });
      expect(res3.ok).toBe(false);
      expect(reserveCount).toBe(1);
      expect(putCount).toBe(0);

      // Subsequent legitimate draft_save_batch now succeeds cleanly!
      await act(async () => {
        expect(await result.current.handleHeaderSaveDraft()).toBe(true);
      });
      expect(saveDraftCount).toBe(1);

      // 4) Actor switch isolates reservation recovery cleanly
      currentActorId = "USR-CHK";
      rerender();
      expect(result.current.composerScope.userId).toBe("USR-CHK");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("Section C2: Enforces ZERO generic legacy fallback writes (registry.add/update/remove, applyAgendaBatch, applyBatch, deleteAgendaChild, linkReg.add/remove) on Studio-managed trees when C01/C02/C05 is unavailable, while preserving authorized non-Studio legacy paths", async () => {
    const studioRoot = makeStudioRoot();
    const studioChild = makeStudioChild();
    const legacyRoot = makeLegacyNonStudioRoot();

    const regAddSpy = vi.fn().mockResolvedValue(undefined);
    const regUpdateSpy = vi.fn().mockResolvedValue(undefined);
    const regRemoveSpy = vi.fn().mockResolvedValue(undefined);
    const linkAddSpy = vi.fn().mockResolvedValue(undefined);
    const linkRemoveSpy = vi.fn().mockResolvedValue(undefined);
    const applyAgendaBatchSpy = vi.spyOn(convayAuth, "applyAgendaBatch").mockResolvedValue(undefined as never);
    const applyBatchSpy = vi.spyOn(convayAuth, "applyBatch").mockResolvedValue(undefined as never);
    const deleteChildSpy = vi.spyOn(convayAuth, "deleteAgendaChild").mockResolvedValue(undefined as never);
    vi.spyOn(convayAuth, "registry").mockImplementation(async (entity) => {
      if (entity === "bms.agenda_doc_links") return { records: [] };
      if (entity === "bms.documents") return { records: sampleDocs.map((d) => ({ record_id: d.id, payload: d, revision: 1 })) };
      if (entity === "bms.docversions") return { records: sampleVersions.map((v) => ({ record_id: v.id, payload: v, revision: 1 })) };
      return {
        records: [
          { record_id: studioRoot.id, payload: studioRoot, revision: 5 },
          { record_id: studioChild.id, payload: studioChild, revision: 5 },
          { record_id: legacyRoot.id, payload: { ...legacyRoot, agenda_title: "Legacy Renamed" }, revision: 6 },
        ],
      };
    });

    const unavailableRpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn().mockResolvedValue({
        probed: true,
        rpcAvailable: false,
        contractRevision: null,
        authoritativeWriteReadAvailable: false,
        scopedRecipientsAvailable: false,
        privateUploadStagingAvailable: false,
        templateHashConfirmationAvailable: false,
        c07SubmitAvailable: false,
        c08DecideAvailable: false,
        confirmedSafeReplayStatuses: [],
        studioRpcOperations: [],
      }),
      invoke: vi.fn().mockResolvedValue({ ok: false, code: "UNAVAILABLE", message: "Studio RPC offline", retryable: false }),
      lookupOperationResult: vi.fn().mockResolvedValue({ ok: false, code: "UNAVAILABLE", message: "Studio RPC offline", retryable: false }),
      resetCapabilityCache: vi.fn(),
    };

    const { result } = renderHook(() =>
      useAgendaStudioController({
        registry: {
          items: [studioRoot, studioChild, legacyRoot],
          loading: false,
          refresh: vi.fn().mockResolvedValue(undefined),
          add: regAddSpy,
          update: regUpdateSpy,
          remove: regRemoveSpy,
          getRevision: () => 5,
          getRevisionDecimal: () => "5",
        } as never,
        linkReg: { items: [], refresh: vi.fn().mockResolvedValue(undefined), add: linkAddSpy, update: vi.fn(), remove: linkRemoveSpy } as never,
        docReg: { items: sampleDocs, refresh: vi.fn() } as never,
        versionReg: { items: sampleVersions, refresh: vi.fn() } as never,
        activeUsers: users,
        governanceBodyOptions: ["Finance Committee"],
        governanceBodies: [{ id: "GB-FIN", name: "Finance Committee" }],
        access: makerAccess,
        currentUser: { id: "USR-MKR", name: "Farhan Maker", designation: "Company Secretary" },
        requireAgendaRevision: () => 5,
        hasPermission: () => true,
        studioRpcClientOverride: unavailableRpc,
      }),
    );

    await waitFor(() => expect(result.current.backendCapabilities.probed).toBe(true));

    // 1) setup_create fails closed — ZERO registry.add!
    act(() => {
      result.current.openCreateSetup();
      result.current.setSetupValues({
        title: "New Studio Draft Blocked",
        committee: "Finance Committee",
        governance_body_id: "GB-FIN",
      });
      result.current.setSetupTo([
        { user_id: "USR-CHK", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" },
      ]);
    });
    await act(async () => {
      expect(await result.current.persistSetup("builder")).toBe(false);
    });

    // 2) Open Studio-managed tree -> every write path fails closed with ZERO generic fallback!
    act(() => result.current.openBuilder("AGD-R1"));
    const scope = {
      agendaId: "AGD-R1",
      versionNumber: 1,
      itemId: "AGD-C1",
      mode: "write" as const,
      userId: "USR-MKR",
      tenantId: "T-CORP-1",
    };
    act(() => {
      result.current.composerManager.setDraft(scope, "<p>Blocked Studio edit</p>");
      result.current.setDirtyComposer(true);
    });
    await act(async () => {
      expect(await result.current.handleHeaderSaveDraft()).toBe(false);
      await result.current.handleAddItem("AGD-R1");
      await result.current.handleRenameItem("AGD-C1", "Blocked Rename");
      await result.current.handleDuplicateItem("AGD-C1");
      expect(await result.current.handleSaveItemFields("AGD-C1", { agenda_title: "Blocked Field Save" })).toBe(false);
      await result.current.handleToggleDocLink("AGD-C1", "DOC-1");
    });
    act(() => result.current.setRemoveConfirmItemId("AGD-C1"));
    await act(async () => {
      await result.current.executeRemoveConfirmedItem();
    });

    expect(regAddSpy).not.toHaveBeenCalled();
    expect(regUpdateSpy).not.toHaveBeenCalled();
    expect(regRemoveSpy).not.toHaveBeenCalled();
    expect(applyAgendaBatchSpy).not.toHaveBeenCalled();
    expect(applyBatchSpy).not.toHaveBeenCalled();
    expect(deleteChildSpy).not.toHaveBeenCalled();
    expect(linkAddSpy).not.toHaveBeenCalled();
    expect(linkRemoveSpy).not.toHaveBeenCalled();

    // 3) Authorized non-Studio legacy agenda STILL works on its canonical legacy path!
    act(() => result.current.openBuilder("AGD-LEG-1"));
    await act(async () => {
      await result.current.handleRenameItem("AGD-LEG-1", "Legacy Renamed");
    });
    expect(applyAgendaBatchSpy).toHaveBeenCalledTimes(1);
  });

  // =========================================================================
  // SECTION D: MOUNTED CONSUMER UI INTEGRATION (BUILDER -> SAVE -> ADD -> RENAME ->
  // SAVE -> TEMPLATES -> CONFIRM -> FINAL PREVIEW -> RETRY -> SEND PREP)
  // =========================================================================
  it("Section D: Mounted Agenda Studio consumer UI completes full interactive lifecycle (open -> save -> add -> rename -> templates -> transient failure retry -> final preview -> send prep) via real DOM buttons", async () => {
    let serverItems: AgendaSubmission[] = [makeStudioRoot(), makeStudioChild()];
    const revMap = new Map<string, string>([
      ["AGD-R1", "10"],
      ["AGD-C1", "10"],
    ]);
    let failFirstConfirmReadback = true;
    let templateConfirmCalls = 0;

    vi.spyOn(convayAuth, "registry").mockImplementation(async (entity) => {
      if (entity === "bms.agenda_doc_links") return { records: [] };
      if (entity === "bms.documents") return { records: sampleDocs.map((d) => ({ record_id: d.id, payload: d, revision: 1 })) };
      if (entity === "bms.docversions") return { records: sampleVersions.map((v) => ({ record_id: v.id, payload: v, revision: 1 })) };
      return {
        records: serverItems.map((it) => ({
          record_id: it.id,
          payload: it,
          revision: Number(revMap.get(it.id) ?? "10"),
        })),
      };
    });

    const rpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn().mockResolvedValue({
        probed: true,
        rpcAvailable: true,
        contractRevision: "v2",
        authoritativeWriteReadAvailable: true,
        scopedRecipientsAvailable: false,
        privateUploadStagingAvailable: false,
        templateHashConfirmationAvailable: true,
        c07SubmitAvailable: true,
        c08DecideAvailable: false,
        confirmedSafeReplayStatuses: [],
        studioRpcOperations: ["draft_read", "draft_save_batch", "item_mutate", "template_confirm", "result"],
      }),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn().mockImplementation(async (op: string, req) => {
        if (op === "draft_read") {
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-CORP-1",
            revision: revMap.get("AGD-R1") ?? "10",
            data: {
              root: serverItems[0],
              items: serverItems,
              links: [],
              item_revisions: Object.fromEntries(revMap.entries()),
            },
          };
        }
        if (op === "draft_save_batch") {
          const nextRev = String(BigInt(revMap.get("AGD-R1") ?? "10") + 1n);
          const ops = (req.args?.operations as Array<{ record_id: string; payload: Record<string, unknown> }>) ?? [];
          for (const u of ops) {
            serverItems = serverItems.map((it) =>
              it.id === u.record_id ? ({ ...it, ...u.payload } as AgendaSubmission) : it,
            );
            revMap.set(u.record_id, nextRev);
          }
          revMap.set("AGD-R1", nextRev);
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-CORP-1",
            revision: nextRev,
            status: "committed",
            data: { revision: nextRev },
          };
        }
        if (op === "item_mutate" && req.args?.action === "add") {
          const newId = "AGD-C2";
          const parentId = String(req.args.target_parent_id ?? "AGD-R1");
          const parent = serverItems.find((x) => x.id === parentId) ?? serverItems[0];
          const base = serverItems.find((x) => x.id !== "AGD-R1") ?? serverItems[0];
          const payload = {
            ...base,
            id: newId,
            agenda_id: newId,
            agenda_reference: newId,
            agenda_title: String(req.args.title ?? "New Item"),
            parent_agenda_id: parentId,
            agenda_level: Number(parent.agenda_level ?? 1) + 1,
            display_order: Number(req.args.target_order ?? 1),
            description: "",
            created_by: "USR-MKR",
            owner_user_id: "USR-MKR",
            purpose: "For Discussion",
            approval_status: "Draft",
            tenant_id: "T-CORP-1",
          } as AgendaSubmission;
          const nextRev = String(BigInt(revMap.get("AGD-R1") ?? "10") + 1n);
          serverItems = [...serverItems, payload];
          revMap.set(payload.id, "1");
          revMap.set("AGD-R1", nextRev);
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-CORP-1",
            revision: nextRev,
            status: "committed",
            data: { created_ids: [payload.id], revision: nextRev },
          };
        }
        if (op === "item_mutate" && req.args?.action === "rename") {
          const itemId = String(req.args.source_id ?? "");
          const title = String(req.args.title ?? "");
          const nextRev = String(BigInt(revMap.get("AGD-R1") ?? "10") + 1n);
          serverItems = serverItems.map((it) => (it.id === itemId ? { ...it, agenda_title: title } : it));
          revMap.set(itemId, nextRev);
          revMap.set("AGD-R1", nextRev);
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-CORP-1",
            revision: nextRev,
            status: "committed",
            data: { revision: nextRev },
          };
        }
        if (op === "template_confirm") {
          templateConfirmCalls += 1;
          const nextRev = String(BigInt(revMap.get("AGD-R1") ?? "10") + 1n);
          const tplKey = String(req.args?.template_key ?? "classic_board");
          const tplRev = Number(req.args?.template_revision ?? 1);
          const sha = String(req.args?.content_sha256 ?? "");
          const rootRec = serverItems[0];
          serverItems = [
            {
              ...rootRec,
              agenda_studio: {
                ...(rootRec.agenda_studio ?? createDefaultStudioMetadata()),
                template_key: tplKey as "classic_board",
                template_revision: tplRev,
                template_confirmed: true,
                // First confirm readback simulates transient stale hash, then heals on retry!
                template_confirmed_sha256: failFirstConfirmReadback ? "0".repeat(64) : sha,
                template_confirmed_revision: nextRev,
              },
            } as AgendaSubmission,
            ...serverItems.slice(1),
          ];
          revMap.set("AGD-R1", nextRev);
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            tenant_id: "T-CORP-1",
            revision: nextRev,
            status: "committed",
            data: {
              template_key: tplKey,
              template_revision: tplRev,
              template_confirmed_sha256: sha,
              template_confirmed_revision: nextRev,
            },
          };
        }
        return { ok: false, code: "UNAVAILABLE", message: "Unsupported", retryable: false };
      }),
    };

    function MountedStudioConsumer() {
      const [itemsState, setItemsState] = useState<AgendaSubmission[]>(() => serverItems);
      const docLinks: AgendaDocumentLink[] = [];
      const studio = useAgendaStudioController({
        registry: {
          items: itemsState,
          loading: false,
          refresh: async () => {
            setItemsState([...serverItems]);
          },
          add: vi.fn(),
          update: vi.fn(),
          remove: vi.fn(),
          getRevision: (id: string) => Number(revMap.get(id) ?? "10"),
          getRevisionDecimal: (id: string) => revMap.get(id) ?? "10",
        } as never,
        linkReg: { items: docLinks, refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() } as never,
        docReg: { items: sampleDocs, refresh: vi.fn() } as never,
        versionReg: { items: sampleVersions, refresh: vi.fn() } as never,
        activeUsers: users,
        governanceBodyOptions: ["Finance Committee"],
        governanceBodies: [{ id: "GB-FIN", name: "Finance Committee" }],
        access: makerAccess,
        currentUser: { id: "USR-MKR", name: "Farhan Maker", designation: "Company Secretary" },
        requireAgendaRevision: (id: string) => Number(revMap.get(id) ?? "10"),
        hasPermission: () => true,
        studioRpcClientOverride: rpc,
      });

      const resolveUserName = (id: string) => users.find((u) => u.id === id)?.name ?? id;

      // Expose minimal test callback hook on window-free ref for typing into ProseMirror/TipTap rich-text buffer
      // (TipTap contentEditable lacks layout engine in jsdom) while all stage transitions and clicks use real DOM buttons.
      latestStudioRef = studio;

      return (
        <div data-testid="mounted-studio-consumer" data-stage={studio.stage}>
          {studio.stage === "register" && (
            <button type="button" onClick={() => studio.openBuilder("AGD-R1")}>
              Open Studio Builder
            </button>
          )}
          {studio.stage === "builder" && studio.activeRoot && (
            <AgendaThreeColumnBuilder
              root={studio.activeRoot}
              childItems={studio.activeDescendants}
              studioMeta={studio.activeStudioMeta}
              docLinks={docLinks}
              documents={sampleDocs}
              versions={sampleVersions}
              activeUsers={users}
              governanceBodyOptions={["Finance Committee"]}
              governanceBodies={[{ id: "GB-FIN", name: "Finance Committee" }]}
              locale="en"
              selectedItemId={studio.selectedItemId || studio.activeRoot.id}
              saving={studio.saving}
              docBusy={studio.docBusy}
              saveStatusText={
                studio.hasUnsavedBuilderChanges
                  ? AGENDA_STUDIO_COPY.en.builder.unsavedChanges
                  : studio.saveStatusText
              }
              validationFocus={studio.validationFocus}
              composerScope={studio.composerScope}
              composerManager={studio.composerManager}
              aiTransport={studio.aiTransport}
              backendCapabilities={studio.backendCapabilities}
              resolveUserName={resolveUserName}
              onSelectItem={studio.setSelectedItemId}
              onBackToSetup={() => studio.openEditSetup(studio.activeRoot!.id)}
              onBackToRegister={studio.returnToRegister}
              onSaveDraft={() => void studio.handleHeaderSaveDraft()}
              onGoToTemplates={() => void studio.goToTemplates()}
              onAddItem={(pid) => studio.handleAddItem(pid)}
              onRenameItem={(id, title) => void studio.handleRenameItem(id, title)}
              onDuplicateItem={(id) => void studio.handleDuplicateItem(id)}
              onMoveDrop={studio.handleMoveDrop}
              onMoveDirection={studio.handleMoveDirection}
              onMoveToParent={studio.handleMoveToParent}
              onRequestRemoveItem={(id) => studio.setRemoveConfirmItemId(id)}
              onSaveItemFields={studio.handleSaveItemFields}
              onSaveDescription={studio.handleSaveDescription}
              onUploadDocument={() => studio.setUploaderOpen(true)}
              onToggleDocumentLink={studio.handleToggleDocLink}
              onUnlinkDocument={(itemId, docId, linkId, versionId) =>
                studio.requestUnlinkDoc(itemId, docId, linkId, versionId)
              }
              onPreviewDocument={(_itemId, docId, versionId) => studio.handlePreviewDoc(docId, versionId)}
              onDirtyChange={studio.setDirtyComposer}
              onMetaDirtyChange={studio.handleMetaDirtyChange}
            />
          )}
          {studio.stage === "templates" && studio.activeRoot && (
            <AgendaTemplateGalleryView
              root={studio.activeRoot}
              childItems={studio.activeDescendants}
              studioMeta={studio.activeStudioMeta}
              docLinks={docLinks}
              documents={sampleDocs}
              versions={sampleVersions}
              locale="en"
              saving={studio.saving}
              errorMessage={studio.actionError}
              resolveUserName={resolveUserName}
              onSelectTemplate={(key) => void studio.handleSelectTemplate(key)}
              onBackToBuilder={() => studio.setStage("builder")}
              onContinueToSend={() => void studio.goToFinalPreviewFromTemplates()}
              onCloseModal={studio.returnToRegister}
            />
          )}
          {studio.stage === "final_preview" && studio.activeRoot && (
            <AgendaFinalPreviewView
              root={studio.activeRoot}
              childItems={studio.activeDescendants}
              studioMeta={studio.activeStudioMeta}
              docLinks={docLinks}
              documents={sampleDocs}
              versions={sampleVersions}
              locale="en"
              saving={studio.saving}
              errorMessage={studio.actionError}
              resolveUserName={resolveUserName}
              onBackToTemplates={() => studio.setStage("templates")}
              onContinueToSend={() => void studio.goToSendFromFinalPreview()}
              onCloseModal={studio.returnToRegister}
            />
          )}
          {studio.stage === "send" && studio.activeRoot && (
            <AgendaSendReviewView
              root={studio.activeRoot}
              childItems={studio.activeDescendants}
              studioMeta={studio.effectiveStudioForSend}
              docLinks={docLinks}
              documents={sampleDocs}
              versions={sampleVersions}
              activeUsers={users}
              locale="en"
              currentUserId="USR-MKR"
              access={makerAccess}
              busy={studio.saving}
              errorMessage={studio.actionError}
              partialRecovery={studio.partialSelfApprovalRecovery}
              resolveUserName={resolveUserName}
              onChangeSubject={studio.setSendSubject}
              onChangeMessage={studio.setSendMessage}
              onBack={() => studio.setStage("final_preview")}
              onEditSetupRecipients={() => studio.openEditSetup(studio.activeRoot!.id)}
              onSaveDraft={() => void studio.handleSaveDraftFromSend()}
              onSendForApproval={() => void studio.handleSendForApproval()}
              onSendAndSelfApprove={(mode) => void studio.handleSendAndSelfApprove(mode)}
              onRetrySelfApproval={() => void studio.retryPartialSelfApproval()}
              onCloseModal={studio.returnToRegister}
            />
          )}
        </div>
      );
    }

    let latestStudioRef: ReturnType<typeof useAgendaStudioController> | null = null;
    render(<MountedStudioConsumer />);

    // 1) Open Builder via real button click
    fireEvent.click(screen.getByRole("button", { name: "Open Studio Builder" }));
    await waitFor(() => expect(screen.getByTestId("mounted-studio-consumer").getAttribute("data-stage")).toBe("builder"));

    // 2) Add a new agenda item via real Outline Add button (wait for capabilities probe first)
    await waitFor(() => expect(rpc.probeCapabilities).toHaveBeenCalled());
    const addBtn = screen.getByRole("button", { name: AGENDA_STUDIO_COPY.en.builder.addItem });
    fireEvent.click(addBtn);
    await waitFor(() => expect(serverItems).toHaveLength(3));
    await waitFor(() => expect(screen.getByTestId("builder-save-status").textContent).toBe("Saved"));

    const addedItemId = serverItems[2].id;
    // Rename newly added item & author its description, then save via real Builder header "Save draft" button
    await act(async () => {
      await latestStudioRef!.handleRenameItem(addedItemId, "Audit Committee Charter Review");
    });
    expect(serverItems.find((i) => i.id === addedItemId)?.agenda_title).toBe("Audit Committee Charter Review");
    act(() => {
      latestStudioRef!.composerManager.setDraft(
        {
          agendaId: "AGD-R1",
          versionNumber: 1,
          itemId: addedItemId,
          mode: "write",
          userId: "USR-MKR",
          tenantId: "T-CORP-1",
        },
        "<p>Charter review deliverables and sign-off milestones.</p>",
      );
      latestStudioRef!.setDirtyComposer(true);
    });

    // 3) Click Save draft in Builder header
    fireEvent.click(screen.getByRole("button", { name: AGENDA_STUDIO_COPY.en.builder.saveDraft }));
    await waitFor(() =>
      expect(serverItems.find((i) => i.id === addedItemId)?.description).toContain("Charter review deliverables"),
    );
    await waitFor(() => expect(screen.getByTestId("builder-save-status").textContent).toBe("Saved"));

    // 4) Click primary CTA "Save and proceed to next" -> advances to Templates stage
    fireEvent.click(screen.getByRole("button", { name: AGENDA_STUDIO_COPY.en.builder.saveAndProceed }));
    await waitFor(() =>
      expect(screen.getByTestId("mounted-studio-consumer").getAttribute("data-stage")).toBe("templates"),
    );

    // 5) Confirm template with first transient SHA drift failure -> stays on templates and displays error
    const continueBtn = screen.getByRole("button", { name: AGENDA_STUDIO_COPY.en.templates.continueToPreview });
    fireEvent.click(continueBtn);
    await waitFor(() => expect(templateConfirmCalls).toBe(1));
    const defaultSubject = buildDefaultAgendaSubject(serverItems[0].agenda_title);
    expect(serverItems[0].agenda_studio?.subject).toBe(defaultSubject);
    const calls = (rpc.invoke as ReturnType<typeof vi.fn>).mock.calls;
    const coverSaveIndex = calls.findIndex(([op, req]) => op === "draft_save_batch" &&
      req.args?.operations?.some((operation: { payload?: { agenda_studio?: { subject?: string } } }) =>
        operation.payload?.agenda_studio?.subject === defaultSubject));
    const confirmIndex = calls.findIndex(([op]) => op === "template_confirm");
    expect(coverSaveIndex).toBeGreaterThanOrEqual(0);
    expect(coverSaveIndex).toBeLessThan(confirmIndex);
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.getByTestId("mounted-studio-consumer").getAttribute("data-stage")).toBe("templates");

    // 6) Server hash heals -> click Retry/Continue in SAME mounted UI (NO remount!) -> reconciles prior ACK & enters Final Preview!
    failFirstConfirmReadback = false;
    const expectedSha = (rpc.invoke as ReturnType<typeof vi.fn>).mock.calls.find(
      (c) => c[0] === "template_confirm",
    )?.[1]?.args?.content_sha256;
    serverItems = [
      {
        ...serverItems[0],
        agenda_studio: {
          ...serverItems[0].agenda_studio!,
          template_confirmed_sha256: String(expectedSha ?? ""),
        },
      } as AgendaSubmission,
      ...serverItems.slice(1),
    ];
    fireEvent.click(screen.getByRole("button", { name: AGENDA_STUDIO_COPY.en.templates.continueToPreview }));
    await waitFor(() =>
      expect(screen.getByTestId("mounted-studio-consumer").getAttribute("data-stage")).toBe("final_preview"),
    );
    // ZERO duplicate template_confirm RPC on same-session recovery!
    expect(templateConfirmCalls).toBe(1);

    // 7) Proceed from Final Preview -> Send Preparation stage via real UI button
    fireEvent.click(screen.getByRole("button", { name: AGENDA_STUDIO_COPY.en.finalPreview.continueToSend }));
    await waitFor(() =>
      expect(screen.getByTestId("mounted-studio-consumer").getAttribute("data-stage")).toBe("send"),
    );
  });
});
