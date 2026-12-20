import React from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AgendaDocumentLink, AgendaSubmission, BoardDocument, DocumentVersion } from "../app/data/boardMeetingData";
import type { BmsUser } from "../app/data/bmsUsers";
import {
  AGENDA_AI_QUICK_ACTIONS,
  AgendaAiTransportError,
  createSessionScopedAiTransport,
  validateAgendaAiRequestLimits,
  type AgendaAiCapabilityStatus,
  type AgendaAiRequest,
  type AgendaAiResponse,
  type AgendaAiTransport,
} from "../app/components/agenda/studio/agendaAiAdapter";
import { ScopedComposerStateManager } from "../app/components/agenda/studio/agendaComposerStore";
import { AgendaComposerWorkspace } from "../app/components/agenda/studio/AgendaComposerWorkspace";
import {
  selectBindableApprovedAgendaVersion,
  validateHistoricalSnapshotIntegrity,
  resolveAgendaNotificationDeepLink,
} from "../app/components/agenda/studio/agendaLifecycleIntegration";
import {
  createDefaultStudioMetadata,
  type AgendaStudioMetadata,
  type AgendaVersionSnapshot,
} from "../app/components/agenda/studio/agendaStudioTypes";
import { readDocumentReadiness } from "../app/pages/return-register/documentReadiness";
import { projectLiveMeetingAgendasAndDocs } from "../app/pages/return-register/meetingAgendaProjection";
import { diffAgendaSnapshots } from "../app/components/agenda/studio/agendaVersionDiff";

const SHA_V1 = "1".repeat(64);
const SHA_V2 = "2".repeat(64);
const SHA_OTHER = "3".repeat(64);
const TENANT_ID = "TENANT-REV18";

const USERS: BmsUser[] = [
  {
    id: "USR-MAKER",
    name: "Nadia Maker",
    email: "nadia@convay.test",
    designation: "Company Secretary",
    department: "Secretariat",
    role: "Board Secretary",
    status: "Active",
  } as BmsUser,
  {
    id: "USR-APP-1",
    name: "Arif Approver",
    email: "arif@convay.test",
    designation: "Director",
    department: "Board",
    role: "Board Member",
    status: "Active",
  } as BmsUser,
  {
    id: "USR-APP-2",
    name: "Sadia Approver",
    email: "sadia@convay.test",
    designation: "Independent Director",
    department: "Board",
    role: "Board Member",
    status: "Active",
  } as BmsUser,
  {
    id: "USR-CC-1",
    name: "Rashed Observer",
    email: "rashed@convay.test",
    designation: "Legal Counsel",
    department: "Legal",
    role: "Observer",
    status: "Active",
  } as BmsUser,
];

function attachStudioMeta(root: AgendaSubmission, meta: AgendaStudioMetadata): AgendaSubmission {
  return {
    ...root,
    agenda_studio: meta,
  } as AgendaSubmission;
}

function makeBaseAgenda(overrides: Partial<AgendaSubmission> = {}): AgendaSubmission {
  return {
    id: "AGD-REV18-1",
    agenda_id: "AGD-REV18-1",
    agenda_reference: "AGD-2026-018",
    agenda_title: "FY27 Capital Allocation Framework",
    committee: "Board of Directors",
    meeting_type: "Regular Board Meeting",
    agenda_category: "Strategic" as AgendaSubmission["agenda_category"],
    submitting_division: "Finance",
    meeting_id: "",
    meeting_title: "",
    submitted_by: "Nadia Maker",
    submission_date: "2026-12-10",
    purpose: "For Approval",
    priority: "High",
    confidentiality: "Confidential",
    voting_required: "Yes",
    description: "<p>Initial board narrative with <strong>bold</strong> guidance.</p>",
    estimated_duration: "25",
    proposed_decision: "Approve FY27 allocation framework.",
    financial_impact: "BDT 25M",
    approval_status: "Draft",
    created_at: "2026-12-10T08:00:00.000Z",
    updated_at: "2026-12-10T08:05:00.000Z",
    ...overrides,
  };
}

function makeSnapshot(
  root: AgendaSubmission,
  items: AgendaSubmission[],
  versionNumber: number,
  status: AgendaVersionSnapshot["approval_status"],
  sha: string,
  decisions: AgendaVersionSnapshot["decisions"],
  attachmentLinks: AgendaVersionSnapshot["attachment_links"] = [],
): AgendaVersionSnapshot {
  return {
    version_number: versionNumber,
    round_version: 1,
    tenant_id: TENANT_ID,
    approval_status: status,
    template_key: "executive_brief",
    template_revision: 1,
    content_sha256: sha,
    frozen_at: "2026-12-10T09:00:00.000Z",
    frozen_by: "USR-MAKER",
    root: {
      ...root,
      approval_status: status,
    },
    items: items.map((item) => ({ ...item, approval_status: status })),
    recipients_to: [
      { user_id: "USR-APP-1", name: "Arif Approver", email: "arif@convay.test", role: "Director" },
      { user_id: "USR-APP-2", name: "Sadia Approver", email: "sadia@convay.test", role: "Independent Director" },
    ],
    recipients_cc: [
      { user_id: "USR-CC-1", name: "Rashed Observer", email: "rashed@convay.test", role: "Legal Counsel" },
    ],
    decisions,
    attachment_links: attachmentLinks,
  } as AgendaVersionSnapshot;
}

describe("Convay Agenda Studio Rev18 Closure Acceptance", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ── Q1 — J02 AI CONSUMER: MOUNTED + ADAPTER CLOSURE ─────────────────────────
  describe("Q1 — J02 AI Consumer (Adapter + Mounted AgendaComposerWorkspace)", () => {
    it("enforces model/provider advertisement, non-empty authorizedAttachmentIds, and explicit consent in validateAgendaAiRequestLimits", () => {
      const cap: AgendaAiCapabilityStatus = {
        available: true,
        models: [
          { provider: "gemini", model: "gemini-2.5-flash", label: "Gemini 2.5 Flash", isDefault: true },
        ],
        attachmentAnalysisEnabled: true,
        allowedActions: AGENDA_AI_QUICK_ACTIONS.map((a) => a.action).concat("ask"),
        allowedContextScopes: ["current_item", "full_agenda", "attachments_authorized"],
      };

      const baseReq: AgendaAiRequest = {
        requestId: "REQ-1",
        agendaId: "AGD-REV18-1",
        versionNumber: 1,
        itemId: "AGD-REV18-1",
        action: "summarize",
        message: "Summarize this board paper",
        contextScope: "current_item",
        provider: "gemini",
        model: "gemini-2.5-flash",
        itemContext: { title: "FY27 Capital", serial: "1" },
      };

      expect(validateAgendaAiRequestLimits(baseReq, cap)).toBeNull();

      // Unadvertised model/provider rejected
      expect(
        validateAgendaAiRequestLimits({ ...baseReq, provider: "openai", model: "gpt-4o" }, cap),
      ).toMatch(/not advertised/i);

      // attachments_authorized with empty attachment list rejected
      expect(
        validateAgendaAiRequestLimits(
          {
            ...baseReq,
            contextScope: "attachments_authorized",
            contextDisclosureConfirmed: true,
            itemContext: { ...baseReq.itemContext, authorizedAttachmentIds: [] },
          },
          cap,
        ),
      ).toMatch(/link at least one authorized document/i);

      // attachments_authorized with omitted consent rejected
      expect(
        validateAgendaAiRequestLimits(
          {
            ...baseReq,
            contextScope: "attachments_authorized",
            itemContext: { ...baseReq.itemContext, authorizedAttachmentIds: ["DOC-1"] },
          },
          cap,
        ),
      ).toMatch(/confirm expanded context disclosure/i);

      // attachments_authorized with consent + linked attachment passes
      expect(
        validateAgendaAiRequestLimits(
          {
            ...baseReq,
            contextScope: "attachments_authorized",
            contextDisclosureConfirmed: true,
            itemContext: { ...baseReq.itemContext, authorizedAttachmentIds: ["DOC-1"] },
          },
          cap,
        ),
      ).toBeNull();
    });

    it("invalidates stale expanded-context consent when outline changes, prevents phantom undo on failed save, and supports apply + undo when save succeeds", async () => {
      const composerManager = new ScopedComposerStateManager();
      const capturedRequests: AgendaAiRequest[] = [];
      let shouldSaveSucceed = false;

      const transport: AgendaAiTransport = {
        async getCapabilities() {
          return {
            available: true,
            models: [
              { provider: "gemini", model: "gemini-2.5-flash", label: "Gemini 2.5 Flash", isDefault: true },
            ],
            attachmentAnalysisEnabled: true,
          };
        },
        async generate(request, { onChunk }): Promise<AgendaAiResponse> {
          capturedRequests.push(request);
          onChunk?.({ deltaText: "Refined capital allocation summary." });
          onChunk?.({ deltaText: "", done: true });
          return {
            requestId: request.requestId,
            provider: request.provider,
            model: request.model,
            text: "Refined capital allocation summary.",
            html: "<p>Refined capital allocation summary.</p>",
          };
        },
      };

      const onSaveDescription = vi.fn(async () => shouldSaveSucceed);
      const item = makeBaseAgenda({ confidentiality: "Internal" });
      const baseProps = {
        agendaId: item.id,
        businessVersion: 1,
        selectedItem: item,
        authoritativeRevision: "2",
        selectedSerial: "1",
        isRootSelected: true,
        editable: true,
        locale: "en" as const,
        allOutlineText: "1. FY27 Capital Allocation Framework",
        activeUsers: USERS,
        governanceBodyOptions: ["Board of Directors"],
        docLinks: [] as AgendaDocumentLink[],
        documents: [] as BoardDocument[],
        versions: [] as DocumentVersion[],
        saving: false,
        docBusy: false,
        composerScope: { userId: "USR-MAKER", tenantId: TENANT_ID },
        composerManager,
        aiTransport: createSessionScopedAiTransport(transport, `${TENANT_ID}::USR-MAKER`),
        onDirtyChange: vi.fn(),
        onSaveItemFields: vi.fn(async () => true),
        onSaveDescription,
        onUploadDocument: vi.fn(),
        onToggleDocumentLink: vi.fn(),
        onUnlinkDocument: vi.fn(),
        onPreviewDocument: vi.fn(),
      };

      const { rerender } = render(<AgendaComposerWorkspace {...baseProps} />);

      // Wait for capabilities to hydrate, open AI Settings, and switch scope
      const settingsToggle = await screen.findByTestId("ai-settings-toggle");
      fireEvent.click(settingsToggle);
      const scopeSelect = await screen.findByLabelText("AI context scope");
      fireEvent.change(scopeSelect, { target: { value: "full_agenda" } });

      // Consent banner must appear before sending full_agenda context
      expect(await screen.findByTestId("ai-context-consent-banner")).toBeTruthy();

      // Confirm consent
      fireEvent.click(screen.getByTestId("ai-context-consent-confirm"));
      await waitFor(() => {
        expect(screen.queryByTestId("ai-context-consent-banner")).toBeNull();
      });

      // Now mutate allOutlineText -> stale consent MUST be invalidated and banner must reappear!
      rerender(
        <AgendaComposerWorkspace
          {...baseProps}
          allOutlineText="1. FY27 Capital Allocation Framework\n1.1 Added Confidential Acquisition Item"
        />,
      );
      expect(await screen.findByTestId("ai-context-consent-banner")).toBeTruthy();

      // Switch back to current_item, run quick action, verify failed save does NOT push phantom undo
      fireEvent.change(screen.getByLabelText("AI context scope"), {
        target: { value: "current_item" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Draft description" }));

      await waitFor(() => {
        expect(capturedRequests.length).toBe(1);
      });

      const applyBtn = await screen.findByRole("button", { name: /apply/i });
      // Save fails -> undo stack must stay empty (no phantom undo snapshot!)
      shouldSaveSucceed = false;
      await act(async () => {
        fireEvent.click(applyBtn);
      });
      await waitFor(() => {
        expect(onSaveDescription).toHaveBeenCalledTimes(1);
      });
      expect(
        composerManager.canUndo(item.id, 1, item.id, { userId: "USR-MAKER", tenantId: TENANT_ID }),
      ).toBe(false);

      // Retry Apply with succeeding save -> undo snapshot MUST now exist
      shouldSaveSucceed = true;
      await act(async () => {
        fireEvent.click(applyBtn);
      });
      await waitFor(() => {
        expect(onSaveDescription).toHaveBeenCalledTimes(2);
      });
      expect(
        composerManager.canUndo(item.id, 1, item.id, { userId: "USR-MAKER", tenantId: TENANT_ID }),
      ).toBe(true);
    });

    it("surfaces quota/error recovery cleanly and supports retry", async () => {
      const composerManager = new ScopedComposerStateManager();
      let failOnce = true;
      const transport: AgendaAiTransport = {
        async getCapabilities() {
          return {
            available: true,
            models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini 2.5 Flash", isDefault: true }],
            attachmentAnalysisEnabled: false,
          };
        },
        async generate(req): Promise<AgendaAiResponse> {
          if (failOnce) {
            failOnce = false;
            throw new AgendaAiTransportError("QUOTA_EXCEEDED", "Workspace AI quota exceeded.", true);
          }
          return {
            requestId: req.requestId,
            provider: req.provider,
            model: req.model,
            text: "Recovered board brief.",
            html: "<p>Recovered board brief.</p>",
          };
        },
      };

      const item = makeBaseAgenda({ confidentiality: "Internal" });
      render(
        <AgendaComposerWorkspace
          agendaId={item.id}
          businessVersion={1}
          selectedItem={item}
          authoritativeRevision="2"
          selectedSerial="1"
          isRootSelected={true}
          editable={true}
          locale="en"
          allOutlineText="1. FY27 Capital Allocation Framework"
          activeUsers={USERS}
          governanceBodyOptions={["Board of Directors"]}
          docLinks={[]}
          documents={[]}
          versions={[]}
          saving={false}
          docBusy={false}
          composerScope={{ userId: "USR-MAKER", tenantId: TENANT_ID }}
          composerManager={composerManager}
          aiTransport={transport}
          onDirtyChange={vi.fn()}
          onSaveItemFields={vi.fn(async () => true)}
          onSaveDescription={vi.fn(async () => true)}
          onUploadDocument={vi.fn()}
          onToggleDocumentLink={vi.fn()}
          onUnlinkDocument={vi.fn()}
          onPreviewDocument={vi.fn()}
        />,
      );

      const actionBtn = await screen.findByRole("button", { name: "Draft description" });
      fireEvent.click(actionBtn);
      expect(await screen.findByText(/quota exceeded/i)).toBeTruthy();

      const retryBtn = await screen.findByRole("button", { name: /retry/i });
      fireEvent.click(retryBtn);
      expect(await screen.findByText(/recovered board brief/i)).toBeTruthy();
    });
  });

  // ── Q1 — J06 MEETING CONSUMERS (documentReadiness + LiveMeeting projection) ──
  describe("Q1 — J06 Meeting Consumers (5 documentReadiness §5B invariants + LiveMeetingWorkspace projection)", () => {
    function buildStudioV1AndV2Fixtures() {
      const rootV1 = makeBaseAgenda({
        agenda_title: "Frozen V1 Board Title",
        description: "<p>Frozen V1 approved content</p>",
        approval_status: "Approved",
        tenant_id: TENANT_ID,
      } as Partial<AgendaSubmission>);
      const childV1 = makeBaseAgenda({
        id: "AGD-REV18-1-C1",
        agenda_id: "AGD-REV18-1-C1",
        parent_agenda_id: rootV1.id,
        agenda_title: "Frozen V1 Sub-Item",
        approval_status: "Approved",
      });
      const snapV1 = makeSnapshot(
        rootV1,
        [childV1],
        1,
        "Approved",
        SHA_V1,
        [
          { user_id: "USR-APP-1", decision: "approved", round_version: 1, decided_at: "2026-12-10T09:10:00Z" },
          { user_id: "USR-APP-2", decision: "approved", round_version: 1, decided_at: "2026-12-10T09:11:00Z" },
        ],
        [
          {
            origin: "library",
            agenda_id: childV1.id,
            document_id: "DOC-FIN-1",
            document_version_id: "VER-FIN-1",
            display_order: 1,
          } as never,
          {
            origin: "staged",
            agenda_id: rootV1.id,
            upload_id: "UP-STAGED-99",
            sha256: "9".repeat(64),
            file_name: "Draft_Appendix_Unpublished.pdf",
          } as never,
        ],
      );
      const snapV2 = makeSnapshot(
        { ...rootV1, agenda_title: "Newer V2 Approved Title" },
        [{ ...childV1, agenda_title: "Newer V2 Sub-Item" }],
        2,
        "Approved",
        SHA_V2,
        [
          { user_id: "USR-APP-1", decision: "approved", round_version: 1, decided_at: "2026-12-10T10:10:00Z" },
          { user_id: "USR-APP-2", decision: "approved", round_version: 1, decided_at: "2026-12-10T10:11:00Z" },
        ],
        [
          {
            origin: "library",
            agenda_id: childV1.id,
            document_id: "DOC-FIN-1",
            document_version_id: "VER-FIN-2",
            display_order: 1,
          } as never,
        ],
      );

      const meta = {
        ...createDefaultStudioMetadata(),
        business_version: 3,
        approved_version: 2,
        round_version: 1,
        snapshots: [snapV1, snapV2],
      };

      // Working live root is mutated to Draft v3!
      const liveRoot = attachStudioMeta(
        {
          ...rootV1,
          agenda_title: "MUTATED LIVE V3 DRAFT TITLE — MUST NOT LEAK",
          approval_status: "Draft",
        },
        meta,
      );
      const liveChild = {
        ...childV1,
        agenda_title: "MUTATED LIVE V3 CHILD — MUST NOT LEAK",
        approval_status: "Draft" as const,
      };
      return { liveRoot, liveChild };
    }

    it("closes all 5 Rev18 §5B documentReadiness invariants (missing root, conflicting hash aliases, unpinned Studio, exact doc+version dedup, unpublished staged attachment)", () => {
      const { liveRoot, liveChild } = buildStudioV1AndV2Fixtures();
      const documents = [
        {
          id: "DOC-FIN-1",
          doc_id: "DOC-FIN-1",
          doc_name: "Capital Framework Pack.pdf",
          version: "2.0",
          related_meeting: "",
          related_agenda: liveRoot.id,
          current_version_id: "VER-FIN-2",
          original_file_ref: "storage/fin-v2.pdf",
        },
        {
          id: "DOC-LIVE-LEAK",
          doc_id: "DOC-LIVE-LEAK",
          doc_name: "Secret Live Draft Leak.pdf",
          version: "1.0",
          related_meeting: "",
          related_agenda: liveRoot.id,
          original_file_ref: "storage/leak.pdf",
        },
      ];
      const versions = [
        { id: "VER-FIN-1", version_id: "VER-FIN-1", document_id: "DOC-FIN-1", version_number: "1.0", original_file_ref: "storage/fin-v1.pdf" },
        { id: "VER-FIN-2", version_id: "VER-FIN-2", document_id: "DOC-FIN-1", version_number: "2.0", original_file_ref: "storage/fin-v2.pdf" },
      ];
      const liveAgendaDocs = [
        { id: "ADL-LEAK", agenda_id: liveRoot.id, document_id: "DOC-LIVE-LEAK" },
      ];

      // (a) Missing-root Studio link MUST NOT fall through to legacy mutable lookups
      const missingRootRows = readDocumentReadiness(
        "MTG-MISSING-ROOT",
        [],
        [{ meeting_id: "MTG-MISSING-ROOT", agenda_id: liveRoot.id, approved_version_no: 1, approved_content_sha256: SHA_V1 }],
        [],
        liveAgendaDocs,
        documents,
        versions,
      );
      expect(missingRootRows.some((r) => r.documentId === "DOC-LIVE-LEAK")).toBe(false);
      expect(missingRootRows).toEqual([
        expect.objectContaining({
          documentId: liveRoot.id,
          status: "unavailable_document",
          inSnapshot: false,
        }),
      ]);

      // (b) Conflicting hash aliases MUST fail closed with explicit unavailable row
      const conflictRows = readDocumentReadiness(
        "MTG-CONFLICT",
        [liveRoot, liveChild],
        [{
          meeting_id: "MTG-CONFLICT",
          agenda_id: liveRoot.id,
          approved_version_no: 1,
          approved_content_sha256: SHA_V1,
          snapshot_sha256: SHA_V2,
        }],
        [],
        liveAgendaDocs,
        documents,
        versions,
      );
      expect(conflictRows.some((r) => r.documentId === "DOC-LIVE-LEAK")).toBe(false);
      expect(conflictRows[0]).toMatchObject({
        documentId: liveRoot.id,
        status: "unavailable_document",
        inSnapshot: false,
      });

      // (c) Partial/unpinned Studio link emits explicit unavailable row and leaks zero live draft docs
      const partialPinRows = readDocumentReadiness(
        "MTG-PARTIAL",
        [liveRoot, liveChild],
        [{ meeting_id: "MTG-PARTIAL", agenda_id: liveRoot.id, approved_version_no: 1 }],
        [],
        liveAgendaDocs,
        documents,
        versions,
      );
      expect(partialPinRows.some((r) => r.documentId === "DOC-LIVE-LEAK")).toBe(false);
      expect(partialPinRows[0]).toMatchObject({
        documentId: liveRoot.id,
        status: "unavailable_document",
      });

      // (d) Exact doc+version dedup + (e) unpublished staged attachment surfaced explicitly:
      // Saved meetingDocs has DOC-FIN-1 v2.0 (VER-FIN-2), while pinned Studio v1 snapshot references DOC-FIN-1 VER-FIN-1 + staged UP-STAGED-99.
      const pinnedV1Rows = readDocumentReadiness(
        "MTG-PINNED-V1",
        [liveRoot, liveChild],
        [{
          meeting_id: "MTG-PINNED-V1",
          agenda_id: liveRoot.id,
          approved_version_no: 1,
          approved_content_sha256: SHA_V1,
          snapshot_sha256: SHA_V1,
        }],
        [{
          id: "MDL-1",
          meeting_id: "MTG-PINNED-V1",
          document_id: "DOC-FIN-1",
          version: "2.0",
          document_version_id: "VER-FIN-2",
          source: "agenda",
          display_order: 1,
        }],
        liveAgendaDocs,
        documents,
        versions,
      );
      expect(pinnedV1Rows.some((r) => r.documentId === "DOC-LIVE-LEAK")).toBe(false);
      expect(pinnedV1Rows.some((r) => r.documentId === "DOC-FIN-1" && r.version === "2.0" && r.inSnapshot)).toBe(true);
      expect(pinnedV1Rows.some((r) => r.documentId === "DOC-FIN-1" && r.version === "1.0" && !r.inSnapshot)).toBe(true);
      expect(pinnedV1Rows.some((r) => r.documentId === "UP-STAGED-99" && r.status === "unavailable_document")).toBe(true);
    });

    it("projects LiveMeetingWorkspace agendas and attachments strictly from pinned Studio v1 snapshot even when v2 is approved and v3 draft is mutated", () => {
      const { liveRoot, liveChild } = buildStudioV1AndV2Fixtures();
      const projection = projectLiveMeetingAgendasAndDocs({
        meetingId: "MTG-LIVE-1",
        meetingAgendaLinks: [
          {
            meeting_id: "MTG-LIVE-1",
            agenda_id: liveRoot.id,
            display_order: 1,
            approved_version_no: 1,
            approved_content_sha256: SHA_V1,
            snapshot_sha256: SHA_V1,
          },
        ],
        allAgendaItems: [liveRoot, liveChild],
        agendaDocLinks: [
          { agenda_id: liveRoot.id, document_id: "DOC-LIVE-LEAK", display_order: 1 },
        ],
      });

      expect(projection.unavailableStudioAgendaIds).toEqual([]);
      expect(projection.agendaItems.map((i) => i.title)).toEqual([
        "Frozen V1 Board Title",
        "Frozen V1 Sub-Item",
      ]);
      expect(projection.docLinks).toEqual([
        {
          agenda_id: "AGD-REV18-1-C1",
          document_id: "DOC-FIN-1",
          document_version_id: "VER-FIN-1",
          display_order: 1,
          is_primary: false,
          from_studio_snapshot: true,
        },
        {
          agenda_id: "AGD-REV18-1",
          document_id: "UP-STAGED-99",
          display_order: 2,
          is_primary: false,
          from_studio_snapshot: true,
          unpublished_staged: true,
          staged_upload_id: "UP-STAGED-99",
        },
      ]);

      // Conflicting-hash Studio link in LiveMeetingWorkspace MUST fail closed
      const badProjection = projectLiveMeetingAgendasAndDocs({
        meetingId: "MTG-LIVE-BAD",
        meetingAgendaLinks: [
          {
            meeting_id: "MTG-LIVE-BAD",
            agenda_id: liveRoot.id,
            display_order: 1,
            approved_version_no: 1,
            approved_content_sha256: SHA_V1,
            snapshot_sha256: SHA_V2,
          },
        ],
        allAgendaItems: [liveRoot, liveChild],
        agendaDocLinks: [
          { agenda_id: liveRoot.id, document_id: "DOC-LIVE-LEAK", display_order: 1 },
        ],
      });
      expect(badProjection.agendaItems).toEqual([]);
      expect(badProjection.docLinks).toEqual([]);
      expect(badProjection.unavailableStudioAgendaIds).toEqual([liveRoot.id]);
    });
  });

  // ── Q2 — S1 SHARED INTEGRITY FIXES (ALL 3 REV18 §5D BUGS) ───────────────────
  describe("Q2 — S1 Shared Integrity Fixes (selectBindableApprovedAgendaVersion + validateHistoricalSnapshotIntegrity)", () => {
    it("rejects partial pins, null pins, empty pin objects, and conflicting hash aliases in bound selectBindableApprovedAgendaVersion calls", () => {
      const root = makeBaseAgenda({ approval_status: "Approved", tenant_id: TENANT_ID } as Partial<AgendaSubmission>);
      const snapV1 = makeSnapshot(root, [], 1, "Approved", SHA_V1, [
        { user_id: "USR-APP-1", decision: "approved", round_version: 1, decided_at: "2026-12-10T09:10:00Z" },
        { user_id: "USR-APP-2", decision: "approved", round_version: 1, decided_at: "2026-12-10T09:11:00Z" },
      ]);
      const studioRoot = attachStudioMeta(root, {
        ...createDefaultStudioMetadata(),
        business_version: 1,
        approved_version: 1,
        snapshots: [snapV1],
      });

      // Unbound selection (no pinOptions) succeeds
      expect(selectBindableApprovedAgendaVersion(studioRoot).eligible).toBe(true);
      // Valid bound pair succeeds
      expect(
        selectBindableApprovedAgendaVersion(studioRoot, undefined, {
          pinnedVersionNo: 1,
          pinnedContentSha256: SHA_V1,
        }).eligible,
      ).toBe(true);

      // Version-only bound pin MUST FAIL
      expect(
        selectBindableApprovedAgendaVersion(studioRoot, undefined, { pinnedVersionNo: 1 }).eligible,
      ).toBe(false);
      // Hash-only bound pin MUST FAIL
      expect(
        selectBindableApprovedAgendaVersion(studioRoot, undefined, { pinnedContentSha256: SHA_V1 }).eligible,
      ).toBe(false);
      // Empty / null bound pin MUST FAIL
      expect(selectBindableApprovedAgendaVersion(studioRoot, undefined, {}).eligible).toBe(false);
      expect(
        selectBindableApprovedAgendaVersion(studioRoot, undefined, {
          pinnedVersionNo: null,
          pinnedContentSha256: null,
        }).eligible,
      ).toBe(false);
      // Conflicting alias MUST FAIL
      expect(
        selectBindableApprovedAgendaVersion(studioRoot, undefined, {
          pinnedVersionNo: 1,
          pinnedContentSha256: SHA_V1,
          pinnedSnapshotSha256: SHA_OTHER,
        }).eligible,
      ).toBe(false);
    });

    it("enforces complete closed decision matrices in validateHistoricalSnapshotIntegrity for Pending Approval, Rejected, Revision Requested, and unrecognized statuses", () => {
      const root = makeBaseAgenda({ tenant_id: TENANT_ID } as Partial<AgendaSubmission>);

      // 1. Pending Approval with empty decisions: [] MUST FAIL
      const pendingEmpty = makeSnapshot(root, [], 1, "Pending Approval", SHA_V1, []);
      expect(
        validateHistoricalSnapshotIntegrity(pendingEmpty, 1, root.id, { expectedTenantId: TENANT_ID, requireHash: true }).valid,
      ).toBe(false);

      // 2. Pending Approval with full pending To-recipient decisions MUST PASS
      const pendingFull = makeSnapshot(root, [], 1, "Pending Approval", SHA_V1, [
        { user_id: "USR-APP-1", decision: "pending", round_version: 1 },
        { user_id: "USR-APP-2", decision: "pending", round_version: 1 },
      ]);
      expect(
        validateHistoricalSnapshotIntegrity(pendingFull, 1, root.id, { expectedTenantId: TENANT_ID, requireHash: true }).valid,
      ).toBe(true);

      // 3. Rejected with all approved votes MUST FAIL
      const rejectedFake = makeSnapshot(root, [], 1, "Rejected", SHA_V1, [
        { user_id: "USR-APP-1", decision: "approved", round_version: 1 },
        { user_id: "USR-APP-2", decision: "approved", round_version: 1 },
      ]);
      expect(
        validateHistoricalSnapshotIntegrity(rejectedFake, 1, root.id, { expectedTenantId: TENANT_ID, requireHash: true }).valid,
      ).toBe(false);

      // 4. Rejected with still-open pending vote MUST FAIL
      const rejectedWithPending = makeSnapshot(root, [], 1, "Rejected", SHA_V1, [
        { user_id: "USR-APP-1", decision: "rejected", round_version: 1, reason: "Out of scope" },
        { user_id: "USR-APP-2", decision: "pending", round_version: 1 },
      ]);
      expect(
        validateHistoricalSnapshotIntegrity(rejectedWithPending, 1, root.id, { expectedTenantId: TENANT_ID, requireHash: true }).valid,
      ).toBe(false);

      // 5. Rejected with terminal rejected + closed_unvoted MUST PASS
      const rejectedValid = makeSnapshot(root, [], 1, "Rejected", SHA_V1, [
        { user_id: "USR-APP-1", decision: "rejected", round_version: 1, reason: "Out of scope" },
        { user_id: "USR-APP-2", decision: "closed_unvoted", round_version: 1 },
      ]);
      expect(
        validateHistoricalSnapshotIntegrity(rejectedValid, 1, root.id, { expectedTenantId: TENANT_ID, requireHash: true }).valid,
      ).toBe(true);

      // 6. Revision Requested with all approved votes MUST FAIL; with revision_requested + closed_unvoted MUST PASS
      const revFake = makeSnapshot(root, [], 1, "Revision Requested", SHA_V1, [
        { user_id: "USR-APP-1", decision: "approved", round_version: 1 },
        { user_id: "USR-APP-2", decision: "approved", round_version: 1 },
      ]);
      expect(
        validateHistoricalSnapshotIntegrity(revFake, 1, root.id, { expectedTenantId: TENANT_ID, requireHash: true }).valid,
      ).toBe(false);

      const revValid = makeSnapshot(root, [], 1, "Revision Requested", SHA_V1, [
        { user_id: "USR-APP-1", decision: "revision_requested", round_version: 1, reason: "Add sensitivity table" },
        { user_id: "USR-APP-2", decision: "closed_unvoted", round_version: 1 },
      ]);
      expect(
        validateHistoricalSnapshotIntegrity(revValid, 1, root.id, { expectedTenantId: TENANT_ID, requireHash: true }).valid,
      ).toBe(true);

      // 7. Unrecognized status MUST FAIL CLOSED
      const bogusStatus = makeSnapshot(
        root,
        [],
        1,
        "GhostStatus" as unknown as AgendaVersionSnapshot["approval_status"],
        SHA_V1,
        [
          { user_id: "USR-APP-1", decision: "approved", round_version: 1 },
          { user_id: "USR-APP-2", decision: "approved", round_version: 1 },
        ],
      );
      expect(
        validateHistoricalSnapshotIntegrity(bogusStatus, 1, root.id, { expectedTenantId: TENANT_ID, requireHash: true }).valid,
      ).toBe(false);
    });
  });

  // ── Q3 — J05 VERSION DIFF & NOTIFICATION DEEP-LINK ──────────────────────────
  describe("Q3 — J05 Version Compare & Exact-Version Notification Deep-Link", () => {
    it("diffs two frozen historical versions accurately and resolves exact-version notification deep-links", () => {
      const rootV1 = makeBaseAgenda({ agenda_title: "FY27 Budget V1", estimated_duration: "20" });
      const rootV2 = makeBaseAgenda({ agenda_title: "FY27 Budget V2 Revised", estimated_duration: "35" });
      const snapV1 = makeSnapshot(rootV1, [], 1, "Revision Requested", SHA_V1, [
        { user_id: "USR-APP-1", decision: "revision_requested", round_version: 1, reason: "Clarify capex" },
        { user_id: "USR-APP-2", decision: "closed_unvoted", round_version: 1 },
      ]);
      const snapV2 = makeSnapshot(rootV2, [], 2, "Approved", SHA_V2, [
        { user_id: "USR-APP-1", decision: "approved", round_version: 1 },
        { user_id: "USR-APP-2", decision: "approved", round_version: 1 },
      ]);

      const diff = diffAgendaSnapshots(snapV1, snapV2);
      expect(diff.length).toBeGreaterThan(0);
      expect(diff.some((entry) => entry.before === "FY27 Budget V1" && entry.after === "FY27 Budget V2 Revised")).toBe(true);

      const studioRoot = attachStudioMeta(
        { ...rootV2, tenant_id: TENANT_ID } as AgendaSubmission,
        {
          ...createDefaultStudioMetadata(),
          business_version: 2,
          approved_version: 2,
          recipients_to: snapV2.recipients_to,
          recipients_cc: snapV2.recipients_cc,
          snapshots: [snapV1, snapV2],
        },
      );

      const loadedAccess = {
        loaded: true,
        error: null,
        is_super_admin: false,
        effective_permissions: ["agd_view", "agd_approve", "agenda_view", "agenda_approve"],
      } as unknown as Parameters<typeof resolveAgendaNotificationDeepLink>[1]["access"];

      const resolved = resolveAgendaNotificationDeepLink(
        {
          rootId: studioRoot.id,
          versionNo: 1,
          roundNo: 1,
          commentId: "CMT-42",
          itemId: studioRoot.id,
          tenantId: TENANT_ID,
        },
        {
          activeTenantId: TENANT_ID,
          currentUserId: "USR-APP-1",
          currentUserName: "Arif Approver",
          access: loadedAccess,
          root: studioRoot,
          childItems: [],
          docLinks: [],
        },
      );
      expect(resolved.allowed).toBe(true);
      if (resolved.allowed) {
        expect(resolved.stage).toBe("review");
        expect(resolved.versionNo).toBe(1);
        expect(resolved.roundNo).toBe(1);
        expect(resolved.itemId).toBe(studioRoot.id);
        expect(resolved.isHistoricalOnly).toBe(true);
      }

      // Cross-tenant deep-link MUST fail closed
      const crossTenant = resolveAgendaNotificationDeepLink(
        {
          rootId: studioRoot.id,
          versionNo: 1,
          tenantId: "OTHER-TENANT",
        },
        {
          activeTenantId: TENANT_ID,
          currentUserId: "USR-APP-1",
          currentUserName: "Arif Approver",
          access: loadedAccess,
          root: studioRoot,
          childItems: [],
          docLinks: [],
        },
      );
      expect(crossTenant.allowed).toBe(false);
    });
  });
});
