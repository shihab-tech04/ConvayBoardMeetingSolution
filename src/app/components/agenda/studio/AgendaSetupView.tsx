import React, { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ArrowLeft, ArrowRight, ChevronDown, ChevronRight, Info } from "lucide-react";
import type { BmsUser } from "../../../data/bmsUsers";
import { AGENDA_CATEGORIES, MEETING_TYPES, PRIORITIES } from "../../../data/boardMeetingData";
import type { AccessSnapshot } from "../../../services/supabase/convayAccess";
import { Button } from "../../buttons/Button";
import { AppTextField } from "../../forms/AppTextField";
import { AppSelectField } from "../../forms/AppSelectField";
import { AppTextArea } from "../../forms/AppTextArea";
import { AppDateField } from "../../forms/AppDateField";
import { SearchableRecipientMultiSelect } from "./AgendaRecipientPicker";
import {
  CANONICAL_CONFIDENTIALITY_LEVELS,
  confidentialityRank,
  hasDualMakerCheckerGrants,
  isEligibleApproverCandidate,
  isEligibleCcCandidate,
  isKnownConfidentiality,
  isStrictConfidentiality,
  validateAgendaSetupRecipients,
} from "./agendaPermissionsAndApproval";
import type { AgendaRecipient, AgendaGovernanceCandidate, LoadAgendaRecipientCandidates } from "./agendaStudioTypes";
import { AGENDA_STUDIO_COPY, type AgendaUiLocale } from "./agendaLocalization";

export interface AgendaSetupGovernanceValues {
  title: string;
  reference: string;
  governance_body_id?: string;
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
  recipientConfidentiality?: string;
  recipientsTo: AgendaRecipient[];
  recipientsCc: AgendaRecipient[];
  activeUsers: readonly BmsUser[];
  loadRecipientCandidates?: LoadAgendaRecipientCandidates;
  governanceBodyOptions: readonly string[];
  access: AccessSnapshot;
  currentUserId: string;
  errors: Record<string, string>;
  saving: boolean;
  inModal?: boolean;
  onChangeValues: (patch: Partial<AgendaSetupGovernanceValues>) => void;
  onChangeRecipientsTo: (next: AgendaRecipient[]) => void;
  onChangeRecipientsCc: (next: AgendaRecipient[]) => void;
  onBack: () => void;
  onSaveDraft: () => void;
  onContinue: () => void;
}

const PURPOSES = ["For Information", "For Discussion", "For Review", "For Approval", "For Decision"];
const CONFIDENTIAL = [...CANONICAL_CONFIDENTIALITY_LEVELS];

export function AgendaSetupView({
  mode,
  locale,
  values,
  recipientConfidentiality = values.confidentiality,
  recipientsTo,
  recipientsCc,
  activeUsers,
  loadRecipientCandidates,
  governanceBodyOptions,
  access,
  currentUserId,
  errors,
  saving,
  inModal = false,
  onChangeValues,
  onChangeRecipientsTo,
  onChangeRecipientsCc,
  onBack,
  onSaveDraft,
  onContinue,
}: AgendaSetupViewProps) {
  const copy = AGENDA_STUDIO_COPY[locale].setup;
  const [governanceOpen, setGovernanceOpen] = useState(false);
  const [scopedTo, setScopedTo] = useState<AgendaGovernanceCandidate[]>([]);
  const [scopedCc, setScopedCc] = useState<AgendaGovernanceCandidate[]>([]);
  const [directoryState, setDirectoryState] = useState<"loading" | "ready" | "unavailable">("loading");
  useEffect(() => {
    if (!loadRecipientCandidates) return;
    const controller = new AbortController();
    setScopedTo([]);
    setScopedCc([]);
    if (!isKnownConfidentiality(recipientConfidentiality)) {
      setDirectoryState("unavailable");
      return () => controller.abort();
    }
    setDirectoryState("loading");
    const body = values.governance_body_id || null;
    void Promise.all([
      loadRecipientCandidates(body, recipientConfidentiality, "to", controller.signal),
      loadRecipientCandidates(body, recipientConfidentiality, "cc", controller.signal),
    ]).then(([to, cc]) => {
      if (!controller.signal.aborted) { setScopedTo(to); setScopedCc(cc); setDirectoryState("ready"); }
    }).catch(() => {
      if (!controller.signal.aborted) setDirectoryState("unavailable");
    });
    return () => controller.abort();
  }, [loadRecipientCandidates, values.governance_body_id, recipientConfidentiality]);


  const legacyToCandidates = useMemo(
    () =>
      activeUsers.filter((u) =>
        isEligibleApproverCandidate(u, access, { confidentiality: recipientConfidentiality }),
      ),
    [activeUsers, access, recipientConfidentiality],
  );
  const legacyCcCandidates = useMemo(
    () =>
      activeUsers.filter((u) =>
        isEligibleCcCandidate(u, access, { confidentiality: recipientConfidentiality }),
      ),
    [activeUsers, access, recipientConfidentiality],
  );

  const eligibleToCandidates = loadRecipientCandidates ? scopedTo : legacyToCandidates;
  const eligibleCcCandidates = loadRecipientCandidates ? scopedCc : legacyCcCandidates;

  const toIdsSet = useMemo(() => new Set(recipientsTo.map((r) => r.user_id)), [recipientsTo]);
  const ccIdsSet = useMemo(() => new Set(recipientsCc.map((r) => r.user_id)), [recipientsCc]);

  const userNameOpts = [
    locale === "bn" ? "— ব্যবহারকারী নির্বাচন করুন —" : "— Select User —",
    ...activeUsers.map((u) => u.name),
  ];
  const bodyOpts = [
    locale === "bn" ? "— গভর্ন্যান্স বডি নির্বাচন করুন —" : "— Select Governance Body —",
    ...new Set([...governanceBodyOptions, ...(values.committee ? [values.committee] : [])]),
  ];
  const uId = (name: string) =>
    !name || name.startsWith("—") ? "" : activeUsers.find((u) => u.name === name)?.id ?? "";
  const uLabel = (id: string) =>
    activeUsers.find((u) => u.id === id)?.name ??
    (locale === "bn" ? "— ব্যবহারকারী নির্বাচন করুন —" : "— Select User —");

  const recipientLiveCheck = validateAgendaSetupRecipients({
    title: values.title,
    recipientsTo,
    recipientsCc,
  });

  // Also detect currently selected external recipients if agenda is Confidential / Strictly Confidential (or legacy Restricted)
  const userById = useMemo(() => new Map(activeUsers.map((u) => [u.id, u])), [activeUsers]);
  const restrictedExternalTo = confidentialityRank(recipientConfidentiality) >= 3
    ? recipientsTo.filter((r) => userById.get(r.user_id)?.user_type === "External Participant")
    : [];
  const restrictedExternalCc = isStrictConfidentiality(recipientConfidentiality)
    ? recipientsCc.filter((r) => userById.get(r.user_id)?.user_type === "External Participant")
    : [];

  const handleConfidentialityChange = (nextConf: string) => {
    onChangeValues({ confidentiality: nextConf });
    if (confidentialityRank(nextConf) >= 3) {
      const nextTo = recipientsTo.filter(
        (r) => userById.get(r.user_id)?.user_type !== "External Participant",
      );
      const nextCc = isStrictConfidentiality(nextConf)
        ? recipientsCc.filter((r) => userById.get(r.user_id)?.user_type !== "External Participant")
        : recipientsCc;
      const removedCount = (recipientsTo.length - nextTo.length) + (recipientsCc.length - nextCc.length);
      if (nextTo.length !== recipientsTo.length) onChangeRecipientsTo(nextTo);
      if (nextCc.length !== recipientsCc.length) onChangeRecipientsCc(nextCc);
      if (removedCount > 0) {
        toast.info(
          `${removedCount} external participant${removedCount > 1 ? "s" : ""} removed for ${nextConf} confidentiality.`,
        );
      }
    }
  };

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

  const toError =
    errors.recipientsTo ??
    (restrictedExternalTo.length > 0
      ? `External participant (${restrictedExternalTo.map((r) => r.name).join(", ")}) cannot approve ${values.confidentiality} agendas.`
      : !recipientsTo.length
        ? undefined
        : recipientLiveCheck.errors.recipientsTo);

  const ccError =
    errors.recipientsCc ??
    (restrictedExternalCc.length > 0
      ? `External participant (${restrictedExternalCc.map((r) => r.name).join(", ")}) cannot access ${values.confidentiality} agendas.`
      : recipientLiveCheck.errors.recipientsCc);

  return (
    <div
      data-testid="agenda-setup-view"
      style={inModal ? undefined : { maxWidth: "51.25rem", margin: "0 auto", padding: "1.25rem 1.5rem 3rem" }}
    >
      {!inModal && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.75rem", marginBottom: "1rem", flexWrap: "wrap" }}>
          <Button variant="ghost" size="sm" leadingIcon={ArrowLeft} onClick={onBack} disabled={saving}>
            {copy.backToRegister}
          </Button>
          <div style={{ display: "flex", gap: "0.5rem" }}>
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
      )}

      <section
        style={
          inModal
            ? undefined
            : {
                background: "var(--color-surface)",
                border: "1px solid var(--color-border)",
                borderRadius: "var(--radius-lg)",
                padding: "1.5rem",
              }
        }
      >
        {!inModal && (
          <h1 style={{ margin: "0 0 1.125rem", fontSize: "1.125rem", fontWeight: 700, color: "var(--color-text-primary)" }}>
            {mode === "edit" ? (values.title || copy.heading) : copy.heading}
          </h1>
        )}

        <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
          <AppTextField
            id="studio-setup-title"
            label={copy.agendaName}
            required
            value={values.title}
            onChange={(v) => onChangeValues({ title: v })}
            error={errors.title}
            placeholder="Q4 Capital Allocation Review"
            autoComplete="off"
          />

          {loadRecipientCandidates && directoryState !== "ready" && (
            <p role="status" style={{ margin: 0, fontSize: "0.78rem", color: "var(--color-text-secondary)" }}>
              {directoryState === "loading"
                ? (locale === "bn" ? "অনুমোদিত প্রাপক লোড হচ্ছে…" : "Loading eligible recipients…")
                : (locale === "bn" ? "অনুমোদিত প্রাপকের তালিকা পাওয়া যাচ্ছে না।" : "Eligible recipients unavailable.")}
            </p>
          )}
          <SearchableRecipientMultiSelect
            id="studio-setup-to-search"
            label={copy.approversTo}
            required
            placeholder={copy.approversPlaceholder}
            selected={recipientsTo}
            excludedIds={ccIdsSet}
            candidates={eligibleToCandidates}
            disabled={Boolean(loadRecipientCandidates && directoryState !== "ready")}
            kind="to"
            error={toError}
            onChange={onChangeRecipientsTo}
          />

          <SearchableRecipientMultiSelect
            id="studio-setup-cc-search"
            label={copy.ccOptional}
            placeholder={copy.ccPlaceholder}
            selected={recipientsCc}
            excludedIds={toIdsSet}
            candidates={eligibleCcCandidates}
            disabled={Boolean(loadRecipientCandidates && directoryState !== "ready")}
            kind="cc"
            error={ccError}
            onChange={onChangeRecipientsCc}
          />

          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "0.5rem",
              padding: "0.5rem 0.75rem",
              borderRadius: "var(--radius-md)",
              background: "var(--color-surface-secondary)",
              border: "1px solid var(--color-border-subtle)",
              fontSize: "0.78rem",
              color: "var(--color-text-secondary)",
            }}
          >
            <Info size={14} style={{ color: "var(--color-primary)", flexShrink: 0 }} aria-hidden="true" />
            <p style={{ margin: 0 }}>{copy.unanimousRule}</p>
          </div>

          {hasDualMakerCheckerGrants(access) && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "0.5rem",
                padding: "0.5rem 0.75rem",
                borderRadius: "var(--radius-md)",
                background: "var(--color-surface-secondary)",
                border: "1px solid var(--color-border-subtle)",
                fontSize: "0.78rem",
                color: "var(--color-text-secondary)",
              }}
            >
              <Info size={14} style={{ color: "var(--color-primary)", flexShrink: 0 }} aria-hidden="true" />
              <p style={{ margin: 0 }}>
                {locale === "bn"
                  ? "আপনার মেকার ও চেকার উভয় অনুমতি রয়েছে; টু তালিকায় নিজেকে রাখলে নিজেই অনুমোদন করতে পারবেন।"
                  : toIdsSet.has(currentUserId)
                    ? "You hold both Maker and Checker permissions and are selected in To — self-approval will be available on Send."
                    : "You hold both Maker and Checker permissions; adding yourself to To enables self-approval."}
              </p>
            </div>
          )}
        </div>

        {/* Contextual Governance & Classification Details — hidden in V2.0 B01 initial Setup modal (edited in Builder context panel) */}
        {!inModal && (
        <div style={{ marginTop: "1.375rem", borderTop: "1px solid var(--color-border)", paddingTop: "1rem" }}>
          <button
            type="button"
            onClick={() => setGovernanceOpen((o) => !o)}
            aria-expanded={governanceOpen || govErrorsCount > 0}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              width: "100%",
              padding: "0.375rem 0",
              backgroundColor: "transparent",
              border: "none",
              cursor: "pointer",
              color: "var(--color-text-primary)",
              fontSize: "0.9rem",
              fontWeight: 600,
            }}
          >
            <div style={{ display: "inline-flex", alignItems: "center", gap: "0.375rem" }}>
              {governanceOpen || govErrorsCount > 0 ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              <p style={{ margin: 0 }}>{copy.governanceDetailsToggle}</p>
            </div>
            {govErrorsCount > 0 && (
              <p style={{ margin: 0, fontSize: "0.75rem", color: "var(--color-error)", fontWeight: 600 }}>
                {govErrorsCount} required field{govErrorsCount > 1 ? "s" : ""} need attention
              </p>
            )}
          </button>

          {(governanceOpen || govErrorsCount > 0) && (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 14, marginTop: 12 }}>
              <AppTextField
                id="studio-setup-reference"
                label="Agenda Reference"
                value={values.reference}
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
                onChange={handleConfidentialityChange}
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
        )}
      </section>
    </div>
  );
}
