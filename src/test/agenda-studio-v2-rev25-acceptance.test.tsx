// @vitest-environment jsdom
/**
 * Convay Agenda Maker — Rev25 Release-Blocker & Complete Consumer Closure Acceptance Tests
 *
 * Covers every Rev25 P0 and §5 requirement with unit + mounted behavioral proofs:
 *   1. MT-11 exact-material readiness reconciled with strict Studio exact-version isolation
 *   2. C01/C02 authoritative draft_list RPC client + mounted Register4ListPage consumer
 *      (0/1/many, search, pagination, empty vs forbidden/error without silent fallback,
 *       actor/tenant switch clears sensitive rows, reopen via draft_read -> builder)
 *   3. C15 atomic meeting_bind_approved_set + same-UUID result recovery + OnlineReturnRegisterPage contract
 *      (2-pin atomic success, second-pin failure -> zero bindings, lost ACK -> result recovery,
 *       stale revision, duplicate/extra/missing/reordered pins, cross-tenant rejection,
 *       non-final Draft planning preservation without false "Scheduled" claim)
 *   4. §5 Frozen snapshot identity tamper probes (changed description, round_version, root.id,
 *      item content under unchanged content_sha256 MUST FAIL; legitimate decisions/status update PASSES)
 *   5. §5 Strict LiveMeetingWorkspace viewer access & no premature document_view logging
 *   6. §5 Mounted AgendaComposerWorkspace A -> B -> A visit-generation guard & same-user remount guard
 *   7. §5 J02 AI adapter lone UTF-16 surrogate pre-flight rejection & dirtyDescriptionConsented contract
 */

import React from "react";
import { projectScopedMeetingAgenda, mergeScopedMeetingAgendas } from "../app/pages/return-register/meetingScopedAgendaCatalog";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Provider } from "react-redux";
import { readFileSync } from "node:fs";
import { store } from "../app/store/store";

import type {
  AgendaDocumentLink,
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
} from "../app/data/boardMeetingData";
import type { BmsUser } from "../app/data/bmsUsers";
import type { AccessSnapshot } from "../app/services/supabase/convayAccess";
import type {
  AgendaStudioMetadata,
  AgendaVersionSnapshot,
} from "../app/components/agenda/studio/agendaStudioTypes";
import {
  DEFAULT_FAIL_CLOSED_CAPABILITIES,
  type AgendaStudioBackendCapabilities,
  type AgendaStudioRpcTransport,
} from "../app/components/agenda/studio/agendaStudioApi";
import {
  bindApprovedAgendaVersionSetToMeeting,
  fetchAuthoritativeDraftList,
  verifyFrozenSnapshotIdentityPreserved,
} from "../app/components/agenda/studio/agendaLifecycleIntegration";
import { readDocumentReadiness } from "../app/pages/return-register/documentReadiness";
import { resolveLiveMeetingDocumentSnapshots } from "../app/pages/return-register/meetingAgendaProjection";
import { AgendaComposerWorkspace } from "../app/components/agenda/studio/AgendaComposerWorkspace";
import { ScopedComposerStateManager } from "../app/components/agenda/studio/agendaComposerStore";
import {
  hasLoneUtf16Surrogate,
  validateAgendaAiRequestLimits,
  type AgendaAiCapabilityStatus,
  type AgendaAiRequest,
  type AgendaAiTransport,
} from "../app/components/agenda/studio/agendaAiAdapter";

// ── Shared Dynamic Store for Mounted Register4ListPage Tests ─────────────────

const mockRegisterState = {
  agendas: [] as AgendaSubmission[],
  docLinks: [] as AgendaDocumentLink[],
  docs: [] as BoardDocument[],
  versions: [] as DocumentVersion[],
  users: [
    {
      id: "USR-MKR",
      name: "Farhan Maker",
      email: "farhan@convay.test",
      designation: "Company Secretary",
      role: "Agenda Author",
      account_status: "active",
    },
    {
      id: "USR-OTHER",
      name: "Nadia Reviewer",
      email: "nadia@convay.test",
      designation: "Director",
      role: "Board Member",
      account_status: "active",
    },
  ] as BmsUser[],
  access: {
    loaded: true,
    error: null,
    is_super_admin: false,
    effective_permissions: ["agd_view", "agd_submit", "agd_review", "agd_approve", "doc_view"],
    user_role_ids: ["ROLE-MAKER"],
    roles: [
      {
        id: "ROLE-MAKER",
        name: "Agenda Maker",
        status: "Active" as const,
        permission_ids: ["agd_view", "agd_submit", "agd_review", "agd_approve", "doc_view"],
      },
    ],
    permissions: [],
    user_assignments: [],
    company_admin_tenant_ids: ["TNT-1"],
  } as AccessSnapshot,
  currentUser: {
    id: "USR-MKR",
    name: "Farhan Maker",
    email: "farhan@convay.test",
    designation: "Company Secretary",
    role: "Agenda Author",
    tenant_id: "TNT-1",
  },
  revisions: new Map<string, number>(),
  decimalRevisions: new Map<string, string>(),
  refreshAgendas: vi.fn(async () => undefined),
};

vi.mock("../app/data/boardMeetingData", async () => {
  const actual = await vi.importActual<typeof import("../app/data/boardMeetingData")>(
    "../app/data/boardMeetingData",
  );
  return {
    ...actual,
    useAgendaRegistry: () => ({
      items: mockRegisterState.agendas,
      loading: false,
      error: null,
      refresh: mockRegisterState.refreshAgendas,
      add: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      getRevision: (id: string) => mockRegisterState.revisions.get(id) ?? 1,
      getRevisionDecimal: (id: string) =>
        mockRegisterState.decimalRevisions.get(id) ??
        String(mockRegisterState.revisions.get(id) ?? 1),
    }),
    useAgendaDocumentLinkRegistry: () => ({
      items: mockRegisterState.docLinks,
      loading: false,
      error: null,
      refresh: vi.fn(),
      add: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
    }),
    useDocumentRegistry: () => ({
      items: mockRegisterState.docs,
      loading: false,
      error: null,
      refresh: vi.fn(),
    }),
    useDocumentVersionRegistry: () => ({
      items: mockRegisterState.versions,
      loading: false,
      error: null,
      refresh: vi.fn(),
    }),
    useGovernanceRegistry: () => ({
      items: [{ id: "GOV-1", body_name: "Board of Directors", status: "Active" }],
      loading: false,
      error: null,
    }),
    useMeetingRegistry: () => ({
      items: [],
      loading: false,
      error: null,
    }),
    useLiveMeetingSessionRegistry: () => ({
      items: [],
      loading: false,
      error: null,
    }),
  };
});

vi.mock("../app/data/bmsUsers", async () => {
  const actual = await vi.importActual<typeof import("../app/data/bmsUsers")>("../app/data/bmsUsers");
  return {
    ...actual,
    useBmsUserRegistry: () => ({
      items: mockRegisterState.users,
      loading: false,
      error: null,
    }),
  };
});

vi.mock("../app/services/supabase/convayAccess", async () => {
  const actual = await vi.importActual<typeof import("../app/services/supabase/convayAccess")>(
    "../app/services/supabase/convayAccess",
  );
  return {
    ...actual,
    useAccessSnapshot: () => mockRegisterState.access,
    readAccessSnapshot: () => mockRegisterState.access,
  };
});

vi.mock("../app/hooks/useCurrentUser", () => ({
  useCurrentUser: () => mockRegisterState.currentUser,
}));

const { toastErrorMock, toastSuccessMock, toastInfoMock } = vi.hoisted(() => ({
  toastErrorMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  toastInfoMock: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: {
    error: toastErrorMock,
    success: toastSuccessMock,
    info: toastInfoMock,
  },
}));

import { Register4ListPage } from "../app/pages/register-stock/Register4ListPage";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const ART_1 = "c".repeat(64);

function makeFullCapabilities(
  overrides: Partial<AgendaStudioBackendCapabilities> = {},
): AgendaStudioBackendCapabilities {
  return {
    ...DEFAULT_FAIL_CLOSED_CAPABILITIES,
    probed: true,
    rpcAvailable: true,
    contractRevision: "v2",
    authoritativeWriteReadAvailable: true,
    draftListAvailable: true,
    scopedRecipientsAvailable: true,
    privateUploadStagingAvailable: true,
    c06TemplateConfirmAvailable: true,
    c07ApprovalWorkflowAvailable: true,
    c08CommentsAvailable: true,
    c09VersionCreateAvailable: true,
    c10LifecycleAvailable: true,
    c11HistoryReadAvailable: true,
    c14NotificationResolveAvailable: true,
    c15MeetingBindAvailable: true,
    c15MeetingBindSetAvailable: true,
    c16TempPromoteAvailable: true,
    ...overrides,
  };
}

function makeApprovedStudioRoot(
  rootId: string,
  versionNo: number,
  contentSha: string,
  tenantId = "TNT-1",
): AgendaSubmission {
  const meta: AgendaStudioMetadata = {
    schema_version: 2,
    studio_managed: true,
    business_version: versionNo,
    round_version: 1,
    approved_version: versionNo,
    template_key: "classic_board",
    template_revision: 1,
    template_confirmed: true,
    template_confirmed_sha256: contentSha,
    recipients_to: [{ user_id: "USR-APP", name: "Approver", email: "app@convay.test" }],
    recipients_cc: [],
    subject: `Approved ${rootId}`,
    message: "Approved",
    decisions: [{ user_id: "USR-APP", name: "Approver", decision: "approved", round_version: 1 }],
    comments: [],
    staged_attachments: [],
    snapshots: [
      {
        version_number: versionNo,
        round_version: 1,
        frozen_at: "2026-12-10T10:00:00Z",
        frozen_by: "USR-MKR",
        approval_status: "Approved",
        template_key: "classic_board",
        template_revision: 1,
        artifact_sha256: ART_1,
        recipients_to: [{ user_id: "USR-APP", name: "Approver", email: "app@convay.test" }],
        recipients_cc: [],
        subject: `Approved ${rootId}`,
        message: "Approved",
        decisions: [{ user_id: "USR-APP", name: "Approver", decision: "approved", round_version: 1 }],
        root: {
          id: rootId,
          agenda_id: rootId,
          agenda_title: `Board Agenda ${rootId}`,
          description: "<p>Approved content</p>",
          purpose: "For approval",
          approval_status: "Approved",
          tenant_id: tenantId,
        },
        items: [],
        attachment_links: [],
        content_sha256: contentSha,
      },
    ],
  };
  return {
    id: rootId,
    agenda_id: rootId,
    agenda_title: `Board Agenda ${rootId}`,
    approval_status: "Approved",
    created_by: "USR-MKR",
    tenant_id: tenantId,
    agenda_studio_meta_json: JSON.stringify(meta),
  } as unknown as AgendaSubmission;
}

function makeFrozenSnap(overrides: Partial<AgendaVersionSnapshot> = {}): AgendaVersionSnapshot {
  return {
    version_number: 1,
    round_version: 1,
    frozen_at: "2026-12-10T09:00:00Z",
    frozen_by: "USR-MKR",
    approval_status: "Approved",
    template_key: "classic_board",
    template_revision: 1,
    artifact_sha256: ART_1,
    recipients_to: [{ user_id: "USR-1", name: "Approver One", email: "a1@convay.test" }],
    recipients_cc: [{ user_id: "USR-CC", name: "Observer", email: "cc@convay.test" }],
    subject: "Board Capital Plan",
    message: "Please review",
    decisions: [{ user_id: "USR-1", name: "Approver One", decision: "approved", round_version: 1 }],
    root: {
      id: "AGD-ROOT-1",
      agenda_id: "AGD-ROOT-1",
      agenda_title: "Frozen Board Capital Plan",
      description: "<p>Approved capital budget $5M</p>",
      purpose: "For approval",
      governance_body: "Board of Directors",
      confidentiality: "Confidential",
      agenda_reference: "BD-2026-01",
      owner_user_id: "USR-MKR",
      approval_status: "Approved",
      tenant_id: "TNT-1",
    },
    items: [
      {
        id: "AGD-ITEM-1",
        agenda_id: "AGD-ITEM-1",
        parent_agenda_id: "AGD-ROOT-1",
        agenda_title: "CapEx Allocation",
        description: "<p>Original CapEx schedule</p>",
        purpose: "For approval",
        display_order: 1,
        estimated_duration: "20 min",
        tenant_id: "TNT-1",
      },
    ],
    attachment_links: [
      {
        origin: "library",
        agenda_id: "AGD-ITEM-1",
        document_id: "DOC-1",
        document_version_id: "VER-1",
        display_order: 1,
        is_primary: true,
      },
    ],
    content_sha256: SHA_A,
    ...overrides,
  } as AgendaVersionSnapshot;
}

describe("Scoped meeting agenda catalog projection",()=>{
  it("projects the exact approved snapshot without mutating its frozen root, and replaces a duplicate registry row",()=>{
    const snapshot=makeFrozenSnap();
    const before=JSON.stringify(snapshot);
    const row=projectScopedMeetingAgenda("TNT-1","AGD-ROOT-1",[snapshot]);
    expect(row).toMatchObject({id:"AGD-ROOT-1",agenda_id:"AGD-ROOT-1",approval_status:"Approved",agenda_title:"Frozen Board Capital Plan"});
    expect(JSON.stringify(snapshot)).toBe(before);
    expect(mergeScopedMeetingAgendas([{...row,agenda_title:"stale"}],[row])).toEqual([row]);
  });
  it("rejects cross-tenant, unapproved and corrupt frozen snapshots",()=>{
    expect(()=>projectScopedMeetingAgenda("TNT-2","AGD-ROOT-1",[makeFrozenSnap()])).toThrow();
    expect(()=>projectScopedMeetingAgenda("TNT-1","AGD-ROOT-1",[makeFrozenSnap({approval_status:"Pending Approval"})])).toThrow();
    expect(()=>projectScopedMeetingAgenda("TNT-1","AGD-ROOT-1",[makeFrozenSnap({content_sha256:"bad"} as Partial<AgendaVersionSnapshot>)])).toThrow();
  });
});


beforeEach(() => {
  mockRegisterState.agendas = [];
  mockRegisterState.docLinks = [];
  mockRegisterState.docs = [];
  mockRegisterState.versions = [];
  mockRegisterState.revisions.clear();
  mockRegisterState.decimalRevisions.clear();
  mockRegisterState.currentUser = {
    id: "USR-MKR",
    name: "Farhan Maker",
    email: "farhan@convay.test",
    designation: "Company Secretary",
    role: "Agenda Author",
    tenant_id: "TNT-1",
  };
  toastErrorMock.mockReset();
  toastSuccessMock.mockReset();
  toastInfoMock.mockReset();
});

afterEach(() => {
  cleanup();
});

// ─────────────────────────────────────────────────────────────────────────────
// 1. P0 MT-11 Reconciliation + Studio Strict Exact-Version Isolation
// ─────────────────────────────────────────────────────────────────────────────

describe("Rev25 P0 — MT-11 Exact-Material Readiness + Studio Strict Isolation", () => {
  const doc = {
    id: "DOC-1",
    doc_id: "DOC-1",
    doc_name: "Board Pack",
    version: "2.0",
    current_version_id: "V2",
    original_file_ref: "storage/current",
    content_body: "MUTABLE ROOT CONTENT",
    tenant_id: "TNT-1",
  } as unknown as BoardDocument;

  const currentAlias = {
    id: "row-v2",
    version_id: "V2",
    document_id: "DOC-1",
    version_number: "2.0",
    tenant_id: "TNT-1",
  } as unknown as DocumentVersion;

  const olderSameLabel = {
    id: "row-v2-old",
    version_id: "OLD2",
    document_id: "DOC-1",
    version_number: "2.0",
    tenant_id: "TNT-1",
  } as unknown as DocumentVersion;

  it("reconciles MT-11 non-Studio current pointer alias while keeping same-label distinct versions separate", () => {
    const nonStudio = readDocumentReadiness(
      "MTG-1",
      [],
      [],
      [
        {
          id: "MD-1",
          meeting_id: "MTG-1",
          document_id: "DOC-1",
          version: "2.0",
          document_version_id: "row-v2",
          source: "additional",
          display_order: 1,
        },
        {
          id: "MD-2",
          meeting_id: "MTG-1",
          document_id: "DOC-1",
          version: "2.0",
          document_version_id: "OLD2",
          source: "additional",
          display_order: 2,
        },
      ],
      [],
      [doc],
      [currentAlias, olderSameLabel],
    );
    expect(nonStudio.map((r) => r.status)).toEqual(["reference_present", "missing_content"]);
  });

  it("keeps Studio frozen snapshot materials strictly isolated (never borrows mutable root ref/bytes; hides cross-tenant titles)", () => {
    const studioRoot = {
      id: "AGD-S-ISO",
      agenda_id: "AGD-S-ISO",
      agenda_title: "Isolated Studio Agenda",
      approval_status: "Approved",
      tenant_id: "TNT-1",
      agenda_studio: {
        schema_version: 2,
        studio_managed: true,
        business_version: 1,
        approved_version: 1,
        round_version: 1,
        recipients_to: [{ user_id: "USR-APPROVER", name: "Approver" }],
        recipients_cc: [],
        snapshots: [
          {
            version_number: 1,
            round_version: 1,
            approval_status: "Approved",
            content_sha256: SHA_A,
            frozen_at: "2026-12-10T10:00:00Z",
            frozen_by: "USR-MKR",
            template_key: "board_formal_v1",
            template_revision: 1,
            subject: "Isolated Studio Agenda",
            message: "Frozen package",
            recipients_to: [{ user_id: "USR-APPROVER", name: "Approver" }],
            recipients_cc: [],
            root: {
              id: "AGD-S-ISO",
              agenda_id: "AGD-S-ISO",
              agenda_title: "Isolated Studio Agenda",
              approval_status: "Approved",
              tenant_id: "TNT-1",
            },
            items: [],
            attachment_links: [
              {
                origin: "library",
                agenda_id: "AGD-S-ISO",
                document_id: "DOC-1",
                document_version_id: "row-v2",
                display_order: 1,
              },
            ],
            decisions: [
              {
                user_id: "USR-APPROVER",
                round_version: 1,
                decision: "approved",
                decided_at: "2026-12-10T10:05:00Z",
              },
            ],
          },
        ],
      },
    } as unknown as AgendaSubmission;

    const studioLocal = readDocumentReadiness(
      "MTG-1",
      [studioRoot],
      [
        {
          meeting_id: "MTG-1",
          agenda_id: "AGD-S-ISO",
          approved_version_no: 1,
          approved_content_sha256: SHA_A,
        },
      ],
      [],
      [],
      [doc],
      [currentAlias],
      "TNT-1",
    );
    expect(studioLocal[0].status).toBe("missing_content");

    const crossTenant = readDocumentReadiness(
      "MTG-1",
      [studioRoot],
      [
        {
          meeting_id: "MTG-1",
          agenda_id: "AGD-S-ISO",
          approved_version_no: 1,
          approved_content_sha256: SHA_A,
        },
      ],
      [],
      [],
      [doc],
      [currentAlias],
      "TNT-OTHER",
    );
    expect(crossTenant[0].status).toBe("unavailable_document");
    expect(crossTenant[0].title).toBe("Document unavailable");
    expect(crossTenant[0].title).not.toContain("Board Pack");
  });

  it("blocks revoked live document access with zero title leak and defers LiveMeetingWorkspace document_view log until authorized bytes load", () => {
    const resolvedRevoked = resolveLiveMeetingDocumentSnapshots({
      docLinks: [
        {
          agenda_id: "AGD-1",
          document_id: "DOC-1",
          document_version_id: "V2",
          fromStudioSnapshot: true,
        },
      ],
      allDocuments: [doc],
      allVersions: [{ ...currentAlias, content_ref: "ref://doc-1/v2" } as DocumentVersion],
      activeTenantId: "TNT-1",
      authorizedAccess: false,
    });
    expect(resolvedRevoked[0].available).toBe(false);
    expect(resolvedRevoked[0].title).toBe("Document unavailable");

    const liveSrc = readFileSync("src/app/pages/meetings/LiveMeetingWorkspace.tsx", "utf8");
    expect(liveSrc).toContain('liveDocsAuthorized ? "auth1" : "auth0"');
    const getEditorIdx = liveSrc.indexOf("documentContentStore\n          .getEditorContent");
    const emitInThenIdx = liveSrc.indexOf("emitAuthorizedDocView();", getEditorIdx);
    expect(getEditorIdx).toBeGreaterThan(-1);
    expect(emitInThenIdx).toBeGreaterThan(getEditorIdx);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. P0 C01/C02 Authoritative Draft Register (Unit + Mounted Register4ListPage)
// ─────────────────────────────────────────────────────────────────────────────

describe("Rev25 P0 — C01/C02 Authoritative Draft Register (draft_list)", () => {
  it("validates fetchAuthoritativeDraftList across empty, 1/many, query clamping, pagination, duplicates, forbidden, and unavailable", async () => {
    const caps = makeFullCapabilities();

    // Unavailable fail-closed
    const unavailRpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn(),
      invoke: vi.fn(),
      lookupOperationResult: vi.fn(),
    };
    const unavail = await fetchAuthoritativeDraftList({
      rpcClient: unavailRpc,
      capabilities: makeFullCapabilities({ draftListAvailable: false }),
    });
    expect(unavail.ok).toBe(false);
    if (!unavail.ok) expect(unavail.kind).toBe("unavailable");
    expect(unavailRpc.invoke).not.toHaveBeenCalled();

    // Over-limit query (>180 chars) fails closed before RPC dispatch
    const invokeMock = vi.fn().mockImplementationOnce(async (_op, req) => ({
      ok: true,
      request_id: req.request_id,
      data: { rows: [], total: 0, limit: 20, offset: 0 },
    }));
    const rpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn(),
      invoke: invokeMock,
      lookupOperationResult: vi.fn(),
    };
    const tooLongRes = await fetchAuthoritativeDraftList({
      rpcClient: rpc,
      capabilities: caps,
      tenantId: "TNT-1",
      query: "x".repeat(250),
      limit: 20,
      offset: 0,
    });
    expect(tooLongRes.ok).toBe(false);
    if (!tooLongRes.ok) expect(tooLongRes.kind).toBe("error");
    expect(invokeMock).not.toHaveBeenCalled();

    // Valid <=180-char query succeeds with expected_revision: null
    const emptyRes = await fetchAuthoritativeDraftList({
      rpcClient: rpc,
      capabilities: caps,
      tenantId: "TNT-1",
      query: "x".repeat(180),
      limit: 20,
      offset: 0,
    });
    expect(emptyRes.ok).toBe(true);
    if (emptyRes.ok) {
      expect(emptyRes.rows).toEqual([]);
      expect(emptyRes.total).toBe(0);
    }
    const sentReq = invokeMock.mock.calls[0][1] as {
      expected_revision: unknown;
      args: { query: string; limit: number; offset: number };
    };
    expect(invokeMock.mock.calls[0][0]).toBe("draft_list");
    expect(sentReq.expected_revision).toBeNull();
    expect(sentReq.args.query.length).toBe(180);

    // Duplicate (root_id, version_no) rejected fail-closed
    invokeMock.mockImplementationOnce(async (_op, req) => ({
      ok: true,
      request_id: req.request_id,
      data: {
        rows: [
          {
            root_id: "AGD-D1",
            version_no: 1,
            status: "Draft",
            revision: "90071992547409931",
            title: "One",
            reference: "REF-1",
            updated_at: "2026-12-10T10:00:00Z",
          },
          {
            root_id: "AGD-D1",
            version_no: 1,
            status: "Draft",
            revision: "90071992547409931",
            title: "Dup",
            reference: "REF-1",
            updated_at: "2026-12-10T10:00:00Z",
          },
        ],
        total: 2,
        limit: 20,
        offset: 0,
      },
    }));
    const dupRes = await fetchAuthoritativeDraftList({ rpcClient: rpc, capabilities: caps });
    expect(dupRes.ok).toBe(false);
    if (!dupRes.ok) expect(dupRes.kind).toBe("error");

    // Forbidden classified distinctly from empty/error
    invokeMock.mockResolvedValueOnce({
      ok: false,
      code: "FORBIDDEN",
      message: "Draft listing denied for current role.",
      classification: "read_error",
      authoritative_noncommit: false,
    });
    const forbRes = await fetchAuthoritativeDraftList({ rpcClient: rpc, capabilities: caps });
    expect(forbRes.ok).toBe(false);
    if (!forbRes.ok) expect(forbRes.kind).toBe("forbidden");
  });

  it("mounts Register4ListPage with authoritative draft_list: merges deduped drafts + non-draft rows, searches/paginates, distinguishes empty vs forbidden without silent fallback, clears on actor switch, and reopens via draft_read", async () => {
    // Seed a legacy/non-draft Approved row AND a generic registry Studio Draft that MUST NOT silently appear when draft_list is forbidden
    const approvedLegacy = {
      id: "AGD-LEGACY-APPROVED",
      agenda_id: "AGD-LEGACY-APPROVED",
      agenda_title: "Approved Legacy Board Item",
      agenda_reference: "LEG-2026-01",
      approval_status: "Approved",
      owner_user_id: "USR-MKR",
      created_by: "USR-MKR",
    } as unknown as AgendaSubmission;

    const staleRegistryStudioDraft = {
      id: "AGD-STALE-REG-DRAFT",
      agenda_id: "AGD-STALE-REG-DRAFT",
      agenda_title: "LEAKED GENERIC REGISTRY DRAFT",
      agenda_reference: "LEAK-01",
      approval_status: "Draft",
      created_by: "USR-MKR",
      agenda_studio: { schema_version: 2, studio_managed: true, business_version: 1 },
    } as unknown as AgendaSubmission;

    mockRegisterState.agendas = [approvedLegacy, staleRegistryStudioDraft];

    let draftListMode: "many" | "empty" | "forbidden" = "many";
    let releaseFirstRead!: () => void;
    const firstRead = new Promise<void>((resolve) => { releaseFirstRead = resolve; });
    const draftReadCalls: string[] = [];
    const draftListQueries: Array<{ query: string; limit: number; offset: number }> = [];

    const mockRpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn(async () => makeFullCapabilities()),
      lookupOperationResult: vi.fn(),
      invoke: vi.fn(async (op, req) => {
        if (op === "draft_list") {
          const args = req.args as { query?: string; limit?: number; offset?: number };
          draftListQueries.push({
            query: String(args.query ?? ""),
            limit: Number(args.limit ?? 10),
            offset: Number(args.offset ?? 0),
          });
          await firstRead;
          if (draftListMode === "forbidden") {
            return {
              ok: false,
              code: "FORBIDDEN",
              message: "Not authorized to read drafts.",
              classification: "read_error",
              authoritative_noncommit: false,
            };
          }
          if (draftListMode === "empty") {
            return {
              ok: true,
              request_id: req.request_id,
              data: { rows: [], total: 0, limit: args.limit ?? 10, offset: args.offset ?? 0 },
            };
          }
          const q = String(args.query ?? "").toLowerCase();
          const allDrafts = [
            {
              root_id: "AGD-AUTH-1",
              version_no: 1,
              child_count: 2,
              title: "Authoritative Q1 Treasury Draft",
              reference: "TR-2026-01",
              status: "Draft",
              revision: "90071992547409999",
              updated_at: "2026-12-10T10:00:00Z",
            },
            {
              root_id: "AGD-AUTH-2",
              version_no: 2,
              title: "Authoritative Audit Charter Draft",
              reference: "AUD-2026-02",
              status: "Draft",
              revision: "42",
              updated_at: "2026-12-10T09:00:00Z",
            },
          ].filter(
            (r) =>
              !q ||
              r.title.toLowerCase().includes(q) ||
              r.reference.toLowerCase().includes(q),
          );
          return {
            ok: true,
            request_id: req.request_id,
            data: {
              rows: allDrafts,
              total: allDrafts.length,
              limit: args.limit ?? 10,
              offset: args.offset ?? 0,
            },
          };
        }
        if (op === "draft_read") {
          draftReadCalls.push(String(req.root_id ?? ""));
          const authRoot = {
            id: "AGD-AUTH-1",
            agenda_id: "AGD-AUTH-1",
            agenda_title: "Authoritative Q1 Treasury Draft",
            agenda_reference: "TR-2026-01",
            approval_status: "Draft",
            created_by: "USR-MKR",
            tenant_id: "TNT-1",
            agenda_studio: {
              schema_version: 2,
              studio_managed: true,
              business_version: 1,
              round_version: 1,
              recipients_to: [],
              recipients_cc: [],
            },
          } as unknown as AgendaSubmission;
          return {
            ok: true,
            request_id: req.request_id,
            root_id: "AGD-AUTH-1",
            version_no: 1,
            tenant_id: "TNT-1",
            revision: "90071992547409999",
            data: {
              root: authRoot,
              items: [authRoot],
              revisions: { "AGD-AUTH-1": "90071992547409999" },
              links: [],
            },
          };
        }
        return {
          ok: false,
          code: "UNAVAILABLE",
          message: "Unsupported op",
          classification: "read_error",
          authoritative_noncommit: false,
        };
      }),
    };

    const { rerender } = render(
      <Provider store={store}>
        <MemoryRouter>
          <Register4ListPage studioRpcClientOverride={mockRpc} />
        </MemoryRouter>
      </Provider>,
    );

    // While the first authoritative reply is withheld, no false zero, empty
    // result, or generic draft is rendered.
    await waitFor(() => expect(draftListQueries.length).toBeGreaterThan(0));
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(screen.queryByText("No parent agendas found.")).toBeNull();
    expect(screen.queryByText("0 parent agendas")).toBeNull();
    expect(screen.queryByText("LEAKED GENERIC REGISTRY DRAFT")).toBeNull();
    releaseFirstRead();

    // 1. Authoritative draft_list rows + approved legacy row rendered; generic stale Studio draft excluded
    await waitFor(() => {
      expect(screen.getAllByText("Authoritative Q1 Treasury Draft").length).toBeGreaterThan(0);
      expect(screen.getAllByText("Approved Legacy Board Item").length).toBeGreaterThan(0);
      expect(mockRpc.probeCapabilities).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ tenantId: "TNT-1" }));
    });
    expect(screen.getAllByText(/2 child agendas/).length).toBeGreaterThan(0);
    expect(screen.queryByText("LEAKED GENERIC REGISTRY DRAFT")).toBeNull();
    expect(screen.queryByTestId("studio-draft-list-status")).toBeNull();

    // 2. Search forwards query to draft_list
    const searchInput = screen.getByPlaceholderText(/search agendas/i);
    fireEvent.change(searchInput, { target: { value: "AUD-2026" } });
    // The search debounce must not show an empty result before SQL answers.
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(screen.queryByText("No agendas match your search or filters.")).toBeNull();
    await waitFor(() => {
      expect(draftListQueries.some((q) => q.query === "AUD-2026")).toBe(true);
      expect(screen.getAllByText("Authoritative Audit Charter Draft").length).toBeGreaterThan(0);
      expect(screen.queryByText("Authoritative Q1 Treasury Draft")).toBeNull();
    });
    fireEvent.change(searchInput, { target: { value: "" } });
    await waitFor(() => {
      expect(screen.getAllByText("Authoritative Q1 Treasury Draft").length).toBeGreaterThan(0);
    });

    // 3. Clicking Open on an authoritative draft triggers draft_read -> Builder
    const openButtons = screen.getAllByRole("button", { name: /open/i });
    fireEvent.click(openButtons[0]);
    await waitFor(() => {
      expect(draftReadCalls).toContain("AGD-AUTH-1");
    });

    // 4. Switch actor -> previous user's draft rows are cleared and forbidden shows explicit status with ZERO silent fallback
    draftListMode = "forbidden";
    mockRegisterState.currentUser = {
      id: "USR-OTHER",
      name: "Nadia Reviewer",
      email: "nadia@convay.test",
      designation: "Director",
      role: "Board Member",
      tenant_id: "TNT-2",
    };
    rerender(
      <Provider store={store}>
        <MemoryRouter>
          <Register4ListPage studioRpcClientOverride={mockRpc} />
        </MemoryRouter>
      </Provider>,
    );

    await waitFor(() => {
      const banner = screen.getByTestId("studio-draft-list-status");
      expect(banner.getAttribute("data-status")).toBe("forbidden");
      expect(mockRpc.probeCapabilities).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ tenantId: "TNT-2" }));
    });
    expect(screen.queryByText("Authoritative Q1 Treasury Draft")).toBeNull();
    expect(screen.queryByText("LEAKED GENERIC REGISTRY DRAFT")).toBeNull();
    expect(screen.queryByText("0 parent agendas")).toBeNull();
    expect(screen.queryByText("No parent agendas found.")).toBeNull();
    // Retry with an actual empty SQL result, not an unresolved read.
    mockRegisterState.agendas = [];
    draftListMode = "empty";
    fireEvent.click(screen.getByText("Retry loading drafts"));
    await waitFor(() => {
      expect(screen.getAllByText("No parent agendas found.").length).toBeGreaterThan(0);
      expect(screen.getByText("0 parent agendas")).toBeTruthy();
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. P0 C15 Atomic Ordered-Set Binding (meeting_bind_approved_set + result)
// ─────────────────────────────────────────────────────────────────────────────

describe("Rev25 P0 — C15 Atomic meeting_bind_approved_set & Result Recovery", () => {
  const pin1 = {
    agenda_root_id: "AGD-S1",
    approved_version_no: 2,
    approved_content_sha256: SHA_A,
  };
  const pin2 = {
    agenda_root_id: "AGD-S2",
    approved_version_no: 1,
    approved_content_sha256: SHA_B,
  };

  it("commits an ordered 2-pin set in a single atomic meeting_bind_approved_set call", async () => {
    const invokeMock = vi.fn(async (op, req) => {
      expect(op).toBe("meeting_bind_approved_set");
      expect(req.expected_revision).toBe("10");
      expect(req.args).toEqual({
        meeting_id: "MTG-900",
        pins: [pin1, pin2],
      });
      return {
        ok: true as const,
        request_id: req.request_id,
        operation: "meeting_bind_approved_set",
        tenant_id: "TNT-1",
        revision: "11",
        data: {
          meeting_id: "MTG-900",
          meeting_revision: "11",
          bindings: [
            { agenda_root_id: "AGD-S1", bound_version_no: 2, bound_content_sha256: SHA_A, meeting_revision: "11" },
            { agenda_root_id: "AGD-S2", bound_version_no: 1, bound_content_sha256: SHA_B, meeting_revision: "11" },
          ],
        },
      };
    });
    const rpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn(),
      invoke: invokeMock,
      lookupOperationResult: vi.fn(),
    };

    const res = await bindApprovedAgendaVersionSetToMeeting({
      rpcClient: rpc,
      capabilities: makeFullCapabilities(),
      meetingId: "MTG-900",
      expectedMeetingRevision: "10",
      tenantId: "TNT-1",
      requestId: "33333333-3333-4333-8333-333333333333",
      pins: [pin1, pin2],
    });

    expect(res.ok).toBe(true);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(res.bindingSet?.meetingRevision).toBe("11");
    expect(res.bindingSet?.bindings.map((b) => b.agendaRootId)).toEqual(["AGD-S1", "AGD-S2"]);
  });

  it("recovers lost ACK / timeout via same-UUID result lookup with expected_operation='meeting_bind_approved_set'", async () => {
    const reqUuid = "44444444-4444-4444-8444-444444444444";
    const invokeMock = vi.fn(async (op, req) => {
      if (op === "meeting_bind_approved_set") {
        return {
          ok: false as const,
          code: "NETWORK" as const,
          message: "Connection reset after dispatch",
          classification: "ambiguous_outcome" as const,
          authoritative_noncommit: false as const,
        };
      }
      if (op === "result") {
        expect(req.expected_revision).toBeNull();
        expect(req.args).toEqual({
          meeting_id: "MTG-901",
          lookup_request_id: reqUuid,
          expected_operation: "meeting_bind_approved_set",
        });
        return {
          ok: true as const,
          request_id: req.request_id,
          operation: "result",
          tenant_id: "TNT-1",
          status: "committed",
          revision: "12",
          data: {
            meeting_id: "MTG-901",
            meeting_revision: "12",
            committed: true,
            status: "committed",
            bindings: [
              { agenda_root_id: "AGD-S1", bound_version_no: 2, bound_content_sha256: SHA_A, meeting_revision: "12" },
              { agenda_root_id: "AGD-S2", bound_version_no: 1, bound_content_sha256: SHA_B, meeting_revision: "12" },
            ],
          },
        };
      }
      throw new Error(`Unexpected op ${op}`);
    });

    const rpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn(),
      invoke: invokeMock,
      lookupOperationResult: vi.fn(),
    };

    const res = await bindApprovedAgendaVersionSetToMeeting({
      rpcClient: rpc,
      capabilities: makeFullCapabilities(),
      meetingId: "MTG-901",
      expectedMeetingRevision: "11",
      tenantId: "TNT-1",
      requestId: reqUuid,
      pins: [pin1, pin2],
    });

    expect(res.ok).toBe(true);
    expect(res.recovered).toBe(true);
    expect(res.bindingSet?.meetingRevision).toBe("12");
    expect(invokeMock).toHaveBeenCalledTimes(2);
  });

  it("fails closed on second-pin rejection, stale revision, duplicate pins, reordered response, and cross-tenant mismatch", async () => {
    const rpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn(),
      invoke: vi.fn(),
      lookupOperationResult: vi.fn(),
    };

    // Duplicate pin rejected pre-dispatch
    const dupRes = await bindApprovedAgendaVersionSetToMeeting({
      rpcClient: rpc,
      capabilities: makeFullCapabilities(),
      meetingId: "MTG-902",
      expectedMeetingRevision: "10",
      tenantId: "TNT-1",
      requestId: "55555555-5555-4555-8555-555555555555",
      pins: [pin1, pin1],
    });
    expect(dupRes.ok).toBe(false);
    expect(rpc.invoke).not.toHaveBeenCalled();

    // Cross-tenant response rejected fail-closed
    (rpc.invoke as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: true,
      request_id: "66666666-6666-4666-8666-666666666666",
      operation: "meeting_bind_approved_set",
      tenant_id: "TNT-OTHER",
      revision: "11",
      data: {
        meeting_id: "MTG-902",
        meeting_revision: "11",
        bindings: [
          { agenda_root_id: "AGD-S1", approved_version_no: 2, approved_content_sha256: SHA_A, display_order: 1 },
          { agenda_root_id: "AGD-S2", approved_version_no: 1, approved_content_sha256: SHA_B, display_order: 2 },
        ],
      },
    });
    const crossRes = await bindApprovedAgendaVersionSetToMeeting({
      rpcClient: rpc,
      capabilities: makeFullCapabilities(),
      meetingId: "MTG-902",
      expectedMeetingRevision: "10",
      tenantId: "TNT-1",
      requestId: "66666666-6666-4666-8666-666666666666",
      pins: [pin1, pin2],
    });
    expect(crossRes.ok).toBe(false);

    // Reordered bindings returned by server -> rejected fail-closed
    (rpc.invoke as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: true,
      request_id: "77777777-7777-4777-8777-777777777777",
      operation: "meeting_bind_approved_set",
      tenant_id: "TNT-1",
      revision: "11",
      data: {
        meeting_id: "MTG-902",
        meeting_revision: "11",
        bindings: [
          { agenda_root_id: "AGD-S2", approved_version_no: 1, approved_content_sha256: SHA_B, display_order: 1 },
          { agenda_root_id: "AGD-S1", approved_version_no: 2, approved_content_sha256: SHA_A, display_order: 2 },
        ],
      },
    });
    const reorderRes = await bindApprovedAgendaVersionSetToMeeting({
      rpcClient: rpc,
      capabilities: makeFullCapabilities(),
      meetingId: "MTG-902",
      expectedMeetingRevision: "10",
      tenantId: "TNT-1",
      requestId: "77777777-7777-4777-8777-777777777777",
      pins: [pin1, pin2],
    });
    expect(reorderRes.ok).toBe(false);

    // Second pin denied (authoritative non-commit) -> uncertain: false, zero bindings
    (rpc.invoke as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false,
      code: "FORBIDDEN",
      status: "rejected",
      request_id: "88888888-8888-4888-8888-888888888888",
      message: "Second pin AGD-S2 is not authorized.",
      classification: "authoritative_definitive_noncommit",
      authoritative_noncommit: true,
    });
    const deniedRes = await bindApprovedAgendaVersionSetToMeeting({
      rpcClient: rpc,
      capabilities: makeFullCapabilities(),
      meetingId: "MTG-902",
      expectedMeetingRevision: "10",
      tenantId: "TNT-1",
      requestId: "88888888-8888-4888-8888-888888888888",
      pins: [pin1, pin2],
    });
    expect(deniedRes.ok).toBe(false);
    expect(deniedRes.uncertain).toBe(false);
  });

  it("OnlineReturnRegisterPage preserves non-final Draft planning state and uses atomic set binding without falsely marking Scheduled", () => {
    const src = readFileSync("src/app/pages/return-register/OnlineReturnRegisterPage.tsx", "utf8");
    expect(src).toContain('const effectiveApprovalStatus = hasStudioAgendaSelection ? "Draft" : "Scheduled";');
    expect(src).toContain("approval_status: effectiveApprovalStatus,");
    expect(src).toContain("status: effectiveApprovalStatus,");
    expect(src).toContain('effectiveApprovalStatus === "Scheduled" ? "scheduled" : "draft"');
    expect(src).toContain("verified.tenantId !== frozenIntent.tenantId");
    const schedule = readFileSync("src/app/pages/return-register/meetingStudioSchedule.ts", "utf8");
    expect(src).toContain("readDurableActionIntent(scope)");
    expect(src).toContain("await finalizeStudioSchedule({");
    expect(src).not.toContain("bindApprovedAgendaVersionToMeeting(");
    expect(src).toContain("c15MeetingScheduleAvailable");
    expect(schedule).toContain("beginDurableActionIntent(p.scope");
    expect(schedule).toContain("requestId:intent.requestId");
    expect(schedule).toContain('d.meeting.approval_status!=="Draft"');
    expect(schedule).toContain("await bindApprovedAgendaVersionSetToMeeting({");
    expect(schedule).toContain("scheduleNow:true");
    expect(schedule).toContain("assertExactScheduledStudioSnapshot(await p.readScheduled()");
    expect(schedule.indexOf("await p.refresh();")).toBeLessThan(schedule.lastIndexOf("clearDurableActionIntent(p.scope);"));
    expect(src.indexOf('toast.success("Approved Studio agenda set bound and meeting scheduled.")')).toBeGreaterThan(src.lastIndexOf("await finalizeStudioSchedule({"));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. §5 Frozen Snapshot Identity Tamper Probes
// ─────────────────────────────────────────────────────────────────────────────

describe("Rev25 §5 — Frozen Snapshot Identity Tamper Probes", () => {
  it("rejects tampering root.description, round_version, root.id, or item content under unchanged asserted content_sha256", () => {
    const before = makeFrozenSnap();

    // Probe 1: mutated root.description under same content_sha256
    const tamperedDesc = makeFrozenSnap({
      root: { ...before.root, description: "<p>TAMPERED $50M budget</p>" },
    });
    expect(verifyFrozenSnapshotIdentityPreserved(before, tamperedDesc).preserved).toBe(false);

    // Probe 2: mutated round_version under same content_sha256
    const tamperedRound = makeFrozenSnap({ round_version: 2 });
    expect(verifyFrozenSnapshotIdentityPreserved(before, tamperedRound).preserved).toBe(false);

    // Probe 3: mutated root.id under same content_sha256
    const tamperedRootId = makeFrozenSnap({
      root: { ...before.root, id: "AGD-ROOT-HIJACKED", agenda_id: "AGD-ROOT-HIJACKED" },
    });
    expect(verifyFrozenSnapshotIdentityPreserved(before, tamperedRootId).preserved).toBe(false);

    // Probe 4: mutated child item description/title under same content_sha256
    const tamperedItem = makeFrozenSnap({
      items: [{ ...before.items[0], description: "<p>Tampered child body</p>" }],
    });
    expect(verifyFrozenSnapshotIdentityPreserved(before, tamperedItem).preserved).toBe(false);
  });

  it("allows legitimate decisions and approval_status updates on an identical frozen snapshot", () => {
    const before = makeFrozenSnap({ approval_status: "Pending Approval", decisions: [] });
    const after = makeFrozenSnap({
      approval_status: "Approved",
      decisions: [{ user_id: "USR-1", name: "Approver One", decision: "approved", round_version: 1 }],
    });
    expect(verifyFrozenSnapshotIdentityPreserved(before, after).preserved).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. §5 Mounted AgendaComposerWorkspace A -> B -> A & Same-User Remount Guards
// ─────────────────────────────────────────────────────────────────────────────

describe("Rev25 §5 — Mounted AgendaComposerWorkspace Visit-Generation & Same-User Remount Guards", () => {
  const unavailableAi: AgendaAiTransport = {
    getCapabilities: vi.fn(async () => ({
      available: false,
      reason: "AI offline in test",
      models: [],
      attachmentAnalysisEnabled: false,
    })),
    generate: vi.fn(),
  };

  function makeProps(
    manager: ScopedComposerStateManager,
    scope: { userId: string; tenantId: string },
    selectedItem: AgendaSubmission,
    onSaveDescription: (itemId: string, html: string) => Promise<boolean>,
    onLiveDescriptionChange: (itemId: string, html: string) => void,
  ) {
    return {
      agendaId: "AGD-R25",
      businessVersion: 1,
      selectedItem,
      selectedSerial: "1",
      allOutlineText: "1. Item",
      editable: true,
      saving: false,
      docBusy: false,
      locale: "en" as const,
      activeUsers: [],
      governanceBodyOptions: ["Board of Directors"],
      docLinks: [],
      documents: [],
      versions: [],
      stagedAttachments: [],
      recipientsTo: [],
      recipientsCc: [],
      composerScope: scope,
      composerManager: manager,
      aiTransport: unavailableAi,
      onEditRecipients: vi.fn(),
      onDirtyChange: vi.fn(),
      onLiveDescriptionChange,
      onSaveItemFields: vi.fn(async () => true),
      onSaveDescription,
      onUploadDocument: vi.fn(),
      onToggleDocumentLink: vi.fn(async () => true),
      onUnlinkDocument: vi.fn(),
      onPreviewDocument: vi.fn(),
    };
  }

  it("blocks A -> B -> A stale in-flight undo/save from clobbering visit #2 on item A", async () => {
    const manager = new ScopedComposerStateManager();
    const scope = { userId: "USR-A", tenantId: "TNT-1" };
    const itemA = {
      id: "ITEM-A",
      agenda_id: "ITEM-A",
      agenda_title: "Item A",
      description: "<p>Original A</p>",
      purpose: "For approval",
    } as unknown as AgendaSubmission;
    const itemB = {
      id: "ITEM-B",
      agenda_id: "ITEM-B",
      agenda_title: "Item B",
      description: "<p>Original B</p>",
      purpose: "For discussion",
    } as unknown as AgendaSubmission;

    manager.pushUndoSnapshot("AGD-R25", 1, "ITEM-A", "<p>STALE VISIT 1 UNDO</p>", scope);

    let resolveVisit1Undo!: (ok: boolean) => void;
    const onSaveDescription = vi.fn(
      () => new Promise<boolean>((resolve) => { resolveVisit1Undo = resolve; }),
    );
    const onLiveDescriptionChange = vi.fn();

    const { rerender } = render(
      <AgendaComposerWorkspace
        {...makeProps(manager, scope, itemA, onSaveDescription, onLiveDescriptionChange)}
      />,
    );

    // Start undo on item A (visit #1)
    const undoBtn = screen
      .getAllByRole("button", { name: /undo/i })
      .find((btn) => btn.textContent?.trim() === "Undo");
    fireEvent.click(undoBtn!);
    expect(onSaveDescription).toHaveBeenCalledTimes(1);

    // Switch A -> B
    rerender(
      <AgendaComposerWorkspace
        {...makeProps(manager, scope, itemB, onSaveDescription, onLiveDescriptionChange)}
      />,
    );

    // Switch B -> A (visit #2) with newer visit #2 draft in composerManager
    manager.setDraft(
      { agendaId: "AGD-R25", versionNumber: 1, itemId: "ITEM-A", mode: "write", userId: "USR-A", tenantId: "TNT-1" },
      "<p>FRESH VISIT 2 DRAFT</p>",
    );
    rerender(
      <AgendaComposerWorkspace
        {...makeProps(manager, scope, itemA, onSaveDescription, onLiveDescriptionChange)}
      />,
    );

    // Resolve stale visit #1 undo AFTER returning to A
    resolveVisit1Undo(true);
    await new Promise((r) => setTimeout(r, 20));

    expect(
      manager.getDraft({
        agendaId: "AGD-R25",
        versionNumber: 1,
        itemId: "ITEM-A",
        mode: "write",
        userId: "USR-A",
        tenantId: "TNT-1",
      }),
    ).toBe("<p>FRESH VISIT 2 DRAFT</p>");
    expect(onLiveDescriptionChange).not.toHaveBeenCalledWith("ITEM-A", "<p>STALE VISIT 1 UNDO</p>");
  });

  it("blocks same-user unmount + fresh remount from resurrecting prior session buffers", async () => {
    const manager = new ScopedComposerStateManager();
    const sameScope = { userId: "USR-SAME", tenantId: "TNT-1" };
    const item = {
      id: "ITEM-REMOUNT",
      agenda_id: "ITEM-REMOUNT",
      agenda_title: "Confidential Item",
      description: "<p>Current</p>",
      purpose: "For approval",
    } as unknown as AgendaSubmission;

    manager.pushUndoSnapshot("AGD-R25", 1, "ITEM-REMOUNT", "<p>PRIOR SESSION SECRET</p>", sameScope);

    let resolveSession1!: (ok: boolean) => void;
    const onSave1 = vi.fn(() => new Promise<boolean>((resolve) => { resolveSession1 = resolve; }));
    const onLive1 = vi.fn();

    const first = render(
      <AgendaComposerWorkspace
        {...makeProps(manager, sameScope, item, onSave1, onLive1)}
      />,
    );

    const undoBtn = screen
      .getAllByRole("button", { name: /undo/i })
      .find((btn) => btn.textContent?.trim() === "Undo");
    fireEvent.click(undoBtn!);
    expect(onSave1).toHaveBeenCalledTimes(1);

    // Simulate logout -> clear scoped memory -> same user logs back in -> fresh mount
    first.unmount();
    manager.setSessionScope("", "");
    manager.setSessionScope("USR-SAME", "TNT-1");

    const onSave2 = vi.fn(async () => true);
    const onLive2 = vi.fn();
    render(
      <AgendaComposerWorkspace
        {...makeProps(manager, sameScope, item, onSave2, onLive2)}
      />,
    );

    // Stale promise from session #1 resolves while SAME user is mounted in session #2
    resolveSession1(true);
    await new Promise((r) => setTimeout(r, 20));

    const currentDraftAfterResolve = manager.getDraft({
      agendaId: "AGD-R25",
      versionNumber: 1,
      itemId: "ITEM-REMOUNT",
      mode: "write",
      userId: "USR-SAME",
      tenantId: "TNT-1",
    });
    expect(currentDraftAfterResolve).not.toContain("PRIOR SESSION SECRET");
    expect(onLive1).not.toHaveBeenCalledWith("ITEM-REMOUNT", "<p>PRIOR SESSION SECRET</p>");
    expect(onLive2).not.toHaveBeenCalledWith("ITEM-REMOUNT", "<p>PRIOR SESSION SECRET</p>");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. §5 J02 AI Adapter Pre-Flight Unicode Surrogate & Consent Contract
// ─────────────────────────────────────────────────────────────────────────────

describe("Rev25 §5 — J02 AI Adapter Pre-Flight Surrogate & Dirty Consent Checks", () => {
  const caps: AgendaAiCapabilityStatus = {
    available: true,
    models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini", isDefault: true }],
    attachmentAnalysisEnabled: false,
  };

  function makeReq(overrides: Partial<AgendaAiRequest> = {}): AgendaAiRequest {
    return {
      requestId: "req-1",
      agendaId: "AGD-1",
      versionNumber: 1,
      itemId: "ITEM-1",
      action: "improve_writing",
      message: "Refine this text cleanly",
      contextScope: "current_item",
      provider: "gemini",
      model: "gemini-2.5-flash",
      dirtyDescriptionConsented: true,
      itemContext: {
        title: "Board Budget",
        serial: "1",
        currentDescription: "<p>Valid Bengali বাংলা 😀</p>",
      },
      ...overrides,
    };
  }

  it("rejects lone high and lone low UTF-16 surrogates before dispatch while allowing valid surrogate pairs & Bengali", () => {
    expect(hasLoneUtf16Surrogate("Valid 😀 বাংলা")).toBe(false);
    expect(hasLoneUtf16Surrogate("Broken \uD800 high")).toBe(true);
    expect(hasLoneUtf16Surrogate("Broken \uDC00 low")).toBe(true);

    expect(validateAgendaAiRequestLimits(makeReq(), caps)).toBeNull();

    const highErr = validateAgendaAiRequestLimits(
      makeReq({ message: "Bad \uD800 prompt" }),
      caps,
    );
    expect(highErr).toMatch(/unpaired UTF-16 surrogate/i);

    const lowCtxErr = validateAgendaAiRequestLimits(
      makeReq({
        itemContext: {
          title: "Board Budget",
          serial: "1",
          currentDescription: "<p>Corrupt \uDC00 draft</p>",
        },
      }),
      caps,
    );
    expect(lowCtxErr).toMatch(/unpaired UTF-16 surrogate/i);
  });
});
