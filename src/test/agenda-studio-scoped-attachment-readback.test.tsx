import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { AgendaSubmission } from "../app/data/boardMeetingData";
import { useAgendaStudioController } from "../app/components/agenda/studio/useAgendaStudioController";
import { createDefaultStudioMetadata } from "../app/components/agenda/studio/agendaStudioTypes";
import { DEFAULT_FAIL_CLOSED_CAPABILITIES, type AgendaStudioRpcTransport } from "../app/components/agenda/studio/agendaStudioApi";

afterEach(cleanup);

it("uses the verified draft tree for attachments when the register omits the draft", async () => {
  const root = {
    id: "AGD-TEST", agenda_id: "AGD-TEST", agenda_title: "Draft",
    tenant_id: "TENANT-TEST", created_by: "MAKER", owner_user_id: "MAKER",
    approval_status: "Draft", agenda_studio: createDefaultStudioMetadata(),
  } as unknown as AgendaSubmission;
  const invoke = vi.fn(async (operation, request) => {
    if (operation === "draft_read") return {
      ok: true as const, request_id: request.request_id, operation,
      root_id: root.id, version_no: 1, revision: "1",
      data: { root, items: [root], revisions: { [root.id]: "1" }, links: [] },
    };
    return { ok: false as const, code: "UNAVAILABLE", message: "Fixture stops before storage", retryable: false };
  });
  const transport = {
    invoke,
    probeCapabilities: vi.fn(async () => ({
      ...DEFAULT_FAIL_CLOSED_CAPABILITIES, probed: true, rpcAvailable: true,
      authoritativeWriteReadAvailable: true, privateUploadStagingAvailable: true,
      trustedStorageOrigins: ["https://storage.convay.test"],
    })),
    lookupOperationResult: vi.fn(), resetCapabilityCache: vi.fn(),
  } as unknown as AgendaStudioRpcTransport;
  const { result } = renderHook(() => useAgendaStudioController({
    registry: { items: [], refresh: vi.fn(), getRevision: () => 1 } as never,
    linkReg: { items: [], refresh: vi.fn() } as never,
    docReg: { items: [], refresh: vi.fn() } as never,
    versionReg: { items: [], refresh: vi.fn() } as never,
    activeUsers: [], governanceBodies: [],
    currentUser: { id: "MAKER", name: "Maker", designation: "Secretary" },
    access: { loaded: true, error: null, is_super_admin: true, company_admin_tenant_ids: ["TENANT-TEST"], effective_permissions: ["agd_submit"] } as never,
    locale: "en", requireAgendaRevision: () => 1, requireAgendaRevisionDecimal: () => "1",
    hasPermission: () => true, studioRpcClientOverride: transport,
  }));
  await waitFor(() => expect(result.current.backendCapabilities.probed).toBe(true));
  await act(async () => { expect(await result.current.openAuthoritativeDraft(root.id, 1)).toBe(true); });
  let outcome: { ok: boolean; error?: string } = { ok: true };
  await act(async () => {
    outcome = await result.current.handleUploadStagedDocument(root.id, new File(["fixture"], "fixture.txt", { type: "text/plain" }));
  });
  expect(outcome.ok).toBe(false);
  expect(invoke).toHaveBeenCalledWith("attachment_reserve", expect.anything(), expect.anything());
});
