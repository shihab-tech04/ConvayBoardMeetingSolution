import { convayAuth } from "../supabase/convayAuth";
import { supabaseDocumentContentStore } from "../repositories/supabaseDocumentContentStore";
import { createActionRequestId } from "./durableActionRecovery";
import { preMeetingRpcService } from "./preMeetingRpcService";
import { classifyRpcFailure, normalizeTenantScope } from "./submissionIntentRecovery";
import type { BoardPackDownloadGateway } from "../../pages/agenda-documents/boardPackDownloadGateway";

export type BoardPackLifecycleAction =
  | "create"
  | "add_document"
  | "remove_document"
  | "submit"
  | "approve"
  | "return"
  | "publish"
  | "revise"
  | "archive"
  | "read"
  | "history";

export interface BoardPackLifecycleResult {
  recordId: string;
  packId: string;
  version: string;
  status: string;
  revision: number;
  familyId: string;
  replayed?: boolean;
  linkId?: string;
  freezeId?: string;
  frozenRevision?: number;
  approvalStatus?: string;
}

export interface BoardPackHistoryVersion extends BoardPackLifecycleResult {
  changeSummary?: string | null;
}

export interface BoardPackLifecycleHistory {
  familyId: string;
  currentRecordId: string | null;
  versions: BoardPackHistoryVersion[];
  replayed?: boolean;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertTenantUuid(tenantId: string): string {
  const normalized = normalizeTenantScope(tenantId);
  if (!normalized || !UUID_REGEX.test(normalized)) {
    throw new Error("A company workspace is required for scoped board pack operations.");
  }
  return normalized;
}

function assertPackId(packId: string): string {
  const trimmed = packId.trim();
  if (!trimmed || trimmed.length > 180) {
    throw new Error("A valid board pack ID is required.");
  }
  return trimmed;
}

function assertRevision(revision: number): number {
  if (!Number.isSafeInteger(revision) || revision < 1) {
    throw new Error("An exact board pack revision is required. Refresh and retry.");
  }
  return revision;
}

function assertRequestUuid(requestId?: string): string {
  const id = (requestId ?? createActionRequestId()).trim();
  if (!UUID_REGEX.test(id)) {
    throw new Error("A valid request UUID is required for board pack lifecycle mutations.");
  }
  return id;
}

async function parseJsonSafe(res: Response): Promise<unknown> {
  if (typeof res.text === "function") {
    const raw = await res.text().catch(() => "");
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return { message: raw };
    }
  }
  if (typeof res.json === "function") {
    return res.json().catch(() => null);
  }
  return null;
}

async function callBoardPackLifecycleRpc(
  action: BoardPackLifecycleAction,
  tenantId: string,
  packId: string | null,
  requestId: string | null,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await convayAuth.authenticatedRequest("/rest/v1/rpc/convay_board_pack_lifecycle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        p_action: action,
        p_tenant_id: tenantId,
        p_pack_id: packId,
        p_request_id: requestId,
        p_payload: payload,
      }),
    });
  } catch (err) {
    const classified = classifyRpcFailure(
      undefined,
      undefined,
      "Board pack lifecycle operation could not be completed.",
      err,
    );
    throw classified.error;
  }

  const body = await parseJsonSafe(res);
  if (res.ok === false) {
    const classified = classifyRpcFailure(
      res.status,
      body,
      "Board pack lifecycle operation was rejected.",
    );
    throw classified.error;
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("Unexpected response from convay_board_pack_lifecycle.");
  }
  return body as Record<string, unknown>;
}

function parseLifecycleResult(obj: Record<string, unknown>): BoardPackLifecycleResult {
  const recordId = typeof obj.recordId === "string" ? obj.recordId : "";
  const packId = typeof obj.packId === "string" ? obj.packId : "";
  const version = typeof obj.version === "string" ? obj.version : "";
  const status = typeof obj.status === "string"
    ? obj.status
    : typeof obj.approvalStatus === "string"
      ? obj.approvalStatus
      : "";
  const revision = typeof obj.revision === "number"
    ? obj.revision
    : typeof obj.frozenRevision === "number"
      ? obj.frozenRevision
      : Number(obj.revision ?? obj.frozenRevision ?? 0);
  const familyId = typeof obj.familyId === "string" ? obj.familyId : recordId;
  if (!recordId || !packId || !Number.isSafeInteger(revision) || revision < 1) {
    throw new Error("Board pack lifecycle response did not confirm the saved pack state.");
  }
  return {
    recordId,
    packId,
    version,
    status,
    revision,
    familyId,
    replayed: typeof obj.replayed === "boolean" ? obj.replayed : undefined,
    linkId: typeof obj.linkId === "string" ? obj.linkId : undefined,
    freezeId: typeof obj.freezeId === "string" ? obj.freezeId : undefined,
    frozenRevision: typeof obj.frozenRevision === "number" ? obj.frozenRevision : undefined,
    approvalStatus: typeof obj.approvalStatus === "string" ? obj.approvalStatus : undefined,
  };
}

export const boardPackLifecycleService = {
  async createPack(input: {
    tenantId: string;
    meetingId: string;
    packTitle: string;
    requestId?: string;
    changeSummary?: string;
    publicationDate?: string;
    ackRequired?: boolean;
    reviewDeadline?: string;
    confidentiality?: string;
  }): Promise<BoardPackLifecycleResult> {
    const tenantId = assertTenantUuid(input.tenantId);
    const meetingId = input.meetingId.trim();
    const packTitle = input.packTitle.trim();
    if (!meetingId) throw new Error("Select an existing meeting for this board pack.");
    if (!packTitle || packTitle.length > 240) {
      throw new Error("Enter a board-pack title of up to 240 characters.");
    }
    const payload: Record<string, unknown> = {
      meeting_id: meetingId,
      pack_title: packTitle,
      ack_required: Boolean(input.ackRequired),
      confidentiality: (input.confidentiality ?? "Confidential").trim() || "Confidential",
    };
    if (input.changeSummary !== undefined) payload.change_summary = input.changeSummary.trim();
    if (input.publicationDate !== undefined) payload.publication_date = input.publicationDate.trim();
    if (input.reviewDeadline !== undefined) payload.review_deadline = input.reviewDeadline.trim();

    const raw = await callBoardPackLifecycleRpc(
      "create",
      tenantId,
      null,
      assertRequestUuid(input.requestId),
      payload,
    );
    return parseLifecycleResult(raw);
  },

  async addDocument(input: {
    tenantId: string;
    packId: string;
    expectedRevision: number;
    requestId?: string;
    documentId: string;
    versionId: string;
    sortOrder: number;
    section?: string;
  }): Promise<BoardPackLifecycleResult> {
    const tenantId = assertTenantUuid(input.tenantId);
    const packId = assertPackId(input.packId);
    const expectedRevision = assertRevision(input.expectedRevision);
    const documentId = input.documentId.trim();
    const versionId = input.versionId.trim();
    if (!documentId || !versionId) {
      throw new Error("Document identity and exact version are required.");
    }
    if (!Number.isSafeInteger(input.sortOrder) || input.sortOrder < 0) {
      throw new Error("A non-negative document order is required.");
    }
    const raw = await callBoardPackLifecycleRpc(
      "add_document",
      tenantId,
      packId,
      assertRequestUuid(input.requestId),
      {
        expected_revision: String(expectedRevision),
        document_id: documentId,
        version_id: versionId,
        sort_order: String(input.sortOrder),
        ...(input.section?.trim() ? { section: input.section.trim() } : {}),
      },
    );
    return parseLifecycleResult(raw);
  },

  async removeDocument(input: {
    tenantId: string;
    packId: string;
    expectedRevision: number;
    requestId?: string;
    linkId: string;
  }): Promise<BoardPackLifecycleResult> {
    const tenantId = assertTenantUuid(input.tenantId);
    const packId = assertPackId(input.packId);
    const expectedRevision = assertRevision(input.expectedRevision);
    const linkId = input.linkId.trim();
    if (!linkId) throw new Error("Pack document link ID is required.");
    const raw = await callBoardPackLifecycleRpc(
      "remove_document",
      tenantId,
      packId,
      assertRequestUuid(input.requestId),
      {
        expected_revision: String(expectedRevision),
        link_id: linkId,
      },
    );
    return parseLifecycleResult(raw);
  },

  async submitPack(input: {
    tenantId: string;
    packId: string;
    expectedRevision: number;
    requestId?: string;
  }): Promise<BoardPackLifecycleResult> {
    const tenantId = assertTenantUuid(input.tenantId);
    const packId = assertPackId(input.packId);
    const expectedRevision = assertRevision(input.expectedRevision);
    const raw = await callBoardPackLifecycleRpc(
      "submit",
      tenantId,
      packId,
      assertRequestUuid(input.requestId),
      { expected_revision: String(expectedRevision) },
    );
    return parseLifecycleResult(raw);
  },

  async approvePack(input: {
    tenantId: string;
    packId: string;
    expectedRevision: number;
    requestId?: string;
  }): Promise<BoardPackLifecycleResult> {
    const tenantId = assertTenantUuid(input.tenantId);
    const packId = assertPackId(input.packId);
    const expectedRevision = assertRevision(input.expectedRevision);
    const raw = await callBoardPackLifecycleRpc(
      "approve",
      tenantId,
      packId,
      assertRequestUuid(input.requestId),
      { expected_revision: String(expectedRevision) },
    );
    return parseLifecycleResult(raw);
  },

  async returnPack(input: {
    tenantId: string;
    packId: string;
    expectedRevision: number;
    reason: string;
    requestId?: string;
  }): Promise<BoardPackLifecycleResult> {
    const tenantId = assertTenantUuid(input.tenantId);
    const packId = assertPackId(input.packId);
    const expectedRevision = assertRevision(input.expectedRevision);
    const reason = input.reason.trim();
    if (!reason || reason.length > 2000) {
      throw new Error("Provide a return reason (1–2000 characters).");
    }
    const raw = await callBoardPackLifecycleRpc(
      "return",
      tenantId,
      packId,
      assertRequestUuid(input.requestId),
      { expected_revision: String(expectedRevision), reason },
    );
    return parseLifecycleResult(raw);
  },

  async publishPack(input: {
    tenantId: string;
    packId: string;
    expectedRevision: number;
    requestId?: string;
  }): Promise<BoardPackLifecycleResult> {
    const tenantId = assertTenantUuid(input.tenantId);
    const packId = assertPackId(input.packId);
    const expectedRevision = assertRevision(input.expectedRevision);
    const raw = await callBoardPackLifecycleRpc(
      "publish",
      tenantId,
      packId,
      assertRequestUuid(input.requestId),
      { expected_revision: String(expectedRevision) },
    );
    return parseLifecycleResult(raw);
  },

  async revisePack(input: {
    tenantId: string;
    packId: string;
    expectedRevision: number;
    changeSummary: string;
    requestId?: string;
  }): Promise<BoardPackLifecycleResult> {
    const tenantId = assertTenantUuid(input.tenantId);
    const packId = assertPackId(input.packId);
    const expectedRevision = assertRevision(input.expectedRevision);
    const changeSummary = input.changeSummary.trim();
    if (!changeSummary || changeSummary.length > 2000) {
      throw new Error("Provide a revision summary (1–2000 characters).");
    }
    const raw = await callBoardPackLifecycleRpc(
      "revise",
      tenantId,
      packId,
      assertRequestUuid(input.requestId),
      { expected_revision: String(expectedRevision), change_summary: changeSummary },
    );
    return parseLifecycleResult(raw);
  },

  async archivePack(input: {
    tenantId: string;
    packId: string;
    expectedRevision: number;
    requestId?: string;
  }): Promise<BoardPackLifecycleResult> {
    const tenantId = assertTenantUuid(input.tenantId);
    const packId = assertPackId(input.packId);
    const expectedRevision = assertRevision(input.expectedRevision);
    const raw = await callBoardPackLifecycleRpc(
      "archive",
      tenantId,
      packId,
      assertRequestUuid(input.requestId),
      { expected_revision: String(expectedRevision) },
    );
    return parseLifecycleResult(raw);
  },

  async readPack(input: {
    tenantId: string;
    packId: string;
  }): Promise<BoardPackLifecycleResult> {
    const tenantId = assertTenantUuid(input.tenantId);
    const packId = assertPackId(input.packId);
    const raw = await callBoardPackLifecycleRpc("read", tenantId, packId, null, {});
    return parseLifecycleResult(raw);
  },

  async readHistory(input: {
    tenantId: string;
    packId: string;
  }): Promise<BoardPackLifecycleHistory> {
    const tenantId = assertTenantUuid(input.tenantId);
    const packId = assertPackId(input.packId);
    const raw = await callBoardPackLifecycleRpc("history", tenantId, packId, null, {});
    const versions = Array.isArray(raw.versions)
      ? raw.versions
          .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
          .map((item) => ({
            ...parseLifecycleResult(item),
            changeSummary: typeof item.changeSummary === "string" ? item.changeSummary : null,
          }))
      : [];
    return {
      familyId: typeof raw.familyId === "string" ? raw.familyId : packId,
      currentRecordId: typeof raw.currentRecordId === "string" ? raw.currentRecordId : null,
      versions,
      replayed: typeof raw.replayed === "boolean" ? raw.replayed : undefined,
    };
  },
};

export function createScopedBoardPackDownloadGateway(tenantId: string): BoardPackDownloadGateway {
  const scopedTenant = assertTenantUuid(tenantId);
  return {
    async requestManifest(packId: string): Promise<unknown> {
      const res = await preMeetingRpcService.manageMeetingPack({
        action: "manifest",
        tenantId: scopedTenant,
        packId,
        requestId: createActionRequestId(),
        payload: {},
      });
      if (res.status !== "ok") {
        throw new Error(
          `Board pack manifest requires authoritative SQL RPC ${res.rpc}, which is not deployed on this environment.`,
        );
      }
      return res.data.raw;
    },
    async loadOriginal(documentId: string, versionId: string): Promise<Blob | null> {
      return supabaseDocumentContentStore.getOriginalFile(documentId, versionId);
    },
    async confirmReceipt(packId: string, manifestId: string): Promise<unknown> {
      const res = await preMeetingRpcService.manageMeetingPack({
        action: "receipt",
        tenantId: scopedTenant,
        packId,
        requestId: null,
        payload: { manifest_id: manifestId },
      });
      if (res.status !== "ok") {
        throw new Error(
          `Board pack download receipt requires authoritative SQL RPC ${res.rpc}, which is not deployed on this environment.`,
        );
      }
      return res.data.raw;
    },
  };
}
