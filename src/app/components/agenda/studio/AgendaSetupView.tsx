import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ChevronDown, ChevronRight, Info, Search, Users, X, Check } from "lucide-react";
import type { BmsUser } from "../../../data/bmsUsers";
import { AGENDA_CATEGORIES, MEETING_TYPES, PRIORITIES } from "../../../data/boardMeetingData";
import type { AccessSnapshot } from "../../../services/supabase/convayAccess";
import { Button } from "../../buttons/Button";
import { AppTextField } from "../../forms/AppTextField";
import { AppSelectField } from "../../forms/AppSelectField";
import { AppTextArea } from "../../forms/AppTextArea";
import { AppDateField } from "../../forms/AppDateField";
import {
  hasDualMakerCheckerGrants,
  isEligibleApproverCandidate,
  isEligibleCcCandidate,
  validateAgendaSetupRecipients,
} from "./agendaPermissionsAndApproval";
import type { AgendaRecipient } from "./agendaStudioTypes";
import { AGENDA_STUDIO_COPY, type AgendaUiLocale } from "./agendaLocalization";

export interface AgendaSetupGovernanceValues {
  title: string;
  reference: string;
  committee: string;
  meeting_type: string;
  agenda_category: string;
  submitting_division: string;
  submitted_by: string;
  presenter_user_id: string;
  owner_user_id: string;
  purpose: string;
  priority: string;
  confidentiality: string;
  voting_required: string;
  duration_mins: string;
  preferred_meeting_date: string;
  proposed_decision: string;
  financial_impact: string;
  summary: string;
}

export interface AgendaSetupViewProps {
  mode: "create" | "edit";
  locale: AgendaUiLocale;
  values: AgendaSetupGovernanceValues;
  recipientsTo: AgendaRecipient[];
  recipientsCc: AgendaRecipient[];
  activeUsers: readonly BmsUser[];
  governanceBodyOptions: readonly string[];
  access: AccessSnapshot;
  currentUserId: string;
  errors: Record<string, string>;
  saving: boolean;
  onChangeValues: (patch: Partial<AgendaSetupGovernanceValues>) => void;
  onChangeRecipientsTo: (next: AgendaRecipient[]) => void;
  onChangeRecipientsCc: (next: AgendaRecipient[]) => void;
  onBack: () => void;
  onSaveDraft: () => void;
  onContinue: () => void;
}

const PURPOSES = ["For Information", "For Discussion", "For Review", "For Approval", "For Decision"];
const CONFIDENTIAL = ["Public", "Internal", "Confidential", "Restricted"];

interface RecipientSelectorProps {
  id: string;
  label: string;
  required?: boolean;
  placeholder: string;
  selected: readonly AgendaRecipient[];
  excludedIds: ReadonlySet<string>;
  candidates: readonly BmsUser[];
  kind: "to" | "cc";
  error?: string;
  helperText?: string;
  onChange: (next: AgendaRecipient[]) => void;
}

function SearchableRecipientMultiSelect({
  id,
  label,
  required,
  placeholder,
  selected,
  excludedIds,
  candidates,
  kind,
  error,
  helperText,
  onChange,
}: RecipientSelectorProps) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(0);
  const wrapperRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: Event) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("focusin", handleOutside);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("focusin", handleOutside);
    };
  }, [open]);

  const selectedIds = useMemo(() => new Set(selected.map((r) => r.user_id)), [selected]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return candidates.filter((u) => {
      if (selectedIds.has(u.id)) return false;
      if (excludedIds.has(u.id)) return false;
      if (!q) return true;
      return (
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        (u.designation ?? "").toLowerCase().includes(q) ||
        (u.role ?? "").toLowerCase().includes(q)
      );
    });
  }, [candidates, excludedIds, query, selectedIds]);

  const addCandidate = (u: BmsUser) => {
    if (selectedIds.has(u.id) || excludedIds.has(u.id)) return;
    onChange([
      ...selected,
      {
        user_id: u.id,
        name: u.name,
        email: u.email,
        designation: u.designation,
        role: u.role,
        kind,
      },
    ]);
    setQuery("");
    setHighlightIndex(0);
    setOpen(false);
  };

  const removeRecipient = (userId: string) => {
    onChange(selected.filter((r) => r.user_id !== userId));
  };

  return (
    <div ref={wrapperRef} style={{ display: "flex", flexDirection: "column", gap: 6, position: "relative" }}>
      <label htmlFor={id} style={{ fontSize: "0.82rem", fontWeight: 600, color: "var(--color-text-primary)" }}>
        {label} {required && <span style={{ color: "var(--color-error)" }}>*</span>}
      </label>

      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 6,
          padding: "7px 10px",
          borderRadius: 8,
          border: `1.5px solid ${error ? "var(--color-error)" : open ? "var(--color-primary)" : "var(--color-border)"}`,
          background: "var(--color-input-background)",
          alignItems: "center",
          minHeight: 44,
        }}
        onClick={() => setOpen(true)}
      >
        {selected.map((recipient) => (
          <span
            key={recipient.user_id}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              padding: "3px 8px",
              borderRadius: 6,
              background: "var(--color-surface-selected)",
              border: "1px solid var(--color-border-strong)",
              color: "var(--color-text-primary)",
              fontSize: "0.78rem",
              fontWeight: 500,
            }}
          >
            <span>{recipient.name}</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                removeRecipient(recipient.user_id);
              }}
              aria-label={`Remove ${recipient.name}`}
              style={{
                border: "none",
                background: "transparent",
                color: "var(--color-text-secondary)",
                cursor: "pointer",
                padding: 0,
                display: "flex",
              }}
            >
              <X size={12} />
            </button>
          </span>
        ))}
        <div style={{ display: "flex", alignItems: "center", gap: 6, flex: 1, minWidth: 160 }}>
          <Search size={13} style={{ color: "var(--color-text-muted)", flexShrink: 0 }} aria-hidden="true" />
          <input
            id={id}
            type="text"
            role="combobox"
            aria-expanded={open}
            aria-autocomplete="list"
            value={query}
            onFocus={() => setOpen(true)}
            onChange={(e) => {
              setQuery(e.target.value);
              setOpen(true);
              setHighlightIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setOpen(true);
                setHighlightIndex((i) => Math.min(i + 1, Math.max(0, filtered.length - 1)));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setHighlightIndex((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter" && open && filtered[highlightIndex]) {
                e.preventDefault();
                addCandidate(filtered[highlightIndex]);
              } else if (e.key === "Escape") {
                setOpen(false);
              } else if (e.key === "Backspace" && !query && selected.length > 0) {
                removeRecipient(selected[selected.length - 1].user_id);
              }
            }}
            placeholder={selected.length === 0 ? placeholder : "Add another…"}
            style={{
              flex: 1,
              border: "none",
              outline: "none",
              background: "transparent",
              color: "var(--color-text-primary)",
              fontSize: "0.84rem",
              minWidth: 120,
            }}
          />
        </div>
      </div>

      {open && (
        <div
          role="listbox"
          aria-label={`${label} options`}
          style={{
            border: "1px solid var(--color-border)",
            borderRadius: 8,
            background: "var(--color-surface)",
            boxShadow: "var(--shadow-md)",
            maxHeight: 200,
            overflowY: "auto",
            zIndex: 40,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "6px 10px", borderBottom: "1px solid var(--color-border-subtle)", fontSize: "0.72rem", color: "var(--color-text-muted)" }}>
            <span>{filtered.length} eligible active user{filtered.length === 1 ? "" : "s"}</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              style={{ border: "none", background: "transparent", color: "var(--color-primary)", cursor: "pointer", fontSize: "0.72rem", fontWeight: 600 }}
            >
              Done
            </button>
          </div>
          {filtered.length === 0 ? (
            <div style={{ padding: "12px 14px", fontSize: "0.8rem", color: "var(--color-text-secondary)" }}>
              No matching eligible users available.
            </div>
          ) : (
            filtered.map((user, idx) => (
              <button
                key={user.id}
                type="button"
                role="option"
                aria-selected={idx === highlightIndex}
                onClick={() => addCandidate(user)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  width: "100%",
                  textAlign: "left",
                  padding: "8px 12px",
                  border: "none",
                  borderBottom: "1px solid var(--color-border-subtle)",
                  background: idx === highlightIndex ? "var(--color-surface-hover)" : "transparent",
                  cursor: "pointer",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: "0.83rem", fontWeight: 600, color: "var(--color-text-primary)" }}>
                    {user.name}
                  </div>
                  <div style={{ fontSize: "0.72rem", color: "var(--color-text-secondary)" }}>
                    {[user.designation || user.role, user.email].filter(Boolean).join(" · ")}
                  </div>
                </div>
                <Check size={13} style={{ opacity: 0.35, color: "var(--color-primary)" }} aria-hidden="true" />
              </button>
            ))
          )}
        </div>
      )}

      {error && (
        <p role="alert" style={{ margin: 0, fontSize: "0.75rem", color: "var(--color-error)" }}>
          {error}
        </p>
      )}
      {helperText && !error && (
        <p style={{ margin: 0, fontSize: "0.74rem", color: "var(--color-text-secondary)" }}>
          {helperText}
        </p>
      )}
    </div>
  );
}

export function AgendaSetupView({
  mode,
  locale,
  values,
  recipientsTo,
  recipientsCc,
  activeUsers,
  governanceBodyOptions,
  access,
  currentUserId,
  errors,
  saving,
  onChangeValues,
  onChangeRecipientsTo,
  onChangeRecipientsCc,
  onBack,
  onSaveDraft,
  onContinue,
}: AgendaSetupViewProps) {
  const copy = AGENDA_STUDIO_COPY[locale].setup;
  const [governanceOpen, setGovernanceOpen] = useState(false);

  const eligibleToCandidates = useMemo(
    () => activeUsers.filter((u) => isEligibleApproverCandidate(u, access)),
    [activeUsers, access],
  );
  const eligibleCcCandidates = useMemo(
    () => activeUsers.filter((u) => isEligibleCcCandidate(u)),
    [activeUsers],
  );

  const toIdsSet = useMemo(() => new Set(recipientsTo.map((r) => r.user_id)), [recipientsTo]);
  const ccIdsSet = useMemo(() => new Set(recipientsCc.map((r) => r.user_id)), [recipientsCc]);
  const isDualGrantAdmin = hasDualMakerCheckerGrants(access);

  const userNameOpts = ["— Select User —", ...activeUsers.map((u) => u.name)];
  const bodyOpts = [
    "— Select Governance Body —",
    ...new Set([...governanceBodyOptions, ...(values.committee ? [values.committee] : [])]),
  ];
  const uId = (name: string) =>
    !name || name.startsWith("—") ? "" : activeUsers.find((u) => u.name === name)?.id ?? "";
  const uLabel = (id: string) => activeUsers.find((u) => u.id === id)?.name ?? "— Select User —";

  const recipientLiveCheck = validateAgendaSetupRecipients({
    title: values.title,
    recipientsTo,
    recipientsCc,
  });

  const govErrorsCount = [
    "committee",
    "meeting_type",
    "agenda_category",
    "submitting_division",
    "submitted_by",
    "presenter_user_id",
    "owner_user_id",
    "purpose",
    "confidentiality",
    "duration_mins",
    "preferred_meeting_date",
  ].filter((k) => Boolean(errors[k])).length;

  return (
    <div data-testid="agenda-setup-view" style={{ maxWidth: 820, margin: "0 auto", padding: "20px 24px 48px" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 16, flexWrap: "wrap" }}>
        <Button variant="ghost" size="sm" leadingIcon={ArrowLeft} onClick={onBack} disabled={saving}>
          {copy.backToRegister}
        </Button>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="secondary" size="sm" onClick={onSaveDraft} disabled={saving || !values.title.trim()}>
            {copy.saveDraft}
          </Button>
          <Button
            variant="primary"
            size="sm"
            trailingIcon={ArrowRight}
            onClick={() => {
              if (govErrorsCount > 0) setGovernanceOpen(true);
              onContinue();
            }}
            disabled={saving}
          >
            {copy.continueToBuilder}
          </Button>
        </div>
      </div>

      <section
        style={{
          background: "var(--color-surface)",
          border: "1px solid var(--color-border)",
          borderRadius: 10,
          padding: "24px",
        }}
      >
        <h1 style={{ margin: "0 0 4px", fontSize: "1.2rem", fontWeight: 700, color: "var(--color-text-primary)" }}>
          {mode === "edit" ? (values.title || "Agenda Setup") : copy.heading}
        </h1>
        <p style={{ margin: "0 0 20px", fontSize: "0.84rem", color: "var(--color-text-secondary)" }}>
          {copy.subheading}
        </p>

        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <AppTextField
            id="studio-setup-title"
            label={copy.agendaName}
            required
            value={values.title}
            onChange={(v) => onChangeValues({ title: v })}
            error={errors.title}
            placeholder="e.g., Q4 Capital Allocation & Audit Committee Review"
            autoComplete="off"
          />

          <SearchableRecipientMultiSelect
            id="studio-setup-to-search"
            label={copy.approversTo}
            required
            placeholder={copy.approversPlaceholder}
            selected={recipientsTo}
            excludedIds={ccIdsSet}
            candidates={eligibleToCandidates}
            kind="to"
            error={errors.recipientsTo ?? (!recipientsTo.length ? undefined : recipientLiveCheck.errors.recipientsTo)}
            helperText={
              isDualGrantAdmin
                ? `You hold both Maker and Checker permissions. Select yourself (${activeUsers.find((u) => u.id === currentUserId)?.name ?? "explicitly"}) in To only if you intend to participate as an approver.`
                : "Only active, authorized approvers are listed. Maker is never added automatically."
            }
            onChange={onChangeRecipientsTo}
          />

          <SearchableRecipientMultiSelect
            id="studio-setup-cc-search"
            label={copy.ccOptional}
            placeholder={copy.ccPlaceholder}
            selected={recipientsCc}
            excludedIds={toIdsSet}
            candidates={eligibleCcCandidates}
            kind="cc"
            error={errors.recipientsCc ?? recipientLiveCheck.errors.recipientsCc}
            helperText="CC recipients can open the submitted agenda and post comments, without approval actions."
            onChange={onChangeRecipientsCc}
          />

          <div
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: 10,
              padding: "10px 12px",
              borderRadius: 8,
              background: "var(--color-surface-secondary)",
              border: "1px solid var(--color-border-subtle)",
              fontSize: "0.8rem",
              color: "var(--color-text-secondary)",
            }}
          >
            <Info size={15} style={{ color: "var(--color-primary)", flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
            <span>{copy.unanimousRule}</span>
          </div>
        </div>

        {/* Contextual Governance & Classification Details */}
        <div style={{ marginTop: 22, borderTop: "1px solid var(--color-border)", paddingTop: 16 }}>
          <button
            type="button"
            onClick={() => setGovernanceOpen((o) => !o)}
            aria-expanded={governanceOpen || govErrorsCount > 0}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              width: "100%",
              padding: "6px 0",
              background: "transparent",
              border: "none",
              cursor: "pointer",
              color: "var(--color-text-primary)",
              fontSize: "0.9rem",
              fontWeight: 600,
            }}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              {governanceOpen || govErrorsCount > 0 ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              {copy.governanceDetailsToggle}
            </span>
            {govErrorsCount > 0 && (
              <span style={{ fontSize: "0.75rem", color: "var(--color-error)", fontWeight: 600 }}>
                {govErrorsCount} required field{govErrorsCount > 1 ? "s" : ""} need attention
              </span>
            )}
          </button>

          {(governanceOpen || govErrorsCount > 0) && (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 14, marginTop: 12 }}>
              <AppTextField
                id="studio-setup-reference"
                label="Agenda Reference"
                value={values.reference}
                helper="Optional — generated agenda ID is used if blank."
                onChange={(v) => onChangeValues({ reference: v })}
              />
              <AppSelectField
                id="studio-setup-committee"
                label="Governance Body"
                value={values.committee || "— Select Governance Body —"}
                options={bodyOpts}
                error={errors.committee}
                onChange={(v) => onChangeValues({ committee: v.startsWith("—") ? "" : v })}
              />
              <AppSelectField
                id="studio-setup-meeting-type"
                label="Meeting Type"
                value={values.meeting_type || "— Select Meeting Type —"}
                options={["— Select Meeting Type —", ...MEETING_TYPES]}
                error={errors.meeting_type}
                onChange={(v) => onChangeValues({ meeting_type: v.startsWith("—") ? "" : v })}
              />
              <AppSelectField
                id="studio-setup-category"
                label="Category"
                value={values.agenda_category}
                options={AGENDA_CATEGORIES}
                error={errors.agenda_category}
                onChange={(v) => onChangeValues({ agenda_category: v })}
              />
              <AppTextField
                id="studio-setup-division"
                label="Submitting Division"
                value={values.submitting_division}
                error={errors.submitting_division}
                onChange={(v) => onChangeValues({ submitting_division: v })}
              />
              <AppTextField
                id="studio-setup-submitter"
                label="Submitted By"
                readOnly
                value={values.submitted_by}
                error={errors.submitted_by}
                helper="Recorded from the authenticated account."
                onChange={() => undefined}
              />
              <AppSelectField
                id="studio-setup-presenter"
                label="Presenter"
                value={uLabel(values.presenter_user_id)}
                options={userNameOpts}
                error={errors.presenter_user_id}
                onChange={(v) => onChangeValues({ presenter_user_id: uId(v) })}
              />
              <AppSelectField
                id="studio-setup-owner"
                label="Agenda Owner"
                value={uLabel(values.owner_user_id)}
                options={userNameOpts}
                error={errors.owner_user_id}
                onChange={(v) => onChangeValues({ owner_user_id: uId(v) })}
              />
              <AppSelectField
                id="studio-setup-purpose"
                label="Purpose"
                value={values.purpose}
                options={PURPOSES}
                error={errors.purpose}
                onChange={(v) => onChangeValues({ purpose: v })}
              />
              <AppSelectField
                id="studio-setup-priority"
                label="Priority"
                value={values.priority}
                options={Array.from(new Set([...PRIORITIES, values.priority]))}
                onChange={(v) => onChangeValues({ priority: v })}
              />
              <AppSelectField
                id="studio-setup-confidentiality"
                label="Confidentiality"
                value={values.confidentiality}
                options={CONFIDENTIAL}
                error={errors.confidentiality}
                onChange={(v) => onChangeValues({ confidentiality: v })}
              />
              <AppSelectField
                id="studio-setup-voting"
                label="Voting Required"
                value={values.voting_required}
                options={["Yes", "No"]}
                onChange={(v) => onChangeValues({ voting_required: v })}
              />
              <AppTextField
                id="studio-setup-duration"
                label="Estimated Duration (minutes)"
                value={values.duration_mins}
                inputMode="numeric"
                error={errors.duration_mins}
                onChange={(v) => onChangeValues({ duration_mins: v })}
              />
              <AppDateField
                id="studio-setup-preferred-date"
                label="Preferred Meeting Date"
                value={values.preferred_meeting_date}
                error={errors.preferred_meeting_date}
                onChange={(v) => onChangeValues({ preferred_meeting_date: v })}
              />
              <div style={{ gridColumn: "1 / -1", display: "grid", gap: 12 }}>
                <AppTextArea
                  id="studio-setup-summary"
                  label="Background or Summary"
                  value={values.summary}
                  rows={2}
                  onChange={(v) => onChangeValues({ summary: v })}
                />
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 12 }}>
                  <AppTextArea
                    id="studio-setup-decision"
                    label="Proposed Decision"
                    value={values.proposed_decision}
                    rows={2}
                    onChange={(v) => onChangeValues({ proposed_decision: v })}
                  />
                  <AppTextArea
                    id="studio-setup-financial"
                    label="Financial Impact"
                    value={values.financial_impact}
                    rows={2}
                    onChange={(v) => onChangeValues({ financial_impact: v })}
                  />
                </div>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
