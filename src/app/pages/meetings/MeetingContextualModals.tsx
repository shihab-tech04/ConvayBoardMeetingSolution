/**
 * Contextual Meeting Modals — Dispatcher & Public Export Facade.
 *
 * Domain modal implementations are modularized under `./modals/`:
 *   1. ParticipantModals.tsx           — Participants, invitations, RSVP, external invitee, alternate, roster lock
 *   2. SchedulingModals.tsx            — Availability polls & rescheduling
 *   3. DocumentPackReadinessModals.tsx — Documents, board packs, versions, acknowledgements, reminders, quorum & readiness
 *   4. LiveSessionModals.tsx           — Conflict declaration, live attendance, live quorum & atomic adjournment
 *   5. MinutesModals.tsx               — Prepare, review/approve & publish minutes
 *   6. OutcomesArchiveModals.tsx       — Decisions/resolutions/actions, follow-up, feedback & atomic archive
 */
import React from "react";
import type { TableRow } from "../modulePageUtils";

import {
  ManageParticipantsModal,
  SendInvitationsModal,
  ManageRSVPModal,
  AddExternalInviteeModal,
  AssignAlternateModal,
  ConfirmParticipantsModal,
} from "./modals/ParticipantModals";
import {
  CreateAvailabilityPollModal,
  RescheduleMeetingModal,
} from "./modals/SchedulingModals";
import {
  ReviewQuorumModal,
  ResolveReadinessModal,
  AddDocumentModal,
  CreateBoardPackModal,
  PublishBoardPackModal,
  UploadNewVersionModal,
  DocumentAcknowledgementsModal,
  MeetingRemindersModal,
} from "./modals/DocumentPackReadinessModals";
import {
  AddConflictDeclarationModal,
  RecordAttendanceModal,
  VerifyQuorumModal,
  EndMeetingModal,
} from "./modals/LiveSessionModals";
import {
  PrepareMinutesModal,
  MinutesReviewModal,
  PublishMinutesModal,
} from "./modals/MinutesModals";
import {
  ViewDecisionsModal,
  ViewResolutionsModal,
  ViewActionsModal,
  AssignActionItemModal,
  ActionFollowUpModal,
  MeetingFeedbackModal,
  ArchiveMeetingModal,
} from "./modals/OutcomesArchiveModals";

export {
  ManageParticipantsModal,
  SendInvitationsModal,
  ManageRSVPModal,
  AddExternalInviteeModal,
  AssignAlternateModal,
  ConfirmParticipantsModal,
  CreateAvailabilityPollModal,
  RescheduleMeetingModal,
  ReviewQuorumModal,
  ResolveReadinessModal,
  AddDocumentModal,
  CreateBoardPackModal,
  PublishBoardPackModal,
  UploadNewVersionModal,
  DocumentAcknowledgementsModal,
  MeetingRemindersModal,
  AddConflictDeclarationModal,
  RecordAttendanceModal,
  VerifyQuorumModal,
  EndMeetingModal,
  PrepareMinutesModal,
  MinutesReviewModal,
  PublishMinutesModal,
  ViewDecisionsModal,
  ViewResolutionsModal,
  ViewActionsModal,
  AssignActionItemModal,
  ActionFollowUpModal,
  MeetingFeedbackModal,
  ArchiveMeetingModal,
};

const MODAL_MAP: Record<string, React.ComponentType<{ meeting: TableRow; onClose: () => void }>> = {
  manage_participants: ManageParticipantsModal,
  send_invitations: SendInvitationsModal,
  manage_rsvp: ManageRSVPModal,
  confirm_participants: ConfirmParticipantsModal,
  add_external_invitee: AddExternalInviteeModal,
  assign_alternate: AssignAlternateModal,
  add_conflict_declaration: AddConflictDeclarationModal,
  create_availability_poll: CreateAvailabilityPollModal,
  review_quorum: ReviewQuorumModal,
  resolve_readiness: ResolveReadinessModal,
  add_document: AddDocumentModal,
  create_board_pack: CreateBoardPackModal,
  publish_board_pack: PublishBoardPackModal,
  upload_new_version: UploadNewVersionModal,
  track_acknowledgements: DocumentAcknowledgementsModal,
  send_reminders: MeetingRemindersModal,
  view_decisions: ViewDecisionsModal,
  view_resolutions: ViewResolutionsModal,
  view_actions: ViewActionsModal,
  prepare_minutes: PrepareMinutesModal,
  record_attendance: RecordAttendanceModal,
  verify_quorum: VerifyQuorumModal,
  assign_action_item: AssignActionItemModal,
  end_meeting: EndMeetingModal,
  review_minutes: MinutesReviewModal,
  publish_minutes: PublishMinutesModal,
  action_followup: ActionFollowUpModal,
  meeting_feedback: MeetingFeedbackModal,
  archive_meeting: ArchiveMeetingModal,
};

export function MeetingContextualModals({
  meeting,
  actionId,
  onClose,
  onMeetingUpdate,
}: {
  meeting: TableRow | null;
  actionId: string | null;
  onClose: () => void;
  onMeetingUpdate: (id: string, values: Record<string, unknown>) => Promise<Record<string, unknown>>;
}) {
  if (!meeting || !actionId) return null;
  if (actionId === "reschedule_meeting") {
    return <RescheduleMeetingModal meeting={meeting} onClose={onClose} onUpdate={onMeetingUpdate} />;
  }
  const Modal = MODAL_MAP[actionId];
  return Modal ? <Modal meeting={meeting} onClose={onClose} /> : null;
}
