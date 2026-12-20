import React, { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  FileText,
  Save,
  Shield,
  X,
} from "lucide-react";
import {
  AGENDA_CATEGORIES,
  MEETING_TYPES,
  PRIORITIES,
  type AgendaSubmission,
} from "../../../data/boardMeetingData";
import type { BmsUser } from "../../../data/bmsUsers";
import { Button } from "../../buttons/Button";
import { StatusBadge } from "../../badges/StatusBadge";
import { agendaDurationInput, agendaDurationPayload, validateAgendaDuration } from "../agendaSchedulingFields";
import { validatePreferredAgendaDate } from "../agendaDecisionContext";
import type { ScopedComposerStateManager } from "./agendaComposerStore";
import { buildStudioOutlineNodes } from "./agendaHierarchyEngine";
import { AGENDA_STUDIO_COPY, type AgendaUiLocale } from "./agendaLocalization";
import {
  CANONICAL_CONFIDENTIALITY_LEVELS,
  confidentialityRank,
  isKnownConfidentiality,
  isStrictConfidentiality,
  normalizeConfidentialityForWrite,
} from "./agendaPermissionsAndApproval";
import type {
  AgendaExtendedSubmission,
  AgendaGovernanceBodyOption,
  AgendaGovernanceCandidate,
  LoadAgendaGovernanceCandidates,
  AgendaStudioMetadata,
} from "./agendaStudioTypes";
import {
  AGENDA_DECISION_MAX_CP,
  AGENDA_DIVISION_MAX_CP,
  AGENDA_FINANCIAL_MAX_CP,
  AGENDA_SUMMARY_MAX_CP,
  AGENDA_TITLE_MAX_CP,
  codePointLength,
  DECISION_REQUIRED_PURPOSES,
} from "./agendaValidationAndReadiness";

const PURPOSES = ["For Information", "For Discussion", "For Review", "For Approval", "For Decision"] as const;

export interface AgendaGovernanceStageViewProps {
  root: AgendaSubmission;
  childItems: readonly AgendaSubmission[];
  studioMeta: AgendaStudioMetadata;
  activeUsers: readonly BmsUser[];
  governanceBodyOptions: readonly string[];
  governanceBodies?: readonly AgendaGovernanceBodyOption[];
  loadGovernanceCandidates?: LoadAgendaGovernanceCandidates;
  locale: AgendaUiLocale;
  selectedItemId: string;
  saving: boolean;
  saveStatusText: string;
  errorMessage?: string | null;
  validationFocus?: { itemId: string; fieldKey?: string; message?: string; nonce: number } | null;
  composerScope?: { userId?: string; tenantId?: string };
  composerManager: ScopedComposerStateManager;
  onSelectItem: (itemId: string) => void;
  onBackToBuilder: () => void;
  onBackToRegister: () => void;
  onSaveDraft: () => void;
  onSaveAndProceedToTemplates: () => void;
  onSaveItemFields: (itemId: string, patch: Record<string, unknown>) => Promise<boolean>;
  onMetaDirtyChange?: (itemId: string, patch: Record<string, unknown> | null) => void;
}

interface GovernanceDraftState {
  agenda_title: string;
  agenda_reference: string;
  committee: string;
  governance_body_id: string;
  meeting_type: string;
  agenda_category: string;
  submitting_division: string;
  submitted_by: string;
  owner_user_id: string;
  presenter_user_id: string;
  purpose: string;
  priority: string;
  confidentiality: string;
  voting_required: string;
  duration_mins: string;
  preferred_meeting_date: string;
  proposed_decision: string;
  financial_impact: string;
  background_summary: string;
}

function buildDraftFromItem(item: AgendaSubmission): GovernanceDraftState {
  const ext = item as AgendaExtendedSubmission;
  return {
    agenda_title: item.agenda_title ?? "",
    agenda_reference: item.agenda_reference ?? "",
    committee: item.committee ?? "",
    governance_body_id: ext.governance_body_id ?? "",
    meeting_type: item.meeting_type ?? "",
    agenda_category: item.agenda_category ?? "Governance",
    submitting_division: item.submitting_division ?? "",
    submitted_by: item.submitted_by ?? "",
    owner_user_id: item.owner_user_id ?? "",
    presenter_user_id: ext.presenter_user_id ?? "",
    purpose: item.purpose ?? "For Discussion",
    priority: item.priority || "Normal",
    confidentiality: item.confidentiality ?? "Internal",
    voting_required: item.voting_required || "No",
    duration_mins: agendaDurationInput(item.estimated_duration),
    preferred_meeting_date: item.preferred_meeting_date ?? "",
    proposed_decision: item.proposed_decision ?? "",
    financial_impact: item.financial_impact ?? "",
    background_summary: ext.background_summary ?? "",
  };
}

function withCurrentOption(options: readonly string[], current?: string | null): string[] {
  const trimmed = (current ?? "").trim();
  if (!trimmed || options.includes(trimmed)) return [...options];
  return [...options, trimmed];
}

/**
 * Dedicated Governance Details stage positioned after Prepare Agenda and before Select Template.
 * Shows root governance details first alongside a compact selector for every active item & child.
 */
export function AgendaGovernanceStageView({
  root,
  childItems,
  studioMeta,
  activeUsers,
  governanceBodyOptions,
  governanceBodies,
  loadGovernanceCandidates,
  locale,
  selectedItemId,
  saving,
  saveStatusText,
  errorMessage,
  validationFocus,
  composerScope,
  composerManager,
  onSelectItem,
  onBackToBuilder,
  onBackToRegister,
  onSaveDraft,
  onSaveAndProceedToTemplates,
  onSaveItemFields,
  onMetaDirtyChange,
}: AgendaGovernanceStageViewProps) {
  const copy = AGENDA_STUDIO_COPY[locale].governance;
  const builderCopy = AGENDA_STUDIO_COPY[locale].builder;
  const containerRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const [compactHeader, setCompactHeader] = useState(
    typeof window !== "undefined" ? window.innerWidth < 768 : false,
  );

  useEffect(() => {
    const update = () => {
      const w = containerRef.current?.clientWidth || window.innerWidth;
      setCompactHeader(w < 768);
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  const allRows = useMemo(
    () => [root, ...childItems.filter((c) => c.id !== root.id && c.approval_status !== "Archived" && !c.archived_at)],
    [root, childItems],
  );

  const outlineNodes = useMemo(
    () => buildStudioOutlineNodes(root.id, "0", allRows),
    [root.id, allRows],
  );

  const activeNode =
    outlineNodes.find((n) => n.item.id === selectedItemId) ?? outlineNodes[0];
  const activeItem = activeNode.item;
  const isRootSelected = activeNode.level === 1;
  const editable = activeNode.editable;

  const [draft, setDraft] = useState<GovernanceDraftState>(() => buildDraftFromItem(activeItem));
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [scopedCandidates, setScopedCandidates] = useState<AgendaGovernanceCandidate[]>([]);
  const [directoryState, setDirectoryState] = useState<"loading" | "ready" | "unavailable">("loading");
  const selectedBodyId = isRootSelected ? draft.governance_body_id : (root as AgendaExtendedSubmission).governance_body_id ?? "";
  const selectedConfidentiality = draft.confidentiality;
  useEffect(() => {
    if (!loadGovernanceCandidates) return;
    const controller = new AbortController();
    setScopedCandidates([]);
    if (!["Public", "Internal"].includes(selectedConfidentiality)) {
      setDirectoryState("unavailable");
      return () => controller.abort();
    }
    setDirectoryState("loading");
    void loadGovernanceCandidates(selectedBodyId || null, selectedConfidentiality, controller.signal)
      .then((rows) => {
        if (!controller.signal.aborted) { setScopedCandidates(rows); setDirectoryState("ready"); }
      })
      .catch(() => {
        if (!controller.signal.aborted) setDirectoryState("unavailable");
      });
    return () => controller.abort();
  }, [loadGovernanceCandidates, selectedBodyId, selectedConfidentiality]);


  const bodyCatalog = useMemo<AgendaGovernanceBodyOption[]>(() => {
    if (governanceBodies && governanceBodies.length > 0) return [...governanceBodies];
    return governanceBodyOptions.map((name) => ({ id: "", name }));
  }, [governanceBodies, governanceBodyOptions]);

  // Restore any pending unsaved metadata patch when switching item/agenda/version
  useEffect(() => {
    const base = buildDraftFromItem(activeItem);
    const pending = composerManager.getPendingMetaPatch(
      root.id,
      studioMeta.business_version,
      activeItem.id,
      composerScope,
    );
    if (pending) {
      setDraft({
        ...base,
        agenda_title: typeof pending.agenda_title === "string" ? pending.agenda_title : base.agenda_title,
        committee: typeof pending.committee === "string" ? pending.committee : base.committee,
        governance_body_id:
          typeof pending.governance_body_id === "string" ? pending.governance_body_id : base.governance_body_id,
        meeting_type: typeof pending.meeting_type === "string" ? pending.meeting_type : base.meeting_type,
        agenda_category: typeof pending.agenda_category === "string" ? pending.agenda_category : base.agenda_category,
        submitting_division:
          typeof pending.submitting_division === "string" ? pending.submitting_division : base.submitting_division,
        owner_user_id: typeof pending.owner_user_id === "string" ? pending.owner_user_id : base.owner_user_id,
        presenter_user_id:
          typeof pending.presenter_user_id === "string" ? pending.presenter_user_id : base.presenter_user_id,
        purpose: typeof pending.purpose === "string" ? pending.purpose : base.purpose,
        priority: typeof pending.priority === "string" ? pending.priority : base.priority,
        confidentiality:
          typeof pending.confidentiality === "string" ? pending.confidentiality : base.confidentiality,
        voting_required:
          typeof pending.voting_required === "string" ? pending.voting_required : base.voting_required,
        duration_mins:
          typeof pending.estimated_duration === "string"
            ? agendaDurationInput(pending.estimated_duration)
            : base.duration_mins,
        preferred_meeting_date:
          typeof pending.preferred_meeting_date === "string"
            ? pending.preferred_meeting_date
            : base.preferred_meeting_date,
        proposed_decision:
          typeof pending.proposed_decision === "string" ? pending.proposed_decision : base.proposed_decision,
        financial_impact:
          typeof pending.financial_impact === "string" ? pending.financial_impact : base.financial_impact,
        background_summary:
          typeof pending.background_summary === "string" ? pending.background_summary : base.background_summary,
      });
    } else {
      setDraft(base);
    }
    setFieldErrors({});
  }, [activeItem, composerManager, composerScope, root.id, studioMeta.business_version]);

  // Focus first invalid field when validation routes back to a specific item & field
  useEffect(() => {
    if (!validationFocus || validationFocus.itemId !== activeItem.id) return;
    const key = validationFocus.fieldKey;
    if (key) {
      setFieldErrors((prev) => ({
        ...prev,
        [key]:
          validationFocus.message ||
          (locale === "bn" ? "এই তথ্যটি আবশ্যক।" : "This field requires attention."),
      }));
      const timer = window.setTimeout(() => {
        const el = formRef.current?.querySelector<HTMLElement>(`[data-field-key="${key}"]`);
        el?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
        el?.focus?.();
      }, 45);
      return () => window.clearTimeout(timer);
    }
  }, [validationFocus, activeItem.id, locale]);

  const computePendingPatch = (next: GovernanceDraftState): Record<string, unknown> | null => {
    const base = buildDraftFromItem(activeItem);
    const patch: Record<string, unknown> = {};
    if (next.agenda_title.trim() !== base.agenda_title.trim()) patch.agenda_title = next.agenda_title;
    if (next.purpose !== base.purpose) patch.purpose = next.purpose;
    if (next.presenter_user_id !== base.presenter_user_id) patch.presenter_user_id = next.presenter_user_id;
    if (next.priority !== base.priority) patch.priority = next.priority;
    if (next.voting_required !== base.voting_required) patch.voting_required = next.voting_required;
    if (next.duration_mins !== base.duration_mins) {
      // Retain invalid raw input in the scoped buffer so navigation cannot lose it.
      // The controller blocks writes until it is corrected.
      patch.estimated_duration = validateAgendaDuration(next.duration_mins, false)
        ? next.duration_mins
        : agendaDurationPayload(next.duration_mins);
    }
    if (next.preferred_meeting_date !== base.preferred_meeting_date) {
      patch.preferred_meeting_date = next.preferred_meeting_date;
    }
    if (next.proposed_decision !== base.proposed_decision) patch.proposed_decision = next.proposed_decision;
    if (next.financial_impact !== base.financial_impact) patch.financial_impact = next.financial_impact;
    if (next.confidentiality !== base.confidentiality) {
      patch.confidentiality = normalizeConfidentialityForWrite(next.confidentiality);
    }
    if (isRootSelected) {
      if (next.committee !== base.committee || next.governance_body_id !== base.governance_body_id) {
        patch.committee = next.committee;
        patch.governance_body_id = next.governance_body_id;
      }
      if (next.meeting_type !== base.meeting_type) patch.meeting_type = next.meeting_type;
      if (next.agenda_category !== base.agenda_category) patch.agenda_category = next.agenda_category;
      if (next.submitting_division !== base.submitting_division) {
        patch.submitting_division = next.submitting_division;
      }
      if (next.owner_user_id !== base.owner_user_id) patch.owner_user_id = next.owner_user_id;
      if (next.background_summary !== base.background_summary) {
        patch.background_summary = next.background_summary;
      }
    }
    return Object.keys(patch).length > 0 ? patch : null;
  };

  const updateField = (patch: Partial<GovernanceDraftState>, clearErrorKey?: string) => {
    setDraft((prev) => {
      const next = { ...prev, ...patch };
      const pendingPatch = computePendingPatch(next);
      composerManager.setPendingMetaPatch(
        root.id,
        studioMeta.business_version,
        activeItem.id,
        pendingPatch,
        composerScope,
      );
      onMetaDirtyChange?.(activeItem.id, pendingPatch);
      return next;
    });
    if (clearErrorKey) {
      setFieldErrors((prev) => ({ ...prev, [clearErrorKey]: "" }));
    }
  };

  const validateCurrentItemFields = (): Record<string, string> => {
    const errs: Record<string, string> = {};
    const titleTrim = draft.agenda_title.trim();
    if (!titleTrim) {
      errs.title = locale === "bn" ? "শিরোনাম আবশ্যক।" : "Title is required.";
    } else if (codePointLength(titleTrim) > AGENDA_TITLE_MAX_CP) {
      errs.title = locale === "bn"
        ? `শিরোনাম সর্বোচ্চ ${AGENDA_TITLE_MAX_CP} অক্ষরের হতে হবে।`
        : `Title must be ${AGENDA_TITLE_MAX_CP} characters or fewer.`;
    }
    if (isRootSelected) {
      if (!draft.committee.trim() || !draft.governance_body_id.trim() || !bodyCatalog.some((b) => b.id === draft.governance_body_id && b.name === draft.committee)) {
        errs.committee = locale === "bn" ? "গভর্ন্যান্স বডি নির্বাচন করুন।" : "Select a governance body.";
      }
      if (!draft.meeting_type.trim()) {
        errs.meeting_type = locale === "bn" ? "সভার ধরন নির্বাচন করুন।" : "Select a meeting type.";
      }
      if (!draft.submitting_division.trim()) {
        errs.submitting_division = locale === "bn" ? "দাখিলকারী বিভাগ আবশ্যক।" : "Submitting division is required.";
      } else if (codePointLength(draft.submitting_division.trim()) > AGENDA_DIVISION_MAX_CP) {
        errs.submitting_division = `Must be ${AGENDA_DIVISION_MAX_CP} characters or fewer.`;
      }
      if (!draft.owner_user_id.trim()) {
        errs.owner_user_id = locale === "bn" ? "স্বত্বাধিকারী নির্বাচন করুন।" : "Select an owner.";
      }
      if (!draft.presenter_user_id.trim()) {
        errs.presenter_user_id = locale === "bn" ? "উপস্থাপক নির্বাচন করুন।" : "Select a presenter.";
      }
      if (codePointLength(draft.background_summary) > AGENDA_SUMMARY_MAX_CP) {
        errs.background_summary = `Must be ${AGENDA_SUMMARY_MAX_CP} characters or fewer.`;
      }
    }
    if (!draft.purpose.trim()) {
      errs.purpose = builderCopy.purposeRequired;
    }
    if (draft.confidentiality && !isKnownConfidentiality(draft.confidentiality)) {
      errs.confidentiality = locale === "bn" ? "সঠিক গোপনীয়তা স্তর নির্বাচন করুন।" : "Select a valid confidentiality level.";
    } else if (!isRootSelected) {
      const rootRank = confidentialityRank(root.confidentiality);
      if (rootRank > 0 && confidentialityRank(draft.confidentiality) < rootRank) {
        errs.confidentiality = locale === "bn"
          ? `উপ-আইটেমের গোপনীয়তা মূল এজেন্ডার (${root.confidentiality}) চেয়ে কম হতে পারবে না।`
          : `Confidentiality cannot be lower than root agenda (${root.confidentiality}).`;
      }
    }
    const durErr = validateAgendaDuration(draft.duration_mins, !isRootSelected);
    if (durErr) errs.duration_mins = durErr;
    const dateErr = validatePreferredAgendaDate(draft.preferred_meeting_date);
    if (dateErr) errs.preferred_meeting_date = dateErr;
    const needsDecision =
      draft.voting_required === "Yes" || DECISION_REQUIRED_PURPOSES.has(draft.purpose.trim());
    if (needsDecision && !draft.proposed_decision.trim()) {
      errs.proposed_decision = locale === "bn"
        ? "ভোট অথবা অনুমোদন/সিদ্ধান্তের ক্ষেত্রে প্রস্তাবিত সিদ্ধান্ত আবশ্যক।"
        : "Proposed decision is required when voting is Yes or purpose is For Approval / For Decision.";
    } else if (codePointLength(draft.proposed_decision) > AGENDA_DECISION_MAX_CP) {
      errs.proposed_decision = `Must be ${AGENDA_DECISION_MAX_CP} characters or fewer.`;
    }
    if (codePointLength(draft.financial_impact) > AGENDA_FINANCIAL_MAX_CP) {
      errs.financial_impact = `Must be ${AGENDA_FINANCIAL_MAX_CP} characters or fewer.`;
    }
    return errs;
  };

  const handleSaveCurrentItem = async () => {
    if (!editable) return;
    const errs = validateCurrentItemFields();
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      const firstKey = Object.keys(errs)[0];
      const el = formRef.current?.querySelector<HTMLElement>(`[data-field-key="${firstKey}"]`);
      el?.focus?.();
      return;
    }
    const patch: Record<string, unknown> = {
      purpose: draft.purpose,
      presenter_user_id: draft.presenter_user_id,
      priority: draft.priority,
      voting_required: draft.voting_required,
      estimated_duration: agendaDurationPayload(draft.duration_mins),
      preferred_meeting_date: draft.preferred_meeting_date,
      proposed_decision: draft.proposed_decision.trim(),
      financial_impact: draft.financial_impact.trim(),
      confidentiality: normalizeConfidentialityForWrite(draft.confidentiality),
    };
    if (draft.agenda_title.trim() !== (activeItem.agenda_title ?? "").trim()) {
      patch.agenda_title = draft.agenda_title.trim();
    }
    if (isRootSelected) {
      Object.assign(patch, {
        committee: draft.committee,
        governance_body_id: draft.governance_body_id,
        meeting_type: draft.meeting_type,
        agenda_category: draft.agenda_category,
        submitting_division: draft.submitting_division.trim(),
        owner_user_id: draft.owner_user_id,
        background_summary: draft.background_summary.trim(),
      });
    }
    const ok = await onSaveItemFields(activeItem.id, patch);
    if (ok) {
      composerManager.setPendingMetaPatch(root.id, studioMeta.business_version, activeItem.id, null, composerScope);
      onMetaDirtyChange?.(activeItem.id, null);
      setFieldErrors({});
      toast.success(locale === "bn" ? "গভর্ন্যান্স তথ্য সংরক্ষিত হয়েছে।" : "Governance details saved.");
    }
  };

  const selectUserLabel = locale === "bn" ? "— ব্যবহারকারী নির্বাচন করুন —" : "— Select User —";
  const selectBodyLabel = locale === "bn" ? "— গভর্ন্যান্স বডি নির্বাচন করুন —" : "— Select Governance Body —";
  const selectMeetingLabel = locale === "bn" ? "— সভার ধরন নির্বাচন করুন —" : "— Select Meeting Type —";
  // IDs are the values of these selectors. Display names can be shared.
  const availableUsers = loadGovernanceCandidates
    ? scopedCandidates
    : activeUsers.map((u) => ({ id: u.id, name: u.name, role: u.position || u.employee_id || "" }));
  const userOpts = [
    { value: "", label: selectUserLabel },
    ...availableUsers.map((u) => ({
      value: u.id,
      label: availableUsers.filter((other) => other.name === u.name).length > 1
        ? `${u.name} · ${u.role || "User"} · ${u.id.slice(0, 8)}`
        : u.name,
    })),
  ];
  const bodyOpts = [
    { value: "", label: selectBodyLabel },
    ...bodyCatalog.filter((b) => Boolean(b.id)).map((b) => ({
      value: b.id,
      label: bodyCatalog.filter((other) => other.name === b.name).length > 1
        ? `${b.name} · ${b.id}`
        : b.name,
    })),
  ];
  if (draft.governance_body_id && !bodyOpts.some((o) => o.value === draft.governance_body_id)) {
    bodyOpts.push({ value: draft.governance_body_id, label: `${draft.committee || draft.governance_body_id} (unavailable)` });
  }
  for (const id of [draft.owner_user_id, draft.presenter_user_id]) {
    if (id && !userOpts.some((o) => o.value === id)) userOpts.push({ value: id, label: "Saved user (unavailable)" });
  }

  const isLegacyRestricted = draft.confidentiality === "Restricted";
  const displayedConfValue = isStrictConfidentiality(draft.confidentiality)
    ? "Strictly Confidential"
    : draft.confidentiality;
  const confOpts = withCurrentOption([...CANONICAL_CONFIDENTIALITY_LEVELS], displayedConfValue);
  const needsDecision =
    draft.voting_required === "Yes" || DECISION_REQUIRED_PURPOSES.has(draft.purpose.trim());
  const headerSaveLabel = saving ? builderCopy.savingState : saveStatusText;

  // Quick readiness summary per item for compact item selector
  const itemHasPending = (itemId: string) =>
    Boolean(
      composerManager.getPendingMetaPatch(root.id, studioMeta.business_version, itemId, composerScope),
    );
  const itemNeedsGovernanceCheck = (item: AgendaSubmission, isRoot: boolean): boolean => {
    const titleTrim = (item.agenda_title ?? "").trim();
    if (!titleTrim || codePointLength(titleTrim) > AGENDA_TITLE_MAX_CP) return true;
    const decNeed =
      item.voting_required === "Yes" || DECISION_REQUIRED_PURPOSES.has((item.purpose ?? "").trim());
    const decTrim = (item.proposed_decision ?? "").trim();
    if (decNeed && !decTrim) return true;
    if (codePointLength(item.proposed_decision ?? "") > AGENDA_DECISION_MAX_CP) return true;
    if (codePointLength(item.financial_impact ?? "") > AGENDA_FINANCIAL_MAX_CP) return true;
    if (item.preferred_meeting_date && validatePreferredAgendaDate(item.preferred_meeting_date)) {
      return true;
    }
    if (item.confidentiality && !isKnownConfidentiality(item.confidentiality)) return true;

    if (isRoot) {
      const ext = item as AgendaExtendedSubmission;
      const rootDurErr = validateAgendaDuration(agendaDurationInput(item.estimated_duration), false);
      return (
        !(item.committee ?? "").trim() ||
        !(item.meeting_type ?? "").trim() ||
        !(item.submitting_division ?? "").trim() ||
        codePointLength((item.submitting_division ?? "").trim()) > AGENDA_DIVISION_MAX_CP ||
        codePointLength(ext.background_summary ?? "") > AGENDA_SUMMARY_MAX_CP ||
        !(item.owner_user_id ?? "").trim() ||
        !(ext.presenter_user_id ?? "").trim() ||
        !(item.purpose ?? "").trim() ||
        Boolean(rootDurErr)
      );
    }
    const rootRank = confidentialityRank(root.confidentiality);
    const childConfTooLow =
      rootRank > 0 && confidentialityRank(item.confidentiality) < rootRank;
    const durOk = !validateAgendaDuration(agendaDurationInput(item.estimated_duration), true);
    return !(item.purpose ?? "").trim() || !durOk || childConfTooLow;
  };

  return (
    <div
      ref={containerRef}
      data-testid="agenda-governance-stage"
      style={{
        display: "flex",
        flexDirection: "column",
        flex: 1,
        height: "100%",
        minHeight: 0,
        backgroundColor: "var(--color-background)",
      }}
    >
      {/* Single-row consistent header */}
      <header
        data-testid="agenda-governance-header"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          padding: compactHeader ? "8px 10px" : "8px 16px",
          backgroundColor: "var(--color-surface)",
          borderBottom: "1px solid var(--color-border)",
          flexShrink: 0,
          flexWrap: "nowrap",
          minHeight: 48,
          overflow: "hidden",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: compactHeader ? 6 : 10, minWidth: 0, flex: "1 1 auto", overflow: "hidden" }}>
          <Button
            variant="ghost"
            size="sm"
            leadingIcon={ArrowLeft}
            onClick={onBackToBuilder}
            disabled={saving}
          >
            {copy.backToPrepare}
          </Button>
          <span
            style={{
              fontSize: compactHeader ? "0.82rem" : "0.88rem",
              fontWeight: 700,
              color: "var(--color-text-primary)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              minWidth: 0,
            }}
            title={root.agenda_title || "Untitled Agenda"}
          >
            {root.agenda_title || "Untitled Agenda"}
          </span>
          <span
            style={{
              fontSize: "0.72rem",
              fontWeight: 700,
              fontVariantNumeric: "tabular-nums",
              color: "var(--color-text-secondary)",
              padding: "2px 6px",
              borderRadius: 4,
              backgroundColor: "var(--color-surface-secondary)",
              flexShrink: 0,
            }}
          >
            v{studioMeta.business_version}
          </span>
          {!compactHeader && (
            <span style={{ flexShrink: 0 }}>
              <StatusBadge value={root.approval_status ?? "Draft"} />
            </span>
          )}
          <span
            data-testid="governance-save-status"
            style={{
              fontSize: "0.73rem",
              color:
                headerSaveLabel === builderCopy.saveFailedState
                  ? "var(--color-error)"
                  : headerSaveLabel === builderCopy.unsavedChanges
                    ? "var(--color-warning)"
                    : "var(--color-text-muted)",
              fontWeight:
                headerSaveLabel === builderCopy.unsavedChanges || headerSaveLabel === builderCopy.saveFailedState
                  ? 600
                  : 400,
              whiteSpace: "nowrap",
              flexShrink: 0,
            }}
          >
            {headerSaveLabel}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: compactHeader ? 4 : 8, flexShrink: 0 }}>
          <Button
            variant="secondary"
            size="sm"
            leadingIcon={compactHeader ? undefined : Save}
            onClick={onSaveDraft}
            disabled={saving}
          >
            {builderCopy.saveDraft}
          </Button>
          <Button
            variant="primary"
            size="sm"
            trailingIcon={ArrowRight}
            onClick={onSaveAndProceedToTemplates}
            disabled={saving}
            aria-label={copy.saveAndProceed}
          >
            {compactHeader ? builderCopy.saveAndProceedShort : copy.saveAndProceed}
          </Button>
          <button
            type="button"
            className="app-modal-close"
            onClick={onBackToRegister}
            aria-label={locale === "bn" ? "বন্ধ করুন" : "Close modal"}
            style={{ flexShrink: 0 }}
          >
            <X size={16} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
        <div style={{ maxWidth: 1080, margin: "0 auto", padding: compactHeader ? "16px 12px 48px" : "22px 24px 56px" }}>
          {/* Stage intro */}
          <div style={{ marginBottom: 18 }}>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "var(--color-primary)", fontSize: "0.76rem", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.04em" }}>
              <Shield size={14} aria-hidden="true" />
              <span>{copy.badge}</span>
            </div>
            <h1 style={{ margin: "4px 0 6px", fontSize: "1.2rem", fontWeight: 700, color: "var(--color-text-primary)" }}>
              {copy.heading}
            </h1>
            <p style={{ margin: 0, fontSize: "0.84rem", color: "var(--color-text-secondary)", maxWidth: 740 }}>
              {copy.subheading}
            </p>
          </div>

          {errorMessage && (
            <div
              role="alert"
              data-testid="agenda-governance-error"
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 8,
                marginBottom: 16,
                padding: "10px 14px",
                borderRadius: 8,
                border: "1px solid var(--color-error)",
                backgroundColor: "var(--color-error-alpha-8)",
                color: "var(--color-error)",
                fontSize: "0.83rem",
                lineHeight: 1.45,
              }}
            >
              <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Compact selector for Root + every active item & sub-item */}
          <nav
            aria-label={copy.itemSelectorLabel}
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 8,
              marginBottom: 18,
              padding: "12px 14px",
              borderRadius: 10,
              border: "1px solid var(--color-border)",
              backgroundColor: "var(--color-surface)",
            }}
          >
            {outlineNodes.map((node) => {
              const isSelected = node.item.id === activeItem.id;
              const isRoot = node.level === 1;
              const pending = itemHasPending(node.item.id);
              const needsAttention = itemNeedsGovernanceCheck(node.item, isRoot);
              return (
                <button
                  key={node.item.id}
                  type="button"
                  data-testid={`governance-item-tab-${node.item.id}`}
                  aria-current={isSelected ? "step" : undefined}
                  onClick={() => onSelectItem(node.item.id)}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "6px 11px",
                    borderRadius: 7,
                    border: isSelected
                      ? "1.5px solid var(--color-primary)"
                      : "1px solid var(--color-border)",
                    backgroundColor: isSelected
                      ? "var(--color-surface-selected)"
                      : "var(--color-surface-secondary)",
                    color: "var(--color-text-primary)",
                    fontSize: "0.78rem",
                    fontWeight: isSelected ? 700 : 500,
                    cursor: "pointer",
                    maxWidth: 260,
                  }}
                >
                  <span style={{ fontSize: "0.7rem", fontWeight: 700, color: "var(--color-primary)", flexShrink: 0 }}>
                    {isRoot ? "ROOT" : node.serial}
                  </span>
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {node.item.agenda_title || (locale === "bn" ? "শিরোনামহীন" : "Untitled")}
                  </span>
                  {pending ? (
                    <span
                      title={builderCopy.unsavedChanges}
                      style={{ width: 7, height: 7, borderRadius: "50%", backgroundColor: "var(--color-warning)", flexShrink: 0 }}
                    />
                  ) : needsAttention ? (
                    <AlertCircle size={12} style={{ color: "var(--color-warning)", flexShrink: 0 }} aria-hidden="true" />
                  ) : (
                    <CheckCircle2 size={12} style={{ color: "var(--color-success)", flexShrink: 0 }} aria-hidden="true" />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Main Governance Form Card */}
          <section
            ref={formRef}
            style={{
              backgroundColor: "var(--color-surface)",
              border: "1px solid var(--color-border)",
              borderRadius: 10,
              padding: compactHeader ? "16px 14px" : "22px 24px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 16, flexWrap: "wrap" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <FileText size={16} style={{ color: "var(--color-primary)" }} aria-hidden="true" />
                <h2 style={{ margin: 0, fontSize: "1rem", fontWeight: 700, color: "var(--color-text-primary)" }}>
                  {isRootSelected
                    ? copy.rootSectionTitle
                    : `${copy.itemSectionTitle} · ${activeNode.serial}`}
                </h2>
              </div>
              {isLegacyRestricted && (
                <span style={{ fontSize: "0.73rem", color: "var(--color-warning)", fontWeight: 600 }}>
                  {locale === "bn"
                    ? "লিগ্যাসি Restricted মানটি Strictly Confidential হিসেবে পড়া হয়েছে।"
                    : "Legacy Restricted value is read as Strictly Confidential."}
                </span>
              )}
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))",
                gap: 14,
              }}
            >
              <GovField
                fieldKey="title"
                label={isRootSelected ? (locale === "bn" ? "এজেন্ডার নাম *" : "Agenda Name *") : (locale === "bn" ? "আইটেমের শিরোনাম *" : "Item Title *")}
                value={draft.agenda_title}
                error={fieldErrors.title}
                disabled={!editable}
                onChange={(v) => updateField({ agenda_title: v }, "title")}
              />

              {isRootSelected && (
                <>
                  <GovField
                    fieldKey="reference"
                    label={locale === "bn" ? "সূত্র নং (স্বয়ংক্রিয়)" : "Reference (read-only)"}
                    value={draft.agenda_reference || activeItem.agenda_id}
                    disabled
                    onChange={() => undefined}
                  />
                  <GovSelect
                    fieldKey="committee"
                    label={locale === "bn" ? "গভর্ন্যান্স বডি *" : "Governance Body *"}
                    value={draft.governance_body_id}
                    options={bodyOpts}
                    error={fieldErrors.committee}
                    disabled={!editable}
                    onChange={(v) => {
                      const matched = bodyCatalog.find((b) => b.id === v);
                      updateField({ committee: matched?.name ?? "", governance_body_id: matched?.id ?? "" }, "committee");
                    }}
                  />
                  <GovSelect
                    fieldKey="meeting_type"
                    label={locale === "bn" ? "সভার ধরন *" : "Meeting Type *"}
                    value={draft.meeting_type || selectMeetingLabel}
                    options={withCurrentOption([selectMeetingLabel, ...MEETING_TYPES], draft.meeting_type)}
                    error={fieldErrors.meeting_type}
                    disabled={!editable}
                    onChange={(v) => updateField({ meeting_type: v.startsWith("—") ? "" : v }, "meeting_type")}
                  />
                  <GovSelect
                    fieldKey="agenda_category"
                    label={locale === "bn" ? "শ্রেণি *" : "Category *"}
                    value={draft.agenda_category}
                    options={withCurrentOption(AGENDA_CATEGORIES, draft.agenda_category)}
                    error={fieldErrors.agenda_category}
                    disabled={!editable}
                    onChange={(v) => updateField({ agenda_category: v }, "agenda_category")}
                  />
                  <GovField
                    fieldKey="submitting_division"
                    label={locale === "bn" ? "দাখিলকারী বিভাগ *" : "Submitting Division *"}
                    value={draft.submitting_division}
                    error={fieldErrors.submitting_division}
                    disabled={!editable}
                    onChange={(v) => updateField({ submitting_division: v }, "submitting_division")}
                  />
                  <GovField
                    fieldKey="submitted_by"
                    label={locale === "bn" ? "দাখিলকারী (স্বয়ংক্রিয়)" : "Submitted By (read-only)"}
                    value={draft.submitted_by}
                    disabled
                    onChange={() => undefined}
                  />
                  <GovSelect
                    fieldKey="owner_user_id"
                    label={locale === "bn" ? "স্বত্বাধিকারী *" : "Owner *"}
                    value={draft.owner_user_id}
                    options={userOpts}
                    error={fieldErrors.owner_user_id}
                    disabled={!editable}
                    onChange={(v) => updateField({ owner_user_id: v }, "owner_user_id")}
                  />
                </>
              )}

              <GovSelect
                fieldKey="presenter_user_id"
                label={
                  isRootSelected
                    ? locale === "bn" ? "উপস্থাপক *" : "Presenter *"
                    : locale === "bn" ? "উপস্থাপক" : "Presenter"
                }
                value={draft.presenter_user_id}
                options={userOpts}
                error={fieldErrors.presenter_user_id}
                disabled={!editable}
                onChange={(v) => updateField({ presenter_user_id: v }, "presenter_user_id")}
              />
              <GovSelect
                fieldKey="purpose"
                label={locale === "bn" ? "উদ্দেশ্য *" : "Purpose *"}
                value={draft.purpose}
                options={withCurrentOption(PURPOSES, draft.purpose)}
                error={fieldErrors.purpose}
                disabled={!editable}
                onChange={(v) => updateField({ purpose: v }, "purpose")}
              />
              <GovSelect
                fieldKey="priority"
                label={locale === "bn" ? "অগ্রাধিকার" : "Priority"}
                value={draft.priority}
                options={withCurrentOption([...PRIORITIES], draft.priority)}
                disabled={!editable}
                onChange={(v) => updateField({ priority: v })}
              />
              <GovSelect
                fieldKey="confidentiality"
                label={locale === "bn" ? "গোপনীয়তা" : "Confidentiality"}
                value={displayedConfValue}
                options={confOpts}
                error={fieldErrors.confidentiality}
                disabled={!editable}
                onChange={(v) => updateField({ confidentiality: v }, "confidentiality")}
              />
              {loadGovernanceCandidates && directoryState !== "ready" && (
                <p role="status" style={{ gridColumn: "1 / -1", fontSize: "0.8rem", color: "var(--color-text-secondary)" }}>
                  {directoryState === "loading"
                    ? (locale === "bn" ? "অনুমোদিত ব্যবহারকারী লোড হচ্ছে।" : "Loading eligible users for this governance body.")
                    : (locale === "bn" ? "এই গোপনীয়তা স্তর বা বডির জন্য অনুমোদিত ব্যবহারকারী পাওয়া যাচ্ছে না।" : "Eligible users are unavailable for this body or confidentiality level. Public and Internal are supported by the current policy.")}
                </p>
              )}
              <GovSelect
                fieldKey="voting_required"
                label={locale === "bn" ? "ভোট প্রয়োজন" : "Voting Required"}
                value={draft.voting_required}
                options={["Yes", "No"]}
                disabled={!editable}
                onChange={(v) => updateField({ voting_required: v }, "proposed_decision")}
              />
              <GovField
                fieldKey="duration_mins"
                label={`${locale === "bn" ? "সময়কাল (১–৪৮০ মিনিট)" : "Duration (1–480 min)"}${!isRootSelected ? " *" : ""}`}
                value={draft.duration_mins}
                inputMode="numeric"
                placeholder={locale === "bn" ? "যেমন ১৫" : "e.g. 15"}
                error={fieldErrors.duration_mins}
                disabled={!editable}
                onChange={(v) => updateField({ duration_mins: v }, "duration_mins")}
              />
              <GovField
                fieldKey="preferred_meeting_date"
                label={locale === "bn" ? "পছন্দের সভার তারিখ" : "Preferred Meeting Date"}
                type="date"
                value={draft.preferred_meeting_date}
                error={fieldErrors.preferred_meeting_date}
                disabled={!editable}
                onChange={(v) => updateField({ preferred_meeting_date: v }, "preferred_meeting_date")}
              />

              <div style={{ gridColumn: "1 / -1", display: "grid", gap: 12 }}>
                {isRootSelected && (
                  <GovTextArea
                    fieldKey="background_summary"
                    label={locale === "bn" ? "প্রেক্ষাপট / সারসংক্ষেপ (ঐচ্ছিক)" : "Background or Summary (optional)"}
                    value={draft.background_summary}
                    error={fieldErrors.background_summary}
                    disabled={!editable}
                    rows={2}
                    maxLengthCp={AGENDA_SUMMARY_MAX_CP}
                    onChange={(v) => updateField({ background_summary: v }, "background_summary")}
                  />
                )}
                <GovTextArea
                  fieldKey="proposed_decision"
                  label={
                    needsDecision
                      ? (locale === "bn" ? "প্রস্তাবিত সিদ্ধান্ত *" : "Proposed Decision *")
                      : (locale === "bn" ? "প্রস্তাবিত সিদ্ধান্ত" : "Proposed Decision")
                  }
                  value={draft.proposed_decision}
                  error={fieldErrors.proposed_decision}
                  disabled={!editable}
                  rows={2}
                  maxLengthCp={AGENDA_DECISION_MAX_CP}
                  onChange={(v) => updateField({ proposed_decision: v }, "proposed_decision")}
                />
                <GovTextArea
                  fieldKey="financial_impact"
                  label={locale === "bn" ? "আর্থিক প্রভাব (ঐচ্ছিক)" : "Financial Impact (optional)"}
                  value={draft.financial_impact}
                  error={fieldErrors.financial_impact}
                  disabled={!editable}
                  rows={2}
                  maxLengthCp={AGENDA_FINANCIAL_MAX_CP}
                  onChange={(v) => updateField({ financial_impact: v }, "financial_impact")}
                />
              </div>
            </div>

            {editable && (
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginTop: 18, paddingTop: 14, borderTop: "1px solid var(--color-border-subtle)", flexWrap: "wrap" }}>
                <span style={{ fontSize: "0.75rem", color: "var(--color-text-secondary)" }}>
                  {draft.confidentiality === "Public"
                    ? (locale === "bn"
                        ? "Public শ্রেণিবিন্যাস কোনো অজ্ঞাতনামা বা উন্মুক্ত প্রবেশাধিকার দেয় না।"
                        : "Public classification does not grant anonymous access.")
                    : copy.eligibilityNotice}
                </span>
                <Button variant="secondary" size="sm" onClick={() => void handleSaveCurrentItem()} disabled={saving}>
                  {isRootSelected ? copy.saveRootDetails : copy.saveItemDetails}
                </Button>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function GovField({
  fieldKey,
  label,
  value,
  onChange,
  disabled,
  error,
  type = "text",
  inputMode,
  placeholder,
}: {
  fieldKey: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  error?: string;
  type?: string;
  inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"];
  placeholder?: string;
}) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "0.76rem", fontWeight: 600, color: "var(--color-text-secondary)" }}>
      <span>{label}</span>
      <input
        data-field-key={fieldKey}
        aria-invalid={Boolean(error)}
        type={type}
        inputMode={inputMode}
        placeholder={placeholder}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        style={{
          border: `1px solid ${error ? "var(--color-error)" : "var(--color-border)"}`,
          borderRadius: 6,
          padding: "7px 10px",
          fontSize: "0.83rem",
          fontWeight: 400,
          backgroundColor: disabled ? "var(--color-input-disabled)" : "var(--color-input-background)",
          color: "var(--color-text-primary)",
        }}
      />
      {error && <span role="alert" style={{ color: "var(--color-error)", fontWeight: 500, fontSize: "0.73rem" }}>{error}</span>}
    </label>
  );
}

function GovSelect({
  fieldKey,
  label,
  value,
  options,
  onChange,
  disabled,
  error,
}: {
  fieldKey: string;
  label: string;
  value: string;
  options: readonly (string | { value: string; label: string })[];
  onChange: (v: string) => void;
  disabled?: boolean;
  error?: string;
}) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "0.76rem", fontWeight: 600, color: "var(--color-text-secondary)" }}>
      <span>{label}</span>
      <select
        data-field-key={fieldKey}
        aria-invalid={Boolean(error)}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        style={{
          border: `1px solid ${error ? "var(--color-error)" : "var(--color-border)"}`,
          borderRadius: 6,
          padding: "7px 10px",
          fontSize: "0.83rem",
          fontWeight: 400,
          backgroundColor: disabled ? "var(--color-input-disabled)" : "var(--color-input-background)",
          color: "var(--color-text-primary)",
        }}
      >
        {options.map((opt) => {
          const value = typeof opt === "string" ? opt : opt.value;
          const label = typeof opt === "string" ? opt : opt.label;
          return <option key={value} value={value}>{label}</option>;
        })}
      </select>
      {error && <span role="alert" style={{ color: "var(--color-error)", fontWeight: 500, fontSize: "0.73rem" }}>{error}</span>}
    </label>
  );
}

function GovTextArea({
  fieldKey,
  label,
  value,
  onChange,
  disabled,
  error,
  rows = 2,
  maxLengthCp,
}: {
  fieldKey: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  error?: string;
  rows?: number;
  maxLengthCp?: number;
}) {
  const len = maxLengthCp ? codePointLength(value) : 0;
  const overLimit = Boolean(maxLengthCp && len > maxLengthCp);
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "0.76rem", fontWeight: 600, color: "var(--color-text-secondary)" }}>
      <span style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <span>{label}</span>
        {maxLengthCp && (
          <span
            style={{
              fontSize: "0.69rem",
              fontWeight: overLimit ? 700 : 400,
              fontVariantNumeric: "tabular-nums",
              color: overLimit ? "var(--color-error)" : "var(--color-text-muted)",
            }}
          >
            {len}/{maxLengthCp}
          </span>
        )}
      </span>
      <textarea
        data-field-key={fieldKey}
        aria-invalid={Boolean(error || overLimit)}
        value={value}
        disabled={disabled}
        rows={rows}
        onChange={(e) => onChange(e.target.value)}
        style={{
          border: `1px solid ${error || overLimit ? "var(--color-error)" : "var(--color-border)"}`,
          borderRadius: 6,
          padding: "7px 10px",
          fontSize: "0.83rem",
          fontWeight: 400,
          fontFamily: "inherit",
          resize: "vertical",
          backgroundColor: disabled ? "var(--color-input-disabled)" : "var(--color-input-background)",
          color: "var(--color-text-primary)",
        }}
      />
      {error && <span role="alert" style={{ color: "var(--color-error)", fontWeight: 500, fontSize: "0.73rem" }}>{error}</span>}
    </label>
  );
}
