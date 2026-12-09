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
  buildCanonicalAgendaHashPayload,
  buildCapabilityScopeKey,
  compareUtf8CodeUnits,
  computeCanonicalContentSha256,
  computeSha256Hex,
  createAgendaStudioRpcClient,
  createStudioRequestId,
  isValidUuid,
  mapSqlStateToStudioErrorCode,
  toRevisionDecimalString,
  validateSignedTransferUrl,
  type AgendaStudioRpcTransport,
} from "../app/components/agenda/studio/agendaStudioApi";
import { ScopedComposerStateManager } from "../app/components/agenda/studio/agendaComposerStore";
import {
  buildAgendaAttachmentProjections,
  createDefaultStudioMetadata,
  type AgendaStagedAttachmentLink,
} from "../app/components/agenda/studio/agendaStudioTypes";
import { validateTemplateStage } from "../app/components/agenda/studio/agendaValidationAndReadiness";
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
  } as BmsUser,
  {
    id: "USR-CHK",
    name: "Tariq Approver",
    email: "tariq@convay.test",
    designation: "Audit Chair",
    user_type: "Board Member",
    account_status: "active",
  } as BmsUser,
];

const dualAccess: AccessSnapshot = {
  loaded: true,
  error: null,
  is_super_admin: false,
  effective_permissions: ["agd_view", "agd_submit", "agd_approve", "doc_view"],
  user_role_ids: ["R-DUAL"],
  roles: [],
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
    version: "2.0",
    approval_status: "Approved",
  } as BoardDocument,
  {
    id: "DOC-ARCH",
    doc_id: "DOC-ARCH",
    doc_name: "Archived Memo.pdf",
    file_name: "Archived-Memo.pdf",
    content_type: "file",
    mime_type: "application/pdf",
    version: "1.0",
    approval_status: "Archived",
  } as BoardDocument,
];

const sampleVersions: DocumentVersion[] = [
  {
    id: "VER-1",
    version_id: "VER-1",
    document_id: "DOC-1",
    version_number: "1.0",
  } as DocumentVersion,
  {
    id: "VER-2",
    version_id: "VER-2",
    document_id: "DOC-1",
    version_number: "2.0",
  } as DocumentVersion,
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

describe("Convay Agenda Maker V2.0 Phase 1 Frontend Master — Rev02 Hardening", () => {
  it("R2-05: Computes genuine NIST FIPS 180-4 SHA-256 vectors, uses UTF-8 code-unit sorting, and fails closed if crypto.subtle is unavailable", async () => {
    expect(await computeSha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(await computeSha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );

    // UTF-8 code-unit deterministic order ("B" < "a" regardless of locale)
    expect(compareUtf8CodeUnits("B", "a")).toBeLessThan(0);

    // Canonical hash includes staged attachments & library attachments & template revision
    const { root, child, studioMeta } = makeDraftTree();
    const staged: AgendaStagedAttachmentLink = {
      origin: "staged",
      link_id: "STL-1",
      agenda_id: "AGD-C1",
      upload_id: "UPL-1",
      file_name: "draft-notes.pdf",
      mime_type: "application/pdf",
      bytes: 120,
      sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      display_order: 1,
    };
    const payloadWithoutStaged = buildCanonicalAgendaHashPayload({
      root,
      items: [child],
      studioMeta,
      docLinks: [],
    });
    const payloadWithStaged = buildCanonicalAgendaHashPayload({
      root,
      items: [child],
      studioMeta: { ...studioMeta, staged_attachments: [staged] },
      docLinks: [],
    });
    expect(payloadWithoutStaged).not.toBe(payloadWithStaged);

    const shaNoStaged = await computeCanonicalContentSha256({
      root,
      items: [child],
      studioMeta,
      docLinks: [],
    });
    const shaWithStaged = await computeCanonicalContentSha256({
      root,
      items: [child],
      studioMeta: { ...studioMeta, staged_attachments: [staged] },
      docLinks: [],
    });
    expect(shaNoStaged).not.toBe(shaWithStaged);
    expect(shaNoStaged).toMatch(/^[0-9a-f]{64}$/);

    // Fail closed when crypto.subtle is unavailable (zero custom toy hash fallback!)
    const originalCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, "crypto", {
      value: {},
      configurable: true,
    });
    try {
      await expect(computeSha256Hex("abc")).rejects.toMatchObject({
        code: "DEPENDENCY_UNAVAILABLE",
      });
    } finally {
      Object.defineProperty(globalThis, "crypto", {
        value: originalCrypto,
        configurable: true,
      });
    }
  });

  it("R2-02: Enforces RFC 4122 UUIDs, decimal-string revisions, strict 2xx envelope validation, UNKNOWN_COMMIT + same-UUID result lookup, and isolated/abortable capability caching", async () => {
    const reqId = createStudioRequestId();
    expect(isValidUuid(reqId)).toBe(true);
    expect(isValidUuid("att-res-1234")).toBe(false);
    expect(toRevisionDecimalString(5)).toBe("5");
    expect(toRevisionDecimalString("42")).toBe("42");
    expect(toRevisionDecimalString("0")).toBeNull();
    expect(toRevisionDecimalString("abc")).toBeNull();

    // SQLSTATE mapping
    expect(mapSqlStateToStudioErrorCode("42501")).toBe("FORBIDDEN");
    expect(mapSqlStateToStudioErrorCode("22023")).toBe("VALIDATION");
    expect(mapSqlStateToStudioErrorCode("40001")).toBe("CONFLICT");
    expect(mapSqlStateToStudioErrorCode("23503")).toBe("DEPENDENCY_UNAVAILABLE");
    expect(mapSqlStateToStudioErrorCode("23514")).toBe("INVALID_STATE");

    const client = createAgendaStudioRpcClient();

    // Invalid non-UUID request_id is rejected before hitting network
    const badUuidRes = await client.invoke("template_confirm", {
      request_id: "not-a-uuid",
      root_id: "AGD-R1",
      expected_revision: "3",
      args: {},
    });
    expect(badUuidRes.ok).toBe(false);
    if (!badUuidRes.ok) expect(badUuidRes.code).toBe("VALIDATION");

    // Missing decimal-string expected_revision on mutation is rejected client-side
    const badRevRes = await client.invoke("template_confirm", {
      request_id: createStudioRequestId(),
      root_id: "AGD-R1",
      expected_revision: null,
      args: {},
    });
    expect(badRevRes.ok).toBe(false);
    if (!badRevRes.ok) expect(badRevRes.code).toBe("VALIDATION");

    // Malformed HTTP 200 envelope (missing ok: true) MUST fail closed with UNKNOWN_COMMIT (no arbitrary 2xx success!)
    const sentId = createStudioRequestId();
    vi.spyOn(convayAuth, "authenticatedRequest").mockResolvedValueOnce(
      new Response(JSON.stringify({ weird: true }), { status: 200 }),
    );
    const malformedRes = await client.invoke("template_confirm", {
      request_id: sentId,
      root_id: "AGD-R1",
      expected_revision: "3",
      args: { template_key: "classic_board" },
    });
    expect(malformedRes.ok).toBe(false);
    if (!malformedRes.ok) expect(malformedRes.code).toBe("UNKNOWN_COMMIT");

    // Echoed request_id mismatch MUST fail closed with UNKNOWN_COMMIT
    vi.spyOn(convayAuth, "authenticatedRequest").mockResolvedValueOnce(
      new Response(
        JSON.stringify({ ok: true, request_id: createStudioRequestId(), revision: "4", data: { ok: 1 } }),
        { status: 200 },
      ),
    );
    const mismatchRes = await client.invoke("template_confirm", {
      request_id: sentId,
      root_id: "AGD-R1",
      expected_revision: "3",
      args: { template_key: "classic_board" },
    });
    expect(mismatchRes.ok).toBe(false);
    if (!mismatchRes.ok) expect(mismatchRes.code).toBe("UNKNOWN_COMMIT");

    // Same-UUID result lookup reuses exact original request_id
    const lookupSpy = vi.spyOn(convayAuth, "authenticatedRequest").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          request_id: sentId,
          operation: "result",
          root_id: "AGD-R1",
          version_no: 1,
          revision: "4",
          data: { committed: true, operation: "template_confirm" },
        }),
        { status: 200 },
      ),
    );
    const lookupRes = await client.lookupOperationResult(sentId, "AGD-R1");
    expect(lookupRes.ok).toBe(true);
    const lastLookupCall = lookupSpy.mock.calls[lookupSpy.mock.calls.length - 1];
    const sentBody = JSON.parse(String(lastLookupCall?.[1]?.body ?? "{}")) as {
      p_operation?: string;
      p_request?: { request_id?: string };
    };
    expect(sentBody.p_operation).toBe("result");
    expect(sentBody.p_request?.request_id).toBe(sentId);

    // Capability probe rejects partial C05 ops even with valid contract_revision "v2.0"
    vi.spyOn(convayAuth, "authenticatedRequest").mockImplementationOnce(async (_url, init) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as { p_request?: { request_id?: string } };
      return new Response(
        JSON.stringify({
          ok: true,
          request_id: parsed.p_request?.request_id ?? createStudioRequestId(),
          data: {
            contract_revision: "v2.0",
            operations: ["attachment_reserve", "attachment_complete", "template_confirm"], // missing 4 C05 ops!
            private_upload_staging: true,
            template_hash_confirmation: true,
          },
        }),
        { status: 200 },
      );
    });
    const scopeA = buildCapabilityScopeKey("USR-MKR", "T-1", dualAccess);
    const scopeB = buildCapabilityScopeKey("USR-CHK", "T-1", {
      ...dualAccess,
      effective_permissions: ["agd_view"],
    });
    expect(scopeA).not.toBe(scopeB);
    const capPartial = await client.probeCapabilities(scopeA);
    expect(capPartial.privateUploadStagingAvailable).toBe(false);
    expect(capPartial.templateHashConfirmationAvailable).toBe(true);

    // Unsupported contract_revision fails closed even if operations are listed
    vi.spyOn(convayAuth, "authenticatedRequest").mockImplementationOnce(async (_url, init) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as { p_request?: { request_id?: string } };
      return new Response(
        JSON.stringify({
          ok: true,
          request_id: parsed.p_request?.request_id ?? createStudioRequestId(),
          data: {
            contract_revision: "unsupported-999",
            operations: ["template_confirm"],
          },
        }),
        { status: 200 },
      );
    });
    const capBadContract = await client.probeCapabilities(`${scopeA}::bad`);
    expect(capBadContract.rpcAvailable).toBe(false);
    expect(capBadContract.templateHashConfirmationAvailable).toBe(false);

    // Aborted/stale in-flight probe after resetCapabilityCache NEVER repopulates cache
    let resolveDelayed!: (resp: Response) => void;
    const delayedPromise = new Promise<Response>((resolve) => {
      resolveDelayed = resolve;
    });
    vi.spyOn(convayAuth, "authenticatedRequest").mockImplementationOnce(() => delayedPromise);
    const inFlight = client.probeCapabilities(scopeB);
    client.resetCapabilityCache();
    resolveDelayed(
      new Response(
        JSON.stringify({
          ok: true,
          request_id: createStudioRequestId(),
          data: { contract_revision: "2026-06-01", operations: ["template_confirm"] },
        }),
        { status: 200 },
      ),
    );
    await inFlight;
    // Next probe for scopeB MUST execute a fresh network call (not serve the stale aborted response)
    const freshSpy = vi.spyOn(convayAuth, "authenticatedRequest");
    freshSpy.mockClear();
    freshSpy.mockResolvedValueOnce(new Response(JSON.stringify({ message: "not found" }), { status: 404 }));
    const afterReset = await client.probeCapabilities(scopeB);
    expect(freshSpy).toHaveBeenCalledTimes(1);
    expect(afterReset.rpcAvailable).toBe(false);
  });

  it("R2-01: Authoritative flush keeps dirty buffer on ack-but-stale readback, syncs normalized server HTML on success, and supports C04 scoped recipient search", async () => {
    const { root, child } = makeDraftTree();
    let serverItems: AgendaSubmission[] = [root, child];
    const serverRevs = new Map<string, number>([
      ["AGD-R1", 3],
      ["AGD-C1", 3],
    ]);
    let returnStaleReadback = true;

    vi.spyOn(convayAuth, "applyAgendaBatch").mockImplementation(async (ops) => {
      if (returnStaleReadback) {
        // Simulate server acking write WITHOUT updating readback/revision (stale readback!)
        return undefined as never;
      }
      serverItems = serverItems.map((item) => {
        const op = ops.find((o) => o.record_id === item.id);
        if (!op?.payload) return item;
        serverRevs.set(item.id, (serverRevs.get(item.id) ?? 3) + 1);
        const normalizedDesc =
          typeof op.payload.description === "string"
            ? op.payload.description.replace(/\s+/g, " ")
            : item.description;
        return { ...item, ...op.payload, description: normalizedDesc } as AgendaSubmission;
      });
      return undefined as never;
    });

    vi.spyOn(convayAuth, "registry").mockImplementation(async (entity) => {
      if (entity === "bms.agenda_doc_links") return { records: [] };
      return {
        records: serverItems.map((p) => ({
          record_id: p.id,
          payload: p,
          revision: serverRevs.get(p.id) ?? 3,
        })),
      };
    });

    const rpcDouble: AgendaStudioRpcTransport = {
      invoke: vi.fn().mockImplementation(async (op: string, req: { request_id: string; args?: Record<string, unknown> }) => {
        if (op === "recipients_search") {
          return {
            ok: true,
            request_id: req.request_id,
            data: { users: [users[1]] },
          };
        }
        if (op === "draft_save_batch") {
          const ops = (req.args?.operations as Array<{ record_id: string; payload: Record<string, unknown> }>) ?? [];
          if (!returnStaleReadback) {
            serverItems = serverItems.map((item) => {
              const found = ops.find((o) => o.record_id === item.id);
              if (!found?.payload) return item;
              serverRevs.set(item.id, (serverRevs.get(item.id) ?? 3) + 1);
              const normalizedDesc =
                typeof found.payload.description === "string"
                  ? found.payload.description.replace(/\s+/g, " ")
                  : item.description;
              return { ...item, ...found.payload, description: normalizedDesc } as AgendaSubmission;
            });
          }
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            revision: String(serverRevs.get("AGD-R1") ?? 3),
            status: "committed",
            data: { revision: String(serverRevs.get("AGD-R1") ?? 3) },
          };
        }
        if (op === "draft_read") {
          if (!returnStaleReadback) {
            // Once server stops serving stale readback, reflect the committed normalized text + bumped revision
            const childRec = serverItems.find((i) => i.id === "AGD-C1");
            if (childRec && childRec.description !== "<p>Dirty server normalized text</p>") {
              serverItems = serverItems.map((item) =>
                item.id === "AGD-C1"
                  ? ({ ...item, description: "<p>Dirty server normalized text</p>" } as AgendaSubmission)
                  : item,
              );
              serverRevs.set("AGD-C1", (serverRevs.get("AGD-C1") ?? 3) + 1);
            }
          }
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            revision: String(serverRevs.get("AGD-R1") ?? 3),
            data: {
              root: serverItems[0],
              items: serverItems,
              links: [],
              item_revisions: Object.fromEntries(
                Array.from(serverRevs.entries()).map(([k, v]) => [k, String(v)]),
              ),
            },
          };
        }
        return { ok: false, code: "UNAVAILABLE", message: "Unsupported", retryable: false };
      }),
      probeCapabilities: vi.fn().mockResolvedValue({
        probed: true,
        rpcAvailable: true,
        contractRevision: "2026-06-01",
        authoritativeWriteReadAvailable: true,
        scopedRecipientsAvailable: true,
        privateUploadStagingAvailable: false,
        templateHashConfirmationAvailable: false,
        c07SubmitAvailable: false,
        c08DecideAvailable: false,
        studioRpcOperations: [
          "setup_create",
          "setup_update",
          "draft_read",
          "draft_save_batch",
          "item_mutate",
          "recipients_search",
          "result",
        ],
      }),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
    };

    const { result } = renderHook(() =>
      useAgendaStudioController({
        registry: {
          items: serverItems,
          loading: false,
          refresh: vi.fn().mockResolvedValue(undefined),
          add: vi.fn(),
          update: vi.fn(),
          remove: vi.fn(),
          getRevision: (id: string) => serverRevs.get(id) ?? 3,
        } as never,
        linkReg: { items: [], refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() } as never,
        docReg: { items: sampleDocs, refresh: vi.fn() } as never,
        versionReg: { items: sampleVersions, refresh: vi.fn() } as never,
        activeUsers: users,
        governanceBodyOptions: ["Finance Committee"],
        governanceBodies: [{ id: "GB-FIN", name: "Finance Committee" }],
        access: dualAccess,
        currentUser: { id: "USR-MKR", name: "Farhan Maker", designation: "Company Secretary" },
        requireAgendaRevision: (id: string) => serverRevs.get(id) ?? 3,
        hasPermission: () => true,
        studioRpcClientOverride: rpcDouble,
      }),
    );

    await waitFor(() => expect(result.current.backendCapabilities.scopedRecipientsAvailable).toBe(true));

    // C04 recipient search routes through server RPC
    const searchRes = await result.current.searchScopedRecipients("Tariq", "to");
    expect(searchRes.source).toBe("c04_rpc");
    expect(searchRes.users).toHaveLength(1);
    expect(searchRes.users[0].id).toBe("USR-CHK");

    act(() => {
      result.current.openBuilder("AGD-R1");
      result.current.composerManager.setDraft(
        { agendaId: "AGD-R1", versionNumber: 1, itemId: "AGD-C1", mode: "write", userId: "USR-MKR", tenantId: "T-1" },
        "<p>Dirty   server   normalized   text</p>",
      );
    });

    // 1) Ack-but-stale readback MUST fail closed and PRESERVE dirty buffer intact!
    await act(async () => {
      const ok = await result.current.handleHeaderSaveDraft();
      expect(ok).toBe(false);
    });
    expect(result.current.saveStatusText).toBe("Save failed");
    expect(
      result.current.composerManager.getDraft({
        agendaId: "AGD-R1",
        versionNumber: 1,
        itemId: "AGD-C1",
        mode: "write",
        userId: "USR-MKR",
        tenantId: "T-1",
      }),
    ).toContain("Dirty");

    // 2) Now server persists & advances revision with normalized spacing -> flush succeeds and syncs normalized text!
    returnStaleReadback = false;
    await act(async () => {
      const ok = await result.current.handleHeaderSaveDraft();
      expect(ok).toBe(true);
    });
    expect(result.current.saveStatusText).toBe("Saved");
    expect(
      result.current.composerManager.getDraft({
        agendaId: "AGD-R1",
        versionNumber: 1,
        itemId: "AGD-C1",
        mode: "write",
        userId: "USR-MKR",
        tenantId: "T-1",
      }),
    ).toBe("<p>Dirty server normalized text</p>");
  });

  it("R2-03: C05 private upload rejects non-HTTPS upload_url, leaves zero pin on failure, completes full reserve->PUT->complete->link->readback, supports attachment_read & attachment_unlink, and keeps Library untouched", async () => {
    expect(validateSignedTransferUrl("https://storage.convay.test/obj?sig=1", ["https://storage.convay.test"])).toBe(true);
    expect(validateSignedTransferUrl("https://storage.convay.test/obj?sig=1")).toBe(false);
    expect(validateSignedTransferUrl("https://evil.convay.test/obj?sig=1", ["https://storage.convay.test"])).toBe(false);
    expect(validateSignedTransferUrl("http://storage.convay.test/obj?sig=1", ["https://storage.convay.test"])).toBe(false);
    expect(validateSignedTransferUrl("", ["https://storage.convay.test"])).toBe(false);

    const { root, child } = makeDraftTree();
    const stagedList: AgendaStagedAttachmentLink[] = [];
    const docAddSpy = vi.fn();

    let returnInsecureUrl = true;
    let rootRevision = 3;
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
          { record_id: root.id, payload: rootWithStaged, revision: rootRevision },
          { record_id: child.id, payload: child, revision: 2 },
        ],
      };
    });

    let lastReservedSha = "b".repeat(64);
    const invokeMock = vi.fn().mockImplementation(async (op: string, req: { request_id: string; args?: Record<string, unknown> }) => {
      if (op === "attachment_reserve") {
        lastReservedSha = String(req.args?.sha256 ?? lastReservedSha);
        return {
          ok: true,
          request_id: req.request_id,
          operation: "attachment_reserve",
          root_id: "AGD-R1",
          version_no: 1,
          revision: String(rootRevision),
          data: {
            upload_id: "UPL-9",
            upload_url: returnInsecureUrl
              ? "http://insecure.convay.test/upload"
              : "https://storage.convay.test/private/UPL-9?sig=abc",
            expires_at: new Date(Date.now() + 300_000).toISOString(),
          },
        };
      }
      if (op === "attachment_complete") {
        lastReservedSha = String(req.args?.sha256 ?? lastReservedSha);
        return {
          ok: true,
          request_id: req.request_id,
          operation: "attachment_complete",
          root_id: "AGD-R1",
          version_no: 1,
          revision: String(rootRevision),
          data: { upload_id: "UPL-9", linked: false },
        };
      }
      if (op === "attachment_link") {
        stagedList.push({
          origin: "staged",
          link_id: "STL-9",
          agenda_id: "AGD-C1",
          upload_id: "UPL-9",
          file_name: "confidential-pack.pdf",
          mime_type: "application/pdf",
          bytes: 12,
          sha256: lastReservedSha,
          display_order: 1,
        });
        rootRevision += 1;
        return {
          ok: true,
          request_id: req.request_id,
          operation: "attachment_link",
          root_id: "AGD-R1",
          version_no: 1,
          revision: String(rootRevision),
          data: { link_id: "STL-9", upload_id: "UPL-9" },
        };
      }
      if (op === "attachment_read") {
        return {
          ok: true,
          request_id: req.request_id,
          operation: "attachment_read",
          root_id: "AGD-R1",
          version_no: 1,
          revision: String(rootRevision),
          data: {
            download_url: "https://storage.convay.test/download/UPL-9?sig=xyz",
            expires_at: new Date(Date.now() + 300_000).toISOString(),
          },
        };
      }
      if (op === "attachment_unlink") {
        stagedList.length = 0;
        rootRevision += 1;
        return {
          ok: true,
          request_id: req.request_id,
          operation: "attachment_unlink",
          root_id: "AGD-R1",
          version_no: 1,
          revision: String(rootRevision),
          data: { unlinked: true },
        };
      }
      return { ok: false, code: "UNAVAILABLE", message: "Unsupported", retryable: false };
    });

    const rpcDouble: AgendaStudioRpcTransport = {
      invoke: invokeMock,
      probeCapabilities: vi.fn().mockResolvedValue({
        probed: true,
        rpcAvailable: true,
        contractRevision: "2026-06-01",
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
        operation: "attachment_reserve",
        root_id: "AGD-R1",
        version_no: 1,
        revision: String(rootRevision),
        status: "committed",
        data: {
          upload_id: "UPL-9",
          upload_url: returnInsecureUrl
            ? "http://insecure.convay.test/upload"
            : "https://storage.convay.test/private/UPL-9?sig=abc",
          expires_at: new Date(Date.now() + 300_000).toISOString(),
        },
      })),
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
          getRevision: () => 2,
        } as never,
        linkReg: { items: [], refresh: vi.fn().mockResolvedValue(undefined), add: vi.fn(), update: vi.fn(), remove: vi.fn() } as never,
        docReg: { items: sampleDocs, refresh: vi.fn(), add: docAddSpy } as never,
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

    // 1) Insecure http:// upload_url MUST fail closed with zero pin!
    let outcome: { ok: boolean; error?: string } = { ok: true };
    await act(async () => {
      outcome = await result.current.handleUploadStagedDocument("AGD-C1", file);
    });
    expect(outcome.ok).toBe(false);
    expect(stagedList).toHaveLength(0);
    expect(docAddSpy).not.toHaveBeenCalled();

    // 2) Valid HTTPS upload_url completes reserve -> PUT -> complete -> link -> authoritative readback!
    returnInsecureUrl = false;
    await act(async () => {
      outcome = await result.current.handleUploadStagedDocument("AGD-C1", file);
    });
    expect(outcome.ok).toBe(true);
    expect(stagedList).toHaveLength(1);
    expect(docAddSpy).not.toHaveBeenCalled(); // NEVER writes into Document Library!
    expect(invokeMock).toHaveBeenCalledWith("attachment_link", expect.anything(), expect.anything());

    // Discriminated projections separate staged vs library cleanly
    const projections = buildAgendaAttachmentProjections({
      itemIds: ["AGD-C1"],
      stagedAttachments: stagedList,
      docLinks: [],
      documents: sampleDocs,
      versions: sampleVersions,
    });
    expect(projections).toHaveLength(1);
    expect(projections[0].origin).toBe("staged");

    // 3) Preview via attachment_read returns signed HTTPS download_url
    const previewRes = await result.current.handlePreviewStagedAttachment("UPL-9", "confidential-pack.pdf");
    expect(previewRes.ok).toBe(true);
    expect(previewRes.downloadUrl).toContain("https://");

    // 4) Unlink via attachment_unlink removes only association
    const unlinked = await result.current.handleUnlinkStagedAttachment("AGD-C1", "STL-9", "UPL-9");
    expect(unlinked).toBe(true);
    expect(stagedList).toHaveLength(0);
  });

  it("R2-04: Rejects archived/unpinned Library docs, dedupes strictly by (agenda_id, document_id, document_version_id), and fails closed on preview when pinned version is missing", async () => {
    const { root, child } = makeDraftTree();
    const links: AgendaDocumentLink[] = [
      {
        id: "ADL-1",
        agenda_id: "AGD-C1",
        document_id: "DOC-1",
        document_version_id: "VER-1",
        linked_at: "2026-06-01T10:00:00Z",
        linked_by: "Farhan Maker",
        is_primary: true,
        display_order: 1,
      },
    ];
    const linkAddSpy = vi.fn().mockImplementation(async (entry: AgendaDocumentLink) => {
      links.push(entry);
      return true;
    });

    vi.spyOn(convayAuth, "registry").mockImplementation(async (entity) => {
      if (entity === "bms.documents") {
        return { records: sampleDocs.map((d) => ({ record_id: d.id, payload: d, revision: 1 })) };
      }
      if (entity === "bms.docversions") {
        return { records: sampleVersions.map((v) => ({ record_id: v.id, payload: v, revision: 1 })) };
      }
      if (entity === "bms.agenda_doc_links") {
        return { records: links.map((l) => ({ record_id: l.id, payload: l, revision: 1 })) };
      }
      return { records: [] };
    });
    vi.spyOn(documentContentStore, "getOriginalFile").mockResolvedValue(new Blob(["pdf"]) as never);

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
        linkReg: { items: links, refresh: vi.fn(), add: linkAddSpy, update: vi.fn(), remove: vi.fn() } as never,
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

    // 1) Archived Library document MUST be rejected
    let ok = true;
    await act(async () => {
      ok = await result.current.linkDocWithAck("DOC-ARCH", "AGD-C1", true);
    });
    expect(ok).toBe(false);
    expect(linkAddSpy).not.toHaveBeenCalled();

    // 2) Duplicate exact (AGD-C1, DOC-1, VER-1) is deduplicated without adding a second row
    await act(async () => {
      ok = await result.current.linkDocWithAck("DOC-1", "AGD-C1", true, "VER-1");
    });
    expect(ok).toBe(true);
    expect(linkAddSpy).not.toHaveBeenCalled();

    // 3) Different explicit version (VER-2) of DOC-1 on AGD-C1 IS allowed!
    await act(async () => {
      ok = await result.current.linkDocWithAck("DOC-1", "AGD-C1", true, "VER-2");
    });
    expect(ok).toBe(true);
    expect(linkAddSpy).toHaveBeenCalledTimes(1);
    expect(linkAddSpy.mock.calls[0][0].document_version_id).toBe("VER-2");

    // 4) Same DOC-1 on DIFFERENT agenda item (AGD-R1) IS allowed!
    await act(async () => {
      ok = await result.current.linkDocWithAck("DOC-1", "AGD-R1", true, "VER-1");
    });
    expect(ok).toBe(true);
    expect(linkAddSpy).toHaveBeenCalledTimes(2);

    // 5) Previewing a missing explicit version MUST fail closed (previewTarget stays null — NEVER substitutes latest!)
    act(() => {
      result.current.handlePreviewDoc("DOC-1", "VER-REVOKED-999");
    });
    expect(result.current.previewTarget).toBeNull();

    // 6) Previewing a valid pinned version opens exact versionId
    act(() => {
      result.current.handlePreviewDoc("DOC-1", "VER-1");
    });
    expect(result.current.previewTarget).toEqual({ docId: "DOC-1", versionId: "VER-1" });
  });

  it("R2-05 & R2-06: Local template pick never self-confirms; C06/C07/C08 fail closed when backend RPC unavailable", async () => {
    const { root, child } = makeDraftTree();
    const applyAgendaBatchSpy = vi.spyOn(convayAuth, "applyAgendaBatch").mockResolvedValue(undefined as never);
    vi.spyOn(convayAuth, "registry").mockImplementation(async (entity) => {
      if (entity === "bms.agenda_doc_links") return { records: [] };
      return {
        records: [
          { record_id: root.id, payload: root, revision: 2 },
          { record_id: child.id, payload: child, revision: 2 },
        ],
      };
    });

    // Fail-closed default capabilities (no C06, no C07, no C08)
    const unavailableRpc: AgendaStudioRpcTransport = {
      invoke: vi.fn().mockResolvedValue({ ok: false, code: "UNAVAILABLE", message: "Not deployed", retryable: false }),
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
        studioRpcOperations: [],
      }),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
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
        studioRpcClientOverride: unavailableRpc,
      }),
    );

    await waitFor(() => expect(result.current.backendCapabilities.probed).toBe(true));

    act(() => result.current.openBuilder("AGD-R1"));
    await act(async () => {
      await result.current.goToTemplates();
    });
    expect(result.current.stage).toBe("templates");

    // Local template pick does NOT write legacy applyAgendaBatch or set template_confirmed=true!
    await act(async () => {
      await result.current.handleSelectTemplate("modern_corporate");
    });
    expect(applyAgendaBatchSpy).not.toHaveBeenCalled();
    expect(result.current.activeStudioMeta.template_key).toBe("modern_corporate");
    expect(result.current.activeStudioMeta.template_confirmed).toBe(false);

    // validateTemplateStage rejects missing SHA-256 even if template_confirmed is true
    expect(
      validateTemplateStage(
        { ...result.current.activeStudioMeta, template_confirmed: true, template_confirmed_sha256: null },
        "abc123",
      ).valid,
    ).toBe(false);

    // Attempting Templates -> Final Preview without C06 fails closed and stays on templates!
    await act(async () => {
      await result.current.goToFinalPreviewFromTemplates();
    });
    expect(result.current.stage).toBe("templates");
    expect(result.current.actionError).toContain("C06");
    expect(applyAgendaBatchSpy).not.toHaveBeenCalled();

    // R2-06: Phase 1 handler guards fail closed on Studio submit, self-approve, and review decision when C07/C08 unavailable!
    await act(async () => {
      await result.current.handleSendForApproval();
    });
    expect(result.current.actionError).toContain("C07");
    expect(applyAgendaBatchSpy).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.handleSendAndSelfApprove("sole");
    });
    expect(result.current.actionError).toContain("C07");
    expect(applyAgendaBatchSpy).not.toHaveBeenCalled();

    let decisionOk = true;
    await act(async () => {
      decisionOk = await result.current.handleReviewDecision("approved");
    });
    expect(decisionOk).toBe(false);
    expect(result.current.actionError).toContain("C08");
    expect(applyAgendaBatchSpy).not.toHaveBeenCalled();
  });

  it("R2-07 & R2-08: Failed setup save retains modal/dialog, discard clears cached cover, Builder header title is static <h1>, preview keeps unsaved edits across refresh, and BN save statuses localize", async () => {
    const { root, child, studioMeta } = makeDraftTree();
    vi.spyOn(convayAuth, "applyAgendaBatch").mockRejectedValueOnce(new Error("SQL timeout"));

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

    // R2-08: Bangla save status localization
    act(() => result.current.openCreateSetup());
    expect(result.current.saveStatusText).toBe("নতুন খসড়া");

    // R2-07: Setup edit failure retains setup stage + dirty confirmation dialog!
    act(() => {
      result.current.openEditSetup("AGD-R1");
      result.current.setSetupValues({ title: "Modified Title Failing Save" });
    });
    act(() => {
      result.current.returnToRegister();
    });
    expect(result.current.pendingNavigationConfirm?.kind).toBe("setup");

    await act(async () => {
      await result.current.confirmSaveAndContinueNavigation();
    });
    // Failed save MUST keep stage="setup", preserve user's edited title, and keep dialog open!
    expect(result.current.stage).toBe("setup");
    expect(result.current.setupValues.title).toBe("Modified Title Failing Save");
    expect(result.current.pendingNavigationConfirm).not.toBeNull();

    // R2-07: Discard clears cached Send cover so reopening restores persisted server cover cleanly
    act(() => {
      result.current.setPendingNavigationConfirm(null);
      result.current.openBuilder("AGD-R1");
    });
    expect(result.current.saveStatusText).toBe("সংরক্ষিত");
    act(() => {
      result.current.setSendSubject("Unsaved Temporary Subject");
      result.current.setSendMessage("Unsaved Temporary Message");
    });
    act(() => {
      result.current.returnToRegister();
    });
    expect(result.current.pendingNavigationConfirm?.kind).toBe("send_cover");
    act(() => {
      result.current.confirmDiscardAndContinueNavigation();
    });
    expect(result.current.stage).toBe("register");
    act(() => {
      result.current.openBuilder("AGD-R1");
    });
    expect(result.current.sendSubject).toBe("Persisted Server Subject");
    expect(result.current.sendMessage).toBe("Persisted Server Cover Message");

    // R2-07 & R2-08: Static non-interactive <h1> title in Builder header + live preview survives unrelated registry refresh while dirty
    const composerManager = new ScopedComposerStateManager();
    const scope = { userId: "USR-MKR", tenantId: "T-1" };
    const mockAi: AgendaAiTransport = {
      getCapabilities: vi.fn().mockResolvedValue({ available: false, models: [], attachmentAnalysisEnabled: false }),
      generate: vi.fn(),
    };
    composerManager.setDraft(
      { agendaId: "AGD-R1", versionNumber: 1, itemId: "AGD-C1", mode: "write", ...scope },
      "<p>Live unsaved preview wording</p>",
    );

    const { rerender } = render(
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
        saveStatusText="অসংরক্ষিত"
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

    // Header title MUST be an <h1>, NOT a <button>
    const headerTitle = screen.getByTestId("builder-header-title");
    expect(headerTitle.tagName).toBe("H1");
    expect(headerTitle.closest("button")).toBeNull();
    expect(screen.getByTestId("builder-save-status").textContent).toBe("অসংরক্ষিত");

    // Preview shows unsaved draft, and SURVIVES an unrelated registry refresh (new root.updated_at)!
    const previewCol = screen.getByTestId("builder-column-preview");
    expect(previewCol.textContent).toContain("Live unsaved preview wording");

    rerender(
      <AgendaThreeColumnBuilder
        root={{ ...root, updated_at: "2026-06-02T12:00:00Z" }}
        childItems={[{ ...child, updated_at: "2026-06-02T12:00:00Z" }]}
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
        saveStatusText="অসংরক্ষিত"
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
    expect(screen.getByTestId("builder-column-preview").textContent).toContain("Live unsaved preview wording");
  });
});
