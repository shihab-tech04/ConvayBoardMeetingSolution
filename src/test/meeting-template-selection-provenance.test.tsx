import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Provider } from "react-redux";
import { toast } from "sonner";
import { store } from "../app/store/store";
import * as templateControl from "../app/services/saas/meetingTemplateControl";
import * as companyDirectory from "../app/services/saas/companyDirectory";
import * as accessModule from "../app/services/supabase/convayAccess";
import { SelectMeetingTemplateModal } from "../app/pages/return-register/SelectMeetingTemplateModal";
import { MeetingTemplatePage } from "../app/pages/meetings/MeetingTemplatePage";
import { buildClassicBoardMeetingDefinition } from "../app/pages/meetings/templateEngine/meetingStepCatalog";
import { serializeToSqlDefinition } from "../app/pages/meetings/templateEngine/templateSchema";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const STARTER_ID = "22222222-2222-4222-8222-222222222222";
const DRAFT_STARTER_ID = "44444444-4444-4444-8444-444444444444";

describe("Meeting template selection and copy provenance", () => {
  const sqlDef = serializeToSqlDefinition(buildClassicBoardMeetingDefinition());

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(toast, "error").mockImplementation(() => "");
    vi.spyOn(toast, "success").mockImplementation(() => "");
    vi.spyOn(accessModule, "useAccessSnapshot").mockReturnValue({
      loaded: true,
      is_super_admin: true,
      authenticated: true,
      account_status: "active",
      account_role: "super_admin",
      permissions: [],
      memberships: [],
      company_admin_tenant_ids: [],
      error: null,
    } as unknown as ReturnType<typeof accessModule.useAccessSnapshot>);
    vi.spyOn(accessModule, "readAccessSnapshot").mockReturnValue({
      loaded: true,
      is_super_admin: true,
      authenticated: true,
      account_status: "active",
      account_role: "super_admin",
      permissions: [],
      memberships: [],
      company_admin_tenant_ids: [],
      error: null,
    } as unknown as ReturnType<typeof accessModule.readAccessSnapshot>);
  });

  it("SelectMeetingTemplateModal shows template_key and version and rejects unpublished readback", async () => {
    const entry: templateControl.MeetingTemplateDirectoryEntry = {
      id: STARTER_ID,
      tenant_id: null,
      template_key: "global_board_std",
      title: "Standard Board Template",
      description: "Published board flow",
      source_template_id: null,
      revision: 3,
      published_revision: 2,
      step_count: 5,
      updated_at: "2026-12-23T00:00:00Z",
    };
    const onSelect = vi.fn();

    vi.spyOn(companyDirectory, "listCompanies").mockResolvedValue({
      companies: [], tenant_isolation_certified: false, workspace_activation_enabled: false,
    });
    vi.spyOn(templateControl, "listManagedTemplates").mockResolvedValue([entry]);
    const readSpy = vi
      .spyOn(templateControl, "readManagedTemplate")
      // First call prefetches card steps
      .mockResolvedValueOnce({
        id: STARTER_ID,
        tenant_id: null,
        template_key: entry.template_key,
        title: entry.title,
        description: entry.description,
        source_template_id: null,
        revision: 2,
        current_revision: 3,
        published_revision: 2,
        state: "published",
        published_at: "2026-12-22T00:00:00Z",
        definition: sqlDef,
      })
      // Second call (on click Use Template) returns an unpublished draft -> must be rejected
      .mockResolvedValueOnce({
        id: STARTER_ID,
        tenant_id: null,
        template_key: entry.template_key,
        title: entry.title,
        description: entry.description,
        source_template_id: null,
        revision: 2,
        current_revision: 3,
        published_revision: 2,
        state: "draft",
        published_at: null,
        definition: sqlDef,
      });

    render(
      <SelectMeetingTemplateModal
        open
        onClose={vi.fn()}
        onSelectTemplate={onSelect}
        onNavigateToTemplateBuilder={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("Standard Board Template")).toBeInTheDocument();
    });
    expect(screen.getByText("global_board_std")).toBeInTheDocument();
    expect(screen.getByText("v2")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Use template Standard Board Template" }));

    await waitFor(() => {
      expect(readSpy).toHaveBeenCalledTimes(2);
      expect(screen.getByRole("alert")).toHaveTextContent(
        /did not match the selected published version/i,
      );
    });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("MeetingTemplatePage opens published_revision (not newer draft revision) on Copy Starter and refuses unpublished starters", async () => {
    const publishedWithNewerDraft: templateControl.MeetingTemplateDirectoryEntry = {
      id: STARTER_ID,
      tenant_id: null,
      template_key: "global_board_live",
      title: "Global Board Live",
      description: "Live v2 with draft v3",
      source_template_id: null,
      revision: 3,
      published_revision: 2,
      step_count: 5,
      updated_at: "2026-12-23T00:00:00Z",
    };
    const unpublishedDraft: templateControl.MeetingTemplateDirectoryEntry = {
      id: DRAFT_STARTER_ID,
      tenant_id: null,
      template_key: "global_board_draft",
      title: "Global Board Draft",
      description: "Unpublished",
      source_template_id: null,
      revision: 1,
      published_revision: null,
      step_count: 5,
      updated_at: "2026-12-23T00:00:00Z",
    };

    vi.spyOn(companyDirectory, "listCompanies").mockResolvedValue({
      companies: [
        {
          id: TENANT_ID,
          display_name: "Acme Active Corp",
          lifecycle_state: "active",
          created_at: "2026-12-01T00:00:00Z",
          updated_at: "2026-12-01T00:00:00Z",
          active_member_count: 2,
          published_template_count: 0,
        },
      ],
      tenant_isolation_certified: false,
      workspace_activation_enabled: false,
    });
    vi.spyOn(templateControl, "listManagedTemplates").mockResolvedValue([
      publishedWithNewerDraft,
      unpublishedDraft,
    ]);
    const readSpy = vi.spyOn(templateControl, "readManagedTemplate").mockResolvedValue({
      id: STARTER_ID,
      tenant_id: null,
      template_key: publishedWithNewerDraft.template_key,
      title: publishedWithNewerDraft.title,
      description: publishedWithNewerDraft.description,
      source_template_id: null,
      revision: 2,
      current_revision: 3,
      published_revision: 2,
      state: "published",
      published_at: "2026-12-22T00:00:00Z",
      definition: sqlDef,
    });

    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={["/meetings/meeting-templates"]}>
          <MeetingTemplatePage />
        </MemoryRouter>
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getAllByText("Global Board Live").length).toBeGreaterThanOrEqual(1);
      expect(screen.getAllByText("Global Board Draft").length).toBeGreaterThanOrEqual(1);
    });

    // Click Copy Starter on the unpublished draft row -> refused without opening builder or calling readManagedTemplate.
    const draftRow = screen.getAllByText("Global Board Draft")[0].closest("tr");
    const liveRow = screen.getAllByText("Global Board Live")[0].closest("tr");
    expect(draftRow).not.toBeNull();
    expect(liveRow).not.toBeNull();

    const draftCopyBtn = draftRow!.querySelector('button[title="Copy Starter"], button[aria-label*="Copy Starter"]') as HTMLButtonElement | null;
    const liveCopyBtn = liveRow!.querySelector('button[title="Copy Starter"], button[aria-label*="Copy Starter"]') as HTMLButtonElement | null;
    expect(draftCopyBtn).not.toBeNull();
    expect(liveCopyBtn).not.toBeNull();

    fireEvent.click(draftCopyBtn!);
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringContaining("Only published global starter templates can be copied"),
    );
    expect(readSpy).not.toHaveBeenCalled();

    // Click Copy Starter on Global Board Live (current v3, published v2) -> fetches exact published v2!
    fireEvent.click(liveCopyBtn!);
    await waitFor(() => {
      expect(readSpy).toHaveBeenCalledWith(STARTER_ID, 2);
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(screen.getByDisplayValue("Global Board Live (Company Copy)")).toBeInTheDocument();
    });

    // Close dialog and verify Edit Template opens in edit mode (not silently overridden by view mode).
    const dialog = screen.getByRole("dialog");
    fireEvent.click(
      Array.from(dialog.querySelectorAll("button")).find(
        (b) => /^(Cancel|Close)$/i.test(b.textContent?.trim() ?? "") || /^Close/i.test(b.getAttribute("aria-label") ?? ""),
      )!,
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    const liveEditBtn = liveRow!.querySelector('button[title="Edit Template"], button[aria-label*="Edit Template"]') as HTMLButtonElement | null;
    expect(liveEditBtn).not.toBeNull();
    readSpy.mockClear();
    fireEvent.click(liveEditBtn!);
    await waitFor(() => {
      expect(readSpy).toHaveBeenCalledWith(STARTER_ID, 3);
      expect(screen.getByRole("dialog")).toHaveTextContent(/Edit Meeting Template/i);
    });
  });
});
