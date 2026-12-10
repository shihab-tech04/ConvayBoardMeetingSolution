import React from "react";
import { describe, expect, it, vi } from "vitest";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import type {
  AgendaDocumentLink,
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
} from "../app/data/boardMeetingData";
import {
  createDefaultStudioMetadata,
  readAgendaStudioMetadata,
  type AgendaStudioMetadata,
  type AgendaVersionSnapshot,
} from "../app/components/agenda/studio/agendaStudioTypes";
import {
  DEFAULT_FAIL_CLOSED_CAPABILITIES,
  type AgendaStudioBackendCapabilities,
  type AgendaStudioRpcTransport,
} from "../app/components/agenda/studio/agendaStudioApi";
import {
  fetchExactHistoricalVersionSnapshot,
  promoteTemporaryAgendaToStudio,
  selectBindableApprovedAgendaVersion,
  validateHistoricalSnapshotIntegrity,
  type TemporaryAgendaWithProvenance,
} from "../app/components/agenda/studio/agendaLifecycleIntegration";
import { useAgendaStudioController } from "../app/components/agenda/studio/useAgendaStudioController";
import {
  parseOptionalMeetingAgendas,
  validateOptionalMeetingAgendas,
} from "../app/pages/return-register/meetingAgendaSelection";
import {
  meetingAgendaDuration,
  meetingAgendaOutline,
  resolveMeetingProjectedAgendaRoot,
} from "../app/pages/return-register/meetingAgendaProjection";
import { buildMeetingDocumentPlan } from "../app/pages/return-register/meetingDocumentPlan";
import { normalizeDraftRelationships } from "../app/pages/return-register/draftRelationshipPayload";
import { readDocumentReadiness } from "../app/pages/return-register/documentReadiness";
import { validateAgendaAiRequestLimits } from "../app/components/agenda/studio/agendaAiAdapter";

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
  },
}));

const SHA_V1 = "1111111122222222333333334444444455555555666666667777777788888888";
const SHA_V2 = "aaaaaaaa99999999bbbbbbbb88888888cccccccc77777777dddddddd66666666";
const SHA_ARTIFACT = "eeeeeeee11111111ffffffff2222222200000000333333334444444455555555";

function makeFullCaps(
  overrides: Partial<AgendaStudioBackendCapabilities> = {},
): AgendaStudioBackendCapabilities {
  return {
    ...DEFAULT_FAIL_CLOSED_CAPABILITIES,
    probed: true,
    rpcAvailable: true,
    contractRevision: "v2",
    phase2WorkflowEnabled: true,
    phase3LifecycleEnabled: true,
    c04DraftReadAvailable: true,
    privateUploadStagingAvailable: true,
    templateHashConfirmationAvailable: true,
    c07SubmitAvailable: true,
    c07SelfApproveAvailable: true,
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
      "recipients_search",
      "draft_read",
      "draft_save_batch",
      "item_mutate",
      "upload_reserve",
      "upload_complete",
      "attachment_link",
      "attachment_unlink",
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
      "notifications_resolve",
      "meeting_bind_approved",
      "temp_agenda_promote",
      "result",
    ],
    ...overrides,
  };
}

function makeRoot(overrides: Partial<AgendaSubmission> = {}): AgendaSubmission {
  return {
    id: "AGD-R15-100",
    agenda_id: "AGD-R15-100",
    agenda_reference: "BM/2026/AGD-R15-100",
    agenda_title: "v1 Frozen Treasury Framework",
    committee: "Board of Directors",
    meeting_type: "Board Meeting",
    submitting_division: "Treasury",
    submission_date: "2026-06-10",
    meeting_id: "",
    meeting_title: "",
    parent_agenda_id: undefined,
    item_type: "Decision",
    agenda_category: "For Decision",
    purpose: "For Approval",
    priority: "High",
    confidentiality: "Confidential",
    description: "<p>Frozen v1 root description.</p>",
    estimated_duration: "20",
    presenter: "Farhan Maker",
    presenter_user_id: "USR-MAKER",
    submitted_by: "Farhan Maker",
    owner_user_id: "USR-MAKER",
    created_by: "USR-MAKER",
    proposed_decision: "Approve v1 treasury framework.",
    financial_impact: "BDT 250M",
    approval_status: "Approved",
    meeting_readiness: "Meeting Ready",
    display_order: 1,
    sort_order: 1,
    tenant_id: "TENANT-R15",
    created_at: "2026-06-01T08:00:00Z",
    updated_at: "2026-06-01T09:00:00Z",
    ...overrides,
  } as unknown as AgendaSubmission;
}

function makeChild(parentId: string, overrides: Partial<AgendaSubmission> = {}): AgendaSubmission {
  const id = overrides.id ?? `${parentId}-C1`;
  return {
    id,
    agenda_id: id,
    agenda_reference: `BM/2026/${id}`,
    agenda_title: "v1 Frozen Child Risk Limit",
    committee: "Board of Directors",
    meeting_type: "Board Meeting",
    submitting_division: "Treasury",
    submission_date: "2026-06-10",
    meeting_id: "",
    meeting_title: "",
    parent_agenda_id: parentId,
    item_type: "Information",
    agenda_category: "For Information",
    purpose: "For Information",
    priority: "Medium",
    confidentiality: "Confidential",
    description: "<p>Frozen v1 child description.</p>",
    estimated_duration: "10",
    presenter: "Farhan Maker",
    presenter_user_id: "USR-MAKER",
    submitted_by: "Farhan Maker",
    owner_user_id: "USR-MAKER",
    approval_status: "Approved",
    display_order: 1,
    sort_order: 1,
    tenant_id: "TENANT-R15",
    ...overrides,
  } as unknown as AgendaSubmission;
}

function makeSnapshot(
  root: AgendaSubmission,
  children: AgendaSubmission[],
  versionNo = 1,
  status = "Approved",
  overrides: Partial<AgendaVersionSnapshot> & Record<string, unknown> = {},
): AgendaVersionSnapshot {
  return {
    version_number: versionNo,
    frozen_at: "2026-06-02T10:00:00Z",
    frozen_by: "Farhan Maker",
    approval_status: status,
    template_key: "classic_board",
    template_revision: 1,
    tenant_id: "TENANT-R15",
    recipients_to: [
      { user_id: "USR-CHK-1", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" },
    ],
    recipients_cc: [
      { user_id: "USR-CC", name: "Rashed Observer", email: "rashed@convay.test", kind: "cc" },
    ],
    subject: "FY27 Treasury Framework",
    message: "Please review and approve.",
    decisions: [
      {
        user_id: "USR-CHK-1",
        name: "Tariq Approver",
        decision: status === "Approved" ? "approved" : "pending",
        round_version: versionNo,
      },
    ],
    root: { ...root } as unknown as Record<string, unknown>,
    items: children.map((c) => ({ ...c } as unknown as Record<string, unknown>)),
    attachment_links: [
      {
        id: "LNK-V1",
        agenda_id: root.id,
        document_id: "DOC-1",
        document_version_id: "VER-1",
        display_order: 1,
        origin: "library",
      },
    ],
    content_sha256: SHA_V1,
    artifact_sha256: SHA_ARTIFACT,
    ...overrides,
  } as AgendaVersionSnapshot;
}

describe("Agenda Studio V2.0 — Rev15 Journey-First Closure (S1, S2, S3 & J01–J06)", () => {
  it("S1 & S2 Isolated Probes 1–14: closes all 6 previously failing probes while preserving all 8 passing probes", async () => {
    const root = makeRoot();
    const child = makeChild(root.id);
    const validSnap = makeSnapshot(root, [child], 1, "Approved");

    // ── Probe 1 (Previously FAIL): Reject approved snapshot with empty To ──
    const emptyToSnap = makeSnapshot(root, [child], 1, "Approved", {
      recipients_to: [],
      decisions: [],
    });
    expect(validateHistoricalSnapshotIntegrity(emptyToSnap, 1, root.id).valid).toBe(false);

    // ── Probe 2 (Previously FAIL): Reject approved snapshot with pending vote (or CC/duplicate/missing/mixed-round votes) ──
    const pendingVoteOnApprovedSnap = makeSnapshot(root, [child], 1, "Approved", {
      recipients_to: [
        { user_id: "USR-CHK-1", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" },
        { user_id: "USR-CHK-2", name: "Nadia Director", email: "nadia@convay.test", kind: "to" },
      ],
      decisions: [
        { user_id: "USR-CHK-1", name: "Tariq Approver", decision: "approved", round_version: 1 },
        { user_id: "USR-CHK-2", name: "Nadia Director", decision: "pending", round_version: 1 },
      ],
    });
    expect(validateHistoricalSnapshotIntegrity(pendingVoteOnApprovedSnap, 1, root.id).valid).toBe(false);

    const ccVoteSnap = makeSnapshot(root, [child], 1, "Approved", {
      decisions: [
        { user_id: "USR-CC", name: "Rashed Observer", decision: "approved", round_version: 1 },
      ],
    });
    expect(validateHistoricalSnapshotIntegrity(ccVoteSnap, 1, root.id).valid).toBe(false);

    const mixedRoundVoteSnap = makeSnapshot(root, [child], 1, "Approved", {
      recipients_to: [
        { user_id: "USR-CHK-1", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" },
        { user_id: "USR-CHK-2", name: "Nadia Director", email: "nadia@convay.test", kind: "to" },
      ],
      decisions: [
        { user_id: "USR-CHK-1", name: "Tariq Approver", decision: "approved", round_version: 1 },
        { user_id: "USR-CHK-2", name: "Nadia Director", decision: "approved", round_version: 2 },
      ],
    });
    expect(validateHistoricalSnapshotIntegrity(mixedRoundVoteSnap, 1, root.id).valid).toBe(false);

    // ── Probe 3 (Previously FAIL): Reject Studio selection without approved_version_no / approved_content_sha256 ──
    const studioApprovedRoot: AgendaSubmission = {
      ...root,
      agenda_studio: createDefaultStudioMetadata({
        business_version: 1,
        approved_version: 1,
        snapshots: [validSnap],
      }),
    } as unknown as AgendaSubmission;

    const unpinnedStudioSelection = [{ agenda_id: studioApprovedRoot.id, display_order: 1 }];
    expect(
      validateOptionalMeetingAgendas(unpinnedStudioSelection, [studioApprovedRoot, child]).length,
    ).toBeGreaterThan(0);
    expect(
      buildMeetingDocumentPlan(unpinnedStudioSelection, [], [studioApprovedRoot, child], [], []).errors.length,
    ).toBeGreaterThan(0);

    // Also reject partial pin in parseOptionalMeetingAgendas and normalizeDraftRelationships
    expect(
      parseOptionalMeetingAgendas(
        JSON.stringify([{ agenda_id: studioApprovedRoot.id, display_order: 1, approved_version_no: 1 }]),
      ),
    ).toBeNull();
    expect(() =>
      normalizeDraftRelationships({
        participant_links_json: "[]",
        selected_agenda_ids_json: JSON.stringify([
          { agenda_id: studioApprovedRoot.id, display_order: 1, approved_version_no: 1 },
        ]),
        additional_doc_ids_json: "[]",
      }),
    ).toThrow();

    // ── Probe 4 (Previously FAIL): Frozen meeting projection must NOT retain mutable working draft description ──
    const reopenedV2WithDirtyDescription: AgendaSubmission = {
      ...root,
      agenda_title: "v2 Mutable Working Draft Title",
      description: "<p>MUTABLE V2 WORKING DRAFT DESCRIPTION — MUST NEVER LEAK</p>",
      proposed_decision: "MUTABLE V2 PROPOSED DECISION",
      financial_impact: "BDT 9999M MUTABLE",
      approval_status: "Draft",
      agenda_studio: createDefaultStudioMetadata({
        business_version: 2,
        approved_version: 1,
        snapshots: [validSnap],
      }),
    } as unknown as AgendaSubmission;

    const projectedFromFrozen = resolveMeetingProjectedAgendaRoot(reopenedV2WithDirtyDescription, [
      reopenedV2WithDirtyDescription,
      child,
    ]);
    expect(projectedFromFrozen.agenda_title).toBe("v1 Frozen Treasury Framework");
    expect(projectedFromFrozen.description).toBe("<p>Frozen v1 root description.</p>");
    expect(projectedFromFrozen.description).not.toContain("MUTABLE V2");
    expect(projectedFromFrozen.proposed_decision).toBe("Approve v1 treasury framework.");
    expect(projectedFromFrozen.financial_impact).toBe("BDT 250M");

    // ── Probe 5 (Previously FAIL): Absent or corrupt approved snapshot must NOT fall back to mutable root ──
    const studioRootWithAbsentSnapshot: AgendaSubmission = {
      ...root,
      agenda_title: "UNAPPROVED WORKING DRAFT TITLE",
      description: "<p>UNAPPROVED WORKING DRAFT BODY</p>",
      estimated_duration: "45",
      approval_status: "Draft",
      agenda_studio: createDefaultStudioMetadata({
        business_version: 1,
        approved_version: 1,
        snapshots: [], // absent snapshot!
      }),
    } as unknown as AgendaSubmission;

    const projectedWhenAbsent = resolveMeetingProjectedAgendaRoot(studioRootWithAbsentSnapshot, [
      studioRootWithAbsentSnapshot,
      child,
    ]);
    expect(projectedWhenAbsent.agenda_title).toBe("");
    expect(projectedWhenAbsent.description).toBe("");
    expect(
      meetingAgendaOutline(studioRootWithAbsentSnapshot, [studioRootWithAbsentSnapshot, child]),
    ).toEqual([]);
    expect(
      meetingAgendaDuration(studioRootWithAbsentSnapshot, [studioRootWithAbsentSnapshot, child]),
    ).toBe(0);

    // ── Probe 6 (Previously FAIL): Exact historical read (C11) must fail when content_sha256 is missing ──
    const snapWithoutContentHash = makeSnapshot(root, [child], 1, "Approved", {
      content_sha256: undefined,
    });
    const hashlessC11Rpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn(),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn(async (_op, req) => ({
        ok: true,
        request_id: req.request_id,
        root_id: root.id,
        version_no: 1,
        tenant_id: "TENANT-R15",
        data: {
          read_only: true,
          snapshot: snapWithoutContentHash,
        },
      })),
    };
    const hashlessC11Res = await fetchExactHistoricalVersionSnapshot({
      rpcClient: hashlessC11Rpc,
      capabilities: makeFullCaps(),
      rootId: root.id,
      versionNo: 1,
      tenantId: "TENANT-R15",
    });
    expect(hashlessC11Res.ok).toBe(false);

    // ── Probes 7–14 (Preserved PASS probes) ──
    // 7. Impossible calendar date
    expect(
      validateHistoricalSnapshotIntegrity(
        { ...validSnap, frozen_at: "2026-02-30T00:00:00Z" },
        1,
        root.id,
      ).valid,
    ).toBe(false);
    // 8. Missing parent_agenda_id on child item
    expect(
      validateHistoricalSnapshotIntegrity(
        {
          ...validSnap,
          items: [{ ...child, parent_agenda_id: "" } as unknown as Record<string, unknown>],
        },
        1,
        root.id,
      ).valid,
    ).toBe(false);
    // 9. Missing tenant attribution when expectedTenantId is required
    expect(
      validateHistoricalSnapshotIntegrity(
        {
          ...validSnap,
          tenant_id: undefined,
          root: { ...root, tenant_id: undefined } as unknown as Record<string, unknown>,
        } as AgendaVersionSnapshot,
        1,
        root.id,
        { expectedTenantId: "TENANT-R15" },
      ).valid,
    ).toBe(false);
    // 10. Non-hex content_sha256
    expect(
      validateHistoricalSnapshotIntegrity(
        { ...validSnap, content_sha256: "z".repeat(64) } as AgendaVersionSnapshot,
        1,
        root.id,
        { requireHash: true },
      ).valid,
    ).toBe(false);
    // 11. Unpinned library attachment link
    expect(
      validateHistoricalSnapshotIntegrity(
        {
          ...validSnap,
          attachment_links: [
            { id: "L1", agenda_id: root.id, document_id: "DOC-1", document_version_id: "", display_order: 1 },
          ],
        },
        1,
        root.id,
      ).valid,
    ).toBe(false);
    // 12. selectBindableApprovedAgendaVersion never substitutes mutable template_confirmed_sha256
    const rootWithMutableHashOnly: AgendaSubmission = {
      ...root,
      agenda_studio: createDefaultStudioMetadata({
        business_version: 2,
        approved_version: 1,
        template_confirmed: true,
        template_confirmed_sha256: SHA_V2,
        snapshots: [snapWithoutContentHash],
      }),
    } as unknown as AgendaSubmission;
    expect(selectBindableApprovedAgendaVersion(rootWithMutableHashOnly).eligible).toBe(false);
    // 13 & 14. Valid C11 read with read_only: true & 64-hex content_sha256 succeeds
    const validC11Rpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn(),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn(async (_op, req) => ({
        ok: true,
        request_id: req.request_id,
        root_id: root.id,
        version_no: 1,
        tenant_id: "TENANT-R15",
        data: {
          read_only: true,
          snapshot: validSnap,
        },
      })),
    };
    const validC11Res = await fetchExactHistoricalVersionSnapshot({
      rpcClient: validC11Rpc,
      capabilities: makeFullCaps(),
      rootId: root.id,
      versionNo: 1,
      tenantId: "TENANT-R15",
    });
    expect(validC11Res.ok).toBe(true);
  });

  it("J01–J05 C07 & C16 Verifiers: C07 rejects send_submit ACK lacking snapshot content_sha256 or mutating frozen description, and C16 rejects promotion when fresh readback lacks sourceAfter/promotedAfter lineage", async () => {
    const root = makeRoot({
      approval_status: "Draft",
      business_version: 1,
    });
    const child = makeChild(root.id, {
      approval_status: "Draft",
    });
    const studioMeta: AgendaStudioMetadata = createDefaultStudioMetadata({
      business_version: 1,
      round_version: 1,
      template_key: "classic_board",
      template_revision: 1,
      template_confirmed: true,
      template_confirmed_sha256: SHA_V1,
      recipients_to: [
        { user_id: "USR-CHK-1", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" },
      ],
      recipients_cc: [],
      subject: "FY27 Treasury Framework",
      message: "Please review and approve.",
    });
    let serverRoot: AgendaSubmission = {
      ...root,
      agenda_studio: studioMeta,
    } as unknown as AgendaSubmission;

    let rev = 5;
    let tamperMode: "missing_sha" | "tampered_description" = "missing_sha";

    const c07Rpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn(async () => makeFullCaps()),
      lookupOperationResult: vi.fn(async () => ({
        ok: false as const,
        code: "UNKNOWN_COMMIT",
        message: "Not found",
        retryable: false,
      })),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn(async (op, req) => {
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
              items: [serverRoot, child],
              revisions: { [serverRoot.id]: String(rev), [child.id]: String(rev) },
              links: [],
            },
          };
        }
        if (op === "send_submit") {
          rev += 1;
          const submittedSha = String(
            (req.args as { content_sha256?: string })?.content_sha256 ?? SHA_V1,
          );
          const badSnap = makeSnapshot(
            tamperMode === "tampered_description"
              ? { ...serverRoot, description: "<p>Tampered server description</p>" }
              : serverRoot,
            [child],
            1,
            "Pending Approval",
            {
              subject: "FY27 Treasury Framework",
              message: "Please review and approve.",
              recipients_to: [
                { user_id: "USR-CHK-1", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" },
              ],
              recipients_cc: [],
              attachment_links: [],
              content_sha256: tamperMode === "missing_sha" ? undefined : submittedSha,
            },
          );
          serverRoot = {
            ...serverRoot,
            approval_status: "Pending Approval",
            agenda_studio: createDefaultStudioMetadata({
              ...studioMeta,
              snapshots: [badSnap],
            }),
          } as unknown as AgendaSubmission;
          return {
            ok: true as const,
            request_id: req.request_id,
            operation: op,
            root_id: serverRoot.id,
            version_no: 1,
            revision: String(rev),
            status: "committed",
            data: { committed: true, approval_status: "Pending Approval", version_no: 1, round_version: 1 },
          };
        }
        return { ok: false as const, code: "UNAVAILABLE", message: "Unexpected", retryable: false };
      }),
    };

    const { result } = renderHook(() =>
      useAgendaStudioController({
        registry: { items: [serverRoot, child], refresh: async () => {} } as never,
        linkReg: { items: [], refresh: async () => {} } as never,
        docReg: { items: [], refresh: async () => {} } as never,
        versionReg: { items: [], refresh: async () => {} } as never,
        activeUsers: [
          {
            id: "USR-CHK-1",
            name: "Tariq Approver",
            email: "tariq@convay.test",
            designation: "Board Chair",
            role: "Checker",
            account_status: "active",
            tenant_id: "TENANT-R15",
          } as never,
        ],
        governanceBodies: [],
        currentUser: {
          id: "USR-MAKER",
          name: "Farhan Maker",
          designation: "Company Secretary",
        },
        access: {
          loaded: true,
          error: null,
          is_super_admin: true,
          effective_permissions: ["agd_create", "agd_edit", "agd_submit", "agd_approve"],
        } as never,
        locale: "en",
        requireAgendaRevision: () => rev,
        requireAgendaRevisionDecimal: () => String(rev),
        hasPermission: () => true,
        studioRpcClientOverride: c07Rpc,
      }),
    );

    await waitFor(() => expect(result.current.backendCapabilities.probed).toBe(true));

    act(() => {
      result.current.openBuilder(serverRoot.id);
    });
    await waitFor(() => expect(result.current.activeRoot?.id).toBe(serverRoot.id));

    // 1. Missing content_sha256 on snapshot MUST fail C07 verification
    await act(async () => {
      await result.current.handleSendForApproval();
    });
    expect(result.current.actionError).toBeTruthy();

    // 2. Tampered description on frozen snapshot root MUST fail C07 verification
    tamperMode = "tampered_description";
    serverRoot = { ...root, agenda_studio: studioMeta } as unknown as AgendaSubmission;
    await act(async () => {
      await result.current.handleSendForApproval();
    });
    expect(result.current.actionError).toBeTruthy();

    // 3. C16 promoteTemporaryAgendaToStudio rejects ACK lacking explicit data.source_revision even if envelope.revision is present
    const tempItem: TemporaryAgendaWithProvenance = {
      id: "TEMP-R15-1",
      agenda_title: "Urgent FX Line",
      meeting_id: "MTG-R15-1",
      source_meeting_id: "MTG-R15-1",
      is_temporary: true,
      approval_status: "Draft",
    } as TemporaryAgendaWithProvenance;

    const missingSourceRevRpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn(),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn(async (_op, req) => ({
        ok: true,
        request_id: req.request_id,
        revision: "9", // top-level revision present, but data.source_revision omitted!
        data: {
          promoted_agenda_id: "AGD-PROMOTED-R15",
          source_temp_agenda_id: "TEMP-R15-1",
          source_meeting_id: "MTG-R15-1",
          approval_status: "Draft",
        },
      })),
    };
    const badPromoRes = await promoteTemporaryAgendaToStudio({
      rpcClient: missingSourceRevRpc,
      capabilities: makeFullCaps(),
      tempAgenda: tempItem,
      allAgendas: [tempItem],
      expectedRevision: "1",
    });
    expect(badPromoRes.ok).toBe(false);
  });

  it("J06 / S2 End-to-End Pin Invariant: meeting bound to v1 STILL resolves v1 title, description, outline, duration, and document version even AFTER v2 is drafted AND subsequently approved", () => {
    const v1Root = makeRoot({
      id: "AGD-PIN-V1V2",
      agenda_id: "AGD-PIN-V1V2",
      agenda_title: "v1 Approved Treasury Policy",
      description: "<p>Frozen v1 description for Board Pack.</p>",
      estimated_duration: "20",
      approval_status: "Approved",
    });
    const v1Child = makeChild(v1Root.id, {
      id: "AGD-PIN-V1V2-C1",
      agenda_id: "AGD-PIN-V1V2-C1",
      agenda_title: "v1 Approved Child Item",
      description: "<p>Frozen v1 child description.</p>",
      estimated_duration: "10",
      approval_status: "Approved",
    });
    const snapV1 = makeSnapshot(v1Root, [v1Child], 1, "Approved", {
      content_sha256: SHA_V1,
      attachment_links: [
        {
          id: "LNK-V1",
          agenda_id: v1Root.id,
          document_id: "DOC-POLICY",
          document_version_id: "VER-1",
          display_order: 1,
          origin: "library",
        },
      ],
    });

    // Now v2 is created AND subsequently approved with different title, description, duration, child, and document version VER-2!
    const v2Root = makeRoot({
      id: "AGD-PIN-V1V2",
      agenda_id: "AGD-PIN-V1V2",
      agenda_title: "v2 Approved Treasury Policy (Superseding Edition)",
      description: "<p>Frozen v2 description for later meetings.</p>",
      estimated_duration: "50",
      approval_status: "Approved",
    });
    const v2Child = makeChild(v2Root.id, {
      id: "AGD-PIN-V1V2-C2",
      agenda_id: "AGD-PIN-V1V2-C2",
      agenda_title: "v2 Approved Second Child",
      description: "<p>Frozen v2 child description.</p>",
      estimated_duration: "40",
      approval_status: "Approved",
    });
    const snapV2 = makeSnapshot(v2Root, [v2Child], 2, "Approved", {
      content_sha256: SHA_V2,
      attachment_links: [
        {
          id: "LNK-V2",
          agenda_id: v2Root.id,
          document_id: "DOC-POLICY",
          document_version_id: "VER-2",
          display_order: 1,
          origin: "library",
        },
      ],
    });

    const liveRootAtApprovedV2: AgendaSubmission = {
      ...v2Root,
      business_version: 2,
      approved_version: 2,
      agenda_studio: createDefaultStudioMetadata({
        business_version: 2,
        approved_version: 2,
        round_version: 2,
        snapshots: [snapV1, snapV2],
      }),
    } as unknown as AgendaSubmission;

    const allAgendas = [liveRootAtApprovedV2, v2Child];
    const v1PinEntry = [
      {
        agenda_id: "AGD-PIN-V1V2",
        display_order: 1,
        approved_version_no: 1,
        approved_content_sha256: SHA_V1,
      },
    ];

    // 1. Meeting pinned to v1 validates with zero errors even though live root is now at approved_version=2
    expect(validateOptionalMeetingAgendas(v1PinEntry, allAgendas)).toEqual([]);

    // 2. Projection with v1 pinOptions resolves v1 title, v1 description, v1 child outline, and v1 duration (30m, NOT 90m)
    const v1PinOpts = { pinnedVersionNo: 1, pinnedContentSha256: SHA_V1 };
    const projectedV1Root = resolveMeetingProjectedAgendaRoot(
      liveRootAtApprovedV2,
      allAgendas,
      v1PinOpts,
    );
    expect(projectedV1Root.agenda_title).toBe("v1 Approved Treasury Policy");
    expect(projectedV1Root.description).toBe("<p>Frozen v1 description for Board Pack.</p>");

    const projectedV1Outline = meetingAgendaOutline(liveRootAtApprovedV2, allAgendas, v1PinOpts);
    expect(projectedV1Outline).toHaveLength(1);
    expect(projectedV1Outline[0].item.agenda_title).toBe("v1 Approved Child Item");
    expect(projectedV1Outline[0].item.description).toBe("<p>Frozen v1 child description.</p>");
    expect(meetingAgendaDuration(liveRootAtApprovedV2, allAgendas, v1PinOpts)).toBe(30);

    // 3. buildMeetingDocumentPlan for the v1-bound meeting resolves v1 titles and VER-1 (1.0), NOT VER-2 (2.0)
    const documents: BoardDocument[] = [
      {
        id: "DOC-POLICY",
        doc_id: "DOC-POLICY",
        doc_name: "Treasury Policy Paper",
        related_agenda: "",
        version: "2.0",
        current_version_id: "VER-2",
        confidentiality: "Confidential",
      } as BoardDocument,
    ];
    const versions: DocumentVersion[] = [
      {
        id: "VER-1",
        version_id: "VER-1",
        document_id: "DOC-POLICY",
        version_number: "1.0",
      } as DocumentVersion,
      {
        id: "VER-2",
        version_id: "VER-2",
        document_id: "DOC-POLICY",
        version_number: "2.0",
      } as DocumentVersion,
    ];

    const v1Plan = buildMeetingDocumentPlan(
      v1PinEntry,
      [],
      allAgendas,
      [],
      documents,
      versions,
    );
    expect(v1Plan.errors).toEqual([]);
    expect(v1Plan.agendas).toEqual([
      { id: "AGD-PIN-V1V2", title: "v1 Approved Treasury Policy", depth: 0 },
      { id: "AGD-PIN-V1V2-C1", title: "v1 Approved Child Item", depth: 1 },
    ]);
    expect(v1Plan.documents.map((d) => [d.document_id, d.version, d.document_version_id])).toEqual([
      ["DOC-POLICY", "1.0", "VER-1"],
    ]);

    // 4. Mismatched pin (version 1 with SHA_V2) is rejected by both validateOptionalMeetingAgendas and buildMeetingDocumentPlan
    const mismatchedPinEntry = [
      {
        agenda_id: "AGD-PIN-V1V2",
        display_order: 1,
        approved_version_no: 1,
        approved_content_sha256: SHA_V2,
      },
    ];
    expect(validateOptionalMeetingAgendas(mismatchedPinEntry, allAgendas).length).toBeGreaterThan(0);
    expect(
      buildMeetingDocumentPlan(mismatchedPinEntry, [], allAgendas, [], documents, versions).errors.length,
    ).toBeGreaterThan(0);

    // 5. readDocumentReadiness pins Studio meeting links to frozen v1 snapshot attachments (never live v2 agendaDocs or unpinned Studio links)
    const readinessDocs = [
      {
        id: "DOC-POLICY",
        doc_id: "DOC-POLICY",
        doc_name: "Treasury Policy Paper",
        version: "2.0",
        related_meeting: "",
        related_agenda: "",
        current_version_id: "VER-2",
        original_file_ref: "storage/v2",
      },
      {
        id: "DOC-DRAFT-LEAK",
        doc_id: "DOC-DRAFT-LEAK",
        doc_name: "Unapproved Working Draft Attachment",
        version: "1.0",
        related_meeting: "",
        related_agenda: "AGD-PIN-V1V2",
        original_file_ref: "storage/draft",
      },
    ];
    const readinessVersions = [
      { id: "VER-1", version_id: "VER-1", document_id: "DOC-POLICY", version_number: "1.0", content_ref: "storage/v1" },
      { id: "VER-2", version_id: "VER-2", document_id: "DOC-POLICY", version_number: "2.0", content_ref: "storage/v2" },
    ];
    const liveMutatedAgendaDocs = [
      { id: "LIVE-L1", agenda_id: "AGD-PIN-V1V2", document_id: "DOC-DRAFT-LEAK" },
    ];
    const pinnedReadiness = readDocumentReadiness(
      "MTG-V1",
      allAgendas,
      [{ meeting_id: "MTG-V1", agenda_id: "AGD-PIN-V1V2", approved_version_no: 1, approved_content_sha256: SHA_V1 }],
      [],
      liveMutatedAgendaDocs,
      readinessDocs,
      readinessVersions,
    );
    expect(pinnedReadiness.map((r) => [r.documentId, r.version, r.status])).toEqual([
      ["DOC-POLICY", "1.0", "reference_present"],
    ]);
    const unpinnedReadiness = readDocumentReadiness(
      "MTG-UNPINNED",
      allAgendas,
      [{ meeting_id: "MTG-UNPINNED", agenda_id: "AGD-PIN-V1V2" }],
      [],
      liveMutatedAgendaDocs,
      readinessDocs,
      readinessVersions,
    );
    expect(unpinnedReadiness.some((r) => r.documentId === "DOC-DRAFT-LEAK")).toBe(false);
    expect(unpinnedReadiness).toHaveLength(1);
    expect(unpinnedReadiness[0]).toMatchObject({
      documentId: "AGD-PIN-V1V2",
      inSnapshot: false,
      status: "unavailable_document",
    });

    // 6. J02 AI expanded context scope fails closed when contextDisclosureConfirmed is omitted
    const omittedConsentErr = validateAgendaAiRequestLimits({
      requestId: "REQ-CONSENT-OMITTED",
      agendaId: "AGD-PIN-V1V2",
      versionNumber: 1,
      itemId: "AGD-PIN-V1V2",
      action: "summarize",
      message: "Summarize this agenda",
      contextScope: "full_agenda",
      provider: "gemini",
      model: "gemini-2.5-flash",
      itemContext: { title: "Policy", serial: "1" },
    });
    expect(omittedConsentErr).toMatch(/confirm expanded context disclosure/i);
  });
});
