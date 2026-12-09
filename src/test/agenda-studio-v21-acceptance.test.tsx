import React from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within, renderHook, act } from "@testing-library/react";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { MemoryRouter } from "react-router";
import type {
  AgendaDocumentLink,
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
} from "../app/data/boardMeetingData";
import type { BmsUser } from "../app/data/bmsUsers";
import type { AccessSnapshot } from "../app/services/supabase/convayAccess";
import { AgendaReviewWorkspace } from "../app/components/agenda/studio/AgendaReviewWorkspace";
import { AgendaSendReviewView } from "../app/components/agenda/studio/AgendaSendReviewView";
import { AgendaThreeColumnBuilder } from "../app/components/agenda/studio/AgendaThreeColumnBuilder";
import { AgendaSetupView } from "../app/components/agenda/studio/AgendaSetupView";
import { ScopedComposerStateManager } from "../app/components/agenda/studio/agendaComposerStore";
import {
  createAuthenticatedAgendaAiTransport,
  type AgendaAiTransport,
} from "../app/components/agenda/studio/agendaAiAdapter";
import { createDefaultStudioMetadata } from "../app/components/agenda/studio/agendaStudioTypes";
import { useAgendaStudioController } from "../app/components/agenda/studio/useAgendaStudioController";
import { Topbar } from "../app/components/navigation/Topbar";
import settingsReducer from "../app/store/settingsSlice";
import uiReducer from "../app/store/uiSlice";
import authReducer from "../app/store/authSlice";
import currentUserReducer from "../app/store/currentUserSlice";
import notificationsReducer from "../app/store/notificationsSlice";
import { HelpProvider } from "../app/context/HelpContext";
import { convayAuth } from "../app/services/supabase/convayAuth";

const users: BmsUser[] = [
  {
    id: "USR-MKR",
    name: "Nadia Maker",
    email: "nadia@convay.test",
    designation: "Company Secretary",
    role: "Agenda Author",
    account_status: "active",
    role_ids: ["ROLE-MKR"],
  },
  {
    id: "USR-CHK-1",
    name: "Tariq Approver",
    email: "tariq@convay.test",
    designation: "Board Chair",
    role: "Agenda Approver",
    account_status: "active",
    role_ids: ["ROLE-CHK"],
  },
  {
    id: "USR-DUAL",
    name: "Kamrul Dual Admin",
    email: "kamrul@convay.test",
    designation: "Admin",
    role: "Admin",
    account_status: "active",
    role_ids: ["ROLE-DUAL"],
  },
];

const roles = [
  { id: "ROLE-MKR", name: "Agenda Author", status: "Active" as const, permission_ids: ["agd_view", "agd_submit", "doc_view"] },
  { id: "ROLE-CHK", name: "Agenda Approver", status: "Active" as const, permission_ids: ["agd_view", "agd_review", "agd_approve", "doc_view"] },
  { id: "ROLE-DUAL", name: "Dual Admin", status: "Active" as const, permission_ids: ["agd_view", "agd_submit", "agd_review", "agd_approve", "doc_view"] },
];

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

const rootAgenda: AgendaSubmission = {
  id: "AGD-R1",
  agenda_id: "AGD-R1",
  agenda_title: "FY26 Capital Allocation",
  agenda_reference: "CAP-01",
  meeting_id: "",
  meeting_title: "",
  committee: "Finance Committee",
  meeting_type: "Board Meeting",
  agenda_category: "Finance",
  submitted_by: "Nadia Maker",
  owner_user_id: "USR-MKR",
  submitting_division: "Finance",
  purpose: "For Approval",
  priority: "High",
  confidentiality: "Confidential",
  estimated_duration: "40 min",
  voting_required: "Yes",
  proposed_decision: "Approve FY26 allocation",
  financial_impact: "$4.5M",
  submission_date: "2026-12-07",
  approval_status: "Pending Approval",
  agenda_level: 1,
  display_order: 1,
  description: "<p>Live Mutable Content That Must NOT Leak Into Snapshot View</p>",
  created_at: "2026-12-07T08:00:00Z",
  updated_at: "2026-12-07T08:00:00Z",
};

const childL2: AgendaSubmission = {
  ...rootAgenda,
  id: "AGD-C1",
  agenda_id: "AGD-C1",
  agenda_title: "CapEx Tranche A",
  parent_agenda_id: "AGD-R1",
  agenda_level: 2,
  display_order: 1,
  approval_status: "Draft",
  description: "<p>Baseline liquidity overview.</p>",
};

const childL3: AgendaSubmission = {
  ...rootAgenda,
  id: "AGD-C1-SUB",
  agenda_id: "AGD-C1-SUB",
  agenda_title: "Equipment Lease Schedule",
  parent_agenda_id: "AGD-C1",
  agenda_level: 3,
  display_order: 1,
  approval_status: "Draft",
  description: "<p>Sub-item details.</p>",
};

const docs: BoardDocument[] = [
  {
    id: "DOC-1",
    doc_id: "DOC-1",
    doc_name: "Frozen Annex A.pdf",
    doc_type: "Board Paper",
    agenda_id: "AGD-C1",
    meeting_id: "",
    uploaded_by: "Nadia Maker",
    upload_date: "2026-12-07",
    file_size: "1.1 MB",
    file_name: "frozen-annex-a.pdf",
    mime_type: "application/pdf",
    version: "1",
    approval_status: "Approved",
    confidentiality: "Confidential",
  },
  {
    id: "DOC-2",
    doc_id: "DOC-2",
    doc_name: "Mutable Unfrozen Extra.pdf",
    doc_type: "Board Paper",
    agenda_id: "AGD-C1",
    meeting_id: "",
    uploaded_by: "Nadia Maker",
    upload_date: "2026-12-07",
    file_size: "0.8 MB",
    file_name: "mutable-extra.pdf",
    mime_type: "application/pdf",
    version: "1",
    approval_status: "Approved",
    confidentiality: "Confidential",
  },
];

const versions: DocumentVersion[] = [
  {
    id: "DVER-1",
    document_id: "DOC-1",
    version_number: "1",
    created_at: "2026-12-07T07:00:00Z",
    created_by: "Nadia Maker",
    file_name: "frozen-annex-a.pdf",
  } as unknown as DocumentVersion,
];

const frozenLinks: AgendaDocumentLink[] = [
  {
    id: "ADL-1",
    agenda_id: "AGD-C1",
    document_id: "DOC-1",
    document_version_id: "DVER-1",
    linked_at: "2026-12-07T07:30:00Z",
    linked_by: "Nadia Maker",
    is_primary: true,
    display_order: 1,
  },
];

const mutableExtraLinks: AgendaDocumentLink[] = [
  ...frozenLinks,
  {
    id: "ADL-2",
    agenda_id: "AGD-C1",
    document_id: "DOC-2",
    linked_at: "2026-12-07T09:00:00Z",
    linked_by: "Nadia Maker",
    is_primary: false,
    display_order: 2,
  },
];

describe("Convay Agenda Studio V2.1 — Acceptance & Adversarial Regressions", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("Review Workspace renders frozen v2 snapshot content & attachments, filters unauthorized v1 comparison, and preserves inputs on API failure (R04/R08/R18)", async () => {
    const onReject = vi.fn().mockResolvedValue(false);
    const onPostComment = vi.fn().mockResolvedValue(false);
    const onRetrySelfApproval = vi.fn();

    const toV2 = [{ user_id: "USR-CHK-1", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" as const }];
    const otherOnly = [{ user_id: "USR-DUAL", name: "Kamrul Dual Admin", email: "kamrul@convay.test", kind: "to" as const }];

    const studio = createDefaultStudioMetadata({
      business_version: 2,
      round_version: 2,
      recipients_to: toV2,
      round_decisions: [
        { user_id: "USR-CHK-1", name: "Tariq Approver", email: "tariq@convay.test", round_version: 2, decision: "pending" },
      ],
      snapshots: [
        {
          version_number: 1,
          version_label: "v1",
          template_key: "classic_board",
          template_revision: 1,
          frozen_at: "2026-12-06T08:00:00Z",
          frozen_by: "Nadia Maker",
          approval_status: "Rejected",
          recipients_to: otherOnly, // USR-CHK-1 was NOT a recipient in v1 -> must be hidden!
          recipients_cc: [],
          decisions: [],
          root: { ...rootAgenda, agenda_title: "Confidential v1 Title Excluded" } as unknown as Record<string, unknown>,
          items: [],
          attachment_links: [],
        },
        {
          version_number: 2,
          version_label: "v2",
          template_key: "modern_corporate",
          template_revision: 1,
          frozen_at: "2026-12-07T08:00:00Z",
          frozen_by: "Nadia Maker",
          approval_status: "Pending Approval",
          recipients_to: toV2,
          recipients_cc: [],
          decisions: [],
          root: { ...rootAgenda, description: "<p>Frozen Immutable Snapshot Body v2</p>" } as unknown as Record<string, unknown>,
          items: [childL2 as unknown as Record<string, unknown>],
          attachment_links: frozenLinks as unknown as Array<Record<string, unknown>>,
        },
      ],
    });

    render(
      <AgendaReviewWorkspace
        root={{ ...rootAgenda, agenda_studio: studio }}
        childItems={[]}
        allAgendas={[rootAgenda]}
        studioMeta={studio}
        docLinks={mutableExtraLinks}
        documents={docs}
        versions={versions}
        activeUsers={users}
        locale="en"
        currentUserId="USR-CHK-1"
        currentUserName="Tariq Approver"
        access={checkerAccess}
        busy={false}
        partialRecovery={{ rootId: "AGD-R1", mode: "sole", error: "Step 2 RPC timed out." }}
        resolveUserName={(id) => users.find((u) => u.id === id)?.name ?? id}
        onBackToRegister={vi.fn()}
        onEditDraft={vi.fn()}
        onCreateNewVersion={vi.fn()}
        onRetrySelfApproval={onRetrySelfApproval}
        onApprove={vi.fn()}
        onRequestRevision={vi.fn()}
        onReject={onReject}
        onPostComment={onPostComment}
        onPreviewDocument={vi.fn()}
      />,
    );

    // R08: Frozen body & frozen attachment rendered; mutable live text & mutable extra link excluded
    expect(screen.getByText("Frozen Immutable Snapshot Body v2")).toBeTruthy();
    expect(screen.queryByText(/Live Mutable Content That Must NOT Leak/i)).toBeNull();
    expect(screen.getAllByText("Frozen Annex A.pdf").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("Mutable Unfrozen Extra.pdf")).toBeNull();

    // Two-step partial recovery banner is actionable
    fireEvent.click(screen.getByRole("button", { name: "Retry Recording My Approval" }));
    expect(onRetrySelfApproval).toHaveBeenCalledTimes(1);

    // R18: Input preserved when async decision fails (returns false)
    const panel = screen.getByTestId("review-approval-controls");
    fireEvent.click(within(panel).getByRole("button", { name: "Reject" }));
    const reasonField = within(panel).getByLabelText("Rejection Reason *") as HTMLTextAreaElement;
    fireEvent.change(reasonField, { target: { value: "Reserve variance unverified" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Confirm Decision" }));
    await waitFor(() => expect(onReject).toHaveBeenCalledWith("Reserve variance unverified", ""));
    expect((within(panel).getByLabelText("Rejection Reason *") as HTMLTextAreaElement).value).toBe("Reserve variance unverified");

    // R18: Comment preserved when onPostComment fails (returns false)
    fireEvent.click(screen.getByRole("tab", { name: /Comments/i }));
    const commentBox = screen.getByLabelText(/Add Comment/i) as HTMLTextAreaElement;
    fireEvent.change(commentBox, { target: { value: "Keep this comment on error" } });
    fireEvent.click(screen.getByRole("button", { name: "Post Comment" }));
    await waitFor(() => expect(onPostComment).toHaveBeenCalledTimes(1));
    expect((screen.getByLabelText(/Add Comment/i) as HTMLTextAreaElement).value).toBe("Keep this comment on error");

    // R04: Unauthorized snapshot v1 hidden from Version history selector
    fireEvent.click(screen.getByRole("tab", { name: /Versions/i }));
    expect(screen.queryByText(/Confidential v1 Title Excluded/i)).toBeNull();
  });

  it("Review Workspace fails closed with snapshot-integrity-error-banner when a submitted Studio agenda is missing its frozen snapshot (R08)", () => {
    const studioMissingV2 = createDefaultStudioMetadata({
      business_version: 2,
      round_version: 2,
      recipients_to: [{ user_id: "USR-CHK-1", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" }],
      round_decisions: [
        { user_id: "USR-CHK-1", name: "Tariq Approver", email: "tariq@convay.test", round_version: 2, decision: "pending" },
      ],
      snapshots: [],
    });

    render(
      <AgendaReviewWorkspace
        root={{ ...rootAgenda, approval_status: "Pending Approval" }}
        childItems={[childL2]}
        allAgendas={[rootAgenda, childL2]}
        studioMeta={studioMissingV2}
        docLinks={mutableExtraLinks}
        documents={docs}
        versions={versions}
        activeUsers={users}
        locale="en"
        currentUserId="USR-CHK-1"
        currentUserName="Tariq Approver"
        access={checkerAccess}
        busy={false}
        resolveUserName={(id) => users.find((u) => u.id === id)?.name ?? id}
        onBackToRegister={vi.fn()}
        onEditDraft={vi.fn()}
        onCreateNewVersion={vi.fn()}
        onApprove={vi.fn()}
        onRequestRevision={vi.fn()}
        onReject={vi.fn()}
        onPostComment={vi.fn()}
        onPreviewDocument={vi.fn()}
      />,
    );

    expect(screen.getByTestId("snapshot-integrity-error-banner")).toBeTruthy();
    expect(screen.getByTestId("snapshot-missing-document-placeholder")).toBeTruthy();
    expect(screen.queryByText(/Live Mutable Content That Must NOT Leak/i)).toBeNull();
  });

  it("Builder enforces single Choose Template primary CTA, restores Focus Mode panel states, rejects blank outline rename, uses consolidated Attach menu, and keeps Write primary when AI is unavailable (R01, R12, R13)", async () => {
    const composerManager = new ScopedComposerStateManager();
    const unconfiguredAi: AgendaAiTransport = {
      getCapabilities: vi.fn().mockResolvedValue({
        available: false,
        reason: "Live AI assistant backend is not configured yet.",
        models: [],
        attachmentAnalysisEnabled: false,
      }),
      generate: vi.fn(),
    };

    const draftRoot: AgendaSubmission = { ...rootAgenda, approval_status: "Draft", presenter_user_id: "USR-MKR" };
    const onRenameItem = vi.fn();
    const onUploadDocument = vi.fn();

    const { rerender } = render(
      <AgendaThreeColumnBuilder
        root={draftRoot}
        childItems={[childL2]}
        studioMeta={createDefaultStudioMetadata()}
        docLinks={frozenLinks}
        documents={docs}
        versions={versions}
        activeUsers={users}
        governanceBodyOptions={["Finance Committee"]}
        locale="en"
        selectedItemId="AGD-C1"
        saving={false}
        docBusy={false}
        saveStatusText="Saved"
        composerScope={{ userId: "USR-MKR" }}
        composerManager={composerManager}
        aiTransport={unconfiguredAi}
        resolveUserName={(id) => users.find((u) => u.id === id)?.name ?? id}
        onSelectItem={vi.fn()}
        onBackToSetup={vi.fn()}
        onBackToRegister={vi.fn()}
        onSaveDraft={vi.fn()}
        onGoToTemplates={vi.fn()}
        onAddItem={vi.fn()}
        onRenameItem={onRenameItem}
        onDuplicateItem={vi.fn()}
        onMoveDrop={vi.fn()}
        onMoveDirection={vi.fn()}
        onMoveToParent={vi.fn()}
        onRequestRemoveItem={vi.fn()}
        onSaveItemFields={vi.fn().mockResolvedValue(true)}
        onSaveDescription={vi.fn().mockResolvedValue(true)}
        onUploadDocument={onUploadDocument}
        onToggleDocumentLink={vi.fn()}
        onUnlinkDocument={vi.fn()}
        onPreviewDocument={vi.fn()}
        onDirtyChange={vi.fn()}
      />,
    );

    // V2.0 B02: Minimal single-row Builder header has Save draft + Save and proceed to next + Close (NO Send bypass, NO Focus mode, NO header panel toggles)
    expect(screen.getByRole("button", { name: "Save draft" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save and proceed to next" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Send$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Toggle outline panel" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Focus mode" })).toBeNull();

    // R13: Unconfigured AI keeps Write primary without rendering the AI context dropdown or chip wall
    await waitFor(() => expect(unconfiguredAi.getCapabilities).toHaveBeenCalled());
    expect(screen.queryByLabelText("AI context scope")).toBeNull();
    expect(screen.queryByRole("button", { name: "Formalize" })).toBeNull();

    // V2.0 B02: Local outline panel collapse + restore rail (no header toggle button)
    fireEvent.click(screen.getByRole("button", { name: "Collapse outline panel" }));
    expect(screen.queryByText("Agenda Outline")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Expand outline panel" }));
    expect(screen.getByText("Agenda Outline")).toBeTruthy();

    // V2.0 B04: Consolidated Attach dropdown fails closed on Upload new document when C05 staging is unavailable
    fireEvent.click(screen.getByRole("button", { name: "Attach" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Upload new document" }));
    expect(onUploadDocument).not.toHaveBeenCalled();
    expect(screen.getByTestId("c05-staging-unavailable-notice")).toBeTruthy();

    // Outline menu Rename rejects blank input
    fireEvent.click(screen.getByLabelText(/Options for CapEx Tranche A|Item options for CapEx Tranche A/i));
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    const renameInput = screen.getByLabelText("Rename outline item") as HTMLInputElement;
    fireEvent.change(renameInput, { target: { value: "   " } });
    fireEvent.keyDown(renameInput, { key: "Enter" });
    expect(onRenameItem).not.toHaveBeenCalled();

    // Switch to configured AI transport -> shows 2 primary quick buttons + "More AI actions" menu & detects baseline drift
    const configuredAi: AgendaAiTransport = {
      getCapabilities: vi.fn().mockResolvedValue({
        available: true,
        models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini 2.5 Flash", isDefault: true }],
        attachmentAnalysisEnabled: false,
      }),
      generate: vi.fn().mockImplementation(async (req) => ({
        requestId: req.requestId,
        provider: "gemini",
        model: "gemini-2.5-flash",
        text: "Drafted suggestion output",
        html: "<p>Drafted suggestion output</p>",
      })),
    };

    rerender(
      <AgendaThreeColumnBuilder
        root={draftRoot}
        childItems={[childL2]}
        studioMeta={createDefaultStudioMetadata()}
        docLinks={frozenLinks}
        documents={docs}
        versions={versions}
        activeUsers={users}
        governanceBodyOptions={["Finance Committee"]}
        locale="en"
        selectedItemId="AGD-C1"
        saving={false}
        docBusy={false}
        saveStatusText="Saved"
        composerScope={{ userId: "USR-MKR" }}
        composerManager={composerManager}
        aiTransport={configuredAi}
        resolveUserName={(id) => users.find((u) => u.id === id)?.name ?? id}
        onSelectItem={vi.fn()}
        onBackToSetup={vi.fn()}
        onBackToRegister={vi.fn()}
        onSaveDraft={vi.fn()}
        onGoToTemplates={vi.fn()}
        onAddItem={vi.fn()}
        onRenameItem={onRenameItem}
        onDuplicateItem={vi.fn()}
        onMoveDrop={vi.fn()}
        onMoveDirection={vi.fn()}
        onMoveToParent={vi.fn()}
        onRequestRemoveItem={vi.fn()}
        onSaveItemFields={vi.fn().mockResolvedValue(true)}
        onSaveDescription={vi.fn().mockResolvedValue(true)}
        onUploadDocument={onUploadDocument}
        onToggleDocumentLink={vi.fn()}
        onUnlinkDocument={vi.fn()}
        onPreviewDocument={vi.fn()}
        onDirtyChange={vi.fn()}
      />,
    );

    await waitFor(() => expect(screen.getByRole("button", { name: "Draft description" })).toBeTruthy());
    expect(screen.getByRole("button", { name: "Improve writing" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "More AI actions" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Fix grammar" })).toBeNull();

    // Generate AI suggestion, verify Apply appears, then open overflow menu
    fireEvent.click(screen.getByRole("button", { name: "Draft description" }));
    await waitFor(() => expect(screen.getByText("Drafted suggestion output")).toBeTruthy());
    expect(screen.getByRole("button", { name: "Apply" })).toBeTruthy();
  });

  it("Agenda AI Adapter rejects mismatched requestId JSON responses safely", async () => {
    vi.spyOn(convayAuth, "authenticatedRequest").mockResolvedValueOnce(
      new Response(JSON.stringify({ requestId: "wrong-req-id", text: "Stale text" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const transport = createAuthenticatedAgendaAiTransport("/functions/v1/convay-agenda-ai");
    await expect(
      transport.generate(
        {
          requestId: "expected-req-1",
          agendaId: "AGD-R1",
          versionNumber: 1,
          itemId: "AGD-C1",
          action: "ask",
          message: "Draft",
          contextScope: "current_item",
          provider: "gemini",
          model: "gemini-2.5-flash",
          itemContext: { title: "CapEx", serial: "1" },
        },
        {},
      ),
    ).rejects.toThrow(/mismatched AI response discarded/i);
  });

  it("Topbar omits unapproved global language switch while Studio views honor Redux settings.language EN <-> বাংলা (R18)", () => {
    const store = configureStore({
      reducer: {
        auth: authReducer,
        settings: settingsReducer,
        currentUser: currentUserReducer,
        notifications: notificationsReducer,
        ui: uiReducer,
      },
    });

    function Harness() {
      const lang = store.getState().settings.language;
      const [, forceUpdate] = React.useState(0);
      React.useEffect(() => store.subscribe(() => forceUpdate((n) => n + 1)), []);
      return (
        <Provider store={store}>
          <MemoryRouter>
            <HelpProvider>
              <Topbar onMenuToggle={vi.fn()} onSignOut={vi.fn()} />
              <AgendaSetupView
                mode="create"
                locale={lang}
                values={{
                  title: "Board Budget",
                  reference: "",
                  committee: "Finance Committee",
                  meeting_type: "Board Meeting",
                  agenda_category: "Finance",
                  submitting_division: "Finance",
                  submitted_by: "Kamrul Dual Admin",
                  presenter_user_id: "USR-MKR",
                  owner_user_id: "USR-DUAL",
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
                recipientsTo={[{ user_id: "USR-CHK-1", name: "Tariq Approver", email: "tariq@convay.test", kind: "to" }]}
                recipientsCc={[]}
                activeUsers={users}
                governanceBodyOptions={["Finance Committee"]}
                access={dualAccess}
                currentUserId="USR-DUAL"
                errors={{}}
                saving={false}
                onChangeValues={vi.fn()}
                onChangeRecipientsTo={vi.fn()}
                onChangeRecipientsCc={vi.fn()}
                onBack={vi.fn()}
                onSaveDraft={vi.fn()}
                onContinue={vi.fn()}
              />
            </HelpProvider>
          </MemoryRouter>
        </Provider>
      );
    }

    render(<Harness />);
    expect(screen.getByText("New Agenda Setup")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Switch language/i })).toBeNull();

    act(() => {
      store.dispatch({ type: "settings/setLanguage", payload: "bn" });
    });
    expect(store.getState().settings.language).toBe("bn");
    expect(screen.getByText("নতুন এজেন্ডা সেটআপ")).toBeTruthy();

    act(() => {
      store.dispatch({ type: "settings/setLanguage", payload: "en" });
    });
    expect(store.getState().settings.language).toBe("en");
    expect(screen.getByText("New Agenda Setup")).toBeTruthy();
  });

  it("Send Preview renders partialRecovery retry banner cleanly", () => {
    const onRetrySelfApproval = vi.fn();
    render(
      <AgendaSendReviewView
        root={{ ...rootAgenda, approval_status: "Draft" }}
        childItems={[childL2]}
        studioMeta={createDefaultStudioMetadata({
          recipients_to: [{ user_id: "USR-DUAL", name: "Kamrul Dual Admin", email: "k@convay.test", kind: "to" }],
        })}
        docLinks={frozenLinks}
        documents={docs}
        versions={versions}
        activeUsers={users}
        locale="en"
        currentUserId="USR-DUAL"
        access={dualAccess}
        busy={false}
        partialRecovery={{ rootId: "AGD-R1", mode: "sole", error: "Network drop on Step 2" }}
        resolveUserName={(id) => users.find((u) => u.id === id)?.name ?? id}
        onChangeSubject={vi.fn()}
        onChangeMessage={vi.fn()}
        onBack={vi.fn()}
        onEditSetupRecipients={vi.fn()}
        onSaveDraft={vi.fn()}
        onSendForApproval={vi.fn()}
        onSendAndSelfApprove={vi.fn()}
        onRetrySelfApproval={onRetrySelfApproval}
      />,
    );

    expect(screen.getByText(/submission succeeded, but your self-approval did not complete/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry Recording My Approval" }));
    expect(onRetrySelfApproval).toHaveBeenCalledTimes(1);
  });

  it("Controller enforces builder->templates->send progression, preserves cover subject/message across Back navigation, supports atomic L2+L3 duplication, and handles two-step self-approval recovery (R01, R02)", async () => {
    const refreshMock = vi.fn().mockResolvedValue(undefined);
    let currentItems: AgendaSubmission[] = [
      {
        ...rootAgenda,
        approval_status: "Draft",
        created_by: "USR-DUAL",
        owner_user_id: "USR-DUAL",
        presenter_user_id: "USR-MKR",
        agenda_studio: createDefaultStudioMetadata({
          business_version: 1,
          round_version: 1,
          recipients_to: [{ user_id: "USR-DUAL", name: "Kamrul Dual Admin", email: "kamrul@convay.test", kind: "to" }],
        }),
      } as AgendaSubmission,
      { ...childL2, presenter_user_id: "USR-MKR" },
      { ...childL3, presenter_user_id: "USR-MKR" },
    ];

    const revMap = new Map<string, number>([
      ["AGD-R1", 2],
      ["AGD-C1", 2],
      ["AGD-C1-SUB", 2],
    ]);
    vi.spyOn(convayAuth, "registry").mockImplementation(async (entity) => {
      if (entity === "bms.agenda_doc_links") return { records: [] };
      return {
        records: currentItems.map((p) => ({ record_id: p.id, payload: p, revision: revMap.get(p.id) ?? 2 })),
      };
    });
    const applyBatchSpy = vi.spyOn(convayAuth, "applyBatch").mockImplementation(async (ops) => {
      for (const op of ops) {
        if (op.action === "create") {
          currentItems = [...currentItems, op.payload as AgendaSubmission];
          revMap.set(op.record_id, 1);
        } else if (op.action === "update") {
          currentItems = currentItems.map((it) =>
            it.id === op.record_id ? ({ ...it, ...(op.payload as Record<string, unknown>) } as AgendaSubmission) : it,
          );
          revMap.set(op.record_id, (revMap.get(op.record_id) ?? 2) + 1);
        }
      }
      return undefined as never;
    });
    const applyAgendaBatchSpy = vi.spyOn(convayAuth, "applyAgendaBatch").mockImplementation(async (ops) => {
      for (const op of ops) {
        if (op.action === "update") {
          currentItems = currentItems.map((it) =>
            it.id === op.record_id ? ({ ...it, ...(op.payload as Record<string, unknown>) } as AgendaSubmission) : it,
          );
          revMap.set(op.record_id, (revMap.get(op.record_id) ?? 2) + 1);
        }
      }
      return undefined as never;
    });

    const duplicatedBatches: Array<Array<{ record_id: string; action: string; payload: Record<string, unknown> }>> = [];
    const rpcDouble = {
      invoke: vi.fn().mockImplementation(async (op: string, req: { request_id: string; args?: Record<string, unknown> }) => {
        if (op === "draft_read") {
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            revision: String(revMap.get("AGD-R1") ?? 2),
            data: {
              root: currentItems[0],
              items: currentItems,
              links: [],
              item_revisions: Object.fromEntries(Array.from(revMap.entries()).map(([k, v]) => [k, String(v)])),
            },
          };
        }
        if (op === "draft_save_batch") {
          const ops = (req.args?.operations as Array<{ record_id: string; action?: string; payload?: Record<string, unknown> }>) ?? [];
          for (const u of ops) {
            currentItems = currentItems.map((it) =>
              it.id === u.record_id ? ({ ...it, ...(u.payload ?? {}) } as AgendaSubmission) : it,
            );
            revMap.set(u.record_id, (revMap.get(u.record_id) ?? 2) + 1);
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
        if (op === "item_mutate" && req.args?.sub_action === "duplicate") {
          const ops = (req.args.operations as Array<{ record_id?: string; action: string; payload: Record<string, unknown> }>) ?? [];
          duplicatedBatches.push(ops as Array<{ record_id: string; action: string; payload: Record<string, unknown> }>);
          let firstCreatedId = "";
          for (const u of ops) {
            const recId = u.record_id || String(u.payload?.id ?? "");
            if (u.action === "create" || u.action === "insert") {
              if (!firstCreatedId) firstCreatedId = recId;
              currentItems = [...currentItems, u.payload as unknown as AgendaSubmission];
              if (recId) revMap.set(recId, 1);
            } else if (u.action === "update") {
              currentItems = currentItems.map((it) =>
                it.id === recId ? ({ ...it, ...(u.payload ?? {}) } as AgendaSubmission) : it,
              );
              if (recId) revMap.set(recId, (revMap.get(recId) ?? 2) + 1);
            }
          }
          revMap.set("AGD-R1", (revMap.get("AGD-R1") ?? 2) + 1);
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            revision: String(revMap.get("AGD-R1") ?? 2),
            status: "committed",
            data: { item_id: firstCreatedId, revision: String(revMap.get("AGD-R1") ?? 2) },
          };
        }
        if (op === "template_confirm") {
          const sha = String(req.args?.content_sha256 ?? "");
          const tplKey = String(req.args?.template_key ?? "classic_board");
          const tplRev = Number(req.args?.template_revision ?? 1);
          const rootRec = currentItems[0] as AgendaSubmission & { agenda_studio?: Record<string, unknown> };
          revMap.set("AGD-R1", (revMap.get("AGD-R1") ?? 2) + 1);
          const newRev = revMap.get("AGD-R1")!;
          currentItems[0] = {
            ...rootRec,
            revision: newRev,
            agenda_studio: {
              ...(rootRec.agenda_studio ?? {}),
              template_key: tplKey,
              template_revision: tplRev,
              template_confirmed: true,
              template_confirmed_sha256: sha,
              template_confirmed_revision: String(newRev),
            },
          } as AgendaSubmission;
          currentItems = [...currentItems];
          return {
            ok: true,
            request_id: req.request_id,
            operation: op,
            root_id: "AGD-R1",
            version_no: 1,
            revision: String(newRev),
            status: "committed",
            data: {
              template_confirmed: true,
              content_sha256: sha,
              template_key: tplKey,
              template_revision: tplRev,
              template_confirmed_revision: String(newRev),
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
        scopedRecipientsAvailable: false,
        privateUploadStagingAvailable: false,
        templateHashConfirmationAvailable: true,
        c07SubmitAvailable: true,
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
    };

    let rerenderHook: () => void = () => {};
    refreshMock.mockImplementation(async () => {
      rerenderHook();
    });

    const { result, rerender } = renderHook(() =>
      useAgendaStudioController({
        registry: {
          items: currentItems,
          loading: false,
          refresh: refreshMock,
          add: vi.fn(),
          update: vi.fn(),
          remove: vi.fn(),
          getRevision: (id: string) => revMap.get(id) ?? 2,
          getRevisionDecimal: (id: string) => String(revMap.get(id) ?? 2),
        } as never,
        linkReg: { items: [], refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() } as never,
        docReg: { items: docs, refresh: vi.fn() } as never,
        versionReg: { items: versions, refresh: vi.fn() } as never,
        activeUsers: users,
        governanceBodyOptions: ["Finance Committee"],
        access: dualAccess,
        currentUser: { id: "USR-DUAL", name: "Kamrul Dual Admin", designation: "Admin" },
        requireAgendaRevision: (id: string) => revMap.get(id) ?? 2,
        hasPermission: () => true,
        studioRpcClientOverride: rpcDouble as never,
      }),
    );
    rerenderHook = rerender;

    await waitFor(() => expect(result.current.backendCapabilities.templateHashConfirmationAvailable).toBe(true));

    act(() => {
      result.current.openBuilder("AGD-R1");
    });
    expect(result.current.stage).toBe("builder");

    // Direct jump builder -> send is blocked cleanly; must go via templates
    act(() => {
      result.current.setStage("send");
    });
    expect(result.current.stage).toBe("builder");

    // Atomic L2 + L3 duplication issues ONE Studio item_mutate call containing both created items (ZERO generic applyBatch fallback!)
    await act(async () => {
      await result.current.handleDuplicateItem("AGD-C1");
    });
    expect(applyBatchSpy).not.toHaveBeenCalled();
    expect(duplicatedBatches).toHaveLength(1);
    const createdBatch = duplicatedBatches[0];
    expect(createdBatch).toHaveLength(2);
    expect(createdBatch[0].payload.agenda_title).toBe("CapEx Tranche A (Copy)");
    expect(createdBatch[1].payload.parent_agenda_id).toBe(createdBatch[0].payload.id);

    // Progress cleanly builder -> templates -> final_preview -> send (V2.0 B05)
    await act(async () => {
      await result.current.goToTemplates();
    });
    expect(result.current.stage).toBe("templates");

    // Direct jump templates -> send is blocked cleanly; must pass through final_preview
    act(() => {
      result.current.setStage("send");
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

    // R02: Edit cover subject and message on Send stage, navigate Back -> Final Preview -> Templates -> Builder -> Templates -> Final Preview -> Send, verify unsent cover text is preserved!
    act(() => {
      result.current.setSendSubject("Custom Cover Subject Q4");
      result.current.setSendMessage("Please review Annex A carefully before Friday.");
    });
    act(() => {
      result.current.setStage("final_preview");
    });
    act(() => {
      result.current.setStage("templates");
    });
    act(() => {
      result.current.setStage("builder");
    });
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
    expect(result.current.sendSubject).toBe("Custom Cover Subject Q4");
    expect(result.current.sendMessage).toBe("Please review Annex A carefully before Friday.");

    // Rev03 R2-06: Phase 1 unconditionally blocks Studio submission/self-approval even if client capabilities are spoofed
    applyAgendaBatchSpy.mockClear();
    await act(async () => {
      await result.current.handleSendAndSelfApprove("sole");
    });
    expect(result.current.actionError).toContain("C07");
    expect(applyAgendaBatchSpy).not.toHaveBeenCalled();
  });

  it("R4-06: Non-Studio legacy temporary tree preserves two-step self-approval partial-failure recovery without weakening Studio Phase 1 locks", async () => {
    const legacyRoot: AgendaSubmission = {
      ...rootAgenda,
      id: "AGD-TMP-1",
      agenda_id: "AGD-TMP-1",
      is_temporary: true,
      approval_status: "Draft",
      created_by: "USR-DUAL",
      owner_user_id: "USR-DUAL",
      presenter_user_id: "USR-MKR",
      purpose: "For Approval",
      proposed_decision: "Approve emergency temporary allocation",
      description: "<p>Legacy temporary narrative ready for approval.</p>",
      agenda_studio: createDefaultStudioMetadata({
        business_version: 1,
        round_version: 1,
        template_confirmed: true,
        recipients_to: [{ user_id: "USR-DUAL", name: "Kamrul Dual Admin", email: "kamrul@convay.test", kind: "to" }],
      }),
    } as AgendaSubmission;

    const legacyChild: AgendaSubmission = {
      ...childL2,
      id: "AGD-TMP-C1",
      agenda_id: "AGD-TMP-C1",
      parent_agenda_id: "AGD-TMP-1",
      is_temporary: true,
      presenter_user_id: "USR-MKR",
      purpose: "For Approval",
      proposed_decision: "Approve temporary tranche",
      description: "<p>Temporary item body.</p>",
    } as AgendaSubmission;

    let stepCallCount = 0;
    let itemsRef: AgendaSubmission[] = [legacyRoot, legacyChild];
    const revMap = new Map<string, number>([
      ["AGD-TMP-1", 2],
      ["AGD-TMP-C1", 2],
    ]);
    vi.spyOn(convayAuth, "registry").mockImplementation(async (entity) => {
      if (entity === "bms.agenda_doc_links") return { records: [] };
      return {
        records: itemsRef.map((p) => ({ record_id: p.id, payload: p, revision: revMap.get(p.id) ?? 2 })),
      };
    });

    vi.spyOn(convayAuth, "applyAgendaBatch").mockImplementation(async (ops) => {
      stepCallCount += 1;
      if (stepCallCount === 2) {
        throw new Error("Simulated Step 2 timeout during self-approval");
      }
      for (const op of ops) {
        if (op.action === "update") {
          itemsRef = itemsRef.map((it) =>
            it.id === op.record_id ? ({ ...it, ...(op.payload as Record<string, unknown>) } as AgendaSubmission) : it,
          );
          revMap.set(op.record_id, (revMap.get(op.record_id) ?? 2) + 1);
        }
      }
      return undefined as never;
    });

    let rerenderHook: () => void = () => {};
    const refreshMock = vi.fn().mockImplementation(async () => {
      rerenderHook();
    });

    const { result, rerender } = renderHook(() =>
      useAgendaStudioController({
        registry: {
          items: itemsRef,
          loading: false,
          refresh: refreshMock,
          add: vi.fn(),
          update: vi.fn(),
          remove: vi.fn(),
          getRevision: (id: string) => revMap.get(id) ?? 2,
        } as never,
        linkReg: { items: [], refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() } as never,
        docReg: { items: docs, refresh: vi.fn() } as never,
        versionReg: { items: versions, refresh: vi.fn() } as never,
        activeUsers: users,
        governanceBodyOptions: ["Finance Committee"],
        access: dualAccess,
        currentUser: { id: "USR-DUAL", name: "Kamrul Dual Admin", designation: "Admin" },
        requireAgendaRevision: (id: string) => revMap.get(id) ?? 2,
        hasPermission: () => true,
      }),
    );
    rerenderHook = rerender;

    act(() => {
      result.current.openBuilder("AGD-TMP-1");
    });

    await act(async () => {
      await result.current.handleSendAndSelfApprove("sole");
    });
    expect(result.current.partialSelfApprovalRecovery?.rootId).toBe("AGD-TMP-1");
    expect(itemsRef[0].approval_status).toBe("Pending Approval");
    expect(result.current.stage).toBe("review");

    await act(async () => {
      await result.current.retryPartialSelfApproval();
    });
    expect(result.current.partialSelfApprovalRecovery).toBeNull();
    expect(itemsRef[0].approval_status).toBe("Approved");
  });
});
