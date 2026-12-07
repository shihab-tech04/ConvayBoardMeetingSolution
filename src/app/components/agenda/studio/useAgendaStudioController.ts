import { useCallback, useMemo, useRef, useState } from "react";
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
  prepareNewDraftVersion,
  resolveAdminSelfApprovalMode,
  validateAgendaSetupRecipients,
} from "./agendaPermissionsAndApproval";
import {
  AGENDA_TEMPLATES,
  createDefaultStudioMetadata,
  readAgendaStudioMetadata,
  type AgendaRecipient,
  type AgendaStudioMetadata,
  type AgendaTemplateKey,
  type AgendaTimelineEvent,
} from "./agendaStudioTypes";
import { buildFrozenAgendaSnapshot } from "./agendaVersionDiff";
import type { AgendaSetupGovernanceValues } from "./AgendaSetupView";

export type AgendaStudioStage = "register" | "setup" | "builder" | "templates" | "send" | "review";

const EDITABLE_STATUSES = new Set(["Draft", "Incomplete", "Reopened", "Revision Requested"]);

export function defaultSetupValues(userName: string, userId: string): AgendaSetupGovernanceValues {
  return {
    title: "",
    reference: "",
    committee: "",
    meeting_type: "",
    agenda_category: "Governance",
    submitting_division: "",
    submitted_by: userName,
    presenter_user_id: "",
    owner_user_id: userId,
    purpose: "For Information",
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
  const r = root as unknown as Record<string, string>;
  return {
    title: root.agenda_title ?? "",
    reference: root.agenda_reference ?? "",
    committee: root.committee ?? "",
    meeting_type: root.meeting_type ?? "",
    agenda_category: root.agenda_category ?? "Governance",
    submitting_division: root.submitting_division ?? "",
    submitted_by: root.submitted_by ?? currentUserName,
    presenter_user_id: r.presenter_user_id ?? "",
    owner_user_id: root.owner_user_id ?? "",
    purpose: root.purpose ?? "For Information",
    priority: root.priority || "Normal",
    confidentiality: root.confidentiality ?? "Internal",
    voting_required: root.voting_required || "No",
    duration_mins: agendaDurationInput(root.estimated_duration),
    preferred_meeting_date: root.preferred_meeting_date ?? "",
    proposed_decision: root.proposed_decision ?? "",
    financial_impact: root.financial_impact ?? "",
    summary: root.description ?? "",
  };
}

export interface UseAgendaStudioControllerArgs {
  registry: EntityRegistry<AgendaSubmission>;
  linkReg: EntityRegistry<AgendaDocumentLink>;
  docReg: EntityRegistry<BoardDocument>;
  versionReg: EntityRegistry<DocumentVersion>;
  activeUsers: readonly BmsUser[];
  governanceBodyOptions: readonly string[];
  access: AccessSnapshot;
  currentUser: { id: string; name: string; designation: string };
  requireAgendaRevision: (id: string) => number;
  hasPermission: (action: string) => boolean;
  aiTransportOverride?: AgendaAiTransport;
}

export function useAgendaStudioController({
  registry,
  linkReg,
  docReg,
  versionReg,
  activeUsers,
  access,
  currentUser,
  requireAgendaRevision,
  hasPermission,
  aiTransportOverride,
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
  const [saveStatusText, setSaveStatusText] = useState("Saved");
  const [actionError, setActionError] = useState<string | null>(null);

  // Local draft fields for Send stage before freezing snapshot
  const [sendSubject, setSendSubject] = useState("");
  const [sendMessage, setSendMessage] = useState("");

  // Attachments & modals
  const [uploaderOpen, setUploaderOpen] = useState(false);
  const uploadTargetRef = useRef<string | null>(null);
  const [previewTarget, setPreviewTarget] = useState<{ docId: string; versionId?: string } | null>(null);
  const [removeConfirmItemId, setRemoveConfirmItemId] = useState<string | null>(null);

  const composerManager = useMemo(() => new ScopedComposerStateManager(), []);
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

  const activeStudioMeta = useMemo<AgendaStudioMetadata>(
    () => readAgendaStudioMetadata(activeRoot),
    [activeRoot],
  );

  const effectiveStudioForSend = useMemo<AgendaStudioMetadata>(
    () => ({
      ...activeStudioMeta,
      subject: sendSubject || activeStudioMeta.subject || activeRoot?.agenda_title || "",
      message: sendMessage,
    }),
    [activeStudioMeta, sendSubject, sendMessage, activeRoot?.agenda_title],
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

  // ── Navigation Helpers ──────────────────────────────────────────────────────

  const openCreateSetup = useCallback(() => {
    if (!hasPermission("create")) {
      toast.error("You do not have permission to create agendas.");
      return;
    }
    if (registry.loading || registry.error) {
      toast.error("Agenda data is not ready. Refresh it before creating an agenda.");
      return;
    }
    setActiveRootId(null);
    setSelectedItemId("");
    setSetupMode("create");
    setSetupValues(defaultSetupValues(currentUser.name, currentUser.id));
    setSetupTo([]);
    setSetupCc([]);
    setSetupErrors({});
    setActionError(null);
    setSaveStatusText("New draft");
    setStage("setup");
  }, [currentUser.id, currentUser.name, hasPermission, registry.error, registry.loading]);

  const openEditSetup = useCallback(
    (rootId: string) => {
      const root = registry.items.find((a) => a.id === rootId);
      if (!root) return;
      const meta = readAgendaStudioMetadata(root);
      setActiveRootId(root.id);
      setSelectedItemId(root.id);
      setSetupMode("edit");
      setSetupValues(rootToSetupValues(root, currentUser.name));
      setSetupTo(meta.recipients_to);
      setSetupCc(meta.recipients_cc);
      setSetupErrors({});
      setActionError(null);
      setStage("setup");
    },
    [currentUser.name, registry.items],
  );

  const openBuilder = useCallback(
    (agendaOrChildId: string) => {
      const target = registry.items.find((a) => a.id === agendaOrChildId);
      if (!target) return;
      const path = agendaBuilderPath(target.id, registry.items);
      const root = path?.[0] ?? target;
      const meta = readAgendaStudioMetadata(root);
      setActiveRootId(root.id);
      setSelectedItemId(target.id);
      setSendSubject(meta.subject || root.agenda_title || "");
      setSendMessage(meta.message || "");
      setActionError(null);
      setSaveStatusText("Saved");
      setStage("builder");
    },
    [registry.items],
  );

  const openReviewWorkspace = useCallback(
    (agendaOrChildId: string) => {
      const target = registry.items.find((a) => a.id === agendaOrChildId);
      if (!target) return;
      const path = agendaBuilderPath(target.id, registry.items);
      const root = path?.[0] ?? target;
      const meta = readAgendaStudioMetadata(root);
      setActiveRootId(root.id);
      setSelectedItemId(root.id);
      setSendSubject(meta.subject || root.agenda_title || "");
      setSendMessage(meta.message || "");
      setActionError(null);
      setStage("review");
    },
    [registry.items],
  );

  const returnToRegister = useCallback(() => {
    setStage("register");
    setActionError(null);
  }, []);

  // ── Setup Persistence ───────────────────────────────────────────────────────

  const persistSetup = async (nextStage: "builder" | "register"): Promise<void> => {
    if (saving || writeInFlight.current) return;

    const recipientValidation = validateAgendaSetupRecipients({
      title: setupValues.title,
      recipientsTo: setupTo,
      recipientsCc: setupCc,
    });
    const errs: Record<string, string> = { ...recipientValidation.errors };
    const durErr = validateAgendaDuration(setupValues.duration_mins, false);
    if (durErr) errs.duration_mins = durErr;
    const dateErr = validatePreferredAgendaDate(setupValues.preferred_meeting_date);
    if (dateErr) errs.preferred_meeting_date = dateErr;
    if (setupValues.presenter_user_id && !activeUsers.some((u) => u.id === setupValues.presenter_user_id)) {
      errs.presenter_user_id = "Select an active presenter.";
    }
    if (setupValues.owner_user_id && !activeUsers.some((u) => u.id === setupValues.owner_user_id)) {
      errs.owner_user_id = "Select an active owner.";
    }

    if (Object.keys(errs).length > 0) {
      setSetupErrors(errs);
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
        const updatedMeta = createDefaultStudioMetadata({
          ...prevMeta,
          recipients_to: setupTo,
          recipients_cc: setupCc,
          subject: prevMeta.subject || setupValues.title.trim(),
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
              committee: setupValues.committee,
              meeting_type: setupValues.meeting_type,
              agenda_category: setupValues.agenda_category,
              submitting_division: setupValues.submitting_division.trim(),
              presenter_user_id: setupValues.presenter_user_id,
              owner_user_id: setupValues.owner_user_id,
              purpose: setupValues.purpose,
              priority: setupValues.priority,
              confidentiality: setupValues.confidentiality,
              voting_required: setupValues.voting_required,
              estimated_duration: agendaDurationPayload(setupValues.duration_mins),
              preferred_meeting_date: setupValues.preferred_meeting_date,
              proposed_decision: setupValues.proposed_decision.trim(),
              financial_impact: setupValues.financial_impact.trim(),
              description: setupValues.summary,
              agenda_studio: updatedMeta,
              updated_at: now,
            },
          },
        ]);
        await registry.refresh?.();
        setSendSubject(updatedMeta.subject);
        setSendMessage(updatedMeta.message);
        toast.success(nextStage === "register" ? "Draft saved." : "Setup saved.");
        setStage(nextStage);
        return;
      }

      const id = generateId("AGD", registry.items.map((a) => a.agenda_id));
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
        subject: setupValues.title.trim(),
        timeline: [initialTimeline],
      });

      const saved = await registry.add({
        id,
        agenda_id: id,
        agenda_title: setupValues.title.trim(),
        agenda_reference: setupValues.reference.trim() || id,
        committee: setupValues.committee,
        meeting_type: setupValues.meeting_type,
        agenda_category: setupValues.agenda_category,
        submitting_division: setupValues.submitting_division.trim(),
        submitted_by: currentUser.name,
        presenter_user_id: setupValues.presenter_user_id,
        owner_user_id: setupValues.owner_user_id || currentUser.id,
        description: setupValues.summary,
        purpose: setupValues.purpose,
        confidentiality: setupValues.confidentiality,
        priority: setupValues.priority,
        voting_required: setupValues.voting_required,
        estimated_duration: agendaDurationPayload(setupValues.duration_mins),
        preferred_meeting_date: setupValues.preferred_meeting_date,
        proposed_decision: setupValues.proposed_decision.trim(),
        financial_impact: setupValues.financial_impact.trim(),
        meeting_id: "",
        meeting_title: "",
        submission_date: now.slice(0, 10),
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
      setActiveRootId(id);
      setSelectedItemId(id);
      setSendSubject(setupValues.title.trim());
      setSendMessage("");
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
        owner_user_id: activeRoot.owner_user_id ?? currentUser.id,
        presenter_user_id: "",
        submitting_division: "",
        purpose: "For Information",
        priority: "Normal",
        confidentiality: activeRoot.confidentiality ?? "Internal",
        estimated_duration: "15 min",
        voting_required: "No",
        submission_date: now.slice(0, 10),
        approval_status: "Draft",
        created_at: now,
        updated_at: now,
        parent_agenda_id: targetParentId,
        agenda_level: path.length + 1,
        display_order: nextOrder,
      } as never);

      if (saved !== true) throw new Error("New agenda item was not saved by SQL.");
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
      const existingIds = registry.items.map((a) => a.agenda_id);
      const dupId = generateId("AGD", existingIds);

      const saved = await registry.add({
        ...item,
        id: dupId,
        agenda_id: dupId,
        agenda_reference: dupId,
        agenda_title: `${item.agenda_title} (Copy)`,
        approval_status: "Draft",
        approval_history: [],
        display_order: nextOrder,
        created_at: now,
        updated_at: now,
      } as never);
      if (saved !== true) throw new Error("Duplicate was not saved by SQL.");
      await registry.refresh?.();
      setSelectedItemId(dupId);
      toast.success("Item duplicated.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not duplicate item.");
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
      await convayAuth.applyAgendaBatch([
        {
          entity_key: "bms.agenda",
          action: "update",
          record_id: itemId,
          expected_revision: requireAgendaRevision(itemId),
          payload: { ...patch, updated_at: new Date().toISOString() },
        },
      ]);
      await registry.refresh?.();
      setSaveStatusText("Saved");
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
      toast.success("Description saved.");
    }
    return ok;
  };

  // ── Attachments ─────────────────────────────────────────────────────────────

  const linkDocWithAck = async (docId: string, targetAgendaId: string, reportError = true): Promise<boolean> => {
    if (linkReg.items.some((l) => l.agenda_id === targetAgendaId && l.document_id === docId)) return true;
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
      await linkReg.refresh?.();
      toast.success("Document unlinked.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not unlink document.");
    } finally {
      docInFlight.current = false;
      setDocBusy(false);
    }
  };

  const handleToggleDocLink = (itemId: string, docId: string) => {
    if (linkReg.items.some((l) => l.agenda_id === itemId && l.document_id === docId)) {
      void unlinkDocWithAck(itemId, docId);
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
    const nextMeta = createDefaultStudioMetadata({
      ...activeStudioMeta,
      template_key: tpl.key,
      template_revision: tpl.revision,
    });
    await handleSaveItemFields(activeRoot.id, { agenda_studio: nextMeta });
  };

  // ── Send & Conditional Self-Approval ────────────────────────────────────────

  const handleSaveDraftFromSend = async () => {
    if (!activeRoot || saving || writeInFlight.current) return;
    const nextMeta = createDefaultStudioMetadata({
      ...activeStudioMeta,
      subject: sendSubject.trim() || activeRoot.agenda_title || "",
      message: sendMessage,
    });
    const ok = await handleSaveItemFields(activeRoot.id, { agenda_studio: nextMeta });
    if (ok) {
      toast.success("Draft saved cleanly. Status remains Draft.");
    }
  };

  const prepareSubmissionBatch = (now: string) => {
    if (!activeRoot) throw new Error("Agenda record not found.");
    const meta = createDefaultStudioMetadata({
      ...activeStudioMeta,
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

    const filteredSnaps = submittedMeta.snapshots.filter(
      (s) => s.version_number !== frozenSnap.version_number,
    );
    const fullSubmittedMeta: AgendaStudioMetadata = {
      ...submittedMeta,
      snapshots: [...filteredSnaps, frozenSnap],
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
    if (activeStudioMeta.recipients_to.length === 0) {
      setActionError("Select at least one approver (To) before sending.");
      return;
    }
    if (!hasPermission("submit")) {
      setActionError("You do not have permission to submit agendas.");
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

  const handleSendAndSelfApprove = async (mode: "sole" | "partial") => {
    if (!activeRoot || saving || writeInFlight.current) return;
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
    try {
      const nowSubmit = new Date().toISOString();
      const { fullSubmittedMeta, submitOps, activeKids } = prepareSubmissionBatch(nowSubmit);

      // Step 1: Transition atomically to Pending Approval with frozen snapshot
      await convayAuth.applyAgendaBatch(submitOps);

      // Step 2: Authoritatively approve own part (or whole agenda if sole approver)
      const freshRevs = await fetchFreshRevisionMap();
      const nowApprove = new Date().toISOString();
      const { nextStatus, nextStudio } = applyParallelApprovalDecision({
        studio: fullSubmittedMeta,
        currentStatus: "Pending Approval",
        actor: { id: currentUser.id, name: currentUser.name, role: currentUser.designation },
        decision: "approved",
        note: mode === "sole" ? "Self-approved as sole To approver" : "Approved my part upon send",
        at: nowApprove,
        capacity: "admin_self_approval",
      });

      const isFinalApproved = nextStatus === "Approved";

      if (isFinalApproved && access.is_super_admin && !activeRoot.is_temporary) {
        // Record metadata first, then verify official superadmin SQL RPC or update children->root cleanly
        await convayAuth.applyAgendaBatch([
          ...activeKids.map((child) => ({
            entity_key: "bms.agenda" as const,
            action: "update" as const,
            record_id: child.id,
            expected_revision: freshRevs.get(child.id) ?? requireAgendaRevision(child.id) + 1,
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
            record_id: activeRoot.id,
            expected_revision: freshRevs.get(activeRoot.id) ?? requireAgendaRevision(activeRoot.id) + 1,
            payload: {
              approval_status: "Approved",
              meeting_readiness: "Meeting Ready",
              agenda_studio: nextStudio,
              approval_history: [
                ...(activeRoot.approval_history ?? []),
                {
                  status: "Pending Approval",
                  prev_status: activeRoot.approval_status ?? "Draft",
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
                expected_revision: freshRevs.get(child.id) ?? requireAgendaRevision(child.id) + 1,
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
            record_id: activeRoot.id,
            expected_revision: freshRevs.get(activeRoot.id) ?? requireAgendaRevision(activeRoot.id) + 1,
            payload: {
              approval_status: nextStatus,
              meeting_readiness: isFinalApproved ? "Meeting Ready" : "In Review",
              agenda_studio: nextStudio,
              approval_history: [
                ...(activeRoot.approval_history ?? []),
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

      await registry.refresh?.();
      toast.success(
        mode === "sole"
          ? "Sent & approved your agenda cleanly."
          : "Sent & recorded your approval; awaiting remaining To approvers.",
      );
      setStage("review");
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Could not complete send & self-approval.";
      setActionError(msg);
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
  ) => {
    if (!activeRoot || saving || writeInFlight.current) return;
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
      toast.success(`Decision recorded (${nextStatus}).`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Failed to record decision.";
      setActionError(msg);
      toast.error(msg);
      await registry.refresh?.().catch(() => undefined);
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
  }) => {
    if (!activeRoot || saving || writeInFlight.current) return;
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
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to post comment.");
    } finally {
      writeInFlight.current = false;
      setSaving(false);
    }
  };

  const handleCreateNewVersion = async () => {
    if (!activeRoot || saving || writeInFlight.current) return;
    const prevStatus = activeRoot.approval_status || "Draft";
    const targetDraftStatus =
      prevStatus === "Revision Requested" ? "Revision Requested" : "Reopened";

    if (targetDraftStatus === "Reopened" && !hasPermission("reopen")) {
      toast.error("Reopening an approved or rejected agenda requires approver authorization.");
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

  return {
    stage,
    setStage,
    setupMode,
    activeRoot,
    activeDescendants,
    activeStudioMeta,
    effectiveStudioForSend,
    selectedItemId,
    setSelectedItemId,
    setupValues,
    setSetupValues: (patch: Partial<AgendaSetupGovernanceValues>) =>
      setSetupValues((v) => ({ ...v, ...patch })),
    setupTo,
    setSetupTo,
    setupCc,
    setSetupCc,
    setupErrors,
    saving,
    docBusy,
    dirtyComposer,
    setDirtyComposer,
    saveStatusText,
    actionError,
    sendSubject,
    setSendSubject,
    sendMessage,
    setSendMessage,
    composerManager,
    aiTransport,
    uploaderOpen,
    setUploaderOpen,
    uploadTargetRef,
    previewTarget,
    setPreviewTarget,
    removeConfirmItemId,
    setRemoveConfirmItemId,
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
    linkDocWithAck,
    requireAgendaDocumentLinkAck,
    unlinkDocWithAck,
    handleToggleDocLink,
    handlePreviewDoc,
    handleSelectTemplate,
    handleSaveDraftFromSend,
    handleSendForApproval,
    handleSendAndSelfApprove,
    handleReviewDecision,
    handlePostComment,
    handleCreateNewVersion,
  };
}
