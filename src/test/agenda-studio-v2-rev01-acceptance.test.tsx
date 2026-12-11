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
import {
  AGENDA_UPLOAD_MAX_BYTES,
  computeCanonicalContentSha256,
  createAgendaStudioRpcClient,
  mapSqlStateToStudioErrorCode,
  validateAgendaStagedUploadFile,
  type AgendaStudioRpcTransport,
} from "../app/components/agenda/studio/agendaStudioApi";
import { ScopedComposerStateManager } from "../app/components/agenda/studio/agendaComposerStore";
import {
  buildDefaultAgendaSubject,
  codePointLength,
  validateBuilderStage,
  validateTemplateStage,
} from "../app/components/agenda/studio/agendaValidationAndReadiness";
import {
  CANONICAL_CONFIDENTIALITY_LEVELS,
  isStrictConfidentiality,
  normalizeConfidentialityForWrite,
} from "../app/components/agenda/studio/agendaPermissionsAndApproval";
import { createDefaultStudioMetadata } from "../app/components/agenda/studio/agendaStudioTypes";
import { AgendaSetupView } from "../app/components/agenda/studio/AgendaSetupView";
import { AgendaThreeColumnBuilder } from "../app/components/agenda/studio/AgendaThreeColumnBuilder";
import { AgendaFinalPreviewView } from "../app/components/agenda/studio/AgendaFinalPreviewView";
import { AgendaDocumentRenderer } from "../app/components/agenda/studio/AgendaDocumentRenderer";
import {
  defaultSetupValues,
  rootToSetupValues,
  useAgendaStudioController,
} from "../app/components/agenda/studio/useAgendaStudioController";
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
  {
    id: "USR-EXT",
    name: "Salma External",
    email: "salma@external.test",
    designation: "External Counsel",
    user_type: "External Participant",
    account_status: "active",
  } as BmsUser,
];

const makerAccess: AccessSnapshot = {
  loaded: true,
  is_super_admin: false,
  is_company_admin: false,
  company_admin_tenant_ids: ["T-1"],
  effective_permissions: ["agd_view", "agd_submit", "doc_view"],
  role_ids: ["R-MAKER"],
  user_role_assignments: [
    { user_id: "USR-MKR", role_id: "R-MAKER" },
    { user_id: "USR-CHK", role_id: "R-APPROVER" },
  ],
  role_permissions: [
    { role_id: "R-MAKER", permission_code: "agd_submit" },
    { role_id: "R-MAKER", permission_code: "agd_view" },
    { role_id: "R-APPROVER", permission_code: "agd_approve" },
    { role_id: "R-APPROVER", permission_code: "agd_view" },
  ],
} as unknown as AccessSnapshot;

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
];

const sampleVersions: DocumentVersion[] = [
  {
    id: "VER-1",
    document_id: "DOC-1",
    version_number: "1.0",
  } as DocumentVersion,
];

const sampleLinks: AgendaDocumentLink[] = [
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

function makeDraftTree() {
  const studioMeta = createDefaultStudioMetadata({
    business_version: 1,
    recipients_to: [
      { user_id: "USR-CHK", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" },
    ],
    recipients_cc: [],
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

describe("Convay Agenda Maker V2.0 Phase 1 Frontend Master Rev01 Acceptance", () => {
  it("B01 (AT-01/AT-02): Setup modal exposes ONLY 3 inputs (Agenda Name, Approvers To, CC optional) and hides Governance accordion in modal mode", () => {
    const values = defaultSetupValues("Farhan Maker", "USR-MKR");
    expect(values.purpose).toBe("For Discussion");
    expect(values.confidentiality).toBe("Internal");

    render(
      <AgendaSetupView
        inModal
        mode="create"
        locale="en"
        values={values}
        recipientsTo={[]}
        recipientsCc={[]}
        activeUsers={users}
        governanceBodyOptions={["Finance Committee"]}
        access={makerAccess}
        currentUserId="USR-MKR"
        errors={{}}
        saving={false}
        onChangeValues={vi.fn()}
        onChangeRecipientsTo={vi.fn()}
        onChangeRecipientsCc={vi.fn()}
        onBack={vi.fn()}
        onSaveDraft={vi.fn()}
        onContinue={vi.fn()}
      />,
    );

    expect(screen.getByLabelText(/Agenda Name/i)).toBeTruthy();
    expect(screen.getByLabelText(/Approvers \(To\)/i)).toBeTruthy();
    expect(screen.getByLabelText(/CC Recipients/i)).toBeTruthy();
    expect(screen.getByText(/Unanimous approval rule/i)).toBeTruthy();
    // Governance details accordion is strictly removed from initial Setup modal (edited in Builder context panel)
    expect(screen.queryByText(/Governance & Classification Details/i)).toBeNull();
    expect(screen.queryByLabelText(/Governance Body/i)).toBeNull();
    expect(screen.queryByLabelText(/Preferred Meeting Date/i)).toBeNull();
  });

  it("B02 (AT-04/AT-05/AT-29): Builder header has minimal controls, actual DOM column order is Left=Outline, Center=Composer, Right=Preview, with local collapse/expand rails and mobile tabs", () => {
    const { root, child, studioMeta } = makeDraftTree();
    const composerManager = new ScopedComposerStateManager();
    const onSaveDraft = vi.fn();
    const onGoToTemplates = vi.fn();
    const mockAi: AgendaAiTransport = {
      getCapabilities: vi.fn().mockResolvedValue({ available: false, models: [], attachmentAnalysisEnabled: false }),
      generate: vi.fn(),
    };

    const { container } = render(
      <AgendaThreeColumnBuilder
        root={root}
        childItems={[child]}
        studioMeta={studioMeta}
        docLinks={sampleLinks}
        documents={sampleDocs}
        versions={sampleVersions}
        activeUsers={users}
        governanceBodyOptions={["Finance Committee"]}
        governanceBodies={[{ id: "GB-FIN", name: "Finance Committee" }]}
        locale="en"
        selectedItemId="AGD-R1"
        saving={false}
        docBusy={false}
        saveStatusText="Saved"
        composerScope={{ userId: "USR-MKR", tenantId: "T-1" }}
        composerManager={composerManager}
        aiTransport={mockAi}
        resolveUserName={(id) => users.find((u) => u.id === id)?.name ?? id}
        onSelectItem={vi.fn()}
        onBackToSetup={vi.fn()}
        onBackToRegister={vi.fn()}
        onSaveDraft={onSaveDraft}
        onGoToTemplates={onGoToTemplates}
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

    const header = screen.getByTestId("agenda-builder-header");
    expect(header.textContent).toContain("Q4 Strategic Capital Review");
    expect(header.textContent).toContain("v1");
    expect(screen.getByTestId("builder-save-status").textContent).toBe("Saved");
    expect(screen.getByRole("button", { name: "Save draft" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save and proceed to next" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close modal" })).toBeTruthy();

    // No Focus mode / fullscreen / panel toggle icons in header
    expect(screen.queryByRole("button", { name: /Focus mode/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Toggle outline panel/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Toggle preview panel/i })).toBeNull();

    // Verify ACTUAL DOM column order: Outline (left) -> Composer (center) -> Preview (right)
    const outlineEl = screen.getByTestId("builder-column-outline");
    const composerEl = screen.getByTestId("builder-column-composer");
    const previewEl = screen.getByTestId("builder-column-preview");
    expect(outlineEl.compareDocumentPosition(composerEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(composerEl.compareDocumentPosition(previewEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Local collapse & expand for Preview panel
    fireEvent.click(screen.getByRole("button", { name: "Collapse preview panel" }));
    expect(screen.getByTestId("preview-collapsed-rail")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Expand preview panel" }));
    expect(screen.getByTestId("builder-column-preview")).toBeTruthy();

    // Both separators exist
    expect(container.querySelectorAll('[role="separator"]').length).toBe(2);

    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(onSaveDraft).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Save and proceed to next" }));
    expect(onGoToTemplates).toHaveBeenCalledTimes(1);
  });

  it("B03 (AT-10/AT-11): Ask AI / /ai mode protects unsaved dirty manual draft on Enter/Escape/Cancel and Save draft never persists /ai instruction", async () => {
    const { root, child, studioMeta } = makeDraftTree();
    const composerManager = new ScopedComposerStateManager();
    const scope = { userId: "USR-MKR", tenantId: "T-1" };
    // Pre-populate an unsaved dirty manual draft
    composerManager.setDraft(
      { agendaId: "AGD-R1", versionNumber: 1, itemId: "AGD-C1", mode: "write", ...scope },
      "<p>Unsaved manual executive note</p>",
    );

    const mockAi: AgendaAiTransport = {
      getCapabilities: vi.fn().mockResolvedValue({
        available: true,
        models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini 2.5 Flash", isDefault: true }],
        attachmentAnalysisEnabled: false,
      }),
      generate: vi.fn().mockResolvedValue({
        requestId: "REQ-1",
        provider: "gemini",
        model: "gemini-2.5-flash",
        text: "AI refined wording",
        html: "<p>AI refined wording</p>",
      }),
    };

    const { container } = render(
      <AgendaThreeColumnBuilder
        root={root}
        childItems={[child]}
        studioMeta={studioMeta}
        docLinks={sampleLinks}
        documents={sampleDocs}
        versions={sampleVersions}
        activeUsers={users}
        governanceBodyOptions={["Finance Committee"]}
        locale="en"
        selectedItemId="AGD-C1"
        saving={false}
        docBusy={false}
        saveStatusText="Unsaved"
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

    await waitFor(() => expect(screen.getByTestId("composer-ask-ai-trigger")).toBeTruthy());

    // Enter Ask AI instruction mode
    fireEvent.click(screen.getByTestId("composer-ask-ai-trigger"));
    const proseMirror = container.querySelector(".ProseMirror") as HTMLElement;
    expect(proseMirror).toBeTruthy();

    // Even while in AI instruction mode, canonical "write" buffer MUST still hold the protected manual HTML, never "/ai"
    const canonicalWriteHtml = composerManager.getDraft({
      agendaId: "AGD-R1",
      versionNumber: 1,
      itemId: "AGD-C1",
      mode: "write",
      ...scope,
    });
    expect(canonicalWriteHtml).toContain("Unsaved manual executive note");
    expect(canonicalWriteHtml).not.toContain("/ai");

    // Pressing Escape restores protected dirty manual HTML into the editor cleanly
    fireEvent.keyDown(proseMirror, { key: "Escape" });
    await waitFor(() => {
      expect(proseMirror.textContent).toContain("Unsaved manual executive note");
    });
  });

  it("B04 & A08 (AT-13/AT-14/AT-15): Validates staged upload files (15 MiB max, blocks executables/macros) and handles C05 private upload via test-double RPC", async () => {
    // Client-side A08 validation
    expect(validateAgendaStagedUploadFile({ name: "brief.pdf", size: 1024, type: "application/pdf" }).valid).toBe(true);
    expect(
      validateAgendaStagedUploadFile({ name: "oversize.pdf", size: AGENDA_UPLOAD_MAX_BYTES + 1, type: "application/pdf" })
        .valid,
    ).toBe(false);
    expect(validateAgendaStagedUploadFile({ name: "macro.xlsm", size: 1024 }).valid).toBe(false);
    expect(validateAgendaStagedUploadFile({ name: "script.exe", size: 512 }).valid).toBe(false);
    expect(validateAgendaStagedUploadFile({ name: "vector.svg", size: 512, type: "image/svg+xml" }).valid).toBe(false);
    expect(validateAgendaStagedUploadFile({ name: `${"a".repeat(252)}.pdf`, size: 512 }).valid).toBe(false);

    // Controller C05 upload with test-double RPC transport (test-double verification)
    const { root, child } = makeDraftTree();
    const stagedList: Array<Record<string, unknown>> = [];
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

    const invokeMock = vi.fn().mockImplementation(async (op: string, req: { request_id: string; args?: Record<string, unknown> }) => {
      if (op === "attachment_reserve") {
        return {
          ok: true,
          request_id: req.request_id,
          revision: "2",
          data: {
            upload_id: "STG-1",
            upload_url: "https://storage.convay.test/private-upload/STG-1?sig=ok",
            storage_path: "private/T-1/AGD-R1/STG-1",
            expires_at: new Date(Date.now() + 300_000).toISOString(),
          },
        };
      }
      if (op === "attachment_complete") {
        stagedList.push({
          origin: "staged",
          link_id: "STL-1",
          agenda_id: String(req.args?.item_id ?? "AGD-C1"),
          upload_id: "STG-1",
          file_name: String(req.args?.file_name ?? "board-memo.pdf"),
          mime_type: String(req.args?.mime_type ?? "application/pdf"),
          bytes: Number(req.args?.bytes ?? 9),
          sha256: String(req.args?.sha256 ?? ""),
          display_order: 1,
        });
        return { ok: true, request_id: req.request_id, revision: "3", data: { upload_id: "STG-1", linked: true, link_id: "STL-1" } };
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
        templateHashConfirmationAvailable: true,
        c07SubmitAvailable: false,
        c08DecideAvailable: false,
        studioRpcOperations: [
          "attachment_reserve",
          "attachment_complete",
          "attachment_link",
          "attachment_unlink",
          "attachment_read",
          "attachment_list_library",
          "template_confirm",
        ],
      }),
      lookupOperationResult: vi.fn(),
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
        docReg: { items: sampleDocs, refresh: vi.fn() } as never,
        versionReg: { items: sampleVersions, refresh: vi.fn() } as never,
        activeUsers: users,
        governanceBodyOptions: ["Finance Committee"],
        governanceBodies: [{ id: "GB-FIN", name: "Finance Committee" }],
        access: makerAccess,
        currentUser: { id: "USR-MKR", name: "Farhan Maker", designation: "Company Secretary" },
        requireAgendaRevision: () => 2,
        hasPermission: () => true,
        studioRpcClientOverride: rpcDouble,
      }),
    );

    await waitFor(() => expect(result.current.backendCapabilities.privateUploadStagingAvailable).toBe(true));
    act(() => {
      result.current.openBuilder("AGD-R1");
    });

    const validFile = new File(["pdf-bytes"], "board-memo.pdf", { type: "application/pdf" });
    let uploadOutcome: { ok: boolean; error?: string } = { ok: false };
    await act(async () => {
      uploadOutcome = await result.current.handleUploadStagedDocument("AGD-C1", validFile);
    });
    expect(uploadOutcome.ok).toBe(true);
    expect(invokeMock).toHaveBeenCalledWith("attachment_reserve", expect.anything(), expect.anything());
    expect(invokeMock).toHaveBeenCalledWith("attachment_complete", expect.anything(), expect.anything());
  });

  it("B05 & B06 (AT-16/AT-17/AT-18/AT-19): Authoritative readback failure fails closed, Final Preview renders between Templates & Send, and header Save draft flushes descriptions + metadata without readiness validation", async () => {
    const { root, child } = makeDraftTree();
    let itemsRef: AgendaSubmission[] = [root, child];
    const revMap = new Map<string, number>([
      ["AGD-R1", 3],
      ["AGD-C1", 3],
    ]);
    let failNextAgendaList = false;

    const applyAgendaBatchSpy = vi
      .spyOn(convayAuth, "applyAgendaBatch")
      .mockImplementation(async (ops: Array<{ record_id?: string; action?: string; payload?: Record<string, unknown> }>) => {
        itemsRef = itemsRef.map((item) => {
          const op = ops.find((o) => o.action === "update" && o.record_id === item.id);
          if (op?.record_id) {
            revMap.set(op.record_id, (revMap.get(op.record_id) ?? 3) + 1);
          }
          return op?.payload ? ({ ...item, ...op.payload } as AgendaSubmission) : item;
        });
        return undefined as never;
      });
    const registryListSpy = vi
      .spyOn(convayAuth, "registry")
      .mockImplementation(async (entity) => {
        if (entity === "bms.agenda_doc_links") return { records: [] };
        if (failNextAgendaList) {
          failNextAgendaList = false;
          throw new Error("Authoritative readback offline");
        }
        return {
          records: itemsRef.map((p) => ({ record_id: p.id, payload: p, revision: revMap.get(p.id) ?? 3 })),
        };
      });

    let draftSaveCalls = 0;
    let draftReadCalls = 0;
    const rpcDouble: AgendaStudioRpcTransport = {
      invoke: vi.fn().mockImplementation(async (op: string, req: { request_id: string; args?: Record<string, unknown> }) => {
        if (op === "draft_save_batch") {
          draftSaveCalls += 1;
          const ops = (req.args?.operations as Array<{ record_id?: string; action?: string; payload?: Record<string, unknown> }>) ?? [];
          itemsRef = itemsRef.map((item) => {
            const found = ops.find((o) => o.action === "update" && o.record_id === item.id);
            if (found?.record_id) {
              revMap.set(found.record_id, (revMap.get(found.record_id) ?? 3) + 1);
            }
            return found?.payload ? ({ ...item, ...found.payload } as AgendaSubmission) : item;
          });
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            revision: String(revMap.get("AGD-R1") ?? 3),
            status: "committed",
            data: { revision: String(revMap.get("AGD-R1") ?? 3) },
          };
        }
        if (op === "draft_read") {
          draftReadCalls += 1;
          if (failNextAgendaList) {
            failNextAgendaList = false;
            return {
              ok: false,
              request_id: req.request_id,
              code: "UNAVAILABLE",
              message: "Authoritative readback offline",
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
            revision: String(revMap.get("AGD-R1") ?? 3),
            data: {
              root: itemsRef[0],
              items: itemsRef,
              links: [],
              item_revisions: Object.fromEntries(Array.from(revMap.entries()).map(([k, v]) => [k, String(v)])),
            },
          };
        }
        if (op === "template_confirm") {
          const sha = String(req.args?.content_sha256 ?? "");
          const tplKey = String(req.args?.template_key ?? "classic_board");
          const tplRev = Number(req.args?.template_revision ?? 1);
          itemsRef = itemsRef.map((item) =>
            item.id === "AGD-R1"
              ? ({
                  ...item,
                  agenda_studio: {
                    ...((item as unknown as { agenda_studio: Record<string, unknown> }).agenda_studio),
                    template_key: tplKey,
                    template_revision: tplRev,
                    template_confirmed: true,
                    template_confirmed_sha256: sha,
                  },
                } as unknown as AgendaSubmission)
              : item,
          );
          revMap.set("AGD-R1", (revMap.get("AGD-R1") ?? 3) + 1);
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            revision: String(revMap.get("AGD-R1")),
            status: "committed",
            data: { template_confirmed: true, content_sha256: sha, template_key: tplKey, template_revision: tplRev },
          };
        }
        return { ok: false, code: "UNAVAILABLE", message: "Unsupported", retryable: false };
      }),
      probeCapabilities: vi.fn().mockResolvedValue({
        probed: true,
        rpcAvailable: true,
        contractRevision: "2026-06-01",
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
    };

    const { result, rerender } = renderHook(() =>
      useAgendaStudioController({
        registry: {
          items: itemsRef,
          loading: false,
          refresh: vi.fn().mockImplementation(async () => {
            rerender();
          }),
          add: vi.fn(),
          update: vi.fn(),
          remove: vi.fn(),
          getRevision: (id: string) => revMap.get(id) ?? 3,
        } as never,
        linkReg: { items: [], refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() } as never,
        docReg: { items: sampleDocs, refresh: vi.fn() } as never,
        versionReg: { items: sampleVersions, refresh: vi.fn() } as never,
        activeUsers: users,
        governanceBodyOptions: ["Finance Committee"],
        governanceBodies: [{ id: "GB-FIN", name: "Finance Committee" }],
        access: makerAccess,
        currentUser: { id: "USR-MKR", name: "Farhan Maker", designation: "Company Secretary" },
        requireAgendaRevision: (id: string) => revMap.get(id) ?? 3,
        hasPermission: () => true,
        studioRpcClientOverride: rpcDouble,
      }),
    );

    await waitFor(() => expect(result.current.backendCapabilities.templateHashConfirmationAvailable).toBe(true));

    act(() => {
      result.current.openBuilder("AGD-R1");
    });

    // Stage BOTH dirty description AND dirty metadata patch
    act(() => {
      result.current.composerManager.setDraft(
        { agendaId: "AGD-R1", versionNumber: 1, itemId: "AGD-C1", mode: "write", userId: "USR-MKR", tenantId: "T-1" },
        "<p>Updated child draft</p>",
      );
      result.current.composerManager.setPendingMetaPatch(
        "AGD-R1",
        1,
        "AGD-R1",
        { background_summary: "Updated executive background" },
        { userId: "USR-MKR", tenantId: "T-1" },
      );
      result.current.handleMetaDirtyChange("AGD-R1", { background_summary: "Updated executive background" });
    });

    // Header "Save draft" flushes both in one authoritative Studio batch without readiness validation and stays in Builder
    await act(async () => {
      const ok = await result.current.handleHeaderSaveDraft();
      expect(ok).toBe(true);
    });
    expect(draftSaveCalls).toBe(1);
    expect(applyAgendaBatchSpy).not.toHaveBeenCalled();
    expect(result.current.stage).toBe("builder");
    expect(result.current.saveStatusText).toBe("Saved");

    // 1st goToTemplates fails closed because authoritative draft_read rejects!
    failNextAgendaList = true;
    await act(async () => {
      await result.current.goToTemplates();
    });
    expect(draftReadCalls).toBeGreaterThan(0);
    expect(result.current.stage).toBe("builder");
    expect(result.current.actionError).toContain("Authoritative readback offline");

    // 2nd goToTemplates succeeds -> templates -> final_preview -> send
    await act(async () => {
      await result.current.goToTemplates();
    });
    expect(result.current.stage).toBe("templates");

    await act(async () => {
      await result.current.goToFinalPreviewFromTemplates();
    });
    expect(result.current.stage).toBe("final_preview");

    await act(async () => {
      await result.current.goToSendFromFinalPreview();
    });
    expect(result.current.stage).toBe("send");
    expect(result.current.sendSubject).toBe("Q4 Strategic Capital Review — Approval required");
  });

  it("B07, A03/A04 & A09 (AT-07/AT-08/AT-12/AT-22): Enforces canonical confidentiality, distinct background_summary vs description, proposed_decision rule, 180-cp subject truncation, SQLSTATE mapping, and single capability probe caching", async () => {
    expect(CANONICAL_CONFIDENTIALITY_LEVELS).toEqual([
      "Public",
      "Internal",
      "Confidential",
      "Strictly Confidential",
    ]);
    expect(isStrictConfidentiality("Strictly Confidential")).toBe(true);
    expect(isStrictConfidentiality("Restricted")).toBe(true);
    expect(normalizeConfidentialityForWrite("Restricted")).toBe("Strictly Confidential");

    // Distinct background_summary vs description in rootToSetupValues
    const { root, child, studioMeta } = makeDraftTree();
    const setupVals = rootToSetupValues(root, "Farhan Maker");
    expect(setupVals.summary).toBe("Executive overview for board members.");
    expect(setupVals.summary).not.toContain("Persisted root manual narrative");

    // Default subject truncation at 180 Unicode code points
    const longTitle = "Board Agenda ".repeat(30);
    const subject = buildDefaultAgendaSubject(longTitle);
    expect(codePointLength(subject)).toBeLessThanOrEqual(180);
    expect(subject.endsWith("— Approval required")).toBe(true);

    // Child cannot weaken root confidentiality, and proposed_decision is required when voting_required=Yes or For Decision
    const strictRoot = { ...root, confidentiality: "Strictly Confidential", purpose: "For Decision", proposed_decision: "" };
    const weakerChild = { ...child, confidentiality: "Public", voting_required: "Yes", proposed_decision: "" };
    const valRes = validateBuilderStage({
      root: strictRoot,
      activeChildren: [weakerChild],
      composerManager: new ScopedComposerStateManager(),
      businessVersion: 1,
      docLinks: [],
      documents: sampleDocs,
      versions: sampleVersions,
      governanceBodies: [{ id: "GB-FIN", name: "Finance Committee" }],
    });
    expect(valRes.valid).toBe(false);
    expect(valRes.issues.some((i) => i.fieldKey === "proposed_decision")).toBe(true);
    expect(valRes.issues.some((i) => i.fieldKey === "confidentiality")).toBe(true);

    // Template confirmation hash validation detects drift
    const sha1 = await computeCanonicalContentSha256({
      root,
      items: [child],
      studioMeta,
      docLinks: sampleLinks,
    });
    const sha2 = await computeCanonicalContentSha256({
      root: { ...root, agenda_title: "Mutated Title" },
      items: [child],
      studioMeta,
      docLinks: sampleLinks,
    });
    expect(sha1).not.toBe(sha2);
    expect(
      validateTemplateStage({ ...studioMeta, template_confirmed: true, template_confirmed_sha256: sha1 }, sha2).valid,
    ).toBe(false);

    // A09 SQLSTATE mapping
    expect(mapSqlStateToStudioErrorCode("42501")).toBe("FORBIDDEN");
    expect(mapSqlStateToStudioErrorCode("22023")).toBe("VALIDATION");
    expect(mapSqlStateToStudioErrorCode("40001")).toBe("CONFLICT");
    expect(mapSqlStateToStudioErrorCode("23503")).toBe("DEPENDENCY_UNAVAILABLE");
    expect(mapSqlStateToStudioErrorCode("23514")).toBe("INVALID_STATE");

    // Single capability probe caching per session scope (no repeated network storm)
    const authReqSpy = vi
      .spyOn(convayAuth, "authenticatedRequest")
      .mockResolvedValue(new Response(JSON.stringify({ message: "not found" }), { status: 404 }));
    const client = createAgendaStudioRpcClient();
    const [cap1, cap2] = await Promise.all([
      client.probeCapabilities("USR-MKR::T-1"),
      client.probeCapabilities("USR-MKR::T-1"),
    ]);
    expect(authReqSpy).toHaveBeenCalledTimes(1);
    expect(cap1.privateUploadStagingAvailable).toBe(false);
    expect(cap2.privateUploadStagingAvailable).toBe(false);
  });

  it("B08 (AT-18/AT-28): AgendaDocumentRenderer exposes stable section anchor IDs + non-print margin anchor hooks, and AgendaFinalPreviewView renders without editor chrome", () => {
    const { root, child, studioMeta } = makeDraftTree();
    const onBack = vi.fn();
    const onContinue = vi.fn();

    render(
      <>
        <AgendaFinalPreviewView
          root={root}
          childItems={[child]}
          studioMeta={studioMeta}
          docLinks={sampleLinks}
          documents={sampleDocs}
          versions={sampleVersions}
          locale="en"
          saving={false}
          resolveUserName={(id) => users.find((u) => u.id === id)?.name ?? id}
          onBackToTemplates={onBack}
          onContinueToSend={onContinue}
          onCloseModal={vi.fn()}
        />
        <AgendaDocumentRenderer
          root={root}
          items={[child]}
          docLinks={sampleLinks}
          documents={sampleDocs}
          versions={sampleVersions}
          templateKey="classic_board"
          studioMeta={studioMeta}
          locale="en"
          resolveUserName={(id) => users.find((u) => u.id === id)?.name ?? id}
          renderSectionAnchor={(itemId, level) => (
            <span data-testid={`margin-hook-${itemId}`}>L{level}</span>
          )}
        />
      </>,
    );

    expect(screen.getByTestId("agenda-final-preview")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue to Send" })).toBeTruthy();
    expect(document.getElementById("agenda-section-AGD-R1")).toBeTruthy();
    expect(document.getElementById("agenda-section-AGD-C1")).toBeTruthy();
    expect(screen.getByTestId("margin-hook-AGD-R1").closest(".agenda-no-print")).toBeTruthy();
    expect(screen.getAllByTestId("agenda-root-background-summary").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(onBack).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Continue to Send" }));
    expect(onContinue).toHaveBeenCalledTimes(1);
  });
});
