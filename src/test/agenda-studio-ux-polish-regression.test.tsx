import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AgendaComposerWorkspace } from "../app/components/agenda/studio/AgendaComposerWorkspace";
import { AgendaItemContextPanel } from "../app/components/agenda/studio/AgendaItemContextPanel";
import { AgendaReviewWorkspace } from "../app/components/agenda/studio/AgendaReviewWorkspace";
import { AgendaSendReviewView } from "../app/components/agenda/studio/AgendaSendReviewView";
import { ScopedComposerStateManager } from "../app/components/agenda/studio/agendaComposerStore";
import { createDefaultStudioMetadata } from "../app/components/agenda/studio/agendaStudioTypes";
import type { AgendaAiTransport } from "../app/components/agenda/studio/agendaAiClient";
import type { AgendaSubmission } from "../app/data/boardMeetingData";

function makeBaseAgenda(overrides: Record<string, unknown> = {}): AgendaSubmission {
  return {
    id: "AGD-POLISH-1",
    agenda_id: "AGD-POLISH-1",
    agenda_title: "Q4 Strategic Capital & Governance Review",
    agenda_reference: "AGD-2026-Q4",
    committee: "Board of Directors",
    governance_body_id: "body-1",
    meeting_type: "Board Meeting",
    agenda_category: "Governance",
    submitting_division: "Finance",
    submitted_by: "Ayesha Rahman",
    owner_user_id: "user-1",
    presenter_user_id: "user-1",
    purpose: "For Approval",
    priority: "High",
    confidentiality: "Confidential",
    voting_required: "Yes",
    estimated_duration: "45 min",
    approval_status: "Draft",
    description: "<p>Overview</p><ul><li>First bullet item</li><li>Second bullet item</li></ul>",
    created_at: "2026-12-20T08:00:00.000Z",
    updated_at: "2026-12-20T09:00:00.000Z",
    ...overrides,
  } as unknown as AgendaSubmission;
}

const noopAiTransport: AgendaAiTransport = {
  probeCapabilities: vi.fn().mockResolvedValue({
    enabled: false,
    canAsk: false,
    canAssist: false,
    models: [],
    defaultModel: "",
    reason: "Disabled in unit test",
  }),
  requestSuggestion: vi.fn(),
};

describe("Agenda Studio UX polish regressions", () => {
  it("keeps untouched saved drafts with <ul><li> HTML clean (not dirty) on mount in TipTap composer", async () => {
    const item = makeBaseAgenda();
    const composerManager = new ScopedComposerStateManager();
    const onDirtyChange = vi.fn();

    render(
      <AgendaComposerWorkspace
        agendaId={item.id}
        businessVersion={1}
        selectedItem={item}
        selectedSerial="1"
        isRootSelected
        editable
        locale="en"
        allOutlineText="1. Q4 Strategic Capital & Governance Review"
        activeUsers={[{ id: "user-1", name: "Ayesha Rahman" }] as never}
        governanceBodyOptions={["Board of Directors"]}
        governanceBodies={[{ id: "body-1", name: "Board of Directors" }]}
        docLinks={[]}
        documents={[]}
        versions={[]}
        saving={false}
        docBusy={false}
        composerScope={{ userId: "user-1", tenantId: "tenant-1" }}
        composerManager={composerManager}
        aiTransport={noopAiTransport}
        onDirtyChange={onDirtyChange}
        onSaveItemFields={vi.fn().mockResolvedValue(true)}
        onSaveDescription={vi.fn().mockResolvedValue(true)}
        onUploadDocument={vi.fn()}
        onToggleDocumentLink={vi.fn()}
        onUnlinkDocument={vi.fn()}
        onPreviewDocument={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("First bullet item")).toBeTruthy();
      expect(onDirtyChange).toHaveBeenCalledWith(false);
    });
    expect(screen.queryByRole("button", { name: "Discard edit" })).toBeNull();
    expect(onDirtyChange).not.toHaveBeenCalledWith(true);
  });

  it("marks Presenter as required (*) on root items and optional on child items", () => {
    const rootItem = makeBaseAgenda();
    const { rerender } = render(
      <AgendaItemContextPanel
        agendaId={rootItem.id}
        businessVersion={1}
        selectedItem={rootItem}
        selectedSerial="1"
        isRootSelected
        editable
        locale="en"
        activeUsers={[{ id: "user-1", name: "Ayesha Rahman" }] as never}
        governanceBodyOptions={["Board of Directors"]}
        governanceBodies={[{ id: "body-1", name: "Board of Directors" }]}
        itemLinks={[]}
        documents={[]}
        versions={[]}
        saving={false}
        docBusy={false}
        onSaveItemFields={vi.fn().mockResolvedValue(true)}
        onUploadDocument={vi.fn()}
        onToggleDocumentLink={vi.fn()}
        onUnlinkDocument={vi.fn()}
        onPreviewDocument={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Item details" }));
    expect(screen.getByText("Presenter *")).toBeTruthy();

    rerender(
      <AgendaItemContextPanel
        agendaId={rootItem.id}
        businessVersion={1}
        selectedItem={{ ...rootItem, id: "AGD-CHILD-1", parent_agenda_id: rootItem.id }}
        selectedSerial="1.1"
        isRootSelected={false}
        editable
        locale="en"
        activeUsers={[{ id: "user-1", name: "Ayesha Rahman" }] as never}
        governanceBodyOptions={["Board of Directors"]}
        governanceBodies={[{ id: "body-1", name: "Board of Directors" }]}
        itemLinks={[]}
        documents={[]}
        versions={[]}
        saving={false}
        docBusy={false}
        onSaveItemFields={vi.fn().mockResolvedValue(true)}
        onUploadDocument={vi.fn()}
        onToggleDocumentLink={vi.fn()}
        onUnlinkDocument={vi.fn()}
        onPreviewDocument={vi.fn()}
      />,
    );

    expect(screen.queryByText("Presenter *")).toBeNull();
    expect(screen.getByText("Presenter")).toBeTruthy();
  });

  it("keeps AgendaReviewWorkspace header and tab strip single-row (nowrap) for mobile viewports", () => {
    const meta = createDefaultStudioMetadata({
      business_version: 1,
      studio_managed: true,
    });
    const root = makeBaseAgenda({
      approval_status: "Draft",
      created_by: "user-1",
      studio_metadata: meta,
    });

    const { container } = render(
      <AgendaReviewWorkspace
        root={root}
        childItems={[]}
        allAgendas={[root]}
        studioMeta={meta}
        docLinks={[]}
        documents={[]}
        versions={[]}
        activeUsers={[{ id: "user-1", name: "Ayesha Rahman" }] as never}
        currentUserId="user-1"
        currentUserName="Ayesha Rahman"
        access={{
          loaded: true,
          error: null,
          is_super_admin: true,
          effective_permissions: ["*", "agd_view", "agd_submit", "agd_review", "agd_approve"],
          user_role_ids: ["super_admin"],
          roles: [],
          permissions: [],
          user_assignments: [],
        } as never}
        locale="en"
        busy={false}
        resolveUserName={(id) => (id === "user-1" ? "Ayesha Rahman" : id)}
        onBackToRegister={vi.fn()}
        onCloseModal={vi.fn()}
        onEditDraft={vi.fn()}
        onCreateNewVersion={vi.fn()}
        onApprove={vi.fn().mockResolvedValue(true)}
        onRequestRevision={vi.fn().mockResolvedValue(true)}
        onReject={vi.fn().mockResolvedValue(true)}
        onPostComment={vi.fn().mockResolvedValue(true)}
        onPreviewDocument={vi.fn()}
      />,
    );

    const header = container.querySelector("header") as HTMLElement;
    expect(header).toBeTruthy();
    expect(header.style.flexWrap).toBe("nowrap");

    const tablist = screen.getByRole("tablist", { name: "Agenda review sections" });
    expect(tablist.style.flexWrap).toBe("nowrap");
    expect(tablist.style.overflowX).toBe("auto");
  });

  it("keeps AgendaSendReviewView top header non-wrapping with close button pinned right", () => {
    const meta = createDefaultStudioMetadata({
      business_version: 1,
      studio_managed: true,
    });
    const root = makeBaseAgenda({
      approval_status: "Draft",
      created_by: "user-1",
      studio_metadata: meta,
    });

    const { container } = render(
      <AgendaSendReviewView
        root={root}
        childItems={[]}
        studioMeta={meta}
        docLinks={[]}
        documents={[]}
        versions={[]}
        activeUsers={[{ id: "user-1", name: "Ayesha Rahman" }] as never}
        locale="en"
        currentUserId="user-1"
        access={{
          loaded: true,
          error: null,
          is_super_admin: true,
          effective_permissions: ["*", "agd_view", "agd_submit", "agd_review", "agd_approve"],
          user_role_ids: ["super_admin"],
          roles: [],
          permissions: [],
          user_assignments: [],
        } as never}
        busy={false}
        resolveUserName={(id) => (id === "user-1" ? "Ayesha Rahman" : id)}
        onChangeSubject={vi.fn()}
        onChangeMessage={vi.fn()}
        onBack={vi.fn()}
        onEditSetupRecipients={vi.fn()}
        onSaveDraft={vi.fn()}
        onSendForApproval={vi.fn()}
        onSendAndSelfApprove={vi.fn()}
        onCloseModal={vi.fn()}
      />,
    );

    const header = container.querySelector("header") as HTMLElement;
    expect(header).toBeTruthy();
    expect(header.style.flexWrap).toBe("nowrap");
    expect(screen.getByRole("button", { name: "Close modal" })).toBeTruthy();
    expect(screen.getByRole("complementary", { name: "Preview · v1" })).toBeTruthy();
  });
});
