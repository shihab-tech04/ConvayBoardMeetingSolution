import React from "react";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, renderHook, act, within } from "@testing-library/react";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { MemoryRouter } from "react-router";
import { AppModal } from "../app/components/modals/AppModal";
import type {
  AgendaDocumentLink,
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
} from "../app/data/boardMeetingData";
import type { BmsUser } from "../app/data/bmsUsers";
import type { AccessSnapshot } from "../app/services/supabase/convayAccess";
import { convayAuth } from "../app/services/supabase/convayAuth";
import { notificationDestinationPath } from "../app/services/supabase/convayNotifications";
import { AGENDA_STUDIO_COPY } from "../app/components/agenda/studio/agendaLocalization";
import {
  computeCanonicalContentSha256,
  createAgendaStudioRpcClient,
  createStudioRequestId,
  DEFAULT_FAIL_CLOSED_CAPABILITIES,
  type AgendaStudioBackendCapabilities,
  type AgendaStudioRpcTransport,
} from "../app/components/agenda/studio/agendaStudioApi";
import {
  bindApprovedAgendaVersionToMeeting,
  promoteTemporaryAgendaToStudio,
  resolveAgendaNotificationDeepLink,
  selectBindableApprovedAgendaVersion,
  validateHistoricalSnapshotIntegrity,
  validateTemporaryAgendaForPromotion,
  type TemporaryAgendaWithProvenance,
} from "../app/components/agenda/studio/agendaLifecycleIntegration";
import {
  AGENDA_AI_MAX_CONTEXT_CHARS,
  AGENDA_AI_MAX_INSTRUCTION_CHARS,
  AGENDA_AI_MAX_OUTPUT_TOKENS,
  AgendaAiRateLimiter,
  validateAgendaAiRequestLimits,
} from "../app/components/agenda/studio/agendaAiAdapter";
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
import { isAgendaMeetingReady } from "../app/pages/return-register/meetingAgendaSelection";
import { AgendaDocumentStep } from "../app/components/forms/AgendaDocumentStep";

// ── Shared Dynamic Store for Mounted Register4ListPage Tests ─────────────────

const mockRegisterState = {
  agendas: [] as AgendaSubmission[],
  docLinks: [] as AgendaDocumentLink[],
  docs: [] as BoardDocument[],
  versions: [] as DocumentVersion[],
  users: [] as BmsUser[],
  access: {
    loaded: true,
    error: null,
    is_super_admin: false,
    effective_permissions: ["agd_view", "agd_submit", "agd_review", "agd_approve", "doc_view"],
    user_role_ids: ["ROLE-DUAL"],
    roles: [
      {
        id: "ROLE-DUAL",
        name: "Dual Admin",
        status: "Active" as const,
        permission_ids: ["agd_view", "agd_submit", "agd_review", "agd_approve", "doc_view"],
      },
      {
        id: "ROLE-VIEW",
        name: "Agenda Viewer",
        status: "Active" as const,
        permission_ids: ["agd_view"],
      },
    ],
    permissions: [],
    user_assignments: [],
  } as AccessSnapshot,
  currentUser: {
    id: "USR-MKR",
    name: "Farhan Maker",
    email: "farhan@convay.test",
    designation: "Company Secretary",
    role: "Agenda Author",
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
      items: [
        {
          id: "MTG-500",
          meeting_id: "MTG-500",
          meeting_title: "Q4 Special Board Meeting",
          status: "Completed",
        },
      ],
      loading: false,
      error: null,
    }),
    useLiveMeetingSessionRegistry: () => ({
      items: [{ meeting_id: "MTG-500", status: "Completed", ended_at: "2026-06-05T14:00:00Z" }],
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

const { toastErrorMock, toastSuccessMock } = vi.hoisted(() => ({
  toastErrorMock: vi.fn(),
  toastSuccessMock: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: {
    error: toastErrorMock,
    success: toastSuccessMock,
    info: vi.fn(),
  },
}));

import { Register4ListPage } from "../app/pages/register-stock/Register4ListPage";

// ── Fixtures ──────────────────────────────────────────────────────────────────

const sampleUsers: BmsUser[] = [
  {
    id: "USR-MKR",
    name: "Farhan Maker",
    email: "farhan@convay.test",
    designation: "Company Secretary",
    role: "Agenda Author",
    account_status: "active",
    role_ids: ["ROLE-DUAL"],
    tenant_id: "T-1",
  } as BmsUser,
  {
    id: "USR-CHK-1",
    name: "Tariq Approver",
    email: "tariq@convay.test",
    designation: "Board Chair",
    role: "Agenda Approver",
    account_status: "active",
    role_ids: ["ROLE-DUAL"],
    tenant_id: "T-1",
  } as BmsUser,
  {
    id: "USR-CC",
    name: "Rashed Observer",
    email: "rashed@convay.test",
    designation: "Observer",
    role: "Observer",
    account_status: "active",
    role_ids: ["ROLE-VIEW"],
    tenant_id: "T-1",
  } as BmsUser,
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
    template_confirmed_sha256: "hash123valid",
    recipients_to: [
      { user_id: "USR-CHK-1", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" },
    ],
    recipients_cc: [
      { user_id: "USR-CC", name: "Rashed Observer", email: "rashed@convay.test", kind: "cc" },
    ],
    subject: "FY27 Capital Expenditure Plan",
    message: "Please review and approve.",
    ...metaOverrides,
  });
  return {
    id: "AGD-R12-100",
    agenda_id: "AGD-R12-100",
    agenda_code: "AGD-R12-100",
    agenda_reference: "AGD-R12-100",
    agenda_title: "FY27 Capital Expenditure Plan",
    committee: "Board of Directors",
    meeting_type: "Board Meeting",
    agenda_category: "Finance",
    submitting_division: "Treasury",
    meeting_id: "",
    submitted_by: "Farhan Maker",
    created_by: "USR-MKR",
    owner_user_id: "USR-MKR",
    presenter_user_id: "USR-MKR",
    submission_date: "2026-06-10",
    purpose: "For Decision",
    priority: "High",
    confidentiality: "Confidential",
    proposed_decision: "Approve FY27 capex envelope.",
    financial_impact: "BDT 420M",
    description: "<p>Approved financial model summary for Board review.</p>",
    estimated_duration: "25 min",
    presenter: "Farhan Maker",
    approval_status: "Draft",
    tenant_id: "T-1",
    agenda_studio: meta,
    created_at: "2026-06-10T09:00:00Z",
    updated_at: "2026-06-10T09:30:00Z",
    ...overrides,
  } as unknown as AgendaExtendedSubmission;
}

function makeStudioChild(overrides: Partial<AgendaSubmission> = {}): AgendaSubmission {
  return {
    id: "AGD-R12-101",
    agenda_id: "AGD-R12-101",
    parent_agenda_id: "AGD-R12-100",
    agenda_title: "Working Capital Breakdown",
    committee: "Board of Directors",
    meeting_type: "Board Meeting",
    agenda_category: "Finance",
    submitting_division: "Treasury",
    meeting_id: "",
    submitted_by: "Farhan Maker",
    owner_user_id: "USR-MKR",
    presenter_user_id: "USR-MKR",
    submission_date: "2026-06-10",
    purpose: "For Information",
    priority: "Normal",
    confidentiality: "Confidential",
    description: "<p>Detailed breakdown by quarter.</p>",
    estimated_duration: "10",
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
  overrides: Partial<AgendaVersionSnapshot> & { content_sha256?: string } = {},
): AgendaVersionSnapshot & { content_sha256?: string } {
  return {
    version_number: versionNo,
    frozen_at: "2026-06-10T10:00:00Z",
    frozen_by: "Farhan Maker",
    approval_status: status,
    template_key: "classic_board",
    template_revision: 1,
    recipients_to: [
      { user_id: "USR-CHK-1", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" },
    ],
    recipients_cc: [
      { user_id: "USR-CC", name: "Rashed Observer", email: "rashed@convay.test", kind: "cc" },
    ],
    subject: "FY27 Capital Expenditure Plan",
    message: "Please review and approve.",
    decisions: [
      { user_id: "USR-CHK-1", name: "Tariq Approver", decision: status === "Approved" ? "approved" : "pending", round_version: versionNo },
    ],
    root: { ...root } as unknown as Record<string, unknown>,
    items: children.map((c) => ({ ...c } as unknown as Record<string, unknown>)),
    attachment_links: [],
    content_sha256: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
    ...overrides,
  };
}

function makeFullCaps(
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
    phase2WorkflowAvailable: true,
    c07SubmitAvailable: true,
    c07SelfApproveAvailable: true,
    c08DecideAvailable: true,
    c09CommentsAvailable: true,
    c10VersionCreateAvailable: true,
    phase3LifecycleAvailable: true,
    c10LifecycleAvailable: true,
    c11HistoryAvailable: true,
    c12DiffAvailable: true,
    c14NotificationsAvailable: true,
    c15MeetingBindAvailable: true,
    c16TempPromoteAvailable: true,
    ...overrides,
  };
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe("Rev12 Integration-First Multi-Phase Closure", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRegisterState.users = [...sampleUsers];
    mockRegisterState.docs = [];
    mockRegisterState.versions = [];
    mockRegisterState.docLinks = [];
    mockRegisterState.revisions = new Map([
      ["AGD-R12-100", 10],
      ["AGD-R12-101", 10],
      ["TEMP-500", 3],
    ]);
    mockRegisterState.decimalRevisions = new Map([
      ["AGD-R12-100", "10"],
      ["AGD-R12-101", "10"],
      ["TEMP-500", "3"],
    ]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("Batch 3 Probe 1-3 reproductions: rejects malformed dates, rejected snapshots with approved_version metadata, bad hashes, and missing meeting revisions while preserving positives", async () => {
    const root = makeStudioRoot();
    const child = makeStudioChild();

    // Probe 1: frozen_at='not-a-date' MUST FAIL
    const badDateSnap = makeFrozenSnapshot(root, [child], 1, "Approved", {
      frozen_at: "not-a-date",
    });
    expect(validateHistoricalSnapshotIntegrity(badDateSnap, 1, root.id).valid).toBe(false);

    // Corrupt cycle or duplicate item ID in snapshot MUST FAIL
    const dupChildSnap = makeFrozenSnapshot(root, [child, child], 1, "Approved");
    expect(validateHistoricalSnapshotIntegrity(dupChildSnap, 1, root.id).valid).toBe(false);

    // Missing upload_id / sha256 on staged attachment pin MUST FAIL
    const badStagedSnap = makeFrozenSnapshot(root, [child], 1, "Approved", {
      attachment_links: [{ origin: "staged", agenda_id: child.id, upload_id: "" }],
    });
    expect(validateHistoricalSnapshotIntegrity(badStagedSnap, 1, root.id).valid).toBe(false);

    // Probe 2: snapshot.approval_status='Rejected' when metadata.approved_version=1 MUST FAIL
    const rejectedSnap = makeFrozenSnapshot(root, [child], 1, "Rejected");
    const rootWithRejectedSnap = makeStudioRoot(
      { approval_status: "Approved" },
      { approved_version: 1, snapshots: [rejectedSnap] },
    );
    expect(selectBindableApprovedAgendaVersion(rootWithRejectedSnap).eligible).toBe(false);

    // Probe 3: wrong bound_content_sha256 and absent/non-advancing meeting_revision MUST FAIL
    const approvedSnap = makeFrozenSnapshot(
      { ...root, approval_status: "Approved" },
      [child],
      1,
      "Approved",
    );
    const validBindableRoot = makeStudioRoot(
      { approval_status: "Draft", agenda_title: "v2 Unapproved Working Title" },
      { business_version: 2, approved_version: 1, snapshots: [approvedSnap] },
    );
    const sel = selectBindableApprovedAgendaVersion(validBindableRoot);
    expect(sel.eligible).toBe(true);
    if (sel.eligible) {
      expect(sel.candidate.approvedVersionNo).toBe(1);
      expect(sel.candidate.title).toBe("FY27 Capital Expenditure Plan");
    }

    const badHashRpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn(),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn(async (_op, req) => ({
        ok: true,
        request_id: req.request_id,
        data: {
          meeting_id: "MTG-1",
          agenda_root_id: validBindableRoot.id,
          bound_version_no: 1,
          bound_content_sha256: "WRONG-HASH",
          meeting_revision: "12",
        },
      })),
    };
    const badHashRes = await bindApprovedAgendaVersionToMeeting({
      rpcClient: badHashRpc,
      capabilities: makeFullCaps(),
      root: validBindableRoot,
      meetingId: "MTG-1",
      expectedMeetingRevision: "11",
    });
    expect(badHashRes.ok).toBe(false);

    const missingRevRpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn(),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn(async (_op, req) => ({
        ok: true,
        request_id: req.request_id,
        data: {
          meeting_id: "MTG-1",
          agenda_root_id: validBindableRoot.id,
          bound_version_no: 1,
          bound_content_sha256: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
          // absent meeting_revision
        },
      })),
    };
    const missingRevRes = await bindApprovedAgendaVersionToMeeting({
      rpcClient: missingRevRpc,
      capabilities: makeFullCaps(),
      root: validBindableRoot,
      meetingId: "MTG-1",
      expectedMeetingRevision: "11",
    });
    expect(missingRevRes.ok).toBe(false);

    // Valid C15 binding succeeds
    const validBindRpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn(),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn(async (_op, req) => ({
        ok: true,
        request_id: req.request_id,
        data: {
          meeting_id: "MTG-1",
          agenda_root_id: validBindableRoot.id,
          bound_version_no: 1,
          bound_content_sha256: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
          meeting_revision: "12",
        },
      })),
    };
    const validBindRes = await bindApprovedAgendaVersionToMeeting({
      rpcClient: validBindRpc,
      capabilities: makeFullCaps(),
      root: validBindableRoot,
      meetingId: "MTG-1",
      expectedMeetingRevision: "11",
    });
    expect(validBindRes.ok).toBe(true);
    expect(validBindRes.binding?.meetingRevision).toBe("12");
  });

  it("Batch 1 + Batch 2B: pre-dispatch verifyCapturedAck recovers UNKNOWN_COMMIT send_submit in same session without new UUID and verifies explicit to_user_ids/cc_user_ids", async () => {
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
    const submittedRequestIds: string[] = [];
    const lookupRequestIds: string[] = [];
    let sendSubmitPayloadArgs: Record<string, unknown> | null = null;

    const rpcClient: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn().mockResolvedValue(makeFullCaps()),
      resetCapabilityCache: vi.fn(),
      lookupOperationResult: vi.fn(async (requestId) => {
        lookupRequestIds.push(requestId);
        // Second lookup simulates committed operation found via authoritative readback!
        if (lookupRequestIds.length >= 1 && serverRoot.approval_status === "Pending Approval") {
          return {
            ok: true as const,
            request_id: requestId,
            operation: "send_submit",
            root_id: serverRoot.id,
            version_no: 1,
            revision: String(rev),
            status: "committed",
            data: {
              committed: true,
              approval_status: "Pending Approval",
              version_no: 1,
              round_version: 1,
              publication_status: "queued" as const,
            },
          };
        }
        return { ok: false as const, code: "UNKNOWN_COMMIT", message: "pending", retryable: false };
      }),
      invoke: vi.fn(async (op, req) => {
        if (op === "recipients_search") {
          const kind = (req.args as { kind?: string })?.kind;
          const eligible = kind === "to" ? sampleUsers.filter((u) => u.id === "USR-CHK-1") : sampleUsers;
          return {
            ok: true as const,
            request_id: req.request_id,
            operation: op,
            revision: null,
            data: { recipients: eligible.map((u) => ({ user_id: u.id, name: u.name, role: u.role })), cursor: null },
          };
        }
        if (op === "draft_read") {
          return {
            ok: true as const,
            request_id: req.request_id,
            operation: op,
            root_id: serverRoot.id,
            version_no: 1,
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
          submittedRequestIds.push(req.request_id);
          sendSubmitPayloadArgs = req.args as Record<string, unknown>;
          // Server actually commits & freezes snapshot, BUT first response is lost (UNKNOWN_COMMIT)
          rev += 1;
          const prevMeta = readAgendaStudioMetadata(serverRoot);
          serverRoot = {
            ...serverRoot,
            approval_status: "Pending Approval",
            agenda_studio: createDefaultStudioMetadata({
              ...prevMeta,
              round_decisions: [
                { user_id: "USR-CHK-1", name: "Tariq Approver", decision: "pending", round_version: 1 },
              ],
              snapshots: [
                makeFrozenSnapshot(serverRoot, [serverChild], 1, "Pending Approval", {
                  content_sha256: String(
                    (req.args as { content_sha256?: string })?.content_sha256 ??
                      "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
                  ),
                }),
              ],
            }),
          };
          return {
            ok: false as const,
            request_id: req.request_id,
            code: "UNKNOWN_COMMIT",
            message: "Network timeout after server commit",
            classification: "ambiguous_outcome" as const,
            authoritative_noncommit: false as const,
            retryable: false as const,
          };
        }
        return { ok: false as const, code: "UNAVAILABLE", message: "Unexpected op", retryable: false };
      }),
    };

    // Simulate network drop DURING immediate lookup on first dispatch so first handleSendForApproval stays UNKNOWN_COMMIT,
    // then next call reconciles via pre-dispatch registered verifyCapturedAck without issuing a second send_submit!
    (rpcClient.lookupOperationResult as ReturnType<typeof vi.fn>).mockImplementationOnce(async (requestId) => {
      lookupRequestIds.push(requestId);
      throw new Error("Transient lookup disconnect");
    });

    let clientItems: AgendaSubmission[] = [serverRoot, serverChild];
    const refreshMock = vi.fn(async () => {
      clientItems = [serverRoot, serverChild];
    });

    const { result } = renderHook(() =>
      useAgendaStudioController({
        registry: {
          items: clientItems,
          loading: false,
          refresh: refreshMock,
          add: vi.fn(),
          update: vi.fn(),
          remove: vi.fn(),
          getRevision: () => rev,
          getRevisionDecimal: () => String(rev),
        } as never,
        linkReg: { items: [], refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() } as never,
        docReg: { items: [], refresh: vi.fn() } as never,
        versionReg: { items: [], refresh: vi.fn() } as never,
        activeUsers: sampleUsers,
        governanceBodyOptions: ["Board of Directors"],
        access: mockRegisterState.access,
        currentUser: mockRegisterState.currentUser,
        requireAgendaRevision: () => rev,
        hasPermission: () => true,
        studioRpcClientOverride: rpcClient as never,
      }),
    );

    await waitFor(() => {
      expect(result.current.backendCapabilities.c07SubmitAvailable).toBe(true);
    });

    act(() => {
      result.current.openBuilder(serverRoot.id);
    });

    // First attempt: RPC commits on server, direct response returns UNKNOWN_COMMIT, immediate lookup throws -> stays unresolved
    await act(async () => {
      await result.current.handleSendForApproval();
    });
    expect(submittedRequestIds).toHaveLength(1);
    expect(sendSubmitPayloadArgs?.["to_user_ids"]).toEqual(["USR-CHK-1"]);
    expect(sendSubmitPayloadArgs?.["cc_user_ids"]).toEqual(["USR-CC"]);
    expect(sendSubmitPayloadArgs?.["item_ids"]).toEqual(["AGD-R12-101"]);

    // Second attempt in SAME controller session: pre-dispatch reconciler runs lookup + captured verifySubmitAck!
    // MUST NOT invoke send_submit a second time!
    await act(async () => {
      await result.current.handleSendForApproval();
    });
    expect(submittedRequestIds).toHaveLength(1);
    expect(lookupRequestIds.length).toBeGreaterThanOrEqual(2);
    expect(lookupRequestIds[1]).toBe(submittedRequestIds[0]);
  });

  it("Batch 2B: probeCapabilities strictly enforces c04/c06/self_approve/comments ops and prevents phase3 flag from bypassing phase2", async () => {
    const authSpy = vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async (_p, init) => {
      const parsed = JSON.parse(String((init as RequestInit)?.body ?? "{}"));
      return new Response(
        JSON.stringify({
          ok: true,
          request_id: parsed.p_request?.request_id,
          data: {
            contract_revision: "v2",
            phase2_workflow_enabled: true,
            phase3_lifecycle_enabled: true,
            // Has send_submit + review_decision, OMITS self_approve + comment_reply + template_confirm
            operations: [
              "setup_create",
              "setup_update",
              "recipients_search",
              "draft_read",
              "draft_save_batch",
              "item_mutate",
              "result",
              "send_submit",
              "review_decision",
              "comment_post",
              "comments_read",
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const client = createAgendaStudioRpcClient();
    const caps = await client.probeCapabilities("T-R12::U-R12", { forceRetry: true });
    expect(caps.templateHashConfirmationAvailable).toBe(false);
    // C07 submit requires C06 templateHashConfirmationAvailable
    expect(caps.c07SubmitAvailable).toBe(false);
    // self_approve NOT inferred from send_submit + review_decision
    expect(caps.c07SelfApproveAvailable).toBe(false);
    // comments requires comment_reply as well as comment_post & comments_read
    expect(caps.c09CommentsAvailable).toBe(false);
    authSpy.mockRestore();
  });

  it("Batch 2A: AI request limits and in-memory rate limiter reject oversized Unicode payloads and >10/min bursts", () => {
    expect(AGENDA_AI_MAX_INSTRUCTION_CHARS).toBe(8000);
    expect(AGENDA_AI_MAX_CONTEXT_CHARS).toBe(24000);
    expect(AGENDA_AI_MAX_OUTPUT_TOKENS).toBe(4096);

    const baseReq = {
      requestId: "REQ-AI-1",
      agendaId: "AGD-R12-100",
      versionNumber: 1,
      itemId: "AGD-R12-100",
      action: "improve_writing" as const,
      message: "Summarize",
      contextScope: "current_item" as const,
      provider: "gemini" as const,
      model: "gemini-2.5-flash",
      itemContext: {
        title: "FY27 Capital Expenditure Plan",
        serial: "1",
        currentDescription: "Initial description.",
      },
    };

    const errTooLong = validateAgendaAiRequestLimits({
      ...baseReq,
      message: "x".repeat(8001),
    });
    expect(errTooLong).not.toBeNull();

    const errContext = validateAgendaAiRequestLimits({
      ...baseReq,
      itemContext: {
        ...baseReq.itemContext,
        currentDescription: "y".repeat(24001),
      },
    });
    expect(errContext).not.toBeNull();

    const limiter = new AgendaAiRateLimiter();
    for (let i = 0; i < 10; i++) {
      const ticket = limiter.acquire("T-1::USR-MKR", `REQ-LIM-${i}`, 10, 1_000_000 + i * 10);
      expect(ticket.ok).toBe(true);
      limiter.release("T-1::USR-MKR", `REQ-LIM-${i}`);
    }
    const eleventh = limiter.acquire("T-1::USR-MKR", "REQ-LIM-11", 10, 1_001_000);
    expect(eleventh.ok).toBe(false);
  });

  it("Batch 2B/3 UI: AgendaReviewWorkspace renders publication banner + C10 lifecycle buttons and AgendaVersionsView triggers C11 exact read without falling back to draft on error", async () => {
    const baseRoot = makeStudioRoot({ approval_status: "Approved" });
    const child = makeStudioChild({ approval_status: "Approved" });
    const approvedSnap = makeFrozenSnapshot(baseRoot, [child], 1, "Approved");
    const root: AgendaExtendedSubmission = {
      ...baseRoot,
      agenda_studio: createDefaultStudioMetadata({
        ...readAgendaStudioMetadata(baseRoot),
        approved_version: 1,
        snapshots: [approvedSnap],
      }),
    };

    const onArchiveAgenda = vi.fn().mockResolvedValue(true);
    const onReopenAgenda = vi.fn().mockResolvedValue(true);
    const onFetchExactHistoricalSnapshot = vi.fn().mockResolvedValue({
      ok: false as const,
      error: "Server snapshot verification failed for v1",
    });

    render(
      <AgendaReviewWorkspace
        root={root}
        childItems={[child]}
        allAgendas={[root, child]}
        studioMeta={readAgendaStudioMetadata(root)}
        docLinks={[]}
        documents={[]}
        versions={[]}
        activeUsers={sampleUsers}
        locale="en"
        currentUserId="USR-MKR"
        currentUserName="Farhan Maker"
        access={mockRegisterState.access}
        busy={false}
        publicationStatus="queued"
        canLifecycleManage
        resolveUserName={(id) => sampleUsers.find((u) => u.id === id)?.name ?? id}
        onBackToRegister={vi.fn()}
        onEditDraft={vi.fn()}
        onCreateNewVersion={vi.fn()}
        onApprove={vi.fn().mockResolvedValue(true)}
        onRequestRevision={vi.fn().mockResolvedValue(true)}
        onReject={vi.fn().mockResolvedValue(true)}
        onPostComment={vi.fn().mockResolvedValue(true)}
        onPreviewDocument={vi.fn()}
        onReopenAgenda={onReopenAgenda}
        onArchiveAgenda={onArchiveAgenda}
        onFetchExactHistoricalSnapshot={onFetchExactHistoricalSnapshot}
      />,
    );

    const reopenBtn = screen.getByRole("button", { name: AGENDA_STUDIO_COPY.en.review.reopenAgenda });
    fireEvent.click(reopenBtn);
    expect(onReopenAgenda).toHaveBeenCalledTimes(1);

    const archiveBtn = screen.getByRole("button", { name: AGENDA_STUDIO_COPY.en.review.archiveAgenda });
    fireEvent.click(archiveBtn);
    expect(onArchiveAgenda).not.toHaveBeenCalled();
    const archiveDialog = screen.getByRole("dialog", { name: AGENDA_STUDIO_COPY.en.review.archiveAgenda });
    const archiveReason = within(archiveDialog).getByRole("textbox", { name: "Archive reason" });
    const confirmArchive = within(archiveDialog).getByRole("button", { name: AGENDA_STUDIO_COPY.en.review.archiveAgenda });
    expect(confirmArchive).toBeDisabled();
    fireEvent.change(archiveReason, { target: { value: "Completed test agenda" } });
    fireEvent.click(confirmArchive);
    expect(onArchiveAgenda).toHaveBeenCalledTimes(1);
    expect(onArchiveAgenda).toHaveBeenCalledWith("Completed test agenda");

    // Switch to Versions tab & click v1 -> triggers onFetchExactHistoricalSnapshot and shows error banner on failure
    fireEvent.click(screen.getByRole("tab", { name: /^Versions/i }));
    const v1Btn = await screen.findByRole("button", { name: /v1/i });
    fireEvent.click(v1Btn);
    await waitFor(() => {
      expect(onFetchExactHistoricalSnapshot).toHaveBeenCalledWith(1);
    });
    expect(await screen.findByTestId("historical-snapshot-server-error-banner")).toHaveTextContent(
      "Server snapshot verification failed for v1",
    );
  });

  it("shows the live archive state and restore action while preserving the approved snapshot", () => {
    const baseRoot = makeStudioRoot({ approval_status: "Approved" });
    const child = makeStudioChild({ approval_status: "Approved" });
    const root: AgendaExtendedSubmission = {
      ...baseRoot,
      agenda_studio: createDefaultStudioMetadata({
        ...readAgendaStudioMetadata(baseRoot),
        approved_version: 1,
        snapshots: [makeFrozenSnapshot(baseRoot, [child], 1, "Approved")],
      }),
    };
    const onRestoreAgenda = vi.fn().mockResolvedValue(true);
    const props = {
      root, childItems: [child], allAgendas: [root, child], studioMeta: readAgendaStudioMetadata(root),
      docLinks: [], documents: [], versions: [], activeUsers: sampleUsers, locale: "en" as const,
      currentUserId: "USR-MKR", currentUserName: "Farhan Maker", access: mockRegisterState.access,
      busy: false, canLifecycleManage: true, resolveUserName: (id: string) => id,
      onBackToRegister: vi.fn(), onEditDraft: vi.fn(), onCreateNewVersion: vi.fn(),
      onApprove: vi.fn().mockResolvedValue(true), onRequestRevision: vi.fn().mockResolvedValue(true),
      onReject: vi.fn().mockResolvedValue(true), onPostComment: vi.fn().mockResolvedValue(true),
      onPreviewDocument: vi.fn(), onReopenAgenda: vi.fn(), onArchiveAgenda: vi.fn(), onRestoreAgenda,
    };
    const { rerender } = render(<AgendaReviewWorkspace {...props} />);
    expect(screen.getByRole("button", { name: AGENDA_STUDIO_COPY.en.review.archiveAgenda })).toBeInTheDocument();
    const archivedRoot = { ...root, archived_at: "2026-06-11T00:00:00Z" };
    rerender(<AgendaReviewWorkspace {...props} root={archivedRoot} />);
    expect(screen.getAllByText("Archived").some((el) => el.classList.contains("badge"))).toBe(true);
    expect(screen.queryByRole("button", { name: AGENDA_STUDIO_COPY.en.review.archiveAgenda })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: AGENDA_STUDIO_COPY.en.review.reopenAgenda })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: AGENDA_STUDIO_COPY.en.review.restoreAgenda }));
    expect(onRestoreAgenda).toHaveBeenCalledTimes(1);
    expect(root.agenda_studio?.snapshots[0].approval_status).toBe("Approved");
  });

  it("Batch 3 C14/C15 consumers: notificationDestinationPath enforces query sanitization and meetingAgendaSelection + AgendaDocumentStep reject corrupt approved snapshots", () => {
    // Valid Studio notification path retains exact query params
    expect(
      notificationDestinationPath({
        main: "agenda-documents",
        sub: "agenda-management",
        agendaRoot: "AGD-R12-100",
        version: 2,
        round: 1,
        item: "AGD-R12-101",
        tenantId: "T-1",
      }),
    ).toBe("/agenda-documents/agenda-management?agendaRoot=AGD-R12-100&version=2&round=1&item=AGD-R12-101&tenantId=T-1");

    // Unsafe traversal / invalid version falls back safely to /home/notifications
    expect(
      notificationDestinationPath({
        main: "agenda-documents",
        sub: "agenda-management",
        agendaRoot: "../secret",
        version: 1,
      }),
    ).toBe("/home/notifications");
    expect(
      notificationDestinationPath({
        main: "agenda-documents",
        sub: "agenda-management",
        agendaRoot: "AGD-100",
        version: 0,
      }),
    ).toBe("/home/notifications");

    // Plain meeting notification unchanged
    expect(notificationDestinationPath({ main: "meetings", sub: "all-meetings" })).toBe("/meetings/all-meetings");

    // C15: Studio root claiming Approved with Rejected snapshot MUST be blocked by both isAgendaMeetingReady and AgendaDocumentStep
    const child = makeStudioChild({ approval_status: "Approved" });
    const badBaseRoot = makeStudioRoot({ id: "AGD-R12-BAD", agenda_id: "AGD-R12-BAD", agenda_title: "Corrupt Approved Agenda" });
    const rejectedSnap = makeFrozenSnapshot(badBaseRoot, [], 1, "Rejected");
    const corruptApprovedRoot = makeStudioRoot(
      { id: "AGD-R12-BAD", agenda_id: "AGD-R12-BAD", agenda_title: "Corrupt Approved Agenda", approval_status: "Approved", meeting_readiness: "Meeting Ready" } as Partial<AgendaExtendedSubmission>,
      { approved_version: 1, snapshots: [rejectedSnap] },
    );
    expect(isAgendaMeetingReady(corruptApprovedRoot, [corruptApprovedRoot])).toBe(false);

    const validSnap = makeFrozenSnapshot(makeStudioRoot({ approval_status: "Approved" }), [child], 1, "Approved");
    const validApprovedRoot = makeStudioRoot(
      { approval_status: "Approved", meeting_readiness: "Meeting Ready" } as Partial<AgendaExtendedSubmission>,
      { approved_version: 1, snapshots: [validSnap] },
    );
    expect(isAgendaMeetingReady(validApprovedRoot, [validApprovedRoot, child])).toBe(true);

    render(
      <AgendaDocumentStep
        values={{ selected_agenda_ids_json: "[]", additional_doc_ids_json: "[]" }}
        onValuesChange={vi.fn()}
        allAgendas={[validApprovedRoot, corruptApprovedRoot, child]}
        agendaDocLinks={[]}
        allDocuments={[]}
        existingMeetingAgendaLinks={[]}
        canManage
      />,
    );
    expect(screen.getByText("Approved v1 ✓ Meeting Ready")).toBeInTheDocument();
    expect(screen.getByText("Approved — Snapshot unverified")).toBeInTheDocument();
  });

  it("Batch 3 mounted Register4ListPage consumers: C14 deep-link URL blocks wrong round, C10 Studio archive calls coordinated RPC (never applyAgendaBatch), and C16 Temp tab promotes live item into Builder", async () => {
    const legacyBatchSpy = vi.spyOn(convayAuth, "applyAgendaBatch");

    let formalRoot = makeStudioRoot({ approval_status: "Approved" });
    const formalChild = makeStudioChild({ approval_status: "Approved" });
    formalRoot = {
      ...formalRoot,
      agenda_studio: createDefaultStudioMetadata({
        ...readAgendaStudioMetadata(formalRoot),
        approved_version: 1,
        snapshots: [makeFrozenSnapshot(formalRoot, [formalChild], 1, "Approved")],
      }),
    };
    const tempLive: TemporaryAgendaWithProvenance = {
      id: "TEMP-500",
      agenda_id: "TEMP-500",
      agenda_reference: "TEMP-500",
      agenda_title: "Emergency Liquidity Bridge",
      committee: "Board of Directors",
      meeting_type: "Board Meeting",
      meeting_id: "MTG-500",
      source_meeting_id: "MTG-500",
      meeting_title: "Q4 Special Board Meeting",
      is_temporary: true,
      approval_status: "Draft",
      submitted_by: "Farhan Maker",
      owner_user_id: "USR-MKR",
      created_by: "USR-MKR",
      tenant_id: "T-1",
    } as unknown as TemporaryAgendaWithProvenance;

    mockRegisterState.agendas = [formalRoot, formalChild, tempLive];

    const rpcOps: string[] = [];
    const mockRpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn().mockResolvedValue(makeFullCaps()),
      lookupOperationResult: vi.fn().mockResolvedValue({ ok: false, code: "UNKNOWN_COMMIT", message: "none", retryable: false }),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn(async (op, req) => {
        rpcOps.push(op);
        if (op === "draft_read") {
          return {
            ok: true as const,
            request_id: req.request_id,
            operation: op,
            root_id: formalRoot.id,
            version_no: 1,
            revision: "10",
            data: {
              root: formalRoot,
              items: [formalRoot, formalChild],
              revisions: { [formalRoot.id]: "10", [formalChild.id]: "10" },
              links: [],
            },
          };
        }
        if (op === "version_archive") {
          formalRoot = { ...formalRoot, approval_status: "Archived", archived_at: "2026-06-11T00:00:00Z" };
          mockRegisterState.agendas = [formalRoot, formalChild, tempLive];
          mockRegisterState.decimalRevisions.set(formalRoot.id, "11");
          return {
            ok: true as const,
            request_id: req.request_id,
            operation: op,
            root_id: formalRoot.id,
            version_no: 1,
            revision: "11",
            status: "committed",
            data: { committed: true, archived_at: "2026-06-11T00:00:00Z" },
          };
        }
        if (op === "temp_agenda_promote") {
          const promotedRoot = {
            ...makeStudioRoot(
              {
                id: "AGD-PROMO-999",
                agenda_id: "AGD-PROMO-999",
                agenda_reference: "AGD-PROMO-999",
                agenda_title: "Emergency Liquidity Bridge",
                approval_status: "Draft",
              },
              { business_version: 1, snapshots: [] },
            ),
            promoted_from_temp_id: "TEMP-500",
            source_temp_agenda_id: "TEMP-500",
          };
          mockRegisterState.agendas = [
            formalRoot,
            formalChild,
            { ...tempLive, promoted_agenda_id: "AGD-PROMO-999" },
            promotedRoot,
          ];
          mockRegisterState.revisions.set("AGD-PROMO-999", 1);
          mockRegisterState.decimalRevisions.set("AGD-PROMO-999", "1");
          return {
            ok: true as const,
            request_id: req.request_id,
            operation: op,
            root_id: tempLive.id,
            version_no: 1,
            revision: "4",
            status: "committed",
            data: {
              promoted_agenda_id: "AGD-PROMO-999",
              source_temp_agenda_id: "TEMP-500",
              source_meeting_id: "MTG-500",
              approval_status: "Draft",
              source_revision: "4",
            },
          };
        }
        return { ok: false as const, code: "UNAVAILABLE", message: "Unexpected", retryable: false };
      }),
    };

    const testStore = configureStore({
      reducer: {
        ui: () => ({
          isDesktop: true,
          sidebarCollapsed: false,
          mobileDrawerOpen: false,
          theme: "light",
        }),
        settings: () => ({ language: "en" }),
      },
    });

    // 1. Deep-link URL with WRONG round (?agendaRoot=AGD-R12-100&version=1&round=99) -> blocked with toast error!
    render(
      <Provider store={testStore}>
        <MemoryRouter initialEntries={["/agenda-documents/agenda-management?agendaRoot=AGD-R12-100&version=1&round=99"]}>
          <Register4ListPage studioRpcClientOverride={mockRpc} />
        </MemoryRouter>
      </Provider>,
    );

    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalled();
    });

    // 2. Archive formal Studio agenda via More Actions menu -> uses Studio C10 RPC (NEVER applyAgendaBatch)
    const moreBtn = await screen.findByRole("button", {
      name: "More actions for FY27 Capital Expenditure Plan",
    });
    fireEvent.click(moreBtn);
    const archiveMenuItem = await screen.findByRole("menuitem", { name: "Archive Agenda" });
    fireEvent.click(archiveMenuItem);
    const archiveDialog = await screen.findByRole("dialog", { name: AGENDA_STUDIO_COPY.en.review.archiveAgenda });
    fireEvent.change(within(archiveDialog).getByRole("textbox", { name: "Archive reason" }), {
      target: { value: "Completed agenda" },
    });
    const confirmArchiveBtn = within(archiveDialog).getByRole("button", {
      name: AGENDA_STUDIO_COPY.en.review.archiveAgenda,
    });
    fireEvent.click(confirmArchiveBtn);
    await waitFor(() => {
      expect(rpcOps).toContain("version_archive");
    });

    // 3. Switch to Temporary Review tab -> click Promote to Studio -> confirm -> invokes temp_agenda_promote!
    const tempTab = screen.getByRole("tab", { name: new RegExp(AGENDA_STUDIO_COPY.en.tabs.temp, "i") });
    fireEvent.click(tempTab);

    const promoBtn = await screen.findByRole("button", {
      name: `${AGENDA_STUDIO_COPY.en.messages.c16PromoteToStudio}: Emergency Liquidity Bridge`,
    });
    fireEvent.click(promoBtn);

    const confirmBtns = await screen.findAllByRole("button", {
      name: AGENDA_STUDIO_COPY.en.messages.c16PromoteToStudio,
    });
    fireEvent.click(confirmBtns[confirmBtns.length - 1]);

    await waitFor(() => {
      expect(rpcOps).toContain("temp_agenda_promote");
    });

    // EN/BN localization copy sanity
    expect(AGENDA_STUDIO_COPY.bn.messages.c16PromoteToStudio).toBeTruthy();
    expect(AGENDA_STUDIO_COPY.bn.messages.c10ReopenedSuccess).toBeTruthy();
    expect(AGENDA_STUDIO_COPY.bn.review.archiveAgenda).toBeTruthy();
    expect(legacyBatchSpy).not.toHaveBeenCalled();
  });

  it("UI regression fixes: fullPage AppModal avoids translucent enter animation and mobile Temporary agendas + Drawer expose Promote to Studio", async () => {
    const { rerender } = render(
      <AppModal open fullPage title="Full Studio" onClose={vi.fn()}>
        <div>Studio Body</div>
      </AppModal>,
    );
    const fullDialog = screen.getByRole("dialog", { name: "Full Studio" });
    expect(fullDialog.className).toContain("app-modal-panel--fullpage");
    expect(fullDialog.className).not.toContain("modal-enter");
    expect(fullDialog.parentElement?.className).toContain("app-modal-backdrop--fullpage");
    expect(fullDialog.parentElement?.className).not.toContain("overlay-enter");

    rerender(
      <AppModal open fullPage={false} title="Standard Dialog" onClose={vi.fn()}>
        <div>Standard Body</div>
      </AppModal>,
    );
    const stdDialog = screen.getByRole("dialog", { name: "Standard Dialog" });
    expect(stdDialog.className).toContain("modal-enter");
    expect(stdDialog.parentElement?.className).toContain("overlay-enter");

    const tempMobile: TemporaryAgendaWithProvenance = {
      id: "TEMP-501",
      agenda_id: "TEMP-501",
      agenda_reference: "TEMP-501",
      agenda_title: "Mobile Temp Liquidity Review",
      committee: "Board of Directors",
      meeting_type: "Board Meeting",
      meeting_id: "MTG-501",
      source_meeting_id: "MTG-501",
      meeting_title: "Mobile Board Session",
      is_temporary: true,
      approval_status: "Draft",
      submitted_by: "Farhan Maker",
      owner_user_id: "USR-MKR",
      created_by: "USR-MKR",
      tenant_id: "T-1",
    } as unknown as TemporaryAgendaWithProvenance;

    mockRegisterState.agendas = [tempMobile];

    const rpcOps: string[] = [];
    const mockRpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn().mockResolvedValue(makeFullCaps()),
      lookupOperationResult: vi.fn().mockResolvedValue({ ok: false, code: "UNKNOWN_COMMIT", message: "none", retryable: false }),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn(async (op, req) => {
        rpcOps.push(op);
        if (op === "temp_agenda_promote") {
          const promotedRoot = {
            ...makeStudioRoot(
              {
                id: "AGD-PROMO-501",
                agenda_id: "AGD-PROMO-501",
                agenda_reference: "AGD-PROMO-501",
                agenda_title: "Mobile Temp Liquidity Review",
                approval_status: "Draft",
              },
              { business_version: 1, snapshots: [] },
            ),
            promoted_from_temp_id: "TEMP-501",
            source_temp_agenda_id: "TEMP-501",
          };
          mockRegisterState.agendas = [
            { ...tempMobile, promoted_agenda_id: "AGD-PROMO-501" },
            promotedRoot,
          ];
          mockRegisterState.revisions.set("AGD-PROMO-501", 1);
          mockRegisterState.decimalRevisions.set("AGD-PROMO-501", "1");
          return {
            ok: true as const,
            request_id: req.request_id,
            operation: op,
            root_id: tempMobile.id,
            version_no: 1,
            revision: "4",
            status: "committed",
            data: {
              promoted_agenda_id: "AGD-PROMO-501",
              source_temp_agenda_id: "TEMP-501",
              source_meeting_id: "MTG-501",
              approval_status: "Draft",
              source_revision: "4",
            },
          };
        }
        return { ok: false as const, code: "UNAVAILABLE", message: "Unexpected", retryable: false };
      }),
    };

    const mobileStore = configureStore({
      reducer: {
        ui: () => ({
          isDesktop: false,
          sidebarCollapsed: false,
          mobileDrawerOpen: false,
          theme: "light",
        }),
        settings: () => ({ language: "en" }),
      },
    });

    render(
      <Provider store={mobileStore}>
        <MemoryRouter initialEntries={["/agenda-documents/agenda-management"]}>
          <Register4ListPage studioRpcClientOverride={mockRpc} />
        </MemoryRouter>
      </Provider>,
    );

    const tempTab = await screen.findByRole("tab", {
      name: new RegExp(AGENDA_STUDIO_COPY.en.tabs.temp, "i"),
    });
    fireEvent.click(tempTab);

    // 1. Mobile list card exposes 1-tap Promote to Studio action
    const mobileStrip = await screen.findByTestId("temp-mobile-promote-actions");
    expect(
      within(mobileStrip).getByTestId("temp-mobile-promote-btn-TEMP-501"),
    ).toBeEnabled();

    // 2. Clicking the temporary mobile card opens the detail drawer with Promote to Studio footer action
    const card = screen.getByRole("listitem", {
      name: /Mobile Temp Liquidity Review/i,
    });
    fireEvent.click(card);

    const drawerPromoteBtn = await screen.findByRole("button", {
      name: `${AGENDA_STUDIO_COPY.en.messages.c16PromoteToStudio} (Drawer): Mobile Temp Liquidity Review`,
    });
    fireEvent.click(drawerPromoteBtn);

    const confirmBtns = await screen.findAllByRole("button", {
      name: AGENDA_STUDIO_COPY.en.messages.c16PromoteToStudio,
    });
    fireEvent.click(confirmBtns[confirmBtns.length - 1]);

    await waitFor(() => {
      expect(rpcOps).toContain("temp_agenda_promote");
    });
  });
});
