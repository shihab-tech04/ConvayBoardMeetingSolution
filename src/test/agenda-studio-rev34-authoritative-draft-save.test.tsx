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
      refresh: vi.fn(),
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
      linkReg: { items: [], refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() } as never,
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
        if (operation === "item_mutate") {
          const args = request.args as {
            action?: string;
            target_parent_id?: string;
            target_order?: number;
            title?: string;
          };
          if (args.action !== "add") {
            return { ok: false, code: "VALIDATION", message: "Expected hierarchy add", retryable: false } as const;
          }
          const id = "AGD-CHILD-1";
          storedItems = [{
            id,
            agenda_id: id,
            agenda_reference: id,
            agenda_title: String(args.title ?? "New Item"),
            description: "",
            parent_agenda_id: String(args.target_parent_id ?? ROOT_ID),
            agenda_level: 2,
            display_order: Number(args.target_order ?? 1),
            approval_status: "Draft",
            purpose: "For Discussion",
            owner_user_id: MAKER_ID,
            created_by: MAKER_ID,
          } as AgendaSubmission];
          createdIds = [id];
          revision = "6";
        }

        if (operation !== "draft_read" && operation !== "item_mutate") {
          return { ok: false, code: "UNAVAILABLE", message: "Unexpected operation", retryable: false } as const;
        }

        const revisions: Record<string, string> = { [ROOT_ID]: revision };
        for (const item of storedItems) revisions[item.id] = "1";

        return {
          ok: true,
          request_id: request.request_id,
          operation,
          root_id: ROOT_ID,
          version_no: 1,
          tenant_id: TENANT_ID,
          revision,
          status: operation === "draft_read" ? "Draft" : "committed",
          data: { root: storedRoot, items: storedItems, revisions, links: [], ...(createdIds.length ? { created_ids: createdIds } : {}) },
        } as const;
      }),
    };

    const registry = {
      items: [],
      loading: false,
      error: null,
      refresh: vi.fn(),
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
      linkReg: { items: [], refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() } as never,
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
      await result.current.handleAddItem(ROOT_ID);
    });

    expect(registry.add).not.toHaveBeenCalled();
    expect(storedItems).toHaveLength(1);
    expect(storedItems[0]).toMatchObject({
      parent_agenda_id: ROOT_ID,
      agenda_level: 2,
      display_order: 1,
      agenda_title: "Topic 1",
      owner_user_id: MAKER_ID,
      created_by: MAKER_ID,
    });
  });
});