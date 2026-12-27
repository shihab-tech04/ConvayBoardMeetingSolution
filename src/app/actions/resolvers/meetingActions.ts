import {
  Pencil, PlayCircle, Send, Trash2, Eye,
  CheckCircle2, XCircle, RotateCcw, Upload,
  Clock, Users, Video, ArrowRightCircle, CalendarDays,
  Play, FileText, Plus, Archive, BookOpen,
  AlertTriangle, BarChart2, UserCheck, UserPlus,
  Package, Bell, FileCheck2, ShieldAlert, Scale,
  ClipboardCheck, DoorClosed, MessageSquare, ShieldCheck,
} from "lucide-react";
import type { ResolvedAction, ActionContext, MeetingRole } from "../types";
import { meetingStartWindowState } from "../../utils/meetingStartWindow";
import { isMeetingApprovalReviewReached } from "../../pages/return-register/meetingApprovalPrerequisite";

// ── Helpers ───────────────────────────────────────────────────────────────────

function str(v: unknown): string {
  return String(v ?? "");
}

/** All meeting roles the current user holds for this record. */
function deriveMeetingRoles(record: Record<string, unknown>, ctx: ActionContext): MeetingRole[] {
  if (ctx.meetingRoles && ctx.meetingRoles.length > 0) return ctx.meetingRoles;

  const userId = ctx.currentUser.id;
  const name = ctx.currentUser.name;
  const empId = ctx.currentUser.employeeId ?? ctx.currentUser.id;
  const designation = (ctx.currentUser.designation ?? "").toLowerCase();
  const roles: MeetingRole[] = [];

  // Host / Chairperson — match by user_id first, then display name
  if ((str(record.chairperson_user_id) && str(record.chairperson_user_id) === userId) ||
      (!str(record.chairperson_user_id) && str(record.chairperson) === name)) {
    roles.push("host");
  }

  // Secretary — an explicit assignment takes precedence over a broad job title.
  const secretaryId = str(record.secretary_user_id).trim();
  const secretaryName = str(record.secretary).trim();
  const hasSecretaryDesignation = designation.includes("meeting secretary") ||
    designation.includes("board secretary") || designation.includes("company secretary");
  const isAssignedSecretary = secretaryId
    ? secretaryId === userId
    : secretaryName
      ? secretaryName === name.trim()
      : hasSecretaryDesignation;
  if (isAssignedSecretary && !roles.includes("secretary")) roles.push("secretary");

  // Organizer — user_id, name, or employee-id on created_by
  if ((str(record.organizer_user_id) && str(record.organizer_user_id) === userId) ||
      (!str(record.organizer_user_id) && str(record.organizer) === name) ||
      str(record.created_by) === empId) {
    roles.push("organizer");
  }

  // Participant — prefer canonical user IDs; only use a legacy display-name row
  // when it does not conflict with a user-linked invitation for the same name.
  const participants = ctx.relationships?.participants ?? [];
  const meetingId = str(record.meeting_id || record.id);
  const meetingParticipants = participants.filter(p => p.meeting_id === meetingId);
  const normalizedName = name.trim().toLocaleLowerCase("en-US");
  const hasCanonicalParticipantLink = Boolean(userId) && meetingParticipants.some(p =>
    str(p.user_id).trim() === userId
  );
  const hasConflictingCanonicalName = Boolean(normalizedName) && meetingParticipants.some(p =>
    Boolean(str(p.user_id).trim()) && str(p.user_id).trim() !== userId &&
    str(p.person_name).trim().toLocaleLowerCase("en-US") === normalizedName
  );
  const hasLegacyParticipantName = Boolean(normalizedName) && meetingParticipants.some(p =>
    !str(p.user_id).trim() && str(p.person_name).trim().toLocaleLowerCase("en-US") === normalizedName
  );
  if (hasCanonicalParticipantLink || (hasLegacyParticipantName && !hasConflictingCanonicalName)) {
    roles.push("participant");
  }

  // Approver — role/permissions or designation
  const canApprove =
    ctx.permissions.includes("mtg_approve") ||
    ctx.permissions.includes("meeting_approve") ||
    ctx.userRole === "Super Admin" ||
    ctx.userRole === "Board Secretary" ||
    ctx.userRole === "Admin" ||
    designation.includes("board secretary") ||
    designation.includes("company secretary");
  if (canApprove) roles.push("approver");

  return roles.length > 0 ? roles : ["viewer"];
}

function hasRole(roles: MeetingRole[], ...check: MeetingRole[]): boolean {
  return check.some(r => roles.includes(r));
}

function meetingStartLabel(record: Record<string, unknown>): string {
  const dateStr = str(record.meeting_date);
  const timeStr = str(record.start_time);
  if (!dateStr) return "";
  return timeStr ? `${dateStr} at ${timeStr}` : dateStr;
}

// ── Main resolver ─────────────────────────────────────────────────────────────

export function resolveMeetingActions(ctx: ActionContext): ResolvedAction[] {
  const status = str(ctx.record.approval_status || ctx.record.status).trim();
  const roles = deriveMeetingRoles(ctx.record, ctx);
  const now = ctx.now;
  const startWindow = meetingStartWindowState(ctx.record, now);
  const window = startWindow === "available";
  const startLabel = meetingStartLabel(ctx.record);

  // ── Draft ─────────────────────────────────────────────────────────────────
  if (status === "Draft") {
    const canEdit = hasRole(roles, "organizer", "host", "secretary");
    const savedStep = parseInt(str(ctx.record.draft_current_step || "0"), 10) || 0;
    const totalSteps = Math.max(1, parseInt(str(ctx.record.draft_total_steps || "5"), 10) || 5);
    const setupLabel = savedStep >= Math.min(2, totalSteps - 1) ? "Finish Setup" : "Continue Setup";
    const isDraftComplete = isMeetingApprovalReviewReached(ctx.record);
    return [
      {
        id: "continue_setup",
        label: setupLabel,
        icon: ArrowRightCircle,
        tone: "primary",
        placement: "direct",
        priority: 1,
        visible: canEdit,
        enabled: true,
        color: "#6366f1",
      },
      {
        id: "submit_for_approval",
        label: "Submit for Approval",
        icon: Send,
        tone: "success",
        placement: "direct",
        priority: 2,
        visible: canEdit,
        enabled: isDraftComplete,
        disabledReason: isDraftComplete ? undefined : "Finish the meeting setup before submitting for approval.",
        requiresConfirmation: true,
        confirmMessage: "Submit this meeting for approval? It will be sent to the designated approver.",
        color: "#22c55e",
      },
      {
        id: "delete",
        label: "Delete Draft",
        icon: Trash2,
        tone: "danger",
        placement: "more",
        priority: 10,
        visible: hasRole(roles, "organizer", "secretary"),
        enabled: true,
        requiresConfirmation: true,
        confirmMessage: "Permanently delete this draft meeting? This cannot be undone.",
        color: "#ef4444",
      },
    ];
  }

  // ── Pending Approval ──────────────────────────────────────────────────────
  if (status === "Pending Approval") {
    const isApprover = hasRole(roles, "approver");
    return [
      {
        id: "approve",
        label: "Approve",
        icon: CheckCircle2,
        tone: "success",
        placement: "direct",
        priority: 2,
        visible: isApprover,
        enabled: isApprover,
        disabledReason: "You do not have permission to approve meetings.",
        requiresConfirmation: true,
        confirmMessage: "Approve this meeting? It will proceed to the scheduling phase.",
        color: "#22c55e",
      },
      {
        id: "request_revision",
        label: "Request Revision",
        icon: RotateCcw,
        tone: "warning",
        placement: "direct",
        priority: 3,
        visible: isApprover,
        enabled: isApprover,
        disabledReason: "Only approvers can request revisions.",
        requiresReason: true,
        reasonLabel: "Revision instructions",
        color: "#f59e0b",
      },
      {
        id: "reject",
        label: "Reject",
        icon: XCircle,
        tone: "danger",
        placement: "more",
        priority: 4,
        visible: isApprover,
        enabled: isApprover,
        disabledReason: "Only approvers can reject meetings.",
        requiresReason: true,
        reasonLabel: "Reason for rejection",
        requiresConfirmation: true,
        confirmMessage: "Reject this meeting request?",
        color: "#ef4444",
      },
    ];
  }

  // ── Approved ──────────────────────────────────────────────────────────────
  if (status === "Approved") {
    return [
      {
        id: "schedule_meeting",
        label: "Schedule Meeting",
        icon: CalendarDays,
        tone: "primary",
        placement: "direct",
        priority: 1,
        visible: hasRole(roles, "organizer", "host", "secretary"),
        enabled: true,
        requiresConfirmation: true,
        confirmMessage: "Schedule this approved meeting using its saved date and time?",
        color: "#6366f1",
      },
      {
        id: "edit",
        label: "Edit Permitted Fields",
        icon: Pencil,
        tone: "neutral",
        placement: "direct",
        priority: 2,
        visible: hasRole(roles, "organizer", "host", "secretary"),
        enabled: true,
        color: "#3b82f6",
      },
      {
        id: "manage_participants",
        label: "Manage Participants",
        icon: Users,
        tone: "neutral",
        placement: "more",
        priority: 4,
        visible: hasRole(roles, "organizer", "host", "secretary"),
        enabled: true,
        color: "#3b82f6",
      },
      {
        id: "create_availability_poll",
        label: "Availability Poll",
        icon: CalendarDays,
        tone: "neutral",
        placement: "more",
        priority: 5,
        visible: hasRole(roles, "organizer", "host", "secretary"),
        enabled: true,
        color: "#6366f1",
      },
    ];
  }

  // ── Scheduled: publish before participants can start or join ─────────────
  if (status === "Scheduled" || status === "Rescheduled") {
    const canManage = hasRole(roles, "organizer", "host", "secretary");
    return [
      {
        id: "publish_meeting",
        label: "Publish Meeting",
        icon: Upload,
        tone: "primary",
        placement: "direct",
        priority: 1,
        visible: canManage,
        enabled: true,
        requiresConfirmation: true,
        confirmMessage: "Publish this scheduled meeting? This will change its status to Published.",
        color: "#6366f1",
      },
      {
        id: "manage_participants",
        label: "Manage Participants",
        icon: Users,
        tone: "neutral",
        placement: "more",
        priority: 3,
        visible: canManage,
        enabled: true,
        color: "#3b82f6",
      },
      {
        id: "send_invitations",
        label: "Send Invitations",
        icon: Send,
        tone: "primary",
        placement: "more",
        priority: 3,
        visible: canManage,
        enabled: true,
        color: "#2563eb",
      },
      {
        id: "manage_rsvp",
        label: "Manage RSVP",
        icon: Users,
        tone: "neutral",
        placement: "more",
        priority: 4,
        visible: canManage,
        enabled: true,
        color: "#8b5cf6",
      },
      {
        id: "confirm_participants",
        label: "Confirm Participants",
        icon: UserCheck,
        tone: "neutral",
        placement: "more",
        priority: 4,
        visible: canManage,
        enabled: true,
        color: "#10b981",
      },
      {
        id: "assign_alternate",
        label: "Assign Alternate",
        icon: Users,
        tone: "neutral",
        placement: "more",
        priority: 5,
        visible: canManage,
        enabled: true,
        color: "#64748b",
      },
      {
        id: "add_external_invitee",
        label: "Add External Invitee",
        icon: UserPlus,
        tone: "neutral",
        placement: "more",
        priority: 5,
        visible: canManage,
        enabled: true,
        color: "#0ea5e9",
      },
      {
        id: "create_availability_poll",
        label: "Availability Poll",
        icon: CalendarDays,
        tone: "neutral",
        placement: "more",
        priority: 5,
        visible: canManage,
        enabled: true,
        color: "#6366f1",
      },
      {
        id: "add_document",
        label: "Add Document",
        icon: FileText,
        tone: "neutral",
        placement: "more",
        priority: 6,
        visible: canManage,
        enabled: true,
        color: "#3b82f6",
      },
      {
        id: "upload_new_version",
        label: "Upload New Version",
        icon: Upload,
        tone: "neutral",
        placement: "more",
        priority: 6,
        visible: canManage,
        enabled: true,
        color: "#0284c7",
      },
      {
        id: "create_board_pack",
        label: "Create Board Pack",
        icon: Package,
        tone: "neutral",
        placement: "more",
        priority: 7,
        visible: canManage,
        enabled: true,
        color: "#6366f1",
      },
      {
        id: "publish_board_pack",
        label: "Publish Meeting Materials",
        icon: Package,
        tone: "primary",
        placement: "more",
        priority: 7,
        visible: canManage,
        enabled: true,
        color: "#22c55e",
      },
      {
        id: "track_acknowledgements",
        label: "Document Acknowledgements",
        icon: FileCheck2,
        tone: "neutral",
        placement: "more",
        priority: 7,
        visible: canManage || hasRole(roles, "participant"),
        enabled: true,
        color: "#0d9488",
      },
      {
        id: "send_reminders",
        label: "Meeting Reminders",
        icon: Bell,
        tone: "neutral",
        placement: "more",
        priority: 8,
        visible: canManage,
        enabled: true,
        color: "#f59e0b",
      },
      {
        id: "review_quorum",
        label: "Review Quorum",
        icon: BarChart2,
        tone: "neutral",
        placement: "more",
        priority: 8,
        visible: canManage,
        enabled: true,
        color: "#6366f1",
      },
      {
        id: "resolve_readiness",
        label: "Readiness Check",
        icon: ShieldAlert,
        tone: "warning",
        placement: "more",
        priority: 8,
        visible: canManage,
        enabled: true,
        color: "#f59e0b",
      },
      {
        id: "reschedule_meeting",
        label: "Reschedule",
        icon: Clock,
        tone: "warning",
        placement: "more",
        priority: 8,
        visible: hasRole(roles, "organizer", "host"),
        enabled: true,
        requiresReason: true,
        reasonLabel: "Reason for rescheduling",
        color: "#f59e0b",
      },
      {
        id: "cancel",
        label: "Cancel Meeting",
        icon: XCircle,
        tone: "danger",
        placement: "more",
        priority: 9,
        visible: hasRole(roles, "organizer", "host"),
        enabled: true,
        requiresConfirmation: true,
        confirmMessage: "Cancel this meeting? All participants will be notified.",
        requiresReason: true,
        reasonLabel: "Reason for cancellation",
        color: "#ef4444",
      },
    ];
  }

  // ── Published / Ready to Start ───────────────────────────────────────────
  if (status === "Published" || status === "Ready to Start") {
    const isHost = hasRole(roles, "host", "organizer");
    const isParticipant = hasRole(roles, "participant", "secretary");
    const canManage = hasRole(roles, "organizer", "host", "secretary");
    return [
      {
        id: "start",
        label: "Start Meeting",
        icon: PlayCircle,
        tone: "success",
        placement: "direct",
        priority: 1,
        visible: isHost,
        enabled: window,
        disabledReason: window
          ? undefined
          : startWindow === "too-early"
            ? `Meeting is scheduled for ${startLabel}. You can start it up to 15 minutes before.`
            : startWindow === "closed"
              ? `The start window for ${startLabel} ended 2 hours after the scheduled time.`
              : "A valid scheduled date, time, and time zone are required before the meeting can start.",
        color: "#22c55e",
      },
      {
        id: "join",
        label: "Join Meeting",
        icon: Video,
        tone: "primary",
        placement: "direct",
        priority: 1,
        visible: isParticipant && !isHost,
        enabled: window,
        disabledReason: window
          ? undefined
          : startWindow === "too-early"
            ? `The meeting begins at ${startLabel}. Join will be available 15 minutes before start.`
            : startWindow === "closed"
              ? `The join window for ${startLabel} ended 2 hours after the scheduled time.`
              : "A valid saved meeting date, time, and time zone are required before joining.",
        color: "#3b82f6",
      },
      {
        id: "manage_participants",
        label: "Manage Participants",
        icon: Users,
        tone: "neutral",
        placement: "more",
        priority: 3,
        visible: canManage,
        enabled: true,
        color: "#3b82f6",
      },
      {
        id: "send_invitations",
        label: "Send Invitations",
        icon: Send,
        tone: "primary",
        placement: "more",
        priority: 3,
        visible: canManage,
        enabled: true,
        color: "#2563eb",
      },
      {
        id: "manage_rsvp",
        label: "Manage RSVP",
        icon: Users,
        tone: "neutral",
        placement: "more",
        priority: 4,
        visible: canManage,
        enabled: true,
        color: "#8b5cf6",
      },
      {
        id: "confirm_participants",
        label: "Confirm Participants",
        icon: UserCheck,
        tone: "neutral",
        placement: "more",
        priority: 4,
        visible: canManage,
        enabled: true,
        color: "#10b981",
      },
      {
        id: "assign_alternate",
        label: "Assign Alternate",
        icon: Users,
        tone: "neutral",
        placement: "more",
        priority: 5,
        visible: canManage,
        enabled: true,
        color: "#64748b",
      },
      {
        id: "add_external_invitee",
        label: "Add External Invitee",
        icon: UserPlus,
        tone: "neutral",
        placement: "more",
        priority: 5,
        visible: canManage,
        enabled: true,
        color: "#0ea5e9",
      },
      {
        id: "add_document",
        label: "Add Document",
        icon: FileText,
        tone: "neutral",
        placement: "more",
        priority: 6,
        visible: canManage,
        enabled: true,
        color: "#3b82f6",
      },
      {
        id: "upload_new_version",
        label: "Upload New Version",
        icon: Upload,
        tone: "neutral",
        placement: "more",
        priority: 6,
        visible: canManage,
        enabled: true,
        color: "#0284c7",
      },
      {
        id: "create_board_pack",
        label: "Create Board Pack",
        icon: Package,
        tone: "neutral",
        placement: "more",
        priority: 7,
        visible: canManage,
        enabled: true,
        color: "#6366f1",
      },
      {
        id: "publish_board_pack",
        label: "Publish Meeting Materials",
        icon: Package,
        tone: "primary",
        placement: "more",
        priority: 7,
        visible: canManage,
        enabled: true,
        color: "#22c55e",
      },
      {
        id: "track_acknowledgements",
        label: "Document Acknowledgements",
        icon: FileCheck2,
        tone: "neutral",
        placement: "more",
        priority: 7,
        visible: canManage || isParticipant,
        enabled: true,
        color: "#0d9488",
      },
      {
        id: "send_reminders",
        label: "Meeting Reminders",
        icon: Bell,
        tone: "neutral",
        placement: "more",
        priority: 8,
        visible: canManage,
        enabled: true,
        color: "#f59e0b",
      },
      {
        id: "review_quorum",
        label: "Review Quorum",
        icon: BarChart2,
        tone: "neutral",
        placement: "more",
        priority: 8,
        visible: canManage,
        enabled: true,
        color: "#6366f1",
      },
      {
        id: "resolve_readiness",
        label: "Readiness Check",
        icon: ShieldAlert,
        tone: "warning",
        placement: "more",
        priority: 8,
        visible: canManage,
        enabled: true,
        color: "#f59e0b",
      },
      {
        id: "reschedule_meeting",
        label: "Reschedule",
        icon: Clock,
        tone: "warning",
        placement: "more",
        priority: 8,
        visible: hasRole(roles, "organizer", "host"),
        enabled: true,
        requiresReason: true,
        reasonLabel: "Reason for rescheduling",
        color: "#f59e0b",
      },
      {
        id: "cancel",
        label: "Cancel Meeting",
        icon: XCircle,
        tone: "danger",
        placement: "more",
        priority: 9,
        visible: hasRole(roles, "organizer", "host"),
        enabled: true,
        requiresConfirmation: true,
        confirmMessage: "Cancel this meeting? All participants will be notified.",
        requiresReason: true,
        reasonLabel: "Reason for cancellation",
        color: "#ef4444",
      },
    ];
  }

  // ── In Progress ───────────────────────────────────────────────────────────
  if (status === "In Progress") {
    const isHost = hasRole(roles, "host", "organizer");
    const isSecretary = hasRole(roles, "secretary");
    return [
      {
        id: "rejoin",
        label: "Rejoin Meeting",
        icon: Video,
        tone: "primary",
        placement: "direct",
        priority: 1,
        visible: !isHost && hasRole(roles, "participant", "secretary"),
        enabled: true,
        color: "#3b82f6",
      },
      {
        id: "continue_meeting",
        label: "Continue Meeting",
        icon: PlayCircle,
        tone: "success",
        placement: "direct",
        priority: 1,
        visible: isHost,
        enabled: true,
        color: "#22c55e",
      },
      {
        id: "review_quorum",
        label: "Review Quorum",
        icon: BarChart2,
        tone: "neutral",
        placement: "more",
        priority: 2,
        visible: isHost || isSecretary,
        enabled: true,
        color: "#6366f1",
      },
      {
        id: "record_attendance",
        label: "Record Attendance",
        icon: UserCheck,
        tone: "neutral",
        placement: "more",
        priority: 3,
        visible: isHost || isSecretary,
        enabled: true,
        color: "#10b981",
      },
      {
        id: "verify_quorum",
        label: "Verify Live Quorum",
        icon: ShieldCheck,
        tone: "neutral",
        placement: "more",
        priority: 4,
        visible: isHost || isSecretary,
        enabled: true,
        color: "#2563eb",
      },
      {
        id: "add_conflict_declaration",
        label: "Conflict Disclosure",
        icon: Scale,
        tone: "neutral",
        placement: "more",
        priority: 5,
        visible: isHost || isSecretary,
        enabled: true,
        color: "#d97706",
      },
      {
        id: "assign_action_item",
        label: "Assign Action Item",
        icon: ClipboardCheck,
        tone: "neutral",
        placement: "more",
        priority: 6,
        visible: isHost || isSecretary,
        enabled: true,
        color: "#0284c7",
      },
      {
        id: "end_meeting",
        label: "End Meeting",
        icon: DoorClosed,
        tone: "danger",
        placement: "more",
        priority: 7,
        visible: isHost,
        enabled: true,
        color: "#ef4444",
      },
    ];
  }

  // ── Paused ────────────────────────────────────────────────────────────────
  if (status === "Paused") {
    const isHost = hasRole(roles, "host", "organizer");
    return [
      {
        id: "resume_meeting",
        label: "Resume Meeting",
        icon: Play,
        tone: "success",
        placement: "direct",
        priority: 1,
        visible: isHost,
        enabled: true,
        color: "#22c55e",
      },
      {
        id: "rejoin",
        label: "Rejoin Meeting",
        icon: Video,
        tone: "primary",
        placement: "direct",
        priority: 1,
        visible: !isHost && hasRole(roles, "participant", "secretary"),
        enabled: true,
        color: "#3b82f6",
      },
    ];
  }

  // ── On Break ──────────────────────────────────────────────────────────────
  if (status === "On Break") {
    const isHost = hasRole(roles, "host", "organizer");
    return [
      {
        id: "resume_break",
        label: "Resume After Break",
        icon: Play,
        tone: "success",
        placement: "direct",
        priority: 1,
        visible: isHost,
        enabled: true,
        color: "#22c55e",
      },
      {
        id: "rejoin",
        label: "Rejoin Meeting",
        icon: Video,
        tone: "primary",
        placement: "direct",
        priority: 1,
        visible: !isHost && hasRole(roles, "participant", "secretary"),
        enabled: true,
        color: "#3b82f6",
      },
    ];
  }

  // ── Adjourned ─────────────────────────────────────────────────────────────
  if (status === "Adjourned") {
    const isHost = hasRole(roles, "host", "organizer");
    return [
      {
        id: "resume_adjourned",
        label: "Resume Adjourned Meeting",
        icon: Play,
        tone: "success",
        placement: "direct",
        priority: 1,
        visible: isHost,
        enabled: true,
        requiresConfirmation: true,
        confirmMessage: "Resume this adjourned meeting?",
        color: "#22c55e",
      },
      {
        id: "reschedule_meeting",
        label: "Reschedule Meeting",
        icon: Clock,
        tone: "warning",
        placement: "direct",
        priority: 2,
        visible: isHost,
        enabled: true,
        requiresReason: true,
        reasonLabel: "New date and reason",
        color: "#f59e0b",
      },
    ];
  }

  // ── Awaiting Minutes ──────────────────────────────────────────────────────
  if (status === "Awaiting Minutes") {
    const isSecretary = hasRole(roles, "secretary");
    const canManagePost = hasRole(roles, "organizer", "host", "secretary", "approver");
    const isParticipant = hasRole(roles, "participant", "organizer", "host", "secretary");
    const hasMinutes = (ctx.relationships?.minutes ?? [])
      .some(m => m.meeting_id === str(ctx.record.meeting_id));
    return [
      {
        id: "prepare_minutes",
        label: "Prepare Minutes",
        icon: FileText,
        tone: "primary",
        placement: "direct",
        priority: 1,
        visible: isSecretary,
        enabled: !hasMinutes,
        disabledReason: hasMinutes ? "Minutes are already being prepared for this meeting." : undefined,
        color: "#6366f1",
      },
      {
        id: "view_record",
        label: "View Meeting Record",
        icon: FileText,
        tone: "neutral",
        placement: "direct",
        priority: 1,
        visible: !isSecretary,
        enabled: true,
        color: "#6b7280",
      },
      {
        id: "view_record",
        label: "View Meeting Record",
        icon: FileText,
        tone: "neutral",
        placement: "more",
        priority: 2,
        visible: isSecretary,
        enabled: true,
        color: "#6b7280",
      },
      {
        id: "review_minutes",
        label: "Review & Approve Minutes",
        icon: CheckCircle2,
        tone: "primary",
        placement: "more",
        priority: 3,
        visible: canManagePost,
        enabled: true,
        color: "#10b981",
      },
      {
        id: "publish_minutes",
        label: "Publish Minutes",
        icon: Send,
        tone: "primary",
        placement: "more",
        priority: 4,
        visible: canManagePost,
        enabled: true,
        color: "#2563eb",
      },
      {
        id: "action_followup",
        label: "Action Follow-up",
        icon: ClipboardCheck,
        tone: "neutral",
        placement: "more",
        priority: 5,
        visible: canManagePost,
        enabled: true,
        color: "#0284c7",
      },
      {
        id: "meeting_feedback",
        label: "Meeting Feedback",
        icon: MessageSquare,
        tone: "neutral",
        placement: "more",
        priority: 6,
        visible: isParticipant,
        enabled: true,
        color: "#8b5cf6",
      },
    ];
  }

  // ── Completed / Minutes Approved ──────────────────────────────────────────
  if (status === "Completed" || status === "Minutes Approved") {
    const canManagePost = hasRole(roles, "organizer", "host", "secretary", "approver");
    const isParticipant = hasRole(roles, "participant", "organizer", "host", "secretary");
    return [
      {
        id: "view_record",
        label: "View Meeting Record",
        icon: FileText,
        tone: "neutral",
        placement: "direct",
        priority: 1,
        visible: true,
        enabled: true,
        color: "#6b7280",
      },
      {
        id: "create_next_meeting",
        label: "Create Next Meeting",
        icon: Plus,
        tone: "primary",
        placement: "direct",
        priority: 2,
        visible: hasRole(roles, "organizer", "host", "secretary"),
        enabled: true,
        color: "#3b82f6",
      },
      {
        id: "review_minutes",
        label: "Review & Approve Minutes",
        icon: CheckCircle2,
        tone: "neutral",
        placement: "more",
        priority: 3,
        visible: canManagePost,
        enabled: true,
        color: "#10b981",
      },
      {
        id: "publish_minutes",
        label: "Publish Minutes",
        icon: Send,
        tone: "neutral",
        placement: "more",
        priority: 4,
        visible: canManagePost,
        enabled: true,
        color: "#2563eb",
      },
      {
        id: "action_followup",
        label: "Action Follow-up",
        icon: ClipboardCheck,
        tone: "neutral",
        placement: "more",
        priority: 5,
        visible: canManagePost,
        enabled: true,
        color: "#0284c7",
      },
      {
        id: "meeting_feedback",
        label: "Meeting Feedback",
        icon: MessageSquare,
        tone: "neutral",
        placement: "more",
        priority: 6,
        visible: isParticipant,
        enabled: true,
        color: "#8b5cf6",
      },
      {
        id: "archive_meeting",
        label: "Archive Meeting",
        icon: Archive,
        tone: "neutral",
        placement: "more",
        priority: 7,
        visible: canManagePost,
        enabled: true,
        color: "#64748b",
      },
    ];
  }

  // ── Archived ──────────────────────────────────────────────────────────────
  if (status === "Archived") {
    return [
      {
        id: "view_record",
        label: "View Archive",
        icon: BookOpen,
        tone: "neutral",
        placement: "direct",
        priority: 1,
        visible: true,
        enabled: true,
        color: "#6b7280",
      },
    ];
  }

  // ── Cancelled ─────────────────────────────────────────────────────────────
  if (status === "Cancelled") {
    return [
      {
        id: "view_record",
        label: "View Record",
        icon: FileText,
        tone: "neutral",
        placement: "direct",
        priority: 1,
        visible: true,
        enabled: true,
        color: "#6b7280",
      },
      {
        id: "create_next_meeting",
        label: "Schedule New Meeting",
        icon: Plus,
        tone: "neutral",
        placement: "more",
        priority: 2,
        visible: hasRole(roles, "organizer", "host"),
        enabled: true,
        color: "#3b82f6",
      },
      {
        id: "archive",
        label: "Archive",
        icon: Archive,
        tone: "neutral",
        placement: "more",
        priority: 9,
        visible: hasRole(roles, "organizer", "approver"),
        enabled: true,
        color: "#6b7280",
      },
    ];
  }

  // Requested changes remain editable by their owning meeting leadership; a
  // rejected meeting or an unrecognized state must never inherit destructive
  // actions from an open-ended fallback.
  if (status === "Revision Requested") {
    return [
      {
        id: "edit",
        label: "Edit Meeting",
        icon: Pencil,
        tone: "neutral",
        placement: "direct",
        priority: 1,
        visible: hasRole(roles, "organizer", "host", "secretary"),
        enabled: true,
        color: "#3b82f6",
      },
      {
        id: "submit_for_approval",
        label: "Resubmit for Approval",
        icon: Send,
        tone: "primary",
        placement: "direct",
        priority: 2,
        visible: hasRole(roles, "organizer", "host", "secretary"),
        enabled: true,
        requiresConfirmation: true,
        confirmMessage: "Resubmit this revised meeting for approval?",
        color: "#22c55e",
      },
      {
        id: "view_record",
        label: "View Meeting Record",
        icon: FileText,
        tone: "neutral",
        placement: "more",
        priority: 3,
        visible: true,
        enabled: true,
        color: "#6b7280",
      },
    ];
  }

  // ── Postponed: assigned meeting leadership can restore a new schedule ─────
  if (status === "Postponed") {
    return [
      {
        id: "reschedule_meeting",
        label: "Reschedule Meeting",
        icon: Clock,
        tone: "warning",
        placement: "direct",
        priority: 1,
        visible: hasRole(roles, "organizer", "host"),
        enabled: true,
        requiresReason: true,
        reasonLabel: "New date and reason",
        color: "#f59e0b",
      },
      {
        id: "view_record",
        label: "View Meeting Record",
        icon: FileText,
        tone: "neutral",
        placement: "more",
        priority: 2,
        visible: true,
        enabled: true,
        color: "#6b7280",
      },
    ];
  }

  // ── Fallback: read-only for Rejected or unknown states ─────────────────────
  return [{
    id: "view_record",
    label: "View Meeting Record",
    icon: FileText,
    tone: "neutral",
    placement: "direct",
    priority: 1,
    visible: true,
    enabled: true,
    color: "#6b7280",
  }];
}
