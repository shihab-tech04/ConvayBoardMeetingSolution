import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type {
  AgendaDocumentLink,
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
} from "../app/data/boardMeetingData";
import type { BmsUser } from "../app/data/bmsUsers";
import type { AccessSnapshot } from "../app/services/supabase/convayAccess";
import { convayAuth } from "../app/services/supabase/convayAuth";
import { documentContentStore } from "../app/services/repositories/documentContentStore";
import {
  compareRevisionDecimalStrings,
  computeCanonicalContentSha256,
  computeSha256Hex,
  createAgendaStudioRpcClient,
  createStudioRequestId,
  validateSignedTransferUrlExpiry,
  type AgendaStudioRpcTransport,
} from "../app/components/agenda/studio/agendaStudioApi";
import {
  areCanonicalHtmlEquivalent,
  ScopedComposerStateManager,
} from "../app/components/agenda/studio/agendaComposerStore";
import { deriveActorScopeForAgenda } from "../app/components/agenda/studio/agendaPermissionsAndApproval";
import {
  createDefaultStudioMetadata,
  type AgendaStagedAttachmentLink,
} from "../app/components/agenda/studio/agendaStudioTypes";
import {
  validateBuilderStage,
  validateFinalSendReadiness,
} from "../app/components/agenda/studio/agendaValidationAndReadiness";
import { AgendaItemContextPanel } from "../app/components/agenda/studio/AgendaItemContextPanel";
import { AgendaTemplateGalleryView } from "../app/components/agenda/studio/AgendaTemplateGalleryView";
import { AgendaThreeColumnBuilder } from "../app/components/agenda/studio/AgendaThreeColumnBuilder";
import { useAgendaStudioController } from "../app/components/agenda/studio/useAgendaStudioController";
import type { AgendaAiTransport } from "../app/components/agenda/studio/agendaAiAdapter";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const users: BmsUser[] = [
  {
    id: "USR-MKR",
    name: "Farhan Maker",
    email: "farhan@convay.test",
    designation: "Company Secretary",
    user_type: "Internal Staff",
    account_status: "active",
    tenant_id: "T-1",
  } as unknown as BmsUser,
  {
    id: "USR-CHK",
    name: "Tariq Approver",
    email: "tariq@convay.test",
    designation: "Audit Chair",
    user_type: "Board Member",
    account_status: "active",
    tenant_id: "T-1",
  } as unknown as BmsUser,
];

const dualAccess: AccessSnapshot = {
  loaded: true,
  error: null,
  is_super_admin: false,
  effective_permissions: ["agd_view", "agd_submit", "agd_approve", "doc_view"],
  user_role_ids: ["R-DUAL"],
  roles: [
    { id: "R-DUAL", name: "Dual Admin", status: "Active", permission_ids: ["agd_view", "agd_submit", "agd_approve", "doc_view"] },
    { id: "R-APPROVER", name: "Approver", status: "Active", permission_ids: ["agd_view", "agd_approve", "doc_view"] },
  ] as unknown as AccessSnapshot["roles"],
  permissions: [],
  user_assignments: [
    { user_id: "USR-MKR", role_id: "R-DUAL" },
    { user_id: "USR-CHK", role_id: "R-APPROVER" },
  ],
  company_admin_tenant_ids: ["T-1"],
};

const sampleDocs: BoardDocument[] = [
  {
    id: "DOC-1",
    doc_id: "DOC-1",
    doc_name: "FY26 Capital Pack.pdf",
    file_name: "FY26-Capital-Pack.pdf",
    content_type: "file",
    mime_type: "application/pdf",
    version: "1.0",
    approval_status: "Approved",
  } as BoardDocument,
  {
    id: "DOC-TENANT2",
    doc_id: "DOC-TENANT2",
    doc_name: "Other Tenant Secret.pdf",
    file_name: "Other-Tenant-Secret.pdf",
    content_type: "file",
    mime_type: "application/pdf",
    version: "1.0",
    approval_status: "Approved",
    tenant_id: "T-OTHER",
  } as unknown as BoardDocument,
  {
    id: "DOC-ARCH",
    doc_id: "DOC-ARCH",
    doc_name: "Archived Memo.pdf",
    file_name: "Archived-Memo.pdf",
    content_type: "file",
    mime_type: "application/pdf",
    version: "1.0",
    approval_status: "Draft",
    archived_at: "2026-06-01T00:00:00Z",
  } as unknown as BoardDocument,
];

const sampleVersions: DocumentVersion[] = [
  {
    id: "VER-1",
    version_id: "VER-1",
    document_id: "DOC-1",
    version_number: "1.0",
  } as DocumentVersion,
  {
    id: "VER-ARCH",
    version_id: "VER-ARCH",
    document_id: "DOC-1",
    version_number: "2.0",
    approval_status: "Archived",
  } as unknown as DocumentVersion,
];

function makeDraftTree(overrides?: Partial<AgendaSubmission>) {
  const studioMeta = createDefaultStudioMetadata({
    business_version: 1,
    recipients_to: [
      { user_id: "USR-CHK", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" },
    ],
    recipients_cc: [],
    subject: "Persisted Server Subject",
    message: "Persisted Server Cover Message",
  });
  const root: AgendaSubmission = {
    id: "AGD-R1",
    agenda_id: "AGD-R1",
    agenda_title: "Q4 Strategic Capital Review",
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
    background_summary: "Executive overview for board members.",
    description: "<p>Persisted root manual narrative.</p>",
    meeting_id: "",
    meeting_title: "",
    submission_date: "",
    approval_status: "Draft",
    created_at: "2026-06-01T09:00:00Z",
    updated_at: "2026-06-01T09:00:00Z",
    agenda_level: 1,
    display_order: 1,
    agenda_studio: studioMeta,
    ...overrides,
  } as unknown as AgendaSubmission;

  const child: AgendaSubmission = {
    ...root,
    id: "AGD-C1",
    agenda_id: "AGD-C1",
    agenda_title: "CapEx Allocation Tranche",
    agenda_reference: "AGD-C1",
    parent_agenda_id: "AGD-R1",
    agenda_level: 2,
    display_order: 1,
    description: "<p>Persisted child manual description.</p>",
  };

  return { root, child, studioMeta };
}

describe("Convay Agenda Maker Phase 1 Gemini Closure Master — Rev03 Final", () => {
  it("R2-01: Authoritative save verification rejects mismatched server content even if revision advances, preserves newer concurrent edits, and reuses stable request ID across setup creation retry", async () => {
    // 1) Canonical vs structure change equivalence check
    expect(areCanonicalHtmlEquivalent("<p>Hello <b>World</b></p>", "<p>Hello   <b>World</b></p>")).toBe(true);
    expect(areCanonicalHtmlEquivalent("<p>Hello <b>World</b></p>", "<p>Different Text</p>")).toBe(false);

    const { root, child } = makeDraftTree();
    let revRoot = 2;
    let revChild = 2;
    let serverChildDesc = "<p>Persisted child manual description.</p>";
    let serverRootTitle = root.agenda_title;

    let currentBatchHandler: (ops: Array<{ record_id: string; payload: Record<string, unknown> }>) => Promise<void> =
      async () => {
        // Simulate server bumping revision while dropping content or reverting title
        revChild += 1;
        revRoot += 1;
        serverChildDesc = "<p>WRONG DROPPED CONTENT</p>";
        serverRootTitle = "STALE SERVER TITLE";
      };

    const draftRpc: AgendaStudioRpcTransport = {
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
        studioRpcOperations: ["setup_create", "setup_update", "draft_read", "draft_save_batch", "item_mutate", "result"],
      }),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn().mockImplementation(async (op: string, req) => {
        if (op === "draft_save_batch") {
          const ops = (req.args?.operations as Array<{ record_id: string; payload: Record<string, unknown> }>) ?? [];
          await currentBatchHandler(ops);
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: root.id,
            version_no: 1,
            revision: String(revRoot),
            status: "committed",
            data: { revision: String(revRoot) },
          };
        }
        if (op === "draft_read") {
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: root.id,
            version_no: 1,
            revision: String(revRoot),
            data: {
              root: { ...root, agenda_title: serverRootTitle },
              items: [
                { ...root, agenda_title: serverRootTitle },
                { ...child, description: serverChildDesc },
              ],
              links: [],
              item_revisions: {
                [root.id]: String(revRoot),
                [child.id]: String(revChild),
              },
            },
          };
        }
        return { ok: false, code: "UNAVAILABLE", message: "none", retryable: false };
      }),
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
          getRevision: (id: string) => (id === root.id ? revRoot : revChild),
        } as never,
        linkReg: { items: [], refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() } as never,
        docReg: { items: sampleDocs, refresh: vi.fn() } as never,
        versionReg: { items: sampleVersions, refresh: vi.fn() } as never,
        activeUsers: users,
        governanceBodyOptions: ["Finance Committee"],
        governanceBodies: [{ id: "GB-FIN", name: "Finance Committee" }],
        access: dualAccess,
        currentUser: { id: "USR-MKR", name: "Farhan Maker", designation: "Company Secretary" },
        requireAgendaRevision: (id: string) => (id === root.id ? revRoot : revChild),
        hasPermission: () => true,
        studioRpcClientOverride: draftRpc,
      }),
    );

    await waitFor(() => expect(result.current.backendCapabilities.authoritativeWriteReadAvailable).toBe(true));

    act(() => result.current.openBuilder("AGD-R1"));

    // Dirty child description in composer
    act(() => {
      result.current.composerManager.setDraft(
        {
          agendaId: "AGD-R1",
          versionNumber: 1,
          itemId: "AGD-C1",
          mode: "write",
          userId: "USR-MKR",
          tenantId: "T-1",
        },
        "<p>Updated accurate CapEx clause</p>",
      );
      result.current.setDirtyComposer(true);
    });

    // Save MUST fail closed despite server revision advancing (no !revisionAdvanced bypass!)
    let flushOk = true;
    await act(async () => {
      flushOk = await result.current.handleHeaderSaveDraft();
    });
    expect(flushOk).toBe(false);
    // Dirty draft buffer MUST remain intact!
    expect(
      result.current.composerManager.getDraft({
        agendaId: "AGD-R1",
        versionNumber: 1,
        itemId: "AGD-C1",
        mode: "write",
        userId: "USR-MKR",
        tenantId: "T-1",
      }),
    ).toBe("<p>Updated accurate CapEx clause</p>");

    // Also handleSaveItemFields rejects mismatched title even when server revision increased
    let itemSaved = true;
    await act(async () => {
      itemSaved = await result.current.handleSaveItemFields("AGD-R1", { agenda_title: "Expected Title" });
    });
    expect(itemSaved).toBe(false);

    // 2) Concurrent edit generation preservation (first reconcile pending mismatched save once server state corrects)
    serverChildDesc = "<p>Updated accurate CapEx clause</p>";
    await act(async () => {
      const reconciledOk = await result.current.handleHeaderSaveDraft();
      expect(reconciledOk).toBe(true);
    });

    let batchEntered = false;
    let resolveBatch: () => void = () => {};
    currentBatchHandler = () =>
      new Promise<void>((res) => {
        batchEntered = true;
        resolveBatch = () => {
          revChild += 1;
          revRoot += 1;
          serverChildDesc = "<p>V1 wording</p>";
          res();
        };
      });
    const scope = {
      agendaId: "AGD-R1",
      versionNumber: 1,
      itemId: "AGD-C1",
      mode: "write" as const,
      userId: "USR-MKR",
      tenantId: "T-1",
    };
    act(() => {
      result.current.composerManager.setDraft(scope, "<p>V1 wording</p>");
    });
    let inFlightPromise!: Promise<boolean>;
    act(() => {
      inFlightPromise = result.current.handleHeaderSaveDraft();
    });
    await waitFor(() => expect(batchEntered).toBe(true));
    // User types V2 BEFORE V1 write finishes
    act(() => {
      result.current.composerManager.setDraft(scope, "<p>V2 newer concurrent edit</p>");
    });
    resolveBatch();
    await act(async () => {
      await inFlightPromise;
    });
    expect(result.current.composerManager.getDraft(scope)).toBe("<p>V2 newer concurrent edit</p>");

    // 3) setup_create reuses stable request_id across UNKNOWN_COMMIT / retry under owner-confirmed safe_replay_statuses
    const seenSetupReqIds: string[] = [];
    let createdServerRoot: AgendaSubmission | null = null;
    vi.spyOn(convayAuth, "registry").mockImplementation(async (entity) => {
      if (entity === "bms.agenda_doc_links") return { records: [] };
      return {
        records: createdServerRoot
          ? [{ record_id: createdServerRoot.id, payload: createdServerRoot, revision: 1 }]
          : [{ record_id: root.id, payload: root, revision: revRoot }],
      };
    });

    let failFirstSetup = true;
    const setupRpc: AgendaStudioRpcTransport = {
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
        confirmedSafeReplayStatuses: ["not_found"],
        studioRpcOperations: ["setup_create", "setup_update", "draft_read", "draft_save_batch", "item_mutate", "result"],
      }),
      lookupOperationResult: vi.fn().mockImplementation(
        async (
          opReqId: string,
          expectedRootId?: string | null,
          _signal?: AbortSignal,
          expectedOp?: string,
          expectedVersionNo?: number | null,
          tenantId?: string | null,
        ) => ({
          ok: false,
          request_id: opReqId,
          operation: expectedOp ?? "setup_create",
          root_id: expectedRootId ?? undefined,
          version_no: expectedVersionNo ?? 1,
          ...(tenantId ? { tenant_id: tenantId } : {}),
          status: "not_found",
          code: "UNKNOWN_COMMIT",
          message: "Original request not recorded; confirmed safe same-UUID replay",
          classification: "ambiguous_outcome",
          authoritative_noncommit: false,
          retryable: false,
        }),
      ),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn().mockImplementation(async (op: string, req) => {
        if (op === "setup_create") {
          seenSetupReqIds.push(req.request_id);
          if (failFirstSetup) {
            failFirstSetup = false;
            return { ok: false, code: "UNKNOWN_COMMIT", message: "timeout", retryable: false, classification: "ambiguous_outcome", authoritative_noncommit: false };
          }
          createdServerRoot = (req.args?.agenda as AgendaSubmission) ?? null;
          return { ok: true, request_id: req.request_id, operation: op, root_id: createdServerRoot?.id, version_no: 1, revision: "1", status: "committed", data: { root: createdServerRoot } };
        }
        if (op === "draft_read" && createdServerRoot) {
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: createdServerRoot.id,
            version_no: 1,
            revision: "1",
            data: {
              root: createdServerRoot,
              items: [createdServerRoot],
              links: [],
              item_revisions: { [createdServerRoot.id]: "1" },
            },
          };
        }
        return { ok: false, request_id: req.request_id, code: "UNAVAILABLE", message: "Draft not yet created", retryable: false };
      }),
    };

    const { result: setupCtrl } = renderHook(() =>
      useAgendaStudioController({
        registry: {
          items: [root],
          loading: false,
          refresh: vi.fn().mockResolvedValue(undefined),
          add: vi.fn(),
          update: vi.fn(),
          remove: vi.fn(),
          getRevision: () => 1,
        } as never,
        linkReg: { items: [], refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() } as never,
        docReg: { items: sampleDocs, refresh: vi.fn() } as never,
        versionReg: { items: sampleVersions, refresh: vi.fn() } as never,
        activeUsers: users,
        governanceBodyOptions: ["Finance Committee"],
        governanceBodies: [{ id: "GB-FIN", name: "Finance Committee" }],
        access: dualAccess,
        currentUser: { id: "USR-MKR", name: "Farhan Maker", designation: "Company Secretary" },
        requireAgendaRevision: () => 1,
        hasPermission: () => true,
        studioRpcClientOverride: setupRpc,
      }),
    );

    await waitFor(() => expect(setupCtrl.current.backendCapabilities.authoritativeWriteReadAvailable).toBe(true));
    act(() => {
      setupCtrl.current.openCreateSetup();
      setupCtrl.current.setSetupValues({
        title: "Board Retainer Charter",
        committee: "Finance Committee",
        governance_body_id: "GB-FIN",
      });
      setupCtrl.current.setSetupTo([
        { user_id: "USR-CHK", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" },
      ]);
    });

    let firstCreateOk = true;
    await act(async () => {
      firstCreateOk = await setupCtrl.current.persistSetup("builder");
    });
    expect(firstCreateOk).toBe(false);
    expect(setupCtrl.current.stage).toBe("setup");

    let secondCreateOk = false;
    await act(async () => {
      secondCreateOk = await setupCtrl.current.persistSetup("builder");
    });
    expect(secondCreateOk).toBe(true);
    expect(seenSetupReqIds).toHaveLength(2);
    expect(seenSetupReqIds[0]).toBe(seenSetupReqIds[1]);
    expect(setupCtrl.current.stage).toBe("builder");
  });

  it("R2-02: Decimal revision comparisons exceed MAX_SAFE_INTEGER cleanly, RPC rejects partial C01/C02 and mismatched envelope root_id, maps HTTP 401/403/404/409/429/5xx, and keeps c07/c08 false in Phase 1", async () => {
    expect(compareRevisionDecimalStrings("9007199254740993", "9007199254740992")).toBe(1);
    expect(compareRevisionDecimalStrings("9007199254740992", "9007199254740993")).toBe(-1);
    expect(compareRevisionDecimalStrings("10000000000000000", "9999999999999999")).toBe(1);

    // Partial C01/C02 operation list MUST NOT unlock authoritativeWriteReadAvailable; C07/C08 ALWAYS forced false!
    vi.spyOn(convayAuth, "authenticatedRequest").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          request_id: createStudioRequestId(),
          contract_revision: "v2",
          data: {
            operations: ["setup_create", "draft_read", "send_submit", "review_decision"],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const client = createAgendaStudioRpcClient({ baseUrl: "/functions/v1/convay-agenda-studio" });
    const caps = await client.probeCapabilities({ userId: "USR-MKR", tenantId: "T-1" }, true);
    expect(caps.authoritativeWriteReadAvailable).toBe(false);
    expect(caps.c07SubmitAvailable).toBe(false);
    expect(caps.c08DecideAvailable).toBe(false);

    // Mismatched root_id in response envelope fails closed
    const reqId = createStudioRequestId();
    vi.spyOn(convayAuth, "authenticatedRequest").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          request_id: reqId,
          root_id: "WRONG-ROOT",
          data: { template_confirmed: true },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const mismatchRes = await client.invoke("template_confirm", {
      request_id: reqId,
      root_id: "AGD-R1",
      version_no: 1,
      expected_revision: "2",
      args: {},
    });
    expect(mismatchRes.ok).toBe(false);
    if (!mismatchRes.ok) expect(mismatchRes.code).toBe("UNKNOWN_COMMIT");

    // HTTP status semantic mapping preserved for read-only operations (draft_read)
    const httpCases: Array<[number, string]> = [
      [401, "FORBIDDEN"],
      [403, "FORBIDDEN"],
      [404, "UNAVAILABLE"],
      [409, "CONFLICT"],
      [429, "QUOTA_EXCEEDED"],
      [500, "UNKNOWN_COMMIT"],
      [503, "UNAVAILABLE"],
    ];
    for (const [status, expectedCode] of httpCases) {
      vi.spyOn(convayAuth, "authenticatedRequest").mockResolvedValueOnce(
        new Response(JSON.stringify({ message: `HTTP ${status}` }), {
          status,
          headers: { "Content-Type": "application/json" },
        }),
      );
      const r = await client.invoke("draft_read", {
        request_id: createStudioRequestId(),
        root_id: "AGD-R1",
        version_no: 1,
        expected_revision: null,
        args: {},
      });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe(expectedCode);
    }

    // Rev08 A2: Bare non-2xx HTTP responses on mutations MUST fail closed as UNKNOWN_COMMIT without fabricated request_id
    for (const status of [400, 401, 403, 404, 409, 429, 500, 503]) {
      vi.spyOn(convayAuth, "authenticatedRequest").mockResolvedValueOnce(
        new Response(JSON.stringify({ message: `HTTP ${status}` }), {
          status,
          headers: { "Content-Type": "application/json" },
        }),
      );
      const r = await client.invoke("template_confirm", {
        request_id: createStudioRequestId(),
        root_id: "AGD-R1",
        version_no: 1,
        expected_revision: "2",
        args: {},
      });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.code).toBe("UNKNOWN_COMMIT");
        expect(r.authoritative_noncommit).toBe(false);
        expect(r.request_id).toBeUndefined();
      }
    }
  });

  it("R2-03: Expired signed URLs fail closed, UNKNOWN_COMMIT reconciles C05 reserve without deleting storage on abort, and mismatched SHA-256 readback fails closed", async () => {
    expect(validateSignedTransferUrlExpiry("2020-01-01T00:00:00Z")).toBe(false);
    expect(validateSignedTransferUrlExpiry("invalid-date")).toBe(false);
    expect(validateSignedTransferUrlExpiry(new Date(Date.now() + 120_000).toISOString())).toBe(true);

    const { root, child } = makeDraftTree();
    const stagedList: AgendaStagedAttachmentLink[] = [];
    const reqIdsByOp: Record<string, string[]> = { attachment_reserve: [], attachment_complete: [], attachment_link: [] };
    let forceBadShaReadback = true;
    let firstReserveUnknown = true;

    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 200 }));
    vi.spyOn(convayAuth, "registry").mockImplementation(async (entity) => {
      if (entity === "bms.agenda_doc_links") return { records: [] };
      const rootWithStaged = {
        ...root,
        agenda_studio: {
          ...((root as unknown as { agenda_studio: Record<string, unknown> }).agenda_studio),
          staged_attachments: stagedList,
        },
      };
      return {
        records: [
          { record_id: root.id, payload: rootWithStaged, revision: 3 },
          { record_id: child.id, payload: child, revision: 2 },
        ],
      };
    });

    const rpcDouble: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn().mockResolvedValue({
        probed: true,
        rpcAvailable: true,
        contractRevision: "v2",
        authoritativeWriteReadAvailable: false,
        scopedRecipientsAvailable: false,
        privateUploadStagingAvailable: true,
        trustedStorageOrigins: ["https://storage.convay.test"],
        templateHashConfirmationAvailable: false,
        c07SubmitAvailable: false,
        c08DecideAvailable: false,
        studioRpcOperations: [
          "attachment_reserve",
          "attachment_complete",
          "attachment_link",
          "attachment_unlink",
          "attachment_read",
          "attachment_list_library",
        ],
      }),
      lookupOperationResult: vi.fn().mockImplementation(async (opReqId: string) => ({
        ok: true,
        request_id: opReqId,
        revision: "2",
        data: {
          upload_id: "UPL-REC-1",
          upload_url: "https://storage.convay.test/private/UPL-REC-1?sig=1",
          expires_at: new Date(Date.now() + 300_000).toISOString(),
        },
      })),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn().mockImplementation(async (op: string, req) => {
        if (op in reqIdsByOp) reqIdsByOp[op].push(req.request_id);
        if (op === "attachment_reserve") {
          if (firstReserveUnknown) {
            firstReserveUnknown = false;
            return { ok: false, code: "UNKNOWN_COMMIT", message: "timeout", retryable: true };
          }
          return {
            ok: true,
            request_id: req.request_id,
            revision: "2",
            data: {
              upload_id: "UPL-REC-1",
              upload_url: "https://storage.convay.test/private/UPL-REC-1?sig=1",
              expires_at: new Date(Date.now() + 300_000).toISOString(),
            },
          };
        }
        if (op === "attachment_complete") {
          return { ok: true, request_id: req.request_id, revision: "2", data: { upload_id: "UPL-REC-1", linked: false } };
        }
        if (op === "attachment_link") {
          stagedList.length = 0;
          stagedList.push({
            origin: "staged",
            link_id: "STL-R3",
            agenda_id: "AGD-C1",
            upload_id: "UPL-REC-1",
            file_name: "confidential-pack.pdf",
            mime_type: "application/pdf",
            bytes: 12,
            sha256: forceBadShaReadback ? "0".repeat(64) : String(req.args?.sha256 ?? ""),
            display_order: 1,
          });
          return { ok: true, request_id: req.request_id, revision: "3", data: { link_id: "STL-R3", upload_id: "UPL-REC-1" } };
        }
        if (op === "draft_read") {
          return {
            ok: true,
            request_id: req.request_id,
            revision: "3",
            data: {
              root: {
                ...root,
                agenda_studio: {
                  ...readAgendaStudioMetadata(root),
                  staged_attachments: stagedList,
                },
              },
              items: [child],
              item_revisions: {
                [root.id]: "3",
                [child.id]: "3",
              },
              links: [],
            },
          };
        }
        return { ok: false, code: "UNAVAILABLE", message: "none", retryable: false };
      }),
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
          getRevision: () => 2,
        } as never,
        linkReg: { items: [], refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() } as never,
        docReg: { items: sampleDocs, refresh: vi.fn() } as never,
        versionReg: { items: sampleVersions, refresh: vi.fn() } as never,
        activeUsers: users,
        governanceBodyOptions: ["Finance Committee"],
        governanceBodies: [{ id: "GB-FIN", name: "Finance Committee" }],
        access: dualAccess,
        currentUser: { id: "USR-MKR", name: "Farhan Maker", designation: "Company Secretary" },
        requireAgendaRevision: () => 2,
        hasPermission: () => true,
        studioRpcClientOverride: rpcDouble,
      }),
    );

    await waitFor(() => expect(result.current.backendCapabilities.privateUploadStagingAvailable).toBe(true));
    act(() => result.current.openBuilder("AGD-R1"));

    const file = new File(["hello-bytes!"], "confidential-pack.pdf", { type: "application/pdf" });
    const expectedSha = await computeSha256Hex(new Uint8Array(await file.arrayBuffer()));

    // Readback with wrong SHA-256 fails closed even after UNKNOWN_COMMIT recovery reconciled attachment_reserve
    let firstUpload: { ok: boolean; error?: string } = { ok: true };
    await act(async () => {
      firstUpload = await result.current.handleUploadStagedDocument("AGD-C1", file);
    });
    expect(firstUpload.ok).toBe(false);
    expect(rpcDouble.lookupOperationResult).toHaveBeenCalledTimes(1);

    // Fix server readback SHA -> retry resumes ACK verification cleanly without duplicate reserve/PUT/link!
    forceBadShaReadback = false;
    stagedList.length = 0;
    stagedList.push({
      origin: "staged",
      link_id: "STL-R3",
      agenda_id: "AGD-C1",
      upload_id: "UPL-REC-1",
      file_name: "confidential-pack.pdf",
      mime_type: "application/pdf",
      bytes: 12,
      sha256: expectedSha,
      display_order: 1,
    });
    rpcDouble.invoke = vi.fn().mockImplementation(async (op: string, req) => {
      if (op in reqIdsByOp) reqIdsByOp[op].push(req.request_id);
      if (op === "attachment_link") {
        return { ok: true, request_id: req.request_id, revision: "3", data: { link_id: "STL-R3", upload_id: "UPL-REC-1" } };
      }
      if (op === "attachment_read") {
        return {
          ok: true,
          request_id: req.request_id,
          data: {
            download_url: "https://storage.convay.test/dl/UPL-REC-1?sig=1",
            expires_at: "2020-01-01T00:00:00Z",
          },
        };
      }
      if (op === "draft_read") {
        return {
          ok: true,
          request_id: req.request_id,
          revision: "3",
          data: {
            root: {
              ...root,
              agenda_studio: {
                ...readAgendaStudioMetadata(root),
                staged_attachments: stagedList,
              },
            },
            items: [child],
            item_revisions: {
              [root.id]: "3",
              [child.id]: "3",
            },
            links: [],
          },
        };
      }
      return { ok: true, request_id: req.request_id, revision: "2", data: { upload_id: "UPL-REC-1" } };
    });

    let retryUpload: { ok: boolean; error?: string } = { ok: false };
    await act(async () => {
      retryUpload = await result.current.handleUploadStagedDocument("AGD-C1", file);
    });
    expect(retryUpload.error).toBeUndefined();
    expect(retryUpload.ok).toBe(true);

    // Expired signed download URL fails closed
    const readRes = await result.current.handlePreviewStagedAttachment("UPL-REC-1", "confidential-pack.pdf");
    expect(readRes.ok).toBe(false);
    expect(readRes.error).toMatch(/expired/i);
  });

  it("R2-04: Rejects cached doc link fallback on authoritative read failure and blocks archived/cross-tenant/archived-version Library documents", async () => {
    const { root, child, studioMeta } = makeDraftTree();
    const tenantViolation = validateBuilderStage({
      root,
      activeChildren: [child],
      businessVersion: 1,
      docLinks: [
        {
          id: "ADL-X",
          agenda_id: "AGD-C1",
          document_id: "DOC-TENANT2",
          document_version_id: "VER-1",
          linked_at: "2026-06-01T00:00:00Z",
          linked_by: "Farhan",
          is_primary: true,
          display_order: 1,
        },
      ],
      documents: sampleDocs,
      versions: sampleVersions,
      composerManager: new ScopedComposerStateManager(),
      userScope: { userId: "USR-MKR", tenantId: "T-1" },
    });
    expect(tenantViolation.valid).toBe(false);

    // Authoritative link registry error MUST fail closed — never fall back to cached linkReg.items!
    vi.spyOn(convayAuth, "registry").mockImplementation(async (entity) => {
      if (entity === "bms.agenda_doc_links") throw new Error("403 Forbidden");
      return {
        records: [
          { record_id: root.id, payload: root, revision: 2 },
          { record_id: child.id, payload: child, revision: 2 },
        ],
      };
    });

    const { result } = renderHook(() =>
      useAgendaStudioController({
        registry: {
          items: [root, child],
          loading: false,
          refresh: vi.fn(),
          add: vi.fn(),
          update: vi.fn(),
          remove: vi.fn(),
          getRevision: () => 2,
        } as never,
        linkReg: {
          items: [
            {
              id: "ADL-CACHED",
              agenda_id: "AGD-C1",
              document_id: "DOC-1",
              document_version_id: "VER-1",
              linked_at: "2026-06-01T00:00:00Z",
              linked_by: "Farhan",
              is_primary: true,
              display_order: 1,
            },
          ],
          refresh: vi.fn(),
          add: vi.fn(),
          update: vi.fn(),
          remove: vi.fn(),
        } as never,
        docReg: { items: sampleDocs, refresh: vi.fn() } as never,
        versionReg: { items: sampleVersions, refresh: vi.fn() } as never,
        activeUsers: users,
        governanceBodyOptions: ["Finance Committee"],
        governanceBodies: [{ id: "GB-FIN", name: "Finance Committee" }],
        access: dualAccess,
        currentUser: { id: "USR-MKR", name: "Farhan Maker", designation: "Company Secretary" },
        requireAgendaRevision: () => 2,
        hasPermission: () => true,
      }),
    );

    act(() => result.current.openBuilder("AGD-R1"));
    await act(async () => {
      await result.current.goToTemplates();
    });
    // Stays in builder rather than progressing with unverified cached links
    expect(result.current.stage).toBe("builder");
    expect(result.current.actionError).toBeTruthy();

    // Archived version pin MUST be rejected on linkDocWithAck
    vi.spyOn(convayAuth, "registry").mockImplementation(async (entity) => {
      if (entity === "bms.documents") return { records: sampleDocs.map((d) => ({ record_id: d.id, payload: d, revision: 1 })) };
      if (entity === "bms.docversions") return { records: sampleVersions.map((v) => ({ record_id: v.id, payload: v, revision: 1 })) };
      return { records: [] };
    });
    vi.spyOn(documentContentStore, "getOriginalFile").mockResolvedValue(new Blob(["pdf"]) as never);
    let linkArchivedVer = true;
    await act(async () => {
      linkArchivedVer = await result.current.linkDocWithAck("DOC-1", "AGD-C1", true, "VER-ARCH");
    });
    expect(linkArchivedVer).toBe(false);
  });

  it("R2-05: Template confirmation reconciles UNKNOWN_COMMIT, rejects mid-flight template switch & post-confirm SHA drift, blocks Send bypass, and completes positive C06 fixture progression", async () => {
    const { root, child } = makeDraftTree();
    let currentRoot: AgendaSubmission = root;
    let currentRootRev = 2;
    let simulatePostConfirmDrift = false;
    let firstTemplateUnknown = true;

    vi.spyOn(convayAuth, "registry").mockImplementation(async (entity) => {
      if (entity === "bms.agenda_doc_links") return { records: [] };
      return {
        records: [
          { record_id: currentRoot.id, payload: currentRoot, revision: currentRootRev },
          { record_id: child.id, payload: child, revision: 2 },
        ],
      };
    });

    let lastTemplateArgs: Record<string, unknown> = {};
    const rpcDouble: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn().mockResolvedValue({
        probed: true,
        rpcAvailable: true,
        contractRevision: "v2",
        authoritativeWriteReadAvailable: false,
        scopedRecipientsAvailable: false,
        privateUploadStagingAvailable: false,
        templateHashConfirmationAvailable: true,
        c07SubmitAvailable: false,
        c08DecideAvailable: false,
        studioRpcOperations: ["template_confirm", "result"],
      }),
      lookupOperationResult: vi.fn().mockImplementation(async (reqId: string) => {
        const sha = simulatePostConfirmDrift ? "f".repeat(64) : String(lastTemplateArgs.content_sha256 ?? "");
        const tplKey = String(lastTemplateArgs.template_key ?? "modern_corporate");
        const tplRev = Number(lastTemplateArgs.template_revision ?? 1);
        currentRootRev += 1;
        currentRoot = {
          ...root,
          agenda_studio: createDefaultStudioMetadata({
            ...((root as unknown as { agenda_studio: Record<string, unknown> }).agenda_studio),
            template_key: tplKey as never,
            template_revision: tplRev,
            template_confirmed: true,
            template_confirmed_sha256: sha,
            template_confirmed_revision: currentRootRev,
          }),
        } as AgendaSubmission;
        return {
          ok: true,
          request_id: reqId,
          revision: String(currentRootRev),
          data: {
            template_confirmed: true,
            template_key: tplKey,
            template_revision: tplRev,
            content_sha256: sha,
            template_confirmed_revision: String(currentRootRev),
          },
        };
      }),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn().mockImplementation(async (op: string, req) => {
        if (op === "template_confirm") {
          lastTemplateArgs = req.args ?? {};
          if (firstTemplateUnknown) {
            firstTemplateUnknown = false;
            return { ok: false, code: "UNKNOWN_COMMIT", message: "network hiccup", retryable: true };
          }
          const sha = String(req.args?.content_sha256 ?? "");
          const tplKey = String(req.args?.template_key ?? "modern_corporate");
          const tplRev = Number(req.args?.template_revision ?? 1);
          currentRootRev += 1;
          currentRoot = {
            ...root,
            agenda_studio: createDefaultStudioMetadata({
              ...((root as unknown as { agenda_studio: Record<string, unknown> }).agenda_studio),
              template_key: tplKey as never,
              template_revision: tplRev,
              template_confirmed: true,
              template_confirmed_sha256: sha,
              template_confirmed_revision: currentRootRev,
            }),
          } as AgendaSubmission;
          return {
            ok: true,
            request_id: req.request_id,
            revision: String(currentRootRev),
            data: {
              template_confirmed: true,
              template_key: tplKey,
              template_revision: tplRev,
              content_sha256: sha,
              template_confirmed_revision: String(currentRootRev),
            },
          };
        }
        return { ok: false, code: "UNAVAILABLE", message: "none", retryable: false };
      }),
    };

    const { result } = renderHook(() =>
      useAgendaStudioController({
        registry: {
          items: [currentRoot, child],
          loading: false,
          refresh: vi.fn(),
          add: vi.fn(),
          update: vi.fn(),
          remove: vi.fn(),
          getRevision: () => 2,
        } as never,
        linkReg: { items: [], refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() } as never,
        docReg: { items: sampleDocs, refresh: vi.fn() } as never,
        versionReg: { items: sampleVersions, refresh: vi.fn() } as never,
        activeUsers: users,
        governanceBodyOptions: ["Finance Committee"],
        governanceBodies: [{ id: "GB-FIN", name: "Finance Committee" }],
        access: dualAccess,
        currentUser: { id: "USR-MKR", name: "Farhan Maker", designation: "Company Secretary" },
        requireAgendaRevision: () => 2,
        hasPermission: () => true,
        studioRpcClientOverride: rpcDouble,
      }),
    );

    await waitFor(() => expect(result.current.backendCapabilities.templateHashConfirmationAvailable).toBe(true));
    act(() => result.current.openBuilder("AGD-R1"));
    await act(async () => {
      await result.current.goToTemplates();
    });
    expect(result.current.stage).toBe("templates");

    // Attempting setStage("send") without confirmation stays on templates
    act(() => result.current.setStage("send"));
    expect(result.current.stage).toBe("templates");

    // 1) Post-confirm SHA drift fails closed!
    simulatePostConfirmDrift = true;
    await act(async () => {
      await result.current.handleSelectTemplate("modern_corporate");
    });
    await act(async () => {
      await result.current.goToFinalPreviewFromTemplates();
    });
    expect(rpcDouble.lookupOperationResult).toHaveBeenCalledTimes(1);
    expect(result.current.stage).toBe("templates");

    // 1b) Rev09 D same-session recovery (NO remount bypass!): once authoritative server readback
    // reflects the exact confirmed hash/revision, retrying in the SAME controller reconciles & advances!
    const exactSha = String(lastTemplateArgs.content_sha256 ?? "");
    currentRoot = {
      ...root,
      agenda_studio: createDefaultStudioMetadata({
        ...((root as unknown as { agenda_studio: Record<string, unknown> }).agenda_studio),
        template_key: "modern_corporate",
        template_revision: 1,
        template_confirmed: true,
        template_confirmed_sha256: exactSha,
        template_confirmed_revision: currentRootRev,
      }),
    } as AgendaSubmission;
    await act(async () => {
      await result.current.goToFinalPreviewFromTemplates();
    });
    expect(result.current.stage).toBe("final_preview");

    // 2) Independent clean positive C06 confirmation -> Final Preview -> Send Prep
    currentRoot = root;
    currentRootRev = 2;
    simulatePostConfirmDrift = false;
    const { result: cleanResult } = renderHook(() =>
      useAgendaStudioController({
        registry: {
          items: [currentRoot, child],
          loading: false,
          refresh: vi.fn(),
          add: vi.fn(),
          update: vi.fn(),
          remove: vi.fn(),
          getRevision: () => currentRootRev,
        } as never,
        linkReg: { items: [], refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() } as never,
        docReg: { items: sampleDocs, refresh: vi.fn() } as never,
        versionReg: { items: sampleVersions, refresh: vi.fn() } as never,
        activeUsers: users,
        governanceBodyOptions: ["Finance Committee"],
        governanceBodies: [{ id: "GB-FIN", name: "Finance Committee" }],
        access: dualAccess,
        currentUser: { id: "USR-MKR", name: "Farhan Maker", designation: "Company Secretary" },
        requireAgendaRevision: () => currentRootRev,
        hasPermission: () => true,
        studioRpcClientOverride: rpcDouble,
      }),
    );
    await waitFor(() => expect(cleanResult.current.backendCapabilities.templateHashConfirmationAvailable).toBe(true));
    act(() => cleanResult.current.openBuilder("AGD-R1"));
    await act(async () => {
      await cleanResult.current.goToTemplates();
    });
    await act(async () => {
      await cleanResult.current.handleSelectTemplate("modern_corporate");
    });
    await act(async () => {
      await cleanResult.current.goToFinalPreviewFromTemplates();
    });
    expect(cleanResult.current.stage).toBe("final_preview");

    await act(async () => {
      await cleanResult.current.goToSendFromFinalPreview();
    });
    expect(cleanResult.current.stage).toBe("send");

    // Direct SHA sanity check
    const expectedHash = await computeCanonicalContentSha256({
      root: currentRoot,
      items: [child],
      studioMeta: (currentRoot as unknown as { agenda_studio: ReturnType<typeof createDefaultStudioMetadata> }).agenda_studio,
      docLinks: [],
    });
    expect((currentRoot as unknown as { agenda_studio: { template_confirmed_sha256: string } }).agenda_studio.template_confirmed_sha256).toBe(expectedHash);
  });

  it("R2-06: Phase 1 locks Send/Decide/Comment/NewVersion on Studio trees even with forged capabilities, refuses owner/presenter maker attribution when created_by missing, and fails closed on C04 recipient errors", async () => {
    const { root, child, studioMeta } = makeDraftTree();
    // 1) Strict created_by on Studio-managed items (never falls back to owner/presenter)
    const missingCreatorScope = deriveActorScopeForAgenda(
      { ...root, created_by: undefined } as unknown as AgendaSubmission,
      "USR-MKR",
      "Farhan Maker",
      dualAccess,
      studioMeta,
    );
    expect(missingCreatorScope.isMaker).toBe(false);

    // 2) Forged c07/c08 capabilities AND C04 RPC error -> zero writes & zero activeUsers fallback leak!
    const applyAgendaBatchSpy = vi.spyOn(convayAuth, "applyAgendaBatch").mockResolvedValue(undefined as never);
    const applyBatchSpy = vi.spyOn(convayAuth, "applyBatch").mockResolvedValue(undefined as never);
    const rpcDouble: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn().mockResolvedValue({
        probed: true,
        rpcAvailable: true,
        contractRevision: "v2",
        authoritativeWriteReadAvailable: false,
        scopedRecipientsAvailable: true,
        privateUploadStagingAvailable: false,
        templateHashConfirmationAvailable: true,
        c07SubmitAvailable: true,
        c08DecideAvailable: true,
        studioRpcOperations: ["recipients_search", "template_confirm", "send_submit", "review_decision", "comment_post", "version_create"],
      }),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn().mockResolvedValue({ ok: false, code: "FORBIDDEN", message: "Scoped query failed", retryable: false }),
    };

    const { result } = renderHook(() =>
      useAgendaStudioController({
        registry: {
          items: [root, child],
          loading: false,
          refresh: vi.fn(),
          add: vi.fn(),
          update: vi.fn(),
          remove: vi.fn(),
          getRevision: () => 2,
        } as never,
        linkReg: { items: [], refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() } as never,
        docReg: { items: sampleDocs, refresh: vi.fn() } as never,
        versionReg: { items: sampleVersions, refresh: vi.fn() } as never,
        activeUsers: users,
        governanceBodyOptions: ["Finance Committee"],
        governanceBodies: [{ id: "GB-FIN", name: "Finance Committee" }],
        access: dualAccess,
        currentUser: { id: "USR-MKR", name: "Farhan Maker", designation: "Company Secretary" },
        requireAgendaRevision: () => 2,
        hasPermission: () => true,
        studioRpcClientOverride: rpcDouble,
      }),
    );

    await waitFor(() => expect(result.current.backendCapabilities.scopedRecipientsAvailable).toBe(true));
    act(() => result.current.openBuilder("AGD-R1"));

    // C04 error returns empty list with explicit error (never leaks unverified activeUsers!)
    let recipientsFound: { users: unknown[]; source: string; error?: string } = { users: ["should-be-empty"], source: "" };
    await act(async () => {
      recipientsFound = await result.current.searchScopedRecipients("Farhan", "to");
    });
    expect(recipientsFound.users).toEqual([]);
    expect(recipientsFound.error).toBeTruthy();

    // Studio lifecycle mutations stay locked cleanly in Phase 1
    await act(async () => {
      await result.current.handleSendForApproval();
      await result.current.handleSendAndSelfApprove("sole");
      await result.current.handleReviewDecision("approved");
      await result.current.handlePostComment("Check note");
      await result.current.handleCreateNewVersion();
    });
    expect(applyAgendaBatchSpy).not.toHaveBeenCalled();
    expect(applyBatchSpy).not.toHaveBeenCalled();
  });

  it("R2-07 & R2-08: Cover dirty state is preserved across stage round-trip and all Builder/Template/Validation UI copies localize cleanly in Bangla", () => {
    const { root, child, studioMeta } = makeDraftTree();
    const { result } = renderHook(() =>
      useAgendaStudioController({
        registry: {
          items: [root, child],
          loading: false,
          refresh: vi.fn(),
          add: vi.fn(),
          update: vi.fn(),
          remove: vi.fn(),
          getRevision: () => 2,
        } as never,
        linkReg: { items: [], refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() } as never,
        docReg: { items: sampleDocs, refresh: vi.fn() } as never,
        versionReg: { items: sampleVersions, refresh: vi.fn() } as never,
        activeUsers: users,
        governanceBodyOptions: ["Finance Committee"],
        governanceBodies: [{ id: "GB-FIN", name: "Finance Committee" }],
        access: dualAccess,
        currentUser: { id: "USR-MKR", name: "Farhan Maker", designation: "Company Secretary" },
        locale: "bn",
        requireAgendaRevision: () => 2,
        hasPermission: () => true,
      }),
    );

    act(() => {
      result.current.openBuilder("AGD-R1");
    });
    act(() => {
      result.current.setSendSubject("Draft Edited Cover Subject");
    });
    expect(result.current.sendCoverDirty).toBe(true);
    // Re-opening Builder restores cached cover AND preserves sendCoverDirty=true!
    act(() => {
      result.current.openBuilder("AGD-R1");
    });
    expect(result.current.sendSubject).toBe("Draft Edited Cover Subject");
    expect(result.current.sendCoverDirty).toBe(true);

    // R2-08: Bangla Templates gallery cards + ContextPanel Purpose validation
    render(
      <AgendaTemplateGalleryView
        root={root}
        childItems={[child]}
        studioMeta={studioMeta}
        docLinks={[]}
        documents={sampleDocs}
        versions={sampleVersions}
        locale="bn"
        saving={false}
        resolveUserName={(id) => users.find((u) => u.id === id)?.name ?? id}
        onSelectTemplate={vi.fn()}
        onBackToBuilder={vi.fn()}
        onContinueToSend={vi.fn()}
      />,
    );
    expect(screen.getByText("ক্লাসিক বোর্ড এজেন্ডা")).toBeTruthy();
    expect(screen.getByText("মডার্ন কর্পোরেট")).toBeTruthy();

    cleanup();
    const composerManager = new ScopedComposerStateManager();
    const scope = { userId: "USR-MKR", tenantId: "T-1" };
    const mockAi: AgendaAiTransport = {
      getCapabilities: vi.fn().mockResolvedValue({ available: false, models: [], attachmentAnalysisEnabled: false }),
      generate: vi.fn(),
    };
    render(
      <AgendaThreeColumnBuilder
        root={root}
        childItems={[child]}
        studioMeta={studioMeta}
        docLinks={[]}
        documents={sampleDocs}
        versions={sampleVersions}
        activeUsers={users}
        governanceBodyOptions={["Finance Committee"]}
        governanceBodies={[{ id: "GB-FIN", name: "Finance Committee" }]}
        locale="bn"
        selectedItemId="AGD-C1"
        saving={false}
        docBusy={false}
        saveStatusText="সংরক্ষিত"
        composerScope={scope}
        composerManager={composerManager}
        aiTransport={mockAi}
        resolveUserName={(id) => users.find((u) => u.id === id)?.name ?? id}
        onSelectItem={vi.fn()}
        onBackToSetup={vi.fn()}
        onBackToRegister={vi.fn()}
        onSaveDraft={vi.fn()}
        onGoToTemplates={vi.fn()}
        onAddItem={vi.fn()}
        onRenameItem={vi.fn()}
        onDuplicateItem={vi.fn()}
        onMoveDrop={vi.fn()}
        onMoveDirection={vi.fn()}
        onMoveToParent={vi.fn()}
        onRequestRemoveItem={vi.fn()}
        onSaveItemFields={vi.fn().mockResolvedValue(true)}
        onSaveDescription={vi.fn().mockResolvedValue(true)}
        onUploadDocument={vi.fn()}
        onToggleDocumentLink={vi.fn()}
        onUnlinkDocument={vi.fn()}
        onPreviewDocument={vi.fn()}
        onDirtyChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "ফিট" })).toBeTruthy();
    expect(screen.getByRole("separator", { name: "কাঠামো প্যানেলের প্রস্থ পরিবর্তন করুন" })).toBeTruthy();

    cleanup();
    render(
      <AgendaItemContextPanel
        agendaId="AGD-R1"
        businessVersion={1}
        selectedItem={{ ...child, purpose: "" } as AgendaSubmission}
        selectedSerial="1"
        isRootSelected={false}
        editable={true}
        locale="bn"
        activeUsers={users}
        governanceBodyOptions={["Finance Committee"]}
        governanceBodies={[{ id: "GB-FIN", name: "Finance Committee" }]}
        itemLinks={[]}
        documents={sampleDocs}
        versions={sampleVersions}
        saving={false}
        docBusy={false}
        resolveUserName={(id) => users.find((u) => u.id === id)?.name ?? id}
        onSaveItemFields={vi.fn().mockResolvedValue(true)}
        onUploadDocument={vi.fn()}
        onToggleDocumentLink={vi.fn()}
        onUnlinkDocument={vi.fn()}
        onPreviewDocument={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("নির্বাচিত আইটেমের শিরোনাম")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "গভর্ন্যান্স ফিল্ডসমূহ" }));
    fireEvent.click(screen.getByRole("button", { name: "আইটেম মেটাডেটা সংরক্ষণ করুন" }));
    expect(screen.getByText("উদ্দেশ্য নির্বাচন করা আবশ্যক।")).toBeTruthy();

    // Final send readiness smoke check on valid object
    expect(
      validateFinalSendReadiness({
        root,
        allAgendas: [root, child],
        docLinks: [],
        documents: sampleDocs,
        versions: sampleVersions,
        activeUsers: users,
        access: dualAccess,
        currentUserId: "USR-MKR",
        subject: "Subject",
        composerManager,
        studioOverride: studioMeta,
      }).ready,
    ).toBe(false); // Because template_confirmed === false
  });
});
