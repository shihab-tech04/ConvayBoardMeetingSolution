import React from "react";
import { convayAuth } from "../../services/supabase/convayAuth";
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { GenPage } from "../../components/pages/GeneratedTablePage";
import type { PageCfg, TableRow, StatusTabDef } from "../modulePageUtils";
import { fc, BADGE } from "../modulePageUtils";
import { ScopedMeetingStatusBadge } from "../../components/badges/ScopedMeetingStatusBadge";
import { bindEntityWorkspace, entityWorkspace } from "../../hooks/entityRecordScope";
import { meetingRegisterWorkspaceRows } from "./meetingRegisterWorkspaceRows";
import { buildMeetingRegisterFilters, meetingRegisterSourceState } from "./meetingRegisterReadiness";
import { reconcileSavedDraftChildren } from "./meetingDraftRetainedChildren";
import { loadScopedMeetingAgendaCatalog, mergeScopedMeetingAgendas } from "./meetingScopedAgendaCatalog";
import { meetingGovernanceReference, normalizeMeetingIdentity, validateMeetingIdentity } from "./meetingIdentity";
import { normalizeMeetingSchedule, validateMeetingSchedule } from "./meetingSchedule";
import { meetingAccessBlockers, meetingUpdateAccessBlockers, meetingWizardAccess } from "./meetingAccess";
import { parseOptionalMeetingAgendas, validateOptionalMeetingAgendas } from "./meetingAgendaSelection";
import {
  selectBindableApprovedAgendaVersion,
} from "../../components/agenda/studio/agendaLifecycleIntegration";
import {
  createAgendaStudioRpcClient,
} from "../../components/agenda/studio/agendaStudioApi";
import { isStudioManagedAgendaTree } from "../../components/agenda/studio/agendaValidationAndReadiness";
import { resolveMeetingDraftTarget } from "./meetingDraftTarget";
import { exactStudioSchedulePins, finalizeStudioSchedule, studioScheduleScope } from "./meetingStudioSchedule";
import { readDurableActionIntent } from "../../services/meetings/durableActionRecovery";
import { readMeetingDraftSnapshot, restoreMeetingDraftRow, assertResumedDraftRevision, assertDraftRelationshipReadback } from "./meetingDraftResume";
import { matchesFrozenTemplateReadback } from "./meetingTemplateReadback";
import { SavedMeetingTemplatePanel } from "../meetings/templateEngine/SavedMeetingTemplatePanel";
import { buildPhaseLinkedOptions } from "../meetings/templateEngine/phaseAnswerFields";
import { preTemplateActions, postTemplateAction } from "../meetings/templateEngine/savedTemplateActions";
import { Button } from "../../components/buttons/Button";
import { hasSavedTemplateMetadata, mayViewSavedTemplate } from "../meetings/templateEngine/savedMeetingTemplate";
import { normalizeDraftRelationships } from "./draftRelationshipPayload";
import { buildMeetingDocumentPlan } from "./meetingDocumentPlan";
import { readDraftWizardStep } from "../../components/forms/draftWizardStep";
import { readAccessSnapshot, hasAccess, useAccessSnapshot } from "../../services/supabase/convayAccess";
import { QUICK_MEETINGS_RELEASED } from "../../services/liveMeetingReleaseGate";
import { useQuickMeetingCopy } from "../meetings/quickMeetingCopy";
import { canShowQuickMeetingLaunch } from "../meetings/quickMeetingAccess";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { deleteDraftMeeting, loadDraftDeletionSnapshot } from "./meetingDraftDeletion";
import {
  clearPendingNewMeetingIdentity,
  ensurePendingNewMeetingIdentity,
  extractRestorableFormValues,
  getSubmissionIntent,
  listAllPendingNewMeetingIdentitiesForActor,
  prepareSubmissionIntent,
  executeDurableMeetingSubmission,
  subscribeSubmissionRecoveryChanges,
  type DeterministicChildIds,
  type PendingNewMeetingIdentity,
} from "../../services/meetings/submissionIntentRecovery";
import { assembleBoardPackDraft } from "../agenda-documents/boardPackDraftPersistence";
import { DRAFT_DELETION_UNAVAILABLE_REASON, guardMeetingDrawerAction } from "./meetingDeletionReleaseGate";
import { meetingLeadershipLabel, meetingLeadershipPayload, resolveMeetingLeadership } from "./meetingLeadership";
import { validateLeadershipRoster } from "./leadershipRoster";
import { attendanceRequirementLabel, readAttendanceRequirement, hasInvalidAttendanceRequirement, type AttendanceRequirement } from "./attendanceRequirement";
import { meetingContextPayload, mergeMeetingUpdateValues } from "./meetingContext";
import { MEETING_DRAWER_COLS } from "../boardMeetingDrawerSchemas";
import { ROW_VIEW } from "../../data/modulePageConfigs";
import { useResolvedActions } from "../../actions/useResolvedActions";
import type { ActionTone } from "../../actions/types";
import { buildPageKpis } from "../../utils/buildPageKpis";
import {
  useMeetingRegistry, useParticipantRegistry, useAgendaRegistry,
  useRSVPRegistry, useDocumentRegistry, useBoardPackRegistry,
  useGovernanceRegistry, useParticipantGroupRegistry,
  useMeetingAgendaLinkRegistry, useQuorumRuleRegistry,
  useMeetingParticipantLinkRegistry,
  useOrgUnitRegistry, useAgendaDocumentLinkRegistry,
  useMeetingDocumentLinkRegistry, useDocumentVersionRegistry,
  useAvailabilityPollRegistry,
  generateId,
  TIME_ZONES,
  MEETING_MODES,
  MEETING_TYPES,
  CONFIDENTIALITY_LEVELS,
} from "../../data/boardMeetingData";
import { useGovernanceMembershipRegistry } from "../../data/governanceMemberships";
import { useBmsUserRegistry } from "../../data/bmsUsers";
import { MEETING_FORM_FIELDS, MEETING_FORM_STEPS, MEETING_FORM_STEP_ICONS, MEETING_FORM_SHORT_STEPS, MEETING_FORM_SECTIONS } from "../boardMeetingFormFields";
import { MeetingReviewPanel } from "../../components/forms/MeetingReviewPanel";
import { ParticipantSelectorStep } from "../../components/forms/ParticipantSelectorStep";
import type { DraftParticipantLink } from "../../components/forms/ParticipantSelectorStep";
import { AgendaDocumentStep } from "../../components/forms/AgendaDocumentStep";
import { QuorumAndAccessPanel } from "../../components/forms/QuorumAndAccessPanel";
import type { EntryFormValue } from "../../components/forms/EntryForm";
import { buildInitialValuesFromRow } from "../../components/forms/formInitialValues";
import { liveMeetingInvitation, liveMeetingUrl } from "../../utils/liveMeetingLink";
import { DocumentComposerModal } from "../../components/documents/DocumentComposerModal";
import { AgendaFormModal } from "../../components/agenda/AgendaFormModal";
import { SConfirmModal } from "../../components/modals/SConfirmModal";
import { AppModal } from "../../components/modals/AppModal";
import { PrimaryButton } from "../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../components/buttons/SecondaryButton";
import { Field, Input, Select, Textarea } from "../meetings/modals/modalShared";
import { createNextMeeting, readNextMeetingSource } from "./meetingNextCreation";
import { boardPackLifecycleService } from "../../services/meetings/boardPackLifecycleService";
import { ScopedMeetingWorkflowStatusPanel } from "./ScopedMeetingWorkflowStatusPanel";
import { patchFormOptions } from "../../utils/patchFormOptions";
import { MeetingContextualModals } from "../meetings/MeetingContextualModals";
import { calculateMeetingQuorum, quorumStatusLabel } from "../../utils/quorumCalculation";
import { toast } from "sonner";
import { Video, Copy, ExternalLink, RefreshCw, AlertTriangle, CalendarPlus } from "lucide-react";
import { activeMeetingGovernanceOptions, meetingGovernanceSetupState } from "./meetingCreatePrerequisites";
import { SelectMeetingTemplateModal, type SelectedMeetingTemplate } from "./SelectMeetingTemplateModal";
import { DynamicMeetingWizard } from "./DynamicMeetingWizard";
import { readManagedTemplate } from "../../services/saas/meetingTemplateControl";
import { buildClassicBoardMeetingDefinition } from "../meetings/templateEngine/meetingStepCatalog";
import { collectStepFields, hydrateFromSqlDefinition, validateBuilderDefinition, type TemplateBuilderDefinition } from "../meetings/templateEngine/templateSchema";
import { filterVisibleCustomAnswers, resolveVisibleTemplateFieldKeys, validateCustomFieldValue, validateTemplateWorkflowDependencies } from "../meetings/templateEngine/templateDependencies";
import {
  assertMeetingApprovalConfiguration,
  meetingApprovalSchedulingBlocker,
  readMeetingApprovalRecord,
} from "./meetingApprovalPrerequisite";

// ─── Parse repeatable-group flat values (e.g. participants__0__user) ──────────
function parseRepeatableGroup(
  values: Record<string, unknown>,
  groupKey: string,
  subKeys: string[],
): Record<string, string>[] {
  const rows: Record<string, string>[] = [];
  let i = 0;
  while (true) {
    const row: Record<string, string> = {};
    let hasAny = false;
    for (const sub of subKeys) {
      const val = values[`${groupKey}__${i}__${sub}`];
      if (val !== undefined && val !== "") hasAny = true;
      row[sub] = String(val ?? "");
    }
    if (!hasAny) break;
    rows.push(row);
    i++;
  }
  return rows;
}

const PLANNING_METADATA_KEYS = [
  "allow_proxy_attendance",
  "proxy_cutoff_hours",
  "doc_distribution_lead_days",
  "doc_require_confidential_watermark",
  "doc_access_note",
  "pack_include_notice",
  "pack_include_previous_minutes",
  "pack_include_matters",
  "pack_ack_required",
  "pack_ack_deadline",
  "pack_change_summary",
  "create_board_pack_draft",
  "board_pack_title",
  "default_voting_method",
  "default_approval_threshold",
  "allow_abstentions",
  "casting_vote_chair",
  "require_pre_schedule_signoff",
  "approver_guidance",
  "approval_submission_note",
  "availability_poll_title",
  "availability_deadline",
  "candidate_slot_1",
  "candidate_slot_2",
  "candidate_slot_3",
  "create_availability_poll_on_save",
  "previous_meeting_id",
  "previous_minutes_reviewed",
  "carry_forward_action_ids_json",
  "carry_forward_action_notes",
  "approval_priority",
  "approval_due_date",
  "approval_escalation_note",
  "invitation_channel",
  "invitation_subject_prefix",
  "include_ics_notice_note",
  "rsvp_cutoff_hours",
  "rsvp_allow_tentative",
  "rsvp_require_decline_reason",
  "confirm_roster_quorum_lock",
  "confirm_proxy_cutover_hours",
  "roster_confirmation_note",
  "publish_pack_access_policy",
  "publish_pack_notify_recipients",
  "publish_pack_distribution_note",
  "ack_mandatory_before_join",
  "ack_reminder_cadence",
  "ack_confidentiality_attestation",
  "reminder_enabled",
  "reminder_hours_before",
  "reminder_channels",
  "escalate_unanswered_rsvp",
  "escalate_overdue_ack",
  "readiness_min_quorum_check",
  "readiness_require_pack_published",
  "readiness_override_note",
  "confirmed_roster_at",
  "confirmed_roster_by",
  "draft_total_steps",
  // Batch B (MT-26..33) During-Meeting policy metadata
  "early_join_minutes",
  "auto_start_recording",
  "auto_enable_transcription",
  "call_to_order_note",
  "attendance_capture_mode",
  "late_arrival_threshold_mins",
  "allow_proxy_checkin",
  "require_attendance_signoff",
  "quorum_recheck_mode",
  "lost_quorum_protocol",
  "quorum_attestation_note",
  "require_opening_coi_check",
  "auto_recuse_conflicted_voters",
  "coi_disclosure_prompt",
  "enforce_agenda_timeboxes",
  "default_speaker_limit_mins",
  "unreached_items_policy",
  "discussion_notes_guidance",
  "require_motion_seconder",
  "ballot_visibility_mode",
  "resolution_code_prefix",
  "voting_chair_note",
  "action_default_due_days",
  "action_require_owner",
  "action_auto_link_agenda",
  "action_assignment_note",
  "require_adjournment_confirmation",
  "seal_attendance_on_end",
  "auto_initiate_minutes_draft",
  "adjournment_closing_note",
  // Batch C (MT-34..40) Post-Meeting policy metadata
  "minutes_default_template",
  "minutes_draft_due_days",
  "minutes_include_attendance_appendix",
  "minutes_include_voting_record",
  "minutes_include_coi_appendix",
  "minutes_review_sequence",
  "minutes_review_window_days",
  "minutes_require_revision_comment",
  "minutes_review_note",
  "minutes_signoff_authority",
  "minutes_lock_after_approval",
  "minutes_attestation_statement",
  "minutes_distribution_scope",
  "minutes_notify_on_publish",
  "minutes_publish_note",
  "followup_checkin_cadence",
  "followup_overdue_escalation_days",
  "followup_carry_forward_open",
  "followup_escalation_note",
  "feedback_enabled",
  "feedback_anonymous",
  "feedback_window_days",
  "feedback_prompt_question",
  "archive_retention_years",
  "archive_seal_package",
  "archive_require_approved_minutes",
  "archive_legal_hold_note",
] as const;

function extractPlanningMetadataFields(
  values: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of PLANNING_METADATA_KEYS) {
    if (values[key] !== undefined && values[key] !== null) {
      out[key] = values[key];
    }
  }
  return out;
}

export function OnlineReturnRegisterPage() {
  const quickMeetingText = useQuickMeetingCopy();
  const navigate = useNavigate();
  const currentUser = useCurrentUser();
  const templateAccess = useAccessSnapshot();
  const [searchParams, setSearchParams] = useSearchParams();
  const autoOpenCreate =
    searchParams.get("create") === "1" || searchParams.get("resumeTemplateSelect") === "1";

  const [templateSelectOpen, setTemplateSelectOpen] = useState(false);
  const autoOpenedSelectRef = useRef(false);
  const [dynamicWizardState, setDynamicWizardState] = useState<{
    open: boolean;
    definition: TemplateBuilderDefinition;
    templateMeta: {
      templateId?: string;
      templateKey?: string;
      templateTitle: string;
      templateRevision?: number;
      tenantId?: string | null;
    };
    initialValues?: Record<string, EntryFormValue>;
    initialStep?: number;
    draftId?: string | null;
  } | null>(null);

  const [pendingRecoveries, setPendingRecoveries] = useState<PendingNewMeetingIdentity[]>([]);
  const [resumingPendingKey, setResumingPendingKey] = useState<string | null>(null);
  const currentActorId = typeof currentUser?.id === "string" ? currentUser.id.trim() : "";

  const refreshPendingRecoveries = useCallback(() => {
    if (!currentActorId || currentActorId === "current_user" || currentActorId === "anonymous") {
      setPendingRecoveries([]);
      return;
    }
    try {
      setPendingRecoveries(listAllPendingNewMeetingIdentitiesForActor(currentActorId));
    } catch {
      setPendingRecoveries([]);
    }
  }, [currentActorId]);

  useEffect(() => {
    refreshPendingRecoveries();
    return subscribeSubmissionRecoveryChanges(refreshPendingRecoveries);
  }, [refreshPendingRecoveries]);

  useEffect(() => {
    if (autoOpenCreate && !autoOpenedSelectRef.current) {
      autoOpenedSelectRef.current = true;
      setTemplateSelectOpen(true);
      const next = new URLSearchParams(searchParams);
      next.delete("create");
      next.delete("resumeTemplateSelect");
      setSearchParams(next, { replace: true });
    }
  }, [autoOpenCreate, searchParams, setSearchParams]);

  // ── Registries ──────────────────────────────────────────────────────────────
  const registry             = useMeetingRegistry();
  const participantRegistry  = useParticipantRegistry();
  const agendaRegistry       = useAgendaRegistry();
  const agendaTenant = dynamicWizardState?.templateMeta.tenantId ?? null;
  const [catalogReload, setCatalogReload] = useState(0);
  const [scopedCatalog, setScopedCatalog] = useState<{
    tenant: string; actor: string; access: typeof templateAccess;
    state: "loading" | "ready" | "error"; rows: typeof agendaRegistry.items;
  } | null>(null);
  const initialPinJson = dynamicWizardState?.initialValues?.selected_agenda_ids_json;
  useEffect(() => {
    if (!agendaTenant || !currentActorId || !templateAccess.loaded || templateAccess.error) return;
    const controller = new AbortController();
    const accessAtStart = readAccessSnapshot();
    const scope = {tenant:agendaTenant, actor:currentActorId, access:accessAtStart};
    setScopedCatalog({...scope,state:"loading",rows:[]});
    void loadScopedMeetingAgendaCatalog(currentActorId, agendaTenant, parseOptionalMeetingAgendas(initialPinJson) ?? [], controller.signal)
      .then(rows=>{
        if(!controller.signal.aborted && readAccessSnapshot()===accessAtStart)
          setScopedCatalog({...scope,state:"ready",rows});
      })
      .catch(()=>{
        if(!controller.signal.aborted && readAccessSnapshot()===accessAtStart)
          setScopedCatalog({...scope,state:"error",rows:[]});
      });
    return ()=>controller.abort();
  }, [agendaTenant,currentActorId,templateAccess,initialPinJson,catalogReload]);
  const currentCatalog = scopedCatalog && scopedCatalog.tenant===agendaTenant && scopedCatalog.actor===currentActorId &&
    scopedCatalog.access===templateAccess ? scopedCatalog : null;
  const scopedAgendaCatalogLoading=Boolean(agendaTenant && (!currentCatalog || currentCatalog.state==="loading"));
  const scopedAgendaCatalogError=Boolean(agendaTenant && (templateAccess.error || currentCatalog?.state==="error"));
  const wizardAgendas = useMemo(()=>mergeScopedMeetingAgendas(agendaRegistry.items,
    currentCatalog?.state==="ready" ? currentCatalog.rows : []),[agendaRegistry.items,currentCatalog]);
  const rsvpRegistry         = useRSVPRegistry();
  const documentRegistry     = useDocumentRegistry();
  const boardPackRegistry    = useBoardPackRegistry();
  const govRegistry          = useGovernanceRegistry();
  const partGroupRegistry    = useParticipantGroupRegistry();
  const agendaLinkRegistry   = useMeetingAgendaLinkRegistry();
  const quorumRuleRegistry   = useQuorumRuleRegistry();
  const bmsUserRegistry      = useBmsUserRegistry();
  const govMembershipRegistry   = useGovernanceMembershipRegistry();
  const participantLinkRegistry = useMeetingParticipantLinkRegistry();
  const orgUnitRegistry         = useOrgUnitRegistry();
  const agendaDocLinkRegistry   = useAgendaDocumentLinkRegistry();
  const meetingDocLinkRegistry  = useMeetingDocumentLinkRegistry();
  const documentVersionRegistry = useDocumentVersionRegistry();
  const availabilityPollRegistry = useAvailabilityPollRegistry();

  // Any required registry error must not be misrepresented as an empty register.
  const meetingSources = [
    registry, participantRegistry, agendaRegistry, rsvpRegistry,
    documentRegistry, boardPackRegistry, govRegistry, partGroupRegistry,
    agendaLinkRegistry, quorumRuleRegistry, bmsUserRegistry, govMembershipRegistry,
    participantLinkRegistry, orgUnitRegistry, agendaDocLinkRegistry, meetingDocLinkRegistry,
  ];
  const { dataLoading, dataError } = meetingRegisterSourceState(meetingSources);
  const retryMeetingSources = () => Promise.allSettled(
    meetingSources.map(source => source.refresh ? source.refresh() : Promise.resolve()),
  ).then(() => undefined);

  // ── Location & Access: inject Convay card inside the s3-mode section ─────────
  const meetingSections = useMemo(() => MEETING_FORM_SECTIONS.map(sec => {
    if (sec.id === "s0-identity") return {
      ...sec,
      extraContent: (values: Record<string, unknown>) => {
        const activeOptions = activeMeetingGovernanceOptions(govRegistry.items);
        const state = meetingGovernanceSetupState(Boolean(govRegistry.loading), govRegistry.error, activeOptions);
        const selectedBody = String(values.committee ?? "");
        const staleChoice = state === "ready" && !!selectedBody && !activeOptions.some(option => option.value === selectedBody);
        if (state === "ready" && !staleChoice) return null;
        return (
          <div role={state === "missing" || state === "error" || staleChoice ? "alert" : "status"}
               className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm text-[var(--foreground)]">
            <div className="flex items-start gap-2">
              <AlertTriangle size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--primary)]" />
              <div className="min-w-0 space-y-2">
                <p className="font-semibold">
                  {state === "loading" ? "Loading governance bodies…"
                    : state === "error" ? "Could not load governance bodies"
                    : staleChoice ? "Previously selected governance body is no longer active"
                    : "No active Board / Committee is configured"}
                </p>
                {state !== "loading" && <>
                  <p className="text-xs text-[var(--muted-foreground)]">
                    {state === "error" ? "Refresh the authenticated governance registry before continuing."
                      : staleChoice ? "Choose an active Board / Committee before scheduling. You can save the meeting as a draft meanwhile."
                      : "A real, active governance body is required. An authorized administrator can add one in Governance Bodies. Keep this meeting form open, then refresh the list."}
                  </p>
                  <div className="flex flex-wrap items-center gap-3">
                    <a href={`${import.meta.env.BASE_URL}governance-org/governance-bodies`}
                       target="_blank" rel="noopener noreferrer"
                       className="inline-flex items-center gap-1 font-semibold text-[var(--primary)] underline underline-offset-2">
                      Open Governance Bodies <ExternalLink size={13} aria-hidden="true" />
                    </a>
                    <button type="button"
                      onClick={() => { void Promise.resolve(govRegistry.refresh?.()).catch(() => toast.error("Could not refresh governance bodies. Try again.")); }}
                      className="inline-flex items-center gap-1 font-semibold text-[var(--primary)] underline underline-offset-2">
                      <RefreshCw size={13} aria-hidden="true" /> Refresh Board / Committee list
                    </button>
                  </div>
                </>}
              </div>
            </div>
          </div>
        );
      },
    };
    if (sec.id !== "s3-mode") return sec;
    return {
      ...sec,
      extraContent: (values: Record<string, unknown>) => {
        const mode = String(values.mode ?? "Physical");
        if (mode !== "Virtual" && mode !== "Hybrid") return null;
        const savedId = String(values._draft_meeting_id ?? values.meeting_id ?? "").trim();
        const liveUrl = savedId ? liveMeetingUrl(savedId) : null;
        const invite = savedId ? liveMeetingInvitation(savedId) : null;
        const copy = async () => {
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
              <p className="text-xs font-semibold text-[var(--foreground)]">LiveKit Meeting</p>
              <p className="ml-auto text-xs px-2 py-0.5 rounded-full bg-[var(--primary)]/10 text-[var(--primary)] font-semibold">Authenticated access</p>
            </div>
            <div className="p-4 space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg bg-[var(--background)] border border-[var(--border)] px-3 py-2">
                  <p className="text-xs font-medium text-[var(--muted-foreground)] mb-0.5">Meeting ID</p>
                  <p className="text-sm font-bold text-[var(--foreground)] break-all">{savedId || "Assigned after Save"}</p>
                </div>
                <div className="rounded-lg bg-[var(--background)] border border-[var(--border)] px-3 py-2">
                  <p className="text-xs font-medium text-[var(--muted-foreground)] mb-0.5">Video Provider</p>
                  <p className="text-sm font-bold text-[var(--foreground)]">LiveKit</p>
                </div>
              </div>
              <div className="rounded-lg bg-[var(--background)] border border-[var(--border)] px-3 py-2">
                <p className="text-xs font-medium text-[var(--muted-foreground)] mb-1">Secure Meeting Link</p>
                {liveUrl
                  ? <a href={liveUrl} target="_blank" rel="noopener noreferrer"
                       className="text-xs text-[var(--primary)] hover:underline break-all font-medium">{liveUrl}</a>
                  : <p className="text-xs text-[var(--muted-foreground)]">
                      The real meeting link will be assigned when the meeting is saved. No password or external room is generated.
                    </p>}
              </div>
              <button type="button" disabled={!invite} onClick={() => { void copy(); }}
                title={invite ? "Copy the saved meeting link" : "Save the meeting to get its secure LiveKit link"}
                className="w-full flex items-center justify-center gap-1.5 py-2 text-xs font-semibold rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--foreground)] hover:bg-[var(--surface-raised)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors">
                <Copy size={11} strokeWidth={2} /> Copy Invitation
              </button>
              <p className="text-[10px] text-[var(--muted-foreground)] italic">
                Powered by LiveKit · Authentication, invitations, publishing and host permissions are enforced when entering.
              </p>
            </div>
          </div>
        );
      },
    };
  }), [govRegistry.items, govRegistry.loading, govRegistry.error]);

  // ── Resolved meeting actions (status-aware, permission-aware) ───────────────
  const { resolve: resolveMeetingActions } = useResolvedActions("meeting");

  const [draftDeletion, setDraftDeletion] = useState<{
    recordId: string; title: string; requestId: string; expectedRevision: number;
  } | null>(null);
  const [draftDeletionError, setDraftDeletionError] = useState("");
  const draftDeletionInFlight = useRef(false);

  const confirmDraftDeletion = useCallback(async () => {
    if (!draftDeletion || draftDeletionInFlight.current) return;
    draftDeletionInFlight.current = true;
    setDraftDeletionError("");
    try {
      await deleteDraftMeeting(
        draftDeletion.recordId,
        draftDeletion.requestId,
        draftDeletion.expectedRevision,
      );
      setDraftDeletion(null);
      toast.success("Draft meeting deleted.");
      try {
        await registry.refresh?.();
      } catch {
        toast.warning("Deletion was confirmed, but the list did not refresh. Reload to see the saved state.");
      }
    } catch (error) {
      setDraftDeletionError(error instanceof Error ? error.message : "Draft deletion failed. Retry or cancel.");
    } finally {
      draftDeletionInFlight.current = false;
    }
  }, [draftDeletion, registry]);

  const toneToColor: Record<ActionTone, string> = {
    primary: "var(--color-primary)",
    success: "#22c55e",
    warning: "#f59e0b",
    danger:  "#ef4444",
    neutral: "var(--color-text-secondary)",
  };

  // ── DocumentComposerModal state (lifted so it can open above the wizard modal) ─
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerCallback, setComposerCallback] = useState<((docId: string) => void) | null>(null);

  // ── AgendaFormModal state (lifted so it can open above the wizard modal) ─────
  const [agendaComposerOpen, setAgendaComposerOpen] = useState(false);
  const [agendaComposerCallback, setAgendaComposerCallback] = useState<((result: { agendaId: string; status: string }) => void) | null>(null);

  const openAgendaComposer = useCallback((cb: (result: { agendaId: string; status: string }) => void) => {
    setAgendaComposerCallback(() => cb);
    setAgendaComposerOpen(true);
  }, []);

  const closeAgendaComposer = useCallback((result?: { agendaId: string; status: string }) => {
    if (result && agendaComposerCallback) agendaComposerCallback(result);
    setAgendaComposerOpen(false);
    setAgendaComposerCallback(null);
  }, [agendaComposerCallback]);

  const openDocumentComposer = useCallback((cb: (docId: string) => void) => {
    setComposerCallback(() => cb);
    setComposerOpen(true);
  }, []);

  const closeComposer = useCallback((docId?: string) => {
    if (docId && composerCallback) composerCallback(docId);
    setComposerOpen(false);
    setComposerCallback(null);
  }, [composerCallback]);

  // ── Contextual modal state ──────────────────────────────────────────────────
  const [ctxMeeting, setCtxMeeting]   = useState<TableRow | null>(null);
  const [ctxAction,  setCtxAction]    = useState<string | null>(null);
  const [lifecycleConfirmation, setLifecycleConfirmation] = useState<{
    action: "schedule_meeting" | "publish_meeting";
    recordId: string;
  } | null>(null);
  const [nextMeetingModal, setNextMeetingModal] = useState<
    | {
        kind: "form";
        sourceMeetingId: string;
        sourceTenantId: string | null;
        sourceRevision: number;
        requestId: string;
        meeting_title: string;
        committee: string;
        meeting_type: string;
        meeting_date: string;
        start_time: string;
        end_time: string;
        time_zone: string;
        mode: string;
        language: string;
        confidentiality: string;
        purpose: string;
        submitting: boolean;
        error: string;
      }
    | null
  >(null);
  const lifecycleTransitionsInFlight = useRef(new Set<string>());
  const meetingCreateInFlight = useRef(false);

  const confirmLifecycleTransition = useCallback(async () => {
    const pending = lifecycleConfirmation;
    if (!pending || lifecycleTransitionsInFlight.current.has(pending.recordId)) return;
    lifecycleTransitionsInFlight.current.add(pending.recordId);
    try {
      if (pending.action === "schedule_meeting") {
        await convayAuth.scheduleMeeting(pending.recordId);
      } else {
        await convayAuth.publishMeeting(pending.recordId);
      }
      try {
        await registry.refresh?.();
      } catch {
        toast.warning("The change was saved, but the meeting register could not refresh. Reload the page to see the latest status.");
        setLifecycleConfirmation(null);
        return;
      }
      toast.success(pending.action === "schedule_meeting" ? "Meeting scheduled." : "Meeting published.");
      setLifecycleConfirmation(null);
    } catch (error) {
      const message = error instanceof Error ? error.message : "The meeting status could not be changed.";
      toast.error(message);
    } finally {
      lifecycleTransitionsInFlight.current.delete(pending.recordId);
    }
  }, [lifecycleConfirmation, registry]);

  const handleCustomAction = useCallback(async (actionId: string, row: TableRow) => {
    const mid = (row.meeting_id ?? row.id) as string;

    if (actionId === "schedule_meeting" || actionId === "publish_meeting") {
      const recordId = row.id ?? row.meeting_id;
      if (typeof recordId !== "string" || !recordId.trim()) {
        toast.error("A meeting ID is required.");
        return;
      }
      setLifecycleConfirmation({ action: actionId, recordId: recordId.trim() });
      return;
    }

    // ── Live-meeting navigation ───────────────────────────────────────────
    if (actionId === "start" || actionId === "start_meeting") {
      navigate(`/meetings/${mid}/live?entry=start_meeting`);
      return;
    }
    if (actionId === "join" || actionId === "join_live" || actionId === "join_meeting") {
      navigate(`/meetings/${mid}/live?entry=join_meeting`);
      return;
    }
    if (actionId === "rejoin") {
      navigate(`/meetings/${mid}/live?entry=join_meeting`);
      return;
    }
    if (actionId === "continue_meeting" || actionId === "resume_meeting" ||
        actionId === "resume_break" || actionId === "resume_adjourned") {
      navigate(`/meetings/${mid}/live?entry=resume_meeting`);
      return;
    }

    // ── Record / archive viewing ──────────────────────────────────────────
    if (actionId === "view_record") {
      navigate(`/meetings/${mid}/record`);
      return;
    }

    // ── Status transitions (persist via registry) ─────────────────────────
    if (actionId === "submit_for_approval") {
      const access = readAccessSnapshot();
      const recordId = String(row.id ?? "").trim();
      if (!access.loaded || !hasAccess("mtg_update", access) || !recordId) {
        toast.error("Meeting submission requires a verified session and meeting update permission.");
        return;
      }
      if (lifecycleTransitionsInFlight.current.has(recordId)) return;
      lifecycleTransitionsInFlight.current.add(recordId);
      try {
        const request = async (path: string, init?: RequestInit) => {
          if (readAccessSnapshot() !== access) throw new Error("Access changed. Refresh the meeting register.");
          const response = await convayAuth.authenticatedRequest(path, init);
          if (readAccessSnapshot() !== access) throw new Error("Access changed. Refresh the meeting register.");
          return response;
        };
        const expectedTenant = entityWorkspace(row);
        if (expectedTenant === undefined) throw new Error("Meeting workspace is unavailable. Refresh the meeting register.");
        const current = await readMeetingApprovalRecord(request, recordId, expectedTenant);
        const currentApprovalStatus = String(current.payload.approval_status ?? "").trim();
        if (
          (currentApprovalStatus !== "Draft" && currentApprovalStatus !== "Revision Requested") ||
          !resolveMeetingActions(current.payload)
            .some((action) => action.id === "submit_for_approval" && action.visible && action.enabled)
        ) {
          throw new Error("This meeting is no longer an eligible Draft or Revision Requested meeting. Refresh the meeting register.");
        }
        if (readAccessSnapshot() !== access) throw new Error("Access changed. Refresh the meeting register.");
        await convayAuth.registry(
          "bms.meetings",
          "update",
          {
            ...current.payload,
            approval_status: "Pending Approval",
            status: "Pending Approval",
            submitted_at: new Date().toISOString(),
          },
          current.revision,
          current.tenant_id,
        );
        const persisted = await readMeetingApprovalRecord(request, recordId, expectedTenant);
        if (
          persisted.tenant_id !== current.tenant_id ||
          persisted.revision <= current.revision ||
          persisted.payload.approval_status !== "Pending Approval"
        ) {
          throw new Error(
            "Submission write was acknowledged but readback did not confirm Pending Approval. Refresh before retrying.",
          );
        }
        try {
          await registry.refresh?.();
        } catch {
          toast.warning(
            "Meeting submitted for approval, but the register could not refresh. Reload to see the saved status.",
          );
          return;
        }
        toast.success("Meeting submitted for approval.");
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Unable to submit the meeting. Refresh and retry.");
      } finally {
        lifecycleTransitionsInFlight.current.delete(recordId);
      }
      return;
    }
    if (actionId === "approve" || actionId === "reject" || actionId === "request_revision") {
      // The shared confirmation flows perform permission checks, capture remarks
      // and invoke the dedicated approval RPCs. Never patch lifecycle status here.
      toast.error("Use the approval action in Meeting Details to confirm the decision.");
      return;
    }
    if (actionId === "publish") {
      setLifecycleConfirmation({ action: "publish_meeting", recordId: String(mid ?? "").trim() });
      return;
    }
    if (actionId === "cancel") {
      // Cancellation must use GenPage's existing confirmation + reason modal.
      // Never allow a direct, unconfirmed status update through this callback.
      toast.error("Cancel the meeting using the confirmation in Meeting Details.");
      return;
    }
    if (actionId === "archive") {
      setCtxMeeting(row);
      setCtxAction("archive_meeting");
      return;
    }
    if (actionId === "delete") {
      // Generic registry DELETE must never be used; the dedicated RPC is authoritative.
      toast.error(DRAFT_DELETION_UNAVAILABLE_REASON);
      return;
    }

    if (actionId === "delete_draft") {
      // Validate server revision and actor before displaying confirmation.
      const recordId = String(row.id ?? row.meeting_id ?? "").trim();
      const statuses = [row.approval_status, row.status]
        .map(status => String(status ?? "").trim().toLowerCase())
        .filter(Boolean);
      if (!recordId || !statuses.length || statuses.some(status => status !== "draft")) {
        toast.error("Only a saved Draft meeting can be deleted.");
        return;
      }
      try {
        const saved = await loadDraftDeletionSnapshot(recordId);
        setDraftDeletionError("");
        setDraftDeletion({
          recordId: saved.recordId,
          title: saved.title || String(row.meeting_title ?? "this draft"),
          requestId: crypto.randomUUID(),
          expectedRevision: saved.revision,
        });
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Unable to verify the Draft. Refresh and retry.");
      }
      return;
    }

    // ── Contextual modals ─────────────────────────────────────────────────
    setCtxMeeting(row);
    setCtxAction(actionId);
  }, [navigate, registry, resolveMeetingActions]);

  const handleCtxClose = useCallback(() => {
    setCtxMeeting(null);
    setCtxAction(null);
  }, []);

  const handleMeetingUpdate = useCallback(async (id: string, values: Record<string, unknown>) => {
    const requestedSchedule = normalizeMeetingSchedule(values);
    const scheduleErrors = validateMeetingSchedule(requestedSchedule);
    if (scheduleErrors.length > 0) {
      // Contextual modal catches this error, retains user input and offers retry.
      throw new Error(scheduleErrors[0]);
    }
    const saved = await convayAuth.rescheduleMeeting(id, {
      meeting_date: requestedSchedule.meeting_date,
      start_time: requestedSchedule.start_time,
      end_time: requestedSchedule.end_time,
      reason: String(values.reschedule_reason ?? ""),
    });
    try {
      await registry.refresh?.();
    } catch {
      toast.warning("The meeting was rescheduled, but the register could not refresh. Reload the page to see the saved schedule.");
    }
    return saved;
  }, [registry]);

  const handleCreateNextMeeting = useCallback(async (row: TableRow) => {
    const access = readAccessSnapshot();
    if (!access.loaded || !hasAccess("mtg_create", access)) {
      toast.error("Creating a next meeting requires meeting creation permission (mtg_create).");
      return;
    }
    const sourceId = String(row.id ?? row.meeting_id ?? "").trim();
    if (!sourceId) {
      toast.error("Source meeting ID is required.");
      return;
    }
    if (String(row.approval_status ?? row.status ?? "").trim() !== "Completed") {
      toast.error("Only a Completed meeting can be continued.");
      return;
    }
    try {
      const source = await readNextMeetingSource(sourceId, entityWorkspace(row));
      const freshPayload = source.payload;
      const defaults = source.defaults;
      const baseTitle = defaults.meeting_title ?? String(freshPayload.meeting_title ?? "Follow-up Meeting");
      const todayIso = new Date().toISOString().slice(0, 10);
      setNextMeetingModal({
        kind: "form",
        sourceMeetingId: source.sourceMeetingId,
        sourceTenantId: source.sourceTenantId,
        sourceRevision: source.sourceRevision,
        requestId: crypto.randomUUID(),
        meeting_title: baseTitle.includes("(Follow-up)") ? baseTitle : `${baseTitle} (Follow-up)`,
        committee: defaults.committee ?? String(freshPayload.committee ?? ""),
        meeting_type: defaults.meeting_type ?? (MEETING_TYPES[0] || "Regular"),
        meeting_date: todayIso,
        start_time: "10:00",
        end_time: "12:00",
        time_zone: TIME_ZONES[0] || "Asia/Dhaka (GMT+6)",
        mode: String(freshPayload.mode ?? MEETING_MODES[0] ?? "Physical"),
        language: defaults.language ?? "English",
        confidentiality: defaults.confidentiality ?? "Confidential",
        purpose: "",
        submitting: false,
        error: "",
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to load source meeting for continuation.");
    }
  }, []);

  const handleSubmitNextMeeting = useCallback(async () => {
    if (!nextMeetingModal || nextMeetingModal.kind !== "form" || nextMeetingModal.submitting) return;
    setNextMeetingModal((prev) => (prev && prev.kind === "form" ? { ...prev, submitting: true, error: "" } : prev));
    try {
      const ack = await createNextMeeting({
        sourceMeetingId: nextMeetingModal.sourceMeetingId,
        sourceTenantId: nextMeetingModal.sourceTenantId,
        sourceRevision: nextMeetingModal.sourceRevision,
        requestId: nextMeetingModal.requestId,
        next: {
          meeting_title: nextMeetingModal.meeting_title,
          committee: nextMeetingModal.committee,
          meeting_type: nextMeetingModal.meeting_type,
          meeting_date: nextMeetingModal.meeting_date,
          start_time: nextMeetingModal.start_time,
          end_time: nextMeetingModal.end_time,
          time_zone: nextMeetingModal.time_zone,
          mode: nextMeetingModal.mode,
          ...(nextMeetingModal.language ? { language: nextMeetingModal.language } : {}),
          ...(nextMeetingModal.confidentiality ? { confidentiality: nextMeetingModal.confidentiality } : {}),
          ...(nextMeetingModal.purpose ? { purpose: nextMeetingModal.purpose } : {}),
        },
      });
      try {
        await registry.refresh?.();
      } catch {
        toast.warning(`Next meeting ${ack.new_meeting_id} was created, but the register could not refresh.`);
        setNextMeetingModal(null);
        return;
      }
      toast.success(`Next meeting ${ack.new_meeting_id} created in Draft status.`);
      setNextMeetingModal(null);
    } catch (error) {
      setNextMeetingModal((prev) =>
        prev && prev.kind === "form"
          ? {
              ...prev,
              submitting: false,
              error: error instanceof Error ? error.message : "Unable to create next meeting.",
            }
          : prev,
      );
    }
  }, [nextMeetingModal, registry]);

  // ── Dynamic form options ───────────────────────────────────────────────────
  const govOptions = activeMeetingGovernanceOptions(govRegistry.items);

  // Approved agendas available to link to a new meeting
  const approvedAgendaOptions = agendaRegistry.items
    .filter(a => a.approval_status === "Approved")
    .map(a => `${a.agenda_id ?? a.id} — ${(a as { agenda_title?: string }).agenda_title ?? "Untitled"}`);

  // BMS-registered users for participant pre-selection
  const bmsUserOptions = bmsUserRegistry.items
    .filter(u => !u.status || u.status === "Active")
    .map(u => `${u.name} (${u.email})`);

  // User selector options: { value: user.id, label: "Name — Designation (Unit)" }
  const userSelectorOptions = bmsUserRegistry.items
    .filter(u => !u.status || u.status === "Active")
    .map(u => ({
      value: u.id,
      label: [u.name, u.designation, u.circle].filter(Boolean).join(" — "),
    }));

  const dynamicMeetingFields = patchFormOptions(MEETING_FORM_FIELDS, {
    committee:               govOptions,
    governance_body:         govOptions,
    chairperson:             userSelectorOptions,
    secretary:               userSelectorOptions,
    organizer:               userSelectorOptions,
    select_approved_agendas: approvedAgendaOptions,
    // select_from_users removed — participants are now handled by ParticipantSelectorStep
  });

  // ── Enrich meeting rows with computed child-record data ─────────────────────
  const rows = registry.items.map(m => {
    const mid = m.meeting_id ?? m.id;
    // A user may legitimately see several organizations. Meeting business IDs
    // alone never establish a relationship across their SQL workspaces.
    const scoped = <T extends object,>(records: readonly T[]) => meetingRegisterWorkspaceRows(m, records);
    const scopedParticipants = scoped(participantRegistry.items);
    const scopedRsvp = scoped(rsvpRegistry.items);
    const scopedPacks = scoped(boardPackRegistry.items);
    const scopedParticipantLinks = scoped(participantLinkRegistry.items);
    const scopedAgendaLinks = scoped(agendaLinkRegistry.items);
    const scopedDocumentLinks = scoped(meetingDocLinkRegistry.items);
    const scopedAgendas = scoped(agendaRegistry.items);
    const scopedAgendaDocuments = scoped(agendaDocLinkRegistry.items);
    const scopedDocuments = scoped(documentRegistry.items);
    const scopedBodies = scoped(govRegistry.items);
    const scopedRules = scoped(quorumRuleRegistry.items);

    // Legacy adapters (RSVP/Live Meeting compatibility)
    const legacyParticipants = scopedParticipants.filter(p => p.meeting_id === mid);
    const allRSVP        = scopedRsvp.filter(r => r.meeting_id === mid);
    const boardPack      = scopedPacks.find(bp => bp.related_meeting === mid);

    // Canonical registries
    const canonicalLinks = scopedParticipantLinks.filter(l => l.meeting_id === mid);
    const canonicalAgendaLinks = scopedAgendaLinks
      .filter(l => l.meeting_id === mid)
      .sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0));
    const canonicalDocLinks  = scopedDocumentLinks.filter(l => l.meeting_id === mid);

    const totalParticipants = canonicalLinks.length || legacyParticipants.length;
    const rsvpAccepted = allRSVP.filter(r => r.response === "Accepted").length;
    const rsvpPending  = allRSVP.filter(r => r.response === "Pending").length;
    const rsvpDeclined = allRSVP.filter(r => r.response === "Declined").length;

    // Participant categories for drawer
    const quorumLinks  = canonicalLinks.filter(l => l.member_category === "quorum" || l.quorum_eligible);
    const generalLinks = canonicalLinks.filter(l => l.member_category !== "quorum" && !l.quorum_eligible);

    // Participant details for drawer
    const quorumEligible = quorumLinks.length;
    const votingEligible = canonicalLinks.filter(l => l.voting_eligible).length;
    const participantDetail = canonicalLinks.length > 0
      ? `${totalParticipants} total — ${quorumEligible} quorum-eligible, ${votingEligible} voting-eligible`
      : legacyParticipants.length > 0
        ? `${legacyParticipants.length} participants`
        : "—";

    // Participant list (structured, role-grouped)
    const byRole: Record<string, string[]> = {};
    for (const l of canonicalLinks) {
      const user = bmsUserRegistry.items.find(u => u.id === l.user_id);
      const name = user?.name ?? l.user_id;
      (byRole[l.participant_type] ??= []).push(name);
    }
    const participantList = Object.entries(byRole)
      .map(([role, names]) => `${role}: ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` +${names.length - 3}` : ""}`)
      .join("\n") || (legacyParticipants.map(p => p.name).join(", ") || "—");

    // Separate quorum / general member lists for drawer
    const quorumMemberList = quorumLinks.length > 0
      ? quorumLinks.map(l => {
          const user = bmsUserRegistry.items.find(u => u.id === l.user_id);
          const name = user?.name ?? l.user_id;
          const tags = [l.participant_type, attendanceRequirementLabel(l), l.voting_eligible ? "Voting" : ""].filter(Boolean).join(" · ");
          return `${name} (${tags})`;
        }).join("\n")
      : "—";
    const generalMemberList = generalLinks.length > 0
      ? generalLinks.map(l => {
          const user = bmsUserRegistry.items.find(u => u.id === l.user_id);
          const name = user?.name ?? l.user_id;
          return `${name} (${l.participant_type})`;
        }).join("\n")
      : "—";

    // Agenda details for drawer
    const agendaDocLinks  = scopedAgendaDocuments;
    const linkedAgendaIds = canonicalAgendaLinks.map(l => l.agenda_id);
    const parentAgendas   = scopedAgendas.filter(a => linkedAgendaIds.includes(a.agenda_id ?? a.id));
    const agendaList = canonicalAgendaLinks.length > 0
      ? canonicalAgendaLinks
          .map((l, i) => {
            const agenda = parentAgendas.find(a => (a.agenda_id ?? a.id) === l.agenda_id);
            const childCount = scopedAgendas.filter(a => a.parent_agenda_id === l.agenda_id).length;
            const docCount = agendaDocLinks.filter(d => d.agenda_id === l.agenda_id).length;
            return `${i + 1}. ${(agenda as {agenda_title?: string})?.agenda_title ?? l.agenda_id}${childCount > 0 ? ` (${childCount} items` : ""}${docCount > 0 ? `, ${docCount} docs` : ""}${childCount > 0 ? ")" : ""}`;
          })
          .join("\n")
      : "—";

    // Document details for drawer
    const agendaDocs     = canonicalDocLinks.filter(l => l.source === "agenda");
    const additionalDocs = canonicalDocLinks.filter(l => l.source === "additional");
    const docList = canonicalDocLinks.length > 0
      ? [
          agendaDocs.length > 0     ? `Agenda documents: ${agendaDocs.length}` : null,
          additionalDocs.length > 0 ? `Additional documents: ${additionalDocs.length}` : null,
        ].filter(Boolean).join("\n")
      : (scopedDocuments.filter(d => d.related_meeting === mid).length > 0
          ? `${scopedDocuments.filter(d => d.related_meeting === mid).length} documents`
          : "—");

    // Quorum forecast (shared calculation)
    const quorumCalc = calculateMeetingQuorum({
      meetingId: mid,
      boardCommitteeId: m.committee ?? "",
      boardCommitteeName: m.committee ?? "",
      participantLinks: canonicalLinks,
      governanceBodies: scopedBodies,
      quorumRules: scopedRules,
    });
    const quorumRule = quorumCalc.selectedRule;
    const quorumForecast = quorumStatusLabel(quorumCalc);

    // Readiness score
    const checks = [
      !!(m.meeting_title && m.meeting_date),
      !!m.committee, !!m.chairperson, !!m.secretary,
      !!(m.venue || m.virtual_link),
      totalParticipants > 0,
      // Agendas are optional for both scheduling and starting a meeting.
      canonicalDocLinks.length > 0 || scopedDocuments.some(d => d.related_meeting === mid),
      !!quorumRule,
    ];
    const readinessScore = `${checks.filter(Boolean).length}/${checks.length} checks`;

    // Activity history
    const activityLog = (m.activity_history as {date?: string; action?: string; actor?: string}[] | undefined) ?? [];
    const activitySummary = activityLog.length > 0
      ? activityLog.slice(-3).map(e => `${e.date?.slice(0, 10) ?? ""} — ${e.action ?? ""} (${e.actor ?? ""})`).join("\n")
      : `Created ${m.created_at?.slice(0, 10) ?? ""}`;

    // Reconstruct JSON blobs from canonical registries for draft restoration.
    // These are picked up by buildInitialValuesFromRow via hidden form fields.
    const restoredParticipantLinks: DraftParticipantLink[] = canonicalLinks.map(l => {
      const user = bmsUserRegistry.items.find(u => u.id === l.user_id);
      const sources: DraftParticipantLink["selection_sources"] = (() => {
        try { return JSON.parse(l.selection_sources_json ?? "[]"); }
        catch { return []; }
      })();
      if (sources.length === 0 && l.selection_source_type) {
        sources.push({
          type: l.selection_source_type,
          source_id: l.selection_source_id ?? l.user_id,
          source_label: l.selection_source_type,
        });
      }
      return {
        id: `restored-${l.user_id}-${l.id}`,
        user_id: l.user_id,
        user_name: user?.name ?? l.user_id,
        user_designation: user?.designation ?? user?.position ?? "",
        org_path: user?.circle ?? "",
        member_category: (l.member_category ?? "general") as "quorum" | "general",
        participant_type: l.participant_type as DraftParticipantLink["participant_type"],
        is_required: l.is_required,
        attendance_requirement: l.attendance_requirement as AttendanceRequirement | undefined,
        voting_eligible: l.voting_eligible,
        quorum_eligible: l.quorum_eligible,
        selection_sources: sources,
      };
    });

    const restoredAgendaEntries = canonicalAgendaLinks.map(l => ({
      agenda_id: l.agenda_id,
      display_order: l.display_order,
    }));

    const restoredAdditionalDocs = scopedDocumentLinks
      .filter(l => l.meeting_id === mid && l.source === "additional")
      .sort((a, b) => a.display_order - b.display_order)
      .map(l => {
        const doc = scopedDocuments.find(d => (d.doc_id ?? d.id) === l.document_id);
        return {
          doc_id: l.document_id,
          version: l.version,
          source_label: doc?.doc_name ?? l.document_id,
        };
      });

    // Resolve the display label independently of the selected quorum policy.
    const committeeKey = m.committee ?? "";
    const bodyForLabel = scopedBodies.find(b => b.id === committeeKey || b.body_id === committeeKey || b.body_name === committeeKey);
    const committeeLabel = bodyForLabel?.body_name ?? committeeKey;

    return bindEntityWorkspace({
      ...m,
      id:               m.id,
      meeting_id:       mid,
      meeting_year:     /^\d{4}-\d{2}-\d{2}/.test(String(m.meeting_date ?? "")) ? String(m.meeting_date).slice(0, 4) : "",
      meeting_mode:     m.mode,
      committee:        committeeLabel,
      submitted_by:     m.organizer,
      status:           m.approval_status,
      // JSON blobs for draft restoration (read by hidden form fields)
      participant_links_json:   JSON.stringify(restoredParticipantLinks),
      selected_agenda_ids_json: JSON.stringify(restoredAgendaEntries),
      additional_doc_ids_json:  JSON.stringify(restoredAdditionalDocs),
      draft_current_step:       m.draft_current_step ?? "0",
      draft_total_steps:        m.draft_total_steps ?? "",
      // Enriched fields for drawer display
      participant_count:     String(totalParticipants),
      participant_detail:    String(totalParticipants) + " invited",
      participant_list:      participantList,
      quorum_member_count:   String(quorumLinks.length),
      quorum_member_list:    quorumMemberList,
      general_member_count:  String(generalLinks.length),
      general_member_list:   generalMemberList,
      rsvp_accepted:         rsvpAccepted > 0 ? String(rsvpAccepted) : "0",
      rsvp_pending:          rsvpPending  > 0 ? String(rsvpPending)  : "0",
      rsvp_declined:         rsvpDeclined > 0 ? String(rsvpDeclined) : "0",
      quorum_eligible:       String(quorumEligible),
      quorum_forecast:     quorumForecast,
      readiness_score:     readinessScore,
      agenda_count:        String(canonicalAgendaLinks.length || parentAgendas.length),
      agenda_list:         agendaList,
      document_count:      String(canonicalDocLinks.length || scopedDocuments.filter(d => d.related_meeting === mid).length),
      document_list:       docList,
      board_pack_status:   boardPack ? `${boardPack.pack_title} (${boardPack.version} — ${boardPack.approval_status})` : "Not created",
      quorum_rule_summary: quorumRule ? `${quorumRule.rule_type ?? "Quorum"} — min ${quorumCalc.requiredCount} members${quorumCalc.requiredPercent > 0 ? `, ${quorumCalc.requiredPercent}%` : ""}` : quorumCalc.reasons.join("; "),
      activity_summary:    activitySummary,
    }, entityWorkspace(m));
  });

  // ── KPIs ────────────────────────────────────────────────────────────────────
  const tableRows = rows as unknown as TableRow[];
  const renderMeetingStatus = (row: TableRow) => <ScopedMeetingStatusBadge
    value={String(row.status ?? row.approval_status ?? "")} tenant={entityWorkspace(row)} />;
  const meetingDrawerCols = MEETING_DRAWER_COLS.map(def => {
    if (def.type !== "group") return def;
    return { ...def, group: { ...def.group, cols: def.group.cols.map(col =>
      col.key === "approval_status" ? { ...col, renderCell: (_value: unknown, row: TableRow) => renderMeetingStatus(row) } : col) } };
  });
  const kpis = buildPageKpis(tableRows, {
    totalLabel: "Total Meetings",
    statusField: "status",
    statuses: [
      { value: "Draft",     label: "Draft",     tone: "neutral" },
      { value: "Scheduled", label: "Scheduled", tone: "primary" },
      { value: "Completed", label: "Completed", tone: "success" },
    ],
  });

  // Read through the existing actor-scoped transport. After a write, RLS still
  // determines whether the actor may read its receipt; no administrative fallback.
  const readCurrentDraft = async (recordId: string, meetingId: string, requireContinue = true, mode: "draft" | "scheduled" = "draft") => {
    const access = readAccessSnapshot();
    if (!access.loaded) throw new Error("Verify your session before accessing a draft.");
    const request = async (path: string, init?: RequestInit) => {
      if (readAccessSnapshot() !== access) throw new Error("Access changed. Reopen the draft.");
      const response = await convayAuth.authenticatedRequest(path, init);
      if (readAccessSnapshot() !== access) throw new Error("Access changed. Reopen the draft.");
      return response;
    };
    const snapshot = await readMeetingDraftSnapshot(request, recordId, meetingId,
      meeting => !requireContinue || resolveMeetingActions({ ...meeting, status: meeting.approval_status })
        .some(action => action.id === "continue_setup" && action.visible && action.enabled), mode);
    if (readAccessSnapshot() !== access) throw new Error("Access changed. Reopen the draft.");
    return snapshot;
  };

  // ── Page config ─────────────────────────────────────────────────────────────
  const cfg: PageCfg = {
    title:       "All Meetings",
    titleKey:    "onlineReturnRegister.title",
    desc:        "View and manage all board and committee meetings across governance bodies.",
    descKey:     "onlineReturnRegister.desc",
    searchPlaceholder: "Search meetings",
    cols: [
      fc("meeting_title",    "Meeting",      { headerKey: "headers.meetingTitle" }),
      fc("committee",        "Body & Type",  { headerKey: "headers.committee" }),
      fc("meeting_date",     "Date & Time",  { headerKey: "headers.date" }),
      fc("meeting_mode",     "Mode",         { headerKey: "headers.type" }),
      fc("participant_count","Participants", { headerKey: "headers.totalEntry" }),
      { type: "col", col: { key: "status", label: "Status", badge: true, renderCell: (_value, row) => renderMeetingStatus(row) } },
    ],
    mobileCardMapping: {
      primary:    "meeting_title",
      identifier: "meeting_id",
      meta:       ["committee", "meeting_type", "submitted_by"],
      status:     "status",
      renderStatus: renderMeetingStatus,
      date:       "meeting_date",
    },
    filters:       buildMeetingRegisterFilters(tableRows),
    dataLoading,
    dataError,
    onDataRetry: retryMeetingSources,
    actions:       ROW_VIEW,
    drawerActionsResolver: (row) =>
      resolveMeetingActions(row)
        .filter(a => a.visible)
        .sort((a, b) => a.priority - b.priority)
        .map(a => {
          const guarded = guardMeetingDrawerAction({
            id: a.id, label: a.label, icon: a.icon, color: toneToColor[a.tone],
            enabled: a.enabled, disabledReason: a.disabledReason,
          });
          if (a.id !== "delete") return guarded;
          const statuses = [row.approval_status, row.status]
            .map(value => String(value ?? "").trim().toLowerCase()).filter(Boolean);
          const savedDraft = statuses.length > 0 && statuses.every(value => value === "draft");
          return {
            ...guarded, id: "delete_draft",
            enabled: savedDraft && a.enabled,
            disabledReason: savedDraft && a.enabled ? undefined
              : (a.disabledReason ?? DRAFT_DELETION_UNAVAILABLE_REASON),
          };
        }),
    drawerTitle:   "Meeting Details",
    drawerCols:    meetingDrawerCols,
    drawerBodyRenderer: (row, openCustomAction) => (
      <>
        {hasSavedTemplateMetadata(row) && mayViewSavedTemplate(row, currentActorId, templateAccess) && (
          <SavedMeetingTemplatePanel
            meeting={row}
            actorId={currentActorId}
            actorDisplayName={currentUser?.name || currentUser?.email || currentActorId}
            linkedOptions={buildPhaseLinkedOptions({
              governanceBodies: govRegistry.items,
              bmsUsers: bmsUserRegistry.items,
              allAgendas: agendaRegistry.items,
            })}
            phases={["planning", "invitations", "during_meeting", "post_meeting"]}
            renderAction={step => {
              const postAction = postTemplateAction(step);
              const actionIds: readonly string[] = postAction ? [postAction] : preTemplateActions(step);
              const resolved = resolveMeetingActions(row);
              return actionIds.map(actionId => {
                const action = resolved.find(item => item.id === actionId && item.visible);
                if (!action) return null;
                return <Button key={actionId} variant="secondary" size="sm" disabled={!action.enabled} title={action.disabledReason}
                  onClick={() => { if (action.enabled) openCustomAction(actionId); }}>{action.label}</Button>;
              });
            }}
          />
        )}
        <ScopedMeetingWorkflowStatusPanel meeting={row} />
      </>
    ),
    rows: tableRows,
    kpis,
    entryBtn:      "Create Meeting",
    secondaryHeaderAction: canShowQuickMeetingLaunch(QUICK_MEETINGS_RELEASED, templateAccess)
      ? { label: quickMeetingText("Quick Meeting"), icon: Video, onClick: () => navigate("/meetings/quick-meeting") }
      : undefined,
    onEntryBtnClick: () => setTemplateSelectOpen(true),
    awaitCreateSave: true,
    fullPageModal:   true,
    formFields:      dynamicMeetingFields,
    formSteps:       MEETING_FORM_STEPS,
    formShortSteps:  MEETING_FORM_SHORT_STEPS,
    stepIcons:       MEETING_FORM_STEP_ICONS,
    sections:        meetingSections,
    wizardSubtitle:  "Enter the meeting information and prepare it for review.",
    reviewRenderer: (values, onGoToStep) => (
      <MeetingReviewPanel
        values={values}
        onGoToStep={onGoToStep}
        allAgendas={agendaRegistry.items}
        agendaDocLinks={agendaDocLinkRegistry.items}
        allDocuments={documentRegistry.items}
        documentVersions={documentVersionRegistry.items}
        governanceBodies={govRegistry.items}
        quorumRules={quorumRuleRegistry.items}
        bmsUsers={bmsUserRegistry.items}
      />
    ),
    validateCreateStep: (step, values) => {
      if (step === 0) {
        const error = [
          ...validateMeetingIdentity(normalizeMeetingIdentity(values)),
          ...validateMeetingSchedule(normalizeMeetingSchedule(values)),
        ][0];
        if (error) return error;
        if (!govOptions.some(body => body.value === String(values.committee ?? "")))
          return "Select an active Board / Committee. Use the setup and refresh actions if none are available.";
        const leadership = resolveMeetingLeadership(values, bmsUserRegistry.items);
        if (leadership.missing.length) return `${meetingLeadershipLabel(leadership.missing[0])} must be an active registered user.`;
      }
      if (step === 1) {
        let participants: DraftParticipantLink[] = [];
        try { participants = JSON.parse(String(values.participant_links_json ?? "[]")) as DraftParticipantLink[]; }
        catch { return "Participant selection is invalid. Reopen the Participants step."; }
        if (!Array.isArray(participants) || participants.length === 0)
          return "Add at least one participant before continuing. You can save a draft instead.";
        const leadershipError = validateLeadershipRoster(participants, resolveMeetingLeadership(values, bmsUserRegistry.items))[0];
        if (leadershipError) return leadershipError;
        if (hasInvalidAttendanceRequirement(participants)) return "Correct invalid attendance requirements before continuing.";
        if (!participants.some(p => p.is_required)) return "Mark at least one participant as required.";
        if (!participants.some(p => p.quorum_eligible)) return "Mark at least one participant as quorum-eligible.";
      }
      if (step === 2) {
        // Step 3 is optional: zero agendas is a valid meeting.
        // A deliberately selected agenda must still be approved and meeting-ready.
        const selected = parseOptionalMeetingAgendas(values.selected_agenda_ids_json);
        const agendaError = validateOptionalMeetingAgendas(selected, agendaRegistry.items)[0];
        if (agendaError) return agendaError;
      }
      if (step === 3) {
        // A verified quorum rule is needed to assess quorum, not to prepare or
        // schedule a meeting. Do not fabricate a default policy on Step 4.
        const accessError = meetingAccessBlockers(values)[0];
        if (accessError) return accessError;
        if (["Physical", "Hybrid"].includes(String(values.mode ?? "Physical")) && !String(values.venue ?? "").trim())
          return "Enter the meeting venue before continuing.";
      }
      return null;
    },
    stepRenderers: {
      1: (values, onValuesChange) => (
        <ParticipantSelectorStep
          values={values}
          onValuesChange={onValuesChange}
          bmsUsers={bmsUserRegistry.items}
          orgUnits={orgUnitRegistry.items}
          governanceBodies={govRegistry.items}
          governanceMemberships={govMembershipRegistry.items}
        />
      ),
      2: (values, onValuesChange) => (
        <AgendaDocumentStep
          values={values}
          onValuesChange={onValuesChange}
          allAgendas={agendaRegistry.items}
          agendaDocLinks={agendaDocLinkRegistry.items}
          allDocuments={documentRegistry.items}
          existingMeetingAgendaLinks={[]}
          canManage={true}
          onRequestDocumentComposer={openDocumentComposer}
          onRequestAgendaComposer={openAgendaComposer}
        />
      ),
      3: (values, onValuesChange) => (
        <QuorumAndAccessPanel
          values={values}
          onValuesChange={onValuesChange}
          governanceBodies={govRegistry.items}
          quorumRules={quorumRuleRegistry.items}
          allDocuments={documentRegistry.items}
          onRefreshQuorumRules={() => quorumRuleRegistry.refresh?.()}
        />
      ),
    },
    statusTabField: "status",
    statusTabs: [
      { id: "Draft",           label: "Draft"           },
      { id: "Scheduled",       label: "Scheduled"       },
      { id: "Pending Approval",label: "Pending Approval"},
      { id: "In Progress",     label: "In Progress"     },
      { id: "Approved",        label: "Approved"        },
      { id: "Completed",       label: "Completed"       },
      { id: "Cancelled",       label: "Cancelled"       },
    ] satisfies StatusTabDef[],
    onCustomAction:  handleCustomAction,
    onCreateNextMeeting: handleCreateNextMeeting,
    approvalPermission: "mtg_approve",
    approvalStatusField: "status",
    onApproveRecord: async (id, values) => {
      const approved = await convayAuth.approveMeeting(id, String(values.approval_remark ?? ""));
      try {
        await registry.refresh?.();
      } catch {
        toast.error("Meeting approval was saved, but the register could not refresh. Reload the page to see the latest status.");
      }
      if (approved.approval_status === "Approved") return true;
      if (approved.approval_status === "Pending Approval") return "step_advanced";
      return false;
    },
    rejectionPermission: "mtg_approve",
    rejectionStatusField: "status",
    onRejectRecord: async (id, values) => {
      const reason = String(values.rejection_reason ?? "").trim();
      const rejected = await convayAuth.rejectMeeting(id, reason);
      try {
        await registry.refresh?.();
      } catch {
        toast.error("Meeting rejection was saved, but the register could not refresh. Reload the page to see the latest status.");
      }
      return rejected.approval_status === "Rejected" && rejected.rejection_reason === reason;
    },
    requestRevisionPermission: "mtg_approve",
    onRequestRevision: async (id, instructions) => {
      const revised = await convayAuth.requestMeetingRevision(id, instructions);
      try {
        await registry.refresh?.();
      } catch {
        toast.error("Revision request was saved, but the register could not refresh. Reload the page to see the latest status.");
      }
      return revised.approval_status === "Revision Requested" &&
        revised.revision_instructions === instructions.trim();
    },

    cancelPermission: "mtg_cancel",
    onCancelRecord: async (id, reason) => {
      const meeting = registry.items.find(m => m.id === id || m.meeting_id === id);
      const currentStatus = String(meeting?.approval_status ?? "").trim();
      if (!["Scheduled", "Rescheduled", "Published", "Ready to Start"].includes(currentStatus)) {
        throw new Error("This meeting is no longer cancellable. Refresh to view its latest status.");
      }
      const cancelled = await convayAuth.cancelMeeting(id, reason);
      try {
        await registry.refresh?.();
      } catch {
        toast.warning("Cancellation was saved, but the meeting register could not refresh. Reload to view the latest status.");
      }
      return cancelled.approval_status === "Cancelled" &&
        cancelled.status === "Cancelled" &&
        cancelled.cancellation_reason === reason.trim();
    },

    onResumeDraft: async (row) => {
      const snapshot = await readCurrentDraft(String(row.id ?? ""), String(row.meeting_id ?? row.id ?? ""));
      return restoreMeetingDraftRow(snapshot, bmsUserRegistry.items, documentRegistry.items);
    },

    onOpenDraft: async (freshRow, _stepIndex) => {
      const draftId = String(freshRow.id ?? freshRow.meeting_id ?? "").trim();
      if (!draftId) {
        toast.error("This draft has no meeting ID. Refresh and try again.");
        return;
      }

      const rawSnap = typeof freshRow.template_snapshot_json === "string"
        ? freshRow.template_snapshot_json.trim()
        : "";
      const templateId = typeof freshRow.template_id === "string"
        ? freshRow.template_id.trim()
        : "";
      const templateKey = typeof freshRow.template_key === "string"
        ? freshRow.template_key.trim()
        : "";
      const hasRawRev =
        freshRow.template_revision !== undefined &&
        freshRow.template_revision !== null &&
        String(freshRow.template_revision).trim() !== "";
      const rawRev = Number(freshRow.template_revision);
      const templateRevision = Number.isSafeInteger(rawRev) && rawRev >= 1 ? rawRev : null;
      const isVerifiedLegacy = !rawSnap && !templateId && !hasRawRev && !templateKey;

      let hydratedDef: TemplateBuilderDefinition;
      const tplTitle = String(freshRow.template_title ?? "Board Meeting");

      if (isVerifiedLegacy) {
        hydratedDef = buildClassicBoardMeetingDefinition();
      } else {
        if (!templateId || templateRevision === null) {
          toast.error(
            "This dynamic draft does not specify an immutable template ID and revision and cannot be opened.",
          );
          return;
        }
        try {
          const pinned = await readManagedTemplate(templateId, templateRevision);
          if (pinned.id !== templateId || pinned.revision !== templateRevision) {
            throw new Error("Immutable template revision mismatch during draft resume.");
          }
          hydratedDef = hydrateFromSqlDefinition(pinned.definition);
        } catch (recoverErr) {
          toast.error(
            recoverErr instanceof Error
              ? recoverErr.message
              : "Could not load the pinned immutable template version for this draft.",
          );
          return;
        }

        if (rawSnap) {
          try {
            const parsed: unknown = JSON.parse(rawSnap);
            const validatedSnap = validateBuilderDefinition(parsed, { allowEmpty: false });
            const authKeys = hydratedDef.steps.flatMap((s) => [
              s.id,
              ...collectStepFields(s).map((f) => f.key),
            ]);
            const snapKeys = validatedSnap.steps.flatMap((s) => [
              s.id,
              ...collectStepFields(s).map((f) => f.key),
            ]);
            if (JSON.stringify(authKeys) !== JSON.stringify(snapKeys)) {
              toast.info(
                `Draft layout differed from pinned template v${templateRevision}; loaded verified SQL revision v${templateRevision}.`,
              );
            }
          } catch {
            toast.info(
              `Saved snapshot was invalid; loaded verified SQL template revision v${templateRevision}.`,
            );
          }
        }
      }

      const step = readDraftWizardStep(freshRow.draft_current_step, hydratedDef.steps.length);
      if (step.recovered) {
        toast.info("The saved step is invalid. Review Meeting Details before continuing.");
      }

      let extraCustomValues: Record<string, EntryFormValue> = {};
      if (typeof freshRow.custom_fields_json === "string" && freshRow.custom_fields_json.trim()) {
        try {
          const parsedCustom: unknown = JSON.parse(freshRow.custom_fields_json);
          if (parsedCustom && typeof parsedCustom === "object" && !Array.isArray(parsedCustom)) {
            extraCustomValues = parsedCustom as Record<string, EntryFormValue>;
          } else {
            toast.warning("Saved custom field values had an unexpected format and were skipped.");
          }
        } catch {
          toast.warning("Saved custom field values could not be parsed.");
        }
      }

      const restoredBase = buildInitialValuesFromRow(freshRow, dynamicMeetingFields);
      const explicitPlanningValues: Record<string, EntryFormValue> = {};
      for (const k of ["invitation_date", "rsvp_deadline", "board_pack_date"] as const) {
        if (freshRow[k] !== undefined && freshRow[k] !== null) {
          explicitPlanningValues[k] = String(freshRow[k]);
        }
      }
      for (const k of PLANNING_METADATA_KEYS) {
        const rawVal = freshRow[k];
        if (
          rawVal !== undefined &&
          rawVal !== null &&
          (typeof rawVal === "string" || typeof rawVal === "number" || typeof rawVal === "boolean")
        ) {
          explicitPlanningValues[k] = rawVal;
        }
      }
      const restoredTenantId =
        typeof freshRow.tenant_id === "string" && freshRow.tenant_id.trim()
          ? freshRow.tenant_id.trim()
          : null;

      setDynamicWizardState({
        open: true,
        definition: hydratedDef,
        templateMeta: {
          templateId: templateId || undefined,
          templateKey: templateKey || undefined,
          templateTitle: tplTitle,
          templateRevision: templateRevision ?? undefined,
          tenantId: restoredTenantId,
        },
        initialValues: {
          ...extraCustomValues,
          ...restoredBase,
          ...explicitPlanningValues,
          ...(restoredTenantId ? { tenant_id: restoredTenantId } : {}),
        },
        initialStep: step.index,
        draftId,
      });
    },

    // ── Save Draft: upserts a meeting record with status "Draft" ─────────────────
    onSaveDraft: async (values, existingDraftId) => {
      const batch: Array<{ entity_key: string; action: "create" | "update" | "delete"; record_id?: string; payload?: { id?: string; [key: string]: unknown } }> = [];
      const now   = new Date().toISOString();
      const title = String(values.meeting_title ?? "Untitled Draft");
      const activeTemplateDef = (values._template_definition as TemplateBuilderDefinition | undefined);
      const stepCount = activeTemplateDef?.steps.length ?? MEETING_FORM_STEPS.length;
      const savedStep = readDraftWizardStep(values._current_step, stepCount);
      if (savedStep.recovered) throw new Error("The current wizard step is invalid. Reopen the draft and retry.");
      const leadership = resolveMeetingLeadership(values, bmsUserRegistry.items);
      const draftOrg = leadership.names.organizer;
      const relationships = normalizeDraftRelationships(values, !existingDraftId);
      const draftTarget = resolveMeetingDraftTarget(existingDraftId, registry.items);
      const savedSnapshot = draftTarget ? await readCurrentDraft(draftTarget.recordId,draftTarget.meetingId) : undefined;
      if (savedSnapshot) assertResumedDraftRevision(savedSnapshot,values.draft_revision);
      // A published template with no sign-off field has the existing default
      // (no sign-off). Materialize that default explicitly for the C15 SQL
      // invariant only after the configured and saved approvals were checked.
      if (activeTemplateDef && values.require_pre_schedule_signoff===undefined &&
          !activeTemplateDef.steps.some(step=>collectStepFields(step).some(field=>field.key==="require_pre_schedule_signoff")) &&
          (savedSnapshot?.meeting as unknown as Record<string,unknown> | undefined)?.require_pre_schedule_signoff == null) {
        values={...values,require_pre_schedule_signoff:false};
      }
      const pendingNewMeetingId =
        typeof values._pending_meeting_id === "string" && values._pending_meeting_id.trim()
          ? values._pending_meeting_id.trim()
          : "";
      const templateContext = values._template_context && typeof values._template_context === "object"
        ? values._template_context as Record<string, unknown> : undefined;
      const requestedTenantId = typeof values.tenant_id === "string" && values.tenant_id.trim()
        ? values.tenant_id.trim()
        : typeof templateContext?.tenant_id === "string" && templateContext.tenant_id.trim()
          ? templateContext.tenant_id.trim() : null;
      if (savedSnapshot && requestedTenantId && savedSnapshot.tenantId !== requestedTenantId)
        throw new Error("The saved draft belongs to a different company context. Reopen it.");
      const tenantId = savedSnapshot?.tenantId ?? requestedTenantId;
      const actorId = typeof currentUser?.id === "string" ? currentUser.id.trim() : "";
      if (tenantId && !actorId) throw new Error("Verify your authenticated session before saving a company draft.");
      const templateScope = {
        templateId: typeof templateContext?.template_id === "string" ? templateContext.template_id : undefined,
        templateRevision: Number(templateContext?.template_revision) || undefined,
      };
      const pending = tenantId && !draftTarget ? ensurePendingNewMeetingIdentity({
        tenantId, actorUserId: actorId, ...templateScope,
        allocateMeetingId: () => pendingNewMeetingId || generateId("MTG", registry.items.map(m => m.meeting_id)),
      }) : undefined;
      const mid = draftTarget?.meetingId ?? pending?.meetingId ??
        (pendingNewMeetingId || generateId("MTG", registry.items.map(m => m.meeting_id)));

      const templatePayload: Record<string, unknown> = {};
      if (values._template_context && typeof values._template_context === "object") {
        const ctx = values._template_context as Record<string, unknown>;
        const ctxId = typeof ctx.template_id === "string" ? ctx.template_id.trim() : "";
        const ctxRev = Number(ctx.template_revision);
        if (activeTemplateDef && (!ctxId || !Number.isSafeInteger(ctxRev) || ctxRev < 1)) {
          throw new Error("Dynamic drafts require an immutable template ID and revision.");
        }
        if (ctxId) templatePayload.template_id = ctxId;
        if (ctx.template_key) templatePayload.template_key = ctx.template_key;
        if (Number.isSafeInteger(ctxRev) && ctxRev >= 1) templatePayload.template_revision = ctxRev;
        if (ctx.template_title) templatePayload.template_title = ctx.template_title;
        if (ctx.template_snapshot_json) templatePayload.template_snapshot_json = ctx.template_snapshot_json;
      } else if (activeTemplateDef) {
        throw new Error("Dynamic drafts require explicit template metadata and revision.");
      }
      if (activeTemplateDef) {
        const customAns = filterVisibleCustomAnswers(activeTemplateDef, values);
        templatePayload.custom_fields_json = JSON.stringify(customAns);
      }

      const meetingPayload: Record<string, unknown> = {
        meeting_title:    title,
        meeting_type:     String(values.meeting_type     ?? ""),
        ...meetingGovernanceReference(values.committee),
        meeting_date:     String(values.meeting_date     ?? ""),
        start_time:       String(values.start_time       ?? ""),
        end_time:         String(values.end_time         ?? ""),
        time_zone:        String(values.time_zone        ?? "Asia/Dhaka (GMT+6)"),
        ...meetingWizardAccess(values,mid),
        financial_year:   String(new Date().getFullYear() + "-" + (new Date().getFullYear() + 1)),
        ...meetingLeadershipPayload(leadership),
        language:         "English",
        priority:         "Normal",
        ...meetingContextPayload(values, "Confidential"),
        ...extractPlanningMetadataFields(values),
        ...(values.invitation_date !== undefined ? { invitation_date: String(values.invitation_date ?? "") } : {}),
        ...(values.rsvp_deadline !== undefined ? { rsvp_deadline: String(values.rsvp_deadline ?? "") } : {}),
        ...(values.board_pack_date !== undefined ? { board_pack_date: String(values.board_pack_date ?? "") } : {}),
        ...templatePayload,
        approval_status:  "Draft",
        quorum_forecast:  "Pending",
        readiness:        "In Preparation",
        participant_count: "0", agenda_count: "0", document_count: "0",
        ...(tenantId ? {draft_agenda_pins_json:JSON.stringify(relationships.agendas.filter(e=>e.approved_version_no!==undefined))} : {}),
        draft_current_step: String(savedStep.index),
        draft_total_steps:  String(stepCount),
        request_id:       String(values._request_id ?? crypto.randomUUID()),
        updated_at: now,
      };

      if (draftTarget && savedSnapshot) {
        batch.push({ entity_key: "bms.meetings", action: "update", record_id: draftTarget.recordId, payload: meetingPayload });
        savedSnapshot.participants.forEach(l => batch.push({ entity_key: "bms.meetingParticipantLinks", action: "delete", record_id: l.id }));
        savedSnapshot.agendas.forEach(l => batch.push({ entity_key: "bms.meetingAgendaLinks", action: "delete", record_id: l.id }));
      } else {
        batch.push({ entity_key: "bms.meetings", action: "create", payload: {
          id: mid, meeting_id: mid,
          ...meetingPayload,
          created_by: "Current User",
          created_at: now,
          activity_history: [],
        } as never });
      }

      const draftLinks = relationships.participants;
      draftLinks.forEach((link, idx) => {
        const primarySrc = link.selection_sources[0] ?? { type: "individual", source_id: link.user_id, source_label: "Individual" };
        batch.push({ entity_key: "bms.meetingParticipantLinks", action: "create", payload: {
          id: `${mid}-LNK${String(idx + 1).padStart(3, "0")}`,
          meeting_id: mid, user_id: link.user_id,
          participant_type: link.participant_type,
          member_category: link.member_category,
          selection_source_type: primarySrc.type as "individual" | "branch" | "division" | "department" | "group",
          selection_source_id: primarySrc.source_id,
          selection_sources_json: JSON.stringify(link.selection_sources),
          quorum_eligible: link.quorum_eligible,
          voting_eligible: link.voting_eligible,
          is_required: link.is_required,
          ...(typeof link.allow_proxy === "boolean" ? { allow_proxy: link.allow_proxy } : {}),
          attendance_requirement: readAttendanceRequirement(link),
          invitation_status: "pending",
          created_at: now,
        } as never });
      });

      const draftAgendas = relationships.agendas;
      draftAgendas.forEach((e, idx) => {
        // Scoped frozen pins are tentative planning selections until the C15
        // transaction commits actual immutable meetingAgendaLinks.
        if (tenantId && e.approved_version_no !== undefined) return;
        batch.push({ entity_key: "bms.meetingAgendaLinks", action: "create", payload: {
          id: `${mid}-MAL${String(idx + 1).padStart(2, "0")}`,
          meeting_id: mid, agenda_id: e.agenda_id,
          display_order: e.display_order, added_at: now,
          added_by: draftOrg || "Current User",
          ...(e.approved_version_no !== undefined ? { approved_version_no: e.approved_version_no } : {}),
          ...(e.approved_content_sha256 !== undefined ? { approved_content_sha256: e.approved_content_sha256 } : {}),
        } as never });
      });

      (savedSnapshot?.documents ?? [])
        .filter(l => l.source === "additional")
        .forEach(l => batch.push({ entity_key: "bms.meetingDocumentLinks", action: "delete", record_id: l.id }));
      const draftAdditionalDocs = relationships.documents;
      draftAdditionalDocs.forEach((ad, idx) => {
        batch.push({ entity_key: "bms.meetingDocumentLinks", action: "create", payload: {
          id: `${mid}-MDL-D${String(idx + 1).padStart(3, "0")}`,
          meeting_id: mid,
          document_id: ad.doc_id,
          version: ad.version,
          source: "additional",
          display_order: idx + 1,
          added_by: draftOrg || "Current User",
          added_at: now,
        } as never });
      });

      if (tenantId) {
        const createdIds = (entity: string) => batch.filter(op => op.entity_key === entity && op.action === "create")
          .map(op => String(op.payload?.id ?? ""));
        const intent = prepareSubmissionIntent({
          meetingId: mid, tenantId, actorUserId: actorId,
          requestId: pending?.requestId ?? crypto.randomUUID(),
          operations: batch, rawValues: values, currentStep: savedStep.index, templateMetadata: templatePayload,
          childIds: {
            participantLinkIds: createdIds("bms.meetingParticipantLinks"),
            participantIds: createdIds("bms.participants"), rsvpIds: createdIds("bms.rsvp"),
            agendaLinkIds: createdIds("bms.meetingAgendaLinks"),
            documentLinkIds: createdIds("bms.meetingDocumentLinks"),
          },
        });
        await executeDurableMeetingSubmission({
          intent, requireAuthoritativeRpc: true, requireExactReadback: true,
          onVerifyReadback: async frozen => {
            const verified = await readCurrentDraft(draftTarget?.recordId ?? frozen.meetingId, frozen.meetingId, false);
            const body = meetingGovernanceReference(values.committee);
            const verifiedRecord = verified.meeting as unknown as Record<string, unknown>;
            if (verified.tenantId !== tenantId || verifiedRecord.request_id !== frozen.requestId ||
                verifiedRecord.committee !== body.committee || verifiedRecord.governance_body_id !== body.governance_body_id) return false;
            assertDraftRelationshipReadback(verified, relationships, savedStep.index);
            assertMeetingApprovalConfiguration(verified.meeting as unknown as Record<string, unknown>, values);
            return true;
          },
        });
        if (pending) {
          try { clearPendingNewMeetingIdentity(tenantId, actorId, templateScope); }
          catch { toast.warning("The draft was saved, but its local recovery marker could not be cleared."); }
        }
      } else {
        await convayAuth.applyBatch(batch);
      }
      try {
        const verified = await readCurrentDraft(draftTarget?.recordId ?? mid,mid,false);
        assertDraftRelationshipReadback(verified,relationships,savedStep.index);
        assertMeetingApprovalConfiguration(verified.meeting as unknown as Record<string, unknown>, values);
        toast.success(`"${title}" saved as Draft.`);
      } catch (error) {
        toast.warning(error instanceof Error && error.message.includes("write was acknowledged")
          ? error.message : "Draft write acknowledged, but readback could not be verified. Reopen the saved draft before editing.");
      }
      try {
        await Promise.all([registry.refresh?.(), participantLinkRegistry.refresh?.(), agendaLinkRegistry.refresh?.(), meetingDocLinkRegistry.refresh?.()]);
      } catch {
        toast.warning("The draft list could not refresh. Reload to reopen the saved record.");
      }
      return mid;
    },

    lastStepSubmitLabel: "Schedule Meeting",

    // ── Create: saves meeting + all child records ─────────────────────────────
    onRowCreate: async (values) => {
      if (meetingCreateInFlight.current) return false;
      meetingCreateInFlight.current = true;
      try {
      values = { ...values, ...meetingWizardAccess(values,String(values.meeting_id ?? "")) };
      const batch: Array<{ entity_key: string; action: "create" | "update" | "delete"; record_id?: string; payload?: { id?: string; [key: string]: unknown } }> = [];
      const now  = new Date().toISOString();
      const identity = normalizeMeetingIdentity(values);
      const schedule = normalizeMeetingSchedule(values);
      const meetingTitle = identity.meeting_title || "Untitled Meeting";
      const committee = identity.committee;
      const activeTemplateDef = values._template_definition as TemplateBuilderDefinition | undefined;

      const leadership = resolveMeetingLeadership(values, bmsUserRegistry.items);
      const chairpersonId = leadership.ids.chairperson;
      const secretaryId = leadership.ids.secretary;
      const organizerId = leadership.ids.organizer;
      const organizerName = leadership.names.organizer;

      const uniqueRoleHolders = new Set([chairpersonId, secretaryId, organizerId].filter(Boolean));
      if (uniqueRoleHolders.size < [chairpersonId, secretaryId, organizerId].filter(Boolean).length) {
        toast.warning("Warning: one person holds multiple meeting roles. Please verify with your governance policy.");
      }

      const actorUserId = typeof currentUser?.id === "string" ? currentUser.id.trim() : "";
      if (!actorUserId) {
        toast.error("Verify your authenticated user session before scheduling.");
        return false;
      }
      const tplCtxObj =
        values._template_context && typeof values._template_context === "object"
          ? (values._template_context as Record<string, unknown>)
          : undefined;
      const explicitTenantId: string | null =
        typeof values.tenant_id === "string" && values.tenant_id.trim()
          ? values.tenant_id.trim()
          : typeof tplCtxObj?.tenant_id === "string" && tplCtxObj.tenant_id.trim()
            ? tplCtxObj.tenant_id.trim()
            : null;
      const recoveryId = String(values._draft_meeting_id ?? values._pending_meeting_id ?? "").trim();
      if (explicitTenantId && recoveryId) {
        const scope=studioScheduleScope(explicitTenantId,actorUserId,recoveryId);
        if(readDurableActionIntent(scope)){
          // Recover before any planning writes or draft-only status checks.
          const pins=exactStudioSchedulePins(normalizeDraftRelationships(values,!values._draft_meeting_id).agendas);
          const rpcClient=createAgendaStudioRpcClient();
          const capabilities=await rpcClient.probeCapabilities(explicitTenantId+"::"+actorUserId,{tenantId:explicitTenantId});
          await finalizeStudioSchedule({scope,pins,rpcClient,capabilities,
            readDraft:()=>readCurrentDraft(recoveryId,recoveryId,false),
            readScheduled:()=>readCurrentDraft(recoveryId,recoveryId,false,"scheduled"),
            refresh:async()=>{await Promise.all([agendaLinkRegistry.refresh?.(),registry.refresh?.()]);}});
          clearPendingNewMeetingIdentity(explicitTenantId,actorUserId,{
            templateId:typeof tplCtxObj?.template_id==="string"?tplCtxObj.template_id:undefined,
            templateRevision:Number(tplCtxObj?.template_revision)||undefined});
          toast.success("The original meeting scheduling request was verified.");
          if(values.create_board_pack_draft===true||values.create_board_pack_draft==="true"||values.create_availability_poll_on_save===true||values.create_availability_poll_on_save==="true")
            toast.warning("Check the Board Pack and availability poll register before recreating any optional items.");
          return true;
        }
      }

      const approvalBlocker = meetingApprovalSchedulingBlocker(values);
      if (approvalBlocker) {
        toast.error(approvalBlocker);
        return false;
      }

      const existingDraftId = String(values._draft_meeting_id ?? "");
      const currentDraftTarget = resolveMeetingDraftTarget(existingDraftId, registry.items);
      const relationships = normalizeDraftRelationships(values, !values._draft_meeting_id);
      if (explicitTenantId && relationships.agendas.some(e=>e.approved_version_no!==undefined) &&
          (agendaTenant!==explicitTenantId || currentCatalog?.state!=="ready")) {
        toast.error("Load the approved agenda catalog in this company before scheduling.");
        return false;
      }
      const draftLinksRaw = relationships.participants;
      const agendaEntriesParsed = parseOptionalMeetingAgendas(JSON.stringify(relationships.agendas));
      const agendaEntriesRaw = relationships.agendas;
      const additionalDocsRaw = relationships.documents;
      const documentPlan = buildMeetingDocumentPlan(agendaEntriesRaw,additionalDocsRaw,wizardAgendas,agendaDocLinkRegistry.items,documentRegistry.items,documentVersionRegistry.items,draftLinksRaw);

      {
        const blockers: string[] = [];
        const tplFieldKeys = activeTemplateDef
          ? new Set(activeTemplateDef.steps.flatMap(s => collectStepFields(s).map(f => f.key)))
          : null;
        const hasCoreDetails = !tplFieldKeys || tplFieldKeys.has("meeting_title") || tplFieldKeys.has("meeting_date");
        const hasLeadershipFields = !tplFieldKeys || tplFieldKeys.has("chairperson") || tplFieldKeys.has("secretary") || tplFieldKeys.has("organizer");
        const hasParticipantStep = !activeTemplateDef || activeTemplateDef.steps.some(s => s.componentId === "participant_selector");
        const hasAgendaStep = !activeTemplateDef || activeTemplateDef.steps.some(s => s.componentId === "agenda_document_selector");
        const hasAccessStep = !activeTemplateDef || activeTemplateDef.steps.some(s => s.componentId === "mode_quorum_panel");

        if (hasCoreDetails) {
          blockers.push(...validateMeetingIdentity(identity));
          blockers.push(...validateMeetingSchedule(schedule));
          const body = govRegistry.items.find(b => b.id === committee || b.body_id === committee || b.body_name === committee);
          if (body && (body as {status?: string}).status && (body as {status?: string}).status !== "Active")
            blockers.push(`Governance body "${body.body_name}" is not active`);
        }

        if (hasLeadershipFields) {
          blockers.push(...leadership.missing.map(role => `${meetingLeadershipLabel(role)} must be selected from active registered users`));
        }

        if (hasParticipantStep) {
          const quorumEligible = draftLinksRaw.filter(l => l.quorum_eligible).length;
          const requiredParticipants = draftLinksRaw.filter(l => l.is_required).length;
          if (hasLeadershipFields) blockers.push(...validateLeadershipRoster(draftLinksRaw, leadership));
          if (hasInvalidAttendanceRequirement(draftLinksRaw)) blockers.push("Correct invalid attendance requirements");
          if (draftLinksRaw.length === 0)  blockers.push("At least one participant is required");
          if (requiredParticipants === 0)  blockers.push("At least one required participant must be assigned");
          if (quorumEligible === 0)        blockers.push("At least one quorum-eligible participant is required");
        }

        if (hasAgendaStep) {
          blockers.push(...validateOptionalMeetingAgendas(agendaEntriesParsed, wizardAgendas));
          blockers.push(...documentPlan.errors);
          if (documentPlan.accessConflicts > 0) blockers.push("Resolve role-based document access conflicts before scheduling");
        }

        if (hasAccessStep) {
          blockers.push(...meetingAccessBlockers(values));
        }

        if (activeTemplateDef) {
          const seenBlockers = new Set(blockers);
          const depBlockers = validateTemplateWorkflowDependencies(activeTemplateDef, values, {
            activeGovernanceIds: new Set(
              govRegistry.items
                .filter(g => !g.status || g.status === "Active")
                .flatMap(g => [g.id, g.body_id, g.body_name].filter(Boolean) as string[]),
            ),
            activeUserIds: new Set(bmsUserRegistry.items.map(u => u.id)),
            participantLinks: draftLinksRaw,
          });
          for (const dep of depBlockers) {
            if (!seenBlockers.has(dep.label)) {
              seenBlockers.add(dep.label);
              blockers.push(dep.label);
            }
          }
          const visibleCustomKeys = resolveVisibleTemplateFieldKeys(activeTemplateDef, values);
          for (const step of activeTemplateDef.steps) {
            for (const field of collectStepFields(step)) {
              const customErr = validateCustomFieldValue(field, values, visibleCustomKeys);
              if (customErr && !seenBlockers.has(customErr)) {
                seenBlockers.add(customErr);
                blockers.push(customErr);
              }
            }
          }
        }

        if (blockers.length > 0) {
          toast.error(`Cannot schedule: ${blockers[0]}${blockers.length > 1 ? ` (+${blockers.length - 1} more)` : ""}`);
          return false;
        }
      }

      const draftTarget = currentDraftTarget;
      const savedSnapshot = draftTarget ? await readCurrentDraft(draftTarget.recordId,draftTarget.meetingId) : undefined;
      if (savedSnapshot) {
        if (savedSnapshot.tenantId !== explicitTenantId) {
          toast.error("The saved draft belongs to a different company context. Reopen it.");
          return false;
        }
        assertResumedDraftRevision(savedSnapshot,values.draft_revision);
        const persistedBlocker = meetingApprovalSchedulingBlocker(
          values,
          savedSnapshot.meeting as unknown as Record<string, unknown>,
        );
        if (persistedBlocker) {
          toast.error(persistedBlocker);
          return false;
        }
      }
      const pendingNewMeetingId =
        typeof values._pending_meeting_id === "string" && values._pending_meeting_id.trim()
          ? values._pending_meeting_id.trim()
          : "";
      const newId = draftTarget?.meetingId ?? (pendingNewMeetingId || generateId("MTG", registry.items.map(m => m.meeting_id)));

      const templatePayload: Record<string, unknown> = {};
      if (values._template_context && typeof values._template_context === "object") {
        const ctx = values._template_context as Record<string, unknown>;
        const ctxId = typeof ctx.template_id === "string" ? ctx.template_id.trim() : "";
        const ctxRev = Number(ctx.template_revision);
        if (activeTemplateDef && (!ctxId || !Number.isSafeInteger(ctxRev) || ctxRev < 1)) {
          toast.error("Meetings scheduled from a template require an immutable template ID and revision.");
          return false;
        }
        if (ctxId) templatePayload.template_id = ctxId;
        if (ctx.template_key) templatePayload.template_key = ctx.template_key;
        if (Number.isSafeInteger(ctxRev) && ctxRev >= 1) templatePayload.template_revision = ctxRev;
        if (ctx.template_title) templatePayload.template_title = ctx.template_title;
        if (ctx.template_snapshot_json) templatePayload.template_snapshot_json = ctx.template_snapshot_json;
      } else if (activeTemplateDef) {
        toast.error("Meetings scheduled from a template require explicit template metadata and revision.");
        return false;
      }
      if (activeTemplateDef) {
        const customAns = filterVisibleCustomAnswers(activeTemplateDef, values);
        templatePayload.custom_fields_json = JSON.stringify(customAns);
      }

      const resolvedRequestId =
        typeof values._request_id === "string" && values._request_id.trim()
          ? values._request_id.trim()
          : crypto.randomUUID();

      const hasStudioAgendaSelection = agendaEntriesRaw.some((entry) => {
        const matchedRoot = wizardAgendas.find(
          (a) => a.id === entry.agenda_id || a.agenda_id === entry.agenda_id,
        );
        return Boolean(
          entry.approved_version_no !== undefined ||
            (typeof entry.approved_content_sha256 === "string" && entry.approved_content_sha256.trim()) ||
            (typeof (entry as { snapshot_sha256?: string }).snapshot_sha256 === "string" &&
              (entry as { snapshot_sha256?: string }).snapshot_sha256!.trim()) ||
            (matchedRoot && isStudioManagedAgendaTree(matchedRoot, wizardAgendas)),
        );
      });
      // C15 non-final planning draft invariant: when Studio agendas require atomic RPC binding,
      // persist the meeting strictly as non-final "Draft" first and NEVER prematurely claim "Scheduled".
      // The existing draft identity is the update target, not the final lifecycle.
      // All configured and persisted sign-off checks above must pass before this transition.
      const effectiveApprovalStatus = hasStudioAgendaSelection ? "Draft" : "Scheduled";

      const meetingCorePayload = {
        ...identity,
        ...meetingGovernanceReference(identity.committee),
        ...schedule,
        mode:          String(values.mode ?? "Physical"),
        venue:         String(values.venue ?? ""),
        virtual_platform: ["Virtual", "Hybrid"].includes(String(values.mode ?? "")) ? "LiveKit" : "",
        virtual_link:  ["Virtual", "Hybrid"].includes(String(values.mode ?? "")) ? liveMeetingUrl(newId) ?? "" : "",
        financial_year: String(new Date().getFullYear() + "-" + (new Date().getFullYear() + 1)),
        ...meetingLeadershipPayload(leadership),
        language:      "English",
        priority:      "Normal",
        ...meetingContextPayload(values, "Confidential"),
        ...extractPlanningMetadataFields(values),
        ...(values.invitation_date !== undefined ? { invitation_date: String(values.invitation_date ?? "") } : {}),
        ...(values.rsvp_deadline !== undefined ? { rsvp_deadline: String(values.rsvp_deadline ?? "") } : {}),
        ...(values.board_pack_date !== undefined ? { board_pack_date: String(values.board_pack_date ?? "") } : {}),
        ...templatePayload,
        approval_status: effectiveApprovalStatus,
        status: effectiveApprovalStatus,
        ...(explicitTenantId ? {draft_agenda_pins_json:JSON.stringify(hasStudioAgendaSelection ? relationships.agendas.filter(e=>e.approved_version_no!==undefined) : [])} : {}),
        quorum_forecast: "Pending",
        readiness:       "In Preparation",
        participant_count: "0",
        agenda_count:    "0",
        document_count:  "0",
        request_id:      resolvedRequestId,
        updated_at:      now,
      };

      if (draftTarget && savedSnapshot) {
        batch.push({ entity_key: "bms.meetings", action: "update", record_id: draftTarget.recordId, payload: meetingCorePayload });
        // Reconcile the freshly read canonical child records, not stale cache rows.
        savedSnapshot.participants.forEach(l => batch.push({ entity_key: "bms.meetingParticipantLinks", action: "delete", record_id: l.id }));
        participantRegistry.items.filter(l => l.meeting_id === newId && (!explicitTenantId || entityWorkspace(l)===explicitTenantId)).forEach(l => batch.push({ entity_key: "bms.participants", action: "delete", record_id: l.id }));
        rsvpRegistry.items.filter(l => l.meeting_id === newId && (!explicitTenantId || entityWorkspace(l)===explicitTenantId)).forEach(l => batch.push({ entity_key: "bms.rsvp", action: "delete", record_id: l.id }));
        savedSnapshot.agendas.forEach(l => batch.push({ entity_key: "bms.meetingAgendaLinks", action: "delete", record_id: l.id }));
        savedSnapshot.documents.forEach(l => batch.push({ entity_key: "bms.meetingDocumentLinks", action: "delete", record_id: l.id }));
      } else {
        batch.push({ entity_key: "bms.meetings", action: "create", payload: {
          id: newId, meeting_id: newId,
          ...meetingCorePayload,
          created_by: "Current User",
          created_at: now,
          activity_history: [],
        } as never });
      }

      const deterministicChildIds: DeterministicChildIds = {
        participantLinkIds: [],
        participantIds: [],
        rsvpIds: [],
        agendaLinkIds: [],
        documentLinkIds: [],
      };

      // Participants — canonical via participant_links_json (already parsed above)
      const seenUserIds = new Set<string>();
      draftLinksRaw.forEach((link, idx) => {
        if (!link.user_id || seenUserIds.has(link.user_id)) return;
        seenUserIds.add(link.user_id);

        // Canonical link record
        const linkId = `${newId}-LNK${String(idx + 1).padStart(3, "0")}`;
        deterministicChildIds.participantLinkIds.push(linkId);
        const primarySource = link.selection_sources[0] ?? { type: "individual", source_id: link.user_id, source_label: "Individual" };
        batch.push({ entity_key: "bms.meetingParticipantLinks", action: "create", payload: {
          id: linkId,
          meeting_id: newId,
          user_id: link.user_id,
          participant_type: link.participant_type,
          member_category: link.member_category,
          selection_source_type: primarySource.type as "individual" | "branch" | "division" | "department" | "group",
          selection_source_id: primarySource.source_id,
          selection_sources_json: JSON.stringify(link.selection_sources),
          quorum_eligible: link.quorum_eligible,
          voting_eligible: link.voting_eligible,
          is_required: link.is_required,
          ...(typeof link.allow_proxy === "boolean" ? { allow_proxy: link.allow_proxy } : {}),
          attendance_requirement: readAttendanceRequirement(link),
          invitation_status: "pending",
          created_at: now,
        } as never });

        // Adapter: legacy MeetingParticipant for RSVP / Live Meeting compatibility
        const pId = `${newId}-P${String(idx + 1).padStart(3, "0")}`;
        deterministicChildIds.participantIds.push(pId);
        batch.push({ entity_key: "bms.participants", action: "create", payload: {
          id: pId, participant_id: pId,
          meeting_id: newId, meeting_title: meetingTitle,
          name: link.user_name, designation: link.user_designation,
          organization: link.org_path || committee,
          role: link.participant_type,
          attendance_requirement: readAttendanceRequirement(link),
          email: "", phone: "",
          rsvp_status: "Pending", attendance_status: "Not Yet",
          joined_at: "", left_at: "", proxy_for: "",
          conflict_declared: "No", created_at: now,
          quorum_eligible: link.quorum_eligible ? "Yes" : "No",
          voting_eligible: link.voting_eligible ? "Yes" : "No",
          user_id: link.user_id,
        } as never });

        // RSVP record
        const rId = `${newId}-RSV${String(idx + 1).padStart(3, "0")}`;
        deterministicChildIds.rsvpIds.push(rId);
        batch.push({ entity_key: "bms.rsvp", action: "create", payload: {
          id: rId, rsvp_id: rId,
          meeting_id: newId, meeting_title: meetingTitle,
          participant_id: pId, participant_name: link.user_name,
          response: "Pending", response_date: "",
          decline_reason: "", proxy_nominee: "", notes: "",
          created_at: now,
        } as never });
      });

      // ── Agenda links (canonical via selected_agenda_ids_json — already parsed above) ─
      const agendaEntries = agendaEntriesRaw;
      const seenAgendaIds = new Set<string>();
      const expectedAgendaLinksById = new Map<
        string,
        { agendaId: string; displayOrder: number; versionNo?: number; sha256?: string }
      >();
      const studioAgendaBindings: Array<{
        agendaId: string;
        root: (typeof wizardAgendas)[number];
        versionNo: number;
        sha256: string;
        displayOrder: number;
      }> = [];
      for (let idx = 0; idx < agendaEntries.length; idx += 1) {
        const entry = agendaEntries[idx];
        if (seenAgendaIds.has(entry.agenda_id)) {
          if (hasStudioAgendaSelection) {
            toast.error("Duplicate agenda selection detected. Remove duplicate agendas before binding.");
            return false;
          }
          continue;
        }
        seenAgendaIds.add(entry.agenda_id);
        const pinnedVersionNo = entry.approved_version_no;
        const contentSha =
          typeof entry.approved_content_sha256 === "string"
            ? entry.approved_content_sha256.trim()
            : "";
        const snapshotSha =
          typeof (entry as { snapshot_sha256?: string }).snapshot_sha256 === "string"
            ? (entry as { snapshot_sha256?: string }).snapshot_sha256!.trim()
            : "";
        if (contentSha && snapshotSha && contentSha.toLowerCase() !== snapshotSha.toLowerCase()) {
          toast.error("Conflicting agenda version hash pin detected. Re-select the approved agenda before scheduling.");
          return false;
        }
        const pinnedSha256 = contentSha || snapshotSha || undefined;
        const matchedRoot = wizardAgendas.find(
          (a) => a.id === entry.agenda_id || a.agenda_id === entry.agenda_id,
        );
        const isStudioAgenda = Boolean(
          pinnedVersionNo !== undefined ||
            pinnedSha256 !== undefined ||
            (matchedRoot && isStudioManagedAgendaTree(matchedRoot, wizardAgendas)),
        );
        if (isStudioAgenda) {
          if (!matchedRoot) {
            toast.error(`Studio agenda (${entry.agenda_id}) is unavailable. Refresh agendas before scheduling.`);
            return false;
          }
          const hasPinInput =
            pinnedVersionNo !== undefined || Boolean(contentSha) || Boolean(snapshotSha);
          const bindSelection = selectBindableApprovedAgendaVersion(
            matchedRoot,
            undefined,
            hasPinInput
              ? {
                  pinnedVersionNo,
                  pinnedContentSha256: contentSha || undefined,
                  pinnedSnapshotSha256: snapshotSha || undefined,
                  requireBoundPin: true,
                }
              : undefined,
          );
          if (!bindSelection.eligible) {
            toast.error(bindSelection.reason);
            return false;
          }
          studioAgendaBindings.push({
            agendaId: bindSelection.candidate.rootId,
            root: matchedRoot,
            versionNo: bindSelection.candidate.approvedVersionNo,
            sha256: bindSelection.candidate.approvedContentSha256,
            displayOrder: entry.display_order,
          });
          continue;
        }
        const linkId = `${newId}-MAL${String(idx + 1).padStart(2, "0")}`;
        deterministicChildIds.agendaLinkIds.push(linkId);
        expectedAgendaLinksById.set(linkId, {
          agendaId: entry.agenda_id,
          displayOrder: entry.display_order,
        });
        batch.push({ entity_key: "bms.meetingAgendaLinks", action: "create", payload: {
          id: linkId,
          meeting_id: newId,
          agenda_id: entry.agenda_id,
          display_order: entry.display_order,
          added_at: now,
          added_by: organizerName || "Current User",
        } as never });
      }

      // ── Document links: exactly the same plan shown in Review ──────────────────
      const expectedDocLinksById = new Map<
        string,
        { documentId: string; version: string; documentVersionId?: string; displayOrder: number }
      >();
      documentPlan.documents.forEach(({document_name,confidentiality,...link}) => {
        const docLinkId = `${newId}-MDL${String(link.display_order).padStart(3,"0")}`;
        deterministicChildIds.documentLinkIds.push(docLinkId);
        expectedDocLinksById.set(docLinkId, {
          documentId: link.document_id,
          version: link.version,
          documentVersionId: link.document_version_id,
          displayOrder: link.display_order,
        });
        batch.push({ entity_key: "bms.meetingDocumentLinks", action: "create", payload: {
          id: docLinkId,
          meeting_id:newId, ...link, added_by:organizerName || "Current User", added_at:now,
        } as never });
      });

      // Durable actor-scoped submission intent & capability-gated execution (SQL-01 Integration)

      // Fail closed BEFORE any meeting/child write if Studio agendas require atomic C15 RPC binding that is unavailable.
      let studioRpcClient: ReturnType<typeof createAgendaStudioRpcClient> | null = null;
      let studioCapabilities: Awaited<ReturnType<ReturnType<typeof createAgendaStudioRpcClient>["probeCapabilities"]>> | null = null;
      if (studioAgendaBindings.length > 0) {
        if(!explicitTenantId || (savedSnapshot && savedSnapshot.tenantId!==explicitTenantId)){
          toast.error("Exact authorized company scope is required for Studio scheduling.");return false;
        }
        if(deterministicChildIds.agendaLinkIds.length || savedSnapshot?.agendas.some(l=>l.approved_version_no!==undefined)){
          toast.error("Existing frozen pins or mixed legacy and Studio links cannot be replaced by this scheduling transaction.");return false;
        }
        exactStudioSchedulePins(agendaEntriesRaw);
        if(!["false","no","0","off"].includes(String(values.require_pre_schedule_signoff ?? "").trim().toLowerCase())){
          toast.error("Confirm the existing no-pre-schedule-sign-off configuration before atomic scheduling.");return false;
        }
        studioRpcClient = createAgendaStudioRpcClient();
        studioCapabilities = await studioRpcClient.probeCapabilities(
          `${explicitTenantId}::${actorUserId}`, {tenantId:explicitTenantId},
        );
        if (!studioCapabilities.rpcAvailable || !studioCapabilities.c15MeetingBindSetAvailable || !studioCapabilities.c15MeetingScheduleAvailable) {
          toast.error(
            "Atomic approved Studio agenda scheduling is unavailable on this backend environment. Direct link bypass is disabled.",
          );
          return false;
        }
      }

      // The scoped receipt contract requires the meeting operation first.
      // Updating matching existing children avoids erasing retained identities
      // after the parent leaves Draft and its retention origin is frozen.
      const sameWorkspace = (row: object) => !savedSnapshot || entityWorkspace(row)===savedSnapshot.tenantId;
      const existingChildren = savedSnapshot ? [
        ...savedSnapshot.participants.map(row=>({entity_key:"bms.meetingParticipantLinks",record_id:row.id,payload:row as unknown as Record<string,unknown>})),
        ...participantRegistry.items.filter(row=>row.meeting_id===newId && sameWorkspace(row)).map(row=>({entity_key:"bms.participants",record_id:row.id,payload:row as unknown as Record<string,unknown>})),
        ...rsvpRegistry.items.filter(row=>row.meeting_id===newId && sameWorkspace(row)).map(row=>({entity_key:"bms.rsvp",record_id:row.id,payload:row as unknown as Record<string,unknown>})),
        ...savedSnapshot.agendas.map(row=>({entity_key:"bms.meetingAgendaLinks",record_id:row.id,payload:row as unknown as Record<string,unknown>})),
        ...savedSnapshot.documents.map(row=>({entity_key:"bms.meetingDocumentLinks",record_id:row.id,payload:row as unknown as Record<string,unknown>})),
      ] : [];
      const submissionBatch = savedSnapshot && explicitTenantId
        ? reconcileSavedDraftChildren(batch,existingChildren) : batch;
      const intent = prepareSubmissionIntent({
        meetingId: newId,
        tenantId: explicitTenantId,
        actorUserId,
        requestId: resolvedRequestId,
        operations: submissionBatch,
        childIds: deterministicChildIds,
        rawValues: values,
        templateMetadata: templatePayload,
      });

      await executeDurableMeetingSubmission({
        intent,
        requireAuthoritativeRpc: Boolean(explicitTenantId) || studioAgendaBindings.length > 0,
        requireExactReadback: Boolean(explicitTenantId),
        onRefreshRegistries: async () => {
          await Promise.all([
            registry.refresh?.(), participantLinkRegistry.refresh?.(),
            participantRegistry.refresh?.(), rsvpRegistry.refresh?.(),
            agendaLinkRegistry.refresh?.(), meetingDocLinkRegistry.refresh?.(),
          ]);
        },
        onVerifyReadback: async (frozenIntent) => {
          const verified = await readCurrentDraft(
            draftTarget?.recordId ?? frozenIntent.meetingId,
            frozenIntent.meetingId,
            false,
            effectiveApprovalStatus === "Scheduled" ? "scheduled" : "draft",
          );
          const verifiedMeeting = verified.meeting as unknown as Record<string, unknown>;
          if (
            verifiedMeeting.meeting_id !== frozenIntent.meetingId ||
            verifiedMeeting.approval_status !== effectiveApprovalStatus ||
            verifiedMeeting.status !== effectiveApprovalStatus ||
            verified.tenantId !== frozenIntent.tenantId ||
            (explicitTenantId !== null && (verifiedMeeting.committee !== identity.committee ||
              verifiedMeeting.governance_body_id !== identity.committee)) ||
            ((frozenIntent.tenantId !== null || verifiedMeeting.request_id !== undefined) &&
              verifiedMeeting.request_id !== frozenIntent.requestId) ||
            ((activeTemplateDef || frozenIntent.templateMetadata?.template_id) &&
              !matchesFrozenTemplateReadback(verifiedMeeting, frozenIntent.templateMetadata))
          ) {
            return false;
          }

          const sameIdSet = (actual: string[], expected: string[]) =>
            actual.length === expected.length &&
            JSON.stringify([...actual].sort()) === JSON.stringify([...expected].sort());

          if (
            !sameIdSet(verified.participants.map(p => p.id), frozenIntent.childIds.participantLinkIds) ||
            !sameIdSet(verified.agendas.map(a => a.id), frozenIntent.childIds.agendaLinkIds) ||
            !sameIdSet(verified.documents.map(d => d.id), frozenIntent.childIds.documentLinkIds)
          ) {
            return false;
          }

          for (const [linkId, expectedAgenda] of expectedAgendaLinksById.entries()) {
            const persistedLink = verified.agendas.find(a => a.id === linkId);
            if (
              !persistedLink ||
              persistedLink.meeting_id !== frozenIntent.meetingId ||
              persistedLink.agenda_id !== expectedAgenda.agendaId ||
              persistedLink.display_order !== expectedAgenda.displayOrder
            ) {
              return false;
            }
          }

          for (const [docLinkId, expectedDoc] of expectedDocLinksById.entries()) {
            const persistedDoc = verified.documents.find(d => d.id === docLinkId);
            if (
              !persistedDoc ||
              persistedDoc.meeting_id !== frozenIntent.meetingId ||
              persistedDoc.document_id !== expectedDoc.documentId ||
              persistedDoc.display_order !== expectedDoc.displayOrder ||
              persistedDoc.version !== expectedDoc.version ||
              (expectedDoc.documentVersionId !== undefined &&
                persistedDoc.document_version_id !== expectedDoc.documentVersionId)
            ) {
              return false;
            }
          }

          if (
            frozenIntent.childIds.participantIds.length > 0 ||
            frozenIntent.childIds.rsvpIds.length > 0
          ) {
            const tenantFilter =
              verified.tenantId === null ? "is.null" : "eq." + verified.tenantId;
            const readLegacyIds = async (entityKey: string) => {
              const params = new URLSearchParams({
                select: "record_id,payload",
                entity_key: "eq." + entityKey,
                "payload->>meeting_id": "eq." + frozenIntent.meetingId,
                tenant_id: tenantFilter,
                order: "record_id.asc",
              });
              const res = await convayAuth.authenticatedRequest("/rest/v1/convay_entity_records?" + params.toString());
              if (!res.ok) return null;
              const rows: unknown = await res.json().catch(() => null);
              if (!Array.isArray(rows)) return null;
              return rows.map((r: { record_id?: unknown }) => String(r.record_id ?? ""));
            };
            const [persistedPIds, persistedRIds] = await Promise.all([
              readLegacyIds("bms.participants"),
              readLegacyIds("bms.rsvp"),
            ]);
            if (
              !persistedPIds ||
              !persistedRIds ||
              !sameIdSet(persistedPIds, frozenIntent.childIds.participantIds) ||
              !sameIdSet(persistedRIds, frozenIntent.childIds.rsvpIds)
            ) {
              return false;
            }
          }

          return true;
        },
      });

      // Finalize the exact ordered pins and Scheduled state in one authorized SQL transaction.
      if (studioAgendaBindings.length > 0 && studioRpcClient && studioCapabilities && explicitTenantId) {
        const scope=studioScheduleScope(explicitTenantId,actorUserId,newId);
        await finalizeStudioSchedule({scope,pins:exactStudioSchedulePins(agendaEntriesRaw),rpcClient:studioRpcClient,capabilities:studioCapabilities,
          readDraft:()=>readCurrentDraft(newId,newId,false),
          readScheduled:()=>readCurrentDraft(newId,newId,false,"scheduled"),
          refresh:async()=>{await Promise.all([agendaLinkRegistry.refresh?.(),registry.refresh?.()]);}});
        toast.success("Approved Studio agenda set bound and meeting scheduled.");
      }

      if (!draftTarget) {
        clearPendingNewMeetingIdentity(explicitTenantId, actorUserId, {
          templateId: typeof tplCtxObj?.template_id === "string" ? tplCtxObj.template_id : undefined,
          templateRevision: Number(tplCtxObj?.template_revision) || undefined,
        });
      }

      if (values.create_board_pack_draft === true || values.create_board_pack_draft === "true") {
        const accessSnapshot = readAccessSnapshot();
        if (!hasAccess("pack_create", accessSnapshot)) {
          toast.warning(
            "Meeting scheduled, but you do not have permission (pack_create) to create the Board Pack draft automatically.",
          );
        } else {
          try {
            const existingResult = await convayAuth.registry<{ id: string; pack_id: string; related_meeting?: string }>(
              "bms.boardpacks",
              "list",
            );
            const packRecordId = `${newId}-BPK`;
            const existingPacks = existingResult.records.map((r) => r.payload);
            const alreadyExists = existingPacks.some(
              (p) => p.id === packRecordId || p.related_meeting === newId,
            );
            if (!alreadyExists) {
              if (explicitTenantId) {
                await boardPackLifecycleService.createPack({
                  tenantId: explicitTenantId,
                  meetingId: newId,
                  packTitle: String(values.board_pack_title ?? "").trim() || `${meetingTitle} Board Pack`,
                  changeSummary: String(values.pack_change_summary ?? "").trim(),
                  publicationDate: String(values.board_pack_date ?? "").trim(),
                  ackRequired: values.pack_ack_required === true || values.pack_ack_required === "true",
                  reviewDeadline: String(values.pack_ack_deadline ?? "").trim(),
                  confidentiality: String(values.confidentiality ?? "Confidential"),
                });
                await boardPackRegistry.refresh?.();
              } else {
                const actorDisplay = currentUser?.name || currentUser?.email || actorUserId;
                const packDraft = assembleBoardPackDraft(
                  {
                    pack_title:
                      String(values.board_pack_title ?? "").trim() || `${meetingTitle} Board Pack`,
                    meeting_id: newId,
                    committee,
                    version: "V1",
                    publication_date: String(values.board_pack_date ?? "").trim(),
                    change_summary: String(values.pack_change_summary ?? "").trim(),
                    auto_version: false,
                    include_notice:
                      values.pack_include_notice !== false && values.pack_include_notice !== "false",
                    include_minutes:
                      values.pack_include_previous_minutes !== false &&
                      values.pack_include_previous_minutes !== "false",
                    include_matters:
                      values.pack_include_matters !== false && values.pack_include_matters !== "false",
                    confidentiality: String(values.confidentiality ?? "Confidential"),
                    review_deadline: String(values.pack_ack_deadline ?? "").trim(),
                    ack_required:
                      values.pack_ack_required === true || values.pack_ack_required === "true",
                  },
                  [
                    {
                      meeting_id: newId,
                      meeting_title: meetingTitle,
                      committee,
                      meeting_date: schedule.meeting_date,
                    },
                  ],
                  existingPacks,
                  packRecordId,
                  actorDisplay,
                  new Date(),
                );
                const addedPack = await boardPackRegistry.add(packDraft as never);
                if (!addedPack) {
                  throw new Error("Board pack draft creation was not confirmed.");
                }
                await boardPackRegistry.refresh?.();
              }
            }
          } catch (packErr) {
            toast.warning(
              packErr instanceof Error
                ? `Meeting scheduled, but Board Pack draft could not be created: ${packErr.message}`
                : "Meeting scheduled, but Board Pack draft could not be created.",
            );
          }
        }
      }
      if (values.create_availability_poll_on_save === true || values.create_availability_poll_on_save === "true") {
        const accessSnapshot = readAccessSnapshot();
        if (!hasAccess("mtg_poll", accessSnapshot)) {
          toast.warning(
            "Meeting scheduled, but you do not have permission (mtg_poll) to open an availability poll automatically.",
          );
        } else {
          try {
            const proposedDates = [
              values.candidate_slot_1,
              values.candidate_slot_2,
              values.candidate_slot_3,
            ]
              .map((v) => String(v ?? "").trim())
              .filter(Boolean)
              .join(", ");
            if (proposedDates) {
              const pId = generateId("POL", availabilityPollRegistry.items.map((p) => p.poll_id));
              const pollCreated = await availabilityPollRegistry.add({
                id: pId,
                poll_id: pId,
                poll_title: String(values.availability_poll_title ?? "").trim() || `${meetingTitle} — Availability Poll`,
                related_meeting_id: newId,
                related_meeting_title: meetingTitle,
                time_zone: schedule.time_zone || "Asia/Dhaka (GMT+6)",
                response_deadline: String(values.availability_deadline ?? "").trim(),
                allow_multiple: "Yes",
                allow_comments: "Yes",
                proposed_dates: proposedDates,
                participants: String(seenUserIds.size),
                best_option: "Pending responses",
                total_responses: "0",
                approval_status: "Open",
                created_by: organizerName || currentUser?.name || actorUserId,
                created_at: now,
              } as never);
              if (!pollCreated) {
                throw new Error("Availability poll creation was not confirmed.");
              }
              await availabilityPollRegistry.refresh?.();
            }
          } catch (pollErr) {
            toast.warning(
              pollErr instanceof Error
                ? `Meeting scheduled, but availability poll could not be opened: ${pollErr.message}`
                : "Meeting scheduled, but availability poll could not be opened.",
            );
          }
        }
      }
      return true;
      } finally {
        meetingCreateInFlight.current = false;
      }
    },

    // ── Update: syncs core meeting fields back to registry ────────────────────
    onRowUpdate: (id, values) => {
      const existingMeeting = registry.items.find(meeting => meeting.id === id || meeting.meeting_id === id);
      const submittedValues = mergeMeetingUpdateValues(existingMeeting, values);
      const identity = normalizeMeetingIdentity(submittedValues);
      const schedule = normalizeMeetingSchedule(submittedValues);
      // Preserve unrelated edits to legacy meetings; validate the complete
      // schedule whenever the submitted edit actually changes a schedule field.
      const scheduleChanged = (["meeting_date", "start_time", "end_time", "time_zone"] as const)
        .some(key => Object.prototype.hasOwnProperty.call(values, key)
          && String(values[key] ?? "").trim() !== String(existingMeeting?.[key] ?? "").trim());
      if (scheduleChanged) {
        const scheduleErrors = validateMeetingSchedule(schedule);
        if (scheduleErrors.length > 0) {
          toast.error(`Cannot save changes. ${scheduleErrors[0]}`);
          return false;
        }
      }
      const leadership = resolveMeetingLeadership(submittedValues, bmsUserRegistry.items);
      if (leadership.missing.length > 0) {
        toast.error(`Cannot save changes. Select active registered users for ${leadership.missing.map(meetingLeadershipLabel).join(", ")}.`);
        return false;
      }
      const accessErrors = meetingUpdateAccessBlockers(existingMeeting ? { ...existingMeeting } : undefined, values);
      if (accessErrors.length > 0) {
        toast.error(`Cannot save changes. ${accessErrors[0]}`);
        return false;
      }
      return registry.update(id, {
        ...identity,
        ...meetingGovernanceReference(identity.committee),
        ...schedule,
        mode:                String(submittedValues.mode             ?? ""),
        venue:               String(submittedValues.venue            ?? ""),
        virtual_platform:    ["Virtual", "Hybrid"].includes(String(submittedValues.mode ?? "")) ? "LiveKit" : "",
        virtual_link:        ["Virtual", "Hybrid"].includes(String(submittedValues.mode ?? ""))
          ? liveMeetingUrl(String(existingMeeting?.meeting_id ?? existingMeeting?.id ?? id)) ?? "" : "",
        ...meetingLeadershipPayload(leadership),
        ...meetingContextPayload(submittedValues, existingMeeting?.confidentiality ?? ""),
        rsvp_deadline:       String(submittedValues.rsvp_deadline     ?? ""),
        invitation_date:     String(submittedValues.invitation_date   ?? ""),
        board_pack_date:     String(submittedValues.board_pack_date   ?? ""),
        updated_at:          new Date().toISOString(),
      } as never);
    },
  };

  const handleResumePendingSession = async (pending: PendingNewMeetingIdentity) => {
    const scopeKey = `${pending.tenantId ?? "__global__"}:${pending.templateId ?? "__default__"}:${pending.templateRevision ?? 0}`;
    setResumingPendingKey(scopeKey);
    try {
      let hydratedDef: TemplateBuilderDefinition;
      if (pending.templateId && pending.templateRevision) {
        const pinned = await readManagedTemplate(pending.templateId, pending.templateRevision);
        if (pinned.id !== pending.templateId || pinned.revision !== pending.templateRevision) {
          throw new Error("Immutable template revision mismatch during pending setup recovery.");
        }
        hydratedDef = hydrateFromSqlDefinition(pinned.definition);
      } else {
        hydratedDef = buildClassicBoardMeetingDefinition();
      }
      const intent = getSubmissionIntent(pending.tenantId, pending.actorUserId, pending.meetingId);
      const restoredVals = extractRestorableFormValues(intent) ?? extractRestorableFormValues(pending) ?? {};
      const restoredStep = intent?.currentStep ?? pending.currentStep ?? 0;
      setDynamicWizardState({
        open: true,
        definition: hydratedDef,
        templateMeta: {
          templateId: pending.templateId,
          templateKey: pending.templateKey,
          templateTitle: pending.templateTitle || "Meeting Setup",
          templateRevision: pending.templateRevision,
          tenantId: pending.tenantId,
        },
        initialValues: {
          ...(restoredVals as Record<string, EntryFormValue>),
          ...(pending.tenantId ? { tenant_id: pending.tenantId } : {}),
        },
        initialStep: restoredStep,
        draftId: null,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not restore pending meeting setup.");
    } finally {
      setResumingPendingKey(null);
    }
  };

  const handleDiscardPendingSession = (pending: PendingNewMeetingIdentity) => {
    try {
      const intent = getSubmissionIntent(pending.tenantId, pending.actorUserId, pending.meetingId);
      if (
        intent &&
        (intent.status === "failed" || intent.status === "submitting" || intent.ambiguous === true)
      ) {
        toast.error(
          `Submission for ${pending.meetingId} is unresolved (${intent.requestId}). Resume and retry to verify before discarding.`,
        );
        return;
      }
      clearPendingNewMeetingIdentity(pending.tenantId, pending.actorUserId, {
        templateId: pending.templateId,
        templateRevision: pending.templateRevision,
      });
      toast.info(`Cleared pending setup for ${pending.meetingId}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Unable to discard pending meeting setup.");
    }
  };

  return (
    <>
      {pendingRecoveries.length > 0 && (
        <div
          role="region"
          aria-label="Pending Meeting Setup Recovery"
          className="mb-4 space-y-2"
        >
          {pendingRecoveries.map((pending) => {
            let intent: ReturnType<typeof getSubmissionIntent> | null = null;
            try {
              intent = getSubmissionIntent(pending.tenantId, pending.actorUserId, pending.meetingId);
            } catch {
              intent = null;
            }
            const isUnresolved = Boolean(
              intent &&
                (intent.status === "failed" ||
                  intent.status === "submitting" ||
                  intent.ambiguous === true),
            );
            const scopeKey = `${pending.tenantId ?? "__global__"}:${pending.templateId ?? "__default__"}:${pending.templateRevision ?? 0}`;
            const titleLabel =
              String(
                (intent?.rawValues?.meeting_title as string | undefined) ??
                  (pending.draftValues?.meeting_title as string | undefined) ??
                  pending.templateTitle ??
                  pending.meetingId,
              ).trim() || pending.meetingId;
            return (
              <div
                key={scopeKey}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-xs shadow-sm"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <AlertTriangle
                    size={15}
                    aria-hidden="true"
                    className="mt-0.5 shrink-0 text-[var(--primary)]"
                  />
                  <div className="min-w-0 space-y-0.5">
                    <p className="font-semibold text-[var(--foreground)]">
                      {isUnresolved
                        ? `Unresolved submission recovery: ${titleLabel} (${pending.meetingId})`
                        : `Resume unsaved meeting setup: ${titleLabel} (${pending.meetingId})`}
                    </p>
                    <p className="text-[var(--muted-foreground)]">
                      {pending.templateTitle
                        ? `${pending.templateTitle}${pending.templateRevision ? ` v${pending.templateRevision}` : ""} · `
                        : ""}
                      {typeof (intent?.currentStep ?? pending.currentStep) === "number"
                        ? `Step ${(intent?.currentStep ?? pending.currentStep ?? 0) + 1}`
                        : "In progress"}
                      {intent?.status === "rejected" && !intent.ambiguous
                        ? " · Rejected before save (edit & resubmit)"
                        : isUnresolved
                          ? " · Pending verification (duplicate guard active)"
                          : ""}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={resumingPendingKey === scopeKey}
                    onClick={() => void handleResumePendingSession(pending)}
                    className="px-3 py-1.5 rounded-lg bg-[var(--primary)] text-white font-semibold hover:opacity-90 disabled:opacity-50"
                  >
                    {resumingPendingKey === scopeKey ? "Restoring..." : "Resume Setup"}
                  </button>
                  {!isUnresolved && (
                    <button
                      type="button"
                      onClick={() => handleDiscardPendingSession(pending)}
                      className="px-2.5 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] font-medium hover:bg-[var(--surface-raised)]"
                    >
                      Discard
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <GenPage cfg={cfg} />
      <SelectMeetingTemplateModal
        open={templateSelectOpen}
        onClose={() => setTemplateSelectOpen(false)}
        onNavigateToTemplateBuilder={() => {
          setTemplateSelectOpen(false);
          navigate("/meetings/meeting-templates?create=1&returnToCreate=1");
        }}
        onSelectTemplate={(selected: SelectedMeetingTemplate) => {
          try {
            const explicitRev = selected.version.published_revision;
            if (
              !selected.version.id ||
              selected.version.state !== "published" ||
              typeof explicitRev !== "number" ||
              !Number.isSafeInteger(explicitRev) ||
              explicitRev < 1 ||
              selected.version.revision !== explicitRev
            ) {
              throw new Error("The selected template does not have a valid immutable published revision.");
            }
            const hydratedDef = hydrateFromSqlDefinition(selected.version.definition);
            if (!hydratedDef.steps.length) {
              throw new Error("The selected published template has no configured steps.");
            }
            const singleCompanyTenantId =
              templateAccess.loaded && templateAccess.company_admin_tenant_ids?.length === 1
                ? templateAccess.company_admin_tenant_ids[0]
                : null;
            setTemplateSelectOpen(false);
            setDynamicWizardState({
              open: true,
              definition: hydratedDef,
              templateMeta: {
                templateId: selected.version.id,
                templateKey: selected.version.template_key,
                templateTitle: selected.version.title,
                templateRevision: explicitRev,
                tenantId: selected.version.tenant_id ?? singleCompanyTenantId,
              },
              initialValues: {},
              initialStep: 0,
              draftId: null,
            });
          } catch (err) {
            toast.error(
              err instanceof Error
                ? err.message
                : "Could not open the selected template revision.",
            );
          }
        }}
      />
      {dynamicWizardState?.open && (
        <DynamicMeetingWizard
          open={dynamicWizardState.open}
          mode="create"
          templateMeta={dynamicWizardState.templateMeta}
          definition={dynamicWizardState.definition}
          initialValues={dynamicWizardState.initialValues}
          initialStep={dynamicWizardState.initialStep}
          draftId={dynamicWizardState.draftId}
          allocateNewMeetingId={() => generateId("MTG", registry.items.map((m) => m.meeting_id))}
          onClose={() => setDynamicWizardState(null)}
          onSaveDraft={async (values, existingDraftId, tplCtx) =>
            cfg.onSaveDraft?.(
              {
                ...values,
                _template_context: tplCtx,
                _template_definition: dynamicWizardState.definition,
              },
              existingDraftId,
            )
          }
          onSubmitMeeting={async (values, tplCtx) =>
            cfg.onRowCreate?.({
              ...values,
              _template_context: tplCtx,
              _template_definition: dynamicWizardState.definition,
            })
          }
          onRequestDocumentComposer={openDocumentComposer}
          onRequestAgendaComposer={openAgendaComposer}
          governanceBodies={govRegistry.items}
          governanceLoading={govRegistry.loading}
          governanceError={govRegistry.error ?? undefined}
          onRefreshGovernance={() => govRegistry.refresh?.()}
          bmsUsers={bmsUserRegistry.items}
          orgUnits={orgUnitRegistry.items}
          governanceMemberships={govMembershipRegistry.items}
          allAgendas={wizardAgendas}
          agendaCatalogLoading={scopedAgendaCatalogLoading}
          agendaCatalogError={scopedAgendaCatalogError}
          onRefreshAgendaCatalog={()=>setCatalogReload(value=>value+1)}
          agendaDocLinks={agendaDocLinkRegistry.items}
          allDocuments={documentRegistry.items}
          documentVersions={documentVersionRegistry.items}
          quorumRules={quorumRuleRegistry.items}
          onRefreshQuorumRules={() => quorumRuleRegistry.refresh?.()}
        />
      )}
      {draftDeletion && (
        <SConfirmModal
          danger
          title="Delete Draft Meeting"
          message={"Permanently delete " + draftDeletion.title + "? This cannot be undone." +
            (draftDeletionError ? " Error: " + draftDeletionError : "")}
          confirmLabel="Delete Draft"
          onConfirm={() => { void confirmDraftDeletion(); }}
          onClose={() => {
            if (!draftDeletionInFlight.current) {
              setDraftDeletion(null);
              setDraftDeletionError("");
            }
          }}
        />
      )}
      {lifecycleConfirmation && (
        <SConfirmModal
          title={lifecycleConfirmation.action === "schedule_meeting" ? "Schedule Meeting" : "Publish Meeting"}
          message={lifecycleConfirmation.action === "schedule_meeting"
            ? "Schedule this approved meeting using its saved date and time?"
            : "Publish this scheduled meeting? Its status will change to Published."}
          confirmLabel={lifecycleConfirmation.action === "schedule_meeting" ? "Schedule Meeting" : "Publish Meeting"}
          onConfirm={() => { void confirmLifecycleTransition(); }}
          onClose={() => {
            if (!lifecycleTransitionsInFlight.current.has(lifecycleConfirmation.recordId)) {
              setLifecycleConfirmation(null);
            }
          }}
        />
      )}
      {nextMeetingModal && (
        <AppModal
          open
          title="Create Next Meeting"
          icon={<CalendarPlus size={16} />}
          size="md"
          onClose={() => {
            if (nextMeetingModal.kind === "form" && nextMeetingModal.submitting) return;
            setNextMeetingModal(null);
          }}
          footer={
              <>
                <SecondaryButton
                  disabled={nextMeetingModal.submitting}
                  onClick={() => setNextMeetingModal(null)}
                >
                  Cancel
                </SecondaryButton>
                <PrimaryButton
                  loading={nextMeetingModal.submitting}
                  disabled={nextMeetingModal.submitting}
                  onClick={() => { void handleSubmitNextMeeting(); }}
                >
                  Create Next Meeting
                </PrimaryButton>
              </>
          }
        >
            <div className="mcm-grid2">
              <div className="mcm-span">
                <p className="text-xs text-[var(--muted-foreground)] mb-2">
                  Continuing completed meeting <strong>{nextMeetingModal.sourceMeetingId}</strong> into a new Draft meeting.
                </p>
              </div>
              <div className="mcm-span">
                <Field label="Meeting Title *">
                  <Input
                    disabled={nextMeetingModal.submitting}
                    value={nextMeetingModal.meeting_title}
                    onChange={(e) => setNextMeetingModal((prev) =>
                      prev && prev.kind === "form" ? { ...prev, meeting_title: e.target.value } : prev,
                    )}
                  />
                </Field>
              </div>
              <Field label="Governance Body *">
                <Select
                  disabled={nextMeetingModal.submitting}
                  value={nextMeetingModal.committee}
                  options={Array.from(new Set([nextMeetingModal.committee, ...(nextMeetingModal.sourceTenantId === null
                    ? govOptions
                    : activeMeetingGovernanceOptions(govRegistry.items.filter(body => entityWorkspace(body) === nextMeetingModal.sourceTenantId)))
                    .map((g) => g.value)].filter(Boolean)))}
                  onChange={(e) => setNextMeetingModal((prev) =>
                    prev && prev.kind === "form" ? { ...prev, committee: e.target.value } : prev,
                  )}
                />
              </Field>
              <Field label="Meeting Type *">
                <Select
                  disabled={nextMeetingModal.submitting}
                  value={nextMeetingModal.meeting_type}
                  options={Array.from(new Set([nextMeetingModal.meeting_type, ...MEETING_TYPES].filter(Boolean)))}
                  onChange={(e) => setNextMeetingModal((prev) =>
                    prev && prev.kind === "form" ? { ...prev, meeting_type: e.target.value } : prev,
                  )}
                />
              </Field>
              <Field label="Meeting Date *">
                <Input
                  type="date"
                  disabled={nextMeetingModal.submitting}
                  value={nextMeetingModal.meeting_date}
                  onChange={(e) => setNextMeetingModal((prev) =>
                    prev && prev.kind === "form" ? { ...prev, meeting_date: e.target.value } : prev,
                  )}
                />
              </Field>
              <Field label="Mode *">
                <Select
                  disabled={nextMeetingModal.submitting}
                  value={nextMeetingModal.mode}
                  options={MEETING_MODES}
                  onChange={(e) => setNextMeetingModal((prev) =>
                    prev && prev.kind === "form" ? { ...prev, mode: e.target.value } : prev,
                  )}
                />
              </Field>
              <Field label="Start Time *">
                <Input
                  type="time"
                  disabled={nextMeetingModal.submitting}
                  value={nextMeetingModal.start_time}
                  onChange={(e) => setNextMeetingModal((prev) =>
                    prev && prev.kind === "form" ? { ...prev, start_time: e.target.value } : prev,
                  )}
                />
              </Field>
              <Field label="End Time *">
                <Input
                  type="time"
                  disabled={nextMeetingModal.submitting}
                  value={nextMeetingModal.end_time}
                  onChange={(e) => setNextMeetingModal((prev) =>
                    prev && prev.kind === "form" ? { ...prev, end_time: e.target.value } : prev,
                  )}
                />
              </Field>
              <Field label="Time Zone *">
                <Select
                  disabled={nextMeetingModal.submitting}
                  value={nextMeetingModal.time_zone}
                  options={TIME_ZONES}
                  onChange={(e) => setNextMeetingModal((prev) =>
                    prev && prev.kind === "form" ? { ...prev, time_zone: e.target.value } : prev,
                  )}
                />
              </Field>
              <Field label="Confidentiality">
                <Select
                  disabled={nextMeetingModal.submitting}
                  value={nextMeetingModal.confidentiality}
                  options={CONFIDENTIALITY_LEVELS}
                  onChange={(e) => setNextMeetingModal((prev) =>
                    prev && prev.kind === "form" ? { ...prev, confidentiality: e.target.value } : prev,
                  )}
                />
              </Field>
              <div className="mcm-span">
                <Field label="Purpose">
                  <Textarea
                    rows={2}
                    disabled={nextMeetingModal.submitting}
                    value={nextMeetingModal.purpose}
                    onChange={(e) => setNextMeetingModal((prev) =>
                      prev && prev.kind === "form" ? { ...prev, purpose: e.target.value } : prev,
                    )}
                  />
                </Field>
              </div>
              {nextMeetingModal.error && (
                <div className="mcm-span">
                  <p role="alert" className="text-xs font-medium text-red-600">
                    {nextMeetingModal.error}
                  </p>
                </div>
              )}
            </div>
        </AppModal>
      )}
      <MeetingContextualModals
        meeting={ctxMeeting}
        actionId={ctxAction}
        onClose={handleCtxClose}
        onMeetingUpdate={handleMeetingUpdate}
      />
      <DocumentComposerModal
        open={composerOpen}
        onClose={() => closeComposer()}
        sourceModule="meeting"
        onCreated={(docId) => closeComposer(docId)}
      />
      <AgendaFormModal
        open={agendaComposerOpen}
        onClose={() => closeAgendaComposer()}
        agendaId={null}
        sourceModule="meeting"
        onSaved={(result) => closeAgendaComposer(result)}
      />
    </>
  );
}
