import React, { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  FileText,
  Paperclip,
  Upload,
  X,
} from "lucide-react";
import type {
  AgendaDocumentLink,
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
} from "../../../data/boardMeetingData";
import { AGENDA_CATEGORIES, MEETING_TYPES, PRIORITIES } from "../../../data/boardMeetingData";
import type { BmsUser } from "../../../data/bmsUsers";
import { resolvePinnedAgendaPreview } from "../agendaAttachmentVersions";
import { agendaDurationInput, agendaDurationPayload, validateAgendaDuration } from "../agendaSchedulingFields";
import { validatePreferredAgendaDate } from "../agendaDecisionContext";
import { Button } from "../../buttons/Button";
import type { AgendaUiLocale } from "./agendaLocalization";

const PURPOSES = ["For Information", "For Discussion", "For Review", "For Approval", "For Decision"];
const CONFIDENTIAL = ["Public", "Internal", "Confidential", "Restricted"];

export interface AgendaItemContextPanelProps {
  selectedItem: AgendaSubmission;
  selectedSerial: string;
  isRootSelected: boolean;
  editable: boolean;
  locale: AgendaUiLocale;
  activeUsers: readonly BmsUser[];
  governanceBodyOptions: readonly string[];
  itemLinks: readonly AgendaDocumentLink[];
  documents: readonly BoardDocument[];
  versions: readonly DocumentVersion[];
  saving: boolean;
  docBusy: boolean;
  onSaveItemFields: (itemId: string, patch: Record<string, unknown>) => Promise<boolean>;
  onUploadDocument: (itemId: string) => void;
  onToggleDocumentLink: (itemId: string, docId: string) => void;
  onUnlinkDocument: (itemId: string, docId: string) => void;
  onPreviewDocument: (itemId: string, docId: string) => void;
}

export function AgendaItemContextPanel({
  selectedItem,
  selectedSerial,
  isRootSelected,
  editable,
  locale,
  activeUsers,
  governanceBodyOptions,
  itemLinks,
  documents,
  versions,
  saving,
  docBusy,
  onSaveItemFields,
  onUploadDocument,
  onToggleDocumentLink,
  onUnlinkDocument,
  onPreviewDocument,
}: AgendaItemContextPanelProps) {
  const [titleInput, setTitleInput] = useState(selectedItem.agenda_title ?? "");
  const [fieldsExpanded, setFieldsExpanded] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [docSearch, setDocSearch] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const attachMenuRef = useRef<HTMLDivElement>(null);

  const itemRec = selectedItem as unknown as Record<string, string>;
  const [metaDraft, setMetaDraft] = useState({
    agenda_reference: selectedItem.agenda_reference ?? "",
    committee: selectedItem.committee ?? "",
    meeting_type: selectedItem.meeting_type ?? "",
    agenda_category: selectedItem.agenda_category ?? "Governance",
    submitting_division: selectedItem.submitting_division ?? "",
    submitted_by: selectedItem.submitted_by ?? "",
    owner_user_id: selectedItem.owner_user_id ?? "",
    presenter_user_id: itemRec.presenter_user_id ?? "",
    purpose: selectedItem.purpose ?? "For Information",
    priority: selectedItem.priority || "Normal",
    confidentiality: selectedItem.confidentiality ?? "Internal",
    voting_required: selectedItem.voting_required || "No",
    duration_mins: agendaDurationInput(selectedItem.estimated_duration),
    preferred_meeting_date: selectedItem.preferred_meeting_date ?? "",
    proposed_decision: selectedItem.proposed_decision ?? "",
    financial_impact: selectedItem.financial_impact ?? "",
  });

  useEffect(() => {
    const r = selectedItem as unknown as Record<string, string>;
    setTitleInput(selectedItem.agenda_title ?? "");
    setFieldErrors({});
    setAttachMenuOpen(false);
    setMetaDraft({
      agenda_reference: selectedItem.agenda_reference ?? "",
      committee: selectedItem.committee ?? "",
      meeting_type: selectedItem.meeting_type ?? "",
      agenda_category: selectedItem.agenda_category ?? "Governance",
      submitting_division: selectedItem.submitting_division ?? "",
      submitted_by: selectedItem.submitted_by ?? "",
      owner_user_id: selectedItem.owner_user_id ?? "",
      presenter_user_id: r.presenter_user_id ?? "",
      purpose: selectedItem.purpose ?? "For Information",
      priority: selectedItem.priority || "Normal",
      confidentiality: selectedItem.confidentiality ?? "Internal",
      voting_required: selectedItem.voting_required || "No",
      duration_mins: agendaDurationInput(selectedItem.estimated_duration),
      preferred_meeting_date: selectedItem.preferred_meeting_date ?? "",
      proposed_decision: selectedItem.proposed_decision ?? "",
      financial_impact: selectedItem.financial_impact ?? "",
    });
  }, [selectedItem]);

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
      return;
    }
    if (trimmed !== (selectedItem.agenda_title ?? "")) {
      await onSaveItemFields(selectedItem.id, { agenda_title: trimmed });
    }
  };

  const handleSaveMetadata = async () => {
    if (!editable) return;
    const errs: Record<string, string> = {};
    const durErr = validateAgendaDuration(metaDraft.duration_mins, !isRootSelected);
    if (durErr) errs.duration_mins = durErr;
    const dateErr = validatePreferredAgendaDate(metaDraft.preferred_meeting_date);
    if (dateErr) errs.preferred_meeting_date = dateErr;
    if (!metaDraft.purpose) errs.purpose = "Purpose is required.";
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
    };
    if (isRootSelected) {
      Object.assign(patch, {
        agenda_reference: metaDraft.agenda_reference.trim() || selectedItem.agenda_id,
        committee: metaDraft.committee,
        meeting_type: metaDraft.meeting_type,
        agenda_category: metaDraft.agenda_category,
        submitting_division: metaDraft.submitting_division.trim(),
        owner_user_id: metaDraft.owner_user_id,
        confidentiality: metaDraft.confidentiality,
      });
    }
    const ok = await onSaveItemFields(selectedItem.id, patch);
    if (ok) {
      toast.success(locale === "bn" ? "আইটেম মেটাডেটা সংরক্ষিত হয়েছে।" : "Item metadata saved.");
      setFieldErrors({});
    }
  };

  const uLabel = (id: string) => activeUsers.find((u) => u.id === id)?.name ?? "— Select User —";
  const uId = (name: string) =>
    !name || name.startsWith("—") ? "" : activeUsers.find((u) => u.name === name)?.id ?? "";
  const userNameOpts = ["— Select User —", ...activeUsers.map((u) => u.name)];
  const bodyOpts = [
    "— Select Governance Body —",
    ...new Set([...governanceBodyOptions, ...(metaDraft.committee ? [metaDraft.committee] : [])]),
  ];

  const availableDocs = documents.filter(
    (d) =>
      d.approval_status !== "Archived" &&
      (!docSearch.trim() ||
        (d.doc_name ?? d.file_name ?? "").toLowerCase().includes(docSearch.toLowerCase())),
  );

  return (
    <div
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
          aria-label="Selected item title"
          value={titleInput}
          readOnly={!editable}
          onChange={(e) => setTitleInput(e.target.value)}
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
            border: "1px solid transparent",
            borderRadius: 6,
            padding: "3px 6px",
            fontSize: "0.9rem",
            fontWeight: 700,
            backgroundColor: "transparent",
            color: "var(--color-text-primary)",
          }}
        />
      </div>

      {/* Single consolidated Attach button + Governance Fields toggle */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <div
          ref={attachMenuRef}
          style={{ position: "relative", display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", fontSize: "0.75rem", color: "var(--color-text-secondary)" }}
        >
          <Paperclip size={12} aria-hidden="true" />
          <span>
            {locale === "bn" ? "সংযুক্তি" : "Attachments"} ({itemLinks.length})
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
                minWidth: 185,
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
                onClick={() => {
                  setAttachMenuOpen(false);
                  onUploadDocument(selectedItem.id);
                }}
                style={menuItemStyle}
              >
                <Upload size={12} /> {locale === "bn" ? "নতুন ডকুমেন্ট আপলোড" : "Upload new document"}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setAttachMenuOpen(false);
                  setPickerOpen((p) => !p);
                }}
                style={menuItemStyle}
              >
                <BookOpen size={12} /> {locale === "bn" ? "লাইব্রেরি থেকে বাছাই" : "Choose from library"}
              </button>
            </div>
          )}
        </div>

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
      </div>

      {itemLinks.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
          {itemLinks.map((link) => {
            const doc = documents.find((d) => d.id === link.document_id || d.doc_id === link.document_id);
            const pinned = doc && link.document_version_id ? resolvePinnedAgendaPreview(doc, link.document_version_id, versions) : undefined;
            return (
              <span
                key={link.id}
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
                  onClick={() => onPreviewDocument(selectedItem.id, link.document_id)}
                  style={{ border: "none", backgroundColor: "transparent", cursor: "pointer", padding: 2, display: "flex", color: "var(--color-text-secondary)" }}
                >
                  <Eye size={11} />
                </button>
                {editable && (
                  <button
                    type="button"
                    aria-label="Unlink document"
                    onClick={() => onUnlinkDocument(selectedItem.id, link.document_id)}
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
              placeholder="Search document library…"
              style={{ flex: 1, border: "none", outline: "none", backgroundColor: "transparent", fontSize: "0.76rem", color: "var(--color-text-primary)" }}
            />
            <button
              type="button"
              onClick={() => setPickerOpen(false)}
              style={{ border: "none", backgroundColor: "transparent", color: "var(--color-primary)", fontSize: "0.72rem", cursor: "pointer", fontWeight: 600 }}
            >
              Close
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

      {fieldsExpanded && (
        <div
          style={{
            marginTop: 10,
            paddingTop: 10,
            borderTop: "1px solid var(--color-border-subtle)",
            maxHeight: 240,
            overflowY: "auto",
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gap: 8,
          }}
        >
          {isRootSelected && (
            <>
              <MiniField label="Reference" value={metaDraft.agenda_reference} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, agenda_reference: v }))} />
              <MiniSelect label="Governance Body" value={metaDraft.committee || "— Select Governance Body —"} options={bodyOpts} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, committee: v.startsWith("—") ? "" : v }))} />
              <MiniSelect label="Meeting Type" value={metaDraft.meeting_type || "— Select Meeting Type —"} options={["— Select Meeting Type —", ...MEETING_TYPES]} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, meeting_type: v.startsWith("—") ? "" : v }))} />
              <MiniSelect label="Category" value={metaDraft.agenda_category} options={AGENDA_CATEGORIES} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, agenda_category: v }))} />
              <MiniField label="Division" value={metaDraft.submitting_division} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, submitting_division: v }))} />
              <MiniField label="Submitted By" value={metaDraft.submitted_by} disabled onChange={() => undefined} />
              <MiniSelect label="Owner" value={uLabel(metaDraft.owner_user_id)} options={userNameOpts} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, owner_user_id: uId(v) }))} />
              <MiniSelect label="Confidentiality" value={metaDraft.confidentiality} options={CONFIDENTIAL} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, confidentiality: v }))} />
            </>
          )}
          <MiniSelect label="Purpose" value={metaDraft.purpose} options={PURPOSES} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, purpose: v }))} />
          <MiniSelect label="Presenter" value={uLabel(metaDraft.presenter_user_id)} options={userNameOpts} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, presenter_user_id: uId(v) }))} />
          <MiniSelect label="Priority" value={metaDraft.priority} options={[...PRIORITIES]} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, priority: v }))} />
          <MiniSelect label="Voting Required" value={metaDraft.voting_required} options={["Yes", "No"]} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, voting_required: v }))} />
          <MiniField label={`Duration (min)${!isRootSelected ? " *" : ""}`} value={metaDraft.duration_mins} error={fieldErrors.duration_mins} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, duration_mins: v }))} />
          <MiniField label="Preferred Date" type="date" value={metaDraft.preferred_meeting_date} error={fieldErrors.preferred_meeting_date} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, preferred_meeting_date: v }))} />
          <div style={{ gridColumn: "1 / -1", display: "grid", gap: 6 }}>
            <MiniField label="Proposed Decision" value={metaDraft.proposed_decision} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, proposed_decision: v }))} />
            <MiniField label="Financial Impact" value={metaDraft.financial_impact} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, financial_impact: v }))} />
          </div>
          {editable && (
            <div style={{ gridColumn: "1 / -1", display: "flex", justifyContent: "flex-end" }}>
              <Button variant="secondary" size="sm" onClick={() => void handleSaveMetadata()} disabled={saving}>
                Save Item Metadata
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function MiniField({
  label,
  value,
  onChange,
  disabled,
  error,
  type = "text",
}: {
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
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  options: readonly string[];
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: "0.7rem", color: "var(--color-text-secondary)" }}>
      <span>{label}</span>
      <select
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        style={{
          border: "1px solid var(--color-border)",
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
    </label>
  );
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
