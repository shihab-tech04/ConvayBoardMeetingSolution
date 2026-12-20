import React, { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  AlertCircle,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  FileText,
  Paperclip,
  Upload,
  Users,
  X,
} from "lucide-react";
import type {
  AgendaDocumentLink,
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
} from "../../../data/boardMeetingData";
import {
  AGENDA_CATEGORIES,
  CONFIDENTIALITY_LEVELS,
  MEETING_TYPES,
  PRIORITIES,
} from "../../../data/boardMeetingData";
import type { BmsUser } from "../../../data/bmsUsers";
import { resolvePinnedAgendaPreview } from "../agendaAttachmentVersions";
import { agendaDurationInput, agendaDurationPayload, validateAgendaDuration } from "../agendaSchedulingFields";
import { validatePreferredAgendaDate } from "../agendaDecisionContext";
import { Button } from "../../buttons/Button";
import type { ScopedComposerStateManager } from "./agendaComposerStore";
import { AGENDA_STUDIO_COPY, type AgendaUiLocale } from "./agendaLocalization";
import {
  isStrictConfidentiality,
  normalizeConfidentialityForWrite,
} from "./agendaPermissionsAndApproval";
import type { AgendaStudioBackendCapabilities } from "./agendaStudioApi";
import type {
  AgendaExtendedSubmission,
  AgendaGovernanceBodyOption,
  AgendaStagedAttachmentLink,
} from "./agendaStudioTypes";

const PURPOSES = ["For Information", "For Discussion", "For Review", "For Approval", "For Decision"];

export interface AgendaItemContextPanelProps {
  agendaId: string;
  businessVersion: number;
  selectedItem: AgendaSubmission;
  selectedSerial: string;
  isRootSelected: boolean;
  editable: boolean;
  locale: AgendaUiLocale;
  activeUsers: readonly BmsUser[];
  governanceBodyOptions: readonly string[];
  governanceBodies?: readonly AgendaGovernanceBodyOption[];
  itemLinks: readonly AgendaDocumentLink[];
  itemStagedAttachments?: readonly AgendaStagedAttachmentLink[];
  documents: readonly BoardDocument[];
  versions: readonly DocumentVersion[];
  saving: boolean;
  docBusy: boolean;
  backendCapabilities?: AgendaStudioBackendCapabilities;
  composerManager?: ScopedComposerStateManager;
  composerScope?: { userId?: string; tenantId?: string };
  validationFocus?: { itemId: string; fieldKey?: string; message?: string; nonce: number } | null;
  governanceMode?: "inline" | "stage_link";
  onOpenGovernanceStage?: () => void;
  onEditRecipients?: () => void;
  onMetaDirtyChange?: (itemId: string, patch: Record<string, unknown> | null) => void;
  onSaveItemFields: (itemId: string, patch: Record<string, unknown>) => Promise<boolean>;
  onUploadDocument: (itemId: string) => void;
  onToggleDocumentLink: (itemId: string, docId: string) => void;
  onUnlinkDocument: (itemId: string, docId: string, linkId?: string, versionId?: string) => void;
  onPreviewDocument: (itemId: string, docId: string, versionId?: string) => void;
  onUnlinkStagedAttachment?: (itemId: string, linkId: string, uploadId: string) => void;
  onPreviewStagedAttachment?: (uploadId: string, fileName: string) => void;
}

interface MetaDraftState {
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

function buildInitialMetaDraft(item: AgendaSubmission): MetaDraftState {
  const ext = item as AgendaExtendedSubmission;
  return {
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

export function AgendaItemContextPanel({
  agendaId,
  businessVersion,
  selectedItem,
  selectedSerial,
  isRootSelected,
  editable,
  locale,
  activeUsers,
  governanceBodyOptions,
  governanceBodies,
  itemLinks,
  itemStagedAttachments = [],
  documents,
  versions,
  saving,
  docBusy,
  backendCapabilities,
  composerManager,
  composerScope,
  validationFocus,
  governanceMode = "inline",
  onOpenGovernanceStage,
  onEditRecipients,
  onMetaDirtyChange,
  onSaveItemFields,
  onUploadDocument,
  onToggleDocumentLink,
  onUnlinkDocument,
  onPreviewDocument,
  onUnlinkStagedAttachment,
  onPreviewStagedAttachment,
}: AgendaItemContextPanelProps) {
  const copy = AGENDA_STUDIO_COPY[locale].builder;
  const [titleInput, setTitleInput] = useState(selectedItem.agenda_title ?? "");
  const [fieldsExpanded, setFieldsExpanded] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [stagingNoticeOpen, setStagingNoticeOpen] = useState(false);
  const [docSearch, setDocSearch] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const attachMenuRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const [metaDraft, setMetaDraft] = useState<MetaDraftState>(() => buildInitialMetaDraft(selectedItem));

  const bodyCatalog = useMemo<AgendaGovernanceBodyOption[]>(() => {
    if (governanceBodies && governanceBodies.length > 0) return [...governanceBodies];
    return governanceBodyOptions.map((name) => ({ id: "", name }));
  }, [governanceBodies, governanceBodyOptions]);

  // Restore any pending unsaved metadata patch when switching items or refreshing
  useEffect(() => {
    const base = buildInitialMetaDraft(selectedItem);
    const pending = composerManager?.getPendingMetaPatch(
      agendaId,
      businessVersion,
      selectedItem.id,
      composerScope,
    );
    if (pending) {
      setTitleInput(
        typeof pending.agenda_title === "string"
          ? pending.agenda_title
          : selectedItem.agenda_title ?? "",
      );
      setMetaDraft({
        ...base,
        committee: typeof pending.committee === "string" ? pending.committee : base.committee,
        governance_body_id:
          typeof pending.governance_body_id === "string"
            ? pending.governance_body_id
            : base.governance_body_id,
        meeting_type:
          typeof pending.meeting_type === "string" ? pending.meeting_type : base.meeting_type,
        agenda_category:
          typeof pending.agenda_category === "string"
            ? pending.agenda_category
            : base.agenda_category,
        submitting_division:
          typeof pending.submitting_division === "string"
            ? pending.submitting_division
            : base.submitting_division,
        owner_user_id:
          typeof pending.owner_user_id === "string" ? pending.owner_user_id : base.owner_user_id,
        presenter_user_id:
          typeof pending.presenter_user_id === "string"
            ? pending.presenter_user_id
            : base.presenter_user_id,
        purpose: typeof pending.purpose === "string" ? pending.purpose : base.purpose,
        priority: typeof pending.priority === "string" ? pending.priority : base.priority,
        confidentiality:
          typeof pending.confidentiality === "string"
            ? pending.confidentiality
            : base.confidentiality,
        voting_required:
          typeof pending.voting_required === "string"
            ? pending.voting_required
            : base.voting_required,
        duration_mins:
          typeof pending.estimated_duration === "string"
            ? agendaDurationInput(pending.estimated_duration)
            : base.duration_mins,
        preferred_meeting_date:
          typeof pending.preferred_meeting_date === "string"
            ? pending.preferred_meeting_date
            : base.preferred_meeting_date,
        proposed_decision:
          typeof pending.proposed_decision === "string"
            ? pending.proposed_decision
            : base.proposed_decision,
        financial_impact:
          typeof pending.financial_impact === "string"
            ? pending.financial_impact
            : base.financial_impact,
        background_summary:
          typeof pending.background_summary === "string"
            ? pending.background_summary
            : base.background_summary,
      });
    } else {
      setTitleInput(selectedItem.agenda_title ?? "");
      setMetaDraft(base);
    }
    setFieldErrors({});
    setAttachMenuOpen(false);
    setStagingNoticeOpen(false);
  }, [selectedItem, agendaId, businessVersion, composerManager, composerScope]);

  // Compute exact dirty metadata diff against persisted selectedItem
  const computePendingPatch = (nextTitle: string, nextMeta: MetaDraftState): Record<string, unknown> | null => {
    const base = buildInitialMetaDraft(selectedItem);
    const patch: Record<string, unknown> = {};

    if (nextTitle.trim() !== (selectedItem.agenda_title ?? "").trim()) {
      patch.agenda_title = nextTitle;
    }
    if (nextMeta.purpose !== base.purpose) patch.purpose = nextMeta.purpose;
    if (nextMeta.presenter_user_id !== base.presenter_user_id) {
      patch.presenter_user_id = nextMeta.presenter_user_id;
    }
    if (nextMeta.priority !== base.priority) patch.priority = nextMeta.priority;
    if (nextMeta.voting_required !== base.voting_required) {
      patch.voting_required = nextMeta.voting_required;
    }
    if (nextMeta.duration_mins !== base.duration_mins) {
      patch.estimated_duration = agendaDurationPayload(nextMeta.duration_mins);
    }
    if (nextMeta.preferred_meeting_date !== base.preferred_meeting_date) {
      patch.preferred_meeting_date = nextMeta.preferred_meeting_date;
    }
    if (nextMeta.proposed_decision !== base.proposed_decision) {
      patch.proposed_decision = nextMeta.proposed_decision;
    }
    if (nextMeta.financial_impact !== base.financial_impact) {
      patch.financial_impact = nextMeta.financial_impact;
    }
    if (nextMeta.confidentiality !== base.confidentiality) {
      patch.confidentiality = normalizeConfidentialityForWrite(nextMeta.confidentiality);
    }
    if (isRootSelected) {
      if (nextMeta.committee !== base.committee || nextMeta.governance_body_id !== base.governance_body_id) {
        patch.committee = nextMeta.committee;
        patch.governance_body_id = nextMeta.governance_body_id;
      }
      if (nextMeta.meeting_type !== base.meeting_type) patch.meeting_type = nextMeta.meeting_type;
      if (nextMeta.agenda_category !== base.agenda_category) {
        patch.agenda_category = nextMeta.agenda_category;
      }
      if (nextMeta.submitting_division !== base.submitting_division) {
        patch.submitting_division = nextMeta.submitting_division;
      }
      if (nextMeta.owner_user_id !== base.owner_user_id) {
        patch.owner_user_id = nextMeta.owner_user_id;
      }
      if (nextMeta.background_summary !== base.background_summary) {
        patch.background_summary = nextMeta.background_summary;
      }
    }
    return Object.keys(patch).length > 0 ? patch : null;
  };

  const syncPendingMeta = (nextTitle: string, nextMeta: MetaDraftState) => {
    const patch = computePendingPatch(nextTitle, nextMeta);
    composerManager?.setPendingMetaPatch(agendaId, businessVersion, selectedItem.id, patch, composerScope);
    onMetaDirtyChange?.(selectedItem.id, patch);
  };

  const updateMeta = (updater: Partial<MetaDraftState>, clearErrorKey?: string) => {
    setMetaDraft((prev) => {
      const next = { ...prev, ...updater };
      syncPendingMeta(titleInput, next);
      return next;
    });
    if (clearErrorKey) {
      setFieldErrors((p) => ({ ...p, [clearErrorKey]: "" }));
    }
  };

  useEffect(() => {
    if (!validationFocus || validationFocus.itemId !== selectedItem.id) return;
    const key = validationFocus.fieldKey;
    if (key === "description") {
      const t = window.setTimeout(() => {
        const composerEl = document.querySelector<HTMLElement>(
          '[data-unified-composer="true"] .ProseMirror, [data-unified-composer="true"]',
        );
        composerEl?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
        composerEl?.focus?.();
      }, 40);
      return () => window.clearTimeout(t);
    }
    if (key && key !== "title") {
      setFieldsExpanded(true);
    }
    if (key) {
      setFieldErrors((prev) => ({
        ...prev,
        [key]: validationFocus.message || (locale === "bn" ? "এই তথ্যটি আবশ্যক।" : "This field is required."),
      }));
      const t = window.setTimeout(() => {
        const el = panelRef.current?.querySelector<HTMLElement>(`[data-field-key="${key}"]`);
        el?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
        el?.focus?.();
      }, 45);
      return () => window.clearTimeout(t);
    }
  }, [validationFocus, selectedItem.id, locale]);

  useEffect(() => {
    if (!attachMenuOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (attachMenuRef.current && !attachMenuRef.current.contains(e.target as Node)) {
        setAttachMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAttachMenuOpen(false);
    };
    document.addEventListener("mousedown", onOutside);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onOutside);
      document.removeEventListener("keydown", onKey);
    };
  }, [attachMenuOpen]);

  const linkedDocIds = useMemo(() => itemLinks.map((l) => l.document_id), [itemLinks]);

  const handleSaveTitle = async () => {
    if (!editable) return;
    const trimmed = titleInput.trim();
    if (!trimmed) {
      toast.error(locale === "bn" ? "শিরোনাম আবশ্যক।" : "Title is required.");
      setTitleInput(selectedItem.agenda_title ?? "");
      syncPendingMeta(selectedItem.agenda_title ?? "", metaDraft);
      return;
    }
    if (trimmed !== (selectedItem.agenda_title ?? "")) {
      const ok = await onSaveItemFields(selectedItem.id, { agenda_title: trimmed });
      if (ok) {
        const remaining = computePendingPatch(trimmed, metaDraft);
        if (remaining) {
          delete remaining.agenda_title;
        }
        const cleaned = remaining && Object.keys(remaining).length > 0 ? remaining : null;
        composerManager?.setPendingMetaPatch(agendaId, businessVersion, selectedItem.id, cleaned, composerScope);
        onMetaDirtyChange?.(selectedItem.id, cleaned);
      }
    }
  };

  const handleSaveMetadata = async () => {
    if (!editable) return;
    const errs: Record<string, string> = {};
    const durErr = validateAgendaDuration(metaDraft.duration_mins, !isRootSelected);
    if (durErr) errs.duration_mins = durErr;
    const dateErr = validatePreferredAgendaDate(metaDraft.preferred_meeting_date);
    if (dateErr) errs.preferred_meeting_date = dateErr;
    if (!metaDraft.purpose) errs.purpose = copy.purposeRequired;
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      return;
    }

    const patch: Record<string, unknown> = {
      purpose: metaDraft.purpose,
      presenter_user_id: metaDraft.presenter_user_id,
      priority: metaDraft.priority,
      voting_required: metaDraft.voting_required,
      estimated_duration: agendaDurationPayload(metaDraft.duration_mins),
      preferred_meeting_date: metaDraft.preferred_meeting_date,
      proposed_decision: metaDraft.proposed_decision.trim(),
      financial_impact: metaDraft.financial_impact.trim(),
      confidentiality: normalizeConfidentialityForWrite(metaDraft.confidentiality),
    };
    if (titleInput.trim() && titleInput.trim() !== (selectedItem.agenda_title ?? "").trim()) {
      patch.agenda_title = titleInput.trim();
    }
    if (isRootSelected) {
      Object.assign(patch, {
        committee: metaDraft.committee,
        governance_body_id: metaDraft.governance_body_id,
        meeting_type: metaDraft.meeting_type,
        agenda_category: metaDraft.agenda_category,
        submitting_division: metaDraft.submitting_division.trim(),
        owner_user_id: metaDraft.owner_user_id,
        background_summary: metaDraft.background_summary.trim(),
      });
    }
    const ok = await onSaveItemFields(selectedItem.id, patch);
    if (ok) {
      composerManager?.setPendingMetaPatch(agendaId, businessVersion, selectedItem.id, null, composerScope);
      onMetaDirtyChange?.(selectedItem.id, null);
      toast.success(locale === "bn" ? "আইটেম মেটাডেটা সংরক্ষিত হয়েছে।" : "Item metadata saved.");
      setFieldErrors({});
    }
  };

  const selectUserLabel = locale === "bn" ? "— ব্যবহারকারী নির্বাচন করুন —" : "— Select User —";
  const selectBodyLabel = locale === "bn" ? "— গভর্ন্যান্স বডি নির্বাচন করুন —" : "— Select Governance Body —";
  const selectMeetingLabel = locale === "bn" ? "— সভার ধরন নির্বাচন করুন —" : "— Select Meeting Type —";
  const uLabel = (id: string) => activeUsers.find((u) => u.id === id)?.name ?? selectUserLabel;
  const uId = (name: string) =>
    !name || name.startsWith("—") ? "" : activeUsers.find((u) => u.name === name)?.id ?? "";
  const userNameOpts = [selectUserLabel, ...activeUsers.map((u) => u.name)];
  const bodyOpts = [
    selectBodyLabel,
    ...new Set([...bodyCatalog.map((b) => b.name), ...(metaDraft.committee ? [metaDraft.committee] : [])]),
  ];

  // Canonical confidentiality dropdown options; display legacy "Restricted" cleanly as "Strictly Confidential"
  // while keeping legacy value readable until changed.
  const displayedConfValue = isStrictConfidentiality(metaDraft.confidentiality)
    ? "Strictly Confidential"
    : metaDraft.confidentiality;
  const confidentialityOpts = withCurrentOption(CONFIDENTIALITY_LEVELS, displayedConfValue);

  const availableDocs = documents.filter(
    (d) =>
      d.approval_status !== "Archived" &&
      (!docSearch.trim() ||
        (d.doc_name ?? d.file_name ?? "").toLowerCase().includes(docSearch.toLowerCase())),
  );

  const c05Available = backendCapabilities?.privateUploadStagingAvailable === true;

  const handleUploadActionClick = () => {
    setAttachMenuOpen(false);
    if (!c05Available) {
      setStagingNoticeOpen(true);
      toast.info(copy.privateUploadUnavailableTitle);
      return;
    }
    onUploadDocument(selectedItem.id);
  };

  return (
    <div
      ref={panelRef}
      style={{
        padding: "10px 14px",
        borderBottom: "1px solid var(--color-border)",
        backgroundColor: "var(--color-surface)",
        flexShrink: 0,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
        <span
          style={{
            fontSize: "0.72rem",
            fontWeight: 700,
            fontVariantNumeric: "tabular-nums",
            color: "var(--color-primary)",
            padding: "2px 6px",
            borderRadius: 4,
            backgroundColor: "var(--color-surface-selected)",
          }}
        >
          {isRootSelected ? "ROOT" : selectedSerial}
        </span>
        <input
          data-field-key="title"
          aria-label={copy.selectedItemTitleAria}
          aria-invalid={Boolean(fieldErrors.title)}
          value={titleInput}
          readOnly={!editable}
          onChange={(e) => {
            const next = e.target.value;
            setTitleInput(next);
            syncPendingMeta(next, metaDraft);
            if (fieldErrors.title) setFieldErrors((p) => ({ ...p, title: "" }));
          }}
          onBlur={() => void handleSaveTitle()}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              (e.currentTarget as HTMLInputElement).blur();
            }
          }}
          style={{
            flex: 1,
            minWidth: 0,
            border: fieldErrors.title ? "1px solid var(--color-error)" : "1px solid transparent",
            borderRadius: 6,
            padding: "3px 6px",
            fontSize: "0.9rem",
            fontWeight: 700,
            backgroundColor: "transparent",
            color: "var(--color-text-primary)",
          }}
        />
        {isRootSelected && editable && onEditRecipients && (
          <button
            type="button"
            onClick={onEditRecipients}
            disabled={saving}
            style={smallActionBtnStyle}
            title={copy.editRecipients}
          >
            <Users size={11} aria-hidden="true" />
            <span>{copy.editRecipients}</span>
          </button>
        )}
      </div>
      {fieldErrors.title && (
        <div role="alert" style={{ fontSize: "0.72rem", color: "var(--color-error)", marginBottom: 6 }}>
          {fieldErrors.title}
        </div>
      )}

      {/* Single consolidated Attach button + Governance Fields toggle */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <div
          ref={attachMenuRef}
          style={{ position: "relative", display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", fontSize: "0.75rem", color: "var(--color-text-secondary)" }}
        >
          <Paperclip size={12} aria-hidden="true" />
          <span>
            {locale === "bn" ? "সংযুক্তি" : "Attachments"} ({itemLinks.length + itemStagedAttachments.length})
          </span>
          {editable && (
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={attachMenuOpen}
              disabled={saving || docBusy}
              onClick={() => setAttachMenuOpen((o) => !o)}
              style={smallActionBtnStyle}
            >
              <span>{locale === "bn" ? "যুক্ত করুন" : "Attach"}</span>
              <ChevronDown size={11} />
            </button>
          )}

          {attachMenuOpen && editable && (
            <div
              role="menu"
              style={{
                position: "absolute",
                top: "100%",
                left: 0,
                marginTop: 4,
                minWidth: 215,
                backgroundColor: "var(--color-surface)",
                border: "1px solid var(--color-border)",
                borderRadius: 8,
                boxShadow: "var(--shadow-md)",
                padding: 4,
                zIndex: 45,
              }}
            >
              <button
                type="button"
                role="menuitem"
                data-testid="attach-upload-new-document"
                onClick={handleUploadActionClick}
                style={{
                  ...menuItemStyle,
                  opacity: c05Available ? 1 : 0.72,
                }}
              >
                <Upload size={12} />
                <span>{locale === "bn" ? "নতুন ডকুমেন্ট আপলোড" : "Upload new document"}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="attach-choose-from-library"
                onClick={() => {
                  setAttachMenuOpen(false);
                  setStagingNoticeOpen(false);
                  setPickerOpen((p) => !p);
                }}
                style={menuItemStyle}
              >
                <BookOpen size={12} />
                <span>{locale === "bn" ? "লাইব্রেরি থেকে বাছাই" : "Choose from Document Library"}</span>
              </button>
            </div>
          )}
        </div>

        {governanceMode === "stage_link" ? (
          onOpenGovernanceStage ? (
            <button
              type="button"
              data-testid="open-governance-stage-link"
              onClick={onOpenGovernanceStage}
              style={{
                border: "none",
                backgroundColor: "transparent",
                color: "var(--color-primary)",
                fontSize: "0.75rem",
                fontWeight: 600,
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: 3,
                padding: "2px 4px",
              }}
            >
              <span>{AGENDA_STUDIO_COPY[locale].governance.editInGovernanceStage}</span>
              <ChevronRight size={13} />
            </button>
          ) : null
        ) : (
          <button
            type="button"
            onClick={() => setFieldsExpanded((f) => !f)}
            aria-expanded={fieldsExpanded}
            style={{
              border: "none",
              backgroundColor: "transparent",
              color: "var(--color-primary)",
              fontSize: "0.75rem",
              fontWeight: 600,
              cursor: "pointer",
              display: "inline-flex",
              alignItems: "center",
              gap: 3,
              padding: "2px 4px",
            }}
          >
            {fieldsExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span>{locale === "bn" ? "গভর্ন্যান্স ফিল্ডসমূহ" : "Governance Fields"}</span>
          </button>
        )}
      </div>

      {/* Fail-closed C05 Private Upload Staging Notice (never falls back to public Document Library upload) */}
      {stagingNoticeOpen && !c05Available && (
        <div
          role="status"
          data-testid="c05-staging-unavailable-notice"
          style={{
            marginTop: 8,
            padding: "8px 10px",
            borderRadius: 6,
            border: "1px solid var(--color-warning)",
            backgroundColor: "var(--color-warning-alpha-8)",
            color: "var(--color-text-primary)",
            fontSize: "0.74rem",
            display: "flex",
            alignItems: "flex-start",
            gap: 8,
          }}
        >
          <AlertCircle size={14} style={{ color: "var(--color-warning)", flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, marginBottom: 2 }}>{copy.privateUploadUnavailableTitle}</div>
            <div style={{ color: "var(--color-text-secondary)", lineHeight: 1.45 }}>
              {backendCapabilities?.reason || copy.privateUploadUnavailableBody}
            </div>
          </div>
          <button
            type="button"
            aria-label="Dismiss staging notice"
            onClick={() => setStagingNoticeOpen(false)}
            style={{ border: "none", background: "transparent", cursor: "pointer", padding: 2, color: "var(--color-text-secondary)" }}
          >
            <X size={12} />
          </button>
        </div>
      )}

      {(itemLinks.length > 0 || itemStagedAttachments.length > 0) && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
          {itemStagedAttachments.map((staged) => (
            <span
              key={`staged-${staged.link_id}`}
              data-testid={`staged-attachment-chip-${staged.upload_id}`}
              data-attachment-origin="staged"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                padding: "2px 7px",
                borderRadius: 5,
                border: "1px dashed var(--color-primary)",
                backgroundColor: "var(--color-surface-selected)",
                fontSize: "0.72rem",
                color: "var(--color-text-primary)",
              }}
            >
              <FileText size={11} />
              <span>{staged.file_name}</span>
              <span style={{ opacity: 0.78 }}>
                {locale === "bn" ? "ব্যক্তিগত খসড়া" : "Private draft"}
              </span>
              {onPreviewStagedAttachment && (
                <button
                  type="button"
                  aria-label="Preview staged attachment"
                  onClick={() => onPreviewStagedAttachment(staged.upload_id, staged.file_name)}
                  style={{ border: "none", backgroundColor: "transparent", cursor: "pointer", padding: 2, display: "flex", color: "var(--color-text-secondary)" }}
                >
                  <Eye size={11} />
                </button>
              )}
              {editable && onUnlinkStagedAttachment && (
                <button
                  type="button"
                  aria-label="Remove staged attachment"
                  onClick={() => onUnlinkStagedAttachment(selectedItem.id, staged.link_id, staged.upload_id)}
                  style={{ border: "none", backgroundColor: "transparent", cursor: "pointer", padding: 2, display: "flex", color: "var(--color-text-secondary)" }}
                >
                  <X size={11} />
                </button>
              )}
            </span>
          ))}
          {itemLinks.map((link) => {
            const doc = documents.find((d) => d.id === link.document_id || d.doc_id === link.document_id);
            const pinned = doc && link.document_version_id ? resolvePinnedAgendaPreview(doc, link.document_version_id, versions) : undefined;
            return (
              <span
                key={link.id}
                data-attachment-origin="library"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  padding: "2px 7px",
                  borderRadius: 5,
                  border: "1px solid var(--color-border)",
                  backgroundColor: "var(--color-surface-secondary)",
                  fontSize: "0.72rem",
                  color: "var(--color-text-primary)",
                }}
              >
                <FileText size={11} />
                <span>{doc?.doc_name ?? doc?.file_name ?? link.document_id}</span>
                <span style={{ opacity: 0.7 }}>{pinned ? `v${pinned.version_number}` : "legacy"}</span>
                <button
                  type="button"
                  aria-label="Preview document"
                  onClick={() => onPreviewDocument(selectedItem.id, link.document_id, link.document_version_id)}
                  style={{ border: "none", backgroundColor: "transparent", cursor: "pointer", padding: 2, display: "flex", color: "var(--color-text-secondary)" }}
                >
                  <Eye size={11} />
                </button>
                {editable && (
                  <button
                    type="button"
                    aria-label="Unlink document"
                    onClick={() => onUnlinkDocument(selectedItem.id, link.document_id, link.id, link.document_version_id)}
                    style={{ border: "none", backgroundColor: "transparent", cursor: "pointer", padding: 2, display: "flex", color: "var(--color-text-secondary)" }}
                  >
                    <X size={11} />
                  </button>
                )}
              </span>
            );
          })}
        </div>
      )}

      {pickerOpen && editable && (
        <div style={{ marginTop: 8, border: "1px solid var(--color-border)", borderRadius: 6, maxHeight: 150, overflowY: "auto", backgroundColor: "var(--color-surface)" }}>
          <div style={{ padding: "4px 8px", borderBottom: "1px solid var(--color-border-subtle)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
            <input
              value={docSearch}
              onChange={(e) => setDocSearch(e.target.value)}
              placeholder={locale === "bn" ? "ডকুমেন্ট লাইব্রেরি খুঁজুন…" : "Search document library…"}
              style={{ flex: 1, border: "none", outline: "none", backgroundColor: "transparent", fontSize: "0.76rem", color: "var(--color-text-primary)" }}
            />
            <button
              type="button"
              onClick={() => setPickerOpen(false)}
              style={{ border: "none", backgroundColor: "transparent", color: "var(--color-primary)", fontSize: "0.72rem", cursor: "pointer", fontWeight: 600 }}
            >
              {locale === "bn" ? "বন্ধ" : "Close"}
            </button>
          </div>
          {availableDocs.map((doc) => {
            const linked = linkedDocIds.includes(doc.id);
            return (
              <button
                key={doc.id}
                type="button"
                onClick={() => onToggleDocumentLink(selectedItem.id, doc.id)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  width: "100%",
                  padding: "6px 10px",
                  border: "none",
                  borderBottom: "1px solid var(--color-border-subtle)",
                  backgroundColor: linked ? "var(--color-surface-selected)" : "transparent",
                  cursor: "pointer",
                  fontSize: "0.75rem",
                  color: "var(--color-text-primary)",
                }}
              >
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {doc.doc_name ?? doc.file_name ?? doc.id}
                </span>
                {linked && <Check size={12} style={{ color: "var(--color-primary)" }} />}
              </button>
            );
          })}
        </div>
      )}

      {governanceMode === "inline" && fieldsExpanded && (
        <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--color-border-subtle)" }}>
          <div
            style={{
              maxHeight: 240,
              overflowY: "auto",
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: 8,
            }}
          >
            {isRootSelected && (
              <>
                <MiniField
                  fieldKey="reference"
                  label={locale === "bn" ? "সূত্র নং (স্বয়ংক্রিয়)" : "Reference (read-only)"}
                  value={metaDraft.agenda_reference || selectedItem.agenda_id}
                  error={fieldErrors.reference}
                  disabled
                  onChange={() => undefined}
                />
                <MiniSelect
                  fieldKey="committee"
                  label={locale === "bn" ? "গভর্ন্যান্স বডি *" : "Governance Body *"}
                  value={metaDraft.committee || selectBodyLabel}
                  options={bodyOpts}
                  error={fieldErrors.committee}
                  disabled={!editable}
                  onChange={(v) => {
                    const nextName = v.startsWith("—") ? "" : v;
                    const matched = bodyCatalog.find((b) => b.name === nextName);
                    updateMeta(
                      { committee: nextName, governance_body_id: matched?.id ?? "" },
                      "committee",
                    );
                  }}
                />
                <MiniSelect
                  fieldKey="meeting_type"
                  label={locale === "bn" ? "সভার ধরন *" : "Meeting Type *"}
                  value={metaDraft.meeting_type || selectMeetingLabel}
                  options={withCurrentOption([selectMeetingLabel, ...MEETING_TYPES], metaDraft.meeting_type)}
                  error={fieldErrors.meeting_type}
                  disabled={!editable}
                  onChange={(v) => updateMeta({ meeting_type: v.startsWith("—") ? "" : v }, "meeting_type")}
                />
                <MiniSelect
                  fieldKey="agenda_category"
                  label={locale === "bn" ? "শ্রেণি" : "Category"}
                  value={metaDraft.agenda_category}
                  options={withCurrentOption(AGENDA_CATEGORIES, metaDraft.agenda_category)}
                  error={fieldErrors.agenda_category}
                  disabled={!editable}
                  onChange={(v) => updateMeta({ agenda_category: v }, "agenda_category")}
                />
                <MiniField
                  fieldKey="submitting_division"
                  label={locale === "bn" ? "দাখিলকারী বিভাগ *" : "Division *"}
                  value={metaDraft.submitting_division}
                  error={fieldErrors.submitting_division}
                  disabled={!editable}
                  onChange={(v) => updateMeta({ submitting_division: v }, "submitting_division")}
                />
                <MiniField
                  fieldKey="submitted_by"
                  label={locale === "bn" ? "দাখিলকারী" : "Submitted By"}
                  value={metaDraft.submitted_by}
                  error={fieldErrors.submitted_by}
                  disabled
                  onChange={() => undefined}
                />
                <MiniSelect
                  fieldKey="owner_user_id"
                  label={locale === "bn" ? "স্বত্বাধিকারী *" : "Owner *"}
                  value={uLabel(metaDraft.owner_user_id)}
                  options={userNameOpts}
                  error={fieldErrors.owner_user_id}
                  disabled={!editable}
                  onChange={(v) => updateMeta({ owner_user_id: uId(v) }, "owner_user_id")}
                />
              </>
            )}
            <MiniSelect
              fieldKey="confidentiality"
              label={locale === "bn" ? "গোপনীয়তা" : "Confidentiality"}
              value={displayedConfValue}
              options={confidentialityOpts}
              error={fieldErrors.confidentiality}
              disabled={!editable}
              onChange={(v) => updateMeta({ confidentiality: v }, "confidentiality")}
            />
            <MiniSelect
              fieldKey="purpose"
              label={locale === "bn" ? "উদ্দেশ্য *" : "Purpose *"}
              value={metaDraft.purpose}
              options={withCurrentOption(PURPOSES, metaDraft.purpose)}
              error={fieldErrors.purpose}
              disabled={!editable}
              onChange={(v) => updateMeta({ purpose: v }, "purpose")}
            />
            <MiniSelect
              fieldKey="presenter_user_id"
              label={
                isRootSelected
                  ? locale === "bn" ? "উপস্থাপক *" : "Presenter *"
                  : locale === "bn" ? "উপস্থাপক" : "Presenter"
              }
              value={uLabel(metaDraft.presenter_user_id)}
              options={userNameOpts}
              error={fieldErrors.presenter_user_id}
              disabled={!editable}
              onChange={(v) => updateMeta({ presenter_user_id: uId(v) }, "presenter_user_id")}
            />
            <MiniSelect
              fieldKey="priority"
              label={locale === "bn" ? "অগ্রাধিকার" : "Priority"}
              value={metaDraft.priority}
              options={withCurrentOption([...PRIORITIES], metaDraft.priority)}
              disabled={!editable}
              onChange={(v) => updateMeta({ priority: v })}
            />
            <MiniSelect
              fieldKey="voting_required"
              label={locale === "bn" ? "ভোট প্রয়োজন" : "Voting Required"}
              value={metaDraft.voting_required}
              options={["Yes", "No"]}
              disabled={!editable}
              onChange={(v) => updateMeta({ voting_required: v })}
            />
            <MiniField
              fieldKey="duration_mins"
              label={`${locale === "bn" ? "সময়কাল (মিনিট)" : "Duration (min)"}${!isRootSelected ? " *" : ""}`}
              value={metaDraft.duration_mins}
              error={fieldErrors.duration_mins}
              disabled={!editable}
              onChange={(v) => updateMeta({ duration_mins: v }, "duration_mins")}
            />
            <MiniField
              fieldKey="preferred_meeting_date"
              label={locale === "bn" ? "পছন্দের তারিখ" : "Preferred Date"}
              type="date"
              value={metaDraft.preferred_meeting_date}
              error={fieldErrors.preferred_meeting_date}
              disabled={!editable}
              onChange={(v) => updateMeta({ preferred_meeting_date: v }, "preferred_meeting_date")}
            />
            <div style={{ gridColumn: "1 / -1", display: "grid", gap: 6 }}>
              {isRootSelected && (
                <MiniField
                  fieldKey="background_summary"
                  label={locale === "bn" ? "প্রেক্ষাপট / সারসংক্ষেপ" : "Background / Summary"}
                  value={metaDraft.background_summary}
                  error={fieldErrors.background_summary}
                  disabled={!editable}
                  onChange={(v) => updateMeta({ background_summary: v }, "background_summary")}
                />
              )}
              <MiniField
                fieldKey="proposed_decision"
                label={
                  metaDraft.voting_required === "Yes" ||
                  metaDraft.purpose === "For Decision" ||
                  metaDraft.purpose === "For Approval"
                    ? (locale === "bn" ? "প্রস্তাবিত সিদ্ধান্ত *" : "Proposed Decision *")
                    : (locale === "bn" ? "প্রস্তাবিত সিদ্ধান্ত" : "Proposed Decision")
                }
                value={metaDraft.proposed_decision}
                error={fieldErrors.proposed_decision}
                disabled={!editable}
                onChange={(v) => updateMeta({ proposed_decision: v }, "proposed_decision")}
              />
              <MiniField
                fieldKey="financial_impact"
                label={locale === "bn" ? "আর্থিক প্রভাব" : "Financial Impact"}
                value={metaDraft.financial_impact}
                error={fieldErrors.financial_impact}
                disabled={!editable}
                onChange={(v) => updateMeta({ financial_impact: v }, "financial_impact")}
              />
            </div>
          </div>
          {editable && (
            <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8, paddingTop: 6, borderTop: "1px solid var(--color-border-subtle)" }}>
              <Button variant="secondary" size="sm" onClick={() => void handleSaveMetadata()} disabled={saving}>
                {locale === "bn" ? "আইটেম মেটাডেটা সংরক্ষণ করুন" : "Save Item Metadata"}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function MiniField({
  fieldKey,
  label,
  value,
  onChange,
  disabled,
  error,
  type = "text",
}: {
  fieldKey?: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  error?: string;
  type?: string;
}) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: "0.7rem", color: "var(--color-text-secondary)" }}>
      <span>{label}</span>
      <input
        data-field-key={fieldKey}
        aria-invalid={Boolean(error)}
        type={type}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        style={{
          border: `1px solid ${error ? "var(--color-error)" : "var(--color-border)"}`,
          borderRadius: 5,
          padding: "4px 7px",
          fontSize: "0.76rem",
          backgroundColor: disabled ? "var(--color-input-disabled)" : "var(--color-input-background)",
          color: "var(--color-text-primary)",
        }}
      />
      {error && <span style={{ color: "var(--color-error)" }}>{error}</span>}
    </label>
  );
}

function MiniSelect({
  fieldKey,
  label,
  value,
  options,
  onChange,
  disabled,
  error,
}: {
  fieldKey?: string;
  label: string;
  value: string;
  options: readonly string[];
  onChange: (v: string) => void;
  disabled?: boolean;
  error?: string;
}) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: "0.7rem", color: "var(--color-text-secondary)" }}>
      <span>{label}</span>
      <select
        data-field-key={fieldKey}
        aria-invalid={Boolean(error)}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        style={{
          border: `1px solid ${error ? "var(--color-error)" : "var(--color-border)"}`,
          borderRadius: 5,
          padding: "4px 6px",
          fontSize: "0.76rem",
          backgroundColor: disabled ? "var(--color-input-disabled)" : "var(--color-input-background)",
          color: "var(--color-text-primary)",
        }}
      >
        {options.map((opt) => (
          <option key={opt} value={opt}>
            {opt}
          </option>
        ))}
      </select>
      {error && <span style={{ color: "var(--color-error)" }}>{error}</span>}
    </label>
  );
}

function withCurrentOption(options: readonly string[], current?: string | null): string[] {
  const trimmed = (current ?? "").trim();
  if (!trimmed || options.includes(trimmed)) return [...options];
  return [...options, trimmed];
}

const smallActionBtnStyle: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
  padding: "3px 8px",
  borderRadius: 5,
  border: "1px solid var(--color-border)",
  backgroundColor: "var(--color-surface)",
  color: "var(--color-text-primary)",
  fontSize: "0.72rem",
  cursor: "pointer",
};

const menuItemStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 7,
  width: "100%",
  textAlign: "left",
  padding: "6px 10px",
  border: "none",
  borderRadius: 5,
  backgroundColor: "transparent",
  color: "var(--color-text-primary)",
  fontSize: "0.76rem",
  cursor: "pointer",
};
