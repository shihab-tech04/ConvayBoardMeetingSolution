import React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Copy,
  ExternalLink,
  Eye,
  Info,
  Laptop,
  MapPin,
  RefreshCw,
  Video,
} from "lucide-react";
import { toast } from "sonner";
import { AppModal } from "../../components/modals/AppModal";
import { PrimaryButton } from "../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../components/buttons/SecondaryButton";
import {
  EntryForm,
  type EntryFieldType,
  type EntryFormValue,
  type FormField,
  type SectionDef,
} from "../../components/forms/EntryForm";
import { ParticipantSelectorStep, type DraftParticipantLink } from "../../components/forms/ParticipantSelectorStep";
import { ParticipantRolesPanel } from "../../components/forms/ParticipantRolesPanel";
import { AgendaDocumentStep } from "../../components/forms/AgendaDocumentStep";
import { QuorumAndAccessPanel } from "../../components/forms/QuorumAndAccessPanel";
import { MeetingReviewPanel } from "../../components/forms/MeetingReviewPanel";
import { AvailabilityCheckPanel } from "../../components/forms/AvailabilityCheckPanel";
import { PreviousMeetingReviewPanel } from "../../components/forms/PreviousMeetingReviewPanel";
import {
  clearPendingNewMeetingIdentity,
  ensurePendingNewMeetingIdentity,
  extractRestorableFormValues,
  findPendingSubmissionIntent,
  getActiveSubmissionLease,
  getSubmissionIntent,
  sanitizeStorableFormValues,
  subscribeSubmissionRecoveryChanges,
  updatePendingNewMeetingDraftState,
  type SubmissionIntentStatus,
} from "../../services/meetings/submissionIntentRecovery";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import type {
  AgendaDocumentLink,
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
  GovernanceBody,
  OrgUnit,
  QuorumRule,
} from "../../data/boardMeetingData";
import type { GovernanceMembership } from "../../data/governanceMemberships";
import type { BmsUser } from "../../data/bmsUsers";
import { liveMeetingInvitation, liveMeetingUrl } from "../../utils/liveMeetingLink";
import {
  buildTemplateDefaultValues,
  isTemplateFieldVisible,
  resolveVisibleTemplateFieldKeys,
  validateSingleTemplateStep,
  validateTemplatePublishReadiness,
} from "../meetings/templateEngine/templateDependencies";
import {
  clearStagedFileCheckpoints,
  isStagedFileReference,
  MAX_STAGED_TEMPLATE_FILES,
  stageTemplateFieldFile,
  toCanonicalStagedFileReference,
  type StagedFileReference,
} from "../../services/meetings/stagedFileService";
import {
  PHASE_LABELS,
  collectStepFields,
  type TemplateBuilderDefinition,
  type TemplateBuilderField,
  type TemplateBuilderStep,
} from "../meetings/templateEngine/templateSchema";
import { resolveTemplateIcon } from "../meetings/template-builder/templateIcons";
import { hasInvalidAttendanceRequirement } from "./attendanceRequirement";
import { meetingApprovalSchedulingBlocker } from "./meetingApprovalPrerequisite";
import { validateLeadershipRoster } from "./leadershipRoster";
import { meetingAccessBlockers } from "./meetingAccess";
import { parseOptionalMeetingAgendas, validateOptionalMeetingAgendas } from "./meetingAgendaSelection";
import { activeMeetingGovernanceOptions, meetingGovernanceSetupState } from "./meetingCreatePrerequisites";
import { meetingLeadershipLabel, resolveMeetingLeadership } from "./meetingLeadership";
import { normalizeMeetingIdentity, validateMeetingIdentity } from "./meetingIdentity";
import { normalizeMeetingSchedule, validateMeetingSchedule } from "./meetingSchedule";

export interface DynamicMeetingWizardProps {
  open: boolean;
  mode?: "create" | "preview";
  title?: string;
  subtitle?: string;
  templateMeta?: {
    templateId?: string;
    templateKey?: string;
    templateTitle: string;
    templateRevision?: number;
    tenantId?: string | null;
  };
  definition: TemplateBuilderDefinition;
  initialValues?: Record<string, EntryFormValue>;
  initialStep?: number;
  draftId?: string | null;
  allocateNewMeetingId?: () => string;
  onClose: () => void;
  onSaveDraft?: (
    values: Record<string, unknown>,
    draftId?: string,
    templateContext?: {
      template_id?: string;
      template_key?: string;
      template_revision?: number;
      template_title: string;
      template_snapshot_json: string;
      tenant_id?: string | null;
    },
  ) => Promise<string | void>;
  onSubmitMeeting?: (
    values: Record<string, unknown>,
    templateContext?: {
      template_id?: string;
      template_key?: string;
      template_revision?: number;
      template_title: string;
      template_snapshot_json: string;
      tenant_id?: string | null;
    },
  ) => Promise<boolean | void>;
  onRequestDocumentComposer?: (cb: (docId: string) => void) => void;
  onRequestAgendaComposer?: (cb: (result: { agendaId: string; status: string }) => void) => void;
  governanceBodies?: GovernanceBody[];
  governanceLoading?: boolean;
  governanceError?: string;
  onRefreshGovernance?: () => Promise<void> | void;
  bmsUsers?: BmsUser[];
  orgUnits?: OrgUnit[];
  governanceMemberships?: GovernanceMembership[];
  allAgendas?: AgendaSubmission[];
  agendaDocLinks?: AgendaDocumentLink[];
  allDocuments?: BoardDocument[];
  documentVersions?: DocumentVersion[];
  quorumRules?: QuorumRule[];
  onRefreshQuorumRules?: () => Promise<void> | void;
}

const HIDDEN_CARRIER_FIELDS: FormField[] = [
  { key: "participant_links_json", label: "", type: "readonly", step: 0, condition: { field: "__never__", value: "__never__" } },
  { key: "selected_agenda_ids_json", label: "", type: "readonly", step: 0, condition: { field: "__never__", value: "__never__" } },
  { key: "additional_doc_ids_json", label: "", type: "readonly", step: 0, condition: { field: "__never__", value: "__never__" } },
  { key: "draft_current_step", label: "", type: "readonly", step: 0, condition: { field: "__never__", value: "__never__" } },
  { key: "draft_total_steps", label: "", type: "readonly", step: 0, condition: { field: "__never__", value: "__never__" } },
  { key: "carry_forward_action_ids_json", label: "", type: "readonly", step: 0, condition: { field: "__never__", value: "__never__" } },
  { key: "meeting_id", label: "", type: "readonly", step: 0, condition: { field: "__never__", value: "__never__" } },
  { key: "draft_revision", label: "", type: "readonly", step: 0, condition: { field: "__never__", value: "__never__" } },
  { key: "virtual_platform", label: "", type: "readonly", step: 0, condition: { field: "__never__", value: "__never__" } },
  { key: "virtual_link", label: "", type: "readonly", step: 0, condition: { field: "__never__", value: "__never__" } },
];

export function DynamicMeetingWizard({
  open,
  mode = "create",
  title,
  subtitle,
  templateMeta,
  definition,
  initialValues,
  initialStep = 0,
  draftId = null,
  allocateNewMeetingId,
  onClose,
  onSaveDraft,
  onSubmitMeeting,
  onRequestDocumentComposer,
  onRequestAgendaComposer,
  governanceBodies = [],
  governanceLoading = false,
  governanceError,
  onRefreshGovernance,
  bmsUsers = [],
  orgUnits = [],
  governanceMemberships = [],
  allAgendas = [],
  agendaDocLinks = [],
  allDocuments = [],
  documentVersions = [],
  quorumRules = [],
  onRefreshQuorumRules,
}: DynamicMeetingWizardProps) {
  const isPreview = mode === "preview";
  const safeStepCount = Math.max(1, definition.steps.length);
  const [currentStep, setCurrentStep] = useState(() =>
    Math.min(Math.max(0, initialStep), safeStepCount - 1),
  );
  const [previewLayoutMode, setPreviewLayoutMode] = useState<"step" | "all">("step");
  const [showConditionalInPreview, setShowConditionalInPreview] = useState(true);
  const [stepValues, setStepValues] = useState<Record<string, EntryFormValue>>(() => ({
    ...(buildTemplateDefaultValues(definition) as Record<string, EntryFormValue>),
    ...(initialValues ?? {}),
  }));
  const [wizardDraftId, setWizardDraftId] = useState<string | null>(draftId);
  const [saving, setSaving] = useState(false);
  const [draftSaving, setDraftSaving] = useState(false);
  const [recoveryGeneration, setRecoveryGeneration] = useState(0);
  const [activeIntentState, setActiveIntentState] = useState<{
    status: SubmissionIntentStatus;
    ambiguous: boolean;
    requestId: string;
    meetingId: string;
    errorMessage?: string;
    rejectionCode?: string;
  } | null>(null);
  const [crossTabActiveSubmit, setCrossTabActiveSubmit] = useState(false);
  const [requiresSignoffSubmit, setRequiresSignoffSubmit] = useState(() =>
    Boolean(meetingApprovalSchedulingBlocker(stepValues)),
  );
  const submitLock = useRef(false);
  const submitRequestIdRef = useRef<string>(crypto.randomUUID());
  const pendingMeetingIdRef = useRef<string | null>(null);
  const newlyStagedRefsRef = useRef<Map<string, StagedFileReference>>(new Map());
  const allocateNewMeetingIdRef = useRef(allocateNewMeetingId);
  allocateNewMeetingIdRef.current = allocateNewMeetingId;
  const [recoveryStorageError, setRecoveryStorageError] = useState<string | null>(null);
  const initializedSessionRef = useRef<string | null>(null);
  const currentUser = useCurrentUser();
  const currentTenant: string | null =
    initialValues?.tenant_id !== undefined
      ? (typeof initialValues.tenant_id === "string" && initialValues.tenant_id.trim()
          ? initialValues.tenant_id.trim()
          : null)
      : (templateMeta?.tenantId ?? null);
  const currentActorId = typeof currentUser?.id === "string" ? currentUser.id.trim() : "";
  const hasAuthenticatedActor =
    Boolean(currentActorId) &&
    currentActorId !== "current_user" &&
    currentActorId !== "anonymous_actor" &&
    currentActorId !== "anonymous";
  const latestValuesRef = useRef<Record<string, EntryFormValue>>(stepValues);
  const pendingTemplateScope = useMemo(
    () => ({
      templateId: templateMeta?.templateId,
      templateRevision: templateMeta?.templateRevision,
    }),
    [templateMeta?.templateId, templateMeta?.templateRevision],
  );

  const syncRecoveryState = useCallback(
    (targetMeetingId?: string | null) => {
      if (isPreview || !hasAuthenticatedActor) {
        setActiveIntentState(null);
        setCrossTabActiveSubmit(false);
        return;
      }
      const key = (targetMeetingId || wizardDraftId || pendingMeetingIdRef.current || "").trim();
      if (!key) {
        setActiveIntentState(null);
        setCrossTabActiveSubmit(false);
        return;
      }
      try {
        const intent = getSubmissionIntent(currentTenant, currentActorId, key);
        const lease = getActiveSubmissionLease({
          tenantId: currentTenant,
          actorUserId: currentActorId,
          requestId: intent?.requestId,
          meetingId: key,
        });
        setActiveIntentState(
          intent
            ? {
                status: intent.status,
                ambiguous: Boolean(intent.ambiguous),
                requestId: intent.requestId,
                meetingId: intent.meetingId,
                errorMessage: intent.errorMessage,
                rejectionCode: intent.rejectionCode,
              }
            : null,
        );
        const otherTabBusy = Boolean(
          lease || (intent?.status === "submitting" && !submitLock.current),
        );
        setCrossTabActiveSubmit(otherTabBusy);
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : "Unable to read durable submission recovery state from storage.";
        setRecoveryStorageError(msg);
      }
    },
    [isPreview, hasAuthenticatedActor, wizardDraftId, currentTenant, currentActorId],
  );

  const sanitizeHiddenTemplateFields = useCallback(
    (vals: Record<string, unknown>): Record<string, unknown> => {
      const visibleKeys = resolveVisibleTemplateFieldKeys(definition, vals);
      const out = { ...vals };
      for (const step of definition.steps) {
        for (const field of collectStepFields(step)) {
          if (!visibleKeys.has(field.key)) {
            delete out[field.key];
          }
        }
      }
      return out;
    },
    [definition],
  );

  const persistPendingDraftSnapshot = useCallback(
    (vals: Record<string, unknown>, stepIdx: number) => {
      if (isPreview || wizardDraftId || !hasAuthenticatedActor || !pendingMeetingIdRef.current) {
        return;
      }
      try {
        const unresolved = findPendingSubmissionIntent(
          currentTenant,
          currentActorId,
          pendingMeetingIdRef.current,
        );
        if (
          unresolved &&
          (unresolved.status === "submitting" ||
            unresolved.status === "failed" ||
            unresolved.ambiguous === true)
        ) {
          return;
        }
        const cleanedVals = sanitizeHiddenTemplateFields(vals);
        updatePendingNewMeetingDraftState({
          tenantId: currentTenant,
          actorUserId: currentActorId,
          templateId: templateMeta?.templateId,
          templateRevision: templateMeta?.templateRevision,
          draftValues: sanitizeStorableFormValues(cleanedVals),
          currentStep: stepIdx,
          requestId: submitRequestIdRef.current,
        });
      } catch {
        // Non-blocking during live typing; submit/open checks fail closed.
      }
    },
    [
      isPreview,
      wizardDraftId,
      hasAuthenticatedActor,
      currentTenant,
      currentActorId,
      templateMeta?.templateId,
      templateMeta?.templateRevision,
      sanitizeHiddenTemplateFields,
    ],
  );

  const sessionInitKey = `${draftId ?? "new"}::${templateMeta?.templateId ?? ""}::${templateMeta?.templateRevision ?? ""}::${mode}::${initialStep}::${currentActorId || "__no_actor__"}::${currentTenant ?? "__global__"}`;

  useEffect(() => {
    if (!open) {
      initializedSessionRef.current = null;
      return;
    }
    if (initializedSessionRef.current === sessionInitKey) return;
    initializedSessionRef.current = sessionInitKey;
    const maxStepIdx = Math.max(0, definition.steps.length - 1);
    const clampedStep = Math.min(Math.max(0, initialStep), maxStepIdx);
    const defaults = buildTemplateDefaultValues(definition) as Record<string, EntryFormValue>;
    let mergedInit: Record<string, EntryFormValue> = { ...defaults, ...(initialValues ?? {}) };
    let restoredStep = clampedStep;

    setWizardDraftId(draftId);
    setSaving(false);
    setDraftSaving(false);
    setRecoveryStorageError(null);
    setActiveIntentState(null);
    setCrossTabActiveSubmit(false);
    submitLock.current = false;
    pendingMeetingIdRef.current = null;
    newlyStagedRefsRef.current.clear();

    if (isPreview) {
      setPreviewLayoutMode("step");
      setShowConditionalInPreview(true);
      setCurrentStep(restoredStep);
      setStepValues(mergedInit);
      latestValuesRef.current = mergedInit;
      submitRequestIdRef.current = crypto.randomUUID();
      setRecoveryGeneration((g) => g + 1);
      return;
    }

    const meetingKey = (draftId || String(initialValues?.meeting_id ?? "")).trim();
    try {
      if (meetingKey) {
        pendingMeetingIdRef.current = meetingKey;
        const pendingIntent = hasAuthenticatedActor
          ? getSubmissionIntent(currentTenant, currentActorId, meetingKey)
          : null;
        if (pendingIntent) {
          const frozenVals = extractRestorableFormValues(pendingIntent);
          if (frozenVals) {
            mergedInit = {
              ...mergedInit,
              ...(frozenVals as Record<string, EntryFormValue>),
            };
          }
          if (typeof pendingIntent.currentStep === "number") {
            restoredStep = Math.min(Math.max(0, pendingIntent.currentStep), maxStepIdx);
          }
        }
        submitRequestIdRef.current = pendingIntent?.requestId || crypto.randomUUID();
        if (pendingIntent && (pendingIntent.status === "failed" || pendingIntent.status === "submitting")) {
          toast.info(`Recovered submission attempt for ${pendingIntent.meetingId}. You can retry scheduling.`);
        } else if (pendingIntent?.status === "rejected" && !pendingIntent.ambiguous) {
          toast.warning(`Previous submission for ${pendingIntent.meetingId} was rejected before saving. Review and edit your entries before resubmitting.`);
        }
        syncRecoveryState(meetingKey);
      } else if (hasAuthenticatedActor) {
        const pendingIdentity = ensurePendingNewMeetingIdentity({
          tenantId: currentTenant,
          actorUserId: currentActorId,
          allocateMeetingId: () =>
            allocateNewMeetingIdRef.current?.() ?? `MTG-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
          templateId: templateMeta?.templateId,
          templateRevision: templateMeta?.templateRevision,
          templateKey: templateMeta?.templateKey,
          templateTitle: templateMeta?.templateTitle,
        });
        pendingMeetingIdRef.current = pendingIdentity.meetingId;
        const pendingIntent = getSubmissionIntent(currentTenant, currentActorId, pendingIdentity.meetingId);
        const frozenIntentVals = extractRestorableFormValues(pendingIntent);
        const savedDraftVals = extractRestorableFormValues(pendingIdentity);
        const restorable = frozenIntentVals ?? savedDraftVals;
        if (restorable) {
          mergedInit = {
            ...mergedInit,
            ...(restorable as Record<string, EntryFormValue>),
          };
        }
        const candidateStep = pendingIntent?.currentStep ?? pendingIdentity.currentStep;
        if (typeof candidateStep === "number") {
          restoredStep = Math.min(Math.max(0, candidateStep), maxStepIdx);
        }
        submitRequestIdRef.current = pendingIntent?.requestId || pendingIdentity.requestId;
        if (pendingIntent && (pendingIntent.status === "failed" || pendingIntent.status === "submitting")) {
          toast.info(`Recovered submission attempt for ${pendingIntent.meetingId}. You can retry scheduling.`);
        } else if (pendingIntent?.status === "rejected" && !pendingIntent.ambiguous) {
          toast.warning(`Previous submission for ${pendingIntent.meetingId} was rejected before saving. Review and edit your entries before resubmitting.`);
        }
        syncRecoveryState(pendingIdentity.meetingId);
      } else {
        submitRequestIdRef.current = crypto.randomUUID();
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Unable to read durable submission recovery state from storage.";
      setRecoveryStorageError(msg);
      toast.error(msg);
    }

    setCurrentStep(restoredStep);
    setStepValues(mergedInit);
    latestValuesRef.current = mergedInit;
    setRequiresSignoffSubmit(Boolean(meetingApprovalSchedulingBlocker(mergedInit)));
    setRecoveryGeneration((g) => g + 1);
  }, [
    open,
    isPreview,
    sessionInitKey,
    draftId,
    initialStep,
    initialValues,
    definition,
    templateMeta?.templateId,
    templateMeta?.templateRevision,
    templateMeta?.templateKey,
    templateMeta?.templateTitle,
    currentTenant,
    currentActorId,
    hasAuthenticatedActor,
    syncRecoveryState,
  ]);

  useEffect(() => {
    if (!open || isPreview || !hasAuthenticatedActor) return;
    return subscribeSubmissionRecoveryChanges(() => {
      syncRecoveryState();
    });
  }, [open, isPreview, hasAuthenticatedActor, syncRecoveryState]);

  const govOptions = useMemo(
    () => activeMeetingGovernanceOptions(governanceBodies),
    [governanceBodies],
  );

  const userSelectorOptions = useMemo(
    () =>
      bmsUsers
        .filter((u) => !u.status || u.status === "Active")
        .map((u) => ({
          value: u.id,
          label: [u.name, u.designation, u.circle].filter(Boolean).join(" — "),
        })),
    [bmsUsers],
  );

  const approvedAgendaOptions = useMemo(
    () =>
      allAgendas
        .filter((a) => a.approval_status === "Approved")
        .map((a) => `${a.agenda_id ?? a.id} — ${(a as { agenda_title?: string }).agenda_title ?? "Untitled"}`),
    [allAgendas],
  );

  const { formFields, formSections } = useMemo(() => {
    const mappedFields: FormField[] = [];
    const mappedSections: SectionDef[] = [];

    definition.steps.forEach((step, stepIdx) => {
      step.sections.forEach((sec) => {
        const sectionFieldKeys: string[] = [];
        sec.fields.forEach((f: TemplateBuilderField) => {
          sectionFieldKeys.push(f.key);
          let options: FormField["options"] = f.options;
          if (f.optionsSource === "governance_bodies") options = govOptions;
          else if (f.optionsSource === "bms_users") options = userSelectorOptions;
          else if (f.optionsSource === "approved_agendas") options = approvedAgendaOptions;

          const isFileWidget = f.uiType === "file";
          const baseHelper = isFileWidget
            ? f.helper || "PDF, JPG, PNG, DOC, DOCX, XLS, XLSX up to 2 MB each (max 5 files)."
            : f.helper;
          const conditionNote =
            isPreview && f.condition
              ? `Shown when ${f.condition.fieldKey} ${
                  f.condition.operator === "truthy"
                    ? "is set"
                    : f.condition.operator === "in" && Array.isArray(f.condition.value)
                      ? `is one of (${f.condition.value.join(", ")})`
                      : `= ${String(f.condition.value ?? "")}`
                }`
              : undefined;
          const previewHelper =
            conditionNote && baseHelper
              ? `${baseHelper} · ${conditionNote}`
              : (conditionNote ?? baseHelper);
          const converted: FormField = {
            key: f.key,
            initialValueKey: f.initialValueKey,
            label: f.label,
            type: f.uiType as EntryFieldType,
            options,
            span: f.width === "full",
            required: Boolean(f.required),
            disabled: isPreview,
            maxFiles: isFileWidget ? MAX_STAGED_TEMPLATE_FILES : undefined,
            placeholder: f.placeholder,
            helper: isPreview ? previewHelper : baseHelper,
            defaultValue: f.defaultValue,
            rows: f.rows,
            min: f.validation?.min,
            max: f.validation?.max,
            integer: f.validation?.integer,
            minLength: f.validation?.minLength,
            maxLength: f.validation?.maxLength,
            pattern: f.validation?.pattern,
            step: stepIdx,
            variant: f.variant,
            optionIcons: f.key === "mode" ? [MapPin, Video, Laptop] : undefined,
            condition: f.condition
              ? {
                  field: f.condition.fieldKey,
                  value:
                    f.condition.operator === "truthy"
                      ? true
                      : (f.condition.value ?? ""),
                }
              : undefined,
            visibleWhen: f.condition
              ? (vals) => isTemplateFieldVisible(definition, f.key, vals)
              : undefined,
            previewConditionOnly: Boolean(f.condition),
          };
          mappedFields.push(converted);
        });

        const hasCommittee = sectionFieldKeys.includes("committee");
        const hasMode = sectionFieldKeys.includes("mode");
        let extraContent: SectionDef["extraContent"];

        if (hasCommittee) {
          extraContent = (values) => {
            if (isPreview && govOptions.length === 0) return null;
            const state = meetingGovernanceSetupState(
              Boolean(governanceLoading),
              governanceError,
              govOptions,
            );
            const selectedBody = String(values.committee ?? "");
            const staleChoice =
              state === "ready" &&
              !!selectedBody &&
              !govOptions.some((o) => o.value === selectedBody);
            if (state === "ready" && !staleChoice) return null;
            return (
              <div
                role={state === "missing" || state === "error" || staleChoice ? "alert" : "status"}
                className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm text-[var(--foreground)]"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--primary)]" />
                  <div className="min-w-0 space-y-2">
                    <p className="font-semibold">
                      {state === "loading"
                        ? "Loading governance bodies…"
                        : state === "error"
                          ? "Could not load governance bodies"
                          : staleChoice
                            ? "Previously selected governance body is no longer active"
                            : "No active Board / Committee is configured"}
                    </p>
                    {state !== "loading" && (
                      <div className="flex flex-wrap items-center gap-3 text-xs">
                        <a
                          href={`${import.meta.env.BASE_URL}governance-org/governance-bodies`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-semibold text-[var(--primary)] underline underline-offset-2"
                        >
                          Open Governance Bodies <ExternalLink size={13} aria-hidden="true" />
                        </a>
                        {!isPreview && onRefreshGovernance && (
                          <button
                            type="button"
                            onClick={() => void Promise.resolve(onRefreshGovernance()).catch(() => toast.error("Could not refresh governance bodies."))}
                            className="inline-flex items-center gap-1 font-semibold text-[var(--primary)] underline underline-offset-2"
                          >
                            <RefreshCw size={13} aria-hidden="true" /> Refresh Board / Committee list
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          };
        } else if (hasMode) {
          extraContent = (values) => {
            const m = String(values.mode ?? "Physical");
            if (m !== "Virtual" && m !== "Hybrid") return null;
            const savedId = isPreview ? "" : String(values._draft_meeting_id ?? values.meeting_id ?? "").trim();
            const liveUrl = savedId ? liveMeetingUrl(savedId) : null;
            const invite = savedId ? liveMeetingInvitation(savedId) : null;
            const copyInvite = async () => {
              if (!invite) return;
              try {
                await navigator.clipboard.writeText(invite);
                toast.success("LiveKit meeting invitation copied.");
              } catch {
                toast.error("Could not copy the invitation. Try again.");
              }
            };
            return (
              <div className="border border-[var(--border)] rounded-lg overflow-hidden mt-3">
                <div className="flex items-center gap-2 px-3 py-2.5 bg-[var(--surface)] border-b border-[var(--border)]">
                  <Video size={13} strokeWidth={2} className="text-[var(--primary)]" />
                  <span className="text-xs font-semibold text-[var(--foreground)]">LiveKit Meeting</span>
                  <span className="ml-auto text-[10px] px-2 py-0.5 rounded-full bg-[var(--primary)]/10 text-[var(--primary)] font-semibold">
                    Authenticated access
                  </span>
                </div>
                <div className="p-4 space-y-3">
                  <div className="grid grid-cols-2 gap-2">
                    <div className="rounded-lg bg-[var(--background)] border border-[var(--border)] px-3 py-2">
                      <p className="text-[10px] font-medium text-[var(--muted-foreground)] uppercase tracking-wide mb-0.5">
                        Meeting ID
                      </p>
                      <p className="text-sm font-bold text-[var(--foreground)] break-all">
                        {savedId || "Assigned after Save"}
                      </p>
                    </div>
                    <div className="rounded-lg bg-[var(--background)] border border-[var(--border)] px-3 py-2">
                      <p className="text-[10px] font-medium text-[var(--muted-foreground)] uppercase tracking-wide mb-0.5">
                        Video Provider
                      </p>
                      <p className="text-sm font-bold text-[var(--foreground)]">LiveKit</p>
                    </div>
                  </div>
                  <div className="rounded-lg bg-[var(--background)] border border-[var(--border)] px-3 py-2">
                    <p className="text-[10px] font-medium text-[var(--muted-foreground)] uppercase tracking-wide mb-1">
                      Secure Meeting Link
                    </p>
                    {liveUrl ? (
                      <a
                        href={liveUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs text-[var(--primary)] hover:underline break-all font-medium"
                      >
                        {liveUrl}
                      </a>
                    ) : (
                      <p className="text-xs text-[var(--muted-foreground)]">
                        The secure meeting link is assigned when the meeting is saved.
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={!invite}
                    onClick={() => void copyInvite()}
                    className="w-full flex items-center justify-center gap-1.5 py-2 text-xs font-semibold rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--foreground)] hover:bg-[var(--surface-raised)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  >
                    <Copy size={11} strokeWidth={2} /> Copy Invitation
                  </button>
                </div>
              </div>
            );
          };
        }

        mappedSections.push({
          id: sec.id,
          step: stepIdx,
          title: sec.title,
          description: sec.description,
          icon: resolveTemplateIcon(sec.iconKey),
          fieldKeys: sectionFieldKeys,
          extraContent,
        });
      });
    });

    // Attach hidden state carriers once
    for (const carrier of HIDDEN_CARRIER_FIELDS) {
      if (!mappedFields.some((f) => f.key === carrier.key)) {
        mappedFields.push(carrier);
      }
    }

    return { formFields: mappedFields, formSections: mappedSections };
  }, [
    definition,
    govOptions,
    userSelectorOptions,
    approvedAgendaOptions,
    governanceLoading,
    governanceError,
    onRefreshGovernance,
    isPreview,
  ]);

  const stepLabels = useMemo(() => definition.steps.map((s) => s.title), [definition]);
  const stepShortLabels = useMemo(
    () => definition.steps.map((s) => s.shortTitle || s.title),
    [definition],
  );
  const stepIcons = useMemo(
    () => definition.steps.map((s) => resolveTemplateIcon(s.iconKey)),
    [definition],
  );

  const validateStepAt = useCallback(
    (stepIndex: number, merged: Record<string, EntryFormValue>): string | null => {
      if (isPreview) return null;
      const step = definition.steps[stepIndex];
      if (!step) return null;

      const stepFieldKeys = new Set(collectStepFields(step).map((f) => f.key));

      if (stepFieldKeys.has("meeting_title") || stepFieldKeys.has("meeting_date")) {
        const coreErr = [
          ...validateMeetingIdentity(normalizeMeetingIdentity(merged)),
          ...validateMeetingSchedule(normalizeMeetingSchedule(merged)),
        ][0];
        if (coreErr) return coreErr;
      }

      if (stepFieldKeys.has("committee")) {
        if (!govOptions.some((b) => b.value === String(merged.committee ?? ""))) {
          return "Select an active Board / Committee before continuing.";
        }
      }

      if (
        stepFieldKeys.has("chairperson") ||
        stepFieldKeys.has("secretary") ||
        stepFieldKeys.has("organizer")
      ) {
        const leadership = resolveMeetingLeadership(merged, bmsUsers);
        if (leadership.missing.length) {
          return `${meetingLeadershipLabel(leadership.missing[0])} must be an active registered user.`;
        }
      }

      if (step.componentId === "participant_selector") {
        let participants: DraftParticipantLink[] = [];
        try {
          participants = JSON.parse(String(merged.participant_links_json ?? "[]")) as DraftParticipantLink[];
        } catch {
          return "Participant selection is invalid. Reopen the Participants step.";
        }
        if (!Array.isArray(participants) || participants.length === 0) {
          return "Add at least one participant before continuing. You can save a draft instead.";
        }
        const leadership = resolveMeetingLeadership(merged, bmsUsers);
        const templateHasLeadership = definition.steps.some((s) =>
          collectStepFields(s).some((f) => f.key === "chairperson" || f.key === "secretary"),
        );
        if (templateHasLeadership) {
          const leadershipErr = validateLeadershipRoster(participants, leadership)[0];
          if (leadershipErr) return leadershipErr;
        }
        if (hasInvalidAttendanceRequirement(participants)) {
          return "Correct invalid attendance requirements before continuing.";
        }
        if (!participants.some((p) => p.is_required)) {
          return "Mark at least one participant as required.";
        }
        if (!participants.some((p) => p.quorum_eligible)) {
          return "Mark at least one participant as quorum-eligible.";
        }
      }

      if (
        (step.componentId as string) === "participant_roles_panel" ||
        step.handler === "participant_roles_step" ||
        step.catalogId === "MT-07"
      ) {
        if (merged.allow_proxy_attendance) {
          const leadStr = String(merged.proxy_cutoff_hours ?? "").trim();
          if (leadStr !== "") {
            const hours = Number(leadStr);
            if (isNaN(hours) || hours < 0 || hours > 168) {
              return "Proxy notice lead time must be between 0 and 168 hours.";
            }
          }
        }
        let participants: DraftParticipantLink[] = [];
        try {
          participants = JSON.parse(String(merged.participant_links_json ?? "[]")) as DraftParticipantLink[];
        } catch {
          return "Participant selection is invalid. Reopen the Participants step.";
        }
        if (Array.isArray(participants) && participants.length > 0) {
          const leadership = resolveMeetingLeadership(merged, bmsUsers);
          const templateHasLeadership = definition.steps.some((s) =>
            collectStepFields(s).some((f) => f.key === "chairperson" || f.key === "secretary"),
          );
          if (templateHasLeadership) {
            const leadershipErr = validateLeadershipRoster(participants, leadership)[0];
            if (leadershipErr) return leadershipErr;
          }
          if (hasInvalidAttendanceRequirement(participants)) {
            return "Correct invalid attendance requirements before continuing.";
          }
          if (!participants.some((p) => p.is_required)) {
            return "Mark at least one participant as required.";
          }
          if (!participants.some((p) => p.quorum_eligible)) {
            return "Mark at least one participant as quorum-eligible.";
          }
          if (!participants.some((p) => p.voting_eligible)) {
            return "Mark at least one participant as voting-eligible.";
          }
        }
      }

      if (step.componentId === "agenda_document_selector") {
        const selected = parseOptionalMeetingAgendas(merged.selected_agenda_ids_json);
        const agendaError = validateOptionalMeetingAgendas(selected, allAgendas)[0];
        if (agendaError) return agendaError;
      }

      if (step.componentId === "mode_quorum_panel") {
        const accessErr = meetingAccessBlockers(merged)[0];
        if (accessErr) return accessErr;
        if (
          ["Physical", "Hybrid"].includes(String(merged.mode ?? "Physical")) &&
          !String(merged.venue ?? "").trim()
        ) {
          return "Enter the meeting venue before continuing.";
        }
      }

      const activeGovIds = new Set(govOptions.map((g) => g.value));
      const activeUsers = new Set(bmsUsers.map((u) => u.id));
      let parsedParticipantsForDeps: DraftParticipantLink[] | undefined;
      try {
        const raw = merged.participant_links_json;
        if (typeof raw === "string" && raw.trim()) {
          const candidate = JSON.parse(raw);
          if (Array.isArray(candidate)) parsedParticipantsForDeps = candidate as DraftParticipantLink[];
        }
      } catch {
        // Invalid JSON handled above on participant steps
      }
      const depErr = validateSingleTemplateStep(step, stepIndex, definition, merged, {
        activeGovernanceIds: activeGovIds,
        activeUserIds: activeUsers,
        participantLinks: parsedParticipantsForDeps,
      });
      if (depErr) return depErr;

      return null;
    },
    [isPreview, definition, govOptions, bmsUsers, allAgendas],
  );

  const templateContext = useMemo(
    () => ({
      template_id: templateMeta?.templateId,
      template_key: templateMeta?.templateKey,
      template_revision: templateMeta?.templateRevision,
      template_title: templateMeta?.templateTitle ?? "Meeting Template",
      template_snapshot_json: JSON.stringify(definition),
      tenant_id: currentTenant,
    }),
    [templateMeta, definition, currentTenant],
  );

  const currentTemplateStep = definition.steps[currentStep];
  const isLastStep = currentStep >= Math.max(0, definition.steps.length - 1);

  const goToStep = (nextStep: number) => {
    const clamped = Math.min(Math.max(0, nextStep), Math.max(0, definition.steps.length - 1));
    if (isPreview) {
      setCurrentStep(clamped);
      return;
    }
    const merged = { ...stepValues, ...latestValuesRef.current };
    latestValuesRef.current = merged;
    setStepValues(merged);
    setCurrentStep(clamped);
    persistPendingDraftSnapshot(merged, clamped);
  };

  const previewStats = useMemo(() => {
    let fieldCount = 0;
    let conditionalCount = 0;
    for (const s of definition.steps) {
      for (const f of collectStepFields(s)) {
        fieldCount += 1;
        if (f.condition) conditionalCount += 1;
      }
    }
    const readiness = isPreview ? validateTemplatePublishReadiness(definition) : [];
    return {
      stepCount: definition.steps.length,
      fieldCount,
      conditionalCount,
      readinessBlocker: readiness[0] ?? null,
    };
  }, [definition, isPreview]);

  const renderCustomContentForStep = (targetStep?: TemplateBuilderStep) => {
    if (!targetStep) return undefined;
    if (targetStep.componentId === "review_schedule") {
      return (values: Record<string, EntryFormValue>) => (
        <MeetingReviewPanel
          values={values}
          template={definition}
          onGoToStep={(targetIdx) => {
            if (isPreview) setPreviewLayoutMode("step");
            goToStep(targetIdx);
          }}
          allAgendas={allAgendas}
          agendaDocLinks={agendaDocLinks}
          allDocuments={allDocuments}
          documentVersions={documentVersions}
          governanceBodies={governanceBodies}
          quorumRules={quorumRules}
          bmsUsers={bmsUsers}
          tenantId={currentTenant}
          actorUserId={currentActorId || null}
          preview={isPreview}
        />
      );
    }
    if (targetStep.componentId === "participant_selector") {
      return (
        values: Record<string, EntryFormValue>,
        onValuesChange: (patch: Record<string, EntryFormValue>) => void,
      ) => (
        <ParticipantSelectorStep
          values={values}
          onValuesChange={onValuesChange}
          bmsUsers={bmsUsers}
          orgUnits={orgUnits}
          governanceBodies={governanceBodies}
          governanceMemberships={governanceMemberships}
          disabled={isPreview}
        />
      );
    }
    if (targetStep.componentId === "agenda_document_selector") {
      return (
        values: Record<string, EntryFormValue>,
        onValuesChange: (patch: Record<string, EntryFormValue>) => void,
      ) => (
        <AgendaDocumentStep
          values={values}
          onValuesChange={onValuesChange}
          allAgendas={allAgendas}
          agendaDocLinks={agendaDocLinks}
          allDocuments={allDocuments}
          existingMeetingAgendaLinks={[]}
          canManage={!isPreview}
          onRequestDocumentComposer={isPreview ? undefined : onRequestDocumentComposer}
          onRequestAgendaComposer={isPreview ? undefined : onRequestAgendaComposer}
        />
      );
    }
    if (targetStep.componentId === "mode_quorum_panel") {
      return (
        values: Record<string, EntryFormValue>,
        onValuesChange: (patch: Record<string, EntryFormValue>) => void,
      ) => (
        <QuorumAndAccessPanel
          values={values}
          onValuesChange={isPreview ? undefined : onValuesChange}
          governanceBodies={governanceBodies}
          quorumRules={quorumRules}
          allDocuments={allDocuments}
          onRefreshQuorumRules={isPreview ? undefined : onRefreshQuorumRules}
        />
      );
    }
    if (
      (targetStep.componentId as string) === "participant_roles_panel" ||
      targetStep.handler === "participant_roles_step" ||
      targetStep.catalogId === "MT-07"
    ) {
      return (
        values: Record<string, EntryFormValue>,
        onValuesChange: (patch: Record<string, EntryFormValue>) => void,
      ) => (
        <ParticipantRolesPanel
          values={values}
          onValuesChange={onValuesChange}
          bmsUsers={bmsUsers}
          orgUnits={orgUnits}
          governanceBodies={governanceBodies}
          governanceMemberships={governanceMemberships}
          disabled={isPreview}
        />
      );
    }
    if (
      targetStep.catalogId === "MT-05" ||
      targetStep.handler === "availability_check_action"
    ) {
      return (
        values: Record<string, EntryFormValue>,
        onValuesChange: (patch: Record<string, EntryFormValue>) => void,
      ) => (
        <AvailabilityCheckPanel
          values={values}
          onValuesChange={onValuesChange}
          disabled={isPreview}
        />
      );
    }
    if (
      targetStep.catalogId === "MT-12" ||
      targetStep.handler === "previous_meeting_review_step"
    ) {
      return (
        values: Record<string, EntryFormValue>,
        onValuesChange: (patch: Record<string, EntryFormValue>) => void,
      ) => (
        <PreviousMeetingReviewPanel
          values={values}
          onValuesChange={onValuesChange}
          disabled={isPreview}
        />
      );
    }
    if (targetStep.capabilityStatus === "partial") {
      return () => (
        <div
          role={isPreview ? undefined : "status"}
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: 8,
            padding: "10px 12px",
            borderRadius: 10,
            border: "1px solid var(--border)",
            background: "var(--surface)",
            marginBottom: 12,
            fontSize: 12.5,
            color: "var(--muted-foreground)",
          }}
        >
          <Info size={15} style={{ color: "var(--primary)", flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
          <span>
            <strong>{targetStep.title}</strong> — entries in this step are saved as template planning metadata with the meeting record.
          </span>
        </div>
      );
    }
    if (
      ["MT-17", "MT-20", "MT-21", "MT-23", "MT-25"].includes(targetStep.catalogId ?? "")
    ) {
      return () => (
        <div
          role={isPreview ? undefined : "status"}
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: 8,
            padding: "10px 12px",
            borderRadius: 10,
            border: "1px solid var(--border)",
            background: "var(--surface)",
            marginBottom: 12,
            fontSize: 12.5,
            color: "var(--muted-foreground)",
          }}
        >
          <Info size={15} style={{ color: "var(--primary)", flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
          <span>
            <strong>{targetStep.title}</strong> — policy settings save with the meeting; operational actions run from Meeting Details once scheduled.
          </span>
        </div>
      );
    }
    if (
      targetStep.phase === "during_meeting" ||
      targetStep.phase === "post_meeting"
    ) {
      const phaseHint =
        targetStep.phase === "during_meeting"
          ? "during-meeting policy settings save with the meeting and govern live session execution in Live Meeting & Meeting Details."
          : "post-meeting workflow settings save with the meeting and govern minutes, follow-up, feedback, and archival actions in Meeting Details.";
      return () => (
        <div
          role={isPreview ? undefined : "status"}
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: 8,
            padding: "10px 12px",
            borderRadius: 10,
            border: "1px solid var(--border)",
            background: "var(--surface)",
            marginBottom: 12,
            fontSize: 12.5,
            color: "var(--muted-foreground)",
          }}
        >
          <Info size={15} style={{ color: "var(--primary)", flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
          <span>
            <strong>{targetStep.title}</strong> — {phaseHint}
          </span>
        </div>
      );
    }
    return undefined;
  };

  const renderStepCustomContent = () => renderCustomContentForStep(currentTemplateStep);

  const handleCancelClose = useCallback(() => {
    let allowPendingCleanup = true;
    if (!isPreview && !wizardDraftId && hasAuthenticatedActor && pendingMeetingIdRef.current) {
      try {
        const unresolved = findPendingSubmissionIntent(
          currentTenant,
          currentActorId,
          pendingMeetingIdRef.current,
        );
        if (
          !unresolved ||
          (unresolved.status !== "failed" &&
            unresolved.status !== "submitting" &&
            unresolved.ambiguous !== true)
        ) {
          clearPendingNewMeetingIdentity(currentTenant, currentActorId, pendingTemplateScope);
          pendingMeetingIdRef.current = null;
        } else {
          allowPendingCleanup = false;
        }
      } catch {
        allowPendingCleanup = false;
        // Keep close non-blocking; recovery storage errors still fail closed on next open.
      }
    }
    if (
      !isPreview &&
      !wizardDraftId &&
      hasAuthenticatedActor &&
      allowPendingCleanup
    ) {
      newlyStagedRefsRef.current.clear();
    }
    onClose();
  }, [
    isPreview,
    wizardDraftId,
    hasAuthenticatedActor,
    currentTenant,
    currentActorId,
    pendingTemplateScope,
    onClose,
  ]);

  const collectPendingVisibleTemplateFiles = useCallback(
    (vals: Record<string, unknown>) => {
      const visibleKeys = resolveVisibleTemplateFieldKeys(definition, vals);
      const pending: Array<{
        field: TemplateBuilderField;
        stagedRefs: StagedFileReference[];
        rawFiles: File[];
      }> = [];
      for (const step of definition.steps) {
        for (const field of collectStepFields(step)) {
          if (field.uiType !== "file") continue;
          if (!visibleKeys.has(field.key)) continue;
          const rawVal = vals[field.key];
          if (!Array.isArray(rawVal) || rawVal.length === 0) continue;
          const stagedRefs = rawVal
            .filter((item): item is StagedFileReference => isStagedFileReference(item))
            .map((item) => toCanonicalStagedFileReference(item));
          const rawFiles = rawVal.filter(
            (item): item is File => typeof File !== "undefined" && item instanceof File,
          );
          if (rawFiles.length > 0) {
            pending.push({ field, stagedRefs, rawFiles });
          }
        }
      }
      return pending;
    },
    [definition],
  );

  const stagePendingFilesInPayload = useCallback(
    async (
      targetPayload: Record<string, unknown>,
      meetingKey: string,
      stepIdx: number,
    ): Promise<boolean> => {
      const sanitized = sanitizeHiddenTemplateFields(targetPayload);
      for (const k of Object.keys(targetPayload)) {
        if (!Object.prototype.hasOwnProperty.call(sanitized, k)) {
          delete targetPayload[k];
        }
      }
      const pendingGroups = collectPendingVisibleTemplateFiles(targetPayload);
      if (pendingGroups.length === 0) return false;
      if (!hasAuthenticatedActor) {
        throw new Error("An authenticated account is required to stage file attachments.");
      }

      const actorDisplayName =
        (typeof currentUser?.name === "string" && currentUser.name.trim()) ||
        (typeof currentUser?.email === "string" && currentUser.email.trim()) ||
        currentActorId;

      let stagedAny = false;
      try {
        for (const group of pendingGroups) {
          const dedupedRefs: StagedFileReference[] = [];
          const seenContent = new Set<string>();
          for (const existingRef of group.stagedRefs) {
            if (!seenContent.has(existingRef.content_id)) {
              seenContent.add(existingRef.content_id);
              dedupedRefs.push(existingRef);
            }
          }
          if (dedupedRefs.length + group.rawFiles.length > MAX_STAGED_TEMPLATE_FILES) {
            throw new Error(
              `${group.field.label} supports at most ${MAX_STAGED_TEMPLATE_FILES} attachments.`,
            );
          }

          const confidentialityValue =
            typeof targetPayload.confidentiality === "string" && targetPayload.confidentiality.trim()
              ? targetPayload.confidentiality.trim()
              : undefined;
          const remainingRaw = [...group.rawFiles];
          for (let idx = 0; idx < group.rawFiles.length; idx += 1) {
            const file = group.rawFiles[idx];
            const staged = await stageTemplateFieldFile({
              file,
              tenantId: currentTenant,
              actorUserId: currentActorId,
              actorDisplayName,
              meetingKey,
              fieldKey: group.field.key,
              confidentiality: confidentialityValue,
            });
            newlyStagedRefsRef.current.set(staged.content_id, staged);
            if (!seenContent.has(staged.content_id)) {
              seenContent.add(staged.content_id);
              dedupedRefs.push(staged);
            }
            remainingRaw.shift();
            targetPayload[group.field.key] = [...dedupedRefs, ...remainingRaw];
            stagedAny = true;
          }
        }
      } finally {
        if (stagedAny) {
          const updated = targetPayload as Record<string, EntryFormValue>;
          latestValuesRef.current = updated;
          setStepValues(updated);
          persistPendingDraftSnapshot(updated, stepIdx);
        }
      }
      return stagedAny;
    },
    [
      sanitizeHiddenTemplateFields,
      collectPendingVisibleTemplateFiles,
      hasAuthenticatedActor,
      currentUser?.name,
      currentUser?.email,
      currentActorId,
      currentTenant,
      persistPendingDraftSnapshot,
    ],
  );

  const handleSaveDraftClick = async () => {
    if (isPreview || !onSaveDraft || submitLock.current || saving || draftSaving || crossTabActiveSubmit) {
      return;
    }
    if (recoveryStorageError) {
      toast.error(recoveryStorageError);
      return;
    }
    if (!wizardDraftId && hasAuthenticatedActor && pendingMeetingIdRef.current) {
      try {
        const unresolved = findPendingSubmissionIntent(
          currentTenant,
          currentActorId,
          pendingMeetingIdRef.current,
        );
        if (
          unresolved &&
          (unresolved.status === "failed" ||
            unresolved.status === "submitting" ||
            unresolved.ambiguous === true)
        ) {
          toast.error(
            `Unresolved meeting submission (${unresolved.requestId}) is pending recovery. Retry scheduling before overwriting as a draft.`,
          );
          return;
        }
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : "Unable to verify durable submission recovery state.";
        setRecoveryStorageError(msg);
        toast.error(msg);
        return;
      }
    }
    submitLock.current = true;
    setDraftSaving(true);
    const merged: Record<string, unknown> = sanitizeHiddenTemplateFields({
      ...stepValues,
      ...latestValuesRef.current,
      _current_step: currentStep,
      _request_id: submitRequestIdRef.current,
      ...(!wizardDraftId && pendingMeetingIdRef.current
        ? { _pending_meeting_id: pendingMeetingIdRef.current }
        : {}),
    });
    const sanitizedState = sanitizeHiddenTemplateFields({
      ...stepValues,
      ...latestValuesRef.current,
    }) as Record<string, EntryFormValue>;
    latestValuesRef.current = sanitizedState;
    setStepValues(sanitizedState);
    persistPendingDraftSnapshot(sanitizedState, currentStep);
    const targetMeetingKey = (wizardDraftId || pendingMeetingIdRef.current || "").trim();
    let stagedAnyFiles = false;
    try {
      if (collectPendingVisibleTemplateFiles(merged).length > 0) {
        if (!targetMeetingKey) {
          throw new Error("A scoped meeting identifier is required before saving attachments.");
        }
        stagedAnyFiles = await stagePendingFilesInPayload(merged, targetMeetingKey, currentStep);
      }
      const savedId = await onSaveDraft(merged, wizardDraftId ?? undefined, templateContext);
      if (typeof savedId === "string" && savedId) {
        newlyStagedRefsRef.current.clear();
        clearStagedFileCheckpoints(currentTenant, currentActorId, targetMeetingKey || savedId);
        if (!wizardDraftId && hasAuthenticatedActor) {
          clearPendingNewMeetingIdentity(currentTenant, currentActorId, pendingTemplateScope);
          pendingMeetingIdRef.current = null;
        }
        setWizardDraftId(savedId);
        onClose();
      } else {
        if (stagedAnyFiles) setRecoveryGeneration((g) => g + 1);
        toast.error("The draft was not saved.");
      }
    } catch (error) {
      if (stagedAnyFiles) setRecoveryGeneration((g) => g + 1);
      toast.error(error instanceof Error ? error.message : "Unable to save draft.");
    } finally {
      submitLock.current = false;
      setDraftSaving(false);
    }
  };

  const handleSubmitForm = async (values: Record<string, EntryFormValue>) => {
    if (isPreview) {
      toast.success("Preview completed — no meeting records were saved or invitations sent.");
      onClose();
      return;
    }
    if (!onSubmitMeeting || submitLock.current || saving || draftSaving) return;
    if (recoveryStorageError) {
      toast.error(recoveryStorageError);
      return;
    }
    if (crossTabActiveSubmit) {
      toast.error("Another browser tab is currently submitting this meeting. Wait for it to complete.");
      return;
    }
    const merged: Record<string, unknown> = sanitizeHiddenTemplateFields({
      ...stepValues,
      ...latestValuesRef.current,
      ...values,
      _current_step: currentStep,
    });
    for (let i = 0; i < definition.steps.length; i += 1) {
      const stepErr = validateStepAt(i, merged as Record<string, EntryFormValue>);
      if (stepErr) {
        const preserved = merged as Record<string, EntryFormValue>;
        latestValuesRef.current = preserved;
        setStepValues(preserved);
        if (i !== currentStep) setCurrentStep(i);
        persistPendingDraftSnapshot(preserved, i);
        toast.error(stepErr);
        return;
      }
    }

    // Configured sign-off must use the saved draft and review workflow, not the
    // direct scheduling mutation. Keep the existing draft/recovery path.
    if (meetingApprovalSchedulingBlocker(merged)) {
      if (!onSaveDraft) {
        toast.error("Pre-schedule approval is required. Save the meeting as a draft before scheduling.");
        return;
      }
      const preserved = merged as Record<string, EntryFormValue>;
      latestValuesRef.current = preserved;
      setStepValues(preserved);
      persistPendingDraftSnapshot(preserved, currentStep);
      await handleSaveDraftClick();
      return;
    }

    const targetMeetingKey = (wizardDraftId || pendingMeetingIdRef.current || "").trim();
    if (hasAuthenticatedActor && targetMeetingKey) {
      try {
        const latestLease = getActiveSubmissionLease({
          tenantId: currentTenant,
          actorUserId: currentActorId,
          requestId: submitRequestIdRef.current,
          meetingId: targetMeetingKey,
        });
        if (latestLease) {
          setCrossTabActiveSubmit(true);
          toast.error("Another browser tab is currently submitting this meeting. Wait for it to finish.");
          return;
        }
        const latestIntent = getSubmissionIntent(currentTenant, currentActorId, targetMeetingKey);
        if (latestIntent?.status === "rejected" && latestIntent.ambiguous !== true) {
          // Definitive pre-commit rejection: rotate to a clean new requestId so user can resubmit edited values
          const freshReqId = crypto.randomUUID();
          submitRequestIdRef.current = freshReqId;
          if (!wizardDraftId) {
            updatePendingNewMeetingDraftState({
              tenantId: currentTenant,
              actorUserId: currentActorId,
              templateId: templateMeta?.templateId,
              templateRevision: templateMeta?.templateRevision,
              draftValues: sanitizeStorableFormValues(merged),
              currentStep,
              requestId: freshReqId,
            });
          }
        } else if (latestIntent) {
          submitRequestIdRef.current = latestIntent.requestId;
        }
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : "Unable to verify submission recovery state.";
        setRecoveryStorageError(msg);
        toast.error(msg);
        return;
      }
    }

    if (wizardDraftId) merged._draft_meeting_id = wizardDraftId;
    else if (pendingMeetingIdRef.current) merged._pending_meeting_id = pendingMeetingIdRef.current;
    merged._request_id = submitRequestIdRef.current;
    merged._current_step = currentStep;

    const preserved = merged as Record<string, EntryFormValue>;
    latestValuesRef.current = preserved;
    setStepValues(preserved);
    persistPendingDraftSnapshot(preserved, currentStep);

    // Engage synchronous double-click lock BEFORE any optional async file staging
    submitLock.current = true;
    setSaving(true);
    let stagedAnyFiles = false;
    try {
      if (collectPendingVisibleTemplateFiles(merged).length > 0) {
        if (!targetMeetingKey) {
          throw new Error("A scoped meeting identifier is required before saving attachments.");
        }
        stagedAnyFiles = await stagePendingFilesInPayload(merged, targetMeetingKey, currentStep);
      }
      const receipt = await onSubmitMeeting(merged, templateContext);
      if (receipt !== true) {
        throw new Error("The meeting was not confirmed by server readback. Review and retry scheduling.");
      }
      newlyStagedRefsRef.current.clear();
      clearStagedFileCheckpoints(currentTenant, currentActorId, targetMeetingKey);
      if (!wizardDraftId && hasAuthenticatedActor) {
        clearPendingNewMeetingIdentity(currentTenant, currentActorId, pendingTemplateScope);
        pendingMeetingIdRef.current = null;
      }
      submitRequestIdRef.current = crypto.randomUUID();
      setActiveIntentState(null);
      toast.success("Meeting scheduled.");
      onClose();
    } catch (error) {
      if (stagedAnyFiles) setRecoveryGeneration((g) => g + 1);
      toast.error(error instanceof Error ? error.message : "Unable to save meeting.");
    } finally {
      submitLock.current = false;
      setSaving(false);
      syncRecoveryState(targetMeetingKey);
    }
  };

  const modalTitle =
    title ??
    (isPreview
      ? `Preview: ${templateMeta?.templateTitle || "Meeting Template"}`
      : wizardDraftId
        ? `Continue Draft — ${templateMeta?.templateTitle || "Meeting"}`
        : `Create Meeting — ${templateMeta?.templateTitle || "Meeting"}`);

  const modalSubtitle =
    subtitle ??
    (isPreview
      ? `${templateMeta?.templateRevision ? `Template v${templateMeta.templateRevision} · ` : ""}${definition.steps.length} step${definition.steps.length === 1 ? "" : "s"} · ${previewStats.fieldCount} field${previewStats.fieldCount === 1 ? "" : "s"} · Read-only structure preview`
      : templateMeta?.templateRevision
        ? `Template v${templateMeta.templateRevision} · ${definition.steps.length} step${definition.steps.length === 1 ? "" : "s"}`
        : `${definition.steps.length} step${definition.steps.length === 1 ? "" : "s"}`);

  const isLockedUnresolved = Boolean(
    activeIntentState &&
      (activeIntentState.status === "failed" ||
        activeIntentState.status === "submitting" ||
        activeIntentState.ambiguous),
  );

  return (
    <AppModal
      open={open}
      title={modalTitle}
      subtitle={modalSubtitle}
      onClose={handleCancelClose}
      fullPage
      layer={isPreview ? "top" : "default"}
      steps={stepLabels}
      stepShortLabels={stepShortLabels}
      stepIcons={stepIcons}
      currentStep={currentStep}
      onStepClick={(idx) => {
        if (isPreview && previewLayoutMode === "all") {
          setPreviewLayoutMode("step");
        }
        goToStep(idx);
      }}
      footer={
        <>
          <SecondaryButton
            style={{ marginRight: "auto" }}
            type="button"
            disabled={saving || draftSaving}
            onClick={handleCancelClose}
          >
            {isPreview ? "Exit Preview" : "Cancel"}
          </SecondaryButton>
          {isPreview && previewLayoutMode === "all" ? (
            <>
              <SecondaryButton type="button" onClick={() => setPreviewLayoutMode("step")}>
                Step-by-Step View
              </SecondaryButton>
              <PrimaryButton
                type="button"
                onClick={() => {
                  toast.success("Preview completed — no meeting records were saved or invitations sent.");
                  onClose();
                }}
              >
                Finish Preview
              </PrimaryButton>
            </>
          ) : (
            <>
              {currentStep > 0 && (
                <SecondaryButton type="button" onClick={() => goToStep(currentStep - 1)}>
                  Back
                </SecondaryButton>
              )}
              {!isPreview && onSaveDraft && (
                <SecondaryButton
                  type="button"
                  disabled={saving || draftSaving || crossTabActiveSubmit}
                  onClick={() => void handleSaveDraftClick()}
                >
                  {draftSaving ? "Saving draft..." : "Save Draft"}
                </SecondaryButton>
              )}
              {isLastStep ? (
                <PrimaryButton
                  type="submit"
                  form="dynamic-meeting-wizard-form"
                  disabled={saving || draftSaving || crossTabActiveSubmit}
                >
                  {isPreview
                    ? "Finish Preview"
                    : saving
                      ? "Saving..."
                        : crossTabActiveSubmit
                          ? "Submitting in Another Tab..."
                          : requiresSignoffSubmit || Boolean(meetingApprovalSchedulingBlocker(stepValues))
                            ? "Save Draft for Approval"
                            : "Schedule Meeting"}
                </PrimaryButton>
              ) : (
                <PrimaryButton type="submit" form="dynamic-meeting-wizard-form">
                  Continue
                </PrimaryButton>
              )}
            </>
          )}
        </>
      }
    >
      {isPreview && (
        <div
          role="status"
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            marginBottom: 14,
            padding: "10px 14px",
            borderRadius: 10,
            background: "color-mix(in srgb, var(--primary) 8%, transparent)",
            border: "1px solid color-mix(in srgb, var(--primary) 25%, transparent)",
            fontSize: 12.5,
            color: "var(--foreground)",
          }}
        >
          <div style={{ display: "flex", alignItems: "flex-start", gap: 8, minWidth: 0, flex: "1 1 280px" }}>
            <Eye size={15} style={{ color: "var(--primary)", flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
            <div style={{ display: "grid", gap: 2 }}>
              <span>
                <strong>Preview Mode (Read-Only)</strong> — verify step flow and field layouts safely before publication. Inputs are read-only and no meetings, drafts, or invitations are saved.
              </span>
              {previewStats.readinessBlocker && (
                <span style={{ fontSize: 11.5, color: "#b45309", fontWeight: 500 }}>
                  Pre-publish check: {previewStats.readinessBlocker}
                </span>
              )}
            </div>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
            {previewStats.conditionalCount > 0 && (
              <label
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  fontSize: 12,
                  color: "var(--foreground)",
                  cursor: "pointer",
                }}
              >
                <input
                  type="checkbox"
                  checked={showConditionalInPreview}
                  onChange={(e) => setShowConditionalInPreview(e.target.checked)}
                />
                Show conditional fields ({previewStats.conditionalCount})
              </label>
            )}
            <div className="seg-radio" role="group" aria-label="Preview layout mode">
              <button
                type="button"
                className={`seg-radio__btn${previewLayoutMode === "step" ? " seg-radio__btn--active" : ""}`}
                aria-pressed={previewLayoutMode === "step"}
                onClick={() => setPreviewLayoutMode("step")}
              >
                Step-by-Step
              </button>
              <button
                type="button"
                className={`seg-radio__btn${previewLayoutMode === "all" ? " seg-radio__btn--active" : ""}`}
                aria-pressed={previewLayoutMode === "all"}
                onClick={() => setPreviewLayoutMode("all")}
              >
                All Steps Layout
              </button>
            </div>
          </div>
        </div>
      )}

      {!isPreview && crossTabActiveSubmit && (
        <div
          role="status"
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: 8,
            marginBottom: 14,
            padding: "10px 14px",
            borderRadius: 10,
            background: "color-mix(in srgb, var(--primary) 8%, transparent)",
            border: "1px solid color-mix(in srgb, var(--primary) 30%, transparent)",
            fontSize: 12.5,
            color: "var(--foreground)",
          }}
        >
          <RefreshCw size={15} style={{ color: "var(--primary)", flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
          <span>
            <strong>Submission in progress in another browser tab</strong> — actions are paused here until that tab finishes and confirms saved state.
          </span>
        </div>
      )}

      {!isPreview && activeIntentState?.status === "rejected" && !activeIntentState.ambiguous && (
        <div
          role="alert"
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: 8,
            marginBottom: 14,
            padding: "10px 14px",
            borderRadius: 10,
            background: "color-mix(in srgb, #f59e0b 12%, transparent)",
            border: "1px solid color-mix(in srgb, #f59e0b 35%, transparent)",
            fontSize: 12.5,
            color: "var(--foreground)",
          }}
        >
          <AlertTriangle size={15} style={{ color: "#d97706", flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
          <span>
            <strong>Submission rejected before save</strong>
            {activeIntentState.rejectionCode ? ` (${activeIntentState.rejectionCode})` : ""}:{" "}
            {activeIntentState.errorMessage || "Update your entries and resubmit."} Editing fields will start a clean new request.
          </span>
        </div>
      )}

      {!isPreview && !crossTabActiveSubmit && isLockedUnresolved && (
        <div
          role="alert"
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: 8,
            marginBottom: 14,
            padding: "10px 14px",
            borderRadius: 10,
            background: "color-mix(in srgb, #ef4444 10%, transparent)",
            border: "1px solid color-mix(in srgb, #ef4444 35%, transparent)",
            fontSize: 12.5,
            color: "var(--foreground)",
          }}
        >
          <AlertTriangle size={15} style={{ color: "#dc2626", flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
          <span>
            <strong>Unresolved submission pending recovery ({activeIntentState?.meetingId})</strong> —{" "}
            {activeIntentState?.errorMessage || "Previous submission status is uncertain."}{" "}
            Keep the restored values intact and click Schedule Meeting to safely verify or replay without creating duplicates.
          </span>
        </div>
      )}

      {definition.steps.length === 0 ? (
        <div style={{ padding: 24, textAlign: "center", color: "var(--muted-foreground)" }}>
          This template has no steps yet. Return to editing and add at least one step.
        </div>
      ) : isPreview && previewLayoutMode === "all" ? (
        <div
          aria-label="Template full structure preview"
          style={{ display: "grid", gap: 18 }}
        >
          {definition.steps.map((step, stepIdx) => {
            const StepIcon = resolveTemplateIcon(step.iconKey);
            const stepFieldTotal = collectStepFields(step).length;
            return (
              <section
                key={step.id}
                aria-label={`Preview Step ${stepIdx + 1}: ${step.title}`}
                style={{
                  border: "1px solid var(--border)",
                  borderRadius: 12,
                  background: "var(--surface)",
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    padding: "12px 16px",
                    borderBottom: "1px solid var(--border)",
                    background: "var(--background)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                    <span className="wiz-stepper__icon" aria-hidden="true">
                      <StepIcon size={14} strokeWidth={2} />
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 14, fontWeight: 600, color: "var(--foreground)" }}>
                        Step {stepIdx + 1} of {definition.steps.length}: {step.title}
                      </div>
                      <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>
                        {PHASE_LABELS[step.phase]} · {step.sections.length} section{step.sections.length === 1 ? "" : "s"} · {stepFieldTotal} field{stepFieldTotal === 1 ? "" : "s"}
                        {step.description ? ` · ${step.description}` : ""}
                      </div>
                    </div>
                  </div>
                  <SecondaryButton
                    type="button"
                    onClick={() => {
                      setCurrentStep(stepIdx);
                      setPreviewLayoutMode("step");
                    }}
                  >
                    Inspect Step {stepIdx + 1}
                  </SecondaryButton>
                </div>
                <div style={{ padding: 16 }}>
                  <EntryForm
                    key={`preview-all-${templateMeta?.templateId ?? "draft"}-${step.id}`}
                    formId={`preview-all-step-${stepIdx}`}
                    onClose={handleCancelClose}
                    closeOnSubmit={false}
                    readOnly
                    forceShowConditionalFields={showConditionalInPreview}
                    initialValues={stepValues}
                    fields={formFields}
                    sections={formSections}
                    visibleStep={stepIdx}
                    isFirstStep={stepIdx === 0}
                    isLastStep={stepIdx >= definition.steps.length - 1}
                    tenantId={currentTenant}
                    actorUserId={currentActorId || null}
                    customStepRenderer={renderCustomContentForStep(step)}
                  />
                </div>
              </section>
            );
          })}
        </div>
      ) : (
        <EntryForm
          key={`${templateMeta?.templateId ?? "preview"}-${templateMeta?.templateRevision ?? 0}-${wizardDraftId ?? "new"}-${currentActorId || "no-actor"}-${currentTenant ?? "global"}-${recoveryGeneration}`}
          formId="dynamic-meeting-wizard-form"
          onClose={handleCancelClose}
          closeOnSubmit={false}
          readOnly={isPreview}
          onReadOnlyContinue={isPreview ? () => {
            if (isLastStep) {
              toast.success("Preview completed — no meeting records were saved or invitations sent.");
              onClose();
            } else {
              goToStep(currentStep + 1);
            }
          } : undefined}
          forceShowConditionalFields={isPreview && showConditionalInPreview}
          initialValues={stepValues}
          fields={formFields}
          sections={formSections}
          visibleStep={currentStep}
          isFirstStep={currentStep === 0}
          isLastStep={isLastStep}
          tenantId={currentTenant}
          actorUserId={currentActorId || null}
          onRemoveStagedFile={isPreview ? undefined : (removedRef) => {
            newlyStagedRefsRef.current.delete(removedRef.content_id);
          }}
          onValuesSync={(vals) => {
            if (isPreview) return;
            latestValuesRef.current = vals;
            const signoffActive = Boolean(meetingApprovalSchedulingBlocker(vals));
            setRequiresSignoffSubmit((prev) => (prev === signoffActive ? prev : signoffActive));
            persistPendingDraftSnapshot(vals, currentStep);
          }}
          onNext={isPreview ? undefined : (vals) => {
            const merged = isPreview
              ? stepValues
              : { ...stepValues, ...latestValuesRef.current, ...vals };
            if (!isPreview) {
              latestValuesRef.current = merged;
              const stepErr = validateStepAt(currentStep, merged);
              if (stepErr) {
                persistPendingDraftSnapshot(merged, currentStep);
                toast.error(stepErr);
                return;
              }
            }
            const nextStep = Math.min(currentStep + 1, definition.steps.length - 1);
            if (!isPreview) {
              setStepValues(merged);
              persistPendingDraftSnapshot(merged, nextStep);
            }
            setCurrentStep(nextStep);
          }}
          onBack={() => goToStep(currentStep - 1)}
          onSubmit={isPreview ? undefined : handleSubmitForm}
          customStepRenderer={renderStepCustomContent()}
        />
      )}
    </AppModal>
  );
}
