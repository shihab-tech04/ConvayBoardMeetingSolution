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

it("shows the authenticated library and exact links when the general registry omits them", async () => {
  const tenant = "8a9c5644-43c4-4570-9482-0293ff749a69";
  const root = {
    id: "AGD-TEST", agenda_id: "AGD-TEST", agenda_title: "Draft",
    tenant_id: tenant, created_by: "MAKER", owner_user_id: "MAKER",
    approval_status: "Draft", agenda_studio: createDefaultStudioMetadata(),
  } as unknown as AgendaSubmission;
  const link = { id: "link-1", agenda_id: root.id, document_id: "doc-1", document_version_id: "version-1", tenant_id: tenant };
  const document = { id: "doc-1", doc_id: "doc-1", doc_name: "QA", version: "1.0", current_version_id: "version-1", tenant_id: tenant };
  const version = { id: "version-1", version_id: "version-1", document_id: "doc-1", version_number: "1.0", tenant_id: tenant };
  const invoke = vi.fn(async (operation, request) => {
    const envelope = { ok: true as const, request_id: request.request_id, operation, root_id: root.id, tenant_id: tenant, version_no: 1, revision: "1" };
    if (operation === "draft_read") return { ...envelope, data: { root, items: [root], revisions: { [root.id]: "1" }, links: [link] } };
    if (operation === "attachment_list_library") return { ...envelope, data: { documents: [document], versions: [version] } };
    return { ok: false as const, code: "UNAVAILABLE", message: "Unexpected operation", retryable: false };
  });
  const transport = {
    invoke,
    probeCapabilities: vi.fn(async () => ({
      ...DEFAULT_FAIL_CLOSED_CAPABILITIES, probed: true, rpcAvailable: true,
      authoritativeWriteReadAvailable: true, privateUploadStagingAvailable: true,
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
    access: { loaded: true, error: null, is_super_admin: true, company_admin_tenant_ids: [], effective_permissions: ["agd_submit"] } as never,
    locale: "en", requireAgendaRevision: () => 1, requireAgendaRevisionDecimal: () => "1",
    hasPermission: () => true, studioRpcClientOverride: transport,
  }));
  await waitFor(() => expect(result.current.backendCapabilities.probed).toBe(true));
  await act(async () => { expect(await result.current.openAuthoritativeDraft(root.id, 1)).toBe(true); });
  await waitFor(() => expect(result.current.activeDocuments).toEqual([document]));
  expect(result.current.activeDocumentVersions).toEqual([version]);
  expect(result.current.activeDocLinks).toEqual([link]);
  expect(invoke).toHaveBeenCalledWith("attachment_list_library", expect.objectContaining({ root_id: root.id }), expect.anything());
});
