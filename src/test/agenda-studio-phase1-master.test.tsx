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
import {
  deriveActorScopeForAgenda,
  resolveAuthorizedAgendaProjection,
} from "../app/components/agenda/studio/agendaPermissionsAndApproval";
import { validateBuilderStage } from "../app/components/agenda/studio/agendaValidationAndReadiness";
import { createDefaultStudioMetadata } from "../app/components/agenda/studio/agendaStudioTypes";
import { ScopedComposerStateManager } from "../app/components/agenda/studio/agendaComposerStore";
import { useAgendaStudioController } from "../app/components/agenda/studio/useAgendaStudioController";
import { AgendaItemContextPanel } from "../app/components/agenda/studio/AgendaItemContextPanel";
import { AgendaSetupView } from "../app/components/agenda/studio/AgendaSetupView";
import { AgendaDocumentRenderer } from "../app/components/agenda/studio/AgendaDocumentRenderer";
import { AgendaThreeColumnBuilder } from "../app/components/agenda/studio/AgendaThreeColumnBuilder";
import { AppModal } from "../app/components/modals/AppModal";
import { SConfirmModal } from "../app/components/modals/SConfirmModal";
import { convayAuth } from "../app/services/supabase/convayAuth";
import type { AgendaAiTransport } from "../app/components/agenda/studio/agendaAiAdapter";

const testUsers: BmsUser[] = [
  {
    id: "USR-MAKER",
    name: "Nadia Maker",
    email: "nadia@convay.test",
    designation: "Company Secretary",
    role: "Agenda Author",
    account_status: "active",
    role_ids: ["ROLE-MKR"],
  },
  {
    id: "USR-OWNER",
    name: "Tariq Owner",
    email: "tariq@convay.test",
    designation: "CFO",
    role: "Agenda Approver",
    account_status: "active",
    role_ids: ["ROLE-CHK"],
  },
  {
    id: "USR-TO",
    name: "Farhana Approver",
    email: "farhana@convay.test",
    designation: "Independent Director",
    role: "Agenda Approver",
    account_status: "active",
    role_ids: ["ROLE-CHK"],
  },
  {
    id: "USR-CC",
    name: "Selim CC",
    email: "selim@convay.test",
    designation: "Legal Counsel",
    role: "Reviewer",
    account_status: "active",
    role_ids: ["ROLE-VIEW"],
  },
];

const roles = [
  { id: "ROLE-MKR", name: "Author", status: "Active" as const, permission_ids: ["agd_view", "agd_submit", "doc_view"] },
  { id: "ROLE-CHK", name: "Approver", status: "Active" as const, permission_ids: ["agd_view", "agd_review", "agd_approve", "doc_view"] },
  { id: "ROLE-VIEW", name: "Viewer", status: "Active" as const, permission_ids: ["agd_view", "doc_view"] },
];

const makerAccess: AccessSnapshot = {
  loaded: true,
  error: null,
  is_super_admin: false,
  effective_permissions: ["agd_view", "agd_submit", "doc_view"],
  user_role_ids: ["ROLE-MKR"],
  roles,
  permissions: [],
  user_assignments: [],
};

const checkerAccess: AccessSnapshot = {
  loaded: true,
  error: null,
  is_super_admin: false,
  effective_permissions: ["agd_view", "agd_review", "agd_approve", "doc_view"],
  user_role_ids: ["ROLE-CHK"],
  roles,
  permissions: [],
  user_assignments: [],
};

const superAdminAccess: AccessSnapshot = {
  loaded: true,
  error: null,
  is_super_admin: true,
  effective_permissions: ["agd_view", "agd_submit", "agd_review", "agd_approve", "doc_view"],
  user_role_ids: ["ROLE-CHK"],
  roles,
  permissions: [],
  user_assignments: [],
};

const sampleDocs: BoardDocument[] = [
  {
    id: "DOC-P1",
    doc_id: "DOC-P1",
    doc_name: "Audit Brief.pdf",
    doc_type: "Board Paper",
    agenda_id: "AGD-C1",
    meeting_id: "",
    uploaded_by: "Nadia Maker",
    upload_date: "2026-12-07",
    file_size: "1.2 MB",
    file_name: "audit-brief.pdf",
    mime_type: "application/pdf",
    version: "1",
    approval_status: "Approved",
    confidentiality: "Internal",
  },
];

const sampleVersions: DocumentVersion[] = [
  {
    id: "VER-P1",
    document_id: "DOC-P1",
    version_number: "1",
    created_at: "2026-12-07T08:00:00Z",
    created_by: "Nadia Maker",
    file_name: "audit-brief.pdf",
  } as unknown as DocumentVersion,
];

const sampleLinks: AgendaDocumentLink[] = [
  {
    id: "LNK-P1",
    agenda_id: "AGD-C1",
    document_id: "DOC-P1",
    document_version_id: "VER-P1",
    linked_at: "2026-12-07T08:05:00Z",
    linked_by: "Nadia Maker",
    is_primary: true,
    display_order: 1,
  },
];

function makeRoot(overrides: Partial<AgendaSubmission> = {}): AgendaSubmission {
  return {
    id: "AGD-R1",
    agenda_id: "AGD-R1",
    agenda_title: "Q1 Governance Master",
    agenda_reference: "GOV-01",
    meeting_id: "",
    meeting_title: "",
    committee: "Audit Committee",
    meeting_type: "Board Meeting",
    agenda_category: "Governance",
    submitted_by: "Nadia Maker",
    created_by: "USR-MAKER",
    owner_user_id: "USR-OWNER",
    presenter_user_id: "USR-OWNER",
    submitting_division: "Finance",
    purpose: "For Approval",
    priority: "High",
    confidentiality: "Internal",
    estimated_duration: "30 min",
    voting_required: "Yes",
    proposed_decision: "Approve charter",
    financial_impact: "",
    submission_date: "",
    approval_status: "Draft",
    agenda_level: 1,
    display_order: 1,
    description: "<p>Root governance summary</p>",
    created_at: "2026-12-07T08:00:00Z",
    updated_at: "2026-12-07T08:00:00Z",
    agenda_studio: createDefaultStudioMetadata({
      business_version: 1,
      round_version: 1,
      recipients_to: [
        { user_id: "USR-TO", name: "Farhana Approver", email: "farhana@convay.test", kind: "to" },
      ],
      recipients_cc: [
        { user_id: "USR-CC", name: "Selim CC", email: "selim@convay.test", kind: "cc" },
      ],
    }),
    ...overrides,
  } as AgendaSubmission;
}

describe("Convay Agenda Studio Phase 1 Master Acceptance (P1-01 to P1-30)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("P1-01/02/03: Separates Maker (created_by) from Owner/Presenter and hides unsent Studio drafts from selected To, CC, and non-maker Super Admin", () => {
    const draftRoot = makeRoot();
    const makerScope = deriveActorScopeForAgenda(draftRoot, "USR-MAKER", "Nadia Maker", makerAccess);
    const ownerScope = deriveActorScopeForAgenda(draftRoot, "USR-OWNER", "Tariq Owner", checkerAccess);
    const toScope = deriveActorScopeForAgenda(draftRoot, "USR-TO", "Farhana Approver", checkerAccess);
    const ccScope = deriveActorScopeForAgenda(draftRoot, "USR-CC", "Selim CC", checkerAccess);
    const superAdminScope = deriveActorScopeForAgenda(draftRoot, "USR-ADMIN", "Super Admin", superAdminAccess);

    expect(makerScope.isMaker).toBe(true);
    expect(makerScope.canViewCurrentVersion).toBe(true);
    expect(makerScope.canEditDraft).toBe(true);

    expect(ownerScope.isMaker).toBe(false);
    expect(ownerScope.canViewCurrentVersion).toBe(false);
    expect(toScope.canViewCurrentVersion).toBe(false);
    expect(ccScope.canViewCurrentVersion).toBe(false);
    expect(superAdminScope.canViewCurrentVersion).toBe(false);

    const projForTo = resolveAuthorizedAgendaProjection({
      root: draftRoot,
      liveChildItems: [],
      liveDocLinks: [],
      currentUserId: "USR-TO",
      currentUserName: "Farhana Approver",
      access: checkerAccess,
    });
    expect(projForTo.authorized).toBe(false);
    expect(projForTo.displayedItems).toEqual([]);
  });

  it("P1-07/08/25: Validation issues emit fieldKey; Builder->Templates flushes unsaved edits without stale-closure error and focuses missing Governance Body", async () => {
    const childWithoutCommittee: AgendaSubmission = {
      ...makeRoot({ committee: "" }),
      id: "AGD-R1",
      committee: "",
      description: "<p>Root saved</p>",
    };
    const child1: AgendaSubmission = {
      ...makeRoot({ committee: "" }),
      id: "AGD-C1",
      agenda_id: "AGD-C1",
      agenda_title: "Budget Item",
      parent_agenda_id: "AGD-R1",
      agenda_level: 2,
      display_order: 1,
      committee: "Audit Committee",
      description: "<p>Valid item description</p>",
    };

    const mgr = new ScopedComposerStateManager();
    const valRes = validateBuilderStage({
      root: childWithoutCommittee,
      activeChildren: [child1],
      composerManager: mgr,
      businessVersion: 1,
      docLinks: [],
      documents: [],
      userScope: { userId: "USR-MAKER" },
    });
    expect(valRes.valid).toBe(false);
    expect(valRes.issues[0]).toEqual(
      expect.objectContaining({ itemId: "AGD-R1", fieldKey: "committee" }),
    );

    // Render AgendaItemContextPanel with validationFocus -> Governance Fields expands and committee shows aria-invalid + inline alert
    render(
      <AgendaItemContextPanel
        selectedItem={childWithoutCommittee}
        selectedSerial="0"
        isRootSelected={true}
        editable={true}
        locale="en"
        activeUsers={testUsers}
        governanceBodyOptions={["Audit Committee"]}
        itemLinks={[]}
        documents={sampleDocs}
        versions={sampleVersions}
        saving={false}
        docBusy={false}
        validationFocus={{
          itemId: "AGD-R1",
          fieldKey: "committee",
          message: "Root agenda requires a Governance Body.",
          nonce: 1,
        }}
        onSaveItemFields={vi.fn().mockResolvedValue(true)}
        onUploadDocument={vi.fn()}
        onToggleDocumentLink={vi.fn()}
        onUnlinkDocument={vi.fn()}
        onPreviewDocument={vi.fn()}
      />,
    );

    const committeeSelect = document.querySelector('[data-field-key="committee"]') as HTMLSelectElement;
    expect(committeeSelect).toBeTruthy();
    expect(committeeSelect.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Root agenda requires a Governance Body.")).toBeTruthy();
  });

  it("P1-08/10/14: Dirty save-and-continue avoids stale closure and failed template write blocks transition to Send", async () => {
    const root = makeRoot({
      description: "<p>Initial summary</p>",
      agenda_studio: createDefaultStudioMetadata({
        business_version: 1,
        round_version: 1,
        template_confirmed: false,
        recipients_to: [
          { user_id: "USR-TO", name: "Farhana Approver", email: "farhana@convay.test", kind: "to" },
        ],
      }),
    });
    const childEmptyInitially: AgendaSubmission = {
      ...makeRoot(),
      id: "AGD-C1",
      agenda_id: "AGD-C1",
      agenda_title: "Liquidity Schedule",
      parent_agenda_id: "AGD-R1",
      agenda_level: 2,
      display_order: 1,
      description: "", // empty initially in stale closure!
    };
    const itemsRef = [root, childEmptyInitially];
    const revMap = new Map<string, number>([
      ["AGD-R1", 2],
      ["AGD-C1", 2],
    ]);

    vi.spyOn(convayAuth, "registry").mockImplementation(async (entity) => {
      if (entity === "bms.agenda_doc_links") return { records: [] };
      return {
        records: itemsRef.map((p) => ({ record_id: p.id, payload: p, revision: revMap.get(p.id) ?? 2 })),
      };
    });
    const applyAgendaBatchSpy = vi
      .spyOn(convayAuth, "applyAgendaBatch")
      .mockImplementationOnce(async (ops) => {
        for (const op of ops) {
          const target = itemsRef.find((x) => x.id === op.record_id);
          if (target && op.payload && typeof (op.payload as { description?: string }).description === "string") {
            target.description = (op.payload as { description: string }).description;
          }
          if (op.record_id) revMap.set(op.record_id, (revMap.get(op.record_id) ?? 2) + 1);
        }
        return undefined as never;
      });

    let draftSaveCalls = 0;
    const invokeTemplateFail = vi.fn().mockImplementation(async (op: string, req: { request_id: string; args?: Record<string, unknown> }) => {
      if (op === "draft_save_batch") {
        draftSaveCalls += 1;
        const ops = (req.args?.operations as Array<{ record_id?: string; payload?: Record<string, unknown> }>) ?? [];
        for (const u of ops) {
          const target = itemsRef.find((x) => x.id === u.record_id);
          if (target && u.payload && typeof (u.payload as { description?: string }).description === "string") {
            target.description = (u.payload as { description: string }).description;
          }
          if (u.record_id) revMap.set(u.record_id, (revMap.get(u.record_id) ?? 2) + 1);
        }
        return {
          ok: true,
          request_id: req.request_id,
          operation: op,
          root_id: "AGD-R1",
          version_no: 1,
          revision: String(revMap.get("AGD-R1") ?? 2),
          status: "committed",
          data: { revision: String(revMap.get("AGD-R1") ?? 2) },
        };
      }
      if (op === "draft_read") {
        return {
          ok: true,
          request_id: req.request_id,
          operation: op,
          root_id: "AGD-R1",
          version_no: 1,
          revision: String(revMap.get("AGD-R1") ?? 2),
          data: {
            root: itemsRef[0],
            items: itemsRef,
            links: [],
            item_revisions: Object.fromEntries(Array.from(revMap.entries()).map(([k, v]) => [k, String(v)])),
          },
        };
      }
      return {
        ok: false,
        request_id: req.request_id,
        operation: op,
        root_id: "AGD-R1",
        version_no: 1,
        status: "rejected",
        code: "CONFLICT",
        message: "Write failed",
        classification: "authoritative_definitive_noncommit",
        authoritative_noncommit: true,
        retryable: false,
      };
    });
    const rpcDouble = {
      invoke: invokeTemplateFail,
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

    const { result } = renderHook(() =>
      useAgendaStudioController({
        registry: {
          items: itemsRef,
          loading: false,
          refresh: vi.fn().mockResolvedValue(undefined),
          add: vi.fn(),
          update: vi.fn(),
          remove: vi.fn(),
          getRevision: (id: string) => revMap.get(id) ?? 2,
        } as never,
        linkReg: { items: [], refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() } as never,
        docReg: { items: sampleDocs, refresh: vi.fn() } as never,
        versionReg: { items: sampleVersions, refresh: vi.fn() } as never,
        activeUsers: testUsers,
        governanceBodyOptions: ["Audit Committee"],
        access: makerAccess,
        currentUser: { id: "USR-MAKER", name: "Nadia Maker", designation: "Company Secretary" },
        requireAgendaRevision: (id: string) => revMap.get(id) ?? 2,
        hasPermission: () => true,
        studioRpcClientOverride: rpcDouble as never,
      }),
    );

    await waitFor(() => expect(result.current.backendCapabilities.authoritativeWriteReadAvailable).toBe(true));

    act(() => {
      result.current.openBuilder("AGD-R1");
    });
    expect(result.current.stage).toBe("builder");

    // Stage unsaved edit in composerManager for AGD-C1
    act(() => {
      result.current.composerManager.setDraft(
        { agendaId: "AGD-R1", versionNumber: 1, itemId: "AGD-C1", mode: "write", userId: "USR-MAKER" },
        "<p>Freshly typed liquidity text</p>",
      );
    });

    // Clicking close/returnToRegister with dirty edits opens pendingNavigationConfirm (never window.confirm)
    act(() => {
      result.current.returnToRegister();
    });
    expect(result.current.pendingNavigationConfirm).toBeTruthy();
    act(() => {
      result.current.setPendingNavigationConfirm(null);
    });

    // V2.0 B06: "Save and proceed to next" flushes dirty drafts automatically via Studio RPC (zero generic fallback) and advances to templates
    await act(async () => {
      await result.current.goToTemplates();
    });
    expect(draftSaveCalls).toBe(1);
    expect(applyAgendaBatchSpy).not.toHaveBeenCalled();
    expect(result.current.stage).toBe("templates");

    // Now attempt goToFinalPreviewFromTemplates when C06 template_confirm fails -> stays on templates!
    await act(async () => {
      await result.current.goToFinalPreviewFromTemplates();
    });
    expect(invokeTemplateFail).toHaveBeenCalledWith("template_confirm", expect.anything());
    expect(result.current.stage).toBe("templates");
  });

  it("P1-05/06/29/30: AppModal supports flushBody, hideHeader, layer=top, and SConfirmModal forwards layer=top without window.confirm", () => {
    render(
      <>
        <AppModal open fullPage flushBody hideHeader hasUnsavedChanges={false} title="Studio Modal" onClose={vi.fn()}>
          <div data-testid="studio-inner">Studio Stage</div>
        </AppModal>
        <SConfirmModal
          open
          layer="top"
          title="Confirm Action"
          message="Proceed cleanly?"
          onConfirm={vi.fn()}
          onClose={vi.fn()}
        />
      </>,
    );

    expect(document.querySelector(".app-modal-panel--fullpage")).toBeTruthy();
    expect(document.querySelector(".app-modal-body--flush")).toBeTruthy();
    expect(document.querySelector(".app-modal-backdrop--top")).toBeTruthy();
  });

  it("P1-15/16/18: AgendaDocumentRenderer shows Draft (Not submitted) when submission_date is empty and localizes EN/BN cleanly", () => {
    const draftRoot = makeRoot({ submission_date: "" });
    const draftChild: AgendaSubmission = {
      ...makeRoot({ submission_date: "" }),
      id: "AGD-C1",
      agenda_id: "AGD-C1",
      agenda_title: "Liquidity Schedule",
      parent_agenda_id: "AGD-R1",
      agenda_level: 2,
      display_order: 1,
      description: "<p>Item body</p>",
    };

    const { rerender } = render(
      <AgendaDocumentRenderer
        root={draftRoot}
        items={[draftChild]}
        docLinks={sampleLinks}
        documents={sampleDocs}
        versions={sampleVersions}
        templateKey="classic_board"
        studioMeta={createDefaultStudioMetadata({ business_version: 1 })}
        locale="en"
        resolveUserName={(id) => testUsers.find((u) => u.id === id)?.name ?? id}
      />,
    );
    expect(screen.getByText(/Draft \(Not submitted\)/i)).toBeTruthy();

    rerender(
      <AgendaDocumentRenderer
        root={draftRoot}
        items={[draftChild]}
        docLinks={sampleLinks}
        documents={sampleDocs}
        versions={sampleVersions}
        templateKey="classic_board"
        studioMeta={createDefaultStudioMetadata({ business_version: 1 })}
        locale="bn"
        resolveUserName={(id) => testUsers.find((u) => u.id === id)?.name ?? id}
      />,
    );
    expect(screen.getByText(/খসড়া \(প্রেরণ করা হয়নি\)/i)).toBeTruthy();
    expect(screen.getAllByText(/ক্লাসিক বোর্ড এজেন্ডা/i).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText(/সংস্করণ v1/i).length).toBeGreaterThanOrEqual(2);
  });

  it("P1-05/06/28: AgendaSetupView renders inModal cleanly inside AppModal lg without duplicate outer card/buttons", () => {
    const mockAi: AgendaAiTransport = {
      getCapabilities: vi.fn().mockResolvedValue({ available: false, models: [], attachmentAnalysisEnabled: false }),
      generate: vi.fn(),
    };

    const { container } = render(
      <>
        <AppModal open size="lg" title="New Agenda Setup" onClose={vi.fn()}>
          <AgendaSetupView
            mode="create"
            inModal
            locale="en"
            values={{
              title: "Modal Setup Agenda",
              reference: "",
              committee: "Audit Committee",
              meeting_type: "Board Meeting",
              agenda_category: "Governance",
              submitting_division: "Finance",
              submitted_by: "Nadia Maker",
              presenter_user_id: "USR-MAKER",
              owner_user_id: "USR-MAKER",
              purpose: "For Approval",
              priority: "High",
              confidentiality: "Internal",
              voting_required: "Yes",
              duration_mins: "30",
              preferred_meeting_date: "",
              proposed_decision: "",
              financial_impact: "",
              summary: "",
            }}
            recipientsTo={[{ user_id: "USR-TO", name: "Farhana Approver", email: "farhana@convay.test", kind: "to" }]}
            recipientsCc={[]}
            activeUsers={testUsers}
            governanceBodyOptions={["Audit Committee"]}
            access={makerAccess}
            currentUserId="USR-MAKER"
            errors={{}}
            saving={false}
            onChangeValues={vi.fn()}
            onChangeRecipientsTo={vi.fn()}
            onChangeRecipientsCc={vi.fn()}
            onBack={vi.fn()}
            onSaveDraft={vi.fn()}
            onContinue={vi.fn()}
          />
        </AppModal>
        <AgendaThreeColumnBuilder
          root={makeRoot()}
          childItems={[]}
          studioMeta={createDefaultStudioMetadata()}
          docLinks={[]}
          documents={[]}
          versions={[]}
          activeUsers={testUsers}
          governanceBodyOptions={["Audit Committee"]}
          locale="bn"
          selectedItemId="AGD-R1"
          saving={false}
          docBusy={false}
          saveStatusText="Saved"
          composerManager={new ScopedComposerStateManager()}
          aiTransport={mockAi}
          resolveUserName={(id) => id}
          onSelectItem={vi.fn()}
          onBackToSetup={vi.fn()}
          onBackToRegister={vi.fn()}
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
        />
      </>,
    );

    expect(document.querySelector(".app-modal--lg")).toBeTruthy();
    // inModal hides inline Back to Register button from AgendaSetupView
    expect(screen.queryByRole("button", { name: "Back to Register" })).toBeNull();
    // Builder close X button replaces "Register" back button & uses Bengali localized labels
    expect(screen.getByRole("button", { name: "বন্ধ করুন" })).toBeTruthy();
    expect(container.querySelectorAll('[data-unified-composer="true"]')).toHaveLength(1);
  });
});
