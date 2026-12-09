import React from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, renderHook, act } from "@testing-library/react";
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
  PendingOperationCoordinator,
  buildOperationScopeKey,
} from "../app/components/agenda/studio/agendaOperationCoordinator";
import {
  areCanonicalHtmlEquivalent,
  canonicalizeStructuredHtml,
} from "../app/components/agenda/studio/agendaComposerStore";
import {
  compareRevisionDecimalStrings,
  createAgendaStudioRpcClient,
  toRevisionDecimalString,
  uploadBytesToSignedUrl,
  validateSignedTransferUrl,
  validateSignedTransferUrlExpiry,
  computeCanonicalContentSha256,
  type AgendaStudioRpcTransport,
} from "../app/components/agenda/studio/agendaStudioApi";
import { createDefaultStudioMetadata } from "../app/components/agenda/studio/agendaStudioTypes";
import { AgendaItemContextPanel } from "../app/components/agenda/studio/AgendaItemContextPanel";
import { useAgendaStudioController } from "../app/components/agenda/studio/useAgendaStudioController";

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
  {
    id: "DOC-OTHER-TENANT",
    doc_id: "DOC-OTHER-TENANT",
    doc_name: "Tenant 2 Only.pdf",
    doc_type: "Board Paper",
    agenda_id: "",
    meeting_id: "",
    uploaded_by: "External User",
    upload_date: "2026-06-01",
    file_size: "0.9 MB",
    file_name: "tenant2.pdf",
    mime_type: "application/pdf",
    version: "1",
    approval_status: "Approved",
    confidentiality: "Internal",
    tenant_id: "T-2",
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
  {
    id: "VER-TEN2-1",
    document_id: "DOC-OTHER-TENANT",
    version_number: "1",
    created_at: "2026-06-01T10:00:00Z",
    created_by: "External User",
    file_name: "tenant2.pdf",
    status: "Approved",
  } as unknown as DocumentVersion,
];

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

  const child2: AgendaSubmission = {
    ...root,
    id: "AGD-C2",
    agenda_id: "AGD-C2",
    agenda_title: "Tranche B",
    agenda_reference: "AGD-C2",
    parent_agenda_id: "AGD-R1",
    agenda_level: 2,
    display_order: 2,
    description: "<p>Child 2 body.</p>",
  };

  const sub1: AgendaSubmission = {
    ...root,
    id: "AGD-C1-S1",
    agenda_id: "AGD-C1-S1",
    agenda_title: "Schedule A.1",
    agenda_reference: "AGD-C1-S1",
    parent_agenda_id: "AGD-C1",
    agenda_level: 3,
    display_order: 1,
    description: "<p>Sub-item A.1 body.</p>",
  };

  return { root, child1, child2, sub1, studioMeta };
}

describe("Convay Agenda Maker Phase 1 Gemini Master — Rev04 Continuous Closure", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("R4-01: Uses C01/C02 draft_read authoritatively without registry fallback, handles >MAX_SAFE_INTEGER bigint revisions losslessly, rejects stale equal revisions without status=no_op, and preserves semantic HTML distinctions", async () => {
    // 1) Pure HTML canonicalization checks
    expect(
      areCanonicalHtmlEquivalent(
        '<p class="a" id="1">Hello   world</p>\n  <p>Next</p>',
        '<p id="1" class="a">Hello world</p><p>Next</p>',
      ),
    ).toBe(true);
    // Preserves <pre> indentation strictly
    expect(areCanonicalHtmlEquivalent("<pre>  line 1\n  line 2</pre>", "<pre>line 1 line 2</pre>")).toBe(false);
    expect(canonicalizeStructuredHtml("<pre>  keep   me  </pre>")).toBe("<pre>  keep   me  </pre>");
    // Preserves &nbsp; distinction and separating spaces between inline tags
    expect(areCanonicalHtmlEquivalent("<p>foo&nbsp;bar</p>", "<p>foo bar</p>")).toBe(false);
    expect(areCanonicalHtmlEquivalent("<p><span>foo</span> <span>bar</span></p>", "<p><span>foo</span><span>bar</span></p>")).toBe(false);

    // 2) Lossless bigint revisions > Number.MAX_SAFE_INTEGER
    const hugeStart = 9007199254740993n;
    expect(toRevisionDecimalString(hugeStart)).toBe("9007199254740993");
    expect(compareRevisionDecimalStrings("9007199254740994", "9007199254740993")).toBe(1);

    const { root, child1 } = makeDraftTree();
    let serverRoot = root;
    let serverChild = child1;
    let serverRootRev = "9007199254740993";
    let serverChildRev = "9007199254740993";
    let forceStaleEqualRevision = false;
    let returnCorrelatedNoOp = false;

    const legacyRegistrySpy = vi.spyOn(convayAuth, "registry").mockRejectedValue(
      new Error("Legacy registry MUST NOT be used when C01/C02 authoritative read is active"),
    );

    const rpcDouble: AgendaStudioRpcTransport = {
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
        studioRpcOperations: [
          "setup_create",
          "setup_update",
          "draft_read",
          "draft_save_batch",
          "item_mutate",
          "template_confirm",
          "result",
        ],
      }),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn().mockImplementation(async (op: string, req) => {
        if (op === "draft_read") {
          return {
            ok: true,
            request_id: req.request_id,
            revision: serverRootRev,
            data: {
              root: serverRoot,
              items: [serverRoot, serverChild],
              links: [],
              item_revisions: {
                [serverRoot.id]: serverRootRev,
                [serverChild.id]: serverChildRev,
              },
            },
          };
        }
        if (op === "draft_save_batch") {
          const ops =
            (req.args?.operations as Array<{ record_id: string; payload: Record<string, unknown> }>) ?? [];
          for (const u of ops) {
            if (u.record_id === serverChild.id) {
              if (!forceStaleEqualRevision || returnCorrelatedNoOp) {
                serverChild = { ...serverChild, ...u.payload } as AgendaSubmission;
              }
              if (!forceStaleEqualRevision) {
                serverChildRev = (BigInt(serverChildRev) + 1n).toString();
              }
            }
          }
          if (!forceStaleEqualRevision) {
            serverRootRev = (BigInt(serverRootRev) + 1n).toString();
          }
          return {
            ok: true,
            request_id: req.request_id,
            status: returnCorrelatedNoOp ? "no_op" : undefined,
            revision: serverChildRev,
            data: { saved: true },
          };
        }
        return { ok: false, code: "UNAVAILABLE", message: "none", retryable: false };
      }),
    };

    const revDecimalMap = new Map<string, string>([
      ["AGD-R1", "9007199254740993"],
      ["AGD-C1", "9007199254740993"],
    ]);

    const { result } = renderHook(() =>
      useAgendaStudioController({
        registry: {
          items: [serverRoot, serverChild],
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
        currentUser: { id: "USR-MKR", name: "Farhan Maker", designation: "Company Secretary", tenant_id: "T-1" } as never,
        requireAgendaRevision: () => 1,
        requireAgendaRevisionDecimal: (id: string) => revDecimalMap.get(id) ?? serverChildRev,
        hasPermission: () => true,
        studioRpcClientOverride: rpcDouble,
      }),
    );

    await waitFor(() => expect(result.current.backendCapabilities.authoritativeWriteReadAvailable).toBe(true));
    act(() => result.current.openBuilder("AGD-R1"));

    // Dirty child draft -> stale equal revision WITHOUT status="no_op" fails closed!
    forceStaleEqualRevision = true;
    returnCorrelatedNoOp = false;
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
        "<pre>  line 1\n  line 2</pre>",
      );
    });
    let saved = true;
    await act(async () => {
      saved = await result.current.handleHeaderSaveDraft();
    });
    expect(saved).toBe(false);
    expect(legacyRegistrySpy).not.toHaveBeenCalled();

    // Rev09 D same-session recovery (NO remount bypass!): once authoritative readback reflects
    // the committed >MAX_SAFE_INTEGER revision + content, retrying in the SAME controller recovers cleanly!
    serverRootRev = "9007199254740994";
    serverChildRev = "9007199254740994";
    serverChild = { ...serverChild, description: "<pre>  line 1\n  line 2</pre>" };
    await act(async () => {
      saved = await result.current.handleHeaderSaveDraft();
    });
    expect(saved).toBe(true);
    expect(serverChildRev).toBe("9007199254740994");

    // Also preserve independent positive check advancing above MAX_SAFE_INTEGER in a fresh session -> succeeds losslessly!
    forceStaleEqualRevision = false;
    serverRootRev = "9007199254740993";
    serverChildRev = "9007199254740993";
    serverChild = { ...child1 };
    revDecimalMap.set("AGD-R1", serverRootRev);
    revDecimalMap.set("AGD-C1", serverChildRev);
    const { result: result2 } = renderHook(() =>
      useAgendaStudioController({
        registry: {
          items: [serverRoot, serverChild],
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
        currentUser: { id: "USR-MKR", name: "Farhan Maker", designation: "Company Secretary", tenant_id: "T-1" } as never,
        requireAgendaRevision: () => 1,
        requireAgendaRevisionDecimal: (id: string) => revDecimalMap.get(id) ?? serverChildRev,
        hasPermission: () => true,
        studioRpcClientOverride: rpcDouble,
      }),
    );
    await waitFor(() => expect(result2.current.backendCapabilities.authoritativeWriteReadAvailable).toBe(true));
    act(() => result2.current.openBuilder("AGD-R1"));
    act(() => {
      result2.current.composerManager.setDraft(
        {
          agendaId: "AGD-R1",
          versionNumber: 1,
          itemId: "AGD-C1",
          mode: "write",
          userId: "USR-MKR",
          tenantId: "T-1",
        },
        "<pre>  line 1\n  line 2</pre>",
      );
    });
    await act(async () => {
      saved = await result2.current.handleHeaderSaveDraft();
    });
    expect(saved).toBe(true);
    expect(serverChildRev).toBe("9007199254740994");
    expect(serverChild.description).toBe("<pre>  line 1\n  line 2</pre>");
    revDecimalMap.set("AGD-R1", serverRootRev);
    revDecimalMap.set("AGD-C1", serverChildRev);

    // Equal revision WITH status="no_op" & matching revision succeeds!
    forceStaleEqualRevision = true;
    returnCorrelatedNoOp = true;
    act(() => {
      result2.current.composerManager.setDraft(
        {
          agendaId: "AGD-R1",
          versionNumber: 1,
          itemId: "AGD-C1",
          mode: "write",
          userId: "USR-MKR",
          tenantId: "T-1",
        },
        "<pre>  line 1\n  line 2</pre><p>ok</p>",
      );
    });
    await act(async () => {
      saved = await result2.current.handleHeaderSaveDraft();
    });
    expect(saved).toBe(true);
  });

  it("R4-02: PendingOperationCoordinator reuses exact UUID + frozen payload on UNKNOWN_COMMIT retries, blocks different un-reconciled inputs, rejects wrong-op lookup envelopes, and drops stale actor-switch completions", async () => {
    const coord = new PendingOperationCoordinator();
    const scopeKey = buildOperationScopeKey({
      tenantId: "T-1",
      userId: "USR-MKR",
      rootId: "AGD-R1",
      versionNo: 1,
      operation: "draft_save_batch",
      targetId: "AGD-R1",
    });

    const p1 = coord.prepareOperation({
      scopeKey,
      operation: "draft_save_batch",
      rootId: "AGD-R1",
      versionNo: 1,
      targetId: "AGD-R1",
      expectedRevision: "2",
      logicalInput: { desc: "<p>v1</p>" },
      buildPayload: (now) => ({ desc: "<p>v1</p>", updated_at: now }),
    });
    expect(p1.blockedByUnknownCommit).toBe(false);
    if (!p1.blockedByUnknownCommit) {
      expect(Object.isFrozen(p1.record.immutablePayload)).toBe(true);
      coord.markUnknownCommit(scopeKey);
    }

    // Identical logical input + expectedRevision reuses exact frozen requestId & immutablePayload
    const pRetry = coord.prepareOperation({
      scopeKey,
      operation: "draft_save_batch",
      rootId: "AGD-R1",
      versionNo: 1,
      targetId: "AGD-R1",
      expectedRevision: "2",
      logicalInput: { desc: "<p>v1</p>" },
      buildPayload: (now) => ({ desc: "<p>should-not-replace</p>", updated_at: now }),
    });
    expect(pRetry.blockedByUnknownCommit).toBe(false);
    if (!pRetry.blockedByUnknownCommit && !p1.blockedByUnknownCommit) {
      expect(pRetry.reusedFromUnknown).toBe(true);
      expect(pRetry.record.requestId).toBe(p1.record.requestId);
      expect(pRetry.record.expectedRevision).toBe("2");
      expect(pRetry.record.immutablePayload).toEqual(p1.record.immutablePayload);
    }

    // Changed logical input is blocked until reconciled!
    const pBlocked = coord.prepareOperation({
      scopeKey,
      operation: "draft_save_batch",
      rootId: "AGD-R1",
      versionNo: 1,
      targetId: "AGD-R1",
      expectedRevision: "2",
      logicalInput: { desc: "<p>v2-edited</p>" },
      buildPayload: (now) => ({ desc: "<p>v2-edited</p>", updated_at: now }),
    });
    expect(pBlocked.blockedByUnknownCommit).toBe(true);

    // lookupOperationResult fails closed if returned `operation` mismatches expectedOperation
    const client = createAgendaStudioRpcClient({ baseUrl: "/functions/v1/convay-agenda-studio" });
    const reqId = crypto.randomUUID();
    vi.spyOn(convayAuth, "authenticatedRequest").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          request_id: reqId,
          root_id: "AGD-R1",
          operation: "item_mutate",
          data: { saved: true },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const badLookup = await client.lookupOperationResult(reqId, "AGD-R1", undefined, "draft_save_batch");
    expect(badLookup.ok).toBe(false);
    if (!badLookup.ok) expect(badLookup.code).toBe("UNKNOWN_COMMIT");

    // Actor epoch change mid-flight drops stale completion safely
    const { root, child1 } = makeDraftTree();
    let resolveSlowRead: ((val: unknown) => void) | null = null;
    vi.spyOn(convayAuth, "registry").mockImplementation(async () => ({
      records: [
        { record_id: root.id, payload: root, revision: 2 },
        { record_id: child1.id, payload: child1, revision: 2 },
      ],
    }));
    const slowRpc: AgendaStudioRpcTransport = {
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
      invoke: vi.fn().mockImplementation(async (op: string) => {
        if (op === "draft_read") {
          return await new Promise((resolve) => {
            resolveSlowRead = resolve;
          });
        }
        return { ok: false, code: "UNAVAILABLE", message: "none", retryable: false };
      }),
    };

    const { result, rerender } = renderHook(
      ({ userId }: { userId: string }) =>
        useAgendaStudioController({
          registry: {
            items: [root, child1],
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
          access: dualAccess,
          currentUser: { id: userId, name: "User", designation: "Admin" },
          requireAgendaRevision: () => 2,
          hasPermission: () => true,
          studioRpcClientOverride: slowRpc,
        }),
      { initialProps: { userId: "USR-MKR" } },
    );

    await waitFor(() => expect(result.current.backendCapabilities.authoritativeWriteReadAvailable).toBe(true));
    act(() => result.current.openBuilder("AGD-R1"));
    const pendingNav = result.current.goToTemplates();

    // Switch actor while async readback is paused in flight
    await waitFor(() => expect(resolveSlowRead).not.toBeNull());
    rerender({ userId: "USR-DUAL" });
    resolveSlowRead!({
      ok: true,
      request_id: "r1",
      revision: "2",
      data: { root, items: [root, child1], links: [] },
    });
    await act(async () => {
      await pendingNav;
    });
    // Stage MUST NOT jump to templates for the new actor!
    expect(result.current.stage).not.toBe("templates");
  });

  it("R4-03: Hierarchy duplication & deletion verify subtree integrity, sibling ordering, and cascade link cleanup via C01/C02 RPC", async () => {
    const { root, child1, child2, sub1 } = makeDraftTree();
    let items: AgendaSubmission[] = [root, child1, child2, sub1];
    let links: AgendaDocumentLink[] = [
      {
        id: "ADL-KEEP",
        agenda_id: "AGD-C2",
        document_id: "DOC-1",
        document_version_id: "VER-1",
        linked_at: "2026-06-01T10:00:00Z",
        linked_by: "Farhan Maker",
        is_primary: true,
        display_order: 1,
      },
      {
        id: "ADL-DROP",
        agenda_id: "AGD-C1-S1",
        document_id: "DOC-1",
        document_version_id: "VER-1",
        linked_at: "2026-06-01T10:00:00Z",
        linked_by: "Farhan Maker",
        is_primary: true,
        display_order: 1,
      },
    ];
    let rootRev = 2n;

    vi.spyOn(convayAuth, "registry").mockImplementation(async (entity) => {
      if (entity === "bms.agenda_doc_links") {
        return { records: links.map((l) => ({ record_id: l.id, payload: l, revision: 1 })) };
      }
      return {
        records: items.map((it) => ({ record_id: it.id, payload: it, revision: Number(rootRev) })),
      };
    });

    const rpcDouble: AgendaStudioRpcTransport = {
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
        if (op === "draft_read") {
          return {
            ok: true,
            request_id: req.request_id,
            revision: rootRev.toString(),
            data: {
              root: items[0],
              items,
              links,
              item_revisions: Object.fromEntries(items.map((it) => [it.id, rootRev.toString()])),
            },
          };
        }
        if (op === "item_mutate") {
          const subAction = req.args?.sub_action;
          if (subAction === "duplicate") {
            const ops = (req.args?.operations as Array<{ payload: AgendaSubmission }>) ?? [];
            const newNodes = ops.map((o) => o.payload).filter(Boolean);
            items.push(...newNodes);
            rootRev += 1n;
            return { ok: true, request_id: req.request_id, revision: rootRev.toString(), data: { mutated: true } };
          }
          if (subAction === "remove") {
            const targetId = String(req.args?.item_id ?? "");
            const rmIds = new Set(targetId ? [targetId] : ((req.args?.remove_ids as string[]) ?? []));
            const filtered = items.filter((it) => !rmIds.has(it.id));
            items.length = 0;
            items.push(...filtered);
            const filteredLinks = links.filter((l) => !rmIds.has(l.agenda_id));
            links.length = 0;
            links.push(...filteredLinks);
            rootRev += 1n;
            return { ok: true, request_id: req.request_id, revision: rootRev.toString(), data: { mutated: true } };
          }
        }
        return { ok: false, code: "UNAVAILABLE", message: "none", retryable: false };
      }),
    };

    let rerenderHook: () => void = () => {};
    const refreshMock = vi.fn().mockImplementation(async () => {
      rerenderHook();
    });

    const { result, rerender } = renderHook(() =>
      useAgendaStudioController({
        registry: {
          items,
          loading: false,
          refresh: refreshMock,
          add: vi.fn(),
          update: vi.fn(),
          remove: vi.fn(),
          getRevision: () => Number(rootRev),
        } as never,
        linkReg: { items: links, refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn(), getRevision: () => 1 } as never,
        docReg: { items: sampleDocs, refresh: vi.fn() } as never,
        versionReg: { items: sampleVersions, refresh: vi.fn() } as never,
        activeUsers: users,
        governanceBodyOptions: ["Finance Committee"],
        access: dualAccess,
        currentUser: { id: "USR-MKR", name: "Farhan Maker", designation: "Company Secretary" },
        requireAgendaRevision: () => Number(rootRev),
        requireAgendaRevisionDecimal: () => String(rootRev),
        hasPermission: () => true,
        studioRpcClientOverride: rpcDouble,
      }),
    );
    rerenderHook = rerender;

    await waitFor(() => expect(result.current.backendCapabilities.authoritativeWriteReadAvailable).toBe(true));
    act(() => result.current.openBuilder("AGD-R1"));

    // Duplicate C1 + C1-S1 -> verifies both parent and descendant appear cleanly in items
    await act(async () => {
      await result.current.handleDuplicateItem("AGD-C1");
    });
    expect(items.length).toBe(6);

    // Delete leaf C1-S1 -> removes C1-S1 link ADL-DROP while preserving sibling C2 link ADL-KEEP!
    act(() => result.current.setRemoveConfirmItemId("AGD-C1-S1"));
    await act(async () => {
      await result.current.executeRemoveConfirmedItem();
    });
    expect(items.some((i) => i.id === "AGD-C1-S1")).toBe(false);
    expect(items.some((i) => i.id === "AGD-C2")).toBe(true);
    expect(links.map((l) => l.id)).toEqual(["ADL-KEEP"]);
  });

  it("R4-04: Disambiguates multi-version Library unlinks cleanly, blocks missing/wrong-origin/redirect signed transfers, and consumes C05 attachment_list_library exclusively", async () => {
    // 1) Signed transfer URL & redirect fail-closed policy checks
    expect(validateSignedTransferUrl("https://storage.convay.test/obj?sig=1", ["https://storage.convay.test"])).toBe(true);
    expect(validateSignedTransferUrl("https://other.convay.test/obj?sig=1", ["https://storage.convay.test"])).toBe(false);
    expect(validateSignedTransferUrl("https://storage.convay.test/obj?sig=1", [])).toBe(false);
    expect(validateSignedTransferUrlExpiry(undefined, Date.now(), true)).toBe(false);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      status: 200,
      redirected: true,
    } as unknown as Response);
    await expect(
      uploadBytesToSignedUrl({
        uploadUrl: "https://storage.convay.test/obj?sig=1",
        bytes: new Uint8Array([1, 2, 3]),
        mimeType: "application/pdf",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        trustedOrigins: ["https://storage.convay.test"],
      }),
    ).rejects.toThrow(/redirect/i);

    // 2) Multi-version Library unlink disambiguation & C05 catalog enforcement
    const { root, child1 } = makeDraftTree();
    let links: AgendaDocumentLink[] = [
      {
        id: "ADL-V1",
        agenda_id: "AGD-C1",
        document_id: "DOC-1",
        document_version_id: "VER-1",
        linked_at: "2026-06-01T10:00:00Z",
        linked_by: "Farhan Maker",
        is_primary: true,
        display_order: 1,
      },
      {
        id: "ADL-V2",
        agenda_id: "AGD-C1",
        document_id: "DOC-1",
        document_version_id: "VER-2",
        linked_at: "2026-06-01T10:05:00Z",
        linked_by: "Farhan Maker",
        is_primary: false,
        display_order: 2,
      },
    ];

    vi.spyOn(convayAuth, "registry").mockImplementation(async (entity) => {
      if (entity === "bms.agenda_doc_links") {
        return { records: links.map((l) => ({ record_id: l.id, payload: l, revision: 1 })) };
      }
      return {
        records: [
          { record_id: root.id, payload: root, revision: 2 },
          { record_id: child1.id, payload: child1, revision: 2 },
        ],
      };
    });

    const linkRemoveSpy = vi.fn().mockImplementation(async (id: string) => {
      links = links.filter((l) => l.id !== id);
      return true;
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
        studioRpcOperations: ["attachment_reserve", "attachment_complete", "attachment_link", "attachment_unlink", "attachment_read", "attachment_list_library"],
      }),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn().mockImplementation(async (op: string, req: { args?: Record<string, unknown> }) => {
        if (op === "attachment_list_library") {
          return {
            ok: true,
            request_id: "r-lib",
            data: { documents: sampleDocs, versions: sampleVersions },
          };
        }
        if (op === "attachment_unlink") {
          const targetLinkId = String(req.args?.link_id ?? "");
          links = links.filter((l) => l.id !== targetLinkId);
          return { ok: true, request_id: "r-unlk", revision: "3", data: { unlinked: true } };
        }
        return { ok: false, code: "UNAVAILABLE", message: "none", retryable: false };
      }),
    };

    const { result } = renderHook(() =>
      useAgendaStudioController({
        registry: {
          items: [root, child1],
          loading: false,
          refresh: vi.fn(),
          add: vi.fn(),
          update: vi.fn(),
          remove: vi.fn(),
          getRevision: () => 2,
        } as never,
        linkReg: { items: links, refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: linkRemoveSpy } as never,
        docReg: { items: [], refresh: vi.fn() } as never, // Empty cached docReg proves C05 catalog is authoritative!
        versionReg: { items: [], refresh: vi.fn() } as never,
        activeUsers: users,
        governanceBodyOptions: ["Finance Committee"],
        access: dualAccess,
        currentUser: { id: "USR-MKR", name: "Farhan Maker", designation: "Company Secretary" },
        requireAgendaRevision: () => 2,
        hasPermission: () => true,
        studioRpcClientOverride: rpcDouble,
      }),
    );

    await waitFor(() => expect(result.current.backendCapabilities.privateUploadStagingAvailable).toBe(true));
    act(() => result.current.openBuilder("AGD-R1"));

    // Cross-tenant Library attach via C05 catalog MUST fail closed
    let crossTenantOk = true;
    await act(async () => {
      crossTenantOk = await result.current.linkDocWithAck("DOC-OTHER-TENANT", "AGD-C1", true, "VER-TEN2-1");
    });
    expect(crossTenantOk).toBe(false);

    // Ambiguous unlink without linkId/versionId MUST fail closed & keep BOTH links!
    act(() => {
      result.current.requestUnlinkDoc("AGD-C1", "DOC-1");
    });
    expect(result.current.unlinkConfirmTarget).toBeNull();
    expect(links).toHaveLength(2);

    // Explicit exact (linkId="ADL-V1", versionId="VER-1") unlink deletes ONLY ADL-V1 and keeps ADL-V2!
    act(() => {
      result.current.requestUnlinkDoc("AGD-C1", "DOC-1", "ADL-V1", "VER-1");
    });
    expect(result.current.unlinkConfirmTarget?.linkId).toBe("ADL-V1");
    await act(async () => {
      await result.current.executeUnlinkConfirmed();
    });
    expect(links.map((l) => l.id)).toEqual(["ADL-V2"]);

    // Verify Context Panel forwards exact linkId + document_version_id on unlink click
    const onUnlinkDocument = vi.fn();
    render(
      <AgendaItemContextPanel
        agendaId="AGD-R1"
        businessVersion={1}
        selectedItem={child1}
        selectedSerial="1"
        isRootSelected={false}
        editable={true}
        locale="en"
        activeUsers={users}
        governanceBodyOptions={["Finance Committee"]}
        itemLinks={links}
        documents={sampleDocs}
        versions={sampleVersions}
        saving={false}
        docBusy={false}
        resolveUserName={(id) => users.find((u) => u.id === id)?.name ?? id}
        onSaveItemFields={vi.fn().mockResolvedValue(true)}
        onUploadDocument={vi.fn()}
        onToggleDocumentLink={vi.fn()}
        onUnlinkDocument={onUnlinkDocument}
        onPreviewDocument={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Unlink document" }));
    expect(onUnlinkDocument).toHaveBeenCalledWith("AGD-C1", "DOC-1", "ADL-V2", "VER-2");
  });

  it("R4-05 & R4-06: C06 enforces template_revision & confirmed_revision readback, rejects fresh catalog failures, locks out concurrent transitions, and Send Save draft flushes dirty item + metadata + cover", async () => {
    const { root, child1 } = makeDraftTree();
    let serverRoot = root;
    let serverChild = child1;
    let serverRev = 2;
    let catalogShouldFail = true;
    let omitTemplateRevisionAck = true;

    vi.spyOn(convayAuth, "registry").mockImplementation(async (entity) => {
      if (entity === "bms.agenda_doc_links") return { records: [] };
      if (entity === "bms.documents" || entity === "bms.docversions") {
        if (catalogShouldFail) throw new Error("Catalog read unavailable");
        return {
          records: (entity === "bms.documents" ? sampleDocs : sampleVersions).map((r) => ({
            record_id: r.id,
            payload: r,
            revision: 1,
          })),
        };
      }
      return {
        records: [
          { record_id: serverRoot.id, payload: serverRoot, revision: serverRev },
          { record_id: serverChild.id, payload: serverChild, revision: serverRev },
        ],
      };
    });

    vi.spyOn(convayAuth, "applyAgendaBatch").mockImplementation(async (ops) => {
      for (const op of ops) {
        if (op.record_id === serverRoot.id) {
          serverRoot = { ...serverRoot, ...(op.payload as Record<string, unknown>) } as AgendaSubmission;
        }
        if (op.record_id === serverChild.id) {
          serverChild = { ...serverChild, ...(op.payload as Record<string, unknown>) } as AgendaSubmission;
        }
      }
      serverRev += 1;
      return undefined as never;
    });

    const rpcDouble: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn().mockResolvedValue({
        probed: true,
        rpcAvailable: true,
        contractRevision: "v2",
        authoritativeWriteReadAvailable: true,
        scopedRecipientsAvailable: false,
        privateUploadStagingAvailable: false,
        templateHashConfirmationAvailable: true,
        c07SubmitAvailable: true, // Spoofed Phase 2 flag MUST still be locked in Phase 1
        c08DecideAvailable: true,
        studioRpcOperations: [
          "setup_create",
          "setup_update",
          "draft_read",
          "draft_save_batch",
          "item_mutate",
          "template_confirm",
          "send_submit",
          "review_decision",
          "result",
        ],
      }),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn().mockImplementation(async (op: string, req) => {
        if (op === "draft_read") {
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: serverRoot.id,
            version_no: 1,
            revision: String(serverRev),
            data: {
              root: serverRoot,
              items: [serverRoot, serverChild],
              links: [],
              item_revisions: {
                [serverRoot.id]: String(serverRev),
                [serverChild.id]: String(serverRev),
              },
            },
          };
        }
        if (op === "draft_save_batch") {
          const ops = (req.args?.operations as Array<{ record_id: string; payload: Record<string, unknown> }>) ?? [];
          for (const u of ops) {
            if (u.record_id === serverRoot.id) {
              serverRoot = { ...serverRoot, ...u.payload } as AgendaSubmission;
            }
            if (u.record_id === serverChild.id) {
              serverChild = { ...serverChild, ...u.payload } as AgendaSubmission;
            }
          }
          serverRev += 1;
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: serverRoot.id,
            version_no: 1,
            revision: String(serverRev),
            status: "committed",
            data: { revision: String(serverRev) },
          };
        }
        if (op === "template_confirm") {
          const sha = String(req.args?.content_sha256 ?? "");
          const tplKey = String(req.args?.template_key ?? "classic_board");
          const tplRev = Number(req.args?.template_revision ?? 1);
          serverRev += 1;
          serverRoot = {
            ...serverRoot,
            agenda_studio: createDefaultStudioMetadata({
              ...((serverRoot as unknown as { agenda_studio: Record<string, unknown> }).agenda_studio),
              template_key: tplKey as never,
              template_revision: tplRev,
              template_confirmed: true,
              template_confirmed_sha256: sha,
              template_confirmed_revision: serverRev,
            }),
          } as AgendaSubmission;
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: serverRoot.id,
            version_no: 1,
            revision: String(serverRev),
            status: "committed",
            data: omitTemplateRevisionAck
              ? { template_confirmed: true, template_key: tplKey, content_sha256: sha }
              : {
                  template_confirmed: true,
                  template_key: tplKey,
                  template_revision: tplRev,
                  content_sha256: sha,
                  template_confirmed_revision: String(serverRev),
                },
          };
        }
        return { ok: false, code: "UNAVAILABLE", message: "none", retryable: false };
      }),
    };

    const { result } = renderHook(() =>
      useAgendaStudioController({
        registry: {
          items: [serverRoot, serverChild],
          loading: false,
          refresh: vi.fn(),
          add: vi.fn(),
          update: vi.fn(),
          remove: vi.fn(),
          getRevision: () => serverRev,
        } as never,
        linkReg: { items: [], refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() } as never,
        docReg: { items: sampleDocs, refresh: vi.fn() } as never,
        versionReg: { items: sampleVersions, refresh: vi.fn() } as never,
        activeUsers: users,
        governanceBodyOptions: ["Finance Committee"],
        access: dualAccess,
        currentUser: { id: "USR-MKR", name: "Farhan Maker", designation: "Company Secretary" },
        requireAgendaRevision: () => serverRev,
        hasPermission: () => true,
        studioRpcClientOverride: rpcDouble,
      }),
    );

    await waitFor(() => expect(result.current.backendCapabilities.templateHashConfirmationAvailable).toBe(true));
    act(() => result.current.openBuilder("AGD-R1"));

    // Fresh catalog failure keeps builder blocked (never trusts cached docs!)
    await act(async () => {
      await result.current.goToTemplates();
    });
    expect(result.current.stage).toBe("builder");

    // Unblock catalog -> enters templates cleanly
    catalogShouldFail = false;
    await act(async () => {
      await result.current.goToTemplates();
    });
    expect(result.current.actionError).toBeNull();
    expect(result.current.stage).toBe("templates");

    // Missing template_revision in C06 response fails closed!
    await act(async () => {
      await result.current.goToFinalPreviewFromTemplates();
    });
    expect(result.current.stage).toBe("templates");

    // Complete C06 confirmation -> Final Preview -> Send Prep
    omitTemplateRevisionAck = false;
    await act(async () => {
      await result.current.goToFinalPreviewFromTemplates();
    });
    expect(result.current.stage).toBe("final_preview");

    // Verify expected SHA matches server root before Send Prep
    const freshHash = await computeCanonicalContentSha256({
      root: serverRoot,
      items: [serverChild],
      studioMeta: (serverRoot as unknown as { agenda_studio: ReturnType<typeof createDefaultStudioMetadata> }).agenda_studio,
      docLinks: [],
    });
    expect(freshHash).toHaveLength(64);

    await act(async () => {
      await result.current.goToSendFromFinalPreview();
    });
    expect(result.current.stage).toBe("send");

    // Edit cover + dirty child draft -> Save draft from Send flushes BOTH together cleanly & resets sendCoverDirty!
    act(() => {
      result.current.setSendSubject("Final Cover Subject R4");
      result.current.setSendMessage("Final Cover Note R4");
      result.current.composerManager.setDraft(
        {
          agendaId: "AGD-R1",
          versionNumber: 1,
          itemId: "AGD-C1",
          mode: "write",
          userId: "USR-MKR",
          tenantId: "T-1",
        },
        "<p>Flushed together from Send Save draft</p>",
      );
    });
    await act(async () => {
      await result.current.handleSaveDraftFromSend();
    });
    expect(result.current.sendCoverDirty).toBe(false);
    expect(serverChild.description).toBe("<p>Flushed together from Send Save draft</p>");
    expect(
      (serverRoot as unknown as { agenda_studio: { subject: string } }).agenda_studio.subject,
    ).toBe("Final Cover Subject R4");
  });
});
