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
import {
  areCanonicalHtmlEquivalent,
  normalizeComparableHtml,
  ScopedComposerStateManager,
} from "./agendaComposerStore";
import { validateAndPlanHierarchyMove, type DropPlacement } from "./agendaHierarchyEngine";
import { AGENDA_STUDIO_COPY, type AgendaUiLocale } from "./agendaLocalization";
import {
  applyParallelApprovalDecision,
  deriveActorScopeForAgenda,
  findIneligibleRoundApprovers,
  isEligibleApproverCandidate,
  isEligibleCcCandidate,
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
  canonicalizeJsonValue,
  compareRevisionDecimalStrings,
  computeCanonicalContentSha256,
  computeSha256Hex,
  createAgendaStudioRpcClient,
  createStudioRequestId,
  DEFAULT_FAIL_CLOSED_CAPABILITIES,
  isAuthoritativeDefinitiveNoncommit,
  readFileBytes,
  toRevisionDecimalString,
  uploadBytesToSignedUrl,
  validateAgendaStagedUploadFile,
  validateSignedTransferUrl,
  validateSignedTransferUrlExpiry,
  type AgendaStudioBackendCapabilities,
  type AgendaStudioRpcEnvelope,
  type AgendaStudioRpcOperation,
  type AgendaStudioRpcTransport,
} from "./agendaStudioApi";
import {
  buildOperationScopeKey,
  PendingOperationCoordinator,
} from "./agendaOperationCoordinator";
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
  requireAgendaRevision: (id: string) => number | string;
  requireAgendaRevisionDecimal?: (id: string) => string;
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
  requireAgendaRevisionDecimal,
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
  const setupCreateReqIdRef = useRef<string | null>(null);
  const stagedUploadRecoveryRef = useRef<
    Map<
      string,
      {
        reserveReqId: string;
        completeReqId: string;
        linkReqId: string;
        uploadId?: string;
        storagePath?: string;
        expiresAt?: string;
        uploadUrl?: string;
        reserved: boolean;
        reserveAttempted?: boolean;
        putDone: boolean;
        completed: boolean;
        linked: boolean;
        completeExpectedRev?: string;
        linkExpectedRev?: string;
        linkedFromComplete?: boolean;
        expectedLinkId?: string;
        initialRootRev?: string;
      }
    >
  >(new Map());

  // R2-05: Local gallery selection ONLY — never self-asserts server template_confirmed=true
  const [selectedTemplateKey, setSelectedTemplateKey] = useState<AgendaTemplateKey | null>(null);
  const selectedTemplateKeyRef = useRef<AgendaTemplateKey | null>(null);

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
    linkId?: string;
    versionId?: string;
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
  const actorEpochRef = useRef(0);
  const rootSwitchEpochRef = useRef(0);
  const previewTransitionInFlightRef = useRef(false);
  const operationCoordinatorRef = useRef(new PendingOperationCoordinator());
  const authoritativeDecimalRevisionsRef = useRef<Map<string, string>>(new Map());
  const lastObservedExternalRevisionsRef = useRef<Map<string, string>>(new Map());

  const explicitTenantId = useMemo(
    () =>
      (currentUser as { tenant_id?: string }).tenant_id ??
      (activeUsers.find((u) => u.id === currentUser.id) as { tenant_id?: string } | undefined)?.tenant_id ??
      access.company_admin_tenant_ids?.[0],
    [access.company_admin_tenant_ids, activeUsers, currentUser],
  );
  const activeTenantId = explicitTenantId ?? "default";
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
    actorEpochRef.current += 1;
    rootSwitchEpochRef.current += 1;
    composerManager.setSessionScope(currentUser.id, activeTenantId);
    operationCoordinatorRef.current.clearAll();
    authoritativeDecimalRevisionsRef.current.clear();
    lastObservedExternalRevisionsRef.current.clear();
    coverDraftsRef.current.clear();
    lastSubmittedMetaByRootRef.current.clear();
    pendingCreateDraftIdRef.current = null;
    setupCreateReqIdRef.current = null;
    stagedUploadRecoveryRef.current.clear();
    previewTransitionInFlightRef.current = false;
    setPartialSelfApprovalRecovery(null);
    setPendingNavigationConfirm(null);
    setUnlinkConfirmTarget(null);
    setDirtyComposer(false);
    setSetupDirty(false);
    setSendCoverDirty(false);
    selectedTemplateKeyRef.current = null;
    setSelectedTemplateKey(null);
    setDirtyMetaTick((n) => n + 1);
    setBackendCapabilities(DEFAULT_FAIL_CLOSED_CAPABILITIES);

    const startActorEpoch = actorEpochRef.current;
    const abortCtrl = new AbortController();
    let cancelled = false;
    void studioRpcClient
      .probeCapabilities(capabilityScopeKey, { signal: abortCtrl.signal })
      .then((caps) => {
        if (!cancelled && !abortCtrl.signal.aborted && actorEpochRef.current === startActorEpoch) {
          setBackendCapabilities(caps);
        }
      });
    return () => {
      cancelled = true;
      abortCtrl.abort();
    };
  }, [composerManager, currentUser.id, activeTenantId, capabilityScopeKey, studioRpcClient]);

  const retryCapabilitiesProbe = useCallback(async (): Promise<AgendaStudioBackendCapabilities> => {
    const startActorEpoch = actorEpochRef.current;
    const caps = await studioRpcClient.probeCapabilities(capabilityScopeKey, { forceRetry: true });
    if (actorEpochRef.current === startActorEpoch) {
      setBackendCapabilities(caps);
    }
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
    const nextKey = activeRoot ? persistedStudioMeta.template_key : null;
    selectedTemplateKeyRef.current = nextKey;
    setSelectedTemplateKey(nextKey);
  }, [activeRoot, persistedStudioMeta.template_key]);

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

  const readExternalDecimalRevision = useCallback(
    (id: string): string | null => {
      if (requireAgendaRevisionDecimal) {
        try {
          const dec = toRevisionDecimalString(requireAgendaRevisionDecimal(id));
          if (dec) return dec;
        } catch {
          return null;
        }
      }
      try {
        return toRevisionDecimalString(requireAgendaRevision(id));
      } catch {
        return null;
      }
    },
    [requireAgendaRevision, requireAgendaRevisionDecimal],
  );

  const recordAuthoritativeRevisions = useCallback(
    (revs: Map<string, string>) => {
      for (const [itemId, revDec] of revs.entries()) {
        authoritativeDecimalRevisionsRef.current.set(itemId, revDec);
        const extDec = readExternalDecimalRevision(itemId);
        if (extDec) {
          lastObservedExternalRevisionsRef.current.set(itemId, extDec);
        }
      }
    },
    [readExternalDecimalRevision],
  );

  const getDecimalRevision = useCallback(
    (id: string): string | null => {
      const extDec = readExternalDecimalRevision(id);
      if (extDec === null) {
        return null;
      }
      const authDec = authoritativeDecimalRevisionsRef.current.get(id);
      if (authDec) {
        const lastObservedExt = lastObservedExternalRevisionsRef.current.get(id);
        if (!lastObservedExt || extDec === lastObservedExt) {
          return authDec;
        }
      }
      return extDec;
    },
    [readExternalDecimalRevision],
  );

  const requireDecimalRevision = useCallback(
    (id: string): string => {
      const dec = getDecimalRevision(id);
      if (!dec) {
        throw new Error(msgCopy.saveConflictOrStale);
      }
      return dec;
    },
    [getDecimalRevision, msgCopy.saveConflictOrStale],
  );

  const requireLegacyNumericRevision = useCallback(
    (id: string): number => {
      const dec = requireDecimalRevision(id);
      const num = Number(dec);
      if (!Number.isSafeInteger(num) || num < 1) {
        throw new Error(msgCopy.saveConflictOrStale);
      }
      return num;
    },
    [msgCopy.saveConflictOrStale, requireDecimalRevision],
  );

  const assertRevisionAdvancedOrCorrelatedNoop = useCallback(
    (
      prevRev: string,
      serverRev: string | undefined,
      rpcAck?: { ok: true; status?: string | null; revision?: string | null } | null,
    ): void => {
      if (!serverRev || !toRevisionDecimalString(serverRev)) {
        throw new Error(msgCopy.saveConflictOrStale);
      }
      const cmp = compareRevisionDecimalStrings(serverRev, prevRev);
      if (cmp > 0) return;
      const isCorrelatedNoOp =
        cmp === 0 &&
        Boolean(rpcAck) &&
        (rpcAck?.status === "no_op" || rpcAck?.status === "unchanged") &&
        toRevisionDecimalString(rpcAck?.revision) === serverRev;
      if (!isCorrelatedNoOp) {
        throw new Error(msgCopy.saveConflictOrStale);
      }
    },
    [msgCopy.saveConflictOrStale],
  );

  const areValuesDeeplyCanonicalEqual = useCallback(
    (expected: unknown, actual: unknown, fieldName?: string): boolean => {
      if (fieldName === "description") {
        return areCanonicalHtmlEquivalent(String(expected ?? ""), String(actual ?? ""));
      }
      if (fieldName === "agenda_studio" && expected && typeof expected === "object") {
        const exp = createDefaultStudioMetadata(expected as Partial<AgendaStudioMetadata>);
        const act = createDefaultStudioMetadata(
          actual && typeof actual === "object" ? (actual as Partial<AgendaStudioMetadata>) : undefined,
        );
        const expTo = exp.recipients_to.map((r) => `${r.user_id}:${r.kind}`).join(",");
        const actTo = act.recipients_to.map((r) => `${r.user_id}:${r.kind}`).join(",");
        const expCc = exp.recipients_cc.map((r) => `${r.user_id}:${r.kind}`).join(",");
        const actCc = act.recipients_cc.map((r) => `${r.user_id}:${r.kind}`).join(",");
        return (
          exp.business_version === act.business_version &&
          (exp.approved_version ?? null) === (act.approved_version ?? null) &&
          exp.template_key === act.template_key &&
          exp.template_revision === act.template_revision &&
          Boolean(exp.template_confirmed) === Boolean(act.template_confirmed) &&
          (exp.template_confirmed_sha256 ?? null) === (act.template_confirmed_sha256 ?? null) &&
          (exp.template_confirmed_revision ?? null) === (act.template_confirmed_revision ?? null) &&
          (exp.subject ?? "").trim() === (act.subject ?? "").trim() &&
          (exp.message ?? "") === (act.message ?? "") &&
          expTo === actTo &&
          expCc === actCc &&
          JSON.stringify(canonicalizeJsonValue(exp.staged_attachments ?? [])) ===
            JSON.stringify(canonicalizeJsonValue(act.staged_attachments ?? []))
        );
      }
      if (typeof expected === "string" && typeof actual === "string") {
        return expected.trim() === actual.trim();
      }
      if (expected === undefined || expected === null) {
        return actual === undefined || actual === null || actual === "";
      }
      if (typeof expected === "object" || typeof actual === "object") {
        return (
          JSON.stringify(canonicalizeJsonValue(expected)) ===
          JSON.stringify(canonicalizeJsonValue(actual))
        );
      }
      return expected === actual;
    },
    [],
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

  // Authoritative fresh readback helper (R4-01 / R5-02: uses scoped draft_read when C01/C02 RPC active;
  // preserves lossless decimal-string revisions, requires every item revision, rejects missing/mismatched
  // tenant, duplicate record IDs, inconsistent record_id vs payload.id, invalid parent/path/order, and
  // enforces root membership for links).
  const fetchAuthoritativeAgendaTree = useCallback(
    async (
      rootId: string,
      options?: { expectedVersionNo?: number | null; deferRevisionRecord?: boolean },
    ): Promise<{
      items: AgendaSubmission[];
      root: AgendaSubmission;
      revisions: Map<string, string>;
      links?: AgendaDocumentLink[];
    }> => {
      if (backendCapabilities.transientError && !backendCapabilities.authoritativeWriteReadAvailable) {
        throw new Error(msgCopy.serverReadbackUnavailable);
      }

      if (backendCapabilities.authoritativeWriteReadAvailable) {
        const res = await studioRpcClient.invoke<{
          root?: AgendaSubmission | null;
          items?: AgendaSubmission[];
          records?: Array<{ record_id?: string; payload?: AgendaSubmission; revision?: string | number | bigint }>;
          revisions?: Record<string, string | number | bigint>;
          item_revisions?: Record<string, string | number | bigint>;
          links?: AgendaDocumentLink[];
          doc_links?: AgendaDocumentLink[];
        }>("draft_read", {
          request_id: createStudioRequestId(),
          root_id: rootId,
          version_no: options?.expectedVersionNo ?? null,
          expected_revision: null,
          args: {},
        });
        if (!res.ok) {
          throw new Error(res.message || msgCopy.serverReadbackUnavailable);
        }

        const revisions = new Map<string, string>();
        const byId = new Map<string, AgendaSubmission>();

        const resolveRowRevision = (
          row: AgendaSubmission,
          explicitRev?: string | number | bigint | null,
        ) => {
          const mapRev =
            (res.data.revisions ? res.data.revisions[row.id] : undefined) ??
            (res.data.item_revisions ? res.data.item_revisions[row.id] : undefined);
          const candidateRev =
            mapRev ??
            explicitRev ??
            (row as unknown as { revision?: string | number | bigint }).revision ??
            (row.id === rootId ? res.revision : undefined);
          if (candidateRev !== undefined && candidateRev !== null) {
            const dec = toRevisionDecimalString(candidateRev);
            if (!dec) {
              throw new Error(msgCopy.saveConflictOrStale);
            }
            const existingRev = revisions.get(row.id);
            if (existingRev && existingRev !== dec) {
              throw new Error(msgCopy.saveConflictOrStale);
            }
            revisions.set(row.id, dec);
          }
        };

        const ingestRow = (
          row: AgendaSubmission | null | undefined,
          explicitRev?: string | number | bigint | null,
        ) => {
          if (!row || typeof row.id !== "string" || !row.id.trim()) {
            throw new Error(msgCopy.serverReadbackUnavailable);
          }
          if (byId.has(row.id)) {
            throw new Error(msgCopy.serverReadbackUnavailable);
          }
          byId.set(row.id, row);
          resolveRowRevision(row, explicitRev);
        };

        if (res.data.root !== undefined) {
          if (!res.data.root || typeof res.data.root.id !== "string" || !res.data.root.id.trim()) {
            throw new Error(msgCopy.serverReadbackUnavailable);
          }
          ingestRow(res.data.root, res.revision);
        }

        if (Array.isArray(res.data.items)) {
          const seenInItems = new Set<string>();
          for (const row of res.data.items) {
            if (!row || typeof row.id !== "string" || !row.id.trim() || seenInItems.has(row.id)) {
              throw new Error(msgCopy.serverReadbackUnavailable);
            }
            seenInItems.add(row.id);
            if (res.data.root && row.id === res.data.root.id) {
              resolveRowRevision(row);
              continue;
            }
            ingestRow(row);
          }
        }

        if (Array.isArray(res.data.records)) {
          const seenInRecords = new Set<string>();
          for (const rec of res.data.records) {
            if (!rec || !rec.payload || typeof rec.payload.id !== "string" || !rec.payload.id.trim()) {
              throw new Error(msgCopy.serverReadbackUnavailable);
            }
            if (rec.record_id !== undefined && rec.record_id !== null && rec.record_id !== rec.payload.id) {
              throw new Error(msgCopy.serverReadbackUnavailable);
            }
            if (seenInRecords.has(rec.payload.id)) {
              throw new Error(msgCopy.serverReadbackUnavailable);
            }
            seenInRecords.add(rec.payload.id);
            if (byId.has(rec.payload.id)) {
              resolveRowRevision(rec.payload, rec.revision);
            } else {
              ingestRow(rec.payload, rec.revision);
            }
          }
        }

        const root = byId.get(rootId);
        if (!root || root.id !== rootId || Boolean(root.parent_agenda_id)) {
          throw new Error(msgCopy.serverReadbackUnavailable);
        }

        const hasTenantPropOnRoot = Object.prototype.hasOwnProperty.call(root, "tenant_id");
        const rootTenant = (root as { tenant_id?: string | null }).tenant_id;
        if (hasTenantPropOnRoot && (!rootTenant || typeof rootTenant !== "string" || rootTenant !== activeTenantId)) {
          throw new Error(msgCopy.serverReadbackUnavailable);
        }
        if (rootTenant && rootTenant !== activeTenantId) {
          throw new Error(msgCopy.serverReadbackUnavailable);
        }

        if (
          options?.expectedVersionNo !== undefined &&
          options?.expectedVersionNo !== null &&
          readAgendaStudioMetadata(root).business_version !== options.expectedVersionNo
        ) {
          throw new Error(msgCopy.saveConflictOrStale);
        }
        if (!revisions.has(rootId)) {
          const fallbackRootRev = toRevisionDecimalString(res.revision);
          if (!fallbackRootRev) {
            throw new Error(msgCopy.saveConflictOrStale);
          }
          revisions.set(rootId, fallbackRootRev);
        }

        const items = Array.from(byId.values());
        const activeOrdersByParent = new Map<string, Set<number>>();
        for (const item of items) {
          if (!revisions.has(item.id)) {
            throw new Error(msgCopy.saveConflictOrStale);
          }
          const hasItemTenantProp = Object.prototype.hasOwnProperty.call(item, "tenant_id");
          const itemTenant = (item as { tenant_id?: string | null }).tenant_id;
          if (hasItemTenantProp && (!itemTenant || typeof itemTenant !== "string" || itemTenant !== activeTenantId)) {
            throw new Error(msgCopy.serverReadbackUnavailable);
          }
          if (rootTenant && itemTenant !== rootTenant) {
            throw new Error(msgCopy.serverReadbackUnavailable);
          }
          if (itemTenant && itemTenant !== activeTenantId) {
            throw new Error(msgCopy.serverReadbackUnavailable);
          }

          if (item.id === rootId) continue;
          if (!item.parent_agenda_id || !byId.has(item.parent_agenda_id)) {
            throw new Error(msgCopy.serverReadbackUnavailable);
          }
          if (item.approval_status === "Archived" || item.archived_at) continue;
          const path = agendaBuilderPath(item.id, items);
          if (!path || path[0]?.id !== rootId || path.length > 3) {
            throw new Error(msgCopy.serverReadbackUnavailable);
          }
          if (item.agenda_level !== undefined && item.agenda_level !== path.length) {
            throw new Error(msgCopy.serverReadbackUnavailable);
          }
          if (item.display_order !== undefined) {
            if (!Number.isInteger(item.display_order) || item.display_order < 1) {
              throw new Error(msgCopy.serverReadbackUnavailable);
            }
            const parentOrders = activeOrdersByParent.get(item.parent_agenda_id) ?? new Set<number>();
            if (parentOrders.has(item.display_order)) {
              throw new Error(msgCopy.serverReadbackUnavailable);
            }
            parentOrders.add(item.display_order);
            activeOrdersByParent.set(item.parent_agenda_id, parentOrders);
          }
        }

        const rawLinks = res.data.links ?? res.data.doc_links;
        let parsedLinks: AgendaDocumentLink[] | undefined;
        if (rawLinks !== undefined && rawLinks !== null) {
          if (!Array.isArray(rawLinks)) {
            throw new Error(msgCopy.serverReadbackUnavailable);
          }
          const seenLinkIds = new Set<string>();
          for (const link of rawLinks) {
            if (
              !link ||
              typeof link.id !== "string" ||
              !link.id ||
              seenLinkIds.has(link.id) ||
              typeof link.agenda_id !== "string" ||
              !link.agenda_id ||
              !byId.has(link.agenda_id) ||
              typeof link.document_id !== "string" ||
              !link.document_id
            ) {
              throw new Error(msgCopy.serverReadbackUnavailable);
            }
            seenLinkIds.add(link.id);
          }
          parsedLinks = rawLinks;
        }

        if (!options?.deferRevisionRecord) {
          recordAuthoritativeRevisions(revisions);
        }
        return { items, root, revisions, links: parsedLinks };
      }

      const res = await convayAuth.registry<AgendaSubmission>("bms.agenda", "list");
      if (!res || !Array.isArray(res.records)) {
        throw new Error(msgCopy.serverReadbackUnavailable);
      }
      const items: AgendaSubmission[] = [];
      const revisions = new Map<string, string>();
      const seenIds = new Set<string>();
      for (const rec of res.records) {
        if (!rec?.payload || typeof rec.payload.id !== "string" || !rec.payload.id.trim()) {
          throw new Error(msgCopy.serverReadbackUnavailable);
        }
        if (rec.record_id !== undefined && rec.record_id !== null && rec.record_id !== rec.payload.id) {
          throw new Error(msgCopy.serverReadbackUnavailable);
        }
        const recId = rec.payload.id;
        if (seenIds.has(recId)) {
          throw new Error(msgCopy.serverReadbackUnavailable);
        }
        seenIds.add(recId);
        const row = rec.payload;
        items.push(row);
        const rawRev =
          (rec as unknown as { revision?: string | number | bigint }).revision ??
          (row as unknown as { revision?: string | number | bigint }).revision;
        if (rawRev !== undefined && rawRev !== null) {
          const dec = toRevisionDecimalString(rawRev);
          if (!dec) {
            throw new Error(msgCopy.saveConflictOrStale);
          }
          revisions.set(recId, dec);
        }
      }
      const root = items.find((a) => a.id === rootId);
      if (!root) {
        throw new Error(msgCopy.serverReadbackUnavailable);
      }
      const hasRootTenantProp = Object.prototype.hasOwnProperty.call(root, "tenant_id");
      const rootTenant = (root as { tenant_id?: string | null }).tenant_id;
      if (hasRootTenantProp && (!rootTenant || typeof rootTenant !== "string" || rootTenant !== activeTenantId)) {
        throw new Error(msgCopy.serverReadbackUnavailable);
      }
      if (rootTenant && rootTenant !== activeTenantId) {
        throw new Error(msgCopy.serverReadbackUnavailable);
      }
      if (
        options?.expectedVersionNo !== undefined &&
        options?.expectedVersionNo !== null &&
        readAgendaStudioMetadata(root).business_version !== options.expectedVersionNo
      ) {
        throw new Error(msgCopy.saveConflictOrStale);
      }
      for (const item of items) {
        if (item.id !== rootId && item.parent_agenda_id !== rootId) {
          const p = agendaBuilderPath(item.id, items);
          if (!p || p[0]?.id !== rootId) continue;
        }
        if (!revisions.has(item.id)) {
          throw new Error(msgCopy.saveConflictOrStale);
        }
        const hasItemTenantProp = Object.prototype.hasOwnProperty.call(item, "tenant_id");
        const itemTenant = (item as { tenant_id?: string | null }).tenant_id;
        if (hasItemTenantProp && (!itemTenant || typeof itemTenant !== "string" || itemTenant !== activeTenantId)) {
          throw new Error(msgCopy.serverReadbackUnavailable);
        }
        if (rootTenant && itemTenant !== rootTenant) {
          throw new Error(msgCopy.serverReadbackUnavailable);
        }
      }
      if (!options?.deferRevisionRecord) {
        recordAuthoritativeRevisions(revisions);
      }
      return { items, root, revisions };
    },
    [
      activeTenantId,
      backendCapabilities.authoritativeWriteReadAvailable,
      backendCapabilities.transientError,
      msgCopy.saveConflictOrStale,
      msgCopy.serverReadbackUnavailable,
      recordAuthoritativeRevisions,
      studioRpcClient,
    ],
  );

  const fetchAuthoritativeDocLinks = useCallback(
    async (
      rootId?: string | null,
      preloadedLinks?: AgendaDocumentLink[],
    ): Promise<AgendaDocumentLink[]> => {
      if (Array.isArray(preloadedLinks)) {
        return preloadedLinks;
      }
      if (backendCapabilities.authoritativeWriteReadAvailable && rootId) {
        const res = await studioRpcClient.invoke<{
          root?: AgendaSubmission | null;
          items?: AgendaSubmission[];
          links?: AgendaDocumentLink[];
          doc_links?: AgendaDocumentLink[];
        }>("draft_read", {
          request_id: createStudioRequestId(),
          root_id: rootId,
          expected_revision: null,
          args: {},
        });
        if (!res.ok) {
          throw new Error(res.message || msgCopy.serverReadbackUnavailable);
        }
        const rpcLinks = res.data.links ?? res.data.doc_links;
        if (!Array.isArray(rpcLinks)) {
          throw new Error(msgCopy.serverReadbackUnavailable);
        }
        const treeIds = new Set<string>([rootId]);
        if (res.data.root?.id) treeIds.add(res.data.root.id);
        if (Array.isArray(res.data.items)) {
          for (const it of res.data.items) {
            if (it?.id) treeIds.add(it.id);
          }
        }
        const hasExplicitTree = Array.isArray(res.data.items) && res.data.items.length > 0;
        const seen = new Set<string>();
        for (const link of rpcLinks) {
          if (
            !link ||
            typeof link.id !== "string" ||
            !link.id ||
            seen.has(link.id) ||
            typeof link.agenda_id !== "string" ||
            !link.agenda_id ||
            (hasExplicitTree && !treeIds.has(link.agenda_id)) ||
            typeof link.document_id !== "string" ||
            !link.document_id
          ) {
            throw new Error(msgCopy.serverReadbackUnavailable);
          }
          seen.add(link.id);
        }
        return rpcLinks;
      }

      const res = await convayAuth.registry<AgendaDocumentLink>("bms.agenda_doc_links", "list");
      if (!res || !Array.isArray(res.records)) {
        throw new Error(msgCopy.serverReadbackUnavailable);
      }
      const seen = new Set<string>();
      const payloads: AgendaDocumentLink[] = [];
      for (const r of res.records) {
        const p = r?.payload;
        if (
          !p ||
          typeof p.id !== "string" ||
          !p.id ||
          (r.record_id !== undefined && r.record_id !== null && r.record_id !== p.id) ||
          seen.has(p.id) ||
          typeof p.agenda_id !== "string" ||
          !p.agenda_id ||
          typeof p.document_id !== "string" ||
          !p.document_id
        ) {
          throw new Error(msgCopy.serverReadbackUnavailable);
        }
        seen.add(p.id);
        payloads.push(p);
      }
      return payloads;
    },
    [backendCapabilities.authoritativeWriteReadAvailable, msgCopy.serverReadbackUnavailable, studioRpcClient],
  );

  const fetchAuthoritativeLibraryCatalog = useCallback(
    async (
      rootId?: string | null,
    ): Promise<{ documents: BoardDocument[]; versions: DocumentVersion[]; fromC05Rpc: boolean }> => {
      if (backendCapabilities.privateUploadStagingAvailable) {
        const res = await studioRpcClient.invoke<{
          documents?: BoardDocument[];
          versions?: DocumentVersion[];
        }>("attachment_list_library", {
          request_id: createStudioRequestId(),
          root_id: rootId ?? activeRoot?.id ?? null,
          expected_revision: null,
          args: {},
        });
        if (!res.ok || !Array.isArray(res.data.documents) || !Array.isArray(res.data.versions)) {
          throw new Error((!res.ok ? res.message : "") || msgCopy.serverReadbackUnavailable);
        }
        return {
          documents: res.data.documents,
          versions: res.data.versions,
          fromC05Rpc: true,
        };
      }
      const [docs, versions] = await Promise.all([
        convayAuth.registry<BoardDocument>("bms.documents", "list"),
        convayAuth.registry<DocumentVersion>("bms.docversions", "list"),
      ]);
      if (!docs || !Array.isArray(docs.records) || !versions || !Array.isArray(versions.records)) {
        throw new Error(msgCopy.serverReadbackUnavailable);
      }
      return {
        documents: docs.records.map((r) => r?.payload).filter((d): d is BoardDocument => Boolean(d)),
        versions: versions.records.map((r) => r?.payload).filter((v): v is DocumentVersion => Boolean(v)),
        fromC05Rpc: false,
      };
    },
    [
      activeRoot?.id,
      backendCapabilities.privateUploadStagingAvailable,
      msgCopy.serverReadbackUnavailable,
      studioRpcClient,
    ],
  );

  const invokeCoordinatedRpc = useCallback(
    async <TData = Record<string, unknown>>(params: {
      operation: AgendaStudioRpcOperation;
      rootId: string | null;
      versionNo: number | null;
      targetId?: string;
      expectedRevision: string | null;
      logicalInput: unknown;
      buildArgs: (nowIso: string) => Record<string, unknown>;
      forceRetryRequestId?: string;
      lookupBeforeFirstDispatch?: boolean;
      signal?: AbortSignal;
    }) => {
      const scopeKey = buildOperationScopeKey({
        tenantId: activeTenantId,
        userId: currentUser.id,
        rootId: params.rootId,
        versionNo: params.versionNo,
        operation: params.operation,
        targetId: params.targetId,
      });

      const coordinator = operationCoordinatorRef.current;
      let prepared = coordinator.prepareOperation({
        scopeKey,
        operation: params.operation,
        rootId: params.rootId,
        versionNo: params.versionNo,
        targetId: params.targetId,
        expectedRevision: params.expectedRevision,
        logicalInput: params.logicalInput,
        buildPayload: params.buildArgs,
        forceRetryRequestId: params.forceRetryRequestId,
      });

      if (prepared.blockedByUnknownCommit) {
        if (prepared.blockedByInFlight) {
          throw new Error(msgCopy.savePendingUnknownReconcile);
        }
        if (prepared.blockedReason === "acknowledged_awaiting_verification") {
          // Prior operation on this root/version is acknowledged but unverified; block conflicting ops
          // without clearing or redispatching the prior operation.
          throw new Error(msgCopy.saveConflictOrStale);
        }
        const pending = prepared.existing;
        // Serialize result lookup under in_flight lock so concurrent clicks cannot overlap
        coordinator.markInFlight(pending.scopeKey, pending.requestId);
        let reconcile: AgendaStudioRpcEnvelope<TData> | undefined;
        try {
          reconcile = await studioRpcClient.lookupOperationResult<TData>(
            pending.requestId,
            pending.rootId,
            params.signal,
            pending.operation,
            pending.versionNo,
          );
        } catch {
          coordinator.markUnknownCommit(pending.scopeKey, pending.requestId);
          throw new Error(msgCopy.savePendingUnknownReconcile);
        }
        if (reconcile?.ok) {
          // Do NOT clear pending until authoritative readback verifies the prior commit!
          coordinator.markAcknowledgedAwaitingVerification(pending.scopeKey, pending.requestId, reconcile);
          throw new Error(msgCopy.saveConflictOrStale);
        }
        if (isAuthoritativeDefinitiveNoncommit(reconcile, pending.requestId, { isLookup: true })) {
          coordinator.markDefinitiveRejectionAndClear(pending.scopeKey, pending.requestId);
          prepared = coordinator.prepareOperation({
            scopeKey,
            operation: params.operation,
            rootId: params.rootId,
            versionNo: params.versionNo,
            targetId: params.targetId,
            expectedRevision: params.expectedRevision,
            logicalInput: params.logicalInput,
            buildPayload: params.buildArgs,
            forceRetryRequestId: params.forceRetryRequestId,
          });
          if (prepared.blockedByUnknownCommit) {
            throw new Error(msgCopy.savePendingUnknownReconcile);
          }
        } else {
          coordinator.markUnknownCommit(pending.scopeKey, pending.requestId);
          throw new Error(msgCopy.savePendingUnknownReconcile);
        }
      }

      const { record, reusedFromUnknown, resumeVerificationFromAck } = prepared;
      let latestAckEnvelope: unknown = record.lastAckEnvelope;
      const completeVerification = () => {
        coordinator.markVerifiedAndClear(scopeKey, record.requestId);
      };
      const preserveAwaitingVerification = (ackOverride?: unknown) => {
        const ackToKeep = ackOverride ?? latestAckEnvelope;
        if (ackToKeep !== undefined) {
          latestAckEnvelope = ackToKeep;
          coordinator.markAcknowledgedAwaitingVerification(scopeKey, record.requestId, ackToKeep);
        } else {
          coordinator.markUnknownCommit(scopeKey, record.requestId);
        }
      };
      const failAsUnknownCommit = () => {
        coordinator.markUnknownCommit(scopeKey, record.requestId);
      };
      const bindAssignedRootId = (assignedRootId: string) => {
        coordinator.bindAssignedRootId(scopeKey, record.requestId, assignedRootId);
      };
      const releasePolicyBlockedSlot = () => {
        coordinator.markDefinitiveRejectionAndClear(scopeKey, record.requestId);
      };

      const makeHandle = (
        envelope: AgendaStudioRpcEnvelope<TData>,
        resumedFromAck: boolean,
      ) => ({
        envelope,
        scopeKey,
        requestId: record.requestId,
        capturedExpectedRevision: record.expectedRevision,
        usedImmutablePayload: record.immutablePayload,
        resumedFromAck,
        completeVerification,
        preserveAwaitingVerification,
        failAsUnknownCommit,
        bindAssignedRootId,
        releasePolicyBlockedSlot,
      });

      // Rev08 A1: Resume readback verification directly from prior ACK WITHOUT re-dispatching the RPC!
      // Record stays in "in_flight" while caller executes readback verification.
      if (resumeVerificationFromAck && record.lastAckEnvelope) {
        return makeHandle(
          record.lastAckEnvelope as AgendaStudioRpcEnvelope<TData>,
          true,
        );
      }

      if (reusedFromUnknown || params.lookupBeforeFirstDispatch) {
        let lookup: AgendaStudioRpcEnvelope<TData>;
        try {
          lookup = await studioRpcClient.lookupOperationResult<TData>(
            record.requestId,
            record.rootId,
            params.signal,
            record.operation,
            record.versionNo,
          );
        } catch {
          coordinator.markUnknownCommit(scopeKey, record.requestId);
          return makeHandle(
            {
              ok: false,
              code: "UNKNOWN_COMMIT",
              message: msgCopy.saveUnknownCommit,
              classification: "lookup_failure",
              authoritative_noncommit: false,
              retryable: true,
            },
            false,
          );
        }
        if (lookup?.ok) {
          latestAckEnvelope = lookup;
          // Keep status "in_flight" while caller runs authoritative readback verification
          record.lastAckEnvelope = lookup;
          return makeHandle(lookup, true);
        }
        if (isAuthoritativeDefinitiveNoncommit(lookup, record.requestId, { isLookup: true })) {
          coordinator.markDefinitiveRejectionAndClear(scopeKey, record.requestId);
          return makeHandle(lookup, false);
        }
        if (record.lastAckEnvelope) {
          latestAckEnvelope = record.lastAckEnvelope;
          return makeHandle(
            record.lastAckEnvelope as AgendaStudioRpcEnvelope<TData>,
            true,
          );
        }
        // Rev08 A1: Generic lookup failure (network/5xx/FORBIDDEN/UNAVAILABLE/uncorrelated) is NOT
        // authorization to replay. Only replay the exact same immutable request when lookup reports
        // an explicit idempotent UNKNOWN_COMMIT / not-yet-committed status (retryable && !lookup_failure).
        const allowImmutableReplay =
          Boolean(lookup) &&
          !lookup.ok &&
          lookup.code === "UNKNOWN_COMMIT" &&
          lookup.classification !== "lookup_failure" &&
          lookup.retryable === true;
        if (!allowImmutableReplay) {
          coordinator.markUnknownCommit(scopeKey, record.requestId);
          return makeHandle(lookup, false);
        }
      }

      let rpcRes: AgendaStudioRpcEnvelope<TData>;
      try {
        const rpcPayload = {
          request_id: record.requestId,
          root_id: record.rootId,
          version_no: record.versionNo,
          expected_revision: record.expectedRevision,
          args: record.immutablePayload,
        };
        rpcRes =
          params.signal !== undefined
            ? await studioRpcClient.invoke<TData>(params.operation, rpcPayload, params.signal)
            : await studioRpcClient.invoke<TData>(params.operation, rpcPayload);
      } catch {
        coordinator.markUnknownCommit(scopeKey, record.requestId);
        return makeHandle(
          {
            ok: false,
            code: "UNKNOWN_COMMIT",
            message: msgCopy.saveUnknownCommit,
            classification: "ambiguous_outcome",
            authoritative_noncommit: false,
            retryable: true,
          },
          false,
        );
      }

      if (!rpcRes.ok && rpcRes.code === "UNKNOWN_COMMIT") {
        // Keep status "in_flight" during immediate serialized lookup
        let lookup: AgendaStudioRpcEnvelope<TData> | undefined;
        try {
          lookup = await studioRpcClient.lookupOperationResult<TData>(
            record.requestId,
            record.rootId,
            params.signal,
            record.operation,
            record.versionNo,
          );
        } catch {
          lookup = undefined;
        }
        if (lookup?.ok) {
          latestAckEnvelope = lookup;
          record.lastAckEnvelope = lookup;
          return makeHandle(lookup, true);
        }
        if (isAuthoritativeDefinitiveNoncommit(lookup, record.requestId, { isLookup: true })) {
          coordinator.markDefinitiveRejectionAndClear(scopeKey, record.requestId);
          return makeHandle(lookup!, false);
        }
        coordinator.markUnknownCommit(scopeKey, record.requestId);
        return makeHandle(rpcRes, false);
      }

      if (rpcRes.ok) {
        latestAckEnvelope = rpcRes;
        record.lastAckEnvelope = rpcRes;
        // Keep status "in_flight" while caller executes authoritative readback verification;
        // caller MUST finalize via runWithCoordinatedAck -> completeVerification() or preserveAwaitingVerification().
        return makeHandle(rpcRes, false);
      }

      if (isAuthoritativeDefinitiveNoncommit(rpcRes, record.requestId, { isLookup: false })) {
        coordinator.markDefinitiveRejectionAndClear(scopeKey, record.requestId);
      } else {
        coordinator.markUnknownCommit(scopeKey, record.requestId);
      }

      return makeHandle(rpcRes, false);
    },
    [
      activeTenantId,
      currentUser.id,
      msgCopy.saveConflictOrStale,
      msgCopy.savePendingUnknownReconcile,
      msgCopy.saveUnknownCommit,
      studioRpcClient,
    ],
  );

  // Rev08 A1: Shared verification finalizer — clears the coordinator lock ONLY after authoritative
  // readback proves all operation invariants. On readback failure, mismatch, or mid-readback epoch switch,
  // preserves acknowledged_awaiting_verification (NEVER clears unconditionally in catch/finally and
  // NEVER invents a rejection, new UUID, or new revision).
  const runWithCoordinatedAck = useCallback(
    async <TResult>(
      coordinated:
        | {
            completeVerification: () => void;
            preserveAwaitingVerification: () => void;
          }
        | undefined,
      verifyAndApply: () => Promise<{ verified: boolean; value: TResult }>,
    ): Promise<TResult> => {
      try {
        const outcome = await verifyAndApply();
        if (outcome.verified) {
          coordinated?.completeVerification();
        } else {
          coordinated?.preserveAwaitingVerification();
        }
        return outcome.value;
      } catch (error) {
        coordinated?.preserveAwaitingVerification();
        throw error;
      }
    },
    [],
  );

  // R2-02 / C04: Scoped recipient search helper (fail closed if C04 RPC fails or returns invalid data;
  // strict explicit fallback only when C04 is absent, validating eligibility + tenant + confidentiality)
  const searchScopedRecipients = useCallback(
    async (
      query: string,
      kind: "to" | "cc",
    ): Promise<{ source: "c04_rpc" | "local_authorized_fallback"; users: BmsUser[]; error?: string }> => {
      const conf = activeRoot?.confidentiality ?? setupValues.confidentiality;
      if (backendCapabilities.scopedRecipientsAvailable) {
        const res = await studioRpcClient.invoke<{ users?: BmsUser[] }>("recipients_search", {
          request_id: createStudioRequestId(),
          root_id: activeRoot?.id ?? null,
          expected_revision: null,
          args: { query: query.trim(), kind, confidentiality: conf },
        });
        if (!res.ok) {
          return { source: "c04_rpc", users: [], error: res.message || msgCopy.serverReadbackUnavailable };
        }
        if (!Array.isArray(res.data?.users)) {
          return { source: "c04_rpc", users: [], error: msgCopy.serverReadbackUnavailable };
        }
        const seen = new Set<string>();
        const deduped = res.data.users.filter((u) => {
          if (!u?.id || seen.has(u.id)) return false;
          seen.add(u.id);
          return true;
        });
        return { source: "c04_rpc", users: deduped };
      }
      const q = query.trim().toLowerCase();
      const seen = new Set<string>();
      const filtered = activeUsers.filter((u) => {
        if (!u?.id || seen.has(u.id)) return false;
        const effectiveTenant = explicitTenantId ?? (activeRoot as { tenant_id?: string } | null)?.tenant_id;
        const eligible =
          kind === "to"
            ? isEligibleApproverCandidate(u, access, { tenantId: effectiveTenant, confidentiality: conf })
            : isEligibleCcCandidate(u, access, { tenantId: effectiveTenant, confidentiality: conf });
        if (!eligible) return false;
        if (
          q &&
          !(u.name ?? "").toLowerCase().includes(q) &&
          !(u.email ?? "").toLowerCase().includes(q) &&
          !(u.designation ?? "").toLowerCase().includes(q)
        ) {
          return false;
        }
        seen.add(u.id);
        return true;
      });
      return { source: "local_authorized_fallback", users: filtered };
    },
    [
      access,
      activeRoot,
      activeUsers,
      backendCapabilities.scopedRecipientsAvailable,
      explicitTenantId,
      msgCopy.serverReadbackUnavailable,
      setupValues.confidentiality,
      studioRpcClient,
    ],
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
   * R2-01 / R4-01 / R4-02 / R4-06 / B06: Authoritative unified flush.
   * Saves all dirty descriptions, pending metadata patches, and Send cover edits
   * (including explicit coverOverride from Send Save Draft), coordinates UNKNOWN_COMMIT
   * retries via PendingOperationCoordinator, guards actor/root switches, and performs
   * authoritative server readback verifying persisted values and lossless decimal revisions
   * BEFORE clearing dirty state or marking Saved.
   */
  const flushAllDirtyDrafts = useCallback(
    async (options?: {
      showSuccessToast?: boolean;
      coverOverride?: { subject: string; message: string };
    }): Promise<{
      ok: boolean;
      savedDescriptions: Map<string, string>;
      authoritativeTree?: {
        items: AgendaSubmission[];
        root: AgendaSubmission;
        revisions: Map<string, string>;
        links?: AgendaDocumentLink[];
      };
    }> => {
      const savedDescriptions = new Map<string, string>();
      if (!activeRoot) return { ok: true, savedDescriptions };
      if (saving || writeInFlight.current) return { ok: false, savedDescriptions };

      const startActorEpoch = actorEpochRef.current;
      const startRootEpoch = rootSwitchEpochRef.current;
      const capturedRootId = activeRoot.id;
      const capturedRoot = activeRoot;
      const capturedMeta = persistedStudioMeta;
      const businessVer = capturedMeta.business_version;

      const dirtyDescIds = getActiveDirtyIds();
      const dirtyMetaMap = getActiveDirtyMetaPatches();
      const targetItemIds = new Set<string>([...dirtyDescIds, ...dirtyMetaMap.keys()]);
      const hasCoverOverride = options?.coverOverride !== undefined;
      const wasCoverDirty = sendCoverDirty || hasCoverOverride;
      if (wasCoverDirty) targetItemIds.add(capturedRootId);

      if (targetItemIds.size === 0) {
        setDirtyComposer(false);
        setSendCoverDirty(false);
        setSaveStatusState("saved");
        return { ok: true, savedDescriptions };
      }

      const targetList = Array.from(targetItemIds);
      const capturedWriteGen = new Map<string, number>();
      const capturedMetaGen = new Map<string, number>();
      for (const id of targetList) {
        capturedWriteGen.set(id, composerManager.getWriteGeneration(capturedRootId, businessVer, id, composerScope));
        capturedMetaGen.set(id, composerManager.getMetaGeneration(capturedRootId, businessVer, id, composerScope));
      }
      const coverKey = getCoverDraftKey(capturedRootId, businessVer);
      const rawSubjectInput = hasCoverOverride ? options!.coverOverride!.subject : sendSubject;
      const rawMessageInput = hasCoverOverride ? options!.coverOverride!.message : sendMessage;
      const expectedCoverSubject =
        rawSubjectInput.trim() || buildDefaultAgendaSubject(capturedRoot.agenda_title || "");
      const expectedCoverMessage = rawMessageInput;
      const capturedCoverRawSubject = rawSubjectInput;
      const capturedCoverRawMessage = rawMessageInput;

      writeInFlight.current = true;
      setSaving(true);
      setSaveStatusState("saving");
      try {
        const actorScope = deriveActorScopeForAgenda(
          capturedRoot,
          currentUser.id,
          currentUser.name,
          access,
          capturedMeta,
        );
        if (!actorScope.canEditDraft || !EDITABLE_STATUSES.has(capturedRoot.approval_status)) {
          throw new Error(msgCopy.saveConflictOrStale);
        }

        const contentMutated = dirtyDescIds.length > 0 || dirtyMetaMap.size > 0;
        const priorRevisions = new Map<string, string>();
        const expectedDescByItem = new Map<string, string>();
        const expectedMetaByItem = new Map<string, Record<string, unknown>>();
        const shouldInvalidateTpl = contentMutated && capturedMeta.template_confirmed;

        for (const itemId of targetList) {
          priorRevisions.set(itemId, requireDecimalRevision(itemId));
          const metaPatch = dirtyMetaMap.get(itemId);
          if (metaPatch) {
            expectedMetaByItem.set(itemId, metaPatch);
          }
          if (dirtyDescIds.includes(itemId)) {
            const draftHtml = composerManager.getDraft({
              agendaId: capturedRootId,
              versionNumber: businessVer,
              itemId,
              mode: "write",
              userId: composerScope.userId,
              tenantId: composerScope.tenantId,
            });
            expectedDescByItem.set(itemId, sanitizeAgendaHtml(draftHtml));
          }
        }
        if (shouldInvalidateTpl && !priorRevisions.has(capturedRootId)) {
          priorRevisions.set(capturedRootId, requireDecimalRevision(capturedRootId));
        }

        const buildBatchOps = (nowIso: string, forRpc: boolean) => {
          const ops = targetList.map((itemId) => {
            const payload: Record<string, unknown> = { updated_at: nowIso };
            const metaPatch = expectedMetaByItem.get(itemId);
            if (metaPatch) {
              Object.assign(payload, metaPatch);
            }
            if (expectedDescByItem.has(itemId)) {
              payload.description = expectedDescByItem.get(itemId)!;
            }
            if (itemId === capturedRootId && (wasCoverDirty || shouldInvalidateTpl)) {
              payload.agenda_studio = createDefaultStudioMetadata({
                ...capturedMeta,
                ...(wasCoverDirty
                  ? {
                      subject: expectedCoverSubject,
                      message: expectedCoverMessage,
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
              expected_revision: forRpc ? priorRevisions.get(itemId)! : requireLegacyNumericRevision(itemId),
              payload,
            };
          });

          if (shouldInvalidateTpl && !targetItemIds.has(capturedRootId)) {
            ops.push({
              entity_key: "bms.agenda" as const,
              action: "update" as const,
              record_id: capturedRootId,
              expected_revision: forRpc
                ? priorRevisions.get(capturedRootId)!
                : requireLegacyNumericRevision(capturedRootId),
              payload: {
                agenda_studio: createDefaultStudioMetadata({
                  ...capturedMeta,
                  template_confirmed: false,
                  template_confirmed_sha256: null,
                  template_confirmed_revision: null,
                }),
                updated_at: nowIso,
              },
            });
          }
          return ops;
        };

        const rpcReturnedById = new Map<string, AgendaSubmission>();
        let rpcAckEnvelope: { ok: true; status?: string | null; revision?: string | null } | undefined;
        let coordinatedHandle: Awaited<ReturnType<typeof invokeCoordinatedRpc>> | undefined;
        if (backendCapabilities.authoritativeWriteReadAvailable) {
          const coordinated = await invokeCoordinatedRpc<{ items?: AgendaSubmission[] }>({
            operation: "draft_save_batch",
            rootId: capturedRootId,
            versionNo: businessVer,
            targetId: targetList.slice().sort().join(","),
            expectedRevision: priorRevisions.get(capturedRootId) ?? requireDecimalRevision(capturedRootId),
            logicalInput: {
              items: targetList.map((id) => ({
                id,
                rev: priorRevisions.get(id),
                desc: expectedDescByItem.get(id) ?? null,
                meta: expectedMetaByItem.get(id) ?? null,
              })),
              cover: wasCoverDirty ? { subject: expectedCoverSubject, message: expectedCoverMessage } : null,
              invalidateTemplate: shouldInvalidateTpl,
            },
            buildArgs: (nowIso) => ({ operations: buildBatchOps(nowIso, true) }),
          });
          if (!coordinated.envelope.ok) {
            throw new Error(
              coordinated.envelope.code === "UNKNOWN_COMMIT"
                ? msgCopy.saveUnknownCommit
                : coordinated.envelope.message,
            );
          }
          coordinatedHandle = coordinated;
          rpcAckEnvelope = coordinated.envelope;
          for (const row of coordinated.envelope.data?.items ?? []) {
            if (row?.id) rpcReturnedById.set(row.id, row);
          }
        } else {
          const ops = buildBatchOps(new Date().toISOString(), false) as Array<{
            entity_key: "bms.agenda";
            action: "update";
            record_id: string;
            expected_revision: number;
            payload: Record<string, unknown>;
          }>;
          await convayAuth.applyAgendaBatch(ops);
        }

        return await runWithCoordinatedAck<{
          ok: boolean;
          savedDescriptions: Map<string, string>;
          authoritativeTree?: {
            items: AgendaSubmission[];
            root: AgendaSubmission;
            revisions: Map<string, string>;
            links?: AgendaDocumentLink[];
          };
        }>(coordinatedHandle, async () => {
          if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
            return { verified: false, value: { ok: false, savedDescriptions: new Map<string, string>() } };
          }

          const authTree = await fetchAuthoritativeAgendaTree(capturedRootId, {
            expectedVersionNo: businessVer,
            deferRevisionRecord: true,
          });
          if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
            return { verified: false, value: { ok: false, savedDescriptions: new Map<string, string>() } };
          }

          for (const itemId of targetItemIds) {
            const serverRow = authTree.items.find((r) => r.id === itemId);
            if (!serverRow) {
              throw new Error(msgCopy.saveConflictOrStale);
            }
            const prevRev = priorRevisions.get(itemId)!;
            assertRevisionAdvancedOrCorrelatedNoop(prevRev, authTree.revisions.get(itemId), rpcAckEnvelope);

            if (expectedDescByItem.has(itemId)) {
              const expectedHtml = expectedDescByItem.get(itemId)!;
              const serverHtml = serverRow.description ?? "";
              const rpcRow = rpcReturnedById.get(itemId);
              const canonicalMatches = areCanonicalHtmlEquivalent(expectedHtml, serverHtml);
              const correlatedNormalizedMatches =
                Boolean(rpcRow) &&
                areCanonicalHtmlEquivalent(expectedHtml, rpcRow?.description ?? "") &&
                normalizeComparableHtml(serverHtml) === normalizeComparableHtml(rpcRow?.description ?? "");
              if (!canonicalMatches && !correlatedNormalizedMatches) {
                throw new Error(msgCopy.saveConflictOrStale);
              }
              savedDescriptions.set(itemId, serverHtml);
            }

            const expectedMeta = expectedMetaByItem.get(itemId);
            if (expectedMeta) {
              const serverRec = serverRow as unknown as Record<string, unknown>;
              const allMetaMatched = Object.entries(expectedMeta).every(([k, v]) =>
                areValuesDeeplyCanonicalEqual(v, serverRec[k], k),
              );
              if (!allMetaMatched) {
                throw new Error(msgCopy.saveConflictOrStale);
              }
            }
          }

          const serverRootMeta = readAgendaStudioMetadata(authTree.root);
          if (wasCoverDirty) {
            if (
              !areValuesDeeplyCanonicalEqual(expectedCoverSubject, serverRootMeta.subject) ||
              serverRootMeta.message !== expectedCoverMessage
            ) {
              throw new Error(msgCopy.saveConflictOrStale);
            }
          }
          if (shouldInvalidateTpl) {
            assertRevisionAdvancedOrCorrelatedNoop(
              priorRevisions.get(capturedRootId)!,
              authTree.revisions.get(capturedRootId),
              rpcAckEnvelope,
            );
            if (
              serverRootMeta.template_confirmed ||
              serverRootMeta.template_confirmed_sha256 !== null ||
              serverRootMeta.template_confirmed_revision !== null
            ) {
              throw new Error(msgCopy.saveConflictOrStale);
            }
          }

          recordAuthoritativeRevisions(authTree.revisions);
          await registry.refresh?.();
          if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
            return { verified: true, value: { ok: false, savedDescriptions: new Map<string, string>() } };
          }

          // Preserve any concurrent edits typed while save was in flight by checking captured generations
          let hasNewerConcurrentEdit = false;
          for (const [itemId, serverHtml] of savedDescriptions.entries()) {
            const currentGen = composerManager.getWriteGeneration(capturedRootId, businessVer, itemId, composerScope);
            if (currentGen === capturedWriteGen.get(itemId)) {
              composerManager.setDraft(
                {
                  agendaId: capturedRootId,
                  versionNumber: businessVer,
                  itemId,
                  mode: "write",
                  userId: composerScope.userId,
                  tenantId: composerScope.tenantId,
                },
                serverHtml,
              );
            } else {
              hasNewerConcurrentEdit = true;
            }
          }
          for (const itemId of targetList) {
            const currentMetaGen = composerManager.getMetaGeneration(capturedRootId, businessVer, itemId, composerScope);
            if (currentMetaGen === capturedMetaGen.get(itemId)) {
              composerManager.clearPendingMetaPatchForItem(capturedRootId, businessVer, itemId, composerScope);
            } else {
              hasNewerConcurrentEdit = true;
            }
          }

          const latestCachedCover = coverDraftsRef.current.get(coverKey);
          const coverChangedInFlight =
            wasCoverDirty &&
            latestCachedCover !== undefined &&
            (latestCachedCover.subject !== capturedCoverRawSubject ||
              latestCachedCover.message !== capturedCoverRawMessage);
          if (wasCoverDirty && !coverChangedInFlight) {
            setSendCoverDirty(false);
            setSendSubject(serverRootMeta.subject || expectedCoverSubject);
            setSendMessage(serverRootMeta.message || "");
            coverDraftsRef.current.set(coverKey, {
              subject: serverRootMeta.subject || expectedCoverSubject,
              message: serverRootMeta.message || "",
            });
          }

          const remainingDirtyMeta = composerManager.getAllPendingMetaPatches(
            capturedRootId,
            businessVer,
            authTree.items.map((i) => i.id),
            composerScope,
          );
          const remainingDirtyDesc = composerManager.getDirtyWriteItems(
            capturedRootId,
            businessVer,
            authTree.items,
            composerScope,
          );
          const anyRemainingDirty =
            hasNewerConcurrentEdit ||
            coverChangedInFlight ||
            remainingDirtyMeta.size > 0 ||
            remainingDirtyDesc.length > 0;

          setDirtyComposer(remainingDirtyDesc.length > 0 || hasNewerConcurrentEdit);
          setDirtyMetaTick((n) => n + 1);
          setSaveStatusState(anyRemainingDirty ? "unsaved" : "saved");
          setActionError(null);
          if (options?.showSuccessToast) {
            toast.success(msgCopy.draftSaved);
          }
          return { verified: true, value: { ok: true, savedDescriptions, authoritativeTree: authTree } };
        });
      } catch (error) {
        if (actorEpochRef.current === startActorEpoch && rootSwitchEpochRef.current === startRootEpoch) {
          setSaveStatusState("failed");
          const errMsg = error instanceof Error ? error.message : msgCopy.saveUnknownCommit;
          setActionError(errMsg);
          toast.error(errMsg);
        }
        return { ok: false, savedDescriptions: new Map() };
      } finally {
        writeInFlight.current = false;
        setSaving(false);
      }
    },
    [
      access,
      activeRoot,
      areValuesDeeplyCanonicalEqual,
      assertRevisionAdvancedOrCorrelatedNoop,
      backendCapabilities.authoritativeWriteReadAvailable,
      composerManager,
      composerScope,
      currentUser.id,
      currentUser.name,
      fetchAuthoritativeAgendaTree,
      getActiveDirtyIds,
      getActiveDirtyMetaPatches,
      getCoverDraftKey,
      invokeCoordinatedRpc,
      msgCopy.draftSaved,
      msgCopy.saveConflictOrStale,
      msgCopy.saveUnknownCommit,
      persistedStudioMeta,
      recordAuthoritativeRevisions,
      registry,
      requireDecimalRevision,
      requireLegacyNumericRevision,
      runWithCoordinatedAck,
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
    rootSwitchEpochRef.current += 1;
    pendingCreateDraftIdRef.current = null;
    setupCreateReqIdRef.current = null;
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
      rootSwitchEpochRef.current += 1;
      const meta = readAgendaStudioMetadata(root);
      pendingCreateDraftIdRef.current = null;
      setupCreateReqIdRef.current = null;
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
      rootSwitchEpochRef.current += 1;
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
      const persistedSubject = meta.subject || buildDefaultAgendaSubject(root.agenda_title || "");
      const persistedMessage = meta.message || "";
      const nextSubject = cachedCover?.subject ?? persistedSubject;
      const nextMessage = cachedCover?.message ?? persistedMessage;
      const isCoverStillDirty = nextSubject !== persistedSubject || nextMessage !== persistedMessage;
      const activeTree = [
        root,
        ...collectAgendaRegisterDescendants(root.id, registry.items).filter(
          (d) => d.id !== root.id && d.approval_status !== "Archived" && !d.archived_at,
        ),
      ];
      const hasDirtyDrafts =
        composerManager.getDirtyWriteItems(root.id, meta.business_version, activeTree, composerScope).length > 0 ||
        composerManager.getAllPendingMetaPatches(
          root.id,
          meta.business_version,
          activeTree.map((t) => t.id),
          composerScope,
        ).size > 0;
      setActiveRootId(root.id);
      setSelectedItemId(target.id);
      setSendSubject(nextSubject);
      setSendMessage(nextMessage);
      setSendCoverDirty(isCoverStillDirty);
      setActionError(null);
      setValidationFocus(null);
      setPartialSelfApprovalRecovery(null);
      setSaveStatusState(hasDirtyDrafts || isCoverStillDirty ? "unsaved" : "saved");
      setStage("builder");
    },
    [access, composerManager, composerScope, currentUser.id, currentUser.name, getCoverDraftKey, registry.items],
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
      rootSwitchEpochRef.current += 1;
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
    const finalizeReturn = () => {
      rootSwitchEpochRef.current += 1;
      pendingCreateDraftIdRef.current = null;
      setupCreateReqIdRef.current = null;
      setSetupDirty(false);
      setSendCoverDirty(false);
      setStage("register");
      setValidationFocus(null);
      setActionError(null);
      setPartialSelfApprovalRecovery(null);
    };
    if (
      stage === "builder" ||
      stage === "templates" ||
      stage === "final_preview" ||
      stage === "send" ||
      stage === "setup"
    ) {
      guardDirtyNavigation(finalizeReturn, "return to the Register");
      return;
    }
    finalizeReturn();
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
      if (nextStage === "send" && !activeStudioMeta.template_confirmed) {
        toast.error(msgCopy.templateConfirmUnavailableC06);
        return;
      }
      rootSwitchEpochRef.current += 1;
      setValidationFocus(null);
      setActionError(null);
      setStage(nextStage);
    },
    [activeStudioMeta.template_confirmed, msgCopy.templateConfirmUnavailableC06, stage],
  );

  // B05 / B06 / R2-01 / R4-05: "Save and proceed to next" — flushes all dirty edits first,
  // then validates strictly against authoritative tree + fresh Library catalog + fresh doc links.
  const goToTemplates = useCallback(async (): Promise<void> => {
    if (!activeRoot || saving || writeInFlight.current || previewTransitionInFlightRef.current) return;
    const startActorEpoch = actorEpochRef.current;
    const startRootEpoch = rootSwitchEpochRef.current;
    const capturedRootId = activeRoot.id;
    const flushRes = await flushAllDirtyDrafts({ showSuccessToast: false });
    if (!flushRes.ok) return;
    if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) return;

    let currentItems: AgendaSubmission[];
    let freshRoot: AgendaSubmission;
    let freshDocLinks: AgendaDocumentLink[];
    let freshDocs: BoardDocument[];
    let freshVersions: DocumentVersion[];
    try {
      const [authRes, catalog] = await Promise.all([
        fetchAuthoritativeAgendaTree(capturedRootId, { expectedVersionNo: persistedStudioMeta.business_version }),
        fetchAuthoritativeLibraryCatalog(capturedRootId),
      ]);
      const links = await fetchAuthoritativeDocLinks(capturedRootId, authRes.links);
      if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) return;
      currentItems = authRes.items;
      freshRoot = authRes.root;
      freshDocLinks = links;
      freshDocs = catalog.documents;
      freshVersions = catalog.versions;
    } catch (error) {
      if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) return;
      const msg = error instanceof Error ? error.message : msgCopy.serverReadbackUnavailable;
      setActionError(msg);
      toast.error(msg);
      return;
    }

    const freshActiveChildren = collectAgendaRegisterDescendants(freshRoot.id, currentItems).filter(
      (d) => d.approval_status !== "Archived" && !d.archived_at,
    );
    const freshMeta = readAgendaStudioMetadata(freshRoot);
    const builderRes = validateBuilderStage({
      root: freshRoot,
      activeChildren: freshActiveChildren,
      composerManager,
      businessVersion: freshMeta.business_version,
      docLinks: freshDocLinks,
      documents: freshDocs,
      versions: freshVersions,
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
    const postDirtyDesc = composerManager.getDirtyWriteItems(
      freshRoot.id,
      freshMeta.business_version,
      currentItems,
      composerScope,
    );
    const postDirtyMeta = composerManager.getAllPendingMetaPatches(
      freshRoot.id,
      freshMeta.business_version,
      currentItems.map((i) => i.id),
      composerScope,
    );
    if (postDirtyDesc.length > 0 || postDirtyMeta.size > 0) {
      setDirtyComposer(postDirtyDesc.length > 0);
      setDirtyMetaTick((n) => n + 1);
      setSaveStatusState("unsaved");
      const msg = msgCopy.saveConflictOrStale;
      setActionError(msg);
      toast.error(msg);
      return;
    }
    setValidationFocus(null);
    setActionError(null);
    setStage("templates");
  }, [
    activeRoot,
    composerManager,
    composerScope,
    fetchAuthoritativeAgendaTree,
    fetchAuthoritativeDocLinks,
    fetchAuthoritativeLibraryCatalog,
    flushAllDirtyDrafts,
    governanceBodies,
    msgCopy.serverReadbackUnavailable,
    persistedStudioMeta.business_version,
    saving,
  ]);

  // B05 / R2-05 / R4-05: Templates -> Final Preview (single in-flight lock, fresh tree + catalog + links,
  // zero dirty local buffers, strict mandatory C06 template_key/template_revision/confirmed_revision checks,
  // lossless decimal revision enforcement, and post-confirm re-hash verification).
  const goToFinalPreviewFromTemplates = useCallback(async (): Promise<void> => {
    if (!activeRoot || saving || writeInFlight.current || previewTransitionInFlightRef.current) return;
    previewTransitionInFlightRef.current = true;
    const startActorEpoch = actorEpochRef.current;
    const startRootEpoch = rootSwitchEpochRef.current;
    const capturedRootId = activeRoot.id;
    try {
      let currentItems: AgendaSubmission[];
      let freshRoot: AgendaSubmission;
      let freshRevisions: Map<string, string>;
      let freshDocLinks: AgendaDocumentLink[];
      let freshDocs: BoardDocument[];
      let freshVersions: DocumentVersion[];
      try {
        const [authRes, catalog] = await Promise.all([
          fetchAuthoritativeAgendaTree(capturedRootId),
          fetchAuthoritativeLibraryCatalog(capturedRootId),
        ]);
        const links = await fetchAuthoritativeDocLinks(capturedRootId, authRes.links);
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) return;
        currentItems = authRes.items;
        freshRoot = authRes.root;
        freshRevisions = authRes.revisions;
        freshDocLinks = links;
        freshDocs = catalog.documents;
        freshVersions = catalog.versions;
      } catch (error) {
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) return;
        const msg = error instanceof Error ? error.message : msgCopy.serverReadbackUnavailable;
        setActionError(msg);
        toast.error(msg);
        return;
      }

      const freshMeta = readAgendaStudioMetadata(freshRoot);
      const freshActiveChildren = collectAgendaRegisterDescendants(freshRoot.id, currentItems).filter(
        (d) => d.approval_status !== "Archived" && !d.archived_at,
      );
      const targetTemplateKey = selectedTemplateKey ?? freshMeta.template_key;
      const targetTpl = AGENDA_TEMPLATES.find((t) => t.key === targetTemplateKey) ?? AGENDA_TEMPLATES[0];

      const builderRes = validateBuilderStage({
        root: freshRoot,
        activeChildren: freshActiveChildren,
        composerManager,
        businessVersion: freshMeta.business_version,
        docLinks: freshDocLinks,
        documents: freshDocs,
        versions: freshVersions,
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

      const currentServerRevStr = freshRevisions.get(freshRoot.id) ?? getDecimalRevision(freshRoot.id);
      if (!currentServerRevStr) {
        setActionError(msgCopy.saveConflictOrStale);
        toast.error(msgCopy.saveConflictOrStale);
        return;
      }

      const alreadyServerConfirmedSameHash =
        freshMeta.template_confirmed === true &&
        freshMeta.template_confirmed_sha256 === contentSha256 &&
        freshMeta.template_key === targetTpl.key &&
        freshMeta.template_revision === targetTpl.revision &&
        (freshMeta.template_confirmed_revision == null ||
          toRevisionDecimalString(freshMeta.template_confirmed_revision) === currentServerRevStr);

      if (!alreadyServerConfirmedSameHash) {
        if (!backendCapabilities.templateHashConfirmationAvailable) {
          const msg = msgCopy.templateConfirmUnavailableC06;
          setActionError(msg);
          toast.error(msg);
          return;
        }

        writeInFlight.current = true;
        setSaving(true);
        try {
          const coordinated = await invokeCoordinatedRpc<{
            template_confirmed?: boolean;
            template_key?: string;
            template_revision?: number;
            content_sha256?: string;
            template_confirmed_sha256?: string;
            template_confirmed_revision?: string | number | bigint;
            confirmed_revision?: string | number | bigint;
          }>({
            operation: "template_confirm",
            rootId: freshRoot.id,
            versionNo: freshMeta.business_version,
            expectedRevision: currentServerRevStr,
            logicalInput: {
              template_key: targetTpl.key,
              template_revision: targetTpl.revision,
              content_sha256: contentSha256,
            },
            buildArgs: () => ({
              template_key: targetTpl.key,
              template_revision: targetTpl.revision,
              content_sha256: contentSha256,
            }),
          });
          const rpcRes = coordinated.envelope;
          if (!rpcRes.ok) {
            throw new Error(
              rpcRes.code === "UNKNOWN_COMMIT"
                ? msgCopy.saveUnknownCommit
                : rpcRes.message || msgCopy.templateConfirmUnavailableC06,
            );
          }

          const confirmedOk = await runWithCoordinatedAck(coordinated, async () => {
            if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
              return { verified: false, value: false };
            }
            if (selectedTemplateKeyRef.current !== null && selectedTemplateKeyRef.current !== targetTpl.key) {
              throw new Error(msgCopy.templateConfirmDrift);
            }
            const ackSha = rpcRes.data.content_sha256 ?? rpcRes.data.template_confirmed_sha256;
            const confirmedRev = toRevisionDecimalString(
              rpcRes.data.template_confirmed_revision ?? rpcRes.data.confirmed_revision ?? rpcRes.revision,
            );
            if (
              rpcRes.data.template_confirmed !== true ||
              ackSha !== contentSha256 ||
              rpcRes.data.template_key !== targetTpl.key ||
              typeof rpcRes.data.template_revision !== "number" ||
              rpcRes.data.template_revision !== targetTpl.revision ||
              !confirmedRev
            ) {
              throw new Error(msgCopy.templateConfirmDrift);
            }

            const [postTree, postCatalog] = await Promise.all([
              fetchAuthoritativeAgendaTree(freshRoot.id, {
                expectedVersionNo: freshMeta.business_version,
                deferRevisionRecord: true,
              }),
              fetchAuthoritativeLibraryCatalog(freshRoot.id),
            ]);
            const postLinks = await fetchAuthoritativeDocLinks(freshRoot.id, postTree.links);
            if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
              return { verified: false, value: false };
            }

            const postRootRevStr = postTree.revisions.get(freshRoot.id);
            assertRevisionAdvancedOrCorrelatedNoop(
              coordinated.capturedExpectedRevision ?? currentServerRevStr,
              postRootRevStr,
              rpcRes,
            );
            if (postRootRevStr !== confirmedRev) {
              throw new Error(msgCopy.templateConfirmDrift);
            }

            const postMeta = readAgendaStudioMetadata(postTree.root);
            const postChildren = collectAgendaRegisterDescendants(postTree.root.id, postTree.items).filter(
              (d) => d.approval_status !== "Archived" && !d.archived_at,
            );

            const postDirtyDesc = composerManager.getDirtyWriteItems(
              postTree.root.id,
              postMeta.business_version,
              postTree.items,
              composerScope,
            );
            const postDirtyMeta = composerManager.getAllPendingMetaPatches(
              postTree.root.id,
              postMeta.business_version,
              postTree.items.map((i) => i.id),
              composerScope,
            );
            if (postDirtyDesc.length > 0 || postDirtyMeta.size > 0) {
              throw new Error(msgCopy.templateConfirmDrift);
            }

            const postBuilderRes = validateBuilderStage({
              root: postTree.root,
              activeChildren: postChildren,
              composerManager,
              businessVersion: postMeta.business_version,
              docLinks: postLinks,
              documents: postCatalog.documents,
              versions: postCatalog.versions,
              userScope: composerScope,
              governanceBodies,
            });
            if (!postBuilderRes.valid) {
              throw new Error(postBuilderRes.blockingReasons[0] ?? msgCopy.templateConfirmDrift);
            }

            const postSha = await computeCanonicalContentSha256({
              root: postTree.root,
              items: postChildren,
              studioMeta: postMeta,
              docLinks: postLinks,
            });
            if (
              postMeta.template_confirmed !== true ||
              postMeta.template_confirmed_sha256 !== postSha ||
              postSha !== contentSha256 ||
              postMeta.template_key !== targetTpl.key ||
              postMeta.template_revision !== targetTpl.revision ||
              (postMeta.template_confirmed_revision != null &&
                toRevisionDecimalString(postMeta.template_confirmed_revision) !== confirmedRev)
            ) {
              throw new Error(msgCopy.templateConfirmDrift);
            }

            recordAuthoritativeRevisions(postTree.revisions);
            await registry.refresh?.();
            if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
              return { verified: true, value: false };
            }
            if (selectedTemplateKeyRef.current !== null && selectedTemplateKeyRef.current !== targetTpl.key) {
              return { verified: true, value: false };
            }
            return { verified: true, value: true };
          });
          if (!confirmedOk) return;
        } catch (error) {
          console.error("goToFinalPreviewFromTemplates error:", error);
          if (actorEpochRef.current === startActorEpoch && rootSwitchEpochRef.current === startRootEpoch) {
            const msg = error instanceof Error ? error.message : msgCopy.templateConfirmUnavailableC06;
            setActionError(msg);
            toast.error(msg);
          }
          return;
        } finally {
          writeInFlight.current = false;
          setSaving(false);
        }
      }

      if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) return;
      setValidationFocus(null);
      setActionError(null);
      setStage("final_preview");
    } finally {
      previewTransitionInFlightRef.current = false;
    }
  }, [
    activeRoot,
    assertRevisionAdvancedOrCorrelatedNoop,
    backendCapabilities.templateHashConfirmationAvailable,
    composerManager,
    composerScope,
    fetchAuthoritativeAgendaTree,
    fetchAuthoritativeDocLinks,
    fetchAuthoritativeLibraryCatalog,
    getDecimalRevision,
    governanceBodies,
    invokeCoordinatedRpc,
    msgCopy.saveConflictOrStale,
    msgCopy.serverReadbackUnavailable,
    msgCopy.templateConfirmDrift,
    msgCopy.templateConfirmUnavailableC06,
    recordAuthoritativeRevisions,
    registry,
    runWithCoordinatedAck,
    saving,
    selectedTemplateKey,
  ]);

  // B05 / R2-05 / R4-05: Final Preview -> Send Prep (fresh tree + catalog + links + genuine SHA-256 verification)
  const goToSendFromFinalPreview = useCallback(async (): Promise<void> => {
    if (!activeRoot || saving || writeInFlight.current || previewTransitionInFlightRef.current) return;
    previewTransitionInFlightRef.current = true;
    const startActorEpoch = actorEpochRef.current;
    const startRootEpoch = rootSwitchEpochRef.current;
    const capturedRootId = activeRoot.id;
    try {
      let currentItems: AgendaSubmission[];
      let freshRoot: AgendaSubmission;
      let freshRevisions: Map<string, string>;
      let freshDocLinks: AgendaDocumentLink[];
      let freshDocs: BoardDocument[];
      let freshVersions: DocumentVersion[];
      try {
        const [authRes, catalog] = await Promise.all([
          fetchAuthoritativeAgendaTree(capturedRootId),
          fetchAuthoritativeLibraryCatalog(capturedRootId),
        ]);
        const links = await fetchAuthoritativeDocLinks(capturedRootId, authRes.links);
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) return;
        currentItems = authRes.items;
        freshRoot = authRes.root;
        freshRevisions = authRes.revisions;
        freshDocLinks = links;
        freshDocs = catalog.documents;
        freshVersions = catalog.versions;
      } catch (error) {
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) return;
        const msg = error instanceof Error ? error.message : msgCopy.serverReadbackUnavailable;
        setActionError(msg);
        toast.error(msg);
        return;
      }

      const freshMeta = readAgendaStudioMetadata(freshRoot);
      const freshActiveChildren = collectAgendaRegisterDescendants(freshRoot.id, currentItems).filter(
        (d) => d.approval_status !== "Archived" && !d.archived_at,
      );

      if (
        (selectedTemplateKey && selectedTemplateKey !== freshMeta.template_key) ||
        (selectedTemplateKeyRef.current !== null && selectedTemplateKeyRef.current !== freshMeta.template_key)
      ) {
        const msg = msgCopy.templateConfirmDrift;
        setActionError(msg);
        toast.error(msg);
        return;
      }

      const preSendDirtyDesc = composerManager.getDirtyWriteItems(
        freshRoot.id,
        freshMeta.business_version,
        currentItems,
        composerScope,
      );
      const preSendDirtyMeta = composerManager.getAllPendingMetaPatches(
        freshRoot.id,
        freshMeta.business_version,
        currentItems.map((i) => i.id),
        composerScope,
      );
      if (preSendDirtyDesc.length > 0 || preSendDirtyMeta.size > 0) {
        const msg = msgCopy.templateConfirmDrift;
        setActionError(msg);
        toast.error(msg);
        return;
      }

      const builderRes = validateBuilderStage({
        root: freshRoot,
        activeChildren: freshActiveChildren,
        composerManager,
        businessVersion: freshMeta.business_version,
        docLinks: freshDocLinks,
        documents: freshDocs,
        versions: freshVersions,
        userScope: composerScope,
        governanceBodies,
      });
      if (!builderRes.valid) {
        const msg = builderRes.blockingReasons[0] ?? msgCopy.templateConfirmDrift;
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

      const rootRevStr = freshRevisions.get(freshRoot.id);
      if (
        freshMeta.template_confirmed_revision != null &&
        rootRevStr &&
        toRevisionDecimalString(freshMeta.template_confirmed_revision) !== rootRevStr
      ) {
        setActionError(msgCopy.templateConfirmDrift);
        toast.error(msgCopy.templateConfirmDrift);
        return;
      }

      const tplRes = validateTemplateStage(freshMeta, expectedSha);
      if (!tplRes.valid) {
        const msg = tplRes.error ?? msgCopy.templateConfirmDrift;
        setActionError(msg);
        toast.error(msg);
        return;
      }

      if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) return;
      const coverKey = getCoverDraftKey(freshRoot.id, freshMeta.business_version);
      const cachedCover = coverDraftsRef.current.get(coverKey);
      const persistedSubj = freshMeta.subject || buildDefaultAgendaSubject(freshRoot.agenda_title || "");
      const persistedMsg = freshMeta.message || "";
      const nextSubj = cachedCover?.subject ?? persistedSubj;
      const nextMsg = cachedCover?.message ?? persistedMsg;
      const coverStillDirty = nextSubj !== persistedSubj || nextMsg !== persistedMsg;
      setSendSubject(nextSubj);
      setSendMessage(nextMsg);
      setSendCoverDirty(coverStillDirty);
      coverDraftsRef.current.set(coverKey, { subject: nextSubj, message: nextMsg });
      setValidationFocus(null);
      setActionError(null);
      setStage("send");
    } finally {
      previewTransitionInFlightRef.current = false;
    }
  }, [
    activeRoot,
    composerManager,
    composerScope,
    fetchAuthoritativeAgendaTree,
    fetchAuthoritativeDocLinks,
    fetchAuthoritativeLibraryCatalog,
    getCoverDraftKey,
    governanceBodies,
    msgCopy.serverReadbackUnavailable,
    msgCopy.templateConfirmDrift,
    saving,
    selectedTemplateKey,
  ]);

  // Backwards-compatible alias pointing to the V2.0 Final Preview step
  const goToSendFromTemplates = goToFinalPreviewFromTemplates;

  // ── Setup Persistence (R2-01 / R4-01 / R4-02 consolidated write + authoritative readback) ───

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
      tenantId: explicitTenantId ?? (activeRoot as { tenant_id?: string } | null)?.tenant_id,
    });

    if (!setupCheck.valid) {
      setSetupErrors(setupCheck.errors);
      return false;
    }

    const startActorEpoch = actorEpochRef.current;
    const startRootEpoch = rootSwitchEpochRef.current;
    setSetupErrors({});
    writeInFlight.current = true;
    setSaving(true);
    try {
      const parentCount = registry.items.filter((a) => !a.parent_agenda_id && !a.is_temporary).length;

      if (activeRootId && activeRoot) {
        const capturedRootId = activeRoot.id;
        if (!EDITABLE_STATUSES.has(activeRoot.approval_status)) {
          throw new Error("Reopen or start a new version before changing submitted agenda setup.");
        }
        const prevMeta = readAgendaStudioMetadata(activeRoot);
        const actorScope = deriveActorScopeForAgenda(
          activeRoot,
          currentUser.id,
          currentUser.name,
          access,
          prevMeta,
        );
        if (!actorScope.canEditDraft) {
          throw new Error(msgCopy.saveConflictOrStale);
        }

        const normalizedConf = normalizeConfidentialityForWrite(setupValues.confidentiality);
        const trimmedTitle = setupValues.title.trim();
        const expectedReference = setupValues.reference.trim() || activeRoot.agenda_id;
        const expectedDuration = agendaDurationPayload(setupValues.duration_mins);
        const updatedMeta = createDefaultStudioMetadata({
          ...prevMeta,
          recipients_to: setupTo,
          recipients_cc: setupCc,
          template_confirmed: false,
          template_confirmed_sha256: null,
          template_confirmed_revision: null,
          subject: prevMeta.subject || buildDefaultAgendaSubject(trimmedTitle),
        });
        const buildUpdatePayload = (nowIso: string) => ({
          agenda_title: trimmedTitle,
          agenda_reference: expectedReference,
          governance_body_id: setupValues.governance_body_id || "",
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
          estimated_duration: expectedDuration,
          preferred_meeting_date: setupValues.preferred_meeting_date,
          proposed_decision: setupValues.proposed_decision.trim(),
          financial_impact: setupValues.financial_impact.trim(),
          background_summary: setupValues.summary.trim(),
          agenda_studio: updatedMeta,
          updated_at: nowIso,
        });

        const prevRevStr = requireDecimalRevision(capturedRootId);
        let rpcAckEnvelope: { ok: true; status?: string | null; revision?: string | null } | undefined;
        let coordinatedHandle: Awaited<ReturnType<typeof invokeCoordinatedRpc>> | undefined;
        if (backendCapabilities.authoritativeWriteReadAvailable) {
          const coordinated = await invokeCoordinatedRpc<{ root?: AgendaSubmission }>({
            operation: "setup_update",
            rootId: capturedRootId,
            versionNo: prevMeta.business_version,
            targetId: capturedRootId,
            expectedRevision: prevRevStr,
            logicalInput: buildUpdatePayload("FIXED"),
            buildArgs: (nowIso) => ({ updates: buildUpdatePayload(nowIso) }),
          });
          if (!coordinated.envelope.ok) {
            throw new Error(
              coordinated.envelope.code === "UNKNOWN_COMMIT"
                ? msgCopy.saveUnknownCommit
                : coordinated.envelope.message,
            );
          }
          coordinatedHandle = coordinated;
          rpcAckEnvelope = coordinated.envelope;
        } else {
          await convayAuth.applyAgendaBatch([
            {
              entity_key: "bms.agenda",
              action: "update",
              record_id: capturedRootId,
              expected_revision: requireLegacyNumericRevision(capturedRootId),
              payload: buildUpdatePayload(new Date().toISOString()),
            },
          ]);
        }

        return await runWithCoordinatedAck(coordinatedHandle, async () => {
          if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
            return { verified: false, value: false };
          }

          const readback = await fetchAuthoritativeAgendaTree(capturedRootId, {
            expectedVersionNo: prevMeta.business_version,
            deferRevisionRecord: true,
          });
          if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
            return { verified: false, value: false };
          }

          assertRevisionAdvancedOrCorrelatedNoop(
            coordinatedHandle?.capturedExpectedRevision ?? prevRevStr,
            readback.revisions.get(capturedRootId),
            rpcAckEnvelope,
          );
          const readbackRec = readback.root as unknown as Record<string, unknown>;
          const readbackMeta = readAgendaStudioMetadata(readback.root);
          const expectedFields: Record<string, unknown> = {
            agenda_title: trimmedTitle,
            agenda_reference: expectedReference,
            governance_body_id: setupValues.governance_body_id || "",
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
            estimated_duration: expectedDuration,
            preferred_meeting_date: setupValues.preferred_meeting_date,
            proposed_decision: setupValues.proposed_decision.trim(),
            financial_impact: setupValues.financial_impact.trim(),
            background_summary: setupValues.summary.trim(),
          };
          for (const [k, v] of Object.entries(expectedFields)) {
            if (!areValuesDeeplyCanonicalEqual(v, readbackRec[k], k)) {
              throw new Error(msgCopy.saveConflictOrStale);
            }
          }
          const expectedToIds = setupTo.map((r) => `${r.user_id}:${r.kind}`).join(",");
          const actualToIds = readbackMeta.recipients_to.map((r) => `${r.user_id}:${r.kind}`).join(",");
          const expectedCcIds = setupCc.map((r) => `${r.user_id}:${r.kind}`).join(",");
          const actualCcIds = readbackMeta.recipients_cc.map((r) => `${r.user_id}:${r.kind}`).join(",");
          if (
            expectedToIds !== actualToIds ||
            expectedCcIds !== actualCcIds ||
            readbackMeta.template_confirmed !== false ||
            readbackMeta.template_confirmed_sha256 !== null ||
            readbackMeta.template_confirmed_revision !== null
          ) {
            throw new Error(msgCopy.saveConflictOrStale);
          }

          recordAuthoritativeRevisions(readback.revisions);
          await registry.refresh?.();
          if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
            return { verified: true, value: false };
          }
          invalidateTemplateConfirmationLocally(capturedRootId, updatedMeta.business_version);
          setSetupDirty(false);
          setSendSubject(updatedMeta.subject);
          setSendMessage(updatedMeta.message);
          toast.success(nextStage === "register" ? msgCopy.draftSaved : "Setup saved.");
          setStage(nextStage);
          return { verified: true, value: true };
        });
      }

      // Guard against duplicate drafts on retry within the same open Create modal
      const id =
        pendingCreateDraftIdRef.current ??
        generateId("AGD", registry.items.map((a) => a.agenda_id));
      pendingCreateDraftIdRef.current = id;
      const reqId = setupCreateReqIdRef.current ?? createStudioRequestId();
      setupCreateReqIdRef.current = reqId;

      const normalizedConf = normalizeConfidentialityForWrite(setupValues.confidentiality);
      const trimmedTitle = setupValues.title.trim();
      const expectedReference = setupValues.reference.trim() || id;
      const expectedDuration = agendaDurationPayload(setupValues.duration_mins);
      const expectedOwnerId = setupValues.owner_user_id || currentUser.id;
      const expectedPurpose = setupValues.purpose || "For Discussion";
      const defaultSubject = buildDefaultAgendaSubject(trimmedTitle);
      const timelineId = `TL-CREATED-${id}`;

      const buildCreatePayload = (nowIso: string) => {
        const initialTimeline: AgendaTimelineEvent = {
          id: timelineId,
          version_number: 1,
          actor_id: currentUser.id,
          actor_name: currentUser.name,
          actor_role: currentUser.designation,
          actor_capacity: "maker",
          action: "created_draft",
          status_from: "",
          status_to: "Draft",
          note: `Created Agenda v1 with ${setupTo.length} approver(s) and ${setupCc.length} CC recipient(s)`,
          server_time: nowIso,
        };
        const initialMeta = createDefaultStudioMetadata({
          business_version: 1,
          recipients_to: setupTo,
          recipients_cc: setupCc,
          subject: defaultSubject,
          timeline: [initialTimeline],
        });
        return {
          id,
          agenda_id: id,
          agenda_title: trimmedTitle,
          agenda_reference: expectedReference,
          governance_body_id: setupValues.governance_body_id || "",
          committee: setupValues.committee,
          meeting_type: setupValues.meeting_type,
          agenda_category: setupValues.agenda_category,
          submitting_division: setupValues.submitting_division.trim(),
          submitted_by: currentUser.name,
          created_by: currentUser.id,
          presenter_user_id: setupValues.presenter_user_id,
          owner_user_id: expectedOwnerId,
          background_summary: setupValues.summary.trim(),
          description: "",
          purpose: expectedPurpose,
          confidentiality: normalizedConf,
          priority: setupValues.priority,
          voting_required: setupValues.voting_required,
          estimated_duration: expectedDuration,
          preferred_meeting_date: setupValues.preferred_meeting_date,
          proposed_decision: setupValues.proposed_decision.trim(),
          financial_impact: setupValues.financial_impact.trim(),
          meeting_id: "",
          meeting_title: "",
          submission_date: "",
          approval_status: "Draft",
          created_at: nowIso,
          updated_at: nowIso,
          agenda_level: 1,
          display_order: parentCount + 1,
          agenda_studio: initialMeta,
        };
      };

      let verifiedRootId = id;
      let coordinatedHandle: Awaited<ReturnType<typeof invokeCoordinatedRpc>> | undefined;
      if (backendCapabilities.authoritativeWriteReadAvailable) {
        const coordinated = await invokeCoordinatedRpc<{ root?: AgendaSubmission }>({
          operation: "setup_create",
          rootId: id,
          versionNo: 1,
          targetId: id,
          expectedRevision: null,
          forceRetryRequestId: reqId,
          logicalInput: {
            id,
            title: trimmedTitle,
            reference: expectedReference,
            governance_body_id: setupValues.governance_body_id || "",
            committee: setupValues.committee,
            meeting_type: setupValues.meeting_type,
            agenda_category: setupValues.agenda_category,
            submitting_division: setupValues.submitting_division.trim(),
            presenter_user_id: setupValues.presenter_user_id,
            owner_user_id: expectedOwnerId,
            purpose: expectedPurpose,
            priority: setupValues.priority,
            confidentiality: normalizedConf,
            voting_required: setupValues.voting_required,
            estimated_duration: expectedDuration,
            preferred_meeting_date: setupValues.preferred_meeting_date,
            proposed_decision: setupValues.proposed_decision.trim(),
            financial_impact: setupValues.financial_impact.trim(),
            summary: setupValues.summary.trim(),
            recipients_to: setupTo,
            recipients_cc: setupCc,
          },
          buildArgs: (nowIso) => ({ agenda: buildCreatePayload(nowIso) }),
        });
        setupCreateReqIdRef.current = coordinated.requestId;
        if (!coordinated.envelope.ok) {
          // Rev08 A1: Never clear UNKNOWN_COMMIT or invent rejection; invokeCoordinatedRpc already
          // preserved unknown_commit or cleared authoritative definitive noncommit.
          throw new Error(
            coordinated.envelope.code === "UNKNOWN_COMMIT"
              ? msgCopy.saveUnknownCommit
              : coordinated.envelope.message,
          );
        }
        coordinatedHandle = coordinated;
        const serverAssignedRootId =
          coordinated.envelope.root_id || coordinated.envelope.data?.root?.id;
        if (serverAssignedRootId && typeof serverAssignedRootId === "string" && serverAssignedRootId.trim()) {
          verifiedRootId = serverAssignedRootId.trim();
          coordinated.bindAssignedRootId(verifiedRootId);
        }
      } else {
        const saved = await registry.add(buildCreatePayload(new Date().toISOString()) as never);
        if (saved !== true) {
          throw new Error("Agenda was not saved by SQL. Verify permissions or connection and retry.");
        }
      }

      // Rev08 A1: Complete verification ONLY AFTER authoritative readback proves maker, status,
      // fields, recipients, and lossless decimal revision >= 1 (eliminates premature completion).
      return await runWithCoordinatedAck(coordinatedHandle, async () => {
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: false, value: false };
        }

        const readback = await fetchAuthoritativeAgendaTree(verifiedRootId, {
          expectedVersionNo: 1,
          deferRevisionRecord: true,
        });
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: false, value: false };
        }

        const readbackMeta = readAgendaStudioMetadata(readback.root);
        const readbackMaker = (readback.root as { created_by?: string }).created_by;
        const readbackRec = readback.root as unknown as Record<string, unknown>;
        const expectedToIds = setupTo.map((r) => `${r.user_id}:${r.kind}`).join(",");
        const actualToIds = readbackMeta.recipients_to.map((r) => `${r.user_id}:${r.kind}`).join(",");
        const expectedCcIds = setupCc.map((r) => `${r.user_id}:${r.kind}`).join(",");
        const actualCcIds = readbackMeta.recipients_cc.map((r) => `${r.user_id}:${r.kind}`).join(",");
        const createdRev = readback.revisions.get(verifiedRootId);
        const expectedCreatedFields: Record<string, unknown> = {
          agenda_title: trimmedTitle,
          agenda_reference: expectedReference,
          governance_body_id: setupValues.governance_body_id || "",
          committee: setupValues.committee,
          meeting_type: setupValues.meeting_type,
          agenda_category: setupValues.agenda_category,
          submitting_division: setupValues.submitting_division.trim(),
          submitted_by: currentUser.name,
          owner_user_id: expectedOwnerId,
          presenter_user_id: setupValues.presenter_user_id,
          background_summary: setupValues.summary.trim(),
          purpose: expectedPurpose,
          confidentiality: normalizedConf,
          priority: setupValues.priority,
          voting_required: setupValues.voting_required,
          estimated_duration: expectedDuration,
          preferred_meeting_date: setupValues.preferred_meeting_date,
          proposed_decision: setupValues.proposed_decision.trim(),
          financial_impact: setupValues.financial_impact.trim(),
        };
        const allCreatedFieldsValid = Object.entries(expectedCreatedFields).every(([k, v]) =>
          areValuesDeeplyCanonicalEqual(v, readbackRec[k], k),
        );

        if (
          readback.root.id !== verifiedRootId ||
          readbackMaker !== currentUser.id ||
          readback.root.approval_status !== "Draft" ||
          readbackMeta.business_version !== 1 ||
          !allCreatedFieldsValid ||
          expectedToIds !== actualToIds ||
          expectedCcIds !== actualCcIds ||
          !createdRev ||
          compareRevisionDecimalStrings(createdRev, "1") < 0
        ) {
          throw new Error(msgCopy.saveConflictOrStale);
        }

        recordAuthoritativeRevisions(readback.revisions);
        await registry.refresh?.();
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: true, value: false };
        }

        pendingCreateDraftIdRef.current = null;
        setupCreateReqIdRef.current = null;
        setSetupDirty(false);
        setActiveRootId(verifiedRootId);
        setSelectedItemId(verifiedRootId);
        setSendSubject(defaultSubject);
        setSendMessage("");
        setSendCoverDirty(false);
        setSaveStatusState("saved");
        toast.success(nextStage === "register" ? msgCopy.draftSaved : "Agenda draft created.");
        setStage(nextStage);
        return { verified: true, value: true };
      });
    } catch (error) {
      if (actorEpochRef.current === startActorEpoch && rootSwitchEpochRef.current === startRootEpoch) {
        toast.error(error instanceof Error ? error.message : "Failed to save agenda setup.");
      }
      return false;
    } finally {
      writeInFlight.current = false;
      setSaving(false);
    }
  };

  // ── Builder Mutations ───────────────────────────────────────────────────────

  const invalidateTemplateConfirmationOps = (now: string) => {
    if (!activeRoot || !persistedStudioMeta.template_confirmed) return [];
    return [
      {
        entity_key: "bms.agenda" as const,
        action: "update" as const,
        record_id: activeRoot.id,
        expected_revision: requireLegacyNumericRevision(activeRoot.id),
        payload: {
          agenda_studio: createDefaultStudioMetadata({
            ...persistedStudioMeta,
            template_confirmed: false,
            template_confirmed_sha256: null,
            template_confirmed_revision: null,
          }),
          updated_at: now,
        },
      },
    ];
  };

  const handleAddItem = async (targetParentId: string) => {
    if (!activeRoot || saving || writeInFlight.current) return;
    const startActorEpoch = actorEpochRef.current;
    const startRootEpoch = rootSwitchEpochRef.current;
    const capturedRootId = activeRoot.id;
    const capturedRoot = activeRoot;
    const capturedMeta = persistedStudioMeta;
    const path = agendaBuilderPath(targetParentId, registry.items);
    const actorScope = deriveActorScopeForAgenda(
      capturedRoot,
      currentUser.id,
      currentUser.name,
      access,
      capturedMeta,
    );
    if (!actorScope.canEditDraft || !path || path[0]?.id !== capturedRootId || path.length > 2 || !agendaBuilderCanEdit(path)) {
      toast.error("Only editable Level 1 or Level 2 parents can hold new items (max 3 levels).");
      return;
    }

    writeInFlight.current = true;
    setSaving(true);
    try {
      const sibs = agendaBuilderSiblings(targetParentId, registry.items);
      const priorSiblingIds = sibs.map((s) => s.id);
      const nextOrder = Math.max(0, ...sibs.map((s) => s.display_order ?? 0)) + 1;
      const newId = generateId("AGD", registry.items.map((a) => a.agenda_id));
      const newTitle = path.length === 1 ? `Topic ${nextOrder}` : `Sub-item ${nextOrder}`;
      const expectedOwnerId = capturedRoot.owner_user_id ?? currentUser.id;
      const expectedLevel = path.length + 1;
      const expectedConf = normalizeConfidentialityForWrite(capturedRoot.confidentiality ?? "Internal");
      const prevRootRevStr = requireDecimalRevision(capturedRootId);

      const buildItemPayload = (nowIso: string) => ({
        id: newId,
        agenda_id: newId,
        agenda_title: newTitle,
        agenda_reference: newId,
        description: "",
        meeting_id: "",
        meeting_title: "",
        committee: "",
        meeting_type: "",
        agenda_category: capturedRoot.agenda_category || "Governance",
        submitted_by: currentUser.name,
        created_by: currentUser.id,
        owner_user_id: expectedOwnerId,
        presenter_user_id: "",
        submitting_division: "",
        purpose: "For Discussion",
        priority: "Normal",
        confidentiality: expectedConf,
        estimated_duration: "15 min",
        voting_required: "No",
        submission_date: "",
        approval_status: "Draft",
        created_at: nowIso,
        updated_at: nowIso,
        parent_agenda_id: targetParentId,
        agenda_level: expectedLevel,
        display_order: nextOrder,
      });

      let rpcAckEnvelope: { ok: true; status?: string | null; revision?: string | null } | undefined;
      let coordinatedHandle: Awaited<ReturnType<typeof invokeCoordinatedRpc<{ item?: AgendaSubmission }>>> | undefined;
      if (backendCapabilities.authoritativeWriteReadAvailable) {
        const coordinated = await invokeCoordinatedRpc<{ item?: AgendaSubmission }>({
          operation: "item_mutate",
          rootId: capturedRootId,
          versionNo: capturedMeta.business_version,
          targetId: newId,
          expectedRevision: prevRootRevStr,
          logicalInput: {
            sub_action: "add",
            targetParentId,
            newId,
            newTitle,
            expectedOrder: nextOrder,
            expectedLevel,
          },
          buildArgs: (nowIso) => ({
            sub_action: "add",
            item: buildItemPayload(nowIso),
            invalidate_template_confirmed: true,
          }),
        });
        if (!coordinated.envelope.ok) {
          throw new Error(
            coordinated.envelope.code === "UNKNOWN_COMMIT"
              ? msgCopy.saveUnknownCommit
              : coordinated.envelope.message,
          );
        }
        coordinatedHandle = coordinated;
        rpcAckEnvelope = coordinated.envelope;
      } else {
        const now = new Date().toISOString();
        const saved = await registry.add(buildItemPayload(now) as never);
        if (saved !== true) throw new Error("New agenda item was not saved by SQL.");
        const invOps = invalidateTemplateConfirmationOps(now);
        if (invOps.length > 0) {
          await convayAuth.applyAgendaBatch(invOps);
        }
      }

      await runWithCoordinatedAck(coordinatedHandle, async () => {
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: false, value: undefined };
        }

        const authTree = await fetchAuthoritativeAgendaTree(capturedRootId, {
          expectedVersionNo: capturedMeta.business_version,
          deferRevisionRecord: true,
        });
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: false, value: undefined };
        }

        assertRevisionAdvancedOrCorrelatedNoop(
          coordinatedHandle?.capturedExpectedRevision ?? prevRootRevStr,
          authTree.revisions.get(capturedRootId),
          rpcAckEnvelope,
        );
        const createdRow = authTree.items.find((r) => r.id === newId);
        const activeAtParent = authTree.items.filter(
          (r) => r.parent_agenda_id === targetParentId && r.approval_status !== "Archived" && !r.archived_at,
        );
        const freshRootMeta = readAgendaStudioMetadata(authTree.root);
        const tplClearedOk =
          !capturedMeta.template_confirmed ||
          (!freshRootMeta.template_confirmed &&
            freshRootMeta.template_confirmed_sha256 === null &&
            freshRootMeta.template_confirmed_revision === null);
        if (
          !createdRow ||
          createdRow.parent_agenda_id !== targetParentId ||
          (createdRow.agenda_level ?? expectedLevel) !== expectedLevel ||
          (createdRow.display_order ?? nextOrder) !== nextOrder ||
          (createdRow.agenda_title ?? "").trim() !== newTitle ||
          createdRow.owner_user_id !== expectedOwnerId ||
          ((createdRow as { created_by?: string }).created_by ?? currentUser.id) !== currentUser.id ||
          createdRow.purpose !== "For Discussion" ||
          !priorSiblingIds.every((sid) => activeAtParent.some((r) => r.id === sid)) ||
          !tplClearedOk
        ) {
          throw new Error(msgCopy.saveConflictOrStale);
        }

        recordAuthoritativeRevisions(authTree.revisions);
        invalidateTemplateConfirmationLocally(capturedRootId, capturedMeta.business_version);
        await registry.refresh?.();
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: true, value: undefined };
        }
        setSelectedItemId(newId);
        setSaveStatusState("saved");
        return { verified: true, value: undefined };
      });
    } catch (error) {
      if (actorEpochRef.current === startActorEpoch && rootSwitchEpochRef.current === startRootEpoch) {
        toast.error(error instanceof Error ? error.message : "Could not add agenda item.");
      }
    } finally {
      writeInFlight.current = false;
      setSaving(false);
    }
  };

  const handleRenameItem = async (itemId: string, nextTitle: string) => {
    if (saving || writeInFlight.current) return;
    const trimmedTitle = nextTitle.trim();
    if (!trimmedTitle) {
      toast.error("Agenda item title cannot be empty.");
      return;
    }
    const startActorEpoch = actorEpochRef.current;
    const startRootEpoch = rootSwitchEpochRef.current;
    const targetRootId = activeRoot?.id ?? itemId;
    const existingRow = registry.items.find((r) => r.id === itemId);
    const path = agendaBuilderPath(itemId, registry.items);
    if (activeRoot) {
      const actorScope = deriveActorScopeForAgenda(
        activeRoot,
        currentUser.id,
        currentUser.name,
        access,
        persistedStudioMeta,
      );
      if (!actorScope.canEditDraft || !path || path[0]?.id !== activeRoot.id || !agendaBuilderCanEdit(path)) {
        toast.error(msgCopy.saveConflictOrStale);
        return;
      }
    }

    writeInFlight.current = true;
    setSaving(true);
    try {
      const capturedRootId = activeRoot?.id ?? null;
      const capturedMeta = persistedStudioMeta;
      const origParentId = existingRow?.parent_agenda_id ?? "";
      const origDisplayOrder = existingRow?.display_order;
      const prevItemRevStr = requireDecimalRevision(itemId);
      const prevRootRevStr = capturedRootId ? requireDecimalRevision(capturedRootId) : prevItemRevStr;

      let rpcAckEnvelope: { ok: true; status?: string | null; revision?: string | null } | undefined;
      let coordinatedHandle: Awaited<ReturnType<typeof invokeCoordinatedRpc>> | undefined;
      if (backendCapabilities.authoritativeWriteReadAvailable && capturedRootId) {
        const coordinated = await invokeCoordinatedRpc({
          operation: "item_mutate",
          rootId: capturedRootId,
          versionNo: capturedMeta.business_version,
          targetId: itemId,
          expectedRevision: prevItemRevStr,
          logicalInput: { sub_action: "rename", item_id: itemId, agenda_title: trimmedTitle },
          buildArgs: () => ({
            sub_action: "rename",
            item_id: itemId,
            agenda_title: trimmedTitle,
            invalidate_template_confirmed: true,
          }),
        });
        if (!coordinated.envelope.ok) {
          throw new Error(
            coordinated.envelope.code === "UNKNOWN_COMMIT"
              ? msgCopy.saveUnknownCommit
              : coordinated.envelope.message,
          );
        }
        coordinatedHandle = coordinated;
        rpcAckEnvelope = coordinated.envelope;
      } else {
        const now = new Date().toISOString();
        const ops = [
          {
            entity_key: "bms.agenda" as const,
            action: "update" as const,
            record_id: itemId,
            expected_revision: requireLegacyNumericRevision(itemId),
            payload: { agenda_title: trimmedTitle, updated_at: now },
          },
          ...(itemId !== capturedRootId ? invalidateTemplateConfirmationOps(now) : []),
        ];
        if (itemId === capturedRootId && capturedMeta.template_confirmed) {
          ops[0].payload = {
            ...ops[0].payload,
            agenda_studio: createDefaultStudioMetadata({
              ...capturedMeta,
              template_confirmed: false,
              template_confirmed_sha256: null,
              template_confirmed_revision: null,
            }),
          } as typeof ops[0]["payload"];
        }
        await convayAuth.applyAgendaBatch(ops);
      }

      await runWithCoordinatedAck(coordinatedHandle, async () => {
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: false, value: undefined };
        }

        const authTree = await fetchAuthoritativeAgendaTree(targetRootId, {
          expectedVersionNo: capturedRootId ? capturedMeta.business_version : undefined,
          deferRevisionRecord: true,
        });
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: false, value: undefined };
        }

        assertRevisionAdvancedOrCorrelatedNoop(
          coordinatedHandle?.capturedExpectedRevision ?? prevItemRevStr,
          authTree.revisions.get(itemId),
          rpcAckEnvelope,
        );
        if (capturedRootId && capturedMeta.template_confirmed) {
          assertRevisionAdvancedOrCorrelatedNoop(prevRootRevStr, authTree.revisions.get(capturedRootId), rpcAckEnvelope);
          const freshRootMeta = readAgendaStudioMetadata(authTree.root);
          if (
            freshRootMeta.template_confirmed ||
            freshRootMeta.template_confirmed_sha256 !== null ||
            freshRootMeta.template_confirmed_revision !== null
          ) {
            throw new Error(msgCopy.saveConflictOrStale);
          }
        }
        const renamedRow = authTree.items.find((r) => r.id === itemId);
        if (
          !renamedRow ||
          (renamedRow.agenda_title ?? "").trim() !== trimmedTitle ||
          (existingRow && (renamedRow.parent_agenda_id ?? "") !== origParentId) ||
          (origDisplayOrder !== undefined && renamedRow.display_order !== origDisplayOrder)
        ) {
          throw new Error(msgCopy.saveConflictOrStale);
        }
        recordAuthoritativeRevisions(authTree.revisions);
        await registry.refresh?.();
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: true, value: undefined };
        }
        setSaveStatusState("saved");
        return { verified: true, value: undefined };
      });
    } catch (error) {
      if (actorEpochRef.current === startActorEpoch && rootSwitchEpochRef.current === startRootEpoch) {
        toast.error(error instanceof Error ? error.message : "Rename was not saved.");
        await registry.refresh?.().catch(() => undefined);
      }
    } finally {
      writeInFlight.current = false;
      setSaving(false);
    }
  };

  const handleDuplicateItem = async (itemId: string) => {
    if (!activeRoot || saving || writeInFlight.current) return;
    const startActorEpoch = actorEpochRef.current;
    const startRootEpoch = rootSwitchEpochRef.current;
    const capturedRootId = activeRoot.id;
    const capturedRoot = activeRoot;
    const capturedMeta = persistedStudioMeta;
    const item = registry.items.find((a) => a.id === itemId);
    if (!item || !item.parent_agenda_id) return;
    const parentPath = agendaBuilderPath(item.parent_agenda_id, registry.items);
    const actorScope = deriveActorScopeForAgenda(
      capturedRoot,
      currentUser.id,
      currentUser.name,
      access,
      capturedMeta,
    );
    if (!actorScope.canEditDraft || !parentPath || parentPath[0]?.id !== capturedRootId || !agendaBuilderCanEdit(parentPath)) {
      return;
    }

    writeInFlight.current = true;
    setSaving(true);
    try {
      const prevRootRevStr = requireDecimalRevision(capturedRootId);
      const sibs = agendaBuilderSiblings(item.parent_agenda_id, registry.items);
      const priorSiblingIds = sibs.map((s) => s.id);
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
        (d) => d.approval_status !== "Archived" && !d.archived_at,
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
        nowIso: string,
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
        created_at: nowIso,
        updated_at: nowIso,
      });

      const buildOps = (nowIso: string) => [
        {
          entity_key: "bms.agenda",
          action: "create" as const,
          payload: buildClonePayload(
            item,
            dupRootId,
            item.parent_agenda_id!,
            nextOrder,
            `${item.agenda_title} (Copy)`,
            nowIso,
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
            nowIso,
          ),
        })),
      ];

      let rpcAckEnvelope: { ok: true; status?: string | null; revision?: string | null } | undefined;
      let coordinatedHandle: Awaited<ReturnType<typeof invokeCoordinatedRpc>> | undefined;
      if (backendCapabilities.authoritativeWriteReadAvailable) {
        const coordinated = await invokeCoordinatedRpc({
          operation: "item_mutate",
          rootId: capturedRootId,
          versionNo: capturedMeta.business_version,
          targetId: `${itemId}->${dupRootId}`,
          expectedRevision: prevRootRevStr,
          logicalInput: {
            sub_action: "duplicate",
            item_id: itemId,
            dupRootId,
            descendantIds: childSubtree.map((d) => idRemap.get(d.id)!),
          },
          buildArgs: (nowIso) => ({
            sub_action: "duplicate",
            item_id: itemId,
            operations: buildOps(nowIso),
            invalidate_template_confirmed: true,
          }),
        });
        if (!coordinated.envelope.ok) {
          throw new Error(
            coordinated.envelope.code === "UNKNOWN_COMMIT"
              ? msgCopy.saveUnknownCommit
              : coordinated.envelope.message,
          );
        }
        coordinatedHandle = coordinated;
        rpcAckEnvelope = coordinated.envelope;
      } else {
        const now = new Date().toISOString();
        await convayAuth.applyBatch(buildOps(now));
        const invOps = invalidateTemplateConfirmationOps(now);
        if (invOps.length > 0) {
          await convayAuth.applyAgendaBatch(invOps);
        }
      }

      await runWithCoordinatedAck(coordinatedHandle, async () => {
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: false, value: undefined };
        }

        const authTree = await fetchAuthoritativeAgendaTree(capturedRootId, {
          expectedVersionNo: capturedMeta.business_version,
          deferRevisionRecord: true,
        });
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: false, value: undefined };
        }

        assertRevisionAdvancedOrCorrelatedNoop(
          coordinatedHandle?.capturedExpectedRevision ?? prevRootRevStr,
          authTree.revisions.get(capturedRootId),
          rpcAckEnvelope,
        );
        const dupRoot = authTree.items.find((r) => r.id === dupRootId);
        const origRow = authTree.items.find((r) => r.id === item.id && r.approval_status !== "Archived" && !r.archived_at);
        const activeSibsAtParent = authTree.items.filter(
          (r) => r.parent_agenda_id === item.parent_agenda_id && r.approval_status !== "Archived" && !r.archived_at,
        );
        if (
          !dupRoot ||
          !origRow ||
          !priorSiblingIds.every((sid) => activeSibsAtParent.some((r) => r.id === sid)) ||
          dupRoot.parent_agenda_id !== item.parent_agenda_id ||
          dupRoot.display_order !== nextOrder ||
          (dupRoot.agenda_title ?? "").trim() !== `${item.agenda_title} (Copy)`.trim() ||
          !areCanonicalHtmlEquivalent(item.description ?? "", dupRoot.description ?? "") ||
          dupRoot.purpose !== item.purpose ||
          dupRoot.owner_user_id !== item.owner_user_id
        ) {
          throw new Error(msgCopy.saveConflictOrStale);
        }

        for (let idx = 0; idx < childSubtree.length; idx++) {
          const srcDesc = childSubtree[idx];
          const expectedDescId = idRemap.get(srcDesc.id)!;
          const expectedParentId = idRemap.get(srcDesc.parent_agenda_id ?? item.id) ?? dupRootId;
          const expectedOrder = srcDesc.display_order ?? idx + 1;
          const srvDesc = authTree.items.find((r) => r.id === expectedDescId);
          if (
            !srvDesc ||
            srvDesc.parent_agenda_id !== expectedParentId ||
            (srvDesc.agenda_level ?? srcDesc.agenda_level) !== srcDesc.agenda_level ||
            srvDesc.display_order !== expectedOrder ||
            (srvDesc.agenda_title ?? "").trim() !== (srcDesc.agenda_title ?? "").trim() ||
            !areCanonicalHtmlEquivalent(srcDesc.description ?? "", srvDesc.description ?? "") ||
            srvDesc.purpose !== srcDesc.purpose ||
            srvDesc.owner_user_id !== srcDesc.owner_user_id
          ) {
            throw new Error(msgCopy.saveConflictOrStale);
          }
        }

        const freshRootMeta = readAgendaStudioMetadata(authTree.root);
        if (
          capturedMeta.template_confirmed &&
          (freshRootMeta.template_confirmed ||
            freshRootMeta.template_confirmed_sha256 !== null ||
            freshRootMeta.template_confirmed_revision !== null)
        ) {
          throw new Error(msgCopy.saveConflictOrStale);
        }

        recordAuthoritativeRevisions(authTree.revisions);
        await registry.refresh?.();
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: true, value: undefined };
        }
        setSelectedItemId(dupRootId);
        setSaveStatusState("saved");
        toast.success(
          childSubtree.length > 0
            ? `Duplicated item with ${childSubtree.length} nested sub-item(s).`
            : "Item duplicated.",
        );
        return { verified: true, value: undefined };
      });
    } catch (error) {
      if (actorEpochRef.current === startActorEpoch && rootSwitchEpochRef.current === startRootEpoch) {
        toast.error(error instanceof Error ? error.message : "Could not duplicate item.");
        await registry.refresh?.().catch(() => undefined);
      }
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
    const startActorEpoch = actorEpochRef.current;
    const startRootEpoch = rootSwitchEpochRef.current;
    const capturedRoot = activeRoot;
    const capturedRootId = capturedRoot?.id ?? null;
    const capturedMeta = persistedStudioMeta;

    if (capturedRoot && capturedRootId) {
      const actorScope = deriveActorScopeForAgenda(
        capturedRoot,
        currentUser.id,
        currentUser.name,
        access,
        capturedMeta,
      );
      const allBelongToRoot = plan.updates.every((u) => {
        if (!u.parent_agenda_id) return false;
        const itemPath = agendaBuilderPath(u.id, registry.items);
        const parentPath = agendaBuilderPath(u.parent_agenda_id, registry.items);
        return itemPath?.[0]?.id === capturedRootId && parentPath?.[0]?.id === capturedRootId;
      });
      if (!actorScope.canEditDraft || !allBelongToRoot) {
        toast.error(msgCopy.saveConflictOrStale);
        return;
      }
    }

    writeInFlight.current = true;
    setSaving(true);
    try {
      const priorRevs = new Map<string, string>();
      for (const u of plan.updates) {
        priorRevs.set(u.id, requireDecimalRevision(u.id));
      }
      const prevRootRevStr = capturedRootId ? requireDecimalRevision(capturedRootId) : null;

      let rpcAckEnvelope: { ok: true; status?: string | null; revision?: string | null } | undefined;
      let coordinatedHandle: Awaited<ReturnType<typeof invokeCoordinatedRpc>> | undefined;
      if (backendCapabilities.authoritativeWriteReadAvailable && capturedRootId) {
        const coordinated = await invokeCoordinatedRpc({
          operation: "item_mutate",
          rootId: capturedRootId,
          versionNo: capturedMeta.business_version,
          targetId: plan.updates.map((u) => u.id).join(","),
          expectedRevision: prevRootRevStr,
          logicalInput: { sub_action: "reorder", updates: plan.updates },
          buildArgs: () => ({
            sub_action: "reorder",
            updates: plan.updates,
            invalidate_template_confirmed: true,
          }),
        });
        if (!coordinated.envelope.ok) {
          throw new Error(
            coordinated.envelope.code === "UNKNOWN_COMMIT"
              ? msgCopy.saveUnknownCommit
              : coordinated.envelope.message,
          );
        }
        coordinatedHandle = coordinated;
        rpcAckEnvelope = coordinated.envelope;
      } else {
        const now = new Date().toISOString();
        const moveOps = plan.updates.map((u) => ({
          entity_key: "bms.agenda" as const,
          action: "update" as const,
          record_id: u.id,
          expected_revision: requireLegacyNumericRevision(u.id),
          payload: {
            parent_agenda_id: u.parent_agenda_id,
            agenda_level: u.agenda_level,
            display_order: u.display_order,
            updated_at: now,
          },
        }));
        await convayAuth.applyAgendaBatch([...moveOps, ...invalidateTemplateConfirmationOps(now)]);
      }

      await runWithCoordinatedAck(coordinatedHandle, async () => {
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: false, value: undefined };
        }

        if (capturedRootId) {
          const authTree = await fetchAuthoritativeAgendaTree(capturedRootId, {
            expectedVersionNo: capturedMeta.business_version,
            deferRevisionRecord: true,
          });
          if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
            return { verified: false, value: undefined };
          }

          if (prevRootRevStr) {
            assertRevisionAdvancedOrCorrelatedNoop(
              coordinatedHandle?.capturedExpectedRevision ?? prevRootRevStr,
              authTree.revisions.get(capturedRootId),
              rpcAckEnvelope,
            );
          }
          for (const u of plan.updates) {
            const serverRow = authTree.items.find((r) => r.id === u.id);
            if (
              !serverRow ||
              serverRow.parent_agenda_id !== u.parent_agenda_id ||
              serverRow.agenda_level !== u.agenda_level ||
              serverRow.display_order !== u.display_order
            ) {
              throw new Error(msgCopy.saveConflictOrStale);
            }
            assertRevisionAdvancedOrCorrelatedNoop(priorRevs.get(u.id)!, authTree.revisions.get(u.id), rpcAckEnvelope);
          }

          const affectedParents = new Set(plan.updates.map((u) => u.parent_agenda_id));
          for (const parentId of affectedParents) {
            const children = authTree.items.filter(
              (r) => r.parent_agenda_id === parentId && r.approval_status !== "Archived" && !r.archived_at,
            );
            const seenOrders = new Set<number>();
            for (const child of children) {
              const ord = child.display_order ?? 0;
              if (seenOrders.has(ord)) {
                throw new Error(msgCopy.saveConflictOrStale);
              }
              seenOrders.add(ord);
            }
          }
          const freshRootMeta = readAgendaStudioMetadata(authTree.root);
          if (
            capturedMeta.template_confirmed &&
            (freshRootMeta.template_confirmed ||
              freshRootMeta.template_confirmed_sha256 !== null ||
              freshRootMeta.template_confirmed_revision !== null)
          ) {
            throw new Error(msgCopy.saveConflictOrStale);
          }
          recordAuthoritativeRevisions(authTree.revisions);
        }

        await registry.refresh?.();
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: true, value: undefined };
        }
        setSaveStatusState("saved");
        return { verified: true, value: undefined };
      });
    } catch (error) {
      if (actorEpochRef.current === startActorEpoch && rootSwitchEpochRef.current === startRootEpoch) {
        toast.error(error instanceof Error ? error.message : "Hierarchy reorder was not saved.");
        await registry.refresh?.().catch(() => undefined);
      }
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
    const startActorEpoch = actorEpochRef.current;
    const startRootEpoch = rootSwitchEpochRef.current;

    const item = registry.items.find((a) => a.id === id);
    const path = agendaBuilderPath(id, registry.items);
    if (!item || !activeRoot || !path || path[0]?.id !== activeRoot.id || path.length < 2 || !agendaBuilderCanEdit(path)) {
      toast.error("Only editable child items can be removed.");
      return;
    }
    const capturedRootId = activeRoot.id;
    const capturedMeta = persistedStudioMeta;
    const actorScope = deriveActorScopeForAgenda(
      activeRoot,
      currentUser.id,
      currentUser.name,
      access,
      capturedMeta,
    );
    if (!actorScope.canEditDraft) {
      toast.error(msgCopy.saveConflictOrStale);
      return;
    }
    if (agendaBuilderHasChildren(id, registry.items)) {
      toast.error("Remove child sub-items before removing this section.");
      return;
    }

    const expectedRemainingActiveIds = [
      capturedRootId,
      ...activeDescendants
        .filter((d) => d.id !== id && d.approval_status !== "Archived" && !d.archived_at)
        .map((d) => d.id),
    ];

    writeInFlight.current = true;
    setSaving(true);
    try {
      const linked = linkReg.items.filter((l) => l.agenda_id === id || l.agenda_id === item.agenda_id);
      const unaffectedLinkIds = linkReg.items
        .filter(
          (l) =>
            l.agenda_id !== id &&
            l.agenda_id !== item.agenda_id &&
            expectedRemainingActiveIds.includes(l.agenda_id),
        )
        .map((l) => l.id);
      const revStr = requireDecimalRevision(id);
      const prevRootRevStr = requireDecimalRevision(capturedRootId);
      const linkRevs = linked.map((l) => ({
        recordId: l.id,
        expectedRevision: linkReg.getRevision?.(l.id) ?? 0,
      }));
      if (linkRevs.some((l) => l.expectedRevision < 1)) {
        throw new Error("Document link revisions are stale. Refresh and retry.");
      }

      let rpcAckEnvelope: { ok: true; status?: string | null; revision?: string | null } | undefined;
      let coordinatedHandle: Awaited<ReturnType<typeof invokeCoordinatedRpc>> | undefined;
      if (backendCapabilities.authoritativeWriteReadAvailable) {
        const coordinated = await invokeCoordinatedRpc({
          operation: "item_mutate",
          rootId: capturedRootId,
          versionNo: capturedMeta.business_version,
          targetId: id,
          expectedRevision: revStr,
          logicalInput: { sub_action: "remove", item_id: id, linkIds: linkRevs.map((l) => l.recordId) },
          buildArgs: () => ({
            sub_action: "remove",
            item_id: id,
            link_revisions: linkRevs,
            invalidate_template_confirmed: true,
          }),
        });
        if (!coordinated.envelope.ok) {
          throw new Error(
            coordinated.envelope.code === "UNKNOWN_COMMIT"
              ? msgCopy.saveUnknownCommit
              : coordinated.envelope.message,
          );
        }
        coordinatedHandle = coordinated;
        rpcAckEnvelope = coordinated.envelope;
      } else {
        await convayAuth.deleteAgendaChild(id, requireLegacyNumericRevision(id), linkRevs);
        const invOps = invalidateTemplateConfirmationOps(new Date().toISOString());
        if (invOps.length > 0) {
          await convayAuth.applyAgendaBatch(invOps);
        }
      }

      // Rev08 A1/A3: Complete verification ONLY after authoritative readback proves item absent,
      // remaining items & unaffected links preserved, staged attachments cleaned, and template confirmation cleared.
      // NEVER clear the coordinator slot in catch/finally!
      await runWithCoordinatedAck(coordinatedHandle, async () => {
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: false, value: undefined };
        }

        const authTree = await fetchAuthoritativeAgendaTree(capturedRootId, {
          expectedVersionNo: capturedMeta.business_version,
          deferRevisionRecord: true,
        });
        const freshLinks = await fetchAuthoritativeDocLinks(capturedRootId, authTree.links);
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: false, value: undefined };
        }

        assertRevisionAdvancedOrCorrelatedNoop(prevRootRevStr, authTree.revisions.get(capturedRootId), rpcAckEnvelope);
        const stillActive = authTree.items.find((r) => r.id === id && r.approval_status !== "Archived" && !r.archived_at);
        if (stillActive) {
          throw new Error(msgCopy.saveConflictOrStale);
        }
        for (const remId of expectedRemainingActiveIds) {
          const present = authTree.items.find((r) => r.id === remId && r.approval_status !== "Archived" && !r.archived_at);
          if (!present) {
            throw new Error(msgCopy.saveConflictOrStale);
          }
        }
        if (freshLinks.some((l) => l.agenda_id === id || l.agenda_id === item.agenda_id)) {
          throw new Error(msgCopy.saveConflictOrStale);
        }
        if (!unaffectedLinkIds.every((lid) => freshLinks.some((l) => l.id === lid))) {
          throw new Error(msgCopy.saveConflictOrStale);
        }
        const freshMeta = readAgendaStudioMetadata(authTree.root);
        if ((freshMeta.staged_attachments ?? []).some((s) => s.agenda_id === id)) {
          throw new Error(msgCopy.saveConflictOrStale);
        }
        if (
          capturedMeta.template_confirmed &&
          (freshMeta.template_confirmed ||
            freshMeta.template_confirmed_sha256 !== null ||
            freshMeta.template_confirmed_revision !== null)
        ) {
          throw new Error(msgCopy.saveConflictOrStale);
        }

        recordAuthoritativeRevisions(authTree.revisions);
        await Promise.all([registry.refresh?.(), linkReg.refresh?.()]);
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: true, value: undefined };
        }
        if (selectedItemId === id) setSelectedItemId(capturedRootId);
        toast.success("Agenda item removed.");
        return { verified: true, value: undefined };
      });
    } catch (error) {
      if (actorEpochRef.current === startActorEpoch && rootSwitchEpochRef.current === startRootEpoch) {
        toast.error(error instanceof Error ? error.message : "Failed to remove item.");
        await registry.refresh?.().catch(() => undefined);
      }
    } finally {
      writeInFlight.current = false;
      setSaving(false);
    }
  };

  const handleSaveItemFields = async (itemId: string, patch: Record<string, unknown>): Promise<boolean> => {
    if (saving || writeInFlight.current) return false;
    const startActorEpoch = actorEpochRef.current;
    const startRootEpoch = rootSwitchEpochRef.current;
    const capturedRoot = activeRoot;
    const capturedRootId = capturedRoot?.id ?? null;
    const capturedMeta = persistedStudioMeta;
    const targetRootId = capturedRootId ?? itemId;
    const businessVer = capturedMeta.business_version;
    const preSaveMetaGen = capturedRootId
      ? composerManager.getMetaGeneration(capturedRootId, businessVer, itemId, composerScope)
      : 0;
    const preSaveWriteGen =
      capturedRootId && Object.prototype.hasOwnProperty.call(patch, "description")
        ? composerManager.getWriteGeneration(capturedRootId, businessVer, itemId, composerScope)
        : 0;

    if (capturedRoot && capturedRootId) {
      const actorScope = deriveActorScopeForAgenda(
        capturedRoot,
        currentUser.id,
        currentUser.name,
        access,
        capturedMeta,
      );
      const path = agendaBuilderPath(itemId, registry.items);
      if (!actorScope.canEditDraft || !EDITABLE_STATUSES.has(capturedRoot.approval_status) || !path || path[0]?.id !== capturedRootId) {
        toast.error(msgCopy.saveConflictOrStale);
        return false;
      }
    }

    writeInFlight.current = true;
    setSaving(true);
    setSaveStatusState("saving");
    try {
      const isTemplateConfirmationPatch =
        Object.keys(patch).length === 1 && Object.prototype.hasOwnProperty.call(patch, "agenda_studio");
      const shouldInvalidateTpl = Boolean(
        capturedRootId && !isTemplateConfirmationPatch && capturedMeta.template_confirmed,
      );
      const prevRevStr = requireDecimalRevision(itemId);
      const prevRootRevStr = capturedRootId ? requireDecimalRevision(capturedRootId) : prevRevStr;

      const buildOps = (nowIso: string, forRpc: boolean) => {
        const ops: Array<{
          entity_key: "bms.agenda";
          action: "update";
          record_id: string;
          expected_revision: number | string;
          payload: Record<string, unknown>;
        }> = [
          {
            entity_key: "bms.agenda" as const,
            action: "update" as const,
            record_id: itemId,
            expected_revision: forRpc ? prevRevStr : requireLegacyNumericRevision(itemId),
            payload: {
              ...patch,
              ...(itemId === capturedRootId && shouldInvalidateTpl
                ? {
                    agenda_studio: createDefaultStudioMetadata({
                      ...capturedMeta,
                      template_confirmed: false,
                      template_confirmed_sha256: null,
                      template_confirmed_revision: null,
                    }),
                  }
                : {}),
              updated_at: nowIso,
            },
          },
        ];
        if (capturedRootId && itemId !== capturedRootId && shouldInvalidateTpl) {
          ops.push({
            entity_key: "bms.agenda" as const,
            action: "update" as const,
            record_id: capturedRootId,
            expected_revision: forRpc ? prevRootRevStr : requireLegacyNumericRevision(capturedRootId),
            payload: {
              agenda_studio: createDefaultStudioMetadata({
                ...capturedMeta,
                template_confirmed: false,
                template_confirmed_sha256: null,
                template_confirmed_revision: null,
              }),
              updated_at: nowIso,
            },
          });
        }
        return ops;
      };

      const rpcReturnedById = new Map<string, AgendaSubmission>();
      let rpcAckEnvelope: { ok: true; status?: string | null; revision?: string | null } | undefined;
      let coordinatedHandle: Awaited<ReturnType<typeof invokeCoordinatedRpc<{ items?: AgendaSubmission[] }>>> | undefined;
      if (backendCapabilities.authoritativeWriteReadAvailable && capturedRootId) {
        const coordinated = await invokeCoordinatedRpc<{ items?: AgendaSubmission[] }>({
          operation: "draft_save_batch",
          rootId: capturedRootId,
          versionNo: businessVer,
          targetId: itemId,
          expectedRevision: prevRootRevStr,
          logicalInput: { itemId, prevRevStr, patch },
          buildArgs: (nowIso) => ({ operations: buildOps(nowIso, true) }),
        });
        if (!coordinated.envelope.ok) {
          throw new Error(
            coordinated.envelope.code === "UNKNOWN_COMMIT"
              ? msgCopy.saveUnknownCommit
              : coordinated.envelope.message,
          );
        }
        coordinatedHandle = coordinated;
        rpcAckEnvelope = coordinated.envelope;
        for (const row of coordinated.envelope.data?.items ?? []) {
          if (row?.id) rpcReturnedById.set(row.id, row);
        }
      } else {
        await convayAuth.applyAgendaBatch(
          buildOps(new Date().toISOString(), false) as Array<{
            entity_key: "bms.agenda";
            action: "update";
            record_id: string;
            expected_revision: number;
            payload: Record<string, unknown>;
          }>,
        );
      }

      return await runWithCoordinatedAck(coordinatedHandle, async () => {
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: false, value: false };
        }

        const authTree = await fetchAuthoritativeAgendaTree(targetRootId, {
          expectedVersionNo: capturedRootId ? businessVer : undefined,
          deferRevisionRecord: true,
        });
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: false, value: false };
        }

        const serverRow = authTree.items.find((r) => r.id === itemId);
        if (!serverRow) {
          throw new Error(msgCopy.saveConflictOrStale);
        }
        assertRevisionAdvancedOrCorrelatedNoop(prevRevStr, authTree.revisions.get(itemId), rpcAckEnvelope);
        if (shouldInvalidateTpl && capturedRootId) {
          assertRevisionAdvancedOrCorrelatedNoop(
            coordinatedHandle?.capturedExpectedRevision ?? prevRootRevStr,
            authTree.revisions.get(capturedRootId),
            rpcAckEnvelope,
          );
        }

        const serverRec = serverRow as unknown as Record<string, unknown>;
        for (const [k, v] of Object.entries(patch)) {
          const sv = serverRec[k];
          if (k === "description") {
            const expectedHtml = String(v ?? "");
            const serverHtml = String(sv ?? "");
            const rpcRow = rpcReturnedById.get(itemId);
            const canonicalMatches = areCanonicalHtmlEquivalent(expectedHtml, serverHtml);
            const correlatedNormalizedMatches =
              Boolean(rpcRow) &&
              areCanonicalHtmlEquivalent(expectedHtml, rpcRow?.description ?? "") &&
              normalizeComparableHtml(serverHtml) === normalizeComparableHtml(rpcRow?.description ?? "");
            if (!canonicalMatches && !correlatedNormalizedMatches) {
              throw new Error(msgCopy.saveConflictOrStale);
            }
          } else if (!areValuesDeeplyCanonicalEqual(v, sv, k)) {
            throw new Error(msgCopy.saveConflictOrStale);
          }
        }
        if (shouldInvalidateTpl) {
          const srvRootMeta = readAgendaStudioMetadata(authTree.root);
          if (
            srvRootMeta.template_confirmed ||
            srvRootMeta.template_confirmed_sha256 !== null ||
            srvRootMeta.template_confirmed_revision !== null
          ) {
            throw new Error(msgCopy.saveConflictOrStale);
          }
        }

        recordAuthoritativeRevisions(authTree.revisions);
        await registry.refresh?.();
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: true, value: false };
        }

        let newerInFlight = false;
        if (capturedRootId) {
          if (Object.prototype.hasOwnProperty.call(patch, "description")) {
            if (composerManager.getWriteGeneration(capturedRootId, businessVer, itemId, composerScope) === preSaveWriteGen) {
              composerManager.setDraft(
                {
                  agendaId: capturedRootId,
                  versionNumber: businessVer,
                  itemId,
                  mode: "write",
                  userId: composerScope.userId,
                  tenantId: composerScope.tenantId,
                },
                serverRow.description ?? "",
              );
            } else {
              newerInFlight = true;
            }
          }
          if (composerManager.getMetaGeneration(capturedRootId, businessVer, itemId, composerScope) === preSaveMetaGen) {
            composerManager.clearPendingMetaPatchForItem(capturedRootId, businessVer, itemId, composerScope);
          } else {
            newerInFlight = true;
          }
          setDirtyMetaTick((n) => n + 1);
          if (!isTemplateConfirmationPatch) {
            invalidateTemplateConfirmationLocally(capturedRootId, businessVer);
          }
          const remainingDesc = composerManager.getDirtyWriteItems(capturedRootId, businessVer, authTree.items, composerScope);
          const remainingMeta = composerManager.getAllPendingMetaPatches(
            capturedRootId,
            businessVer,
            authTree.items.map((i) => i.id),
            composerScope,
          );
          const stillDirty = newerInFlight || remainingDesc.length > 0 || remainingMeta.size > 0 || sendCoverDirty;
          setDirtyComposer(remainingDesc.length > 0);
          setSaveStatusState(stillDirty ? "unsaved" : "saved");
        } else {
          setSaveStatusState("saved");
        }
        setActionError(null);
        setValidationFocus((prev) => (prev && prev.itemId === itemId ? null : prev));
        return { verified: true, value: true };
      });
    } catch (error) {
      if (actorEpochRef.current === startActorEpoch && rootSwitchEpochRef.current === startRootEpoch) {
        setSaveStatusState("failed");
        const msg = error instanceof Error ? error.message : msgCopy.saveUnknownCommit;
        setActionError(msg);
        toast.error(msg);
      }
      return false;
    } finally {
      writeInFlight.current = false;
      setSaving(false);
    }
  };

  const handleSaveDescription = async (itemId: string, sanitizedHtml: string): Promise<boolean> => {
    const ok = await handleSaveItemFields(itemId, { description: sanitizedHtml });
    if (ok) {
      setValidationFocus(null);
      toast.success(msgCopy.descriptionSaved);
    }
    return ok;
  };

  // ── Attachments (R2-03 / Rev08 A4 C05 Coordinated Private Staged Upload + A3 Strict Library Pin) ──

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
      const actorScope = deriveActorScopeForAgenda(
        activeRoot,
        currentUser.id,
        currentUser.name,
        access,
        persistedStudioMeta,
      );
      if (!actorScope.canEditDraft || !path || path[0]?.id !== activeRoot.id || !agendaBuilderCanEdit(path)) {
        const msg = "Reopen this agenda before modifying attachments.";
        toast.error(msg);
        return { ok: false, error: msg };
      }
      if (docInFlight.current) {
        return { ok: false, error: "Another attachment operation is in progress." };
      }

      const startActorEpoch = actorEpochRef.current;
      const startRootEpoch = rootSwitchEpochRef.current;
      const capturedRootId = activeRoot.id;
      const capturedMeta = persistedStudioMeta;
      const expectedRevision = getDecimalRevision(capturedRootId);
      if (!expectedRevision) {
        const msg = msgCopy.saveConflictOrStale;
        toast.error(msg);
        return { ok: false, error: msg };
      }

      const trustedOrigins = backendCapabilities.trustedStorageOrigins;
      const requireExpiry = backendCapabilities.signedUrlRequiresExpiry !== false;

      docInFlight.current = true;
      setDocBusy(true);
      setUploadProgressPct(0);
      const abortCtrl = new AbortController();
      uploadAbortRef.current = abortCtrl;

      try {
        const mimeType = file.type || "application/octet-stream";
        const fileBytes = await readFileBytes(file);
        const fileSha256 = await computeSha256Hex(fileBytes);
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { ok: false, cancelled: true, error: msgCopy.privateUploadCancelled };
        }

        const scopeUploadKey = `${currentUser.id}::${activeTenantId}::${capturedRootId}::v${capturedMeta.business_version}::${targetAgendaId}::${fileSha256}`;
        const existingRec = stagedUploadRecoveryRef.current.get(scopeUploadKey);
        const rec = {
          reserveReqId: options?.retryRequestId ?? existingRec?.reserveReqId ?? createStudioRequestId(),
          completeReqId: existingRec?.completeReqId ?? createStudioRequestId(),
          linkReqId: existingRec?.linkReqId ?? createStudioRequestId(),
          uploadId: existingRec?.uploadId,
          storagePath: existingRec?.storagePath,
          expiresAt: existingRec?.expiresAt,
          uploadUrl: existingRec?.uploadUrl,
          reserved: existingRec?.reserved ?? false,
          reserveAttempted: existingRec?.reserveAttempted ?? Boolean(options?.retryRequestId),
          putDone: existingRec?.putDone ?? false,
          completed: existingRec?.completed ?? false,
          linked: existingRec?.linked ?? false,
          completeExpectedRev: existingRec?.completeExpectedRev,
          linkExpectedRev: existingRec?.linkExpectedRev,
          linkedFromComplete: existingRec?.linkedFromComplete ?? false,
          expectedLinkId: existingRec?.expectedLinkId,
          initialRootRev: existingRec?.initialRootRev ?? expectedRevision,
        };
        stagedUploadRecoveryRef.current.set(scopeUploadKey, rec);

        // If URL previously expired or origin no longer allowed before PUT completed, reserve fresh target safely
        if (
          rec.reserved &&
          !rec.putDone &&
          (!validateSignedTransferUrl(rec.uploadUrl ?? "", trustedOrigins) ||
            !validateSignedTransferUrlExpiry(rec.expiresAt, Date.now(), requireExpiry))
        ) {
          rec.reserved = false;
          rec.reserveAttempted = false;
          rec.reserveReqId = createStudioRequestId();
          rec.uploadUrl = undefined;
          rec.expiresAt = undefined;
        }

        let currentRev = rec.initialRootRev ?? expectedRevision;

        // Phase 1 (Rev08 A4): Coordinated `attachment_reserve`
        if (!rec.reserved || !rec.uploadId || !rec.uploadUrl) {
          const shouldPreLookup = Boolean(options?.retryRequestId || rec.reserveAttempted);
          rec.reserveAttempted = true;
          const coordinatedReserve = await invokeCoordinatedRpc<{
            upload_id?: string;
            staged_attachment_id?: string;
            attachment_id?: string;
            upload_url?: string;
            storage_path?: string;
            storage_object_path?: string;
            expires_at?: string;
          }>({
            operation: "attachment_reserve",
            rootId: capturedRootId,
            versionNo: capturedMeta.business_version,
            targetId: `${targetAgendaId}::${fileSha256}::reserve`,
            expectedRevision: currentRev,
            forceRetryRequestId: rec.reserveReqId,
            lookupBeforeFirstDispatch: shouldPreLookup,
            signal: abortCtrl.signal,
            logicalInput: {
              phase: "reserve",
              item_id: targetAgendaId,
              file_name: file.name,
              mime_type: mimeType,
              bytes: file.size,
              sha256: fileSha256,
            },
            buildArgs: () => ({
              item_id: targetAgendaId,
              file_name: file.name,
              mime_type: mimeType,
              bytes: file.size,
              sha256: fileSha256,
            }),
          });
          if (!coordinatedReserve.envelope.ok) {
            throw new Error(
              coordinatedReserve.envelope.code === "UNKNOWN_COMMIT"
                ? msgCopy.saveUnknownCommit
                : coordinatedReserve.envelope.message || "Failed to reserve private upload slot.",
            );
          }

          if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
            coordinatedReserve.preserveAwaitingVerification();
            return { ok: false, cancelled: true, error: msgCopy.privateUploadCancelled };
          }

          const reserved = coordinatedReserve.envelope;
          const uid =
            reserved.data.upload_id ??
            reserved.data.staged_attachment_id ??
            reserved.data.attachment_id;
          if (!uid) {
            coordinatedReserve.preserveAwaitingVerification();
            throw new Error("Private upload staging did not return an upload identifier.");
          }
          const uUrl = reserved.data.upload_url ?? "";
          if (!validateSignedTransferUrl(uUrl, trustedOrigins)) {
            stagedUploadRecoveryRef.current.delete(scopeUploadKey);
            coordinatedReserve.releasePolicyBlockedSlot();
            throw new Error(msgCopy.signedUrlPolicyBlocked);
          }
          if (!validateSignedTransferUrlExpiry(reserved.data.expires_at, Date.now(), requireExpiry)) {
            stagedUploadRecoveryRef.current.delete(scopeUploadKey);
            coordinatedReserve.releasePolicyBlockedSlot();
            throw new Error("Signed upload URL is expired or malformed. Please retry.");
          }
          rec.uploadId = uid;
          rec.uploadUrl = uUrl;
          rec.expiresAt = reserved.data.expires_at;
          rec.storagePath = reserved.data.storage_path ?? reserved.data.storage_object_path ?? "";
          rec.reserved = true;
          const resRev = toRevisionDecimalString(reserved.revision);
          if (resRev) currentRev = resRev;
          // Phase 1 invariant satisfied (valid upload_id + policy-checked signed URL & expiry);
          // release Phase 1 coordinator lock so direct PUT and Phase 2 can proceed.
          coordinatedReserve.completeVerification();
        }

        // Direct signed-URL PUT with origin, expiry, MIME, size, and redirect:"error" enforcement
        if (!rec.putDone) {
          await uploadBytesToSignedUrl({
            uploadUrl: rec.uploadUrl!,
            bytes: fileBytes,
            mimeType,
            expiresAt: rec.expiresAt,
            trustedOrigins,
            requireExpiry,
            signal: abortCtrl.signal,
            onProgress: (pct) => setUploadProgressPct(pct),
          });
          rec.putDone = true;
        }

        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { ok: false, cancelled: true, error: msgCopy.privateUploadCancelled };
        }

        // Phase 2 (Rev08 A4): Coordinated `attachment_complete`
        let finalCoordinatedHandle:
          | {
              completeVerification: () => void;
              preserveAwaitingVerification: () => void;
              capturedExpectedRevision: string | null;
            }
          | undefined;
        let rpcAckResult: { ok: true; status?: string | null; revision?: string | null } | undefined;

        if (!rec.completed || rec.linkedFromComplete) {
          const completeRev = rec.completeExpectedRev ?? currentRev;
          rec.completeExpectedRev = completeRev;
          const coordinatedComplete = await invokeCoordinatedRpc<{
            upload_id?: string;
            staged_attachment_id?: string;
            linked?: boolean;
            link_id?: string;
          }>({
            operation: "attachment_complete",
            rootId: capturedRootId,
            versionNo: capturedMeta.business_version,
            targetId: `${targetAgendaId}::${rec.uploadId}::complete`,
            expectedRevision: completeRev,
            forceRetryRequestId: rec.completeReqId,
            signal: abortCtrl.signal,
            logicalInput: {
              phase: "complete",
              upload_id: rec.uploadId,
              item_id: targetAgendaId,
              file_name: file.name,
              mime_type: mimeType,
              bytes: file.size,
              sha256: fileSha256,
              storage_path: rec.storagePath ?? "",
            },
            buildArgs: () => ({
              upload_id: rec.uploadId,
              item_id: targetAgendaId,
              file_name: file.name,
              mime_type: mimeType,
              bytes: file.size,
              sha256: fileSha256,
              storage_path: rec.storagePath ?? "",
            }),
          });
          if (!coordinatedComplete.envelope.ok) {
            throw new Error(
              coordinatedComplete.envelope.code === "UNKNOWN_COMMIT"
                ? msgCopy.saveUnknownCommit
                : coordinatedComplete.envelope.message || "Failed to finalize staged upload.",
            );
          }

          if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
            coordinatedComplete.preserveAwaitingVerification();
            return { ok: false, cancelled: true, error: msgCopy.privateUploadCancelled };
          }

          const completedEnv = coordinatedComplete.envelope;
          rec.completed = true;
          rec.linkedFromComplete = (completedEnv.data as { linked?: boolean }).linked === true;
          rec.expectedLinkId = (completedEnv.data as { link_id?: string }).link_id ?? rec.expectedLinkId;
          const compRev = toRevisionDecimalString(completedEnv.revision);
          if (compRev) currentRev = compRev;
          rpcAckResult = completedEnv;

          if (rec.linkedFromComplete) {
            // Complete already performed link: hold lock open through authoritative readback verification
            finalCoordinatedHandle = coordinatedComplete;
          } else {
            // Phase 2 invariant satisfied; release Phase 2 lock so Phase 3 (`attachment_link`) can acquire lock
            coordinatedComplete.completeVerification();
          }
        }

        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          finalCoordinatedHandle?.preserveAwaitingVerification();
          return { ok: false, cancelled: true, error: msgCopy.privateUploadCancelled };
        }

        // Phase 3 (Rev08 A4): Coordinated `attachment_link` (also resumes ACK verification without redispatch on retry!)
        if (!rec.linkedFromComplete && !rec.linked) {
          const linkRev = rec.linkExpectedRev ?? (getDecimalRevision(capturedRootId) ?? currentRev);
          rec.linkExpectedRev = linkRev;
          const coordinatedLink = await invokeCoordinatedRpc<{
            link_id?: string;
            upload_id?: string;
          }>({
            operation: "attachment_link",
            rootId: capturedRootId,
            versionNo: capturedMeta.business_version,
            targetId: `${targetAgendaId}::${rec.uploadId}::link`,
            expectedRevision: linkRev,
            forceRetryRequestId: rec.linkReqId,
            signal: abortCtrl.signal,
            logicalInput: {
              phase: "link",
              upload_id: rec.uploadId,
              item_id: targetAgendaId,
            },
            buildArgs: () => ({
              upload_id: rec.uploadId,
              item_id: targetAgendaId,
              invalidate_template_confirmed: true,
            }),
          });
          if (!coordinatedLink.envelope.ok) {
            throw new Error(
              coordinatedLink.envelope.code === "UNKNOWN_COMMIT"
                ? msgCopy.saveUnknownCommit
                : coordinatedLink.envelope.message || "Failed to link private staged upload to draft.",
            );
          }
          rec.expectedLinkId = coordinatedLink.envelope.data.link_id ?? rec.expectedLinkId;
          rpcAckResult = coordinatedLink.envelope;
          finalCoordinatedHandle = coordinatedLink;
        }

        // Rev08 A4: Authoritative readback confirming exact upload_id, link_id, sha256, bytes,
        // mime_type, target item, revision advance, and cleared template confirmation BEFORE completing lock!
        return await runWithCoordinatedAck<{
          ok: boolean;
          uploadId?: string;
          error?: string;
          cancelled?: boolean;
        }>(finalCoordinatedHandle, async () => {
          if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
            return { verified: false, value: { ok: false, cancelled: true, error: msgCopy.privateUploadCancelled } };
          }

          const readback = await fetchAuthoritativeAgendaTree(capturedRootId, {
            expectedVersionNo: capturedMeta.business_version,
            deferRevisionRecord: true,
          });
          if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
            return { verified: false, value: { ok: false, cancelled: true, error: msgCopy.privateUploadCancelled } };
          }

          assertRevisionAdvancedOrCorrelatedNoop(
            rec.initialRootRev ?? expectedRevision,
            readback.revisions.get(capturedRootId),
            rpcAckResult,
          );
          const freshMeta = readAgendaStudioMetadata(readback.root);
          const pinnedInDraft = (freshMeta.staged_attachments ?? []).some(
            (att) =>
              att.agenda_id === targetAgendaId &&
              att.origin === "staged" &&
              att.upload_id === rec.uploadId &&
              (!rec.expectedLinkId || att.link_id === rec.expectedLinkId) &&
              att.sha256 === fileSha256 &&
              att.bytes === file.size &&
              att.mime_type === mimeType,
          );
          if (!pinnedInDraft) {
            rec.linked = false;
            throw new Error(msgCopy.privateUploadNoPinConfirmed);
          }
          if (
            capturedMeta.template_confirmed &&
            (freshMeta.template_confirmed ||
              freshMeta.template_confirmed_sha256 !== null ||
              freshMeta.template_confirmed_revision !== null)
          ) {
            throw new Error(msgCopy.saveConflictOrStale);
          }

          recordAuthoritativeRevisions(readback.revisions);
          await Promise.all([registry.refresh?.(), linkReg.refresh?.()]);
          if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
            return { verified: true, value: { ok: false, cancelled: true, error: msgCopy.privateUploadCancelled } };
          }

          rec.linked = true;
          stagedUploadRecoveryRef.current.delete(scopeUploadKey);
          setUploadProgressPct(100);
          toast.success(msgCopy.privateUploadSuccess);
          return { verified: true, value: { ok: true, uploadId: rec.uploadId } };
        });
      } catch (error) {
        // Rev08 A4: NEVER wipe stagedUploadRecoveryRef state in catch!
        // Preserving reserve/put/complete/link state ensures retries resume at the exact unfinished/unverified phase
        // without duplicate reserve or duplicate signed PUT.
        if (abortCtrl.signal.aborted) {
          toast.info(msgCopy.privateUploadCancelled);
          return { ok: false, cancelled: true, error: msgCopy.privateUploadCancelled };
        }
        const msg = error instanceof Error ? error.message : "Failed to upload staged document.";
        if (actorEpochRef.current === startActorEpoch && rootSwitchEpochRef.current === startRootEpoch) {
          toast.error(msg);
        }
        return { ok: false, error: msg };
      } finally {
        uploadAbortRef.current = null;
        setUploadProgressPct(null);
        docInFlight.current = false;
        setDocBusy(false);
      }
    },
    [
      access,
      activeRoot,
      activeTenantId,
      assertRevisionAdvancedOrCorrelatedNoop,
      backendCapabilities.privateUploadStagingAvailable,
      backendCapabilities.signedUrlRequiresExpiry,
      backendCapabilities.trustedStorageOrigins,
      currentUser.id,
      currentUser.name,
      fetchAuthoritativeAgendaTree,
      getDecimalRevision,
      invokeCoordinatedRpc,
      linkReg,
      msgCopy.privateUploadCancelled,
      msgCopy.privateUploadNoPinConfirmed,
      msgCopy.privateUploadSuccess,
      msgCopy.privateUploadUnavailable,
      msgCopy.saveConflictOrStale,
      msgCopy.saveUnknownCommit,
      msgCopy.signedUrlPolicyBlocked,
      persistedStudioMeta,
      recordAuthoritativeRevisions,
      registry,
      runWithCoordinatedAck,
    ],
  );

  const handleUnlinkStagedAttachment = useCallback(
    async (itemId: string, linkId: string, uploadId: string): Promise<boolean> => {
      if (!activeRoot || docInFlight.current) return false;
      const startActorEpoch = actorEpochRef.current;
      const startRootEpoch = rootSwitchEpochRef.current;
      const capturedRootId = activeRoot.id;
      const capturedMeta = persistedStudioMeta;
      const path = agendaBuilderPath(itemId, registry.items);
      const actorScope = deriveActorScopeForAgenda(
        activeRoot,
        currentUser.id,
        currentUser.name,
        access,
        capturedMeta,
      );
      if (!actorScope.canEditDraft || !path || path[0]?.id !== capturedRootId || !agendaBuilderCanEdit(path)) {
        toast.error("Reopen this agenda before modifying attachments.");
        return false;
      }
      if (!backendCapabilities.privateUploadStagingAvailable) {
        toast.error(msgCopy.privateUploadUnavailable);
        return false;
      }
      const expectedRevision = getDecimalRevision(capturedRootId);
      if (!expectedRevision) {
        toast.error(msgCopy.saveConflictOrStale);
        return false;
      }
      const survivingSiblingStagedIds = (capturedMeta.staged_attachments ?? [])
        .filter((att) => !(att.link_id === linkId && att.upload_id === uploadId && att.agenda_id === itemId))
        .map((att) => att.link_id);

      docInFlight.current = true;
      setDocBusy(true);
      try {
        const coordinated = await invokeCoordinatedRpc<{ unlinked?: boolean }>({
          operation: "attachment_unlink",
          rootId: capturedRootId,
          versionNo: capturedMeta.business_version,
          targetId: `${itemId}::${linkId}`,
          expectedRevision,
          logicalInput: { item_id: itemId, link_id: linkId, upload_id: uploadId },
          buildArgs: () => ({
            item_id: itemId,
            link_id: linkId,
            upload_id: uploadId,
            invalidate_template_confirmed: true,
          }),
        });
        if (!coordinated.envelope.ok) {
          throw new Error(
            coordinated.envelope.code === "UNKNOWN_COMMIT"
              ? msgCopy.saveUnknownCommit
              : coordinated.envelope.message || "Could not remove private staged attachment.",
          );
        }

        return await runWithCoordinatedAck(coordinated, async () => {
          if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
            return { verified: false, value: false };
          }
          const readback = await fetchAuthoritativeAgendaTree(capturedRootId, {
            expectedVersionNo: capturedMeta.business_version,
            deferRevisionRecord: true,
          });
          if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
            return { verified: false, value: false };
          }
          assertRevisionAdvancedOrCorrelatedNoop(
            coordinated.capturedExpectedRevision ?? expectedRevision,
            readback.revisions.get(capturedRootId),
            coordinated.envelope.ok ? coordinated.envelope : undefined,
          );
          const freshMeta = readAgendaStudioMetadata(readback.root);
          const remaining = freshMeta.staged_attachments ?? [];
          const stillLinked = remaining.some(
            (att) => att.link_id === linkId && att.upload_id === uploadId && att.agenda_id === itemId,
          );
          const siblingsPreserved = survivingSiblingStagedIds.every((sid) =>
            remaining.some((att) => att.link_id === sid),
          );
          const tplClearedOk =
            !capturedMeta.template_confirmed ||
            (!freshMeta.template_confirmed &&
              freshMeta.template_confirmed_sha256 === null &&
              freshMeta.template_confirmed_revision === null);
          if (stillLinked || !siblingsPreserved || !tplClearedOk) {
            throw new Error(msgCopy.saveConflictOrStale);
          }
          recordAuthoritativeRevisions(readback.revisions);
          await registry.refresh?.();
          if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
            return { verified: true, value: false };
          }
          toast.success(msgCopy.stagedUnlinked);
          return { verified: true, value: true };
        });
      } catch (error) {
        if (actorEpochRef.current === startActorEpoch && rootSwitchEpochRef.current === startRootEpoch) {
          toast.error(error instanceof Error ? error.message : "Could not remove private staged attachment.");
        }
        return false;
      } finally {
        docInFlight.current = false;
        setDocBusy(false);
      }
    },
    [
      access,
      activeRoot,
      assertRevisionAdvancedOrCorrelatedNoop,
      backendCapabilities.privateUploadStagingAvailable,
      currentUser.id,
      currentUser.name,
      fetchAuthoritativeAgendaTree,
      getDecimalRevision,
      invokeCoordinatedRpc,
      msgCopy.privateUploadUnavailable,
      msgCopy.saveConflictOrStale,
      msgCopy.saveUnknownCommit,
      msgCopy.stagedUnlinked,
      persistedStudioMeta,
      recordAuthoritativeRevisions,
      registry,
      runWithCoordinatedAck,
    ],
  );

  const handlePreviewStagedAttachment = useCallback(
    async (uploadId: string, fileName: string): Promise<{ ok: boolean; downloadUrl?: string; error?: string }> => {
      if (!activeRoot) return { ok: false, error: "No active agenda selected." };
      if (!backendCapabilities.privateUploadStagingAvailable) {
        toast.error(msgCopy.privateUploadUnavailable);
        return { ok: false, error: msgCopy.privateUploadUnavailable };
      }
      const startActorEpoch = actorEpochRef.current;
      const startRootEpoch = rootSwitchEpochRef.current;
      const trustedOrigins = backendCapabilities.trustedStorageOrigins;
      const requireExpiry = backendCapabilities.signedUrlRequiresExpiry !== false;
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
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { ok: false, error: msgCopy.saveConflictOrStale };
        }
        const downloadUrl = res.data.download_url ?? "";
        if (!validateSignedTransferUrl(downloadUrl, trustedOrigins)) {
          throw new Error(msgCopy.signedUrlPolicyBlocked);
        }
        if (!validateSignedTransferUrlExpiry(res.data.expires_at, Date.now(), requireExpiry)) {
          throw new Error("Signed download URL is expired or malformed.");
        }
        return { ok: true, downloadUrl };
      } catch (error) {
        const msg = error instanceof Error ? error.message : "Could not open private attachment.";
        if (actorEpochRef.current === startActorEpoch && rootSwitchEpochRef.current === startRootEpoch) {
          toast.error(msg);
        }
        return { ok: false, error: msg };
      }
    },
    [
      activeRoot,
      backendCapabilities.privateUploadStagingAvailable,
      backendCapabilities.signedUrlRequiresExpiry,
      backendCapabilities.trustedStorageOrigins,
      msgCopy.privateUploadUnavailable,
      msgCopy.saveConflictOrStale,
      msgCopy.signedUrlPolicyBlocked,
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
    const startActorEpoch = actorEpochRef.current;
    const startRootEpoch = rootSwitchEpochRef.current;
    const capturedRoot = activeRoot;
    const capturedRootId = capturedRoot?.id ?? null;
    const capturedMeta = persistedStudioMeta;
    const isStudioTree = Boolean(capturedRoot && isStudioManagedAgendaTree(capturedRoot, registry.items));
    const path = agendaBuilderPath(targetAgendaId, registry.items);
    if (!path || !agendaBuilderCanEdit(path) || (capturedRootId && path[0]?.id !== capturedRootId)) {
      if (reportError) toast.error("Reopen this agenda before modifying attachments.");
      return false;
    }
    if (capturedRoot) {
      const actorScope = deriveActorScopeForAgenda(
        capturedRoot,
        currentUser.id,
        currentUser.name,
        access,
        capturedMeta,
      );
      if (!actorScope.canEditDraft) {
        if (reportError) toast.error(msgCopy.saveConflictOrStale);
        return false;
      }
    }

    // Rev08 A3: On Studio-managed trees, fail closed when C05 atomic RPC or authoritative root revision
    // is unavailable — NEVER fall back to uncoordinated linkReg.add + independent template invalidation!
    const prevRootRevStr = capturedRootId ? getDecimalRevision(capturedRootId) : null;
    if (isStudioTree) {
      if (!backendCapabilities.privateUploadStagingAvailable) {
        if (reportError) toast.error(msgCopy.privateUploadUnavailable);
        return false;
      }
      if (!capturedRootId || !prevRootRevStr) {
        if (reportError) toast.error(msgCopy.saveConflictOrStale);
        return false;
      }
    }

    docInFlight.current = true;
    setDocBusy(true);
    try {
      const catalog = await fetchAuthoritativeLibraryCatalog(capturedRootId);
      if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
        return false;
      }
      const docsList = catalog.documents;
      const versList = catalog.versions;

      // R2-04 / R4-04 / Rev08 A3: Reject missing/archived/cross-tenant docs and require valid explicit or latest finalized version pin
      const docRecord = docsList.find((d) => d.id === docId || d.doc_id === docId);
      if (
        !docRecord ||
        (docRecord as { archived_at?: string }).archived_at ||
        docRecord.approval_status === "Archived"
      ) {
        throw new Error(msgCopy.libraryPinRequired);
      }
      const docTenantId = (docRecord as { tenant_id?: string }).tenant_id;
      if (docTenantId && docTenantId !== activeTenantId) {
        throw new Error(msgCopy.libraryPinRequired);
      }

      let resolvedVersionId: string | undefined;
      let matchedVersion: DocumentVersion | undefined;
      if (explicitVersionId) {
        const pinnedExplicit = resolvePinnedAgendaPreview(docRecord, explicitVersionId, versList);
        if (!pinnedExplicit || pinnedExplicit.archived_at || pinnedExplicit.approval_status === "Archived") {
          throw new Error(msgCopy.libraryPinRequired);
        }
        matchedVersion = pinnedExplicit;
        resolvedVersionId = pinnedExplicit.version_id;
      } else {
        const pin = resolveAgendaAttachmentVersion(docId, docsList, versList);
        const matchedVer = pin.versionId
          ? versList.find((v) => v.version_id === pin.versionId || v.id === pin.versionId)
          : undefined;
        if (!pin.versionId || (matchedVer && (matchedVer.archived_at || matchedVer.approval_status === "Archived"))) {
          throw new Error(msgCopy.libraryPinRequired);
        }
        matchedVersion = matchedVer;
        resolvedVersionId = pin.versionId;
      }

      const verTenantId = (matchedVersion as { tenant_id?: string } | undefined)?.tenant_id;
      if (verTenantId && verTenantId !== activeTenantId) {
        throw new Error(msgCopy.libraryPinRequired);
      }

      if (catalog.fromC05Rpc) {
        const metaVer = matchedVersion as { has_content?: boolean; content_missing?: boolean } | undefined;
        if (metaVer?.content_missing === true || metaVer?.has_content === false) {
          throw new Error(msgCopy.libraryPinRequired);
        }
      } else {
        const content =
          docRecord.content_type === "editor"
            ? await documentContentStore.getEditorContent(docRecord.id, resolvedVersionId)
            : await documentContentStore.getOriginalFile(docRecord.id, resolvedVersionId);
        if (content === null) {
          throw new Error(msgCopy.libraryPinRequired);
        }
      }

      const preLinks = await fetchAuthoritativeDocLinks(capturedRootId);
      if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
        return false;
      }

      // R2-04: Dedupe strictly by exact (agenda_id, document_id, document_version_id) tuple
      if (
        preLinks.some(
          (l) =>
            l.agenda_id === targetAgendaId &&
            l.document_id === docId &&
            (l.document_version_id ?? "") === resolvedVersionId,
        )
      ) {
        if (reportError) toast.info(msgCopy.libraryDuplicatePin);
        return true;
      }

      const existing = preLinks.filter((l) => l.agenda_id === targetAgendaId);
      const existingSiblingIds = preLinks.map((l) => l.id);
      const lid = generateId("ADL", [...linkReg.items.map((l) => l.id), ...existingSiblingIds]);

      let rpcAckEnvelope: { ok: true; status?: string | null; revision?: string | null } | undefined;
      let coordinatedHandle: Awaited<ReturnType<typeof invokeCoordinatedRpc<{ link_id?: string }>>> | undefined;
      if (backendCapabilities.privateUploadStagingAvailable && capturedRootId && prevRootRevStr) {
        const coordinated = await invokeCoordinatedRpc<{ link_id?: string }>({
          operation: "attachment_link",
          rootId: capturedRootId,
          versionNo: capturedMeta.business_version,
          targetId: `${targetAgendaId}::${docId}::${resolvedVersionId}`,
          expectedRevision: prevRootRevStr,
          logicalInput: {
            origin: "library",
            agenda_id: targetAgendaId,
            document_id: docId,
            document_version_id: resolvedVersionId,
          },
          buildArgs: (nowIso) => ({
            origin: "library",
            link_id: lid,
            item_id: targetAgendaId,
            document_id: docId,
            document_version_id: resolvedVersionId,
            linked_at: nowIso,
            linked_by: currentUser.name,
            is_primary: existing.length === 0,
            display_order: existing.length + 1,
            invalidate_template_confirmed: true,
          }),
        });
        if (!coordinated.envelope.ok) {
          throw new Error(
            coordinated.envelope.code === "UNKNOWN_COMMIT"
              ? msgCopy.saveUnknownCommit
              : coordinated.envelope.message || "Document link was not saved in SQL.",
          );
        }
        coordinatedHandle = coordinated;
        rpcAckEnvelope = coordinated.envelope;
      } else {
        // Non-Studio legacy agenda path ONLY (Studio-managed trees already failed closed above)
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
        const invOps = invalidateTemplateConfirmationOps(new Date().toISOString());
        if (invOps.length > 0) {
          await convayAuth.applyAgendaBatch(invOps);
        }
      }

      return await runWithCoordinatedAck(coordinatedHandle, async () => {
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: false, value: false };
        }

        if (prevRootRevStr && rpcAckEnvelope) {
          assertRevisionAdvancedOrCorrelatedNoop(
            coordinatedHandle?.capturedExpectedRevision ?? prevRootRevStr,
            toRevisionDecimalString(rpcAckEnvelope.revision) ?? undefined,
            rpcAckEnvelope,
          );
        }

        const readbackLinks = await fetchAuthoritativeDocLinks(capturedRootId);
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: false, value: false };
        }
        const pinPersisted = readbackLinks.some(
          (l) =>
            l.agenda_id === targetAgendaId &&
            l.document_id === docId &&
            (l.document_version_id ?? "") === resolvedVersionId,
        );
        const siblingsIntact = existingSiblingIds.every((sid) => readbackLinks.some((l) => l.id === sid));
        if (!pinPersisted || !siblingsIntact) {
          throw new Error(msgCopy.saveConflictOrStale);
        }

        if (
          capturedRootId &&
          prevRootRevStr &&
          (backendCapabilities.authoritativeWriteReadAvailable || capturedMeta.template_confirmed)
        ) {
          const readbackTree = await fetchAuthoritativeAgendaTree(capturedRootId, {
            expectedVersionNo: capturedMeta.business_version,
            deferRevisionRecord: true,
          });
          if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
            return { verified: false, value: false };
          }
          assertRevisionAdvancedOrCorrelatedNoop(
            coordinatedHandle?.capturedExpectedRevision ?? prevRootRevStr,
            readbackTree.revisions.get(capturedRootId),
            rpcAckEnvelope,
          );
          const freshRootMeta = readAgendaStudioMetadata(readbackTree.root);
          if (
            capturedMeta.template_confirmed &&
            (freshRootMeta.template_confirmed ||
              freshRootMeta.template_confirmed_sha256 !== null ||
              freshRootMeta.template_confirmed_revision !== null)
          ) {
            throw new Error(msgCopy.saveConflictOrStale);
          }
          recordAuthoritativeRevisions(readbackTree.revisions);
        }

        invalidateTemplateConfirmationLocally(capturedRootId, capturedMeta.business_version);
        await Promise.all([linkReg.refresh?.(), docReg.refresh?.(), versionReg.refresh?.(), registry.refresh?.()]);
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: true, value: false };
        }
        toast.success(msgCopy.libraryAttached);
        return { verified: true, value: true };
      });
    } catch (error) {
      if (reportError && actorEpochRef.current === startActorEpoch && rootSwitchEpochRef.current === startRootEpoch) {
        toast.error(error instanceof Error ? error.message : "Failed to attach document.");
      }
      await Promise.resolve(linkReg.refresh?.()).catch(() => undefined);
      return false;
    } finally {
      docInFlight.current = false;
      setDocBusy(false);
    }
  };

  const unlinkDocWithAck = async (
    targetAgendaId: string,
    docId: string,
    linkId?: string,
    explicitVersionId?: string,
  ) => {
    if (docInFlight.current) return;
    const startActorEpoch = actorEpochRef.current;
    const startRootEpoch = rootSwitchEpochRef.current;
    const capturedRoot = activeRoot;
    const capturedRootId = capturedRoot?.id ?? null;
    const capturedMeta = persistedStudioMeta;
    const isStudioTree = Boolean(capturedRoot && isStudioManagedAgendaTree(capturedRoot, registry.items));

    if (capturedRoot) {
      const actorScope = deriveActorScopeForAgenda(
        capturedRoot,
        currentUser.id,
        currentUser.name,
        access,
        capturedMeta,
      );
      const path = agendaBuilderPath(targetAgendaId, registry.items);
      if (!actorScope.canEditDraft || !path || path[0]?.id !== capturedRoot.id || !agendaBuilderCanEdit(path)) {
        toast.error("Reopen this agenda before modifying attachments.");
        return;
      }
    }

    const prevRootRevStr = capturedRootId ? getDecimalRevision(capturedRootId) : null;
    // Rev08 A3: On Studio-managed trees, fail closed when C05 atomic RPC or authoritative root revision
    // is unavailable — NEVER fall back to uncoordinated linkReg.remove + independent template invalidation!
    if (isStudioTree) {
      if (!backendCapabilities.privateUploadStagingAvailable) {
        toast.error(msgCopy.privateUploadUnavailable);
        return;
      }
      if (!capturedRootId || !prevRootRevStr) {
        toast.error(msgCopy.saveConflictOrStale);
        return;
      }
    }

    docInFlight.current = true;
    setDocBusy(true);
    try {
      // Rev08 A3: For Studio-managed trees, resolve target link & siblings strictly from fresh authoritative
      // links (NEVER from stale cached linkReg.items!).
      const sourceLinks = isStudioTree
        ? await fetchAuthoritativeDocLinks(capturedRootId)
        : linkReg.items;
      if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
        return;
      }

      const matches = sourceLinks.filter(
        (l) =>
          l.agenda_id === targetAgendaId &&
          l.document_id === docId &&
          (!linkId || l.id === linkId) &&
          (!explicitVersionId || l.document_version_id === explicitVersionId),
      );
      if (matches.length === 0) return;
      if (!linkId && !explicitVersionId && matches.length > 1) {
        toast.error(msgCopy.libraryAmbiguousUnlink);
        return;
      }
      const link = matches[0];
      const survivingSiblingLinkIds = sourceLinks
        .filter((l) => l.id !== link.id && (l.document_id === docId || l.agenda_id === targetAgendaId))
        .map((l) => l.id);

      let rpcAckEnvelope: { ok: true; status?: string | null; revision?: string | null } | undefined;
      let coordinatedHandle: Awaited<ReturnType<typeof invokeCoordinatedRpc>> | undefined;
      if (backendCapabilities.privateUploadStagingAvailable && capturedRootId && prevRootRevStr) {
        const coordinated = await invokeCoordinatedRpc({
          operation: "attachment_unlink",
          rootId: capturedRootId,
          versionNo: capturedMeta.business_version,
          targetId: link.id,
          expectedRevision: prevRootRevStr,
          logicalInput: {
            origin: "library",
            link_id: link.id,
            item_id: targetAgendaId,
            document_id: link.document_id,
            document_version_id: link.document_version_id ?? null,
          },
          buildArgs: () => ({
            origin: "library",
            item_id: targetAgendaId,
            link_id: link.id,
            document_id: link.document_id,
            document_version_id: link.document_version_id ?? null,
            invalidate_template_confirmed: true,
          }),
        });
        if (!coordinated.envelope.ok) {
          throw new Error(
            coordinated.envelope.code === "UNKNOWN_COMMIT"
              ? msgCopy.saveUnknownCommit
              : coordinated.envelope.message || "Could not unlink document.",
          );
        }
        coordinatedHandle = coordinated;
        rpcAckEnvelope = coordinated.envelope;
      } else {
        // Non-Studio legacy agenda path ONLY (Studio-managed trees already failed closed above)
        const ok = await linkReg.remove(link.id);
        if (ok !== true) throw new Error("Document was not unlinked in SQL.");
        const invOps = invalidateTemplateConfirmationOps(new Date().toISOString());
        if (invOps.length > 0) {
          await convayAuth.applyAgendaBatch(invOps);
        }
      }

      await runWithCoordinatedAck(coordinatedHandle, async () => {
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: false, value: undefined };
        }

        if (prevRootRevStr && rpcAckEnvelope) {
          assertRevisionAdvancedOrCorrelatedNoop(
            coordinatedHandle?.capturedExpectedRevision ?? prevRootRevStr,
            toRevisionDecimalString(rpcAckEnvelope.revision) ?? undefined,
            rpcAckEnvelope,
          );
        }

        const readbackLinks = await fetchAuthoritativeDocLinks(capturedRootId);
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: false, value: undefined };
        }
        const removedStillPresent = readbackLinks.some((l) => l.id === link.id);
        const siblingsPreserved = survivingSiblingLinkIds.every((sid) =>
          readbackLinks.some((l) => l.id === sid),
        );
        if (removedStillPresent || !siblingsPreserved) {
          throw new Error(msgCopy.saveConflictOrStale);
        }

        if (
          capturedRootId &&
          prevRootRevStr &&
          (backendCapabilities.authoritativeWriteReadAvailable || capturedMeta.template_confirmed)
        ) {
          const readbackTree = await fetchAuthoritativeAgendaTree(capturedRootId, {
            expectedVersionNo: capturedMeta.business_version,
            deferRevisionRecord: true,
          });
          if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
            return { verified: false, value: undefined };
          }
          assertRevisionAdvancedOrCorrelatedNoop(
            coordinatedHandle?.capturedExpectedRevision ?? prevRootRevStr,
            readbackTree.revisions.get(capturedRootId),
            rpcAckEnvelope,
          );
          const freshRootMeta = readAgendaStudioMetadata(readbackTree.root);
          if (
            capturedMeta.template_confirmed &&
            (freshRootMeta.template_confirmed ||
              freshRootMeta.template_confirmed_sha256 !== null ||
              freshRootMeta.template_confirmed_revision !== null)
          ) {
            throw new Error(msgCopy.saveConflictOrStale);
          }
          recordAuthoritativeRevisions(readbackTree.revisions);
        }

        invalidateTemplateConfirmationLocally(capturedRootId, capturedMeta.business_version);
        await Promise.all([linkReg.refresh?.(), registry.refresh?.()]);
        if (actorEpochRef.current !== startActorEpoch || rootSwitchEpochRef.current !== startRootEpoch) {
          return { verified: true, value: undefined };
        }
        toast.success(msgCopy.libraryUnlinked);
        return { verified: true, value: undefined };
      });
    } catch (error) {
      if (actorEpochRef.current === startActorEpoch && rootSwitchEpochRef.current === startRootEpoch) {
        toast.error(error instanceof Error ? error.message : "Could not unlink document.");
      }
    } finally {
      docInFlight.current = false;
      setDocBusy(false);
    }
  };

  const requestUnlinkDoc = (
    targetAgendaId: string,
    docId: string,
    linkId?: string,
    explicitVersionId?: string,
  ) => {
    const path = agendaBuilderPath(targetAgendaId, registry.items);
    if (!path || !agendaBuilderCanEdit(path)) {
      toast.error("Reopen this agenda before modifying attachments.");
      return;
    }
    const matches = linkReg.items.filter(
      (l) =>
        l.agenda_id === targetAgendaId &&
        l.document_id === docId &&
        (!linkId || l.id === linkId) &&
        (!explicitVersionId || l.document_version_id === explicitVersionId),
    );
    if (!linkId && !explicitVersionId && matches.length > 1) {
      toast.error(msgCopy.libraryAmbiguousUnlink);
      return;
    }
    const matched = matches[0];
    const doc = docReg.items.find((d) => d.id === docId || d.doc_id === docId);
    setUnlinkConfirmTarget({
      itemId: targetAgendaId,
      docId,
      docName: doc?.doc_name ?? doc?.file_name ?? docId,
      linkId: matched?.id ?? linkId,
      versionId: matched?.document_version_id ?? explicitVersionId,
    });
  };

  const executeUnlinkConfirmed = async () => {
    const target = unlinkConfirmTarget;
    if (!target) return;
    setUnlinkConfirmTarget(null);
    await unlinkDocWithAck(target.itemId, target.docId, target.linkId, target.versionId);
  };

  const handleToggleDocLink = (itemId: string, docId: string, explicitVersionId?: string) => {
    const matches = linkReg.items.filter(
      (l) =>
        l.agenda_id === itemId &&
        l.document_id === docId &&
        (!explicitVersionId || l.document_version_id === explicitVersionId),
    );
    if (matches.length > 1 && !explicitVersionId) {
      toast.error(msgCopy.libraryAmbiguousUnlink);
      return;
    }
    const existing = matches[0];
    if (existing) {
      requestUnlinkDoc(itemId, docId, existing.id, existing.document_version_id);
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
    selectedTemplateKeyRef.current = templateKey;
    setSelectedTemplateKey(templateKey);
    setActionError(null);
  };

  // ── Send & Conditional Self-Approval ────────────────────────────────────────

  const handleSaveDraftFromSend = async () => {
    if (!activeRoot || saving || writeInFlight.current) return;
    const targetSubj = sendSubject.trim() || buildDefaultAgendaSubject(activeRoot.agenda_title || "");
    const res = await flushAllDirtyDrafts({
      showSuccessToast: false,
      coverOverride: { subject: targetSubj, message: sendMessage },
    });
    if (res.ok) {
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
        expected_revision: requireLegacyNumericRevision(child.id),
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
        expected_revision: requireLegacyNumericRevision(activeRoot.id),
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
    // R2-06: Phase 1 handler guard — fail closed for Studio-managed trees unconditionally in Phase 1!
    if (isStudioManagedAgendaTree(activeRoot, registry.items)) {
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
      tenantId: explicitTenantId ?? (activeRoot as { tenant_id?: string } | null)?.tenant_id,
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
          expected_revision: revs.get(child.id) ?? requireLegacyNumericRevision(child.id) + 1,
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
          expected_revision: revs.get(submittedRoot.id) ?? requireLegacyNumericRevision(submittedRoot.id) + 1,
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
              expected_revision: revs.get(child.id) ?? requireLegacyNumericRevision(child.id) + 1,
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
          expected_revision: revs.get(submittedRoot.id) ?? requireLegacyNumericRevision(submittedRoot.id) + 1,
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
    // R2-06: Phase 1 handler guard — fail closed for Studio-managed trees unconditionally in Phase 1!
    if (isStudioManagedAgendaTree(activeRoot, registry.items)) {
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
      tenantId: explicitTenantId ?? (activeRoot as { tenant_id?: string } | null)?.tenant_id,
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
    if (isStudioManagedAgendaTree(activeRoot, registry.items)) {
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
    // R2-06: Phase 1 handler guard — fail closed for Studio-managed trees unconditionally in Phase 1!
    if (isStudioManagedAgendaTree(activeRoot, registry.items)) {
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
              expected_revision: requireLegacyNumericRevision(child.id),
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
          expected_revision: requireLegacyNumericRevision(activeRoot.id),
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
    // R2-06: Phase 1 handler guard — fail closed for Studio-managed comments until Phase 2 RPC!
    if (isStudioManagedAgendaTree(activeRoot, registry.items)) {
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
          expected_revision: requireLegacyNumericRevision(activeRoot.id),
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
    // R2-06: Phase 1 handler guard — fail closed for Studio-managed version creation until Phase 2 RPC!
    if (isStudioManagedAgendaTree(activeRoot, registry.items)) {
      const msg = msgCopy.phase1DecisionGuardedC08;
      setActionError(msg);
      toast.error(msg);
      return;
    }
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
          expected_revision: requireLegacyNumericRevision(child.id),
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
          expected_revision: requireLegacyNumericRevision(activeRoot.id),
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
    sendCoverDirty,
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
