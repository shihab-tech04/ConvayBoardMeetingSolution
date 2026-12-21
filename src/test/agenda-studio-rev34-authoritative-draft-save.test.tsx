import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AgendaSubmission } from "../app/data/boardMeetingData";
import type { AccessSnapshot } from "../app/services/supabase/convayAccess";
import {
  DEFAULT_FAIL_CLOSED_CAPABILITIES,
  type AgendaStudioRpcTransport,
} from "../app/components/agenda/studio/agendaStudioApi";
import { createDefaultStudioMetadata } from "../app/components/agenda/studio/agendaStudioTypes";
import { useAgendaStudioController } from "../app/components/agenda/studio/useAgendaStudioController";

const ROOT_ID = "AGD-REV34-AUTHORITATIVE-ONLY";
const TENANT_ID = "T-REV34";
const MAKER_ID = "USR-REV34-MAKER";

describe("Rev34 authoritative draft save guard", () => {
  it("saves an opened draft when its verified SQL tree is absent from the generic registry", async () => {
    let storedRoot = {
      id: ROOT_ID,
      agenda_id: ROOT_ID,
      agenda_title: "Authoritative draft regression",
      agenda_reference: ROOT_ID,
      created_by: MAKER_ID,
      tenant_id: TENANT_ID,
      approval_status: "Draft",
      agenda_level: 1,
      display_order: 1,
      description: "",
      agenda_studio: createDefaultStudioMetadata({ business_version: 1, round_version: 1 }),
    } as unknown as AgendaSubmission;
    let revision = "5";

    const rpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn().mockResolvedValue({
        ...DEFAULT_FAIL_CLOSED_CAPABILITIES,
        probed: true,
        rpcAvailable: true,
        contractRevision: "v2.0",
        authoritativeWriteReadAvailable: true,
        draftListAvailable: true,
        studioRpcOperations: ["capabilities", "result", "setup_create", "setup_update", "draft_read", "draft_list", "draft_save_batch", "item_mutate"],
      }),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn(async (operation, request) => {
        if (operation === "draft_save_batch") {
          const args = request.args as { operations?: Array<{ record_id: string; payload: Record<string, unknown> }> };
          const op = args.operations?.find((entry) => entry.record_id === ROOT_ID);
          if (op?.payload.description !== undefined) {
            storedRoot = { ...storedRoot, description: String(op.payload.description) } as AgendaSubmission;
            revision = "6";
          }
        }

        if (operation !== "draft_read" && operation !== "draft_save_batch") {
          return { ok: false, code: "UNAVAILABLE", message: "Unexpected operation", retryable: false } as const;
        }

        return {
          ok: true,
          request_id: request.request_id,
          operation,
          root_id: ROOT_ID,
          version_no: 1,
          tenant_id: TENANT_ID,
          revision,
          status: operation === "draft_read" ? "Draft" : "committed",
          data: { root: storedRoot, items: [], revisions: { [ROOT_ID]: revision }, links: [] },
        } as const;
      }),
    };

    const registry = {
      items: [],
      loading: false,
      error: null,
      refresh: vi.fn().mockResolvedValue(undefined),
      add: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      getRevision: vi.fn(() => { throw new Error("The generic registry has no row for this Studio draft."); }),
      getRevisionDecimal: vi.fn(() => { throw new Error("The generic registry has no row for this Studio draft."); }),
    };
    const access = {
      loaded: true,
      error: null,
      is_super_admin: false,
      effective_permissions: ["agd_view", "agd_submit"],
      user_role_ids: [],
      roles: [],
      permissions: [],
      user_assignments: [],
      company_admin_tenant_ids: [TENANT_ID],
    } as unknown as AccessSnapshot;

    const { result } = renderHook(() => useAgendaStudioController({
      registry: registry as never,
      linkReg: { items: [], refresh: vi.fn().mockResolvedValue(undefined), add: vi.fn(), update: vi.fn(), remove: vi.fn() } as never,
      docReg: { items: [], refresh: vi.fn() } as never,
      versionReg: { items: [], refresh: vi.fn() } as never,
      activeUsers: [],
      governanceBodyOptions: [],
      governanceBodies: [],
      access,
      currentUser: { id: MAKER_ID, name: "Rev34 Test Maker", tenant_id: TENANT_ID } as never,
      requireAgendaRevision: registry.getRevision,
      requireAgendaRevisionDecimal: registry.getRevisionDecimal,
      hasPermission: () => true,
      studioRpcClientOverride: rpc,
    }));

    await waitFor(() => expect(result.current.backendCapabilities.authoritativeWriteReadAvailable).toBe(true));
    await act(async () => {
      expect(await result.current.openAuthoritativeDraft(ROOT_ID, 1)).toBe(true);
    });

    let saved = false;
    await act(async () => {
      saved = await result.current.handleSaveItemFields(ROOT_ID, { description: "<p>Saved from the verified SQL tree.</p>" });
    });

    expect(saved).toBe(true);
    expect(storedRoot.description).toBe("<p>Saved from the verified SQL tree.</p>");
    const saveCalls = vi.mocked(rpc.invoke).mock.calls.filter(([operation]) => operation === "draft_save_batch");
    expect(saveCalls).toHaveLength(1);
    expect(saveCalls[0][1]).toMatchObject({ expected_revision: "5", root_id: ROOT_ID, version_no: 1 });
  });

  it("adds the first main item from the verified SQL tree when the root is absent from the generic registry", async () => {
    let storedRoot = {
      id: ROOT_ID,
      agenda_id: ROOT_ID,
      agenda_title: "Authoritative draft hierarchy regression",
      agenda_reference: ROOT_ID,
      created_by: MAKER_ID,
      owner_user_id: MAKER_ID,
      tenant_id: TENANT_ID,
      approval_status: "Draft",
      agenda_level: 1,
      display_order: 1,
      description: "",
      agenda_studio: createDefaultStudioMetadata({ business_version: 1, round_version: 1 }),
    } as unknown as AgendaSubmission;
    let storedItems: AgendaSubmission[] = [];
    let revision = "5";
    const childRevisions: Record<string, string> = {};
    const advanceChild = (id: string) => { childRevisions[id] = String(Number(childRevisions[id] ?? 0) + 1); };

    const rpc: AgendaStudioRpcTransport = {
      probeCapabilities: vi.fn().mockResolvedValue({
        ...DEFAULT_FAIL_CLOSED_CAPABILITIES,
        probed: true,
        rpcAvailable: true,
        contractRevision: "v2.0",
        authoritativeWriteReadAvailable: true,
        draftListAvailable: true,
        studioRpcOperations: ["capabilities", "result", "setup_create", "setup_update", "draft_read", "draft_list", "draft_save_batch", "item_mutate"],
      }),
      lookupOperationResult: vi.fn(),
      resetCapabilityCache: vi.fn(),
      invoke: vi.fn(async (operation, request) => {
        let createdIds: string[] = [];
        let copyMap: Record<string, string> = {};
        if (operation === "item_mutate") {
          const args = request.args as {
            action?: string;
            source_id?: string;
            target_parent_id?: string;
            target_order?: number;
            title?: string;
          };
          if (args.action === "add") {
            const id = "AGD-CHILD-1";
            storedItems = [{
              id, agenda_id: id, agenda_reference: id,
              agenda_title: String(args.title ?? "New Item"),
              description: "", parent_agenda_id: String(args.target_parent_id ?? ROOT_ID),
              agenda_level: 2, display_order: Number(args.target_order ?? 1),
              approval_status: "Draft", purpose: "For Discussion",
              // The SQL hierarchy RPC inherits ownership from the root.
              created_by: MAKER_ID, tenant_id: TENANT_ID,
            } as AgendaSubmission];
            createdIds = [id];
            advanceChild(id);
          } else if (args.action === "rename") {
            storedItems = storedItems.map((item) => item.id === args.source_id
              ? { ...item, agenda_title: String(args.title) } : item);
            advanceChild(args.source_id!);
          } else if (args.action === "duplicate") {
            const source = storedItems.find((item) => item.id === args.source_id)!;
            const id = "AGD-CHILD-2";
            storedItems = [...storedItems, { ...source, id, agenda_id: id, agenda_title: String(args.title),
              display_order: Number(args.target_order) }];
            copyMap = { [source.id]: id };
            createdIds = [id];
            advanceChild(id);
          } else if (args.action === "move") {
            const source = storedItems.find((item) => item.id === args.source_id)!;
            const oldOrder = source.display_order;
            storedItems = storedItems.map((item) => {
              advanceChild(item.id);
              return { ...item, display_order: item.id === source.id ? Number(args.target_order) : oldOrder };
            });
          } else if (args.action === "remove") {
            storedItems = storedItems.filter((item) => item.id !== args.source_id);
          } else {
            return { ok: false, code: "VALIDATION", message: "Expected hierarchy action", retryable: false } as const;
          }
          revision = String(Number(revision) + 1);
        }
        if (operation === "draft_save_batch") {
          const args = request.args as { operations?: Array<{ record_id: string; payload: Record<string, unknown> }> };
          const op = args.operations?.find((entry) => entry.record_id === storedItems[0]?.id);
          if (!op) return { ok: false, code: "VALIDATION", message: "Expected child save", retryable: false } as const;
          storedItems = storedItems.map((item) => item.id === op.record_id ? { ...item, ...op.payload } : item);
          advanceChild(op.record_id);
          revision = String(Number(revision) + 1);
        }

        if (operation !== "draft_read" && operation !== "item_mutate" && operation !== "draft_save_batch") {
          return { ok: false, code: "UNAVAILABLE", message: "Unexpected operation", retryable: false } as const;
        }

        const revisions: Record<string, string> = { [ROOT_ID]: revision };
        for (const item of storedItems) revisions[item.id] = childRevisions[item.id];

        return {
          ok: true,
          request_id: request.request_id,
          operation,
          root_id: ROOT_ID,
          version_no: 1,
          tenant_id: TENANT_ID,
          revision,
          status: operation === "draft_read" ? "Draft" : "committed",
          data: { root: storedRoot, items: storedItems, revisions, links: [], ...(createdIds.length ? { created_ids: createdIds } : {}), ...(Object.keys(copyMap).length ? { copy_map: copyMap } : {}) },
        } as const;
      }),
    };

    const registry = {
      items: [],
      loading: false,
      error: null,
      refresh: vi.fn().mockResolvedValue(undefined),
      add: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      getRevision: vi.fn(() => { throw new Error("The generic registry has no row for this Studio draft."); }),
      getRevisionDecimal: vi.fn(() => { throw new Error("The generic registry has no row for this Studio draft."); }),
    };
    const access = {
      loaded: true,
      error: null,
      is_super_admin: false,
      effective_permissions: ["agd_view", "agd_submit"],
      user_role_ids: [],
      roles: [],
      permissions: [],
      user_assignments: [],
      company_admin_tenant_ids: [TENANT_ID],
    } as unknown as AccessSnapshot;

    const { result } = renderHook(() => useAgendaStudioController({
      registry: registry as never,
      linkReg: { items: [], refresh: vi.fn().mockResolvedValue(undefined), add: vi.fn(), update: vi.fn(), remove: vi.fn() } as never,
      docReg: { items: [], refresh: vi.fn() } as never,
      versionReg: { items: [], refresh: vi.fn() } as never,
      activeUsers: [],
      governanceBodyOptions: [],
      governanceBodies: [],
      access,
      currentUser: { id: MAKER_ID, name: "Rev34 Test Maker", tenant_id: TENANT_ID } as never,
      requireAgendaRevision: registry.getRevision,
      requireAgendaRevisionDecimal: registry.getRevisionDecimal,
      hasPermission: () => true,
      studioRpcClientOverride: rpc,
    }));

    await waitFor(() => expect(result.current.backendCapabilities.authoritativeWriteReadAvailable).toBe(true));
    await act(async () => {
      expect(await result.current.openAuthoritativeDraft(ROOT_ID, 1)).toBe(true);
    });

    await act(async () => {
      expect(await result.current.handleAddItem(ROOT_ID)).toBe(true);
    });

    expect(registry.add).not.toHaveBeenCalled();
    expect(storedItems).toHaveLength(1);
    expect(storedItems[0]).toMatchObject({
      parent_agenda_id: ROOT_ID,
      agenda_level: 2,
      display_order: 1,
      agenda_title: "Topic 1",
      created_by: MAKER_ID,
    });
    expect(result.current.activeDescendants.map((item) => item.id)).toEqual(["AGD-CHILD-1"]);
    expect(result.current.selectedItemId).toBe("AGD-CHILD-1");
    await act(async () => {
      expect(await result.current.handleSaveItemFields("AGD-CHILD-1", { description: "<p>Persisted child.</p>" })).toBe(true);
    });
    expect(result.current.activeDescendants[0].description).toBe("<p>Persisted child.</p>");
    await act(async () => { await result.current.handleRenameItem("AGD-CHILD-1", "Updated topic"); });
    expect(result.current.activeDescendants[0].agenda_title).toBe("Updated topic");
    const rename = vi.mocked(rpc.invoke).mock.calls.find(([op, req]) => op === "item_mutate" && req.args?.action === "rename");
    expect(rename?.[1]).toMatchObject({ expected_revision: "7", args: {
      action: "rename", source_id: "AGD-CHILD-1", title: "Updated topic",
      revisions: { [ROOT_ID]: "7", "AGD-CHILD-1": "2" },
    } });
    await act(async () => { await result.current.handleDuplicateItem("AGD-CHILD-1"); });
    expect(result.current.activeDescendants.map((item) => item.id)).toEqual(["AGD-CHILD-1", "AGD-CHILD-2"]);
    expect(result.current.selectedItemId).toBe("AGD-CHILD-2");
    await act(async () => { result.current.handleMoveDirection("AGD-CHILD-2", "up"); });
    await waitFor(() => expect(result.current.activeDescendants.find((item) => item.id === "AGD-CHILD-2")?.display_order).toBe(1));
    act(() => { result.current.setRemoveConfirmItemId("AGD-CHILD-2"); });
    await act(async () => { await result.current.executeRemoveConfirmedItem(); });
    expect(result.current.activeDescendants.map((item) => item.id)).toEqual(["AGD-CHILD-1"]);
  });
});