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
  legacyAgendaAttachmentAllowed,
  resolveAgendaAttachmentVersion,
  resolvePinnedAgendaPreview,
} from "../agendaAttachmentVersions";
import { requireAgendaDocumentLinkAck } from "../agendaDocumentLinkConfirmation";
import { agendaDurationInput, agendaDurationPayload, validateAgendaDuration } from "../agendaSchedulingFields";
import { validatePreferredAgendaDate } from "../agendaDecisionContext";
import { collectAgendaRegisterDescendants } from "../../../pages/register-stock/agendaRegisterDescendants";
import { createAuthenticatedAgendaAiTransport, type AgendaAiTransport } from "./agendaAiAdapter";
import { ScopedComposerStateManager } from "./agendaComposerStore";
import { validateAndPlanHierarchyMove, type DropPlacement } from "./agendaHierarchyEngine";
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
  type AgendaStudioMetadata,
  type AgendaTemplateKey,
  type AgendaTimelineEvent,
} from "./agendaStudioTypes";
import {
  buildDefaultAgendaSubject,
  validateBuilderStage,
  validateFinalSendReadiness,
  validateSetupStage,
  validateTemplateStage,
} from "./agendaValidationAndReadiness";
import {
  computeCanonicalContentSha256,
  createAgendaStudioRpcClient,
  DEFAULT_FAIL_CLOSED_CAPABILITIES,
  validateAgendaStagedUploadFile,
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
  requireAgendaRevision,
  hasPermission,
  aiTransportOverride,
  studioRpcClientOverride,
}: UseAgendaStudioControllerArgs) {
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
  const [dirtyComposer, setDirtyComposer] = useState(false);
  const [dirtyMetaTick, setDirtyMetaTick] = useState(0);
  const [setupDirty, setSetupDirty] = useState(false);
  const [sendCoverDirty, setSendCoverDirty] = useState(false);
  const [saveStatusText, setSaveStatusText] = useState("Saved");
  const [actionError, setActionError] = useState<string | null>(null);
  const pendingCreateDraftIdRef = useRef<string | null>(null);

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
  const composerManager = useMemo(() => new ScopedComposerStateManager(), []);
  const coverDraftsRef = useRef<Map<string, { subject: string; message: string }>>(new Map());
  const confirmedTemplatesRef = useRef<Map<string, string>>(new Map());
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
    confirmedTemplatesRef.current.clear();
    lastSubmittedMetaByRootRef.current.clear();
    pendingCreateDraftIdRef.current = null;
    setPartialSelfApprovalRecovery(null);
    setPendingNavigationConfirm(null);
    setUnlinkConfirmTarget(null);
    setDirtyComposer(false);
    setSetupDirty(false);
    setSendCoverDirty(false);
    setDirtyMetaTick((n) => n + 1);
    setBackendCapabilities(DEFAULT_FAIL_CLOSED_CAPABILITIES);

    let cancelled = false;
    const scopeKey = `${currentUser.id}::${activeTenantId}`;
    void studioRpcClient.probeCapabilities(scopeKey).then((caps) => {
      if (!cancelled) setBackendCapabilities(caps);
    });
    return () => {
      cancelled = true;
    };
  }, [composerManager, currentUser.id, activeTenantId, studioRpcClient]);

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

  const activeStudioMeta = useMemo<AgendaStudioMetadata>(() => {
    const base = readAgendaStudioMetadata(activeRoot);
    if (activeRoot) {
      const key = getCoverDraftKey(activeRoot.id, base.business_version);
      const cachedHash = confirmedTemplatesRef.current.get(key);
      if (cachedHash) {
        return {
          ...base,
          template_confirmed: true,
          template_confirmed_sha256: base.template_confirmed_sha256 ?? cachedHash,
        };
      }
    }
    return base;
  }, [activeRoot, getCoverDraftKey, stage]);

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

  // Authoritative fresh readback helper (B05: fails closed on transport failure or missing active root)
  const fetchAuthoritativeAgendaTree = useCallback(
    async (rootId: string): Promise<{ items: AgendaSubmission[]; root: AgendaSubmission }> => {
      const res = await convayAuth.registry<AgendaSubmission>("bms.agenda", "list");
      if (!res || !Array.isArray(res.records)) {
        throw new Error("Could not verify the latest saved agenda from the server. Retry after refreshing.");
      }
      const items = res.records.map((r) => r.payload);
      const root = items.find((a) => a.id === rootId);
      if (!root) {
        throw new Error("Could not locate the latest saved agenda record on the server. Refresh and retry.");
      }
      return { items, root };
    },
    [],
  );

  const invalidateTemplateConfirmationLocally = useCallback(
    (rootId?: string | null, versionNumber?: number) => {
      const rid = rootId ?? activeRoot?.id;
      const ver = versionNumber ?? activeStudioMeta.business_version;
      if (rid) {
        confirmedTemplatesRef.current.delete(getCoverDraftKey(rid, ver));
      }
    },
    [activeRoot?.id, activeStudioMeta.business_version, getCoverDraftKey],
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
   * Unified B06 flush: saves all dirty item descriptions, pending metadata patches,
   * and Send cover edits in one atomic batch. Invalidates template confirmation when
   * draft content/metadata mutates. Never clears dirty buffers on failure.
   */
  const flushAllDirtyDrafts = useCallback(
    async (options?: { showSuccessToast?: boolean }): Promise<{
      ok: boolean;
      savedDescriptions: Map<string, string>;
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
        setSaveStatusText("Saved");
        return { ok: true, savedDescriptions };
      }

      writeInFlight.current = true;
      setSaving(true);
      setSaveStatusText("Saving…");
      try {
        const now = new Date().toISOString();
        const contentMutated = dirtyDescIds.length > 0 || dirtyMetaMap.size > 0;
        const ops = Array.from(targetItemIds).map((itemId) => {
          const payload: Record<string, unknown> = { updated_at: now };
          const metaPatch = dirtyMetaMap.get(itemId);
          if (metaPatch) {
            Object.assign(payload, metaPatch);
          }
          if (dirtyDescIds.includes(itemId)) {
            const draftHtml = composerManager.getDraft({
              agendaId: activeRoot.id,
              versionNumber: activeStudioMeta.business_version,
              itemId,
              mode: "write",
              userId: composerScope.userId,
              tenantId: composerScope.tenantId,
            });
            const cleanHtml = sanitizeAgendaHtml(draftHtml);
            savedDescriptions.set(itemId, cleanHtml);
            payload.description = cleanHtml;
          }
          if (itemId === activeRoot.id && (sendCoverDirty || (contentMutated && activeStudioMeta.template_confirmed))) {
            payload.agenda_studio = createDefaultStudioMetadata({
              ...activeStudioMeta,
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
                    template_confirmed_sha256: undefined,
                  }
                : {}),
            });
          }
          return {
            entity_key: "bms.agenda" as const,
            action: "update" as const,
            record_id: itemId,
            expected_revision: requireAgendaRevision(itemId),
            payload,
          };
        });

        // If a child item mutated while root was not in targetItemIds and template was confirmed, invalidate root template confirmation
        if (contentMutated && activeStudioMeta.template_confirmed && !targetItemIds.has(activeRoot.id)) {
          ops.push({
            entity_key: "bms.agenda" as const,
            action: "update" as const,
            record_id: activeRoot.id,
            expected_revision: requireAgendaRevision(activeRoot.id),
            payload: {
              agenda_studio: createDefaultStudioMetadata({
                ...activeStudioMeta,
                template_confirmed: false,
                template_confirmed_sha256: undefined,
              }),
              updated_at: now,
            },
          });
        }

        await convayAuth.applyAgendaBatch(ops);
        await registry.refresh?.();

        for (const [itemId, cleanHtml] of savedDescriptions.entries()) {
          composerManager.setDraft(
            {
              agendaId: activeRoot.id,
              versionNumber: activeStudioMeta.business_version,
              itemId,
              mode: "write",
              userId: composerScope.userId,
              tenantId: composerScope.tenantId,
            },
            cleanHtml,
          );
        }
        composerManager.discardAllPendingMetaPatches(
          activeRoot.id,
          activeStudioMeta.business_version,
          getActiveTreeIds(),
          composerScope,
        );
        if (contentMutated) {
          invalidateTemplateConfirmationLocally(activeRoot.id, activeStudioMeta.business_version);
        }
        setDirtyComposer(false);
        setSendCoverDirty(false);
        setDirtyMetaTick((n) => n + 1);
        setSaveStatusText("Saved");
        setActionError(null);
        if (options?.showSuccessToast) {
          toast.success("Draft saved.");
        }
        return { ok: true, savedDescriptions };
      } catch (error) {
        setSaveStatusText("Save failed");
        toast.error(error instanceof Error ? error.message : "Could not save unsaved edits.");
        return { ok: false, savedDescriptions: new Map() };
      } finally {
        writeInFlight.current = false;
        setSaving(false);
      }
    },
    [
      activeRoot,
      activeStudioMeta,
      composerManager,
      composerScope,
      getActiveDirtyIds,
      getActiveDirtyMetaPatches,
      getActiveTreeIds,
      invalidateTemplateConfirmationLocally,
      registry,
      requireAgendaRevision,
      saving,
      sendCoverDirty,
      sendMessage,
      sendSubject,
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
            title: "Unsaved Changes",
            message: `You have unsaved changes to this agenda's setup. Save them or discard them before you ${label}.`,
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
        title: "Unsaved Changes",
        message:
          dirtyUnion.length > 0
            ? `You have unsaved draft changes (${dirtyTitles}). Save your draft or discard unsaved changes before you ${label}.`
            : `You have unsaved cover note edits. Save your draft or discard unsaved changes before you ${label}.`,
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
      setPendingNavigationConfirm(null);
      await persistSetup("register");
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
      composerManager.discardAllWriteDrafts(
        activeRoot.id,
        activeStudioMeta.business_version,
        pending.dirtyIds,
        composerScope,
      );
      composerManager.discardAllPendingMetaPatches(
        activeRoot.id,
        activeStudioMeta.business_version,
        getActiveTreeIds(),
        composerScope,
      );
    }
    setDirtyComposer(false);
    setSendCoverDirty(false);
    setSetupDirty(false);
    setDirtyMetaTick((n) => n + 1);
    setSaveStatusText("Saved");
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
    setSaveStatusText("New draft");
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
      setSaveStatusText("Saved");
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

  // B05 / B06: "Save and proceed to next" — flushes all dirty edits first (NO discard-to-proceed shortcut!),
  // then performs authoritative fresh readback (fails closed on transport error), then validates Builder stage.
  const goToTemplates = useCallback(async (): Promise<void> => {
    if (!activeRoot) return;
    const flushRes = await flushAllDirtyDrafts({ showSuccessToast: false });
    if (!flushRes.ok) return;

    let currentItems: AgendaSubmission[];
    let freshRoot: AgendaSubmission;
    try {
      const authRes = await fetchAuthoritativeAgendaTree(activeRoot.id);
      currentItems = authRes.items;
      freshRoot = authRes.root;
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : "Could not verify the latest saved agenda from the server. Retry after refreshing.";
      setActionError(msg);
      toast.error(msg);
      return;
    }

    if (flushRes.savedDescriptions.size > 0) {
      currentItems = currentItems.map((item) =>
        flushRes.savedDescriptions.has(item.id)
          ? { ...item, description: flushRes.savedDescriptions.get(item.id)! }
          : item,
      );
      freshRoot = currentItems.find((a) => a.id === activeRoot.id) ?? freshRoot;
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
      docLinks: linkReg.items,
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
    flushAllDirtyDrafts,
    governanceBodies,
    linkReg.items,
    versionReg.items,
  ]);

  // B05: Templates -> Final Preview (authoritative fresh readback, content SHA-256 confirmation)
  const goToFinalPreviewFromTemplates = useCallback(async (): Promise<void> => {
    if (!activeRoot) return;
    let currentItems: AgendaSubmission[];
    let freshRoot: AgendaSubmission;
    try {
      const authRes = await fetchAuthoritativeAgendaTree(activeRoot.id);
      currentItems = authRes.items;
      freshRoot = authRes.root;
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : "Could not verify the latest saved agenda from the server. Retry after refreshing.";
      setActionError(msg);
      toast.error(msg);
      return;
    }

    const freshMeta = readAgendaStudioMetadata(freshRoot);
    const freshActiveChildren = collectAgendaRegisterDescendants(freshRoot.id, currentItems).filter(
      (d) => d.approval_status !== "Archived",
    );
    const contentSha256 = await computeCanonicalContentSha256({
      root: freshRoot,
      items: freshActiveChildren,
      studioMeta: {
        ...freshMeta,
        template_key: activeStudioMeta.template_key,
        template_revision: activeStudioMeta.template_revision,
      },
      docLinks: linkReg.items,
    });

    const confirmedStudio: AgendaStudioMetadata = {
      ...freshMeta,
      template_key: activeStudioMeta.template_key,
      template_revision: activeStudioMeta.template_revision,
      template_confirmed: true,
      template_confirmed_sha256: contentSha256,
    };
    const tplRes = validateTemplateStage(confirmedStudio, contentSha256);
    if (!tplRes.valid) {
      toast.error(tplRes.error ?? "Select a document template.");
      return;
    }

    const builderRes = validateBuilderStage({
      root: freshRoot,
      activeChildren: freshActiveChildren,
      composerManager,
      businessVersion: confirmedStudio.business_version,
      docLinks: linkReg.items,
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

    const coverKey = getCoverDraftKey(freshRoot.id, confirmedStudio.business_version);
    const alreadyConfirmedSameHash =
      freshMeta.template_confirmed &&
      freshMeta.template_confirmed_sha256 === contentSha256 &&
      freshMeta.template_key === confirmedStudio.template_key;
    if (!alreadyConfirmedSameHash) {
      const ok = await handleSaveItemFields(freshRoot.id, { agenda_studio: confirmedStudio });
      if (!ok) {
        confirmedTemplatesRef.current.delete(coverKey);
        return;
      }
    }

    confirmedTemplatesRef.current.set(coverKey, contentSha256);
    setValidationFocus(null);
    setActionError(null);
    setStage("final_preview");
  }, [
    activeRoot,
    activeStudioMeta,
    composerManager,
    composerScope,
    docReg.items,
    fetchAuthoritativeAgendaTree,
    getCoverDraftKey,
    governanceBodies,
    linkReg.items,
    versionReg.items,
  ]);

  // B05: Final Preview -> Send Prep (verifies confirmed template & populates default subject)
  const goToSendFromFinalPreview = useCallback(async (): Promise<void> => {
    if (!activeRoot) return;
    const activeChildren = activeDescendants.filter((d) => d.approval_status !== "Archived");
    const expectedSha = await computeCanonicalContentSha256({
      root: activeRoot,
      items: activeChildren,
      studioMeta: activeStudioMeta,
      docLinks: linkReg.items,
    });
    const tplRes = validateTemplateStage(activeStudioMeta, expectedSha);
    if (!tplRes.valid) {
      const msg = tplRes.error ?? "Confirm your template before continuing to Send.";
      setActionError(msg);
      toast.error(msg);
      return;
    }

    const coverKey = getCoverDraftKey(activeRoot.id, activeStudioMeta.business_version);
    const cachedCover = coverDraftsRef.current.get(coverKey);
    const nextSubj =
      cachedCover?.subject ??
      (activeStudioMeta.subject || buildDefaultAgendaSubject(activeRoot.agenda_title || ""));
    const nextMsg = cachedCover?.message ?? (activeStudioMeta.message || "");
    setSendSubject(nextSubj);
    setSendMessage(nextMsg);
    setSendCoverDirty(false);
    coverDraftsRef.current.set(coverKey, { subject: nextSubj, message: nextMsg });
    setValidationFocus(null);
    setActionError(null);
    setStage("send");
  }, [activeDescendants, activeRoot, activeStudioMeta, getCoverDraftKey, linkReg.items]);

  // Backwards-compatible alias pointing to the V2.0 Final Preview step
  const goToSendFromTemplates = goToFinalPreviewFromTemplates;

  // ── Setup Persistence ───────────────────────────────────────────────────────

  const persistSetup = async (nextStage: "builder" | "register"): Promise<void> => {
    if (saving || writeInFlight.current) return;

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
      return;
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
        toast.success(nextStage === "register" ? "Draft saved." : "Setup saved.");
        setStage(nextStage);
        return;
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
      setSaveStatusText("Saved");
      toast.success(nextStage === "register" ? "Draft saved." : "Agenda draft created.");
      setStage(nextStage);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to save agenda setup.");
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
      setSaveStatusText("Saved");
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
      setSaveStatusText("Saved");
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
      setSaveStatusText("Saved");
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
      setSaveStatusText("Saved");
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
      setSaveStatusText("Saved");
      setValidationFocus((prev) => (prev && prev.itemId === itemId ? null : prev));
      return true;
    } catch (error) {
      setSaveStatusText("Save failed");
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
      setSaveStatusText("Saved");
      setValidationFocus(null);
      toast.success("Description saved.");
    }
    return ok;
  };

  // ── Attachments (B04: Library link + C05 Private Staged Upload) ─────────────

  const handleUploadStagedDocument = useCallback(
    async (targetAgendaId: string, file: File): Promise<{ ok: boolean; error?: string }> => {
      if (!activeRoot) return { ok: false, error: "No active agenda selected." };
      if (!backendCapabilities.privateUploadStagingAvailable) {
        const msg =
          "Fresh upload from Agenda Studio requires the private staged upload service, which is not enabled in this environment yet. Use Choose from Document Library instead.";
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
      if (docInFlight.current) return { ok: false, error: "Another attachment operation is in progress." };

      docInFlight.current = true;
      setDocBusy(true);
      try {
        const mimeType = file.type || "application/octet-stream";
        const reserveReqId = `att-res-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const reserved = await studioRpcClient.invoke<{
          staged_attachment_id?: string;
          attachment_id?: string;
          storage_path?: string;
          storage_object_path?: string;
          upload_url?: string;
        }>("attachment_reserve", {
          request_id: reserveReqId,
          root_id: activeRoot.id,
          version_no: activeStudioMeta.business_version,
          args: {
            item_id: targetAgendaId,
            file_name: file.name,
            mime_type: mimeType,
            size_bytes: file.size,
          },
        });
        if (!reserved.ok) {
          throw new Error(reserved.message || "Failed to reserve private upload slot.");
        }
        const stagedId = reserved.data.staged_attachment_id ?? reserved.data.attachment_id;
        const storagePath = reserved.data.storage_path ?? reserved.data.storage_object_path ?? "";
        if (!stagedId) {
          throw new Error("Private upload staging did not return a staged attachment identifier.");
        }
        if (reserved.data.upload_url) {
          const uploadRes = await fetch(reserved.data.upload_url, {
            method: "PUT",
            headers: { "Content-Type": mimeType },
            body: file,
          });
          if (!uploadRes.ok) {
            throw new Error(`Private upload failed with HTTP ${uploadRes.status}.`);
          }
        }
        const completeReqId = `att-cmp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const completed = await studioRpcClient.invoke<{ staged_attachment_id?: string }>(
          "attachment_complete",
          {
            request_id: completeReqId,
            root_id: activeRoot.id,
            version_no: activeStudioMeta.business_version,
            args: {
              staged_attachment_id: stagedId,
              item_id: targetAgendaId,
              storage_path: storagePath,
            },
          },
        );
        if (!completed.ok) {
          throw new Error(completed.message || "Failed to finalize staged upload.");
        }
        invalidateTemplateConfirmationLocally(activeRoot.id, activeStudioMeta.business_version);
        await Promise.all([registry.refresh?.(), linkReg.refresh?.()]);
        toast.success("Document uploaded privately to draft.");
        return { ok: true };
      } catch (error) {
        const msg = error instanceof Error ? error.message : "Failed to upload staged document.";
        toast.error(msg);
        return { ok: false, error: msg };
      } finally {
        docInFlight.current = false;
        setDocBusy(false);
      }
    },
    [
      activeRoot,
      activeStudioMeta.business_version,
      backendCapabilities.privateUploadStagingAvailable,
      invalidateTemplateConfirmationLocally,
      linkReg,
      registry,
      studioRpcClient,
    ],
  );

  const linkDocWithAck = async (docId: string, targetAgendaId: string, reportError = true): Promise<boolean> => {
    if (linkReg.items.some((l) => l.agenda_id === targetAgendaId && l.document_id === docId)) {
      if (reportError) toast.info("This document is already attached to this agenda item.");
      return true;
    }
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
      const requirePin = !reportError;
      let versionId: string | undefined;
      let pin: ReturnType<typeof resolveAgendaAttachmentVersion<BoardDocument, DocumentVersion>> | undefined;
      try {
        pin = resolveAgendaAttachmentVersion(docId, docsList, versList);
      } catch (err) {
        if (requirePin || !legacyAgendaAttachmentAllowed(docId, docsList, versList)) throw err;
      }
      if (pin) {
        const content =
          pin.document.content_type === "editor"
            ? await documentContentStore.getEditorContent(pin.document.id, pin.versionId)
            : await documentContentStore.getOriginalFile(pin.document.id, pin.versionId);
        if (content !== null) versionId = pin.versionId;
        else if (requirePin || !legacyAgendaAttachmentAllowed(docId, docsList, versList)) {
          throw new Error("Save a finalized version of this document before attaching it.");
        }
      }

      // Reject duplicate (agenda_id, document_id, document_version_id) pins
      if (
        linkReg.items.some(
          (l) =>
            l.agenda_id === targetAgendaId &&
            l.document_id === docId &&
            (l.document_version_id ?? "") === (versionId ?? ""),
        )
      ) {
        if (reportError) toast.info("This document version is already pinned to this agenda item.");
        return true;
      }

      const existing = linkReg.items.filter((l) => l.agenda_id === targetAgendaId);
      const lid = generateId("ADL", linkReg.items.map((l) => l.id));
      const saved = await linkReg.add({
        id: lid,
        agenda_id: targetAgendaId,
        document_id: docId,
        ...(versionId ? { document_version_id: versionId } : {}),
        linked_at: new Date().toISOString(),
        linked_by: currentUser.name,
        is_primary: existing.length === 0,
        display_order: existing.length + 1,
      } as AgendaDocumentLink);
      if (saved !== true) throw new Error("Document link was not saved in SQL.");
      invalidateTemplateConfirmationLocally(activeRoot?.id, activeStudioMeta.business_version);
      await Promise.all([linkReg.refresh?.(), docReg.refresh?.(), versionReg.refresh?.()]);
      toast.success("Document attached.");
      return true;
    } catch (error) {
      if (reportError) toast.error(error instanceof Error ? error.message : "Failed to attach document.");
      await linkReg.refresh?.().catch(() => undefined);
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
      toast.success("Document unlinked.");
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

  const handleToggleDocLink = (itemId: string, docId: string) => {
    if (linkReg.items.some((l) => l.agenda_id === itemId && l.document_id === docId)) {
      requestUnlinkDoc(itemId, docId);
    } else {
      void linkDocWithAck(docId, itemId, true);
    }
  };

  const handlePreviewDoc = (docId: string, explicitVersionId?: string) => {
    const doc = docReg.items.find((d) => d.id === docId || d.doc_id === docId);
    if (!doc) {
      toast.error("Document metadata is unavailable.");
      return;
    }
    const pinned = explicitVersionId
      ? resolvePinnedAgendaPreview(doc, explicitVersionId, versionReg.items)
      : undefined;
    setPreviewTarget({ docId: doc.id, versionId: pinned?.version_id });
  };

  // ── Template Selection ──────────────────────────────────────────────────────

  const handleSelectTemplate = async (templateKey: AgendaTemplateKey) => {
    if (!activeRoot || saving || writeInFlight.current) return;
    const tpl = AGENDA_TEMPLATES.find((t) => t.key === templateKey) ?? AGENDA_TEMPLATES[0];
    const activeChildren = activeDescendants.filter((d) => d.approval_status !== "Archived");
    const contentSha256 = await computeCanonicalContentSha256({
      root: activeRoot,
      items: activeChildren,
      studioMeta: {
        ...activeStudioMeta,
        template_key: tpl.key,
        template_revision: tpl.revision,
      },
      docLinks: linkReg.items,
    });
    const nextMeta = createDefaultStudioMetadata({
      ...activeStudioMeta,
      template_key: tpl.key,
      template_revision: tpl.revision,
      template_confirmed: true,
      template_confirmed_sha256: contentSha256,
    });
    const coverKey = getCoverDraftKey(activeRoot.id, nextMeta.business_version);
    const ok = await handleSaveItemFields(activeRoot.id, { agenda_studio: nextMeta });
    if (ok) {
      confirmedTemplatesRef.current.set(coverKey, contentSha256);
    } else {
      confirmedTemplatesRef.current.delete(coverKey);
    }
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
      toast.success("Draft saved cleanly. Status remains Draft.");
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
      confirmedTemplatesRef.current.delete(
        getCoverDraftKey(activeRoot.id, activeStudioMeta.business_version),
      );
      confirmedTemplatesRef.current.delete(
        getCoverDraftKey(activeRoot.id, nextMeta.business_version),
      );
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
    studioRpcClient,
    uploaderOpen,
    setUploaderOpen,
    uploadTargetRef,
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
