import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { PageCfg, RowAction, TableRow } from "../app/pages/modulePageUtils";
import { bindEntityWorkspace } from "../app/hooks/entityRecordScope";

const {
  mockAuthenticatedRequest,
  mockManageMeetingPack,
  mockGetOriginalFile,
  mockPublishAtomic,
  mockRegistryAdd,
  mockRegistryUpdate,
  mockPacksRefresh,
  mockLinksRefresh,
  toastSuccess,
  toastError,
} = vi.hoisted(() => ({
  mockAuthenticatedRequest: vi.fn(),
  mockManageMeetingPack: vi.fn(),
  mockGetOriginalFile: vi.fn(),
  mockPublishAtomic: vi.fn(),
  mockRegistryAdd: vi.fn(async () => true),
  mockRegistryUpdate: vi.fn(async () => true),
  mockPacksRefresh: vi.fn(async () => undefined),
  mockLinksRefresh: vi.fn(async () => undefined),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

const TENANT_ID = "11111111-1111-4111-8111-111111111111";

vi.mock("sonner", () => ({
  toast: {
    success: toastSuccess,
    error: toastError,
    warning: vi.fn(),
  },
}));

vi.mock("../app/services/supabase/convayAuth", () => ({
  convayAuth: {
    authenticatedRequest: mockAuthenticatedRequest,
    restore: vi.fn(async () => ({ user_id: "user-1", display_name: "Board Secretary" })),
    registry: vi.fn(async () => ({ records: [] })),
  },
}));

vi.mock("../app/services/meetings/preMeetingRpcService", () => ({
  preMeetingRpcService: {
    manageMeetingPack: mockManageMeetingPack,
  },
}));

vi.mock("../app/services/repositories/supabaseDocumentContentStore", () => ({
  supabaseDocumentContentStore: {
    getOriginalFile: mockGetOriginalFile,
  },
}));

vi.mock("../app/services/meetings/meetingLifecycleService", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../app/services/meetings/meetingLifecycleService")>()),
  publishBoardPackAtomic: mockPublishAtomic,
}));

const scopedDraftPack = bindEntityWorkspace(
  {
    id: "pack-uuid-1",
    pack_id: "BPK-2026-0001",
    pack_title: "Q4 Scoped Board Pack",
    related_meeting: "MTG-2026-001",
    meeting_id: "MTG-2026-001",
    meeting_title: "Q4 Board Meeting",
    committee: "Main Board",
    meeting_date: "2026-12-30",
    version: "V1",
    approval_status: "Draft",
    document_count: "1",
    review_completion: "0%",
    publication_date: "",
    change_summary: "Initial pack",
    access_policy: "Confirmed Participants Only",
    created_by: "Board Secretary",
    created_at: "2026-12-26T00:00:00Z",
  },
  TENANT_ID,
);

const legacyDraftPack = bindEntityWorkspace(
  {
    id: "pack-legacy-1",
    pack_id: "BPK-2026-0099",
    pack_title: "Legacy Pack",
    related_meeting: "MTG-2026-002",
    meeting_id: "MTG-2026-002",
    meeting_title: "Legacy Meeting",
    committee: "Main Board",
    meeting_date: "2026-12-31",
    version: "V1",
    approval_status: "Draft",
    document_count: "0",
    review_completion: "0%",
    publication_date: "",
    change_summary: "Legacy",
    access_policy: "",
    created_by: "Board Secretary",
    created_at: "2026-12-26T00:00:00Z",
  },
  null,
);

const scopedPendingPack = bindEntityWorkspace(
  {
    ...scopedDraftPack,
    id: "pack-uuid-2",
    pack_id: "BPK-2026-0002",
    pack_title: "Q4 Pending Pack",
    approval_status: "Pending Approval",
  },
  TENANT_ID,
);

const scopedPublishedPack = bindEntityWorkspace(
  {
    ...scopedDraftPack,
    id: "pack-uuid-3",
    pack_id: "BPK-2026-0003",
    pack_title: "Q4 Published Pack",
    approval_status: "Published",
  },
  TENANT_ID,
);

let mockPacks = [scopedDraftPack, scopedPendingPack, scopedPublishedPack, legacyDraftPack];

vi.mock("../app/data/boardMeetingData", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../app/data/boardMeetingData")>()),
  useBoardPackRegistry: () => ({
    items: mockPacks,
    loading: false,
    error: null,
    getById: (id: string) => mockPacks.find((p) => p.id === id),
    getRevision: () => 2,
    add: mockRegistryAdd,
    update: mockRegistryUpdate,
    refresh: mockPacksRefresh,
  }),
  useMeetingRegistry: () => ({
    items: [
      bindEntityWorkspace(
        {
          id: "mtg-uuid-1",
          meeting_id: "MTG-2026-001",
          meeting_title: "Q4 Board Meeting",
          committee: "Main Board",
          meeting_date: "2026-12-30",
        },
        TENANT_ID,
      ),
    ],
    loading: false,
    error: null,
    refresh: vi.fn(async () => undefined),
  }),
  useDocumentRegistry: () => ({
    items: [
      {
        id: "doc-1",
        doc_id: "DOC-001",
        doc_name: "Financial Statements",
        version: "1.0",
        related_meeting: "MTG-2026-001",
      },
    ],
    loading: false,
    error: null,
  }),
  useDocumentVersionRegistry: () => ({
    items: [
      {
        id: "ver-1",
        document_id: "DOC-001",
        version_id: "v1-uuid",
        version_number: "1.0",
      },
    ],
    loading: false,
    error: null,
  }),
  useDeliveryRegistry: () => ({
    items: [],
    refresh: vi.fn(async () => undefined),
  }),
  useMeetingDocumentLinkRegistry: () => ({
    items: [{ id: "mdl-1", meeting_id: "MTG-2026-001", document_id: "DOC-001" }],
  }),
}));

vi.mock("../app/data/documentWorkspaceData", () => ({
  useBoardPackDocumentLinkRegistry: () => ({
    items: [
      {
        id: "link-1",
        board_pack_id: "BPK-2026-0001",
        document_id: "DOC-001",
        document_name: "Financial Statements",
        linked_version_id: "v1-uuid",
        link_status: "active",
      },
    ],
    refresh: mockLinksRefresh,
  }),
  useDocumentAcknowledgementRegistry: () => ({ items: [] }),
}));

vi.mock("../app/services/supabase/convayAccess", () => {
  const snapshot = {
    loaded: true,
    error: null,
    is_super_admin: false,
    effective_permissions: ["pack_create", "pack_publish", "doc_download", "doc_edit", "doc_share"],
  };
  return {
    useAccessSnapshot: () => snapshot,
    readAccessSnapshot: () => snapshot,
  };
});

vi.mock("../app/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: "user-1", name: "Board Secretary", email: "sec@convay.example" }),
}));

let capturedCfg: PageCfg | null = null;
vi.mock("../app/components/pages/GeneratedTablePage", () => ({
  GenPage: ({ cfg }: { cfg: PageCfg }) => {
    capturedCfg = cfg;
    return (
      <div>
        <h1>{cfg.title}</h1>
        {cfg.rows.map((row) => {
          const actions: RowAction[] = cfg.drawerActionsResolver ? cfg.drawerActionsResolver(row) : [];
          return (
            <div key={String(row.id)} data-testid={`pack-row-${row.id}`}>
              <span>{String(row.pack_title)}</span>
              {actions.map((action) => (
                <button
                  key={`${row.id}-${action.id}`}
                  data-testid={`action-${row.id}-${action.id}`}
                  disabled={action.enabled === false}
                  onClick={() => cfg.onCustomAction?.(action.id, row)}
                >
                  {action.label}
                </button>
              ))}
            </div>
          );
        })}
      </div>
    );
  },
}));

import {
  boardPackLifecycleService,
  createScopedBoardPackDownloadGateway,
} from "../app/services/meetings/boardPackLifecycleService";
import { BoardPacksPage } from "../app/pages/agenda-documents/BoardPacksPage";
import {
  CreateBoardPackModal,
  PublishBoardPackModal,
} from "../app/pages/meetings/modals/DocumentPackReadinessModals";

describe("Section 2: Board Pack server lifecycle and download integration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    capturedCfg = null;
    mockPacks = [scopedDraftPack, scopedPendingPack, scopedPublishedPack, legacyDraftPack];
  });

  it("wires convay_board_pack_lifecycle actions through boardPackLifecycleService", async () => {
    mockAuthenticatedRequest.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          recordId: "pack-uuid-1",
          packId: "BPK-2026-0001",
          version: "V1",
          status: "Draft",
          revision: 1,
          familyId: "pack-uuid-1",
        }),
        { status: 200 },
      ),
    );

    const created = await boardPackLifecycleService.createPack({
      tenantId: TENANT_ID,
      meetingId: "MTG-2026-001",
      packTitle: "Q4 Scoped Board Pack",
      requestId: "22222222-2222-4222-8222-222222222222",
    });

    expect(created.revision).toBe(1);
    const [path, init] = mockAuthenticatedRequest.mock.calls[0];
    expect(path).toBe("/rest/v1/rpc/convay_board_pack_lifecycle");
    expect(JSON.parse(String(init.body))).toMatchObject({
      p_action: "create",
      p_tenant_id: TENANT_ID,
      p_pack_id: null,
      p_request_id: "22222222-2222-4222-8222-222222222222",
    });
  });

  it("retrieves published manifest, pinned storage originals, and records server download receipt", async () => {
    mockManageMeetingPack
      .mockResolvedValueOnce({
        status: "ok",
        data: {
          raw: {
            packId: "BPK-2026-0003",
            manifestId: "33333333-3333-4333-8333-333333333333",
            approvalStatus: "Published",
            frozenRevision: 4,
            expiresAt: "2026-12-27T12:00:00Z",
            files: [{ documentId: "DOC-001", versionId: "v1-uuid", fileName: "Financials.pdf", sizeBytes: 12 }],
          },
        },
      })
      .mockResolvedValueOnce({
        status: "ok",
        data: {
          raw: {
            receiptId: "44444444-4444-4444-8444-444444444444",
            recordedAt: "2026-12-27T10:00:00Z",
          },
        },
      });
    mockGetOriginalFile.mockResolvedValueOnce(new Blob(["%PDF-1.4"], { type: "application/pdf" }));

    const gw = createScopedBoardPackDownloadGateway(TENANT_ID);
    const manifest = await gw.requestManifest("pack-uuid-3");
    const original = await gw.loadOriginal("DOC-001", "v1-uuid");
    const receipt = await gw.confirmReceipt("pack-uuid-3", "33333333-3333-4333-8333-333333333333");

    expect(manifest).toMatchObject({ approvalStatus: "Published", frozenRevision: 4 });
    expect(original).toBeInstanceOf(Blob);
    expect(receipt).toMatchObject({ receiptId: "44444444-4444-4444-8444-444444444444" });
    expect(mockManageMeetingPack).toHaveBeenNthCalledWith(1, expect.objectContaining({ action: "manifest", tenantId: TENANT_ID }));
    expect(mockManageMeetingPack).toHaveBeenNthCalledWith(2, expect.objectContaining({ action: "receipt", tenantId: TENANT_ID }));
  });

  it("enables full server lifecycle actions on company-scoped packs while keeping legacy unscoped packs disabled", async () => {
    render(<BoardPacksPage />);

    expect(screen.getByTestId("action-pack-uuid-1-submit_pack").hasAttribute("disabled")).toBe(false);
    expect(screen.getByTestId("action-pack-uuid-2-approve_pack").hasAttribute("disabled")).toBe(false);
    expect(screen.getByTestId("action-pack-uuid-3-download").hasAttribute("disabled")).toBe(false);
    expect(screen.getByTestId("action-pack-uuid-3-archive_pack").hasAttribute("disabled")).toBe(false);

    // Legacy unscoped row remains fail-closed
    expect(screen.getByTestId("action-pack-legacy-1-publish").hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("action-pack-legacy-1-download").hasAttribute("disabled")).toBe(true);

    // Submit scoped Draft pack via confirm modal
    mockAuthenticatedRequest.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          recordId: "pack-uuid-1",
          packId: "BPK-2026-0001",
          version: "V1",
          status: "Pending Approval",
          revision: 3,
          familyId: "pack-uuid-1",
        }),
        { status: 200 },
      ),
    );
    fireEvent.click(screen.getByTestId("action-pack-uuid-1-submit_pack"));
    fireEvent.click(screen.getByRole("button", { name: "Submit Pack" }));

    await waitFor(() => {
      expect(mockAuthenticatedRequest).toHaveBeenCalledWith(
        "/rest/v1/rpc/convay_board_pack_lifecycle",
        expect.objectContaining({ method: "POST" }),
      );
    });
    expect(toastSuccess).toHaveBeenCalledWith("Board pack submitted for approval.");

    // Verify immutable fields are stripped when updating a scoped Draft pack
    expect(capturedCfg?.onRowUpdate).toBeTypeOf("function");
    await capturedCfg!.onRowUpdate!("pack-uuid-1", {
      pack_title: "Updated Q4 Pack",
      meeting_id: "MTG-2026-001",
      version: "V1",
      change_summary: "Minor wording update",
    });
    const updatePatch = mockRegistryUpdate.mock.calls[0][1] as Record<string, unknown>;
    expect(updatePatch.pack_title).toBe("Updated Q4 Pack");
    expect(updatePatch.meeting_id).toBeUndefined();
    expect(updatePatch.version).toBeUndefined();
  });

  it("routes CreateBoardPackModal and PublishBoardPackModal through convay_board_pack_lifecycle for company-scoped meetings", async () => {
    mockAuthenticatedRequest
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            recordId: "pack-new-1",
            packId: "BPK-2026-0004",
            version: "V1",
            status: "Draft",
            revision: 1,
            familyId: "pack-new-1",
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            recordId: "pack-uuid-1",
            packId: "BPK-2026-0001",
            version: "V1",
            status: "Pending Approval",
            revision: 3,
            familyId: "pack-uuid-1",
          }),
          { status: 200 },
        ),
      );

    const meetingRow: TableRow = {
      id: "mtg-uuid-1",
      meeting_id: "MTG-2026-001",
      meeting_title: "Q4 Board Meeting",
      committee: "Main Board",
      tenant_id: TENANT_ID,
    };
    const onClose = vi.fn();

    render(<CreateBoardPackModal meeting={meetingRow} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Create Board Pack" }));

    await waitFor(() => {
      expect(mockAuthenticatedRequest).toHaveBeenCalledTimes(1);
    });
    expect(onClose).toHaveBeenCalled();

    render(<PublishBoardPackModal meeting={meetingRow} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Submit for Approval" }));

    await waitFor(() => {
      expect(mockAuthenticatedRequest).toHaveBeenCalledTimes(2);
    });
    expect(toastSuccess).toHaveBeenCalledWith("Board Pack submitted for approval.");
  });
});
