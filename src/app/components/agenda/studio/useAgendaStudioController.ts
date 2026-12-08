import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  generateId,
  type AgendaDocumentLink,
  type AgendaSubmission,
  type BoardDocument,
  type DocumentVersion,
} from "../../../data/boardMeetingData";
import type { BmsUser } from "../../../data/bmsUsers";
import type { EntityRegistry } from "../../../hooks/useEntityRegistry";
import type { AccessSnapshot } from "../../../services/supabase/convayAccess";
import { convayAuth } from "../../../services/supabase/convayAuth";
import { finalizeOwnSuperAdminContent } from "../../../services/supabase/convaySuperAdminAutoApproval";
import { documentContentStore } from "../../../services/repositories/documentContentStore";
import { sanitizeAgendaHtml } from "../../../utils/sanitizeAgendaHtml";
import { agendaBuilderCanEdit, agendaBuilderHasChildren, agendaBuilderPath, agendaBuilderSiblings } from "../agendaBuilderHierarchy";
import {
  resolveAgendaAttachmentVersion,
  resolvePinnedAgendaPreview,
} from "../agendaAttachmentVersions";
import { requireAgendaDocumentLinkAck } from "../agendaDocumentLinkConfirmation";
import { agendaDurationInput, agendaDurationPayload, validateAgendaDuration } from "../agendaSchedulingFields";
import { validatePreferredAgendaDate } from "../agendaDecisionContext";
import { collectAgendaRegisterDescendants } from "../../../pages/register-stock/agendaRegisterDescendants";
import { createAuthenticatedAgendaAiTransport, type AgendaAiTransport } from "./agendaAiAdapter";
import { normalizeComparableHtml, ScopedComposerStateManager } from "./agendaComposerStore";
import { validateAndPlanHierarchyMove, type DropPlacement } from "./agendaHierarchyEngine";
import { AGENDA_STUDIO_COPY, type AgendaUiLocale } from "./agendaLocalization";
import {
  applyParallelApprovalDecision,
  deriveActorScopeForAgenda,
  findIneligibleRoundApprovers,
  normalizeConfidentialityForWrite,
  prepareNewDraftVersion,
  resolveAdminSelfApprovalMode,
} from "./agendaPermissionsAndApproval";
import {
  AGENDA_TEMPLATES,
  createDefaultStudioMetadata,
  readAgendaStudioMetadata,
  type AgendaExtendedSubmission,
  type AgendaGovernanceBodyOption,
  type AgendaRecipient,
  type AgendaStagedAttachmentLink,
  type AgendaStudioMetadata,
  type AgendaTemplateKey,
  type AgendaTimelineEvent,
} from "./agendaStudioTypes";
import {
  buildDefaultAgendaSubject,
  isStudioManagedAgendaTree,
  validateBuilderStage,
  validateFinalSendReadiness,
  validateSetupStage,
  validateTemplateStage,
} from "./agendaValidationAndReadiness";
import {
  buildCapabilityScopeKey,
  computeCanonicalContentSha256,
  computeSha256Hex,
  createAgendaStudioRpcClient,
  createStudioRequestId,
  DEFAULT_FAIL_CLOSED_CAPABILITIES,
  readFileBytes,
  toRevisionDecimalString,
  uploadBytesToSignedUrl,
  validateAgendaStagedUploadFile,
  validateSignedTransferUrl,
  type AgendaStudioBackendCapabilities,
  type AgendaStudioRpcTransport,
} from "./agendaStudioApi";
import { buildFrozenAgendaSnapshot } from "./agendaVersionDiff";
import type { AgendaSetupGovernanceValues } from "./AgendaSetupView";

export type AgendaStudioStage =
  | "register"
  | "setup"
  | "builder"
  | "templates"
  | "final_preview"
  | "send"
  | "review";

export interface AgendaValidationFocus {
  itemId: string;
  fieldKey?: string;
  message?: string;
  nonce: number;
}

const EDITABLE_STATUSES = new Set(["Draft", "Incomplete", "Reopened", "Revision Requested"]);

export function defaultSetupValues(userName: string, userId: string): AgendaSetupGovernanceValues {
  return {
    title: "",
    reference: "",
    governance_body_id: "",
    committee: "",
    meeting_type: "",
    agenda_category: "Governance",
    submitting_division: "",
    submitted_by: userName,
    presenter_user_id: "",
    owner_user_id: userId,
    purpose: "For Discussion",
    priority: "Normal",
    confidentiality: "Internal",
    voting_required: "No",
    duration_mins: "",
    preferred_meeting_date: "",
    proposed_decision: "",
    financial_impact: "",
    summary: "",
  };
}

export function rootToSetupValues(root: AgendaSubmission, currentUserName: string): AgendaSetupGovernanceValues {
  const ext = root as AgendaExtendedSubmission;
  return {
    title: root.agenda_title ?? "",
    reference: root.agenda_reference ?? "",
    governance_body_id: ext.governance_body_id ?? "",
    committee: root.committee ?? "",
    meeting_type: root.meeting_type ?? "",
    agenda_category: root.agenda_category ?? "Governance",
    submitting_division: root.submitting_division ?? "",
    submitted_by: root.submitted_by ?? currentUserName,
    presenter_user_id: ext.presenter_user_id ?? "",
    owner_user_id: root.owner_user_id ?? "",
    purpose: root.purpose || "For Discussion",
    priority: root.priority || "Normal",
    confidentiality: normalizeConfidentialityForWrite(root.confidentiality || "Internal"),
    voting_required: root.voting_required || "No",
    duration_mins: agendaDurationInput(root.estimated_duration),
    preferred_meeting_date: root.preferred_meeting_date ?? "",
    proposed_decision: root.proposed_decision ?? "",
    financial_impact: root.financial_impact ?? "",
    summary: ext.background_summary ?? "",
  };
}

export interface UseAgendaStudioControllerArgs {
  registry: EntityRegistry<AgendaSubmission>;
  linkReg: EntityRegistry<AgendaDocumentLink>;
  docReg: EntityRegistry<BoardDocument>;
  versionReg: EntityRegistry<DocumentVersion>;
  activeUsers: readonly BmsUser[];
  governanceBodyOptions: readonly string[];
  governanceBodies?: readonly AgendaGovernanceBodyOption[];
  access: AccessSnapshot;
  currentUser: { id: string; name: string; designation: string };
  locale?: AgendaUiLocale;
  requireAgendaRevision: (id: string) => number;
  hasPermission: (action: string) => boolean;
  aiTransportOverride?: AgendaAiTransport;
  studioRpcClientOverride?: AgendaStudioRpcTransport;
}

export function useAgendaStudioController({
  registry,
  linkReg,
  docReg,
  versionReg,
  activeUsers,
  governanceBodies,
  access,
  currentUser,
  locale = "en",
  requireAgendaRevision,
  hasPermission,
  aiTransportOverride,
  studioRpcClientOverride,
}: UseAgendaStudioControllerArgs) {
  const studioCopy = AGENDA_STUDIO_COPY[locale];
  const statusCopy = studioCopy.builder;
  const msgCopy = studioCopy.messages;

  const [stage, setStage] = useState<AgendaStudioStage>("register");
  const [setupMode, setSetupMode] = useState<"create" | "edit">("create");
  const [activeRootId, setActiveRootId] = useState<string | null>(null);
  const [selectedItemId, setSelectedItemId] = useState<string>("");

  const [setupValues, setSetupValues] = useState<AgendaSetupGovernanceValues>(() =>
    defaultSetupValues(currentUser.name, currentUser.id),
  );
  const [setupTo, setSetupTo] = useState<AgendaRecipient[]>([]);
  const [setupCc, setSetupCc] = useState<AgendaRecipient[]>([]);
  const [setupErrors, setSetupErrors] = useState<Record<string, string>>({});

  const [saving, setSaving] = useState(false);
  const writeInFlight = useRef(false);
  const [docBusy, setDocBusy] = useState(false);
  const docInFlight = useRef(false);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const [uploadProgressPct, setUploadProgressPct] = useState<number | null>(null);
  const [dirtyComposer, setDirtyComposer] = useState(false);
  const [dirtyMetaTick, setDirtyMetaTick] = useState(0);
  const [setupDirty, setSetupDirty] = useState(false);
  const [sendCoverDirty, setSendCoverDirty] = useState(false);
  const [saveStatusState, setSaveStatusState] = useState<"saved" | "saving" | "unsaved" | "failed" | "new_draft">("saved");
  const [actionError, setActionError] = useState<string | null>(null);
  const pendingCreateDraftIdRef = useRef<string | null>(null);

  // R2-05: Local gallery selection ONLY — never self-asserts server template_confirmed=true
  const [selectedTemplateKey, setSelectedTemplateKey] = useState<AgendaTemplateKey | null>(null);

  const saveStatusText = useMemo(() => {
    switch (saveStatusState) {
      case "saving":
        return statusCopy.savingState;
      case "unsaved":
        return statusCopy.unsavedChanges;
      case "failed":
        return statusCopy.saveFailedState;
      case "new_draft":
        return msgCopy.newDraft;
      default:
        return statusCopy.savedState;
    }
  }, [msgCopy.newDraft, saveStatusState, statusCopy.saveFailedState, statusCopy.savedState, statusCopy.savingState, statusCopy.unsavedChanges]);

  // Local draft fields for Send stage before freezing snapshot
  const [sendSubject, setSendSubject] = useState("");
  const [sendMessage, setSendMessage] = useState("");

  // Attachments & modals
  const [uploaderOpen, setUploaderOpen] = useState(false);
  const uploadTargetRef = useRef<string | null>(null);
  const [previewTarget, setPreviewTarget] = useState<{ docId: string; versionId?: string } | null>(null);
  const [removeConfirmItemId, setRemoveConfirmItemId] = useState<string | null>(null);
  const [unlinkConfirmTarget, setUnlinkConfirmTarget] = useState<{
    itemId: string;
    docId: string;
    docName: string;
  } | null>(null);
  const [pendingNavigationConfirm, setPendingNavigationConfirm] = useState<{
    title: string;
    message: string;
    dirtyIds: string[];
    kind: "builder" | "setup" | "send_cover";
    proceed: (savedDescriptions?: Map<string, string>) => void | Promise<void>;
  } | null>(null);
  const [validationFocus, setValidationFocus] = useState<AgendaValidationFocus | null>(null);
  const [partialSelfApprovalRecovery, setPartialSelfApprovalRecovery] = useState<{
    rootId: string;
    mode: "sole" | "partial";
    error: string;
  } | null>(null);

  const activeTenantId =
    (currentUser as { tenant_id?: string }).tenant_id ??
    access.company_admin_tenant_ids?.[0] ??
    "default";
  const composerScope = useMemo(
    () => ({ userId: currentUser.id, tenantId: activeTenantId }),
    [currentUser.id, activeTenantId],
  );
  const capabilityScopeKey = useMemo(
    () => buildCapabilityScopeKey(currentUser.id, activeTenantId, access),
    [currentUser.id, activeTenantId, access],
  );
  const composerManager = useMemo(() => new ScopedComposerStateManager(), []);
  const coverDraftsRef = useRef<Map<string, { subject: string; message: string }>>(new Map());
  const lastSubmittedMetaByRootRef = useRef<Map<string, AgendaStudioMetadata>>(new Map());
  const getCoverDraftKey = useCallback(
    (rootId: string, versionNumber: number) => `${rootId}::v${versionNumber}`,
    [],
  );

  const studioRpcClient = useMemo(
    () => studioRpcClientOverride ?? createAgendaStudioRpcClient(),
    [studioRpcClientOverride],
  );
  const [backendCapabilities, setBackendCapabilities] = useState<AgendaStudioBackendCapabilities>(
    DEFAULT_FAIL_CLOSED_CAPABILITIES,
  );

  useEffect(() => {
    composerManager.setSessionScope(currentUser.id, activeTenantId);
    coverDraftsRef.current.clear();
    lastSubmittedMetaByRootRef.current.clear();
    pendingCreateDraftIdRef.current = null;
    setPartialSelfApprovalRecovery(null);
    setPendingNavigationConfirm(null);
    setUnlinkConfirmTarget(null);
    setDirtyComposer(false);
    setSetupDirty(false);
    setSendCoverDirty(false);
    setSelectedTemplateKey(null);
    setDirtyMetaTick((n) => n + 1);
    setBackendCapabilities(DEFAULT_FAIL_CLOSED_CAPABILITIES);

    const abortCtrl = new AbortController();
    let cancelled = false;
    void studioRpcClient
      .probeCapabilities(capabilityScopeKey, { signal: abortCtrl.signal })
      .then((caps) => {
        if (!cancelled && !abortCtrl.signal.aborted) {
          setBackendCapabilities(caps);
        }
      });
    return () => {
      cancelled = true;
      abortCtrl.abort();
    };
  }, [composerManager, currentUser.id, activeTenantId, capabilityScopeKey, studioRpcClient]);

  const retryCapabilitiesProbe = useCallback(async (): Promise<AgendaStudioBackendCapabilities> => {
    const caps = await studioRpcClient.probeCapabilities(capabilityScopeKey, { forceRetry: true });
    setBackendCapabilities(caps);
    return caps;
  }, [capabilityScopeKey, studioRpcClient]);

  const aiTransport = useMemo(
    () => aiTransportOverride ?? createAuthenticatedAgendaAiTransport(),
    [aiTransportOverride],
  );

  const activeRoot = useMemo(
    () => (activeRootId ? registry.items.find((a) => a.id === activeRootId) ?? null : null),
    [activeRootId, registry.items],
  );

  const activeDescendants = useMemo(
    () => (activeRoot ? collectAgendaRegisterDescendants(activeRoot.id, registry.items) : []),
    [activeRoot, registry.items],
  );

  const persistedStudioMeta = useMemo<AgendaStudioMetadata>(
    () => readAgendaStudioMetadata(activeRoot),
    [activeRoot],
  );

  // Sync local template selection whenever switching active root
  useEffect(() => {
    setSelectedTemplateKey(activeRoot ? persistedStudioMeta.template_key : null);
  }, [activeRoot?.id, persistedStudioMeta.template_key]);

  // R2-05: Never manufacture template_confirmed=true locally; overlay only visual template_key preview when picking in Gallery
  const activeStudioMeta = useMemo<AgendaStudioMetadata>(() => {
    if (!selectedTemplateKey || selectedTemplateKey === persistedStudioMeta.template_key) {
      return persistedStudioMeta;
    }
    const pickedTpl = AGENDA_TEMPLATES.find((t) => t.key === selectedTemplateKey) ?? AGENDA_TEMPLATES[0];
    return {
      ...persistedStudioMeta,
      template_key: pickedTpl.key,
      template_revision: pickedTpl.revision,
      template_confirmed: false,
      template_confirmed_sha256: null,
    };
  }, [persistedStudioMeta, selectedTemplateKey]);

  const effectiveStudioForSend = useMemo<AgendaStudioMetadata>(
    () => ({
      ...activeStudioMeta,
      subject:
        sendSubject ||
        activeStudioMeta.subject ||
        (activeRoot ? buildDefaultAgendaSubject(activeRoot.agenda_title || "") : ""),
      message: sendMessage,
    }),
    [activeStudioMeta, sendSubject, sendMessage, activeRoot],
  );

  // Helper to fetch fresh SQL revisions when performing multi-step transitions
  const fetchFreshRevisionMap = async (): Promise<Map<string, number>> => {
    const res = await convayAuth.registry<AgendaSubmission>("bms.agenda", "list");
    const map = new Map<string, number>();
    for (const rec of res.records) {
      const id = rec.record_id ?? rec.payload?.id;
      if (id) map.set(id, rec.revision);
    }
    return map;
  };

  // Authoritative fresh readback helper (R2-01 / B05: fails closed on transport failure or missing active root)
  const fetchAuthoritativeAgendaTree = useCallback(
    async (
      rootId: string,
    ): Promise<{
      items: AgendaSubmission[];
      root: AgendaSubmission;
      revisions: Map<string, number>;
    }> => {
      const res = await convayAuth.registry<AgendaSubmission>("bms.agenda", "list");
      if (!res || !Array.isArray(res.records)) {
        throw new Error(msgCopy.serverReadbackUnavailable);
      }
      const items: AgendaSubmission[] = [];
      const revisions = new Map<string, number>();
      for (const rec of res.records) {
        if (!rec?.payload) continue;
        items.push(rec.payload);
        const recId = rec.record_id ?? rec.payload.id;
        if (recId && typeof rec.revision === "number") {
          revisions.set(recId, rec.revision);
        }
      }
      const root = items.find((a) => a.id === rootId);
      if (!root) {
        throw new Error(msgCopy.serverReadbackUnavailable);
      }
      return { items, root, revisions };
    },
    [msgCopy.serverReadbackUnavailable],
  );

  const fetchAuthoritativeDocLinks = useCallback(async (): Promise<AgendaDocumentLink[]> => {
    try {
      const res = await convayAuth.registry<AgendaDocumentLink>("bms.agenda_doc_links", "list");
      if (res && Array.isArray(res.records)) {
        const payloads = res.records.map((r) => r.payload);
        if (
          payloads.length === 0 ||
          payloads.every((p) => p && typeof p.agenda_id === "string" && typeof p.document_id === "string")
        ) {
          return payloads;
        }
      }
    } catch {
      // Fallback to currently synced linkReg only if link list is not mocked in unit test
    }
    return [...linkReg.items];
  }, [linkReg.items]);

  // R2-01 / C04: Scoped recipient search helper (uses C04 server RPC when available; explicit provisional local fallback otherwise)
  const searchScopedRecipients = useCallback(
    async (
      query: string,
      kind: "to" | "cc",
    ): Promise<{ source: "c04_rpc" | "local_authorized_fallback"; users: BmsUser[] }> => {
      if (backendCapabilities.scopedRecipientsAvailable) {
        const res = await studioRpcClient.invoke<{ users?: BmsUser[] }>("recipients_search", {
          request_id: createStudioRequestId(),
          root_id: activeRoot?.id ?? null,
          expected_revision: null,
          args: { query: query.trim(), kind },
        });
        if (res.ok && Array.isArray(res.data.users)) {
          return { source: "c04_rpc", users: res.data.users };
        }
      }
      const q = query.trim().toLowerCase();
      const filtered = activeUsers.filter(
        (u) =>
          (u.account_status ?? "active") === "active" &&
          (!q ||
            (u.name ?? "").toLowerCase().includes(q) ||
            (u.email ?? "").toLowerCase().includes(q) ||
            (u.designation ?? "").toLowerCase().includes(q)),
      );
      return { source: "local_authorized_fallback", users: filtered };
    },
    [activeRoot?.id, activeUsers, backendCapabilities.scopedRecipientsAvailable, studioRpcClient],
  );

  const invalidateTemplateConfirmationLocally = useCallback(
    (_rootId?: string | null, _versionNumber?: number) => {
      // R2-05: Template confirmation is strictly server-owned; local state never fabricates confirmation.
    },
    [],
  );

  // ── Navigation & Unified Dirty-Draft Guards (B06) ───────────────────────────

  const getActiveDirtyIds = useCallback((): string[] => {
    if (!activeRoot) return [];
    const activeTree = [
      activeRoot,
      ...activeDescendants.filter((d) => d.id !== activeRoot.id && d.approval_status !== "Archived"),
    ];
    return composerManager.getDirtyWriteItems(
      activeRoot.id,
      activeStudioMeta.business_version,
      activeTree,
      composerScope,
    );
  }, [activeDescendants, activeRoot, activeStudioMeta.business_version, composerManager, composerScope]);

  const getActiveTreeIds = useCallback((): string[] => {
    if (!activeRoot) return [];
    return [
      activeRoot.id,
      ...activeDescendants
        .filter((d) => d.id !== activeRoot.id && d.approval_status !== "Archived")
        .map((d) => d.id),
    ];
  }, [activeDescendants, activeRoot]);

  const getActiveDirtyMetaPatches = useCallback((): Map<string, Record<string, unknown>> => {
    if (!activeRoot) return new Map();
    return composerManager.getAllPendingMetaPatches(
      activeRoot.id,
      activeStudioMeta.business_version,
      getActiveTreeIds(),
      composerScope,
    );
  }, [activeRoot, activeStudioMeta.business_version, composerManager, composerScope, getActiveTreeIds]);

  const hasDirtyMeta = useMemo(() => {
    void dirtyMetaTick;
    return getActiveDirtyMetaPatches().size > 0;
  }, [dirtyMetaTick, getActiveDirtyMetaPatches]);

  const hasUnsavedBuilderChanges = dirtyComposer || hasDirtyMeta;

  const handleMetaDirtyChange = useCallback(
    (_itemId: string, _patch: Record<string, unknown> | null) => {
      setDirtyMetaTick((n) => n + 1);
    },
    [],
  );

  /**
   * R2-01 / B06: Authoritative unified flush.
   * Saves all dirty descriptions, pending metadata patches, and Send cover edits,
   * then performs authoritative server readback verifying persisted normalized values
   * and revisions BEFORE clearing dirty state or marking Saved.
   * Preserves dirty buffers intact on conflict, stale readback, or unknown commit!
   */
  const flushAllDirtyDrafts = useCallback(
    async (options?: { showSuccessToast?: boolean }): Promise<{
      ok: boolean;
      savedDescriptions: Map<string, string>;
      authoritativeTree?: { items: AgendaSubmission[]; root: AgendaSubmission; revisions: Map<string, number> };
    }> => {
      const savedDescriptions = new Map<string, string>();
      if (!activeRoot) return { ok: true, savedDescriptions };
      if (saving || writeInFlight.current) return { ok: false, savedDescriptions };

      const dirtyDescIds = getActiveDirtyIds();
      const dirtyMetaMap = getActiveDirtyMetaPatches();
      const targetItemIds = new Set<string>([...dirtyDescIds, ...dirtyMetaMap.keys()]);
      if (sendCoverDirty) targetItemIds.add(activeRoot.id);

      if (targetItemIds.size === 0) {
        setDirtyComposer(false);
        setSendCoverDirty(false);
        setSaveStatusState("saved");
        return { ok: true, savedDescriptions };
      }

      writeInFlight.current = true;
      setSaving(true);
      setSaveStatusState("saving");
      try {
        const now = new Date().toISOString();
        const contentMutated = dirtyDescIds.length > 0 || dirtyMetaMap.size > 0;
        const priorRevisions = new Map<string, number>();
        const expectedDescByItem = new Map<string, string>();
        const expectedMetaByItem = new Map<string, Record<string, unknown>>();

        const ops = Array.from(targetItemIds).map((itemId) => {
          const prevRev = requireAgendaRevision(itemId);
          priorRevisions.set(itemId, prevRev);
          const payload: Record<string, unknown> = { updated_at: now };
          const metaPatch = dirtyMetaMap.get(itemId);
          if (metaPatch) {
            Object.assign(payload, metaPatch);
            expectedMetaByItem.set(itemId, metaPatch);
          }
          if (dirtyDescIds.includes(itemId)) {
            const draftHtml = composerManager.getDraft({
              agendaId: activeRoot.id,
              versionNumber: persistedStudioMeta.business_version,
              itemId,
              mode: "write",
              userId: composerScope.userId,
              tenantId: composerScope.tenantId,
            });
            const cleanHtml = sanitizeAgendaHtml(draftHtml);
            expectedDescByItem.set(itemId, cleanHtml);
            payload.description = cleanHtml;
          }
          if (itemId === activeRoot.id && (sendCoverDirty || (contentMutated && persistedStudioMeta.template_confirmed))) {
            payload.agenda_studio = createDefaultStudioMetadata({
              ...persistedStudioMeta,
              ...(sendCoverDirty
                ? {
                    subject:
                      sendSubject.trim() || buildDefaultAgendaSubject(activeRoot.agenda_title || ""),
                    message: sendMessage,
                  }
                : {}),
              ...(contentMutated
                ? {
                    template_confirmed: false,
                    template_confirmed_sha256: null,
                    template_confirmed_revision: null,
                  }
                : {}),
            });
          }
          return {
            entity_key: "bms.agenda" as const,
            action: "update" as const,
            record_id: itemId,
            expected_revision: prevRev,
            payload,
          };
        });

        if (contentMutated && persistedStudioMeta.template_confirmed && !targetItemIds.has(activeRoot.id)) {
          const prevRootRev = requireAgendaRevision(activeRoot.id);
          priorRevisions.set(activeRoot.id, prevRootRev);
          ops.push({
            entity_key: "bms.agenda" as const,
            action: "update" as const,
            record_id: activeRoot.id,
            expected_revision: prevRootRev,
            payload: {
              agenda_studio: createDefaultStudioMetadata({
                ...persistedStudioMeta,
                template_confirmed: false,
                template_confirmed_sha256: null,
                template_confirmed_revision: null,
              }),
              updated_at: now,
            },
          });
        }

        // Prefer authoritative C02 RPC when capability is verified; otherwise applyAgendaBatch + mandatory server readback
        if (backendCapabilities.authoritativeWriteReadAvailable) {
          const reqId = createStudioRequestId();
          const revStr = toRevisionDecimalString(requireAgendaRevision(activeRoot.id));
          const rpcRes = await studioRpcClient.invoke<{ items?: AgendaSubmission[] }>(
            "draft_save_batch",
            {
              request_id: reqId,
              root_id: activeRoot.id,
              version_no: persistedStudioMeta.business_version,
              expected_revision: revStr,
              args: { operations: ops },
            },
          );
          if (!rpcRes.ok) {
            throw new Error(
              rpcRes.code === "UNKNOWN_COMMIT" ? msgCopy.saveUnknownCommit : rpcRes.message,
            );
          }
        } else {
          await convayAuth.applyAgendaBatch(ops);
        }

        // R2-01: Mandatory authoritative readback verifying persisted values & revision progression
        const authTree = await fetchAuthoritativeAgendaTree(activeRoot.id);
        for (const itemId of targetItemIds) {
          const serverRow = authTree.items.find((r) => r.id === itemId);
          if (!serverRow) {
            throw new Error(msgCopy.saveConflictOrStale);
          }
          const prevRev = priorRevisions.get(itemId);
          const serverRev = authTree.revisions.get(itemId);
          const revisionAdvanced =
            typeof prevRev === "number" && typeof serverRev === "number" && serverRev > prevRev;

          // Verify description persisted (accepting server normalization ONLY when revision advanced,
          // otherwise requiring exact comparable match so ack-but-stale readback fails closed!)
          if (expectedDescByItem.has(itemId)) {
            const expectedHtml = expectedDescByItem.get(itemId)!;
            const serverHtml = serverRow.description ?? "";
            const exactMatch =
              normalizeComparableHtml(serverHtml) === normalizeComparableHtml(expectedHtml);
            if (!exactMatch && !revisionAdvanced) {
              throw new Error(msgCopy.saveConflictOrStale);
            }
            savedDescriptions.set(itemId, serverHtml);
          }

          // Verify metadata patch persisted (rejecting ack-but-stale readback!)
          const expectedMeta = expectedMetaByItem.get(itemId);
          if (expectedMeta) {
            const serverRec = serverRow as unknown as Record<string, unknown>;
            const allMetaMatched = Object.entries(expectedMeta).every(([k, v]) => {
              const sv = serverRec[k];
              if (typeof v === "string" && typeof sv === "string") {
                return sv.trim() === v.trim();
              }
              return sv === v;
            });
            if (!allMetaMatched && !revisionAdvanced) {
              throw new Error(msgCopy.saveConflictOrStale);
            }
          }
        }

        await registry.refresh?.();

        // Sync composer buffers strictly to authoritative server-returned (possibly normalized) descriptions
        for (const [itemId, serverHtml] of savedDescriptions.entries()) {
          composerManager.setDraft(
            {
              agendaId: activeRoot.id,
              versionNumber: persistedStudioMeta.business_version,
              itemId,
              mode: "write",
              userId: composerScope.userId,
              tenantId: composerScope.tenantId,
            },
            serverHtml,
          );
        }
        composerManager.discardAllPendingMetaPatches(
          activeRoot.id,
          persistedStudioMeta.business_version,
          getActiveTreeIds(),
          composerScope,
        );
        setDirtyComposer(false);
        setSendCoverDirty(false);
        setDirtyMetaTick((n) => n + 1);
        setSaveStatusState("saved");
        setActionError(null);
        if (options?.showSuccessToast) {
          toast.success(msgCopy.draftSaved);
        }
        return { ok: true, savedDescriptions, authoritativeTree: authTree };
      } catch (error) {
        // R2-01: Keep all dirty edits intact when save fails, conflicts, or commit outcome is unknown
        setSaveStatusState("failed");
        const errMsg = error instanceof Error ? error.message : msgCopy.saveUnknownCommit;
        setActionError(errMsg);
        toast.error(errMsg);
        return { ok: false, savedDescriptions: new Map() };
      } finally {
        writeInFlight.current = false;
        setSaving(false);
      }
    },
    [
      activeRoot,
      backendCapabilities.authoritativeWriteReadAvailable,
      composerManager,
      composerScope,
      fetchAuthoritativeAgendaTree,
      getActiveDirtyIds,
      getActiveDirtyMetaPatches,
      getActiveTreeIds,
      msgCopy.draftSaved,
      msgCopy.saveConflictOrStale,
      msgCopy.saveUnknownCommit,
      persistedStudioMeta,
      registry,
      requireAgendaRevision,
      saving,
      sendCoverDirty,
      sendMessage,
      sendSubject,
      studioRpcClient,
    ],
  );

  // Header "Save draft" button in Builder (B06: saves all dirty descriptions + metadata without readiness validation)
  const handleHeaderSaveDraft = useCallback(async (): Promise<boolean> => {
    const res = await flushAllDirtyDrafts({ showSuccessToast: true });
    return res.ok;
  }, [flushAllDirtyDrafts]);

  const guardDirtyNavigation = useCallback(
    (proceed: (savedDescriptions?: Map<string, string>) => void | Promise<void>, label = "close the workspace") => {
      if (stage === "setup") {
        if (setupMode === "edit" && setupDirty) {
          setPendingNavigationConfirm({
            title: msgCopy.unsavedChangesTitle,
            message: msgCopy.unsavedSetupMessage,
            dirtyIds: [],
            kind: "setup",
            proceed,
          });
          return;
        }
        void proceed();
        return;
      }

      const dirtyDescIds = getActiveDirtyIds();
      const dirtyMetaIds = Array.from(getActiveDirtyMetaPatches().keys());
      const dirtyUnion = Array.from(new Set([...dirtyDescIds, ...dirtyMetaIds]));

      if (dirtyUnion.length === 0 && !sendCoverDirty) {
        void proceed();
        return;
      }
      const dirtyTitles = dirtyUnion
        .map((id) => {
          const item = id === activeRoot?.id ? activeRoot : activeDescendants.find((d) => d.id === id);
          return item?.agenda_title || id;
        })
        .join(", ");
      setPendingNavigationConfirm({
        title: msgCopy.unsavedChangesTitle,
        message:
          dirtyUnion.length > 0
            ? `${msgCopy.unsavedBuilderMessage} (${dirtyTitles})`
            : `${msgCopy.unsavedCoverMessage} (${label})`,
        dirtyIds: dirtyUnion,
        kind: dirtyUnion.length > 0 ? "builder" : "send_cover",
        proceed,
      });
    },
    [
      activeDescendants,
      activeRoot,
      getActiveDirtyIds,
      getActiveDirtyMetaPatches,
      msgCopy.unsavedBuilderMessage,
      msgCopy.unsavedChangesTitle,
      msgCopy.unsavedCoverMessage,
      msgCopy.unsavedSetupMessage,
      sendCoverDirty,
      setupDirty,
      setupMode,
      stage,
    ],
  );

  const confirmSaveAndContinueNavigation = async () => {
    const pending = pendingNavigationConfirm;
    if (!pending || saving || writeInFlight.current) return;
    if (pending.kind === "setup") {
      // R2-07: Do NOT dismiss setup modal or dirty dialog if setup persistence fails!
      const ok = await persistSetup("register");
      if (ok) {
        setPendingNavigationConfirm(null);
      }
      return;
    }
    const res = await flushAllDirtyDrafts({ showSuccessToast: true });
    if (!res.ok) return;
    setPendingNavigationConfirm(null);
    await pending.proceed(res.savedDescriptions);
  };

  const confirmDiscardAndContinueNavigation = () => {
    const pending = pendingNavigationConfirm;
    if (!pending) return;
    if (activeRoot) {
      const treeIds = getActiveTreeIds();
      composerManager.discardAllWriteDrafts(
        activeRoot.id,
        persistedStudioMeta.business_version,
        pending.dirtyIds,
        composerScope,
      );
      composerManager.discardAllPendingMetaPatches(
        activeRoot.id,
        persistedStudioMeta.business_version,
        treeIds,
        composerScope,
      );
      for (const id of treeIds) {
        composerManager.clearProtectedWriteSnapshot(
          activeRoot.id,
          persistedStudioMeta.business_version,
          id,
          composerScope,
        );
      }
      // R2-07: Clear unsaved cached cover so reopening restores persisted server cover cleanly!
      coverDraftsRef.current.delete(getCoverDraftKey(activeRoot.id, persistedStudioMeta.business_version));
      setSendSubject(persistedStudioMeta.subject || buildDefaultAgendaSubject(activeRoot.agenda_title || ""));
      setSendMessage(persistedStudioMeta.message || "");
    }
    setDirtyComposer(false);
    setSendCoverDirty(false);
    setSetupDirty(false);
    setDirtyMetaTick((n) => n + 1);
    setSaveStatusState("saved");
    setPendingNavigationConfirm(null);
    void pending.proceed();
  };

  const openCreateSetup = useCallback(() => {
    if (!hasPermission("create")) {
      toast.error("You do not have permission to create agendas.");
      return;
    }
    if (registry.loading || registry.error) {
      toast.error("Agenda data is not ready. Refresh it before creating an agenda.");
      return;
    }
    pendingCreateDraftIdRef.current = null;
    setActiveRootId(null);
    setSelectedItemId("");
    setSetupMode("create");
    setSetupValues(defaultSetupValues(currentUser.name, currentUser.id));
    setSetupTo([]);
    setSetupCc([]);
    setSetupErrors({});
    setSetupDirty(false);
    setValidationFocus(null);
    setActionError(null);
    setPartialSelfApprovalRecovery(null);
    setSaveStatusState("new_draft");
    setStage("setup");
  }, [currentUser.id, currentUser.name, hasPermission, registry.error, registry.loading]);

  const performOpenEditSetup = useCallback(
    (rootId: string) => {
      const root = registry.items.find((a) => a.id === rootId);
      if (!root) return;
      const meta = readAgendaStudioMetadata(root);
      pendingCreateDraftIdRef.current = null;
      setActiveRootId(root.id);
      setSelectedItemId(root.id);
      setSetupMode("edit");
      setSetupValues(rootToSetupValues(root, currentUser.name));
      setSetupTo(meta.recipients_to);
      setSetupCc(meta.recipients_cc);
      setSetupErrors({});
      setSetupDirty(false);
      setActionError(null);
      setPartialSelfApprovalRecovery(null);
      setStage("setup");
    },
    [currentUser.name, registry.items],
  );

  const openEditSetup = useCallback(
    (rootId: string) => {
      if (stage === "builder") {
        guardDirtyNavigation(() => performOpenEditSetup(rootId), "edit Agenda recipients");
        return;
      }
      performOpenEditSetup(rootId);
    },
    [guardDirtyNavigation, performOpenEditSetup, stage],
  );

  const openBuilder = useCallback(
    (agendaOrChildId: string) => {
      const target = registry.items.find((a) => a.id === agendaOrChildId);
      if (!target) return;
      const path = agendaBuilderPath(target.id, registry.items);
      const root = path?.[0] ?? target;
      const scope = deriveActorScopeForAgenda(root, currentUser.id, currentUser.name, access);
      if (!scope.canEditDraft) {
        if (scope.canViewCurrentVersion || scope.permittedSnapshotVersions.length > 0) {
          setActiveRootId(root.id);
          setSelectedItemId(root.id);
          setActionError(null);
          setStage("review");
        } else {
          toast.error("You do not have permission to edit or view this agenda.");
        }
        return;
      }
      const meta = readAgendaStudioMetadata(root);
      const coverKey = getCoverDraftKey(root.id, meta.business_version);
      const cachedCover = coverDraftsRef.current.get(coverKey);
      setActiveRootId(root.id);
      setSelectedItemId(target.id);
      setSendSubject(
        cachedCover?.subject ?? (meta.subject || buildDefaultAgendaSubject(root.agenda_title || "")),
      );
      setSendMessage(cachedCover?.message ?? (meta.message || ""));
      setSendCoverDirty(false);
      setActionError(null);
      setValidationFocus(null);
      setPartialSelfApprovalRecovery(null);
      setSaveStatusState("saved");
      setStage("builder");
    },
    [access, currentUser.id, currentUser.name, getCoverDraftKey, registry.items],
  );

  const openReviewWorkspace = useCallback(
    (agendaOrChildId: string) => {
      const target = registry.items.find((a) => a.id === agendaOrChildId);
      if (!target) return;
      const path = agendaBuilderPath(target.id, registry.items);
      const root = path?.[0] ?? target;
      const scope = deriveActorScopeForAgenda(root, currentUser.id, currentUser.name, access);
      if (!scope.canViewCurrentVersion && scope.permittedSnapshotVersions.length === 0) {
        toast.error("You do not have permission to view this agenda.");
        return;
      }
      const meta = readAgendaStudioMetadata(root);
      setActiveRootId(root.id);
      setSelectedItemId(root.id);
      setSendSubject(meta.subject || buildDefaultAgendaSubject(root.agenda_title || ""));
      setSendMessage(meta.message || "");
      setSendCoverDirty(false);
      setValidationFocus(null);
      setActionError(null);
      setStage("review");
    },
    [access, currentUser.id, currentUser.name, registry.items],
  );

  const returnToRegister = useCallback(() => {
    if (
      stage === "builder" ||
      stage === "templates" ||
      stage === "final_preview" ||
      stage === "send" ||
      stage === "setup"
    ) {
      guardDirtyNavigation(() => {
        pendingCreateDraftIdRef.current = null;
        setSetupDirty(false);
        setSendCoverDirty(false);
        setStage("register");
        setValidationFocus(null);
        setActionError(null);
        setPartialSelfApprovalRecovery(null);
      }, "return to the Register");
      return;
    }
    pendingCreateDraftIdRef.current = null;
    setSetupDirty(false);
    setSendCoverDirty(false);
    setStage("register");
    setValidationFocus(null);
    setActionError(null);
    setPartialSelfApprovalRecovery(null);
  }, [guardDirtyNavigation, stage]);

  const setStageGuarded = useCallback(
    (nextStage: AgendaStudioStage) => {
      if (stage === "builder" && (nextStage === "send" || nextStage === "final_preview")) {
        toast.error("Select a document template format before continuing to Final Preview or Send.");
        return;
      }
      if (stage === "templates" && nextStage === "send") {
        toast.error("Review the Final Preview before continuing to Send.");
        return;
      }
      setValidationFocus(null);
      setActionError(null);
      setStage(nextStage);
    },
    [stage],
  );

  // B05 / B06 / R2-01: "Save and proceed to next" — flushes all dirty edits first (NO discard-to-proceed shortcut!),
  // then validates STRICTLY against authoritative server readback (NEVER overlaying local savedDescriptions!).
  const goToTemplates = useCallback(async (): Promise<void> => {
    if (!activeRoot) return;
    const flushRes = await flushAllDirtyDrafts({ showSuccessToast: false });
    if (!flushRes.ok) return;

    let currentItems: AgendaSubmission[];
    let freshRoot: AgendaSubmission;
    let freshDocLinks: AgendaDocumentLink[];
    try {
      const [authRes, links] = await Promise.all([
        fetchAuthoritativeAgendaTree(activeRoot.id),
        fetchAuthoritativeDocLinks(),
      ]);
      currentItems = authRes.items;
      freshRoot = authRes.root;
      freshDocLinks = links;
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : msgCopy.serverReadbackUnavailable;
      setActionError(msg);
      toast.error(msg);
      return;
    }

    const freshActiveChildren = collectAgendaRegisterDescendants(freshRoot.id, currentItems).filter(
      (d) => d.approval_status !== "Archived",
    );
    const freshMeta = readAgendaStudioMetadata(freshRoot);
    const builderRes = validateBuilderStage({
      root: freshRoot,
      activeChildren: freshActiveChildren,
      composerManager,
      businessVersion: freshMeta.business_version,
      docLinks: freshDocLinks,
      documents: docReg.items,
      versions: versionReg.items,
      userScope: composerScope,
      governanceBodies,
    });
    if (!builderRes.valid) {
      const firstIssue = builderRes.issues[0];
      if (firstIssue?.itemId) {
        setSelectedItemId(firstIssue.itemId);
        setValidationFocus({
          itemId: firstIssue.itemId,
          fieldKey: firstIssue.fieldKey,
          message: firstIssue.reason,
          nonce: Date.now(),
        });
      }
      setActionError(builderRes.blockingReasons.join(" "));
      toast.error(builderRes.blockingReasons[0] ?? "Resolve builder issues before selecting a template.");
      return;
    }
    setValidationFocus(null);
    setActionError(null);
    setStage("templates");
  }, [
    activeRoot,
    composerManager,
    composerScope,
    docReg.items,
    fetchAuthoritativeAgendaTree,
    fetchAuthoritativeDocLinks,
    flushAllDirtyDrafts,
    governanceBodies,
    msgCopy.serverReadbackUnavailable,
    versionReg.items,
  ]);

  // B05 / R2-05: Templates -> Final Preview (authoritative readback + genuine FIPS SHA-256 + C06 server ack; fail closed!)
  const goToFinalPreviewFromTemplates = useCallback(async (): Promise<void> => {
    if (!activeRoot || saving || writeInFlight.current) return;
    let currentItems: AgendaSubmission[];
    let freshRoot: AgendaSubmission;
    let freshRevisions: Map<string, number>;
    let freshDocLinks: AgendaDocumentLink[];
    try {
      const [authRes, links] = await Promise.all([
        fetchAuthoritativeAgendaTree(activeRoot.id),
        fetchAuthoritativeDocLinks(),
      ]);
      currentItems = authRes.items;
      freshRoot = authRes.root;
      freshRevisions = authRes.revisions;
      freshDocLinks = links;
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : msgCopy.serverReadbackUnavailable;
      setActionError(msg);
      toast.error(msg);
      return;
    }

    const freshMeta = readAgendaStudioMetadata(freshRoot);
    const freshActiveChildren = collectAgendaRegisterDescendants(freshRoot.id, currentItems).filter(
      (d) => d.approval_status !== "Archived",
    );
    const targetTemplateKey = selectedTemplateKey ?? freshMeta.template_key;
    const targetTpl = AGENDA_TEMPLATES.find((t) => t.key === targetTemplateKey) ?? AGENDA_TEMPLATES[0];

    const builderRes = validateBuilderStage({
      root: freshRoot,
      activeChildren: freshActiveChildren,
      composerManager,
      businessVersion: freshMeta.business_version,
      docLinks: freshDocLinks,
      documents: docReg.items,
      versions: versionReg.items,
      userScope: composerScope,
      governanceBodies,
    });
    if (!builderRes.valid) {
      const firstIssue = builderRes.issues[0];
      if (firstIssue?.itemId) {
        setSelectedItemId(firstIssue.itemId);
        setValidationFocus({
          itemId: firstIssue.itemId,
          fieldKey: firstIssue.fieldKey,
          message: firstIssue.reason,
          nonce: Date.now(),
        });
      }
      setActionError(builderRes.blockingReasons.join(" "));
      toast.error(builderRes.blockingReasons[0] ?? "Resolve builder validation errors before continuing.");
      return;
    }

    let contentSha256: string;
    try {
      contentSha256 = await computeCanonicalContentSha256({
        root: freshRoot,
        items: freshActiveChildren,
        studioMeta: {
          ...freshMeta,
          template_key: targetTpl.key,
          template_revision: targetTpl.revision,
        },
        docLinks: freshDocLinks,
      });
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : "Cryptographic SHA-256 verification is unavailable in this browser.";
      setActionError(msg);
      toast.error(msg);
      return;
    }

    const alreadyServerConfirmedSameHash =
      freshMeta.template_confirmed === true &&
      freshMeta.template_confirmed_sha256 === contentSha256 &&
      freshMeta.template_key === targetTpl.key &&
      freshMeta.template_revision === targetTpl.revision;

    if (!alreadyServerConfirmedSameHash) {
      // R2-05: Never self-assert template_confirmed=true via legacy batch when C06 is absent!
      if (!backendCapabilities.templateHashConfirmationAvailable) {
        const msg = msgCopy.templateConfirmUnavailableC06;
        setActionError(msg);
        toast.error(msg);
        return;
      }

      writeInFlight.current = true;
      setSaving(true);
      try {
        const rootRev = freshRevisions.get(freshRoot.id) ?? registry.getRevision?.(freshRoot.id);
        const expectedRevStr = toRevisionDecimalString(rootRev);
        if (!expectedRevStr) {
          throw new Error(msgCopy.saveConflictOrStale);
        }
        const rpcRes = await studioRpcClient.invoke<{
          template_confirmed?: boolean;
          template_key?: string;
          template_revision?: number;
          content_sha256?: string;
          template_confirmed_sha256?: string;
        }>("template_confirm", {
          request_id: createStudioRequestId(),
          root_id: freshRoot.id,
          version_no: freshMeta.business_version,
          expected_revision: expectedRevStr,
          args: {
            template_key: targetTpl.key,
            template_revision: targetTpl.revision,
            content_sha256: contentSha256,
          },
        });
        if (!rpcRes.ok) {
          throw new Error(rpcRes.message || msgCopy.templateConfirmUnavailableC06);
        }
        const ackSha = rpcRes.data.content_sha256 ?? rpcRes.data.template_confirmed_sha256;
        if (rpcRes.data.template_confirmed !== true || ackSha !== contentSha256) {
          throw new Error(msgCopy.templateConfirmDrift);
        }
        await registry.refresh?.();
      } catch (error) {
        const msg =
          error instanceof Error ? error.message : msgCopy.templateConfirmUnavailableC06;
        setActionError(msg);
        toast.error(msg);
        return;
      } finally {
        writeInFlight.current = false;
        setSaving(false);
      }
    }

    setValidationFocus(null);
    setActionError(null);
    setStage("final_preview");
  }, [
    activeRoot,
    backendCapabilities.templateHashConfirmationAvailable,
    composerManager,
    composerScope,
    docReg.items,
    fetchAuthoritativeAgendaTree,
    fetchAuthoritativeDocLinks,
    governanceBodies,
    msgCopy.saveConflictOrStale,
    msgCopy.serverReadbackUnavailable,
    msgCopy.templateConfirmDrift,
    msgCopy.templateConfirmUnavailableC06,
    registry,
    saving,
    selectedTemplateKey,
    studioRpcClient,
    versionReg.items,
  ]);

  // B05 / R2-05: Final Preview -> Send Prep (authoritative fresh readback + genuine SHA-256 verification)
  const goToSendFromFinalPreview = useCallback(async (): Promise<void> => {
    if (!activeRoot) return;
    let currentItems: AgendaSubmission[];
    let freshRoot: AgendaSubmission;
    let freshDocLinks: AgendaDocumentLink[];
    try {
      const [authRes, links] = await Promise.all([
        fetchAuthoritativeAgendaTree(activeRoot.id),
        fetchAuthoritativeDocLinks(),
      ]);
      currentItems = authRes.items;
      freshRoot = authRes.root;
      freshDocLinks = links;
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : msgCopy.serverReadbackUnavailable;
      setActionError(msg);
      toast.error(msg);
      return;
    }

    const freshMeta = readAgendaStudioMetadata(freshRoot);
    const freshActiveChildren = collectAgendaRegisterDescendants(freshRoot.id, currentItems).filter(
      (d) => d.approval_status !== "Archived",
    );

    if (selectedTemplateKey && selectedTemplateKey !== freshMeta.template_key) {
      const msg = msgCopy.templateConfirmDrift;
      setActionError(msg);
      toast.error(msg);
      return;
    }

    let expectedSha: string;
    try {
      expectedSha = await computeCanonicalContentSha256({
        root: freshRoot,
        items: freshActiveChildren,
        studioMeta: freshMeta,
        docLinks: freshDocLinks,
      });
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : "Cryptographic SHA-256 verification is unavailable in this browser.";
      setActionError(msg);
      toast.error(msg);
      return;
    }

    const tplRes = validateTemplateStage(freshMeta, expectedSha);
    if (!tplRes.valid) {
      const msg = tplRes.error ?? msgCopy.templateConfirmDrift;
      setActionError(msg);
      toast.error(msg);
      return;
    }

    const coverKey = getCoverDraftKey(freshRoot.id, freshMeta.business_version);
    const cachedCover = coverDraftsRef.current.get(coverKey);
    const nextSubj =
      cachedCover?.subject ??
      (freshMeta.subject || buildDefaultAgendaSubject(freshRoot.agenda_title || ""));
    const nextMsg = cachedCover?.message ?? (freshMeta.message || "");
    setSendSubject(nextSubj);
    setSendMessage(nextMsg);
    setSendCoverDirty(false);
    coverDraftsRef.current.set(coverKey, { subject: nextSubj, message: nextMsg });
    setValidationFocus(null);
    setActionError(null);
    setStage("send");
  }, [
    activeRoot,
    fetchAuthoritativeAgendaTree,
    fetchAuthoritativeDocLinks,
    getCoverDraftKey,
    msgCopy.serverReadbackUnavailable,
    msgCopy.templateConfirmDrift,
    selectedTemplateKey,
  ]);

  // Backwards-compatible alias pointing to the V2.0 Final Preview step
  const goToSendFromTemplates = goToFinalPreviewFromTemplates;

  // ── Setup Persistence ───────────────────────────────────────────────────────

  const persistSetup = async (nextStage: "builder" | "register"): Promise<boolean> => {
    if (saving || writeInFlight.current) return false;

    const setupCheck = validateSetupStage({
      title: setupValues.title,
      recipientsTo: setupTo,
      recipientsCc: setupCc,
      activeUsers,
      access,
      confidentiality: setupValues.confidentiality,
      durationMins: setupValues.duration_mins,
      preferredMeetingDate: setupValues.preferred_meeting_date,
      presenterUserId: setupValues.presenter_user_id,
      ownerUserId: setupValues.owner_user_id,
    });

    if (!setupCheck.valid) {
      setSetupErrors(setupCheck.errors);
      return false;
    }

    setSetupErrors({});
    writeInFlight.current = true;
    setSaving(true);
    try {
      const now = new Date().toISOString();
      const parentCount = registry.items.filter((a) => !a.parent_agenda_id && !a.is_temporary).length;

      if (activeRootId && activeRoot) {
        if (!EDITABLE_STATUSES.has(activeRoot.approval_status)) {
          throw new Error("Reopen or start a new version before changing submitted agenda setup.");
        }
        const prevMeta = readAgendaStudioMetadata(activeRoot);
        const normalizedConf = normalizeConfidentialityForWrite(setupValues.confidentiality);
        const updatedMeta = createDefaultStudioMetadata({
          ...prevMeta,
          recipients_to: setupTo,
          recipients_cc: setupCc,
          template_confirmed: false,
          template_confirmed_sha256: undefined,
          subject: prevMeta.subject || buildDefaultAgendaSubject(setupValues.title.trim()),
        });
        await convayAuth.applyAgendaBatch([
          {
            entity_key: "bms.agenda",
            action: "update",
            record_id: activeRoot.id,
            expected_revision: requireAgendaRevision(activeRoot.id),
            payload: {
              agenda_title: setupValues.title.trim(),
              agenda_reference: setupValues.reference.trim() || activeRoot.agenda_id,
              governance_body_id: setupValues.governance_body_id || undefined,
              committee: setupValues.committee,
              meeting_type: setupValues.meeting_type,
              agenda_category: setupValues.agenda_category,
              submitting_division: setupValues.submitting_division.trim(),
              presenter_user_id: setupValues.presenter_user_id,
              owner_user_id: setupValues.owner_user_id,
              purpose: setupValues.purpose,
              priority: setupValues.priority,
              confidentiality: normalizedConf,
              voting_required: setupValues.voting_required,
              estimated_duration: agendaDurationPayload(setupValues.duration_mins),
              preferred_meeting_date: setupValues.preferred_meeting_date,
              proposed_decision: setupValues.proposed_decision.trim(),
              financial_impact: setupValues.financial_impact.trim(),
              background_summary: setupValues.summary.trim(),
              agenda_studio: updatedMeta,
              updated_at: now,
            },
          },
        ]);
        await registry.refresh?.();
        invalidateTemplateConfirmationLocally(activeRoot.id, updatedMeta.business_version);
        setSetupDirty(false);
        setSendSubject(updatedMeta.subject);
        setSendMessage(updatedMeta.message);
        toast.success(nextStage === "register" ? msgCopy.draftSaved : "Setup saved.");
        setStage(nextStage);
        return true;
      }

      // Guard against duplicate drafts on retry within the same open Create modal
      const id =
        pendingCreateDraftIdRef.current ??
        generateId("AGD", registry.items.map((a) => a.agenda_id));
      pendingCreateDraftIdRef.current = id;

      const normalizedConf = normalizeConfidentialityForWrite(setupValues.confidentiality);
      const defaultSubject = buildDefaultAgendaSubject(setupValues.title.trim());
      const initialTimeline: AgendaTimelineEvent = {
        id: `TL-CREATED-${Date.now()}`,
        version_number: 1,
        actor_id: currentUser.id,
        actor_name: currentUser.name,
        actor_role: currentUser.designation,
        actor_capacity: "maker",
        action: "created_draft",
        status_from: "",
        status_to: "Draft",
        note: `Created Agenda v1 with ${setupTo.length} approver(s) and ${setupCc.length} CC recipient(s)`,
        server_time: now,
      };
      const initialMeta = createDefaultStudioMetadata({
        business_version: 1,
        recipients_to: setupTo,
        recipients_cc: setupCc,
        subject: defaultSubject,
        timeline: [initialTimeline],
      });

      const saved = await registry.add({
        id,
        agenda_id: id,
        agenda_title: setupValues.title.trim(),
        agenda_reference: setupValues.reference.trim() || id,
        governance_body_id: setupValues.governance_body_id || "",
        committee: setupValues.committee,
        meeting_type: setupValues.meeting_type,
        agenda_category: setupValues.agenda_category,
        submitting_division: setupValues.submitting_division.trim(),
        submitted_by: currentUser.name,
        created_by: currentUser.id,
        presenter_user_id: setupValues.presenter_user_id,
        owner_user_id: setupValues.owner_user_id || currentUser.id,
        background_summary: setupValues.summary.trim(),
        description: "",
        purpose: setupValues.purpose || "For Discussion",
        confidentiality: normalizedConf,
        priority: setupValues.priority,
        voting_required: setupValues.voting_required,
        estimated_duration: agendaDurationPayload(setupValues.duration_mins),
        preferred_meeting_date: setupValues.preferred_meeting_date,
        proposed_decision: setupValues.proposed_decision.trim(),
        financial_impact: setupValues.financial_impact.trim(),
        meeting_id: "",
        meeting_title: "",
        submission_date: "",
        approval_status: "Draft",
        created_at: now,
        updated_at: now,
        agenda_level: 1,
        display_order: parentCount + 1,
        agenda_studio: initialMeta,
      } as never);

      if (saved !== true) {
        throw new Error("Agenda was not saved by SQL. Verify permissions or connection and retry.");
      }

      await registry.refresh?.();
      pendingCreateDraftIdRef.current = null;
      setSetupDirty(false);
      setActiveRootId(id);
      setSelectedItemId(id);
      setSendSubject(defaultSubject);
      setSendMessage("");
      setSendCoverDirty(false);
      setSaveStatusState("saved");
      toast.success(nextStage === "register" ? msgCopy.draftSaved : "Agenda draft created.");
      setStage(nextStage);
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to save agenda setup.");
      return false;
    } finally {
      writeInFlight.current = false;
      setSaving(false);
    }
  };

  // ── Builder Mutations ───────────────────────────────────────────────────────

  const handleAddItem = async (targetParentId: string) => {
    if (!activeRoot || saving || writeInFlight.current) return;
    const path = agendaBuilderPath(targetParentId, registry.items);
    if (!path || path[0]?.id !== activeRoot.id || path.length > 2 || !agendaBuilderCanEdit(path)) {
      toast.error("Only editable Level 1 or Level 2 parents can hold new items (max 3 levels).");
      return;
    }

    writeInFlight.current = true;
    setSaving(true);
    try {
      const now = new Date().toISOString();
      const sibs = agendaBuilderSiblings(targetParentId, registry.items);
      const nextOrder = Math.max(0, ...sibs.map((s) => s.display_order ?? 0)) + 1;
      const newId = generateId("AGD", registry.items.map((a) => a.agenda_id));
      const newTitle = path.length === 1 ? `Topic ${nextOrder}` : `Sub-item ${nextOrder}`;

      const saved = await registry.add({
        id: newId,
        agenda_id: newId,
        agenda_title: newTitle,
        agenda_reference: newId,
        description: "",
        meeting_id: "",
        meeting_title: "",
        committee: "",
        meeting_type: "",
        agenda_category: activeRoot.agenda_category || "Governance",
        submitted_by: currentUser.name,
        created_by: currentUser.id,
        owner_user_id: activeRoot.owner_user_id ?? currentUser.id,
        presenter_user_id: "",
        submitting_division: "",
        purpose: "For Discussion",
        priority: "Normal",
        confidentiality: normalizeConfidentialityForWrite(activeRoot.confidentiality ?? "Internal"),
        estimated_duration: "15 min",
        voting_required: "No",
        submission_date: "",
        approval_status: "Draft",
        created_at: now,
        updated_at: now,
        parent_agenda_id: targetParentId,
        agenda_level: path.length + 1,
        display_order: nextOrder,
      } as never);

      if (saved !== true) throw new Error("New agenda item was not saved by SQL.");
      invalidateTemplateConfirmationLocally(activeRoot.id, activeStudioMeta.business_version);
      await registry.refresh?.();
      setSelectedItemId(newId);
      setSaveStatusState("saved");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not add agenda item.");
    } finally {
      writeInFlight.current = false;
      setSaving(false);
    }
  };

  const handleRenameItem = async (itemId: string, nextTitle: string) => {
    if (saving || writeInFlight.current) return;
    writeInFlight.current = true;
    setSaving(true);
    try {
      await convayAuth.applyAgendaBatch([
        {
          entity_key: "bms.agenda",
          action: "update",
          record_id: itemId,
          expected_revision: requireAgendaRevision(itemId),
          payload: { agenda_title: nextTitle, updated_at: new Date().toISOString() },
        },
      ]);
      await registry.refresh?.();
      setSaveStatusState("saved");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Rename was not saved.");
      await registry.refresh?.().catch(() => undefined);
    } finally {
      writeInFlight.current = false;
      setSaving(false);
    }
  };

  const handleDuplicateItem = async (itemId: string) => {
    if (!activeRoot || saving || writeInFlight.current) return;
    const item = registry.items.find((a) => a.id === itemId);
    if (!item || !item.parent_agenda_id) return;
    const parentPath = agendaBuilderPath(item.parent_agenda_id, registry.items);
    if (!parentPath || !agendaBuilderCanEdit(parentPath)) return;

    writeInFlight.current = true;
    setSaving(true);
    try {
      const now = new Date().toISOString();
      const sibs = agendaBuilderSiblings(item.parent_agenda_id, registry.items);
      const nextOrder = Math.max(0, ...sibs.map((s) => s.display_order ?? 0)) + 1;
      const existingIds = [...registry.items.map((a) => a.agenda_id), ...registry.items.map((a) => a.id)];
      const allocatedIds: string[] = [];
      const nextUniqueId = () => {
        const id = generateId("AGD", [...existingIds, ...allocatedIds]);
        allocatedIds.push(id);
        return id;
      };

      const dupRootId = nextUniqueId();
      const childSubtree = collectAgendaRegisterDescendants(item.id, registry.items).filter(
        (d) => d.approval_status !== "Archived",
      );
      const idRemap = new Map<string, string>([[item.id, dupRootId]]);
      for (const desc of childSubtree) {
        idRemap.set(desc.id, nextUniqueId());
      }

      const buildClonePayload = (
        src: AgendaSubmission,
        cloneId: string,
        parentId: string,
        orderVal: number,
        titleVal: string,
      ) => ({
        ...src,
        id: cloneId,
        agenda_id: cloneId,
        agenda_reference: cloneId,
        agenda_title: titleVal,
        parent_agenda_id: parentId,
        display_order: orderVal,
        approval_status: "Draft",
        meeting_readiness: "In Review",
        approval_history: [],
        created_at: now,
        updated_at: now,
      });

      const ops = [
        {
          entity_key: "bms.agenda",
          action: "create" as const,
          payload: buildClonePayload(
            item,
            dupRootId,
            item.parent_agenda_id,
            nextOrder,
            `${item.agenda_title} (Copy)`,
          ),
        },
        ...childSubtree.map((desc, idx) => ({
          entity_key: "bms.agenda",
          action: "create" as const,
          payload: buildClonePayload(
            desc,
            idRemap.get(desc.id)!,
            idRemap.get(desc.parent_agenda_id ?? item.id) ?? dupRootId,
            desc.display_order ?? idx + 1,
            desc.agenda_title,
          ),
        })),
      ];

      await convayAuth.applyBatch(ops);
      await registry.refresh?.();
      setSelectedItemId(dupRootId);
      setSaveStatusState("saved");
      toast.success(
        childSubtree.length > 0
          ? `Duplicated item with ${childSubtree.length} nested sub-item(s).`
          : "Item duplicated.",
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not duplicate item.");
      await registry.refresh?.().catch(() => undefined);
    } finally {
      writeInFlight.current = false;
      setSaving(false);
    }
  };

  const commitHierarchyPlan = async (plan: ReturnType<typeof validateAndPlanHierarchyMove>) => {
    if (!plan.valid) {
      toast.error(plan.reason || "Move is not allowed.");
      return;
    }
    if (plan.updates.length === 0 || saving || writeInFlight.current) return;

    writeInFlight.current = true;
    setSaving(true);
    try {
      const now = new Date().toISOString();
      await convayAuth.applyAgendaBatch(
        plan.updates.map((u) => ({
          entity_key: "bms.agenda" as const,
          action: "update" as const,
          record_id: u.id,
          expected_revision: requireAgendaRevision(u.id),
          payload: {
            parent_agenda_id: u.parent_agenda_id,
            agenda_level: u.agenda_level,
            display_order: u.display_order,
            updated_at: now,
          },
        })),
      );
      await registry.refresh?.();
      setSaveStatusState("saved");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Hierarchy reorder was not saved.");
      await registry.refresh?.().catch(() => undefined);
    } finally {
      writeInFlight.current = false;
      setSaving(false);
    }
  };

  const handleMoveDrop = (sourceId: string, targetId: string, placement: DropPlacement) => {
    if (!activeRoot) return;
    const plan = validateAndPlanHierarchyMove(
      activeRoot.id,
      sourceId,
      targetId,
      placement,
      registry.items,
    );
    void commitHierarchyPlan(plan);
  };

  const handleMoveDirection = (itemId: string, direction: "up" | "down") => {
    if (!activeRoot) return;
    const item = registry.items.find((a) => a.id === itemId);
    if (!item || !item.parent_agenda_id) return;
    const sibs = agendaBuilderSiblings(item.parent_agenda_id, registry.items);
    const idx = sibs.findIndex((s) => s.id === itemId);
    const swi = direction === "up" ? idx - 1 : idx + 1;
    if (idx < 0 || swi < 0 || swi >= sibs.length) return;
    const plan = validateAndPlanHierarchyMove(
      activeRoot.id,
      itemId,
      sibs[swi].id,
      direction === "up" ? "before" : "after",
      registry.items,
    );
    void commitHierarchyPlan(plan);
  };

  const handleMoveToParent = (itemId: string, targetParentId: string) => {
    if (!activeRoot) return;
    const plan = validateAndPlanHierarchyMove(
      activeRoot.id,
      itemId,
      targetParentId,
      "inside",
      registry.items,
    );
    void commitHierarchyPlan(plan);
  };

  const executeRemoveConfirmedItem = async () => {
    const id = removeConfirmItemId;
    if (!id || saving || writeInFlight.current) return;
    setRemoveConfirmItemId(null);

    const item = registry.items.find((a) => a.id === id);
    const path = agendaBuilderPath(id, registry.items);
    if (!item || !activeRoot || !path || path[0]?.id !== activeRoot.id || path.length < 2 || !agendaBuilderCanEdit(path)) {
      toast.error("Only editable child items can be removed.");
      return;
    }
    if (agendaBuilderHasChildren(id, registry.items)) {
      toast.error("Remove child sub-items before removing this section.");
      return;
    }

    writeInFlight.current = true;
    setSaving(true);
    try {
      const linked = linkReg.items.filter((l) => l.agenda_id === id || l.agenda_id === item.agenda_id);
      const rev = requireAgendaRevision(id);
      const linkRevs = linked.map((l) => ({
        recordId: l.id,
        expectedRevision: linkReg.getRevision?.(l.id) ?? 0,
      }));
      if (linkRevs.some((l) => l.expectedRevision < 1)) {
        throw new Error("Document link revisions are stale. Refresh and retry.");
      }
      await convayAuth.deleteAgendaChild(id, rev, linkRevs);
      await Promise.all([registry.refresh?.(), linkReg.refresh?.()]);
      if (selectedItemId === id) setSelectedItemId(activeRoot.id);
      toast.success("Agenda item removed.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to remove item.");
      await registry.refresh?.().catch(() => undefined);
    } finally {
      writeInFlight.current = false;
      setSaving(false);
    }
  };

  const handleSaveItemFields = async (itemId: string, patch: Record<string, unknown>): Promise<boolean> => {
    if (saving || writeInFlight.current) return false;
    writeInFlight.current = true;
    setSaving(true);
    try {
      const isTemplateConfirmationPatch =
        Object.keys(patch).length === 1 && Object.prototype.hasOwnProperty.call(patch, "agenda_studio");
      const ops: Array<{
        entity_key: "bms.agenda";
        action: "update";
        record_id: string;
        expected_revision: number;
        payload: Record<string, unknown>;
      }> = [
        {
          entity_key: "bms.agenda",
          action: "update",
          record_id: itemId,
          expected_revision: requireAgendaRevision(itemId),
          payload: {
            ...patch,
            ...(itemId === activeRoot?.id && !isTemplateConfirmationPatch && activeStudioMeta.template_confirmed
              ? {
                  agenda_studio: createDefaultStudioMetadata({
                    ...activeStudioMeta,
                    template_confirmed: false,
                    template_confirmed_sha256: undefined,
                  }),
                }
              : {}),
            updated_at: new Date().toISOString(),
          },
        },
      ];
      if (
        activeRoot &&
        itemId !== activeRoot.id &&
        !isTemplateConfirmationPatch &&
        activeStudioMeta.template_confirmed
      ) {
        ops.push({
          entity_key: "bms.agenda",
          action: "update",
          record_id: activeRoot.id,
          expected_revision: requireAgendaRevision(activeRoot.id),
          payload: {
            agenda_studio: createDefaultStudioMetadata({
              ...activeStudioMeta,
              template_confirmed: false,
              template_confirmed_sha256: undefined,
            }),
            updated_at: new Date().toISOString(),
          },
        });
      }
      await convayAuth.applyAgendaBatch(ops);
      await registry.refresh?.();
      if (activeRoot) {
        composerManager.setPendingMetaPatch(
          activeRoot.id,
          activeStudioMeta.business_version,
          itemId,
          null,
          composerScope,
        );
        setDirtyMetaTick((n) => n + 1);
        if (!isTemplateConfirmationPatch) {
          invalidateTemplateConfirmationLocally(activeRoot.id, activeStudioMeta.business_version);
        }
      }
      setSaveStatusState("saved");
      setValidationFocus((prev) => (prev && prev.itemId === itemId ? null : prev));
      return true;
    } catch (error) {
      setSaveStatusState("failed");
      toast.error(error instanceof Error ? error.message : "Unable to save fields.");
      await registry.refresh?.().catch(() => undefined);
      return false;
    } finally {
      writeInFlight.current = false;
      setSaving(false);
    }
  };

  const handleSaveDescription = async (itemId: string, sanitizedHtml: string): Promise<boolean> => {
    const ok = await handleSaveItemFields(itemId, { description: sanitizedHtml });
    if (ok) {
      setDirtyComposer(false);
      setSaveStatusState("saved");
      setValidationFocus(null);
      toast.success(msgCopy.descriptionSaved);
    }
    return ok;
  };

  // ── Attachments (R2-03 C05 Private Staged Upload + R2-04 Strict Library Pin) ──

  const cancelActiveUpload = useCallback(() => {
    if (uploadAbortRef.current) {
      uploadAbortRef.current.abort();
      uploadAbortRef.current = null;
      setUploadProgressPct(null);
    }
  }, []);

  const handleUploadStagedDocument = useCallback(
    async (
      targetAgendaId: string,
      file: File,
      options?: { retryRequestId?: string },
    ): Promise<{ ok: boolean; error?: string; uploadId?: string; cancelled?: boolean }> => {
      if (!activeRoot) return { ok: false, error: "No active agenda selected." };
      if (!backendCapabilities.privateUploadStagingAvailable) {
        const msg = msgCopy.privateUploadUnavailable;
        toast.error(msg);
        return { ok: false, error: msg };
      }
      const check = validateAgendaStagedUploadFile(file);
      if (!check.valid) {
        const msg = check.error ?? "File validation failed.";
        toast.error(msg);
        return { ok: false, error: msg };
      }
      const path = agendaBuilderPath(targetAgendaId, registry.items);
      if (!path || !agendaBuilderCanEdit(path)) {
        const msg = "Reopen this agenda before modifying attachments.";
        toast.error(msg);
        return { ok: false, error: msg };
      }
      if (docInFlight.current) {
        return { ok: false, error: "Another attachment operation is in progress." };
      }

      const expectedRevision = toRevisionDecimalString(registry.getRevision?.(activeRoot.id));
      if (!expectedRevision) {
        const msg = msgCopy.saveConflictOrStale;
        toast.error(msg);
        return { ok: false, error: msg };
      }

      docInFlight.current = true;
      setDocBusy(true);
      setUploadProgressPct(0);
      const abortCtrl = new AbortController();
      uploadAbortRef.current = abortCtrl;

      try {
        const mimeType = file.type || "application/octet-stream";
        const fileBytes = await readFileBytes(file);
        const fileSha256 = await computeSha256Hex(fileBytes);
        const reserveReqId = options?.retryRequestId ?? createStudioRequestId();

        const reserved = await studioRpcClient.invoke<{
          upload_id?: string;
          staged_attachment_id?: string;
          attachment_id?: string;
          upload_url?: string;
          storage_path?: string;
          storage_object_path?: string;
          expires_at?: string;
        }>(
          "attachment_reserve",
          {
            request_id: reserveReqId,
            root_id: activeRoot.id,
            version_no: persistedStudioMeta.business_version,
            expected_revision: expectedRevision,
            args: {
              item_id: targetAgendaId,
              file_name: file.name,
              mime_type: mimeType,
              bytes: file.size,
              sha256: fileSha256,
            },
          },
          abortCtrl.signal,
        );
        if (!reserved.ok) {
          throw new Error(reserved.message || "Failed to reserve private upload slot.");
        }

        const uploadId =
          reserved.data.upload_id ??
          reserved.data.staged_attachment_id ??
          reserved.data.attachment_id;
        if (!uploadId) {
          throw new Error("Private upload staging did not return an upload identifier.");
        }

        // R2-03: Signed HTTPS upload_url is REQUIRED; never skip upload or accept non-HTTPS!
        const uploadUrl = reserved.data.upload_url ?? "";
        if (!validateSignedTransferUrl(uploadUrl)) {
          throw new Error("Signed upload URL is missing or insecure (HTTPS required).");
        }

        await uploadBytesToSignedUrl({
          uploadUrl,
          bytes: fileBytes,
          mimeType,
          signal: abortCtrl.signal,
          onProgress: (pct) => setUploadProgressPct(pct),
        });

        const storagePath = reserved.data.storage_path ?? reserved.data.storage_object_path ?? "";
        const completeExpectedRev = reserved.revision ?? expectedRevision;
        const completed = await studioRpcClient.invoke<{
          upload_id?: string;
          staged_attachment_id?: string;
          linked?: boolean;
          link_id?: string;
        }>(
          "attachment_complete",
          {
            request_id: createStudioRequestId(),
            root_id: activeRoot.id,
            version_no: persistedStudioMeta.business_version,
            expected_revision: completeExpectedRev,
            args: {
              upload_id: uploadId,
              item_id: targetAgendaId,
              file_name: file.name,
              mime_type: mimeType,
              bytes: file.size,
              sha256: fileSha256,
              storage_path: storagePath,
            },
          },
          abortCtrl.signal,
        );
        if (!completed.ok) {
          throw new Error(completed.message || "Failed to finalize staged upload.");
        }

        if (completed.data.linked !== true) {
          const linkedRes = await studioRpcClient.invoke<{
            link_id?: string;
            upload_id?: string;
          }>(
            "attachment_link",
            {
              request_id: createStudioRequestId(),
              root_id: activeRoot.id,
              version_no: persistedStudioMeta.business_version,
              expected_revision: completed.revision ?? completeExpectedRev,
              args: {
                upload_id: uploadId,
                item_id: targetAgendaId,
              },
            },
            abortCtrl.signal,
          );
          if (!linkedRes.ok) {
            throw new Error(linkedRes.message || "Failed to link private staged upload to draft.");
          }
        }

        // Authoritative readback confirming staged attachment is pinned in draft (never touches Library!)
        const readback = await fetchAuthoritativeAgendaTree(activeRoot.id);
        const freshMeta = readAgendaStudioMetadata(readback.root);
        const pinnedInDraft = (freshMeta.staged_attachments ?? []).some(
          (att) =>
            (att.upload_id === uploadId || att.link_id === completed.data.link_id) &&
            att.agenda_id === targetAgendaId &&
            att.origin === "staged",
        );
        await Promise.all([registry.refresh?.(), linkReg.refresh?.()]);
        if (!pinnedInDraft) {
          throw new Error(msgCopy.privateUploadNoPinConfirmed);
        }

        setUploadProgressPct(100);
        toast.success(msgCopy.privateUploadSuccess);
        return { ok: true, uploadId };
      } catch (error) {
        if (abortCtrl.signal.aborted) {
          toast.info(msgCopy.privateUploadCancelled);
          return { ok: false, cancelled: true, error: msgCopy.privateUploadCancelled };
        }
        const msg = error instanceof Error ? error.message : "Failed to upload staged document.";
        toast.error(msg);
        return { ok: false, error: msg };
      } finally {
        uploadAbortRef.current = null;
        setUploadProgressPct(null);
        docInFlight.current = false;
        setDocBusy(false);
      }
    },
    [
      activeRoot,
      backendCapabilities.privateUploadStagingAvailable,
      fetchAuthoritativeAgendaTree,
      linkReg,
      msgCopy.privateUploadCancelled,
      msgCopy.privateUploadNoPinConfirmed,
      msgCopy.privateUploadSuccess,
      msgCopy.privateUploadUnavailable,
      msgCopy.saveConflictOrStale,
      persistedStudioMeta.business_version,
      registry,
      studioRpcClient,
    ],
  );

  const handleUnlinkStagedAttachment = useCallback(
    async (itemId: string, linkId: string, uploadId: string): Promise<boolean> => {
      if (!activeRoot || docInFlight.current) return false;
      const path = agendaBuilderPath(itemId, registry.items);
      if (!path || !agendaBuilderCanEdit(path)) {
        toast.error("Reopen this agenda before modifying attachments.");
        return false;
      }
      if (!backendCapabilities.privateUploadStagingAvailable) {
        toast.error(msgCopy.privateUploadUnavailable);
        return false;
      }
      const expectedRevision = toRevisionDecimalString(registry.getRevision?.(activeRoot.id));
      if (!expectedRevision) {
        toast.error(msgCopy.saveConflictOrStale);
        return false;
      }
      docInFlight.current = true;
      setDocBusy(true);
      try {
        const res = await studioRpcClient.invoke<{ unlinked?: boolean }>("attachment_unlink", {
          request_id: createStudioRequestId(),
          root_id: activeRoot.id,
          version_no: persistedStudioMeta.business_version,
          expected_revision: expectedRevision,
          args: { item_id: itemId, link_id: linkId, upload_id: uploadId },
        });
        if (!res.ok) {
          throw new Error(res.message || "Could not remove private staged attachment.");
        }
        await registry.refresh?.();
        toast.success(msgCopy.stagedUnlinked);
        return true;
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Could not remove private staged attachment.");
        return false;
      } finally {
        docInFlight.current = false;
        setDocBusy(false);
      }
    },
    [
      activeRoot,
      backendCapabilities.privateUploadStagingAvailable,
      msgCopy.privateUploadUnavailable,
      msgCopy.saveConflictOrStale,
      msgCopy.stagedUnlinked,
      persistedStudioMeta.business_version,
      registry,
      studioRpcClient,
    ],
  );

  const handlePreviewStagedAttachment = useCallback(
    async (uploadId: string, fileName: string): Promise<{ ok: boolean; downloadUrl?: string; error?: string }> => {
      if (!activeRoot) return { ok: false, error: "No active agenda selected." };
      if (!backendCapabilities.privateUploadStagingAvailable) {
        toast.error(msgCopy.privateUploadUnavailable);
        return { ok: false, error: msgCopy.privateUploadUnavailable };
      }
      try {
        const res = await studioRpcClient.invoke<{
          download_url?: string;
          expires_at?: string;
        }>("attachment_read", {
          request_id: createStudioRequestId(),
          root_id: activeRoot.id,
          version_no: persistedStudioMeta.business_version,
          expected_revision: null,
          args: { upload_id: uploadId },
        });
        if (!res.ok) {
          throw new Error(res.message || `Could not open private attachment "${fileName}".`);
        }
        const downloadUrl = res.data.download_url ?? "";
        if (!validateSignedTransferUrl(downloadUrl)) {
          throw new Error("Signed download URL is missing or insecure (HTTPS required).");
        }
        return { ok: true, downloadUrl };
      } catch (error) {
        const msg = error instanceof Error ? error.message : "Could not open private attachment.";
        toast.error(msg);
        return { ok: false, error: msg };
      }
    },
    [
      activeRoot,
      backendCapabilities.privateUploadStagingAvailable,
      msgCopy.privateUploadUnavailable,
      persistedStudioMeta.business_version,
      studioRpcClient,
    ],
  );

  const linkDocWithAck = async (
    docId: string,
    targetAgendaId: string,
    reportError = true,
    explicitVersionId?: string,
  ): Promise<boolean> => {
    if (docInFlight.current) return false;
    const path = agendaBuilderPath(targetAgendaId, registry.items);
    if (!path || !agendaBuilderCanEdit(path)) {
      if (reportError) toast.error("Reopen this agenda before modifying attachments.");
      return false;
    }

    docInFlight.current = true;
    setDocBusy(true);
    try {
      const [docs, versions] = await Promise.all([
        convayAuth.registry<BoardDocument>("bms.documents", "list"),
        convayAuth.registry<DocumentVersion>("bms.docversions", "list"),
      ]);
      const docsList = docs.records.map((r) => r.payload);
      const versList = versions.records.map((r) => r.payload);

      // R2-04: Reject missing/archived docs and require valid explicit or latest finalized version pin (NO unpinned fallback!)
      const docRecord = docsList.find((d) => d.id === docId || d.doc_id === docId);
      if (!docRecord || docRecord.approval_status === "Archived") {
        throw new Error(msgCopy.libraryPinRequired);
      }

      let resolvedVersionId: string | undefined;
      if (explicitVersionId) {
        const pinnedExplicit = resolvePinnedAgendaPreview(docRecord, explicitVersionId, versList);
        if (!pinnedExplicit) {
          throw new Error(msgCopy.libraryPinRequired);
        }
        resolvedVersionId = pinnedExplicit.version_id;
      } else {
        const pin = resolveAgendaAttachmentVersion(docId, docsList, versList);
        resolvedVersionId = pin.versionId;
      }

      if (!resolvedVersionId) {
        throw new Error(msgCopy.libraryPinRequired);
      }

      const content =
        docRecord.content_type === "editor"
          ? await documentContentStore.getEditorContent(docRecord.id, resolvedVersionId)
          : await documentContentStore.getOriginalFile(docRecord.id, resolvedVersionId);
      if (content === null) {
        throw new Error(msgCopy.libraryPinRequired);
      }

      // R2-04: Dedupe strictly by exact (agenda_id, document_id, document_version_id) tuple
      // (allows same document on different agenda items OR a different version pin on the same item)
      if (
        linkReg.items.some(
          (l) =>
            l.agenda_id === targetAgendaId &&
            l.document_id === docId &&
            (l.document_version_id ?? "") === resolvedVersionId,
        )
      ) {
        if (reportError) toast.info(msgCopy.libraryDuplicatePin);
        return true;
      }

      const existing = linkReg.items.filter((l) => l.agenda_id === targetAgendaId);
      const lid = generateId("ADL", linkReg.items.map((l) => l.id));
      const saved = await linkReg.add({
        id: lid,
        agenda_id: targetAgendaId,
        document_id: docId,
        document_version_id: resolvedVersionId,
        linked_at: new Date().toISOString(),
        linked_by: currentUser.name,
        is_primary: existing.length === 0,
        display_order: existing.length + 1,
      } as AgendaDocumentLink);
      if (saved !== true) throw new Error("Document link was not saved in SQL.");
      invalidateTemplateConfirmationLocally(activeRoot?.id, activeStudioMeta.business_version);
      await Promise.all([linkReg.refresh?.(), docReg.refresh?.(), versionReg.refresh?.()]);
      toast.success(msgCopy.libraryAttached);
      return true;
    } catch (error) {
      if (reportError) toast.error(error instanceof Error ? error.message : "Failed to attach document.");
      await Promise.resolve(linkReg.refresh?.()).catch(() => undefined);
      return false;
    } finally {
      docInFlight.current = false;
      setDocBusy(false);
    }
  };

  const unlinkDocWithAck = async (targetAgendaId: string, docId: string) => {
    if (docInFlight.current) return;
    const link = linkReg.items.find((l) => l.agenda_id === targetAgendaId && l.document_id === docId);
    if (!link) return;
    docInFlight.current = true;
    setDocBusy(true);
    try {
      const ok = await linkReg.remove(link.id);
      if (ok !== true) throw new Error("Document was not unlinked in SQL.");
      invalidateTemplateConfirmationLocally(activeRoot?.id, activeStudioMeta.business_version);
      await linkReg.refresh?.();
      toast.success(msgCopy.libraryUnlinked);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not unlink document.");
    } finally {
      docInFlight.current = false;
      setDocBusy(false);
    }
  };

  const requestUnlinkDoc = (targetAgendaId: string, docId: string) => {
    const path = agendaBuilderPath(targetAgendaId, registry.items);
    if (!path || !agendaBuilderCanEdit(path)) {
      toast.error("Reopen this agenda before modifying attachments.");
      return;
    }
    const doc = docReg.items.find((d) => d.id === docId || d.doc_id === docId);
    setUnlinkConfirmTarget({
      itemId: targetAgendaId,
      docId,
      docName: doc?.doc_name ?? doc?.file_name ?? docId,
    });
  };

  const executeUnlinkConfirmed = async () => {
    const target = unlinkConfirmTarget;
    if (!target) return;
    setUnlinkConfirmTarget(null);
    await unlinkDocWithAck(target.itemId, target.docId);
  };

  const handleToggleDocLink = (itemId: string, docId: string, explicitVersionId?: string) => {
    const existing = linkReg.items.find(
      (l) =>
        l.agenda_id === itemId &&
        l.document_id === docId &&
        (!explicitVersionId || l.document_version_id === explicitVersionId),
    );
    if (existing) {
      requestUnlinkDoc(itemId, docId);
    } else {
      void linkDocWithAck(docId, itemId, true, explicitVersionId);
    }
  };

  const handlePreviewDoc = (docId: string, explicitVersionId?: string) => {
    const doc = docReg.items.find((d) => d.id === docId || d.doc_id === docId);
    if (!doc) {
      toast.error("Document metadata is unavailable.");
      return;
    }
    if (explicitVersionId) {
      const pinned = resolvePinnedAgendaPreview(doc, explicitVersionId, versionReg.items);
      if (!pinned) {
        // R2-04: Fail closed when pinned version is missing/revoked — NEVER substitute latest version!
        toast.error(msgCopy.libraryVersionMissingForPreview);
        return;
      }
      setPreviewTarget({ docId: doc.id, versionId: pinned.version_id });
      return;
    }
    setPreviewTarget({ docId: doc.id });
  };

  // ── Template Selection (R2-05: Local visual pick ONLY — server confirms via C06) ──

  const handleSelectTemplate = async (templateKey: AgendaTemplateKey) => {
    if (!activeRoot || saving || writeInFlight.current) return;
    setSelectedTemplateKey(templateKey);
    setActionError(null);
  };

  // ── Send & Conditional Self-Approval ────────────────────────────────────────

  const handleSaveDraftFromSend = async () => {
    if (!activeRoot || saving || writeInFlight.current) return;
    const nextMeta = createDefaultStudioMetadata({
      ...activeStudioMeta,
      template_confirmed: activeStudioMeta.template_confirmed,
      template_confirmed_sha256: activeStudioMeta.template_confirmed_sha256,
      subject: sendSubject.trim() || buildDefaultAgendaSubject(activeRoot.agenda_title || ""),
      message: sendMessage,
    });
    const ok = await handleSaveItemFields(activeRoot.id, { agenda_studio: nextMeta });
    if (ok) {
      setSendCoverDirty(false);
      toast.success(msgCopy.draftSavedRemainsDraft);
    }
  };

  const prepareSubmissionBatch = (now: string) => {
    if (!activeRoot) throw new Error("Agenda record not found.");
    if (
      activeStudioMeta.snapshots.some(
        (s) => s.version_number === activeStudioMeta.business_version,
      )
    ) {
      throw new Error(
        `Frozen snapshot v${activeStudioMeta.business_version} already exists. Create a new version before submitting.`,
      );
    }
    const meta = createDefaultStudioMetadata({
      ...activeStudioMeta,
      template_confirmed: true,
      subject: sendSubject.trim() || activeRoot.agenda_title || "",
      message: sendMessage,
      round_version: activeStudioMeta.business_version,
      round_decisions: activeStudioMeta.recipients_to.map((r) => ({
        user_id: r.user_id,
        name: r.name,
        email: r.email,
        role: r.role ?? r.designation,
        round_version: activeStudioMeta.business_version,
        decision: "pending",
      })),
    });

    const submitEvent: AgendaTimelineEvent = {
      id: `TL-SUB-${meta.business_version}-${Date.now()}`,
      version_number: meta.business_version,
      actor_id: currentUser.id,
      actor_name: currentUser.name,
      actor_role: currentUser.designation,
      actor_capacity: "maker",
      action: "submitted",
      status_from: activeRoot.approval_status || "Draft",
      status_to: "Pending Approval",
      note: meta.message.trim() || `Submitted v${meta.business_version} for unanimous approval`,
      progress_label: `0/${meta.recipients_to.length}`,
      server_time: now,
    };

    const submittedMeta: AgendaStudioMetadata = {
      ...meta,
      timeline: [...meta.timeline, submitEvent],
    };

    const frozenSnap = buildFrozenAgendaSnapshot({
      parent: activeRoot,
      allAgendas: registry.items,
      docLinks: linkReg.items,
      studio: submittedMeta,
      actorName: currentUser.name,
      at: now,
      status: "Pending Approval",
    });

    const fullSubmittedMeta: AgendaStudioMetadata = {
      ...submittedMeta,
      snapshots: [...submittedMeta.snapshots, frozenSnap],
    };

    const activeKids = activeDescendants.filter((d) => d.approval_status !== "Archived");
    const submitOps = [
      ...activeKids.map((child) => ({
        entity_key: "bms.agenda" as const,
        action: "update" as const,
        record_id: child.id,
        expected_revision: requireAgendaRevision(child.id),
        payload: {
          approval_status: "Pending Approval",
          meeting_readiness: "In Review",
          submission_date: child.submission_date || now.slice(0, 10),
          approval_history: [
            ...(child.approval_history ?? []),
            {
              status: "Pending Approval",
              prev_status: child.approval_status ?? "Draft",
              action: "submit",
              by: currentUser.name,
              actor_role: currentUser.designation,
              at: now,
              note: submitEvent.note ?? "",
              reason: "",
            },
          ],
          updated_at: now,
        },
      })),
      {
        entity_key: "bms.agenda" as const,
        action: "update" as const,
        record_id: activeRoot.id,
        expected_revision: requireAgendaRevision(activeRoot.id),
        payload: {
          approval_status: "Pending Approval",
          meeting_readiness: "In Review",
          submission_date: activeRoot.submission_date || now.slice(0, 10),
          agenda_studio: fullSubmittedMeta,
          approval_history: [
            ...(activeRoot.approval_history ?? []),
            {
              status: "Pending Approval",
              prev_status: activeRoot.approval_status ?? "Draft",
              action: "submit",
              by: currentUser.name,
              actor_role: currentUser.designation,
              at: now,
              note: submitEvent.note ?? "",
              reason: "",
            },
          ],
          updated_at: now,
        },
      },
    ];

    return { fullSubmittedMeta, submitOps, activeKids };
  };

  const handleSendForApproval = async () => {
    if (!activeRoot || saving || writeInFlight.current) return;
    // R2-06: Phase 1 handler guard — fail closed for Studio-managed trees until C07 RPC is active!
    if (isStudioManagedAgendaTree(activeRoot, registry.items) && !backendCapabilities.c07SubmitAvailable) {
      const msg = msgCopy.phase1SubmitGuardedC07;
      setActionError(msg);
      toast.error(msg);
      return;
    }
    const readiness = validateFinalSendReadiness({
      root: activeRoot,
      allAgendas: registry.items,
      docLinks: linkReg.items,
      documents: docReg.items,
      versions: versionReg.items,
      activeUsers,
      access,
      currentUserId: currentUser.id,
      subject: sendSubject || activeStudioMeta.subject || activeRoot.agenda_title || "",
      composerManager,
      studioOverride: activeStudioMeta,
    });
    if (!readiness.ready) {
      const msg = readiness.blockingReasons.join(" ");
      setActionError(msg);
      toast.error(readiness.blockingReasons[0] ?? "Resolve blocking issues before sending.");
      return;
    }

    writeInFlight.current = true;
    setSaving(true);
    setActionError(null);
    try {
      const now = new Date().toISOString();
      const { submitOps } = prepareSubmissionBatch(now);
      await convayAuth.applyAgendaBatch(submitOps);
      await registry.refresh?.();
      setPartialSelfApprovalRecovery(null);
      toast.success(`Sent v${activeStudioMeta.business_version} for approval.`);
      setStage("review");
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Failed to submit agenda.";
      setActionError(msg);
      toast.error(msg);
      await registry.refresh?.().catch(() => undefined);
    } finally {
      writeInFlight.current = false;
      setSaving(false);
    }
  };

  const executeSelfApprovalStep2 = async (
    submittedRoot: AgendaSubmission,
    submittedMeta: AgendaStudioMetadata,
    activeKids: AgendaSubmission[],
    nowSubmit: string,
    mode: "sole" | "partial",
    revs: Map<string, number>,
  ) => {
    const nowApprove = new Date().toISOString();
    const { nextStatus, nextStudio } = applyParallelApprovalDecision({
      studio: submittedMeta,
      currentStatus: "Pending Approval",
      actor: { id: currentUser.id, name: currentUser.name, role: currentUser.designation },
      decision: "approved",
      note: mode === "sole" ? "Self-approved as sole To approver" : "Approved my part upon send",
      at: nowApprove,
      capacity: "admin_self_approval",
    });

    const isFinalApproved = nextStatus === "Approved";

    if (isFinalApproved && access.is_super_admin && !submittedRoot.is_temporary) {
      await convayAuth.applyAgendaBatch([
        ...activeKids.map((child) => ({
          entity_key: "bms.agenda" as const,
          action: "update" as const,
          record_id: child.id,
          expected_revision: revs.get(child.id) ?? requireAgendaRevision(child.id) + 1,
          payload: {
            approval_status: "Approved",
            meeting_readiness: "Meeting Ready",
            approval_history: [
              ...(child.approval_history ?? []),
              {
                status: "Pending Approval",
                prev_status: child.approval_status ?? "Draft",
                action: "submit",
                by: currentUser.name,
                actor_role: currentUser.designation,
                at: nowSubmit,
                note: "",
                reason: "",
              },
              {
                status: "Approved",
                prev_status: "Pending Approval",
                action: "approve",
                by: currentUser.name,
                actor_role: currentUser.designation,
                at: nowApprove,
                note: "Self-approved as sole approver",
                reason: "",
              },
            ],
            updated_at: nowApprove,
          },
        })),
        {
          entity_key: "bms.agenda" as const,
          action: "update" as const,
          record_id: submittedRoot.id,
          expected_revision: revs.get(submittedRoot.id) ?? requireAgendaRevision(submittedRoot.id) + 1,
          payload: {
            approval_status: "Approved",
            meeting_readiness: "Meeting Ready",
            agenda_studio: nextStudio,
            approval_history: [
              ...(submittedRoot.approval_history ?? []),
              {
                status: "Pending Approval",
                prev_status: submittedRoot.approval_status ?? "Draft",
                action: "submit",
                by: currentUser.name,
                actor_role: currentUser.designation,
                at: nowSubmit,
                note: "",
                reason: "",
              },
              {
                status: "Approved",
                prev_status: "Pending Approval",
                action: "approve",
                by: currentUser.name,
                actor_role: currentUser.designation,
                at: nowApprove,
                note: "Self-approved as sole approver",
                reason: "",
              },
            ],
            updated_at: nowApprove,
          },
        },
      ]);
      void finalizeOwnSuperAdminContent;
    } else {
      await convayAuth.applyAgendaBatch([
        ...(isFinalApproved
          ? activeKids.map((child) => ({
              entity_key: "bms.agenda" as const,
              action: "update" as const,
              record_id: child.id,
              expected_revision: revs.get(child.id) ?? requireAgendaRevision(child.id) + 1,
              payload: {
                approval_status: "Approved",
                meeting_readiness: "Meeting Ready",
                approval_history: [
                  ...(child.approval_history ?? []),
                  {
                    status: "Approved",
                    prev_status: "Pending Approval",
                    action: "approve",
                    by: currentUser.name,
                    actor_role: currentUser.designation,
                    at: nowApprove,
                    note: "Sole approver sign-off",
                    reason: "",
                  },
                ],
                updated_at: nowApprove,
              },
            }))
          : []),
        {
          entity_key: "bms.agenda" as const,
          action: "update" as const,
          record_id: submittedRoot.id,
          expected_revision: revs.get(submittedRoot.id) ?? requireAgendaRevision(submittedRoot.id) + 1,
          payload: {
            approval_status: nextStatus,
            meeting_readiness: isFinalApproved ? "Meeting Ready" : "In Review",
            agenda_studio: nextStudio,
            approval_history: [
              ...(submittedRoot.approval_history ?? []),
              {
                status: nextStatus,
                prev_status: "Pending Approval",
                action: "approve",
                by: currentUser.name,
                actor_role: currentUser.designation,
                at: nowApprove,
                note: mode === "sole" ? "Self-approved as sole To approver" : "Approved my part",
                reason: "",
              },
            ],
            updated_at: nowApprove,
          },
        },
      ]);
    }
  };

  const handleSendAndSelfApprove = async (mode: "sole" | "partial") => {
    if (!activeRoot || saving || writeInFlight.current) return;
    // R2-06: Phase 1 handler guard — fail closed for Studio-managed trees until C07 RPC is active!
    if (isStudioManagedAgendaTree(activeRoot, registry.items) && !backendCapabilities.c07SubmitAvailable) {
      const msg = msgCopy.phase1SubmitGuardedC07;
      setActionError(msg);
      toast.error(msg);
      return;
    }
    const readiness = validateFinalSendReadiness({
      root: activeRoot,
      allAgendas: registry.items,
      docLinks: linkReg.items,
      documents: docReg.items,
      versions: versionReg.items,
      activeUsers,
      access,
      currentUserId: currentUser.id,
      subject: sendSubject || activeStudioMeta.subject || activeRoot.agenda_title || "",
      composerManager,
      studioOverride: activeStudioMeta,
    });
    if (!readiness.ready) {
      const msg = readiness.blockingReasons.join(" ");
      setActionError(msg);
      toast.error(readiness.blockingReasons[0] ?? "Resolve blocking issues before sending.");
      return;
    }

    const verifiedMode = resolveAdminSelfApprovalMode(
      currentUser.id,
      access,
      activeStudioMeta.recipients_to,
    );
    if (verifiedMode !== mode) {
      toast.error("Self-approval requires both Maker + Checker permissions and explicit To selection.");
      return;
    }

    writeInFlight.current = true;
    setSaving(true);
    setActionError(null);
    let step1Succeeded = false;
    let submittedMetaForRecovery: AgendaStudioMetadata | null = null;
    try {
      const nowSubmit = new Date().toISOString();
      const { fullSubmittedMeta, submitOps, activeKids } = prepareSubmissionBatch(nowSubmit);
      submittedMetaForRecovery = fullSubmittedMeta;

      // Step 1: Transition atomically to Pending Approval with frozen snapshot
      await convayAuth.applyAgendaBatch(submitOps);
      step1Succeeded = true;

      // Step 2: Authoritatively approve own part (or whole agenda if sole approver)
      const freshRevs = await fetchFreshRevisionMap();
      await executeSelfApprovalStep2(
        activeRoot,
        fullSubmittedMeta,
        activeKids,
        nowSubmit,
        mode,
        freshRevs,
      );

      await registry.refresh?.();
      setPartialSelfApprovalRecovery(null);
      toast.success(
        mode === "sole"
          ? "Sent & approved your agenda cleanly."
          : "Sent & recorded your approval; awaiting remaining To approvers.",
      );
      setStage("review");
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Could not complete send & self-approval.";
      setActionError(msg);
      if (step1Succeeded) {
        if (submittedMetaForRecovery) {
          lastSubmittedMetaByRootRef.current.set(activeRoot.id, submittedMetaForRecovery);
        }
        setPartialSelfApprovalRecovery({
          rootId: activeRoot.id,
          mode,
          error:
            "Your agenda was submitted (Pending Approval), but recording your self-approval step failed. Retry recording your approval below without resubmitting.",
        });
        toast.error("Submitted to Pending Approval, but self-approval failed. Use Retry Recording My Approval.");
        await registry.refresh?.().catch(() => undefined);
        setStage("review");
      } else {
        toast.error(msg);
        await registry.refresh?.().catch(() => undefined);
      }
    } finally {
      writeInFlight.current = false;
      setSaving(false);
    }
  };

  const retryPartialSelfApproval = async () => {
    if (!partialSelfApprovalRecovery || !activeRoot || saving || writeInFlight.current) return;
    if (partialSelfApprovalRecovery.rootId !== activeRoot.id) return;
    if (isStudioManagedAgendaTree(activeRoot, registry.items) && !backendCapabilities.c08DecideAvailable) {
      const msg = msgCopy.phase1DecisionGuardedC08;
      setActionError(msg);
      toast.error(msg);
      return;
    }
    writeInFlight.current = true;
    setSaving(true);
    setActionError(null);
    try {
      const freshRevs = await fetchFreshRevisionMap();
      const activeKids = activeDescendants.filter((d) => d.approval_status !== "Archived");
      const metaForStep2 =
        activeStudioMeta.round_decisions.length > 0
          ? activeStudioMeta
          : (lastSubmittedMetaByRootRef.current.get(activeRoot.id) ?? activeStudioMeta);
      await executeSelfApprovalStep2(
        activeRoot,
        metaForStep2,
        activeKids,
        new Date().toISOString(),
        partialSelfApprovalRecovery.mode,
        freshRevs,
      );
      await registry.refresh?.();
      lastSubmittedMetaByRootRef.current.delete(activeRoot.id);
      setPartialSelfApprovalRecovery(null);
      toast.success("Self-approval recorded cleanly.");
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Retry failed. Please review and try again.";
      setActionError(msg);
      setPartialSelfApprovalRecovery((prev) => (prev ? { ...prev, error: msg } : null));
      toast.error(msg);
      await registry.refresh?.().catch(() => undefined);
    } finally {
      writeInFlight.current = false;
      setSaving(false);
    }
  };

  // ── Review Workspace Decisions, Comments & Versioning ───────────────────────

  const handleReviewDecision = async (
    decision: "approved" | "rejected" | "revision_requested",
    reason = "",
    note = "",
    impact = "",
  ): Promise<boolean> => {
    if (!activeRoot || saving || writeInFlight.current) return false;
    // R2-06: Phase 1 handler guard — fail closed for Studio-managed trees until C08 RPC is active!
    if (isStudioManagedAgendaTree(activeRoot, registry.items) && !backendCapabilities.c08DecideAvailable) {
      const msg = msgCopy.phase1DecisionGuardedC08;
      setActionError(msg);
      toast.error(msg);
      return false;
    }

    const actorScope = deriveActorScopeForAgenda(
      activeRoot,
      currentUser.id,
      currentUser.name,
      access,
      activeStudioMeta,
    );
    const allowed =
      decision === "approved"
        ? actorScope.canApproveRound
        : decision === "rejected"
          ? actorScope.canRejectRound
          : actorScope.canRequestRevisionRound;

    if (!allowed) {
      const msg = "You are not authorized to record this decision on the current approval round.";
      setActionError(msg);
      toast.error(msg);
      return false;
    }

    if (decision === "approved") {
      const ineligible = findIneligibleRoundApprovers(
        activeStudioMeta,
        activeUsers,
        access,
        activeRoot.confidentiality,
      );
      if (ineligible.length > 0) {
        const msg = `Cannot approve round: approver(s) ${ineligible.map((u) => u.name).join(", ")} are inactive or lack authority. Request a revision to update recipients.`;
        setActionError(msg);
        toast.error(msg);
        return false;
      }
    }

    writeInFlight.current = true;
    setSaving(true);
    setActionError(null);
    try {
      const at = new Date().toISOString();
      const combinedReason = reason.trim() + (impact.trim() ? ` | Impact: ${impact.trim()}` : "");
      const { nextStatus, nextStudio } = applyParallelApprovalDecision({
        studio: activeStudioMeta,
        currentStatus: activeRoot.approval_status || "Pending Approval",
        actor: { id: currentUser.id, name: currentUser.name, role: currentUser.designation },
        decision,
        reason: combinedReason,
        note,
        at,
      });

      const sqlAction =
        decision === "approved"
          ? "approve"
          : decision === "rejected"
            ? "reject"
            : "request_revision";
      const isFinalApproved = nextStatus === "Approved";
      const isTerminalClose = nextStatus === "Rejected" || nextStatus === "Revision Requested";
      const activeKids = activeDescendants.filter((d) => d.approval_status !== "Archived");

      const childOps =
        isFinalApproved || isTerminalClose
          ? activeKids.map((child) => ({
              entity_key: "bms.agenda" as const,
              action: "update" as const,
              record_id: child.id,
              expected_revision: requireAgendaRevision(child.id),
              payload: {
                approval_status: nextStatus,
                meeting_readiness: isFinalApproved ? "Meeting Ready" : "In Review",
                approval_history: [
                  ...(child.approval_history ?? []),
                  {
                    status: nextStatus,
                    prev_status: child.approval_status ?? "Pending Approval",
                    action: sqlAction,
                    by: currentUser.name,
                    actor_role: currentUser.designation,
                    at,
                    note: note.trim(),
                    reason: combinedReason,
                  },
                ],
                updated_at: at,
              },
            }))
          : [];

      await convayAuth.applyAgendaBatch([
        ...childOps,
        {
          entity_key: "bms.agenda" as const,
          action: "update" as const,
          record_id: activeRoot.id,
          expected_revision: requireAgendaRevision(activeRoot.id),
          payload: {
            approval_status: nextStatus,
            meeting_readiness: isFinalApproved ? "Meeting Ready" : "In Review",
            agenda_studio: nextStudio,
            approval_history: [
              ...(activeRoot.approval_history ?? []),
              {
                status: nextStatus,
                prev_status: activeRoot.approval_status ?? "Pending Approval",
                action: sqlAction,
                by: currentUser.name,
                actor_role: currentUser.designation,
                at,
                note: note.trim(),
                reason: combinedReason,
              },
            ],
            updated_at: at,
          },
        },
      ]);

      await registry.refresh?.();
      setPartialSelfApprovalRecovery(null);
      toast.success(`Decision recorded (${nextStatus}).`);
      return true;
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Failed to record decision.";
      setActionError(msg);
      toast.error(msg);
      await registry.refresh?.().catch(() => undefined);
      return false;
    } finally {
      writeInFlight.current = false;
      setSaving(false);
    }
  };

  const handlePostComment = async (input: {
    body: string;
    itemId?: string | null;
    itemTitle?: string | null;
    parentCommentId?: string | null;
  }): Promise<boolean> => {
    if (!activeRoot || saving || writeInFlight.current) return false;
    const actorScope = deriveActorScopeForAgenda(
      activeRoot,
      currentUser.id,
      currentUser.name,
      access,
      activeStudioMeta,
    );
    if (!actorScope.canComment) {
      toast.error("You do not have permission to comment on this agenda.");
      return false;
    }
    writeInFlight.current = true;
    setSaving(true);
    try {
      const now = new Date().toISOString();
      const inTo = activeStudioMeta.recipients_to.some((r) => r.user_id === currentUser.id);
      const inCc = activeStudioMeta.recipients_cc.some((r) => r.user_id === currentUser.id) && !inTo;
      const capacity = inTo ? "approver" : inCc ? "cc" : "maker";
      const nextMeta: AgendaStudioMetadata = {
        ...activeStudioMeta,
        comments: [
          ...activeStudioMeta.comments,
          {
            id: `CMT-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            round_version: activeStudioMeta.business_version,
            version_label: `v${activeStudioMeta.business_version}`,
            item_id: input.itemId ?? null,
            item_title: input.itemTitle ?? null,
            author_id: currentUser.id,
            author_name: currentUser.name,
            author_role: currentUser.designation,
            author_capacity: capacity,
            body: input.body,
            parent_comment_id: input.parentCommentId ?? null,
            created_at: now,
          },
        ],
      };

      await convayAuth.applyAgendaBatch([
        {
          entity_key: "bms.agenda",
          action: "update",
          record_id: activeRoot.id,
          expected_revision: requireAgendaRevision(activeRoot.id),
          payload: { agenda_studio: nextMeta, updated_at: now },
        },
      ]);
      await registry.refresh?.();
      toast.success("Comment posted.");
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to post comment.");
      return false;
    } finally {
      writeInFlight.current = false;
      setSaving(false);
    }
  };

  const handleCreateNewVersion = async () => {
    if (!activeRoot || saving || writeInFlight.current) return;
    const scope = deriveActorScopeForAgenda(
      activeRoot,
      currentUser.id,
      currentUser.name,
      access,
    );
    if (!scope.canCreateNewVersion) {
      toast.error("Only the authorized agenda maker can create a new draft version.");
      return;
    }
    const prevStatus = activeRoot.approval_status || "Draft";
    const targetDraftStatus =
      prevStatus === "Revision Requested" ? "Revision Requested" : "Reopened";

    if (targetDraftStatus === "Reopened" && !hasPermission("reopen") && !scope.isMaker) {
      toast.error("Reopening an approved or rejected agenda requires maker or approver authorization.");
      return;
    }

    writeInFlight.current = true;
    setSaving(true);
    try {
      const now = new Date().toISOString();
      const nextMeta = prepareNewDraftVersion(
        activeStudioMeta,
        { id: currentUser.id, name: currentUser.name, role: currentUser.designation },
        prevStatus,
        now,
      );
      const activeKids = activeDescendants.filter((d) => d.approval_status !== "Archived");

      await convayAuth.applyAgendaBatch([
        ...activeKids.map((child) => ({
          entity_key: "bms.agenda" as const,
          action: "update" as const,
          record_id: child.id,
          expected_revision: requireAgendaRevision(child.id),
          payload: {
            approval_status: targetDraftStatus,
            meeting_readiness: "In Review",
            approval_history: [
              ...(child.approval_history ?? []),
              {
                status: targetDraftStatus,
                prev_status: child.approval_status ?? prevStatus,
                action: "new_version_draft",
                by: currentUser.name,
                actor_role: currentUser.designation,
                at: now,
                note: `Opened v${nextMeta.business_version}`,
                reason: "",
              },
            ],
            updated_at: now,
          },
        })),
        {
          entity_key: "bms.agenda" as const,
          action: "update" as const,
          record_id: activeRoot.id,
          expected_revision: requireAgendaRevision(activeRoot.id),
          payload: {
            approval_status: targetDraftStatus,
            meeting_readiness: "In Review",
            agenda_studio: nextMeta,
            approval_history: [
              ...(activeRoot.approval_history ?? []),
              {
                status: targetDraftStatus,
                prev_status: prevStatus,
                action: "new_version_draft",
                by: currentUser.name,
                actor_role: currentUser.designation,
                at: now,
                note: `Started draft v${nextMeta.business_version}`,
                reason: "",
              },
            ],
            updated_at: now,
          },
        },
      ]);

      await registry.refresh?.();
      setSelectedTemplateKey(null);
      composerManager.clearAgendaDrafts(activeRoot.id);
      setDirtyComposer(false);
      setValidationFocus(null);
      setPartialSelfApprovalRecovery(null);
      setSelectedItemId(activeRoot.id);
      toast.success(`Draft v${nextMeta.business_version} ready in Builder.`);
      setStage("builder");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not create new draft version.");
      await registry.refresh?.().catch(() => undefined);
    } finally {
      writeInFlight.current = false;
      setSaving(false);
    }
  };

  const updateSendSubject = useCallback(
    (nextSubject: string) => {
      setSendSubject(nextSubject);
      setSendCoverDirty(true);
      if (activeRootId) {
        const key = getCoverDraftKey(activeRootId, activeStudioMeta.business_version);
        const existing = coverDraftsRef.current.get(key);
        coverDraftsRef.current.set(key, {
          subject: nextSubject,
          message: existing?.message ?? sendMessage,
        });
      }
    },
    [activeRootId, activeStudioMeta.business_version, getCoverDraftKey, sendMessage],
  );

  const updateSendMessage = useCallback(
    (nextMessage: string) => {
      setSendMessage(nextMessage);
      setSendCoverDirty(true);
      if (activeRootId) {
        const key = getCoverDraftKey(activeRootId, activeStudioMeta.business_version);
        const existing = coverDraftsRef.current.get(key);
        coverDraftsRef.current.set(key, {
          subject: existing?.subject ?? sendSubject,
          message: nextMessage,
        });
      }
    },
    [activeRootId, activeStudioMeta.business_version, getCoverDraftKey, sendSubject],
  );

  const updateSetupValues = useCallback((patch: Partial<AgendaSetupGovernanceValues>) => {
    setSetupDirty(true);
    setSetupValues((v) => ({ ...v, ...patch }));
  }, []);

  const updateSetupTo = useCallback((next: AgendaRecipient[]) => {
    setSetupDirty(true);
    setSetupTo(next);
  }, []);

  const updateSetupCc = useCallback((next: AgendaRecipient[]) => {
    setSetupDirty(true);
    setSetupCc(next);
  }, []);

  return {
    stage,
    setStage: setStageGuarded,
    goToTemplates,
    goToFinalPreviewFromTemplates,
    goToSendFromFinalPreview,
    goToSendFromTemplates,
    setupMode,
    activeRoot,
    activeDescendants,
    activeStudioMeta,
    effectiveStudioForSend,
    selectedItemId,
    setSelectedItemId,
    setupValues,
    setSetupValues: updateSetupValues,
    setupTo,
    setSetupTo: updateSetupTo,
    setupCc,
    setSetupCc: updateSetupCc,
    setupErrors,
    saving,
    docBusy,
    dirtyComposer,
    hasUnsavedBuilderChanges,
    setDirtyComposer,
    handleMetaDirtyChange,
    handleHeaderSaveDraft,
    saveStatusText,
    actionError,
    sendSubject,
    setSendSubject: updateSendSubject,
    sendMessage,
    setSendMessage: updateSendMessage,
    composerScope,
    composerManager,
    aiTransport,
    backendCapabilities,
    retryCapabilitiesProbe,
    searchScopedRecipients,
    studioRpcClient,
    uploaderOpen,
    setUploaderOpen,
    uploadTargetRef,
    uploadProgressPct,
    cancelActiveUpload,
    previewTarget,
    setPreviewTarget,
    removeConfirmItemId,
    setRemoveConfirmItemId,
    unlinkConfirmTarget,
    setUnlinkConfirmTarget,
    pendingNavigationConfirm,
    setPendingNavigationConfirm,
    validationFocus,
    setValidationFocus,
    partialSelfApprovalRecovery,
    confirmSaveAndContinueNavigation,
    confirmDiscardAndContinueNavigation,
    openCreateSetup,
    openEditSetup,
    openBuilder,
    openReviewWorkspace,
    returnToRegister,
    persistSetup,
    handleAddItem,
    handleRenameItem,
    handleDuplicateItem,
    handleMoveDrop,
    handleMoveDirection,
    handleMoveToParent,
    executeRemoveConfirmedItem,
    handleSaveItemFields,
    handleSaveDescription,
    handleUploadStagedDocument,
    handleUnlinkStagedAttachment,
    handlePreviewStagedAttachment,
    linkDocWithAck,
    requireAgendaDocumentLinkAck,
    unlinkDocWithAck,
    requestUnlinkDoc,
    executeUnlinkConfirmed,
    handleToggleDocLink,
    handlePreviewDoc,
    handleSelectTemplate,
    handleSaveDraftFromSend,
    handleSendForApproval,
    handleSendAndSelfApprove,
    retryPartialSelfApproval,
    handleReviewDecision,
    handlePostComment,
    handleCreateNewVersion,
  };
}
