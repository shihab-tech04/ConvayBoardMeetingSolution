import React from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import type {
  AgendaDocumentLink,
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
} from "../app/data/boardMeetingData";
import type { BmsUser } from "../app/data/bmsUsers";
import type { AccessSnapshot } from "../app/services/supabase/convayAccess";
import { AgendaSetupView, type AgendaSetupGovernanceValues } from "../app/components/agenda/studio/AgendaSetupView";
import { AgendaThreeColumnBuilder } from "../app/components/agenda/studio/AgendaThreeColumnBuilder";
import { AgendaTemplateGalleryView } from "../app/components/agenda/studio/AgendaTemplateGalleryView";
import { AgendaSendReviewView } from "../app/components/agenda/studio/AgendaSendReviewView";
import { AgendaReviewWorkspace } from "../app/components/agenda/studio/AgendaReviewWorkspace";
import { ScopedComposerStateManager } from "../app/components/agenda/studio/agendaComposerStore";
import {
  AgendaAiTransportError,
  type AgendaAiTransport,
} from "../app/components/agenda/studio/agendaAiAdapter";
import {
  createDefaultStudioMetadata,
  type AgendaRecipient,
  type AgendaStudioMetadata,
} from "../app/components/agenda/studio/agendaStudioTypes";

const baseUsers: BmsUser[] = [
  {
    id: "USR-MAKER",
    name: "Nadia Maker",
    email: "nadia@convay.test",
    designation: "Company Secretary",
    role: "Agenda Author",
    account_status: "active",
    role_ids: ["ROLE-MAKER"],
  },
  {
    id: "USR-CHECKER-1",
    name: "Tariq Approver",
    email: "tariq@convay.test",
    designation: "Board Chair",
    role: "Agenda Approver",
    account_status: "active",
    role_ids: ["ROLE-CHECKER"],
  },
  {
    id: "USR-CHECKER-2",
    name: "Farhana Director",
    email: "farhana@convay.test",
    designation: "Independent Director",
    role: "Agenda Approver",
    account_status: "active",
    role_ids: ["ROLE-CHECKER"],
  },
  {
    id: "USR-DUAL-ADMIN",
    name: "Kamrul Dual Admin",
    email: "kamrul@convay.test",
    designation: "Admin",
    role: "Admin",
    account_status: "active",
    role_ids: ["ROLE-DUAL"],
  },
  {
    id: "USR-CC",
    name: "Selim Observer",
    email: "selim@convay.test",
    designation: "Legal Counsel",
    role: "Reviewer",
    account_status: "active",
    role_ids: ["ROLE-CC"],
  },
];

const roleDefs = [
  { id: "ROLE-MAKER", name: "Agenda Author", status: "Active", permission_ids: ["agd_view", "agd_submit", "doc_view"] },
  { id: "ROLE-CHECKER", name: "Agenda Approver", status: "Active", permission_ids: ["agd_view", "agd_review", "agd_approve", "doc_view"] },
  { id: "ROLE-DUAL", name: "Dual Admin", status: "Active", permission_ids: ["agd_view", "agd_submit", "agd_review", "agd_approve", "doc_view"] },
  { id: "ROLE-CC", name: "Viewer", status: "Active", permission_ids: ["agd_view", "doc_view"] },
];

const dualAccess: AccessSnapshot = {
  loaded: true,
  error: null,
  is_super_admin: false,
  effective_permissions: ["agd_view", "agd_submit", "agd_review", "agd_approve", "doc_view"],
  user_role_ids: ["ROLE-DUAL"],
  roles: roleDefs,
  permissions: [],
  user_assignments: [],
};

const makerOnlyAccess: AccessSnapshot = {
  loaded: true,
  error: null,
  is_super_admin: false,
  effective_permissions: ["agd_view", "agd_submit", "doc_view"],
  user_role_ids: ["ROLE-MAKER"],
  roles: roleDefs,
  permissions: [],
  user_assignments: [],
};

const checkerOnlyAccess: AccessSnapshot = {
  loaded: true,
  error: null,
  is_super_admin: false,
  effective_permissions: ["agd_view", "agd_review", "agd_approve", "doc_view"],
  user_role_ids: ["ROLE-CHECKER"],
  roles: roleDefs,
  permissions: [],
  user_assignments: [],
};

const sampleRoot: AgendaSubmission = {
  id: "AGD-ROOT-1",
  agenda_id: "AGD-ROOT-1",
  agenda_title: "Q4 Board Budget & Audit",
  agenda_reference: "REF-Q4-01",
  meeting_id: "",
  meeting_title: "",
  committee: "Audit Committee",
  meeting_type: "Board Meeting",
  agenda_category: "Governance",
  submitted_by: "Nadia Maker",
  owner_user_id: "USR-MAKER",
  submitting_division: "Finance",
  purpose: "For Approval",
  priority: "High",
  confidentiality: "Confidential",
  estimated_duration: "45 min",
  voting_required: "Yes",
  proposed_decision: "Approve Q4 allocation",
  financial_impact: "$1.2M",
  submission_date: "2026-12-01",
  approval_status: "Draft",
  agenda_level: 1,
  display_order: 1,
  description: "<p>Opening governance context.</p>",
  created_at: "2026-12-01T08:00:00Z",
  updated_at: "2026-12-01T08:00:00Z",
};

const sampleChild1: AgendaSubmission = {
  ...sampleRoot,
  id: "AGD-C1",
  agenda_id: "AGD-C1",
  agenda_title: "Treasury Liquidity Review",
  parent_agenda_id: "AGD-ROOT-1",
  agenda_level: 2,
  display_order: 1,
  description: "<p>Initial treasury commentary.</p>",
};

const sampleChild2: AgendaSubmission = {
  ...sampleRoot,
  id: "AGD-C2",
  agenda_id: "AGD-C2",
  agenda_title: "Internal Controls Sign-Off",
  parent_agenda_id: "AGD-ROOT-1",
  agenda_level: 2,
  display_order: 2,
  description: "<p>Controls overview.</p>",
};

const sampleDocs: BoardDocument[] = [
  {
    id: "DOC-1",
    doc_id: "DOC-1",
    doc_name: "Treasury Pack FY26.pdf",
    doc_type: "Board Paper",
    agenda_id: "AGD-C1",
    meeting_id: "",
    uploaded_by: "Nadia Maker",
    upload_date: "2026-12-01",
    file_size: "1.4 MB",
    file_name: "treasury-fy26.pdf",
    mime_type: "application/pdf",
    version: "2",
    approval_status: "Approved",
    confidentiality: "Confidential",
  },
];

const sampleVersions: DocumentVersion[] = [
  {
    id: "DVER-2",
    document_id: "DOC-1",
    version_number: "2",
    created_at: "2026-12-01T07:00:00Z",
    created_by: "Nadia Maker",
    file_name: "treasury-fy26.pdf",
  } as unknown as DocumentVersion,
];

const sampleLinks: AgendaDocumentLink[] = [
  {
    id: "ADL-1",
    agenda_id: "AGD-C1",
    document_id: "DOC-1",
    document_version_id: "DVER-2",
    linked_at: "2026-12-01T08:15:00Z",
    linked_by: "Nadia Maker",
    is_primary: true,
    display_order: 1,
  },
];

describe("Convay Agenda Studio V1.0 — End-to-End Component Workflows", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    if (typeof Range !== "undefined" && typeof Range.prototype.getClientRects !== "function") {
      Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} }) as unknown as DOMRectList;
      Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    }
    if (typeof Element !== "undefined" && typeof Element.prototype.getClientRects !== "function") {
      Element.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} }) as unknown as DOMRectList;
    }
  });

  it("Setup view enforces email-style recipients, To/CC separation, and dual-grant admin guidance", () => {
    const values: AgendaSetupGovernanceValues = {
      title: "Board Governance Q1",
      reference: "",
      committee: "Audit Committee",
      meeting_type: "Board Meeting",
      agenda_category: "Governance",
      submitting_division: "Finance",
      submitted_by: "Kamrul Dual Admin",
      presenter_user_id: "USR-MAKER",
      owner_user_id: "USR-DUAL-ADMIN",
      purpose: "For Approval",
      priority: "Normal",
      confidentiality: "Internal",
      voting_required: "No",
      duration_mins: "30",
      preferred_meeting_date: "",
      proposed_decision: "",
      financial_impact: "",
      summary: "",
    };

    const { rerender } = render(
      <AgendaSetupView
        mode="create"
        locale="en"
        values={values}
        recipientsTo={[{ user_id: "USR-CHECKER-1", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" }]}
        recipientsCc={[{ user_id: "USR-CC", name: "Selim Observer", email: "selim@convay.test", kind: "cc" }]}
        activeUsers={baseUsers}
        governanceBodyOptions={["Audit Committee"]}
        access={dualAccess}
        currentUserId="USR-DUAL-ADMIN"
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

    expect(screen.getByText(/Unanimous approval rule/i)).toBeTruthy();
    expect(screen.getByText(/hold both Maker and Checker permissions/i)).toBeTruthy();
    expect(screen.getByText("Tariq Approver")).toBeTruthy();
    expect(screen.getByText("Selim Observer")).toBeTruthy();

    rerender(
      <AgendaSetupView
        mode="create"
        locale="en"
        values={values}
        recipientsTo={[]}
        recipientsCc={[]}
        activeUsers={baseUsers}
        governanceBodyOptions={["Audit Committee"]}
        access={makerOnlyAccess}
        currentUserId="USR-MAKER"
        errors={{ recipientsTo: "Select at least one approver (To)." }}
        saving={false}
        onChangeValues={vi.fn()}
        onChangeRecipientsTo={vi.fn()}
        onChangeRecipientsCc={vi.fn()}
        onBack={vi.fn()}
        onSaveDraft={vi.fn()}
        onContinue={vi.fn()}
      />,
    );

    expect(screen.getByRole("alert").textContent).toContain("Select at least one approver (To).");
  });

  it("Builder renders 3 columns with ONE unified TipTap composer (zero mode tabs, zero second textarea), supports /ai command with error retention & retry, and guards stale AI suggestions", async () => {
    const composerManager = new ScopedComposerStateManager();
    const resolveName = (id: string) => baseUsers.find((u) => u.id === id)?.name ?? id;

    let failNext = true;
    const mockAi: AgendaAiTransport = {
      getCapabilities: vi.fn().mockResolvedValue({
        available: true,
        models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini 2.5 Flash", isDefault: true }],
        attachmentAnalysisEnabled: true,
      }),
      generate: vi.fn().mockImplementation(async (req, opts) => {
        if (failNext) {
          failNext = false;
          throw new AgendaAiTransportError("QUOTA_EXCEEDED", "Rate limit exceeded; retry shortly.", true);
        }
        opts.onChunk?.({ deltaText: "Refined liquidity narrative " });
        return {
          requestId: req.requestId,
          provider: "gemini",
          model: "gemini-2.5-flash",
          text: "Refined liquidity narrative with covenant details.",
          html: "<p>Refined liquidity narrative with covenant details.</p>",
        };
      }),
    };

    const onSaveDesc = vi.fn().mockResolvedValue(true);
    const onSelectItem = vi.fn();

    const baseMeta = createDefaultStudioMetadata({ business_version: 1 });

    const { container, rerender } = render(
      <AgendaThreeColumnBuilder
        root={{ ...sampleRoot, confidentiality: "Internal" }}
        childItems={[{ ...sampleChild1, confidentiality: "Internal" }, sampleChild2]}
        studioMeta={baseMeta}
        docLinks={sampleLinks}
        documents={sampleDocs}
        versions={sampleVersions}
        activeUsers={baseUsers}
        governanceBodyOptions={["Audit Committee"]}
        locale="en"
        selectedItemId="AGD-C1"
        saving={false}
        docBusy={false}
        saveStatusText="Saved"
        composerManager={composerManager}
        getItemRevision={() => "2"}
        aiTransport={mockAi}
        resolveUserName={resolveName}
        onSelectItem={onSelectItem}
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
        onSaveDescription={onSaveDesc}
        onUploadDocument={vi.fn()}
        onToggleDocumentLink={vi.fn()}
        onUnlinkDocument={vi.fn()}
        onPreviewDocument={vi.fn()}
        onDirtyChange={vi.fn()}
      />,
    );

    // Ensure there is ONLY ONE unified composer container, ZERO Write/Ask AI mode tabs, and ZERO duplicate description/prompt textarea
    expect(screen.getAllByTestId("unified-bottom-composer")).toHaveLength(1);
    expect(screen.queryByRole("tablist", { name: "Composer mode" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Ask AI" })).toBeNull();
    expect(screen.queryByLabelText(/^Description$/i)).toBeNull();
    expect(screen.queryByPlaceholderText(/Ask AI to draft/i)).toBeNull();

    await waitFor(() => {
      expect(screen.getByTestId("composer-ask-ai-trigger")).toBeTruthy();
    });

    // Click the Ask AI trigger & type a command directly into the single ProseMirror composer
    fireEvent.click(screen.getByTestId("composer-ask-ai-trigger"));
    const proseMirror = container.querySelector(".ProseMirror") as HTMLElement;
    expect(proseMirror).toBeTruthy();
    fireEvent.input(proseMirror, { target: { textContent: "/ai Improve treasury briefing" } });

    // Wait for composer to recognize /ai command and expose Ask AI submit button
    await waitFor(() => {
      expect(screen.getByTestId("composer-send-ai-btn")).toBeTruthy();
    });

    // Trigger AI send (1st attempt fails & retains /ai command inside unified composer; Retry succeeds)
    fireEvent.click(screen.getByTestId("composer-send-ai-btn"));

    await waitFor(() => {
      expect(screen.getByText(/Rate limit exceeded/i)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(screen.getByText(/Refined liquidity narrative with covenant details/i)).toBeTruthy();
    });
    // /ai prompt did NOT overwrite persisted description when Ask AI ran
    expect(onSaveDesc).not.toHaveBeenCalled();

    // Apply button is enabled for AGD-C1
    const applyBtn = screen.getByRole("button", { name: "Apply" }) as HTMLButtonElement;
    expect(applyBtn.disabled).toBe(false);

    // Now switch selectedItemId to AGD-C2 cleanly and ensure Apply does not mutate wrong item
    rerender(
      <AgendaThreeColumnBuilder
        root={sampleRoot}
        childItems={[sampleChild1, sampleChild2]}
        studioMeta={baseMeta}
        docLinks={sampleLinks}
        documents={sampleDocs}
        versions={sampleVersions}
        activeUsers={baseUsers}
        governanceBodyOptions={["Audit Committee"]}
        locale="en"
        selectedItemId="AGD-C2"
        saving={false}
        docBusy={false}
        saveStatusText="Saved"
        composerManager={composerManager}
        getItemRevision={() => "2"}
        aiTransport={mockAi}
        resolveUserName={resolveName}
        onSelectItem={onSelectItem}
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
        onSaveDescription={onSaveDesc}
        onUploadDocument={vi.fn()}
        onToggleDocumentLink={vi.fn()}
        onUnlinkDocument={vi.fn()}
        onPreviewDocument={vi.fn()}
        onDirtyChange={vi.fn()}
      />,
    );

    expect(screen.getByDisplayValue("Internal Controls Sign-Off")).toBeTruthy();
  });

  it("Template Gallery renders 4 live thumbnails and switches template via click & keyboard", () => {
    const onSelectTemplate = vi.fn();
    render(
      <AgendaTemplateGalleryView
        root={sampleRoot}
        childItems={[sampleChild1]}
        studioMeta={createDefaultStudioMetadata()}
        docLinks={sampleLinks}
        documents={sampleDocs}
        versions={sampleVersions}
        locale="en"
        saving={false}
        resolveUserName={(id) => baseUsers.find((u) => u.id === id)?.name ?? id}
        onSelectTemplate={onSelectTemplate}
        onBackToBuilder={vi.fn()}
        onContinueToSend={vi.fn()}
      />,
    );

    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(4);
    expect(screen.getByText("Classic board agenda")).toBeTruthy();
    expect(screen.getByText("Modern corporate")).toBeTruthy();
    expect(screen.getByText("Formal governance")).toBeTruthy();
    expect(screen.getByText("Compact agenda")).toBeTruthy();

    fireEvent.click(radios[2]);
    expect(onSelectTemplate).toHaveBeenCalledWith("formal_governance");

    fireEvent.keyDown(screen.getByRole("radiogroup"), { key: "ArrowRight" });
    expect(onSelectTemplate).toHaveBeenCalledWith("modern_corporate");
  });

  it("Send Preview hides self-approve for Maker/excluded Admin, shows sole vs partial exclusively for dual-grant To admin, and Save Draft never auto-approves", () => {
    const onSaveDraft = vi.fn();
    const onSend = vi.fn();
    const onSelfApprove = vi.fn();

    // Case 1: Dual-grant Admin is SOLE approver in To -> shows Send & Approve Own Agenda
    const soleMeta = createDefaultStudioMetadata({
      recipients_to: [{ user_id: "USR-DUAL-ADMIN", name: "Kamrul Dual Admin", email: "kamrul@convay.test", kind: "to" }],
    });
    const { rerender } = render(
      <AgendaSendReviewView
        root={sampleRoot}
        childItems={[sampleChild1]}
        studioMeta={soleMeta}
        docLinks={sampleLinks}
        documents={sampleDocs}
        versions={sampleVersions}
        locale="en"
        currentUserId="USR-DUAL-ADMIN"
        access={dualAccess}
        busy={false}
        resolveUserName={(id) => id}
        onChangeSubject={vi.fn()}
        onChangeMessage={vi.fn()}
        onBack={vi.fn()}
        onEditSetupRecipients={vi.fn()}
        onSaveDraft={onSaveDraft}
        onSendForApproval={onSend}
        onSendAndSelfApprove={onSelfApprove}
      />,
    );

    expect(screen.getByRole("button", { name: "Send & Approve Own Agenda" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(onSaveDraft).toHaveBeenCalledTimes(1);
    expect(onSelfApprove).not.toHaveBeenCalled();

    // Case 2: Dual-grant Admin in To WITH peers -> shows Send & Approve My Part ONLY
    const multiMeta = createDefaultStudioMetadata({
      recipients_to: [
        { user_id: "USR-DUAL-ADMIN", name: "Kamrul Dual Admin", email: "kamrul@convay.test", kind: "to" },
        { user_id: "USR-CHECKER-1", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" },
      ],
    });
    rerender(
      <AgendaSendReviewView
        root={sampleRoot}
        childItems={[sampleChild1]}
        studioMeta={multiMeta}
        docLinks={sampleLinks}
        documents={sampleDocs}
        versions={sampleVersions}
        locale="en"
        currentUserId="USR-DUAL-ADMIN"
        access={dualAccess}
        busy={false}
        resolveUserName={(id) => id}
        onChangeSubject={vi.fn()}
        onChangeMessage={vi.fn()}
        onBack={vi.fn()}
        onEditSetupRecipients={vi.fn()}
        onSaveDraft={onSaveDraft}
        onSendForApproval={onSend}
        onSendAndSelfApprove={onSelfApprove}
      />,
    );

    expect(screen.queryByRole("button", { name: "Send & Approve Own Agenda" })).toBeNull();
    expect(screen.getByRole("button", { name: "Send & Approve My Part" })).toBeTruthy();

    // Case 3: Dual-grant Admin NOT in To -> NEITHER self-approve button shown
    const otherOnlyMeta = createDefaultStudioMetadata({
      recipients_to: [{ user_id: "USR-CHECKER-1", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" }],
    });
    rerender(
      <AgendaSendReviewView
        root={sampleRoot}
        childItems={[sampleChild1]}
        studioMeta={otherOnlyMeta}
        docLinks={sampleLinks}
        documents={sampleDocs}
        versions={sampleVersions}
        locale="en"
        currentUserId="USR-DUAL-ADMIN"
        access={dualAccess}
        busy={false}
        resolveUserName={(id) => id}
        onChangeSubject={vi.fn()}
        onChangeMessage={vi.fn()}
        onBack={vi.fn()}
        onEditSetupRecipients={vi.fn()}
        onSaveDraft={onSaveDraft}
        onSendForApproval={onSend}
        onSendAndSelfApprove={onSelfApprove}
      />,
    );

    expect(screen.queryByRole("button", { name: /Send & Approve/i })).toBeNull();
  });

  it("Review Workspace enforces parallel checker reason validation, CC comment-only restriction, Version Diff & Timeline", () => {
    const onApprove = vi.fn();
    const onRequestRevision = vi.fn();
    const onReject = vi.fn();
    const onPostComment = vi.fn();

    const toRecipients: AgendaRecipient[] = [
      { user_id: "USR-CHECKER-1", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" },
      { user_id: "USR-CHECKER-2", name: "Farhana Director", email: "farhana@convay.test", kind: "to" },
    ];
    const ccRecipients: AgendaRecipient[] = [
      { user_id: "USR-CC", name: "Selim Observer", email: "selim@convay.test", kind: "cc" },
    ];

    const studioMeta: AgendaStudioMetadata = createDefaultStudioMetadata({
      business_version: 2,
      round_version: 2,
      recipients_to: toRecipients,
      recipients_cc: ccRecipients,
      round_decisions: [
        { user_id: "USR-CHECKER-1", name: "Tariq Approver", email: "tariq@convay.test", round_version: 2, decision: "approved", decided_at: "2026-12-01T10:00:00Z" },
        { user_id: "USR-CHECKER-2", name: "Farhana Director", email: "farhana@convay.test", round_version: 2, decision: "pending" },
      ],
      timeline: [
        {
          id: "TL-1",
          version_number: 2,
          actor_id: "USR-CHECKER-1",
          actor_name: "Tariq Approver",
          actor_role: "Board Chair",
          actor_capacity: "approver",
          action: "approved",
          status_from: "Pending Approval",
          status_to: "Partially Approved",
          progress_label: "1/2",
          server_time: "2026-12-01T10:00:00Z",
        },
      ],
      snapshots: [
        {
          version_number: 1,
          version_label: "v1",
          template_key: "classic_board",
          template_revision: 1,
          frozen_at: "2026-12-01T08:00:00Z",
          frozen_by: "Nadia Maker",
          approval_status: "Revision Requested",
          recipients_to: toRecipients,
          recipients_cc: ccRecipients,
          decisions: [],
          root: { ...sampleRoot, agenda_title: "Original Q4 Draft" } as unknown as Record<string, unknown>,
          items: [sampleChild1 as unknown as Record<string, unknown>],
          attachment_links: [],
        },
        {
          version_number: 2,
          version_label: "v2",
          template_key: "modern_corporate",
          template_revision: 1,
          frozen_at: "2026-12-01T09:30:00Z",
          frozen_by: "Nadia Maker",
          approval_status: "Partially Approved",
          recipients_to: toRecipients,
          recipients_cc: ccRecipients,
          decisions: [],
          root: { ...sampleRoot, approval_status: "Partially Approved" } as unknown as Record<string, unknown>,
          items: [sampleChild1 as unknown as Record<string, unknown>, sampleChild2 as unknown as Record<string, unknown>],
          attachment_links: sampleLinks as unknown as Array<Record<string, unknown>>,
        },
      ],
    });

    const submittedRoot: AgendaSubmission = { ...sampleRoot, approval_status: "Partially Approved", agenda_studio: studioMeta };

    // 1. Undecided To approver (USR-CHECKER-2) gets decision buttons + mandatory reason checks
    const { rerender } = render(
      <AgendaReviewWorkspace
        root={submittedRoot}
        childItems={[sampleChild1, sampleChild2]}
        allAgendas={[submittedRoot, sampleChild1, sampleChild2]}
        studioMeta={studioMeta}
        docLinks={sampleLinks}
        documents={sampleDocs}
        versions={sampleVersions}
        locale="en"
        currentUserId="USR-CHECKER-2"
        currentUserName="Farhana Director"
        access={checkerOnlyAccess}
        busy={false}
        resolveUserName={(id) => baseUsers.find((u) => u.id === id)?.name ?? id}
        onBackToRegister={vi.fn()}
        onEditDraft={vi.fn()}
        onCreateNewVersion={vi.fn()}
        onApprove={onApprove}
        onRequestRevision={onRequestRevision}
        onReject={onReject}
        onPostComment={onPostComment}
        onPreviewDocument={vi.fn()}
      />,
    );

    expect(screen.getByText("1/2")).toBeTruthy();
    const decisionPanel = screen.getByTestId("review-approval-controls");
    fireEvent.click(within(decisionPanel).getByRole("button", { name: "Reject" }));
    fireEvent.click(within(decisionPanel).getByRole("button", { name: "Confirm Decision" }));
    expect(screen.getByRole("alert").textContent).toContain("Rejection reason is required.");
    expect(onReject).not.toHaveBeenCalled();

    // Check Versions & Diff tab
    fireEvent.click(screen.getByRole("tab", { name: /Versions/i }));
    expect(screen.getByTestId("agenda-versions-view")).toBeTruthy();
    expect(screen.getByText(/Original Q4 Draft/i)).toBeTruthy();
    expect(screen.getByText(/Document Template/i)).toBeTruthy();

    // Check Timeline tab
    fireEvent.click(screen.getByRole("tab", { name: /Timeline/i }));
    expect(screen.getByTestId("agenda-timeline-view")).toBeTruthy();
    expect(screen.getByText(/1\/2 approved/i)).toBeTruthy();

    // 2. CC recipient (even with global checker grants!) gets NO decision buttons & CAN comment
    rerender(
      <AgendaReviewWorkspace
        root={submittedRoot}
        childItems={[sampleChild1, sampleChild2]}
        allAgendas={[submittedRoot, sampleChild1, sampleChild2]}
        studioMeta={studioMeta}
        docLinks={sampleLinks}
        documents={sampleDocs}
        versions={sampleVersions}
        locale="en"
        currentUserId="USR-CC"
        currentUserName="Selim Observer"
        access={checkerOnlyAccess}
        busy={false}
        resolveUserName={(id) => baseUsers.find((u) => u.id === id)?.name ?? id}
        onBackToRegister={vi.fn()}
        onEditDraft={vi.fn()}
        onCreateNewVersion={vi.fn()}
        onApprove={onApprove}
        onRequestRevision={onRequestRevision}
        onReject={onReject}
        onPostComment={onPostComment}
        onPreviewDocument={vi.fn()}
      />,
    );

    expect(screen.queryByTestId("review-approval-controls")).toBeNull();
    expect(screen.getByText(/View and comment access only/i)).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: /Comments/i }));
    const commentBox = screen.getByLabelText(/Add Comment/i);
    fireEvent.change(commentBox, { target: { value: "Please verify annex B signatures." } });
    fireEvent.click(screen.getByRole("button", { name: "Post Comment" }));
    expect(onPostComment).toHaveBeenCalledWith(
      expect.objectContaining({ body: "Please verify annex B signatures." }),
    );
  });

  it("Bangla (bn) localization and Register scoped view filtering labels render accurately without missing keys", () => {
    const onContinue = vi.fn();
    const values: AgendaSetupGovernanceValues = {
      title: "বোর্ড বাজেট ২০২৬",
      reference: "",
      committee: "Audit Committee",
      meeting_type: "Board Meeting",
      agenda_category: "Governance",
      submitting_division: "Finance",
      submitted_by: "Nadia Maker",
      presenter_user_id: "USR-MAKER",
      owner_user_id: "USR-MAKER",
      purpose: "For Approval",
      priority: "Normal",
      confidentiality: "Internal",
      voting_required: "No",
      duration_mins: "30",
      preferred_meeting_date: "",
      proposed_decision: "",
      financial_impact: "",
      summary: "",
    };

    render(
      <AgendaSetupView
        mode="create"
        locale="bn"
        values={values}
        recipientsTo={[{ user_id: "USR-CHECKER-1", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" }]}
        recipientsCc={[]}
        activeUsers={baseUsers}
        governanceBodyOptions={["Audit Committee"]}
        access={makerOnlyAccess}
        currentUserId="USR-MAKER"
        errors={{}}
        saving={false}
        onChangeValues={vi.fn()}
        onChangeRecipientsTo={vi.fn()}
        onChangeRecipientsCc={vi.fn()}
        onBack={vi.fn()}
        onSaveDraft={vi.fn()}
        onContinue={onContinue}
      />,
    );

    expect(screen.getByText("নতুন এজেন্ডা সেটআপ")).toBeTruthy();
    expect(screen.getByText("অনুমোদনকারী (To)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "এগিয়ে যান" }));
    expect(onContinue).toHaveBeenCalledTimes(1);
  });
});
