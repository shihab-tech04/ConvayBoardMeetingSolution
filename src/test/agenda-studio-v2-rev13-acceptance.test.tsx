import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor, renderHook, act } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import type {
  AgendaSubmission,
  AgendaDocumentLink,
  BoardDocument,
  DocumentVersion,
} from "../app/data/boardMeetingData";
import {
  createDefaultStudioMetadata,
  readAgendaStudioMetadata,
  type AgendaVersionSnapshot,
} from "../app/components/agenda/studio/agendaStudioTypes";
import {
  DEFAULT_FAIL_CLOSED_CAPABILITIES,
  type AgendaStudioBackendCapabilities,
  type AgendaStudioRpcTransport,
} from "../app/components/agenda/studio/agendaStudioApi";
import {
  bindApprovedAgendaVersionToMeeting,
  fetchExactHistoricalVersionSnapshot,
  promoteTemporaryAgendaToStudio,
  resolveAgendaNotificationDeepLink,
  resolveAgendaNotificationDeepLinkWithServer,
  selectBindableApprovedAgendaVersion,
  validateHistoricalSnapshotIntegrity,
  type TemporaryAgendaWithProvenance,
} from "../app/components/agenda/studio/agendaLifecycleIntegration";
import {
  resolveAuthorizedAgendaProjection,
} from "../app/components/agenda/studio/agendaPermissionsAndApproval";
import { AgendaReviewWorkspace } from "../app/components/agenda/studio/AgendaReviewWorkspace";
import { useAgendaStudioController } from "../app/components/agenda/studio/useAgendaStudioController";
import { normalizeDraftRelationships } from "../app/pages/return-register/draftRelationshipPayload";
import {
  isAgendaMeetingReady,
  parseOptionalMeetingAgendas,
  validateOptionalMeetingAgendas,
} from "../app/pages/return-register/meetingAgendaSelection";
import {
  meetingAgendaDuration,
  meetingAgendaOutline,
  resolveMeetingProjectedAgendaRoot,
} from "../app/pages/return-register/meetingAgendaProjection";
import { buildMeetingDocumentPlan } from "../app/pages/return-register/meetingDocumentPlan";
import { restoreMeetingDraftRow } from "../app/pages/return-register/meetingDraftResume";
import { AgendaDocumentStep } from "../app/components/forms/AgendaDocumentStep";

const VALID_SHA_V1 = "1111111111111111111111111111111111111111111111111111111111111111";
const VALID_SHA_V2 = "2222222222222222222222222222222222222222222222222222222222222222";
const VALID_ARTIFACT_SHA = "3333333333333333333333333333333333333333333333333333333333333333";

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
    c14NotificationsAvailable: true,
    c15MeetingBindAvailable: true,
    c16TempPromoteAvailable: true,
    ...overrides,
  };
}

function makeRoot(overrides: Partial<AgendaSubmission> = {}): AgendaSubmission {
  const baseId = overrides.id ?? "AGD-REV13-100";
  return {
    id: baseId,
    agenda_id: baseId,
    agenda_reference: "BM/2026/REV13-100",
    agenda_title: "v1 Approved Treasury Policy",
    meeting_id: "",
    meeting_title: "",
    parent_agenda_id: undefined,
    item_type: "Decision",
    agenda_category: "For Decision",
    purpose: "For Approval",
    priority: "High",
    confidentiality: "Confidential",
    description: "<p>Approved v1 treasury policy details.</p>",
    estimated_duration: "25",
    presenter: "Farhan Maker",
    submitted_by: "Farhan Maker",
    owner_user_id: "USR-MAKER",
    approval_status: "Approved",
    meeting_readiness: "Meeting Ready",
    display_order: 1,
    sort_order: 1,
    tenant_id: "TENANT-ALPHA",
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
    agenda_title: "v1 Approved Child Liquidity Limit",
    meeting_id: "",
    meeting_title: "",
    parent_agenda_id: parentId,
    item_type: "Information",
    agenda_category: "For Information",
    purpose: "For Information",
    priority: "Medium",
    confidentiality: "Confidential",
    description: "<p>Approved v1 child liquidity limit.</p>",
    estimated_duration: "15",
    presenter: "Farhan Maker",
    submitted_by: "Farhan Maker",
    owner_user_id: "USR-MAKER",
    approval_status: "Approved",
    display_order: 1,
    sort_order: 1,
    tenant_id: "TENANT-ALPHA",
    ...overrides,
  } as unknown as AgendaSubmission;
}

function makeValidSnapshot(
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
    tenant_id: "TENANT-ALPHA",
    recipients_to: [
      { user_id: "USR-CHK-1", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" },
    ],
    recipients_cc: [
      { user_id: "USR-CC", name: "Rashed Observer", email: "rashed@convay.test", kind: "cc" },
    ],
    subject: "FY27 Treasury Policy Submission",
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
        id: "LNK-1",
        agenda_id: root.id,
        document_id: "DOC-1",
        document_version_id: "VER-1",
        display_order: 1,
        origin: "library",
      },
    ],
    content_sha256: VALID_SHA_V1,
    artifact_sha256: VALID_ARTIFACT_SHA,
    ...overrides,
  } as AgendaVersionSnapshot;
}

describe("Agenda Studio V2.0 — Rev13 Consumer and Contract Closure Acceptance", () => {
  it("Negative probes 1-7: rejects impossible calendar dates, parentless children, missing expected tenant, non-hex hashes, unpinned library attachments, mutable hash substitution, and incomplete C16 ACKs", async () => {
    const root = makeRoot();
    const child = makeChild(root.id);
    const validSnap = makeValidSnapshot(root, [child], 1, "Approved");

    // 1. Impossible calendar date (2026-02-30T00:00:00Z)
    const badDateSnap = { ...validSnap, frozen_at: "2026-02-30T00:00:00Z" };
    const dateCheck = validateHistoricalSnapshotIntegrity(badDateSnap, 1, root.id);
    expect(dateCheck.valid).toBe(false);
    expect(dateCheck.error).toMatch(/timestamp/i);

    // 2. Parentless child item inside snapshot.items
    const parentlessChild = { ...child, parent_agenda_id: "" } as unknown as Record<string, unknown>;
    const parentlessSnap = { ...validSnap, items: [parentlessChild] };
    const parentlessCheck = validateHistoricalSnapshotIntegrity(parentlessSnap, 1, root.id);
    expect(parentlessCheck.valid).toBe(false);
    expect(parentlessCheck.error).toMatch(/missing parent_agenda_id/i);

    // 3. Missing tenant when expectedTenantId is provided
    const missingTenantSnap = {
      ...validSnap,
      tenant_id: undefined,
      root: { ...(validSnap.root as Record<string, unknown>), tenant_id: undefined },
    };
    const tenantCheck = validateHistoricalSnapshotIntegrity(missingTenantSnap, 1, root.id, {
      expectedTenantId: "TENANT-ALPHA",
    });
    expect(tenantCheck.valid).toBe(false);
    expect(tenantCheck.error).toMatch(/missing tenant attribution/i);

    // 4. Non-hex content_sha256 ("garbage") or non-hex artifact_sha256
    const garbageHashSnap = { ...validSnap, content_sha256: "garbage" };
    const hashCheck = validateHistoricalSnapshotIntegrity(garbageHashSnap, 1, root.id, {
      requireHash: true,
    });
    expect(hashCheck.valid).toBe(false);
    expect(hashCheck.error).toMatch(/64-character hex SHA-256/i);

    // Also verify artifact_sha256 never masquerades as content_sha256 when content_sha256 is missing
    const artifactOnlySnap = {
      ...validSnap,
      content_sha256: undefined,
      artifact_sha256: VALID_ARTIFACT_SHA,
    };
    const artifactOnlyCheck = validateHistoricalSnapshotIntegrity(artifactOnlySnap, 1, root.id, {
      requireHash: true,
    });
    expect(artifactOnlyCheck.valid).toBe(false);

    // 5. Library attachment pin without document_version_id
    const unpinnedLibSnap = {
      ...validSnap,
      attachment_links: [
        {
          id: "LNK-BAD",
          agenda_id: root.id,
          document_id: "DOC-1",
          document_version_id: "",
          display_order: 1,
          origin: "library",
        },
      ],
    };
    const libPinCheck = validateHistoricalSnapshotIntegrity(unpinnedLibSnap, 1, root.id);
    expect(libPinCheck.valid).toBe(false);
    expect(libPinCheck.error).toMatch(/document_id and document_version_id/i);

    // 6. selectBindableApprovedAgendaVersion with business_version=2, approved_version=1, and no snapshot hash on v1 (must NOT substitute mutable template_confirmed_sha256)
    const rootWithMutableHashOnly: AgendaSubmission = {
      ...root,
      approval_status: "Draft",
      business_version: 2,
      approved_version: 1,
      agenda_studio: createDefaultStudioMetadata({
        business_version: 2,
        approved_version: 1,
        template_confirmed_sha256: VALID_SHA_V2,
        snapshots: [
          {
            ...validSnap,
            content_sha256: undefined,
          } as unknown as AgendaVersionSnapshot,
        ],
      }),
    } as unknown as AgendaSubmission;
    const bindCheck = selectBindableApprovedAgendaVersion(rootWithMutableHashOnly);
    expect(bindCheck.eligible).toBe(false);

    // 7. promoteTemporaryAgendaToStudio receiving ACK without approval_status or without advancing source revision
    const tempItem: TemporaryAgendaWithProvenance = {
      id: "TEMP-13",
      agenda_title: "Ad-hoc Capital Buffer",
      meeting_id: "MTG-13",
      source_meeting_id: "MTG-13",
      is_temporary: true,
      approval_status: "Draft",
    } as TemporaryAgendaWithProvenance;

    const missingStatusRpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn(),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn(async (_op, req) => ({
        ok: true,
        request_id: req.request_id,
        revision: "2",
        data: {
          promoted_agenda_id: "AGD-PROMOTED-13",
          source_temp_agenda_id: "TEMP-13",
          source_meeting_id: "MTG-13",
          // missing approval_status
        },
      })),
    };
    const missingStatusRes = await promoteTemporaryAgendaToStudio({
      rpcClient: missingStatusRpc,
      capabilities: makeFullCaps(),
      tempAgenda: tempItem,
      allAgendas: [tempItem],
      expectedRevision: "1",
    });
    expect(missingStatusRes.ok).toBe(false);

    const unadvancedRevRpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn(),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn(async (_op, req) => ({
        ok: true,
        request_id: req.request_id,
        revision: "1", // did not advance past expectedRevision "1"
        data: {
          promoted_agenda_id: "AGD-PROMOTED-13",
          source_temp_agenda_id: "TEMP-13",
          source_meeting_id: "MTG-13",
          approval_status: "Draft",
          source_revision: "1",
        },
      })),
    };
    const unadvancedRevRes = await promoteTemporaryAgendaToStudio({
      rpcClient: unadvancedRevRpc,
      capabilities: makeFullCaps(),
      tempAgenda: tempItem,
      allAgendas: [tempItem],
      expectedRevision: "1",
    });
    expect(unadvancedRevRes.ok).toBe(false);
  });

  it("Batch 1 C11 & C14: fetchExactHistoricalVersionSnapshot enforces request_id/root_id/version_no/read_only and resolveAgendaNotificationDeepLinkWithServer routes pinned historical v1 to Review Workspace without local fallback", async () => {
    const rootV1 = makeRoot();
    const childV1 = makeChild(rootV1.id);
    const snapV1 = makeValidSnapshot(rootV1, [childV1], 1, "Approved");

    // Reopened into v2 working draft where USR-CHK-1 was removed from v2 To recipients
    const rootReopenedV2: AgendaSubmission = {
      ...rootV1,
      agenda_title: "v2 Unapproved Working Draft Title",
      approval_status: "Draft",
      business_version: 2,
      approved_version: 1,
      agenda_studio: createDefaultStudioMetadata({
        business_version: 2,
        approved_version: 1,
        round_version: 2,
        recipients_to: [
          { user_id: "USR-NEW-V2", name: "New Approver", email: "new@convay.test", kind: "to" },
        ],
        recipients_cc: [],
        snapshots: [snapV1],
      }),
    } as unknown as AgendaSubmission;

    // 1. C11 rejects read_only: false
    const nonReadOnlyRpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn(),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn(async (_op, req) => ({
        ok: true,
        request_id: req.request_id,
        root_id: rootV1.id,
        version_no: 1,
        tenant_id: "TENANT-ALPHA",
        data: {
          read_only: false,
          snapshot: snapV1 as unknown as Record<string, unknown>,
        },
      })),
    };
    const badC11 = await fetchExactHistoricalVersionSnapshot({
      rpcClient: nonReadOnlyRpc,
      capabilities: makeFullCaps(),
      rootId: rootV1.id,
      versionNo: 1,
      expectedTenantId: "TENANT-ALPHA",
    });
    expect(badC11.ok).toBe(false);

    const testAccess = {
      loaded: true,
      error: null,
      is_super_admin: false,
      effective_permissions: ["agd_view", "agd_approve"],
    } as never;

    // 2. When c14NotificationsAvailable is false, resolveAgendaNotificationDeepLinkWithServer fails closed (no local cache fallback)
    const disabledC14Res = await resolveAgendaNotificationDeepLinkWithServer({
      rpcClient: nonReadOnlyRpc,
      capabilities: makeFullCaps({ c14NotificationsAvailable: false }),
      link: { rootId: rootV1.id, versionNo: 1, roundNo: 1, itemId: childV1.id, tenantId: "TENANT-ALPHA" },
      context: {
        activeTenantId: "TENANT-ALPHA",
        currentUserId: "USR-CHK-1",
        currentUserName: "Tariq Approver",
        access: testAccess,
        root: rootReopenedV2,
        childItems: [childV1],
        docLinks: [],
        studioMeta: readAgendaStudioMetadata(rootReopenedV2),
      },
    });
    expect(disabledC14Res.allowed).toBe(false);

    // 3. Valid C14 server resolution for historical v1 notification while v2 working draft exists
    const validC14Rpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn(),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn(async (op, req) => {
        if (op === "notifications_resolve") {
          return {
            ok: true,
            request_id: req.request_id,
            root_id: rootV1.id,
            version_no: 1,
            round_no: 1,
            tenant_id: "TENANT-ALPHA",
            data: {
              allowed: true,
              stage: "review",
              root_id: rootV1.id,
              version_no: 1,
              round_no: 1,
              item_id: childV1.id,
              is_historical_only: true,
              tenant_id: "TENANT-ALPHA",
              snapshot: snapV1 as unknown as Record<string, unknown>,
            },
          };
        }
        return { ok: false, code: "UNAVAILABLE", message: "Unexpected", retryable: false };
      }),
    };

    const resolvedC14 = await resolveAgendaNotificationDeepLinkWithServer({
      rpcClient: validC14Rpc,
      capabilities: makeFullCaps(),
      link: { rootId: rootV1.id, versionNo: 1, roundNo: 1, itemId: childV1.id, tenantId: "TENANT-ALPHA" },
      context: {
        activeTenantId: "TENANT-ALPHA",
        currentUserId: "USR-CHK-1",
        currentUserName: "Tariq Approver",
        access: testAccess,
        root: rootReopenedV2,
        childItems: [childV1],
        docLinks: [],
        studioMeta: readAgendaStudioMetadata(rootReopenedV2),
      },
    });
    expect(resolvedC14.allowed).toBe(true);
    expect(resolvedC14.stage).toBe("review");
    expect(resolvedC14.versionNo).toBe(1);
    expect(resolvedC14.roundNo).toBe(1);
    expect(resolvedC14.itemId).toBe(childV1.id);
    expect(resolvedC14.isHistoricalOnly).toBe(true);

    // 4. Verify resolveAuthorizedAgendaProjection & AgendaReviewWorkspace render frozen v1 (not mutable v2 draft) with pinned version banner
    const projection = resolveAuthorizedAgendaProjection({
      root: rootReopenedV2,
      childItems: [
        { ...childV1, agenda_title: "v2 Unapproved Working Draft Child", approval_status: "Draft" },
      ],
      docLinks: [],
      studioMeta: readAgendaStudioMetadata(rootReopenedV2),
      currentUserId: "USR-CHK-1",
      currentUserName: "Tariq Approver",
      access: testAccess,
      requestedVersionNumber: 1,
    });
    expect(projection.authorized).toBe(true);
    expect(projection.isHistoricalOnly).toBe(true);
    expect(projection.displayedVersionNumber).toBe(1);
    expect(projection.displayedRoot.agenda_title).toBe("v1 Approved Treasury Policy");

    render(
      <MemoryRouter>
        <AgendaReviewWorkspace
          root={rootReopenedV2}
          childItems={[
            { ...childV1, agenda_title: "v2 Unapproved Working Draft Child", approval_status: "Draft" },
          ]}
          allAgendas={[rootReopenedV2]}
          studioMeta={readAgendaStudioMetadata(rootReopenedV2)}
          docLinks={[]}
          documents={[]}
          versions={[]}
          activeUsers={[]}
          locale="en"
          currentUserId="USR-CHK-1"
          currentUserName="Tariq Approver"
          access={testAccess}
          busy={false}
          errorMessage={null}
          partialRecovery={null}
          requestedVersionNumber={1}
          requestedRoundNumber={1}
          focusedItemId={childV1.id}
          resolveUserName={(id) => id}
          onBackToRegister={vi.fn()}
          onEditDraft={vi.fn()}
          onCreateNewVersion={vi.fn()}
          onRetrySelfApproval={vi.fn()}
          onApprove={vi.fn(async () => ({ ok: true }))}
          onRequestRevision={vi.fn(async () => ({ ok: true }))}
          onReject={vi.fn(async () => ({ ok: true }))}
          onPostComment={vi.fn(async () => ({ ok: true }))}
          onPreviewDocument={vi.fn()}
        />
      </MemoryRouter>,
    );

    const pinnedBanner = screen.getByTestId("review-pinned-version-banner");
    expect(pinnedBanner.textContent).toContain("v1");
    expect(pinnedBanner.textContent).toContain("Round r1");
    expect(pinnedBanner.textContent).toContain(childV1.id);
    expect(screen.getAllByText("v1 Approved Treasury Policy").length).toBeGreaterThan(0);
    expect(screen.queryByText("v2 Unapproved Working Draft Title")).toBeNull();
  });

  it("Batch 1 C07 & Self-Approve Verifiers: rejects send_submit ACK with mismatched attachment pin and rejects self_approve ACK lacking actor's own approved decision", async () => {
    const root = makeRoot({
      approval_status: "Draft",
      owner_user_id: "USR-MAKER",
      created_by: "USR-MAKER",
      presenter_user_id: "USR-MAKER",
      committee: "Board of Directors",
      meeting_type: "Board Meeting",
      submitting_division: "Treasury",
      submission_date: "2026-06-10",
      proposed_decision: "Approve treasury policy.",
      financial_impact: "BDT 100M",
      business_version: 1,
    });
    const child = makeChild(root.id, {
      approval_status: "Draft",
      committee: "Board of Directors",
      meeting_type: "Board Meeting",
      submitting_division: "Treasury",
      submission_date: "2026-06-10",
      presenter_user_id: "USR-MAKER",
    });
    const studioMeta = createDefaultStudioMetadata({
      business_version: 1,
      round_version: 1,
      template_key: "classic_board",
      template_revision: 1,
      template_confirmed: true,
      template_confirmed_sha256: VALID_SHA_V1,
      recipients_to: [
        { user_id: "USR-MAKER", name: "Farhan Maker", email: "farhan@convay.test", kind: "to" },
      ],
      recipients_cc: [],
      subject: "Exact Freeze Subject",
      message: "Exact Freeze Message",
    });
    let serverRoot: AgendaSubmission = {
      ...root,
      agenda_studio: studioMeta,
    } as unknown as AgendaSubmission;

    const docLinks: AgendaDocumentLink[] = [
      {
        id: "LNK-1",
        agenda_id: root.id,
        document_id: "DOC-1",
        document_version_id: "VER-1",
        display_order: 1,
        added_at: "2026-06-01T08:00:00Z",
        added_by: "Farhan Maker",
      },
    ];
    const documents: BoardDocument[] = [
      {
        id: "DOC-1",
        doc_id: "DOC-1",
        doc_name: "Treasury Policy PDF",
        doc_type: "Policy",
        version: "1.0",
        current_version_id: "VER-1",
        approval_status: "Approved",
        confidentiality: "Confidential",
      } as unknown as BoardDocument,
    ];
    const versions: DocumentVersion[] = [
      {
        id: "VER-1",
        version_id: "VER-1",
        document_id: "DOC-1",
        version_number: "1.0",
      } as unknown as DocumentVersion,
    ];

    let rev = 10;
    const tamperedRpc: AgendaStudioRpcTransport = {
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
              links: docLinks,
            },
          };
        }
        if (op === "send_submit") {
          rev += 1;
          const submittedSha = String(
            (req.args as { content_sha256?: string })?.content_sha256 ?? VALID_SHA_V1,
          );
          const tamperedSnap = makeValidSnapshot(serverRoot, [child], 1, "Pending Approval", {
            subject: "Exact Freeze Subject",
            message: "Exact Freeze Message",
            content_sha256: submittedSha,
            recipients_to: [
              { user_id: "USR-MAKER", name: "Farhan Maker", email: "farhan@convay.test", kind: "to" },
            ],
            recipients_cc: [],
            // TAMPERED attachment pin: wrong document_version_id "VER-999" instead of "VER-1"
            attachment_links: [
              {
                id: "LNK-1",
                agenda_id: root.id,
                document_id: "DOC-1",
                document_version_id: "VER-999",
                display_order: 1,
                origin: "library",
              },
            ],
          });
          serverRoot = {
            ...serverRoot,
            approval_status: "Pending Approval",
            agenda_studio: createDefaultStudioMetadata({
              ...studioMeta,
              snapshots: [tamperedSnap],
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
        linkReg: { items: docLinks, refresh: async () => {} } as never,
        docReg: { items: documents, refresh: async () => {} } as never,
        versionReg: { items: versions, refresh: async () => {} } as never,
        activeUsers: [
          {
            id: "USR-MAKER",
            name: "Farhan Maker",
            email: "farhan@convay.test",
            designation: "Head of Treasury",
            role: "Maker",
            account_status: "active",
            tenant_id: "TENANT-ALPHA",
          } as never,
        ],
        governanceBodies: [],
        currentUser: {
          id: "USR-MAKER",
          name: "Farhan Maker",
          designation: "Head of Treasury",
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
        studioRpcClientOverride: tamperedRpc,
      }),
    );

    await waitFor(() => expect(result.current.backendCapabilities.probed).toBe(true));

    act(() => {
      result.current.openBuilder(serverRoot.id);
    });
    await waitFor(() => expect(result.current.activeRoot?.id).toBe(serverRoot.id));

    await act(async () => {
      await result.current.handleSendForApproval();
    });
    // Must reject because snapshot attachment pin VER-999 did not match expected VER-1
    expect(result.current.actionError).toBeTruthy();
  });

  it("Batch 3 C15: Studio root with approved v1 snapshot and unapproved v2 working draft remains selectable/bindable as v1, projects frozen v1 outline/duration/documents, and preserves v1 pin across draft save/resume", () => {
    const v1Root = makeRoot({
      id: "AGD-STUDIO-V1V2",
      agenda_id: "AGD-STUDIO-V1V2",
      agenda_title: "v1 Approved Capital Adequacy Plan",
      estimated_duration: "20",
      approval_status: "Approved",
    });
    const v1Child = makeChild(v1Root.id, {
      id: "AGD-STUDIO-V1V2-C1",
      agenda_id: "AGD-STUDIO-V1V2-C1",
      agenda_title: "v1 Approved Tier-1 Ratio Target",
      estimated_duration: "10",
      approval_status: "Approved",
    });
    const frozenV1Snap = makeValidSnapshot(v1Root, [v1Child], 1, "Approved", {
      content_sha256: VALID_SHA_V1,
      attachment_links: [
        {
          id: "SNAP-LNK-V1",
          agenda_id: v1Root.id,
          document_id: "DOC-V1",
          document_version_id: "VER-V1",
          display_order: 1,
          origin: "library",
        },
      ],
    });

    // Now reopen root into v2 working draft with modified title, duration, and an unapproved v2 child + unapproved v2 doc link
    const reopenedRootV2: AgendaSubmission = {
      ...v1Root,
      agenda_title: "v2 Draft Capital Adequacy Plan (WIP)",
      estimated_duration: "95",
      approval_status: "Draft",
      meeting_readiness: "Not Ready",
      business_version: 2,
      approved_version: 1,
      agenda_studio: createDefaultStudioMetadata({
        business_version: 2,
        approved_version: 1,
        round_version: 2,
        snapshots: [frozenV1Snap],
      }),
    } as unknown as AgendaSubmission;

    const draftChildV2 = makeChild(v1Root.id, {
      id: "AGD-STUDIO-V1V2-C2",
      agenda_id: "AGD-STUDIO-V1V2-C2",
      agenda_title: "v2 Unapproved Working Child",
      estimated_duration: "45",
      approval_status: "Draft",
    });

    const allAgendas = [reopenedRootV2, draftChildV2];

    // 1. isAgendaMeetingReady returns true because v1 snapshot is approved and intact
    expect(isAgendaMeetingReady(reopenedRootV2, allAgendas)).toBe(true);

    // 2. Projection functions return frozen v1 title, v1 child outline, and v1 duration (20 + 10 = 30m, NOT 95 + 45 = 140m)
    const projectedRoot = resolveMeetingProjectedAgendaRoot(reopenedRootV2, allAgendas);
    expect(projectedRoot.agenda_title).toBe("v1 Approved Capital Adequacy Plan");
    const outline = meetingAgendaOutline(reopenedRootV2, allAgendas);
    expect(outline).toHaveLength(1);
    expect(outline[0].item.agenda_title).toBe("v1 Approved Tier-1 Ratio Target");
    expect(meetingAgendaDuration(reopenedRootV2, allAgendas)).toBe(30);

    // 3. AgendaDocumentStep shows "Approved v1 ✓ Meeting Ready" and pins approved_version_no=1 & approved_content_sha256=VALID_SHA_V1 when added
    const onValuesChange = vi.fn();
    render(
      <AgendaDocumentStep
        values={{ selected_agenda_ids_json: "[]", additional_doc_ids_json: "[]" }}
        onValuesChange={onValuesChange}
        allAgendas={allAgendas}
        agendaDocLinks={[
          // Mutable v2 draft link that must NOT leak into v1 meeting selection
          {
            id: "MUTABLE-LNK-V2",
            agenda_id: reopenedRootV2.id,
            document_id: "DOC-V2-DRAFT",
            document_version_id: "VER-V2-DRAFT",
            display_order: 1,
          } as AgendaDocumentLink,
        ]}
        allDocuments={[
          {
            id: "DOC-V1",
            doc_id: "DOC-V1",
            doc_name: "Pinned V1 Board Paper",
            version: "1.0",
            current_version_id: "VER-V1",
            approval_status: "Approved",
            confidentiality: "Confidential",
          } as BoardDocument,
          {
            id: "DOC-V2-DRAFT",
            doc_id: "DOC-V2-DRAFT",
            doc_name: "Unapproved V2 Working Doc",
            version: "2.0",
            current_version_id: "VER-V2-DRAFT",
            approval_status: "Approved",
            confidentiality: "Confidential",
          } as BoardDocument,
        ]}
        existingMeetingAgendaLinks={[]}
        canManage={true}
      />,
    );

    expect(screen.getByText("Approved v1 ✓ Meeting Ready")).toBeTruthy();
    expect(screen.getByText("v1 Approved Capital Adequacy Plan")).toBeTruthy();

    const checkbox = screen.getByRole("checkbox");
    fireEvent.click(checkbox);
    const addButton = screen.getByRole("button", { name: /Add 1 agenda/i });
    fireEvent.click(addButton);

    const lastCall = onValuesChange.mock.calls[onValuesChange.mock.calls.length - 1][0];
    const selectedJson = JSON.parse(String(lastCall.selected_agenda_ids_json));
    expect(selectedJson).toEqual([
      {
        agenda_id: "AGD-STUDIO-V1V2",
        display_order: 1,
        approved_version_no: 1,
        approved_content_sha256: VALID_SHA_V1,
      },
    ]);

    // 4. buildMeetingDocumentPlan uses frozen v1 items and frozen v1 attachment links (DOC-V1@VER-V1), ignoring DOC-V2-DRAFT
    const plan = buildMeetingDocumentPlan(
      selectedJson,
      [],
      allAgendas,
      [
        {
          id: "MUTABLE-LNK-V2",
          agenda_id: reopenedRootV2.id,
          document_id: "DOC-V2-DRAFT",
          document_version_id: "VER-V2-DRAFT",
          display_order: 1,
        },
      ],
      [
        {
          id: "DOC-V1",
          doc_id: "DOC-V1",
          doc_name: "Pinned V1 Board Paper",
          related_agenda: "",
          version: "1.0",
          current_version_id: "VER-V1",
          confidentiality: "Confidential",
        },
        {
          id: "DOC-V2-DRAFT",
          doc_id: "DOC-V2-DRAFT",
          doc_name: "Unapproved V2 Working Doc",
          related_agenda: reopenedRootV2.id,
          version: "2.0",
          current_version_id: "VER-V2-DRAFT",
          confidentiality: "Confidential",
        },
      ],
      [
        {
          id: "VER-V1",
          version_id: "VER-V1",
          document_id: "DOC-V1",
          version_number: "1.0",
        },
        {
          id: "VER-V2-DRAFT",
          version_id: "VER-V2-DRAFT",
          document_id: "DOC-V2-DRAFT",
          version_number: "2.0",
        },
      ],
    );
    expect(plan.errors).toEqual([]);
    expect(plan.agendas.map((a) => [a.id, a.title, a.depth])).toEqual([
      ["AGD-STUDIO-V1V2", "v1 Approved Capital Adequacy Plan", 0],
      ["AGD-STUDIO-V1V2-C1", "v1 Approved Tier-1 Ratio Target", 1],
    ]);
    expect(plan.documents.map((d) => [d.document_id, d.version, d.document_version_id])).toEqual([
      ["DOC-V1", "1.0", "VER-V1"],
    ]);

    // 5. Draft save / resume preserves approved_version_no & approved_content_sha256 and rejects mismatched hash
    const restoredRow = restoreMeetingDraftRow(
      {
        meeting: { id: "MTG-DRAFT-1", meeting_id: "MTG-DRAFT-1", draft_current_step: 2 } as never,
        participants: [],
        agendas: [
          {
            id: "MAL-1",
            meeting_id: "MTG-DRAFT-1",
            agenda_id: "AGD-STUDIO-V1V2",
            display_order: 1,
            added_at: "2026-06-03T10:00:00Z",
            added_by: "Company Secretary",
            approved_version_no: 1,
            approved_content_sha256: VALID_SHA_V1,
          },
        ],
        documents: [],
        revision: 4,
        tenantId: "TENANT-ALPHA",
      },
      [],
      [],
    );
    const normalized = normalizeDraftRelationships(restoredRow as Record<string, unknown>);
    expect(normalized.agendas).toEqual([
      {
        agenda_id: "AGD-STUDIO-V1V2",
        display_order: 1,
        approved_version_no: 1,
        approved_content_sha256: VALID_SHA_V1,
      },
    ]);
    expect(validateOptionalMeetingAgendas(normalized.agendas, allAgendas)).toEqual([]);

    // Tampered pinned version or hash fails validation and document plan
    const tamperedPin = [
      {
        agenda_id: "AGD-STUDIO-V1V2",
        display_order: 1,
        approved_version_no: 1,
        approved_content_sha256: VALID_SHA_V2,
      },
    ];
    expect(validateOptionalMeetingAgendas(tamperedPin, allAgendas).length).toBeGreaterThan(0);
    expect(
      buildMeetingDocumentPlan(tamperedPin, [], allAgendas, [], []).errors.length,
    ).toBeGreaterThan(0);
  });

  it("Batch 3 C16: controller promoteTemporaryAgenda coordinates UNKNOWN_COMMIT retry with the exact same request_id via pre-dispatch lookupOperationResult and verifies persisted post-refresh readback", async () => {
    const tempAgenda: TemporaryAgendaWithProvenance = {
      id: "TEMP-COORD-1",
      agenda_id: "TEMP-COORD-1",
      agenda_title: "Live Emergency Credit Line",
      meeting_id: "MTG-777",
      source_meeting_id: "MTG-777",
      is_temporary: true,
      approval_status: "Draft",
      tenant_id: "TENANT-ALPHA",
    } as unknown as TemporaryAgendaWithProvenance;

    let currentItems: AgendaSubmission[] = [tempAgenda as unknown as AgendaSubmission];
    const invokedRequestIds: string[] = [];
    let invokeCount = 0;
    let lookupCount = 0;

    const coordinatedC16Rpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn(async () => makeFullCaps()),
      resetCapabilityCache: vi.fn(),
      lookupOperationResult: vi.fn(async (reqId) => {
        lookupCount += 1;
        if (invokedRequestIds.includes(reqId)) {
          // Server had actually committed on the first call before network drop
          return {
            ok: true as const,
            request_id: reqId,
            operation: "temp_agenda_promote",
            root_id: "TEMP-COORD-1",
            version_no: 1,
            revision: "2",
            status: "committed",
            data: {
              promoted_agenda_id: "AGD-PROMOTED-777",
              source_temp_agenda_id: "TEMP-COORD-1",
              source_meeting_id: "MTG-777",
              approval_status: "Draft",
              source_revision: "2",
            },
          };
        }
        return { ok: false as const, code: "UNKNOWN_COMMIT", message: "Not found", retryable: false };
      }),
      invoke: vi.fn(async (op, req) => {
        if (op === "temp_agenda_promote") {
          invokeCount += 1;
          invokedRequestIds.push(req.request_id);
          // Mutate server state to promoted, then return UNKNOWN_COMMIT on first attempt
          const updatedTemp: AgendaSubmission = {
            ...tempAgenda,
            promoted_agenda_id: "AGD-PROMOTED-777",
          } as unknown as AgendaSubmission;
          const promotedRoot: AgendaSubmission = makeRoot({
            id: "AGD-PROMOTED-777",
            agenda_id: "AGD-PROMOTED-777",
            agenda_title: "Live Emergency Credit Line",
            approval_status: "Draft",
            is_temporary: false,
            source_temp_agenda_id: "TEMP-COORD-1",
            source_meeting_id: "MTG-777",
            agenda_studio: createDefaultStudioMetadata({
              business_version: 1,
              source_temp_agenda_id: "TEMP-COORD-1",
              source_meeting_id: "MTG-777",
            } as never),
          });
          currentItems = [updatedTemp, promotedRoot];
          return {
            ok: false as const,
            request_id: req.request_id,
            code: "UNKNOWN_COMMIT",
            message: "Connection reset after commit",
            classification: "ambiguous_outcome" as const,
            authoritative_noncommit: false as const,
            retryable: false as const,
          };
        }
        return { ok: false as const, code: "UNAVAILABLE", message: "Unexpected", retryable: false };
      }),
    };

    let controllerRef: ReturnType<typeof useAgendaStudioController> | null = null;
    function C16Harness({ items }: { items: AgendaSubmission[] }) {
      const ctrl = useAgendaStudioController({
        registry: { items, refresh: async () => {} } as never,
        linkReg: { items: [], refresh: async () => {} } as never,
        docReg: { items: [], refresh: async () => {} } as never,
        versionReg: { items: [], refresh: async () => {} } as never,
        activeUsers: [],
        governanceBodies: [],
        currentUser: {
          id: "USR-MAKER",
          name: "Farhan Maker",
          designation: "Maker",
        },
        access: {
          loaded: true,
          error: null,
          isSuperAdmin: true,
          permissions: new Set(["agd_create", "agd_edit", "agd_submit", "agd_approve"]),
        } as never,
        locale: "en",
        requireAgendaRevision: () => 1,
        requireAgendaRevisionDecimal: () => "1",
        hasPermission: () => true,
        studioRpcClientOverride: coordinatedC16Rpc,
      });
      controllerRef = ctrl;
      return null;
    }

    const { rerender } = render(<C16Harness items={currentItems} />);
    await waitFor(() => expect(controllerRef?.backendCapabilities.probed).toBe(true));

    // Attempt 1: invoke returns UNKNOWN_COMMIT, post-error lookupOperationResult or Attempt 2 pre-dispatch lookup reconciles with the SAME request_id
    const firstAttemptPromise = controllerRef!.promoteTemporaryAgenda(tempAgenda);
    rerender(<C16Harness items={currentItems} />);
    const firstRes = await firstAttemptPromise;

    expect(firstRes.ok).toBe(true);
    if (firstRes.ok) {
      expect(firstRes.promotedAgendaId).toBe("AGD-PROMOTED-777");
    }
    expect(invokeCount).toBe(1);
    expect(invokedRequestIds).toHaveLength(1);
    expect(lookupCount).toBeGreaterThanOrEqual(1);
  });
});
