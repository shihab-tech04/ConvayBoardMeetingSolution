import React from "react";
import { readFileSync } from "node:fs";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import type { PageCfg } from "../app/pages/modulePageUtils";

const state = vi.hoisted(() => ({
  loading: false,
  error: null as string | null,
  refresh: vi.fn(async () => undefined),
  capturedCfgs: [] as PageCfg[],
}));

vi.mock("../app/components/pages/GeneratedTablePage", () => ({
  GenPage: ({ cfg }: { cfg: PageCfg }) => {
    state.capturedCfgs.push(cfg);
    return (
      <div data-testid="captured-genpage">
        <span>{cfg.title}</span>
        {cfg.dataError && (
          <button type="button" onClick={() => void cfg.onDataRetry?.()}>
            Retry loading
          </button>
        )}
      </div>
    );
  },
}));

vi.mock("../app/components/documents/DocumentDetailsDrawer", () => ({
  DocumentDetailsDrawer: () => null,
}));

vi.mock("../app/components/documents/DocumentComposerModal", () => ({
  DocumentComposerModal: () => null,
}));

vi.mock("../app/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: "USR-1", name: "QA Maker", employeeId: "E-1", role: "company_admin" }),
}));

vi.mock("../app/hooks/useEntityRegistry", async (original) => {
  const actual = await original<typeof import("../app/hooks/useEntityRegistry")>();
  return {
    ...actual,
    createEntityRegistry: () => () => ({
      items: [],
      loading: state.loading,
      error: state.error,
      refresh: state.refresh,
      add: vi.fn(async () => true),
      update: vi.fn(async () => true),
    }),
  };
});

vi.mock("../app/data/boardMeetingData", async (original) => {
  const actual = await original<typeof import("../app/data/boardMeetingData")>();
  const reg = () => ({
    items: [],
    loading: state.loading,
    error: state.error,
    refresh: state.refresh,
    add: vi.fn(async () => true),
    update: vi.fn(async () => true),
  });
  return {
    ...actual,
    useMeetingRegistry: reg,
    useGovernanceRegistry: reg,
    useParticipantGroupRegistry: reg,
    useDocumentRegistry: reg,
    useAgendaRegistry: () => ({ items: [], loading: false, error: null, refresh: vi.fn() }),
    useAgendaDocumentLinkRegistry: () => ({ items: [], loading: false, error: null, refresh: vi.fn() }),
  };
});

import { ReturnViewApprovalPage } from "../app/pages/return-register/ReturnViewApprovalPage";
import { InvalidListPage } from "../app/pages/psr-verification/InvalidListPage";
import { TransferHistoryPage } from "../app/pages/psr-verification/TransferHistoryPage";
import { ParticipantGroupsPage } from "../app/pages/governance/ParticipantGroupsPage";
import { DocumentLibraryPage } from "../app/pages/agenda-documents/DocumentLibraryPage";

describe("Register loading, error, retry, and KPI suppression guards", () => {
  beforeEach(() => {
    state.loading = false;
    state.error = null;
    state.refresh.mockClear();
    state.capturedCfgs.length = 0;
  });

  it("suppresses KPIs and wires loading/error/retry across GenPage governance and overview routes", async () => {
    state.loading = true;
    render(
      <MemoryRouter>
        <ReturnViewApprovalPage />
        <InvalidListPage />
        <TransferHistoryPage />
        <ParticipantGroupsPage />
      </MemoryRouter>,
    );
    expect(state.capturedCfgs).toHaveLength(4);
    for (const cfg of state.capturedCfgs) {
      expect(cfg.dataLoading).toBe(true);
      expect(cfg.kpis).toBeUndefined();
    }

    state.capturedCfgs.length = 0;
    state.loading = false;
    state.error = "RLS read denied";
    render(
      <MemoryRouter>
        <ReturnViewApprovalPage />
        <InvalidListPage />
        <TransferHistoryPage />
        <ParticipantGroupsPage />
      </MemoryRouter>,
    );
    expect(state.capturedCfgs).toHaveLength(4);
    for (const cfg of state.capturedCfgs) {
      expect(cfg.dataError).toBe("RLS read denied");
      expect(cfg.kpis).toBeUndefined();
      await cfg.onDataRetry?.();
    }
    expect(state.refresh).toHaveBeenCalled();
  });

  it("guards DocumentLibraryPage against loading and error states without showing false zero KPIs", () => {
    state.loading = true;
    const { rerender } = render(
      <MemoryRouter>
        <DocumentLibraryPage />
      </MemoryRouter>,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Loading documents");
    expect(screen.getByRole("button", { name: "Add Document" })).toBeDisabled();

    state.loading = false;
    state.error = "Supabase document fetch failed";
    rerender(
      <MemoryRouter>
        <DocumentLibraryPage />
      </MemoryRouter>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Documents could not be loaded");
    expect(screen.getByRole("button", { name: "Add Document" })).toBeDisabled();
    expect(screen.getByLabelText("Total Documents: —")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry loading" }));
    expect(state.refresh).toHaveBeenCalledTimes(1);
  });

  it("reconciles PR #399 SQL owner-stamp and AI item-context migrations with controller expectations", () => {
    const aiCtx = readFileSync("supabase/migrations/20261220160000_convay_agenda_ai_item_context.sql", "utf8");
    const ownerStamp = readFileSync("supabase/migrations/20261220170000_convay_agenda_hierarchy_owner_stamp.sql", "utf8");
    const coreSql = readFileSync("supabase/sql/agenda_studio_phase1_draft_core.sql", "utf8");
    const controller = readFileSync("src/app/components/agenda/studio/useAgendaStudioController.ts", "utf8");

    expect(aiCtx).toContain("CREATE OR REPLACE FUNCTION convay_private.studio_ai_context");
    expect(ownerStamp).toContain("'owner_user_id',actor::text");
    expect(coreSql).toContain("'owner_user_id',actor::text");
    expect(controller).toContain("createdRow.owner_user_id");
  });
});
