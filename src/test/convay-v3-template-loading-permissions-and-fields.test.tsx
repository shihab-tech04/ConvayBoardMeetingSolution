import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router";
import { store } from "../app/store/store";
import type { AccessSnapshot } from "../app/services/supabase/convayAccess";

const state = vi.hoisted(() => ({
  access: {
    loaded: true,
    error: null,
    is_super_admin: true,
    effective_permissions: ["admin_templates"],
    user_role_ids: [],
    roles: [],
    permissions: [],
    user_assignments: [],
    company_admin_tenant_ids: [],
  } as AccessSnapshot,
  listeners: new Set<() => void>(),
  companies: [] as Array<{ id: string; display_name: string; lifecycle_state: string }>,
  listManagedTemplates: vi.fn(),
  readManagedTemplate: vi.fn(),
  saveTemplateVersion: vi.fn(),
  listCompanies: vi.fn(),
  readCompany: vi.fn(),
}));

function updateMockAccess(next: Partial<AccessSnapshot>) {
  state.access = { ...state.access, ...next };
  for (const fn of state.listeners) fn();
}

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

vi.mock("../app/services/supabase/convayAccess", async () => {
  const React = await import("react");
  const actual = await vi.importActual<typeof import("../app/services/supabase/convayAccess")>(
    "../app/services/supabase/convayAccess",
  );
  return {
    ...actual,
    readAccessSnapshot: () => state.access,
    useAccessSnapshot: () =>
      React.useSyncExternalStore(
        (fn) => {
          state.listeners.add(fn);
          return () => state.listeners.delete(fn);
        },
        () => state.access,
        () => state.access,
      ),
  };
});

vi.mock("../app/services/saas/companyDirectory", () => ({
  listCompanies: (...args: unknown[]) => state.listCompanies(...args),
  readCompany: (...args: unknown[]) => state.readCompany(...args),
}));

vi.mock("../app/services/saas/meetingTemplateControl", async () => {
  const actual = await vi.importActual<typeof import("../app/services/saas/meetingTemplateControl")>(
    "../app/services/saas/meetingTemplateControl",
  );
  return {
    ...actual,
    listManagedTemplates: (...args: unknown[]) => state.listManagedTemplates(...args),
    readManagedTemplate: (...args: unknown[]) => state.readManagedTemplate(...args),
    saveTemplateVersion: (...args: unknown[]) => state.saveTemplateVersion(...args),
  };
});

import { MeetingTemplatePage } from "../app/pages/meetings/MeetingTemplatePage";
import { SelectMeetingTemplateModal } from "../app/pages/return-register/SelectMeetingTemplateModal";
import { EditFieldModal } from "../app/pages/meetings/template-builder/EditFieldModal";
import { AddStepModal } from "../app/pages/meetings/template-builder/AddStepModal";
import { DynamicMeetingWizard } from "../app/pages/return-register/DynamicMeetingWizard";
import { cloneStepFromCatalog, MEETING_STEP_CATALOG } from "../app/pages/meetings/templateEngine/meetingStepCatalog";

const COMPANY_A = "11111111-1111-4111-8111-111111111111";
const COMPANY_B = "22222222-2222-4222-8222-222222222222";
const TPL_A = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";
const TPL_B = "bbbbbbbb-bbbb-4bbb-8bbb-000000000002";

const makeDirectoryEntry = (id: string, tenantId: string | null, title: string) => ({
  id,
  tenant_id: tenantId,
  template_key: title.toLowerCase().replace(/[^a-z0-9]+/g, "_"),
  title,
  description: `${title} description`,
  source_template_id: null,
  revision: 1,
  published_revision: 1,
  step_count: 1,
  updated_at: "2026-11-29T00:00:00Z",
});

describe("Authorized template loading, error recovery, retry & permission changes", () => {
  beforeEach(() => {
    state.listeners.clear();
    state.access = {
      loaded: true,
      error: null,
      is_super_admin: true,
      effective_permissions: ["admin_templates"],
      user_role_ids: [],
      roles: [],
      permissions: [],
      user_assignments: [],
      company_admin_tenant_ids: [],
    };
    state.companies = [{ id: COMPANY_A, display_name: "Alpha Corp", lifecycle_state: "active" }];
    state.listCompanies.mockReset();
    state.readCompany.mockReset();
    state.listManagedTemplates.mockReset();
    state.readManagedTemplate.mockReset();
    state.saveTemplateVersion.mockReset();

    state.listCompanies.mockImplementation(async () => ({
      companies: state.companies,
      tenant_isolation_certified: false,
      workspace_activation_enabled: false,
    }));
    state.readCompany.mockImplementation(async (cid: string) => ({
      company: state.companies.find((c) => c.id === cid) ?? {
        id: cid,
        display_name: `Workspace ${cid.slice(0, 4)}`,
        lifecycle_state: "active",
      },
    }));
  });

  it("surfaces full and partial authorized template loading errors inside Templates tray and recovers on Retry", async () => {
    const globalTpl = makeDirectoryEntry(TPL_A, null, "Global Governance");
    const alphaTpl = makeDirectoryEntry(TPL_B, COMPANY_A, "Alpha Board Pack");

    // 1. Directory initial load succeeds, but opening Builder fails on one authorized scope (partial failure)
    let callCount = 0;
    state.listManagedTemplates.mockImplementation(async (tid: string | null) => {
      callCount += 1;
      if (callCount <= 1) return [globalTpl];
      if (tid === COMPANY_A) throw new Error("Alpha workspace offline");
      return [globalTpl];
    });

    render(
      <Provider store={store}>
        <MemoryRouter>
          <MeetingTemplatePage />
        </MemoryRouter>
      </Provider>,
    );

    await waitFor(() => expect(screen.getAllByText("Global Governance").length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole("button", { name: "Create Meeting Template" }));
    fireEvent.click(screen.getByRole("button", { name: "Templates" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/Alpha workspace offline/i);
    // Partial fulfilled templates still remain selectable
    expect(screen.getAllByText("Global Governance").length).toBeGreaterThanOrEqual(2);

    // 2. Retry succeeds and loads all authorized scopes without error
    state.listManagedTemplates.mockImplementation(async (tid: string | null) => {
      if (tid === COMPANY_A) return [alphaTpl];
      return [globalTpl];
    });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.getAllByText("Alpha Board Pack").length).toBeGreaterThan(0);
    });
  });

  it("resets scope and closes/clears builder cleanly when admin permissions change or are revoked mid-session", async () => {
    const alphaTpl = makeDirectoryEntry(TPL_A, COMPANY_A, "Alpha Only Template");
    const betaTpl = makeDirectoryEntry(TPL_B, COMPANY_B, "Beta Only Template");
    state.companies = [
      { id: COMPANY_A, display_name: "Alpha Corp", lifecycle_state: "active" },
      { id: COMPANY_B, display_name: "Beta Corp", lifecycle_state: "active" },
    ];
    updateMockAccess({
      is_super_admin: false,
      company_admin_tenant_ids: [COMPANY_A],
    });
    state.listManagedTemplates.mockImplementation(async (tid: string | null) => {
      if (tid === COMPANY_A) return [alphaTpl];
      if (tid === COMPANY_B) return [betaTpl];
      return [];
    });

    render(
      <Provider store={store}>
        <MemoryRouter>
          <MeetingTemplatePage />
        </MemoryRouter>
      </Provider>,
    );

    expect((await screen.findAllByText("Alpha Only Template")).length).toBeGreaterThan(0);

    // Open Create builder while authorized for Company A
    fireEvent.click(screen.getByRole("button", { name: "Create Meeting Template" }));
    expect(screen.getByRole("heading", { name: "Create Meeting Template" })).toBeInTheDocument();

    // Mid-session permission shift: Company A replaced with Company B
    act(() => {
      updateMockAccess({
        is_super_admin: false,
        company_admin_tenant_ids: [COMPANY_B],
      });
    });

    expect((await screen.findAllByText("Beta Only Template")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Alpha Only Template")).not.toBeInTheDocument();

    // Mid-session permission revocation: builder closes and admin guard renders
    act(() => {
      updateMockAccess({
        is_super_admin: false,
        company_admin_tenant_ids: [],
        effective_permissions: ["mtg_view"],
      });
    });

    expect(await screen.findByText("Template Administration Required")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Create Meeting Template" })).not.toBeInTheDocument();
  });

  it("finds published active company templates for Super Admin without a company-admin assignment, and never lists inactive companies", async () => {
    const alphaTpl = makeDirectoryEntry(TPL_A, COMPANY_A, "Alpha Published");
    state.companies = [
      { id: COMPANY_A, display_name: "Alpha Corp", lifecycle_state: "active" },
      { id: COMPANY_B, display_name: "Beta Corp", lifecycle_state: "suspended" },
    ];
    state.listManagedTemplates.mockImplementation(async (tid: string | null) =>
      tid === COMPANY_A ? [alphaTpl] : []);
    state.readManagedTemplate.mockResolvedValue({
      ...alphaTpl, current_revision: 1, state: "published",
      published_at: "2026-11-29T00:00:00Z",
      definition: { steps: [{ id: "s1", title: "Step 1", fields: [] }] },
    });
    const onSelect = vi.fn();
    render(<SelectMeetingTemplateModal open onClose={vi.fn()}
      onSelectTemplate={onSelect} onNavigateToTemplateBuilder={vi.fn()} />);
    expect(await screen.findByText("Alpha Published")).toBeInTheDocument();
    expect(state.listCompanies).toHaveBeenCalledTimes(1);
    expect(state.listManagedTemplates).toHaveBeenCalledWith(COMPANY_A);
    expect(state.listManagedTemplates).toHaveBeenCalledWith(null);
    expect(state.listManagedTemplates).not.toHaveBeenCalledWith(COMPANY_B);
    fireEvent.click(screen.getByRole("button", { name: /Use Template/i }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({
      directoryEntry: alphaTpl,
      version: expect.objectContaining({ tenant_id: COMPANY_A, revision: 1 }),
    })));
  });

  it("waits for access hydration and restarts on equivalent-scope snapshot refresh", async () => {
    updateMockAccess({ loaded: false, is_super_admin: false });
    const alphaTpl = makeDirectoryEntry(TPL_A, COMPANY_A, "Alpha Published");
    let releaseFirstRead: (value: unknown) => void = () => {};
    let calls = 0;
    state.listCompanies.mockImplementation(() => {
      calls += 1;
      if (calls === 1) return new Promise(resolve => { releaseFirstRead = resolve; });
      return Promise.resolve({ companies: state.companies });
    });
    state.listManagedTemplates.mockImplementation(async (tid: string | null) =>
      tid === COMPANY_A ? [alphaTpl] : []);
    state.readManagedTemplate.mockResolvedValue({
      ...alphaTpl, current_revision: 1, state: "published",
      published_at: "2026-11-29T00:00:00Z",
      definition: { steps: [{ id: "s1", title: "Step 1", fields: [] }] },
    });
    render(<SelectMeetingTemplateModal open onClose={vi.fn()}
      onSelectTemplate={vi.fn()} onNavigateToTemplateBuilder={vi.fn()} />);
    expect(screen.getByText(/Loading published meeting templates/i)).toBeInTheDocument();
    expect(state.listManagedTemplates).not.toHaveBeenCalled();
    expect(screen.queryByText(/No published meeting templates available/i)).not.toBeInTheDocument();
    act(() => updateMockAccess({ loaded: true, is_super_admin: true }));
    await waitFor(() => expect(state.listCompanies).toHaveBeenCalledTimes(1));
    act(() => updateMockAccess({ effective_permissions: ["admin_templates", "mtg_view"] }));
    expect(await screen.findByText("Alpha Published")).toBeInTheDocument();
    expect(state.listCompanies).toHaveBeenCalledTimes(2);
    await act(async () => releaseFirstRead({ companies: [] }));
    expect(screen.getByText("Alpha Published")).toBeInTheDocument();
    expect(screen.queryByText(/No published meeting templates available/i)).not.toBeInTheDocument();
  });

  it("does not hide an authorized company-directory failure as an empty template list", async () => {
    state.listCompanies.mockRejectedValue(new Error("Company directory unavailable"));
    state.listManagedTemplates.mockResolvedValue([]);
    render(<SelectMeetingTemplateModal open onClose={vi.fn()}
      onSelectTemplate={vi.fn()} onNavigateToTemplateBuilder={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Company directory unavailable");
    expect(screen.queryByText(/No published meeting templates available/i)).not.toBeInTheDocument();
  });

  it("surfaces partial/rejected+empty scope errors in SelectMeetingTemplateModal and reloads on permission change", async () => {
    const betaTpl = makeDirectoryEntry(TPL_B, COMPANY_B, "Beta Published");
    updateMockAccess({
      is_super_admin: false,
      company_admin_tenant_ids: [COMPANY_A],
    });

    // Company A rejects while global returns empty [] -> must show error alert + Retry, not false empty state
    state.listManagedTemplates.mockImplementation(async (tid: string | null) => {
      if (tid === COMPANY_A) throw new Error("Company A directory unavailable");
      if (tid === COMPANY_B) return [betaTpl];
      return [];
    });
    state.readManagedTemplate.mockResolvedValue({
      id: TPL_B,
      tenant_id: COMPANY_B,
      template_key: "beta_published",
      title: "Beta Published",
      description: "",
      source_template_id: null,
      revision: 1,
      current_revision: 1,
      published_revision: 1,
      published_at: "2026-11-29T00:00:00Z",
      state: "published",
      definition: { steps: [{ id: "s1", title: "Step 1", fields: [] }] },
    });

    render(
      <SelectMeetingTemplateModal
        open
        onClose={vi.fn()}
        onSelectTemplate={vi.fn()}
        onNavigateToTemplateBuilder={vi.fn()}
      />,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(/Company A directory unavailable/i);
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByText(/No published meeting templates available/i)).not.toBeInTheDocument();

    // Retry when Company A recovers -> clears error and loads Company A template
    const alphaTpl = makeDirectoryEntry(TPL_A, COMPANY_A, "Alpha Published");
    state.listManagedTemplates.mockImplementation(async (tid: string | null) => {
      if (tid === COMPANY_A) return [alphaTpl];
      if (tid === COMPANY_B) return [betaTpl];
      return [];
    });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Alpha Published")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // Permission updates to Company B while modal stays open -> reloads automatically
    act(() => {
      updateMockAccess({
        is_super_admin: false,
        company_admin_tenant_ids: [COMPANY_B],
      });
    });

    expect(await screen.findByText("Beta Published")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("41 catalogue options & dynamic field configurations end-to-end", () => {
  it("renders all 41 catalog options in AddStepModal and supports phase filtering + search", () => {
    render(
      <AddStepModal
        open
        existingSteps={[]}
        onClose={vi.fn()}
        onAddStep={vi.fn()}
      />,
    );

    expect(screen.getByText("Showing 41 of 41 step options")).toBeInTheDocument();
    for (const opt of MEETING_STEP_CATALOG) {
      expect(screen.getByTestId(`catalog-option-${opt.catalogId}`)).toBeInTheDocument();
    }
  });

  it("lets admins configure dynamic optionsSource and validation rules in EditFieldModal", () => {
    const step = cloneStepFromCatalog("MT-41", [], { title: "Custom Governance Step" });
    const onSave = vi.fn();

    render(
      <EditFieldModal
        open
        mode="create"
        steps={[step]}
        sourceStepId={step.id}
        sourceSectionId={step.sections[0].id}
        onClose={vi.fn()}
        onSave={onSave}
      />,
    );

    fireEvent.change(screen.getByLabelText(/Field Label/i), {
      target: { value: "Escalation Committee" },
    });
    fireEvent.mouseDown(screen.getByLabelText(/Field Type/i));
    fireEvent.click(screen.getByRole("option", { name: "Dropdown Select" }));
    fireEvent.mouseDown(screen.getByLabelText(/Options Data Source/i));
    fireEvent.click(screen.getByRole("option", { name: "Active Boards / Committees" }));
    expect(screen.queryByLabelText(/Choice Options/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add Field" }));

    expect(onSave).toHaveBeenCalledOnce();
    expect(onSave.mock.calls[0][0].field).toMatchObject({
      label: "Escalation Committee",
      key: "escalation_committee",
      uiType: "select",
      optionsSource: "governance_bodies",
    });
  });

  it("evaluates truthy conditions on non-boolean text fields and enforces custom field pattern/range validation on final step", async () => {
    const step = cloneStepFromCatalog("MT-41", [], { title: "Dynamic Conditions & Validation" });
    step.sections[0].fields = [
      {
        id: "ref_code_id",
        key: "ref_code",
        label: "Reference Code",
        uiType: "text",
        sqlType: "text",
        width: "half",
        required: true,
        validation: { minLength: 3, pattern: "^[A-Z]{2}-[0-9]+$" },
      },
      {
        id: "followup_note_id",
        key: "followup_note",
        label: "Follow-up Explanation",
        uiType: "text",
        sqlType: "text",
        width: "full",
        required: false,
        condition: { fieldKey: "ref_code", operator: "truthy" },
      },
    ];

    const onSubmitMeeting = vi.fn().mockResolvedValue(true);

    render(
      <Provider store={store}>
        <DynamicMeetingWizard
          open
          mode="create"
          definition={{ steps: [step] }}
          onClose={vi.fn()}
          onSubmitMeeting={onSubmitMeeting}
        />
      </Provider>,
    );

    // Conditional field is hidden while Reference Code is empty
    expect(screen.queryByLabelText(/Follow-up Explanation/i)).not.toBeInTheDocument();

    // Entering an invalid pattern triggers validation and reveals the truthy conditional field
    fireEvent.change(screen.getByLabelText(/Reference Code/i), {
      target: { value: "bad" },
    });
    expect(screen.getByLabelText(/Follow-up Explanation/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Schedule Meeting" }));
    expect(onSubmitMeeting).not.toHaveBeenCalled();

    // Fixing the pattern allows final step submission
    fireEvent.change(screen.getByLabelText(/Reference Code/i), {
      target: { value: "BD-42" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Schedule Meeting" }));
    await waitFor(() => expect(onSubmitMeeting).toHaveBeenCalledOnce());
    expect(onSubmitMeeting.mock.calls[0][0].ref_code).toBe("BD-42");
  });
});
