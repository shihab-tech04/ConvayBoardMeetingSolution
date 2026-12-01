import type { TemplateBuilderStep } from "./templateSchema";

export type LiveTemplateTarget = "start" | "participants" | "agenda" | "motions" | "decisions" | "end";
export type PostTemplateAction = "prepare_minutes" | "review_minutes" | "publish_minutes" | "action_followup" | "meeting_feedback" | "archive_meeting";

const liveRoutes: Record<string, { handler: string; target: LiveTemplateTarget; label: string }> = {
  "MT-26": { handler: "start_meeting_action", target: "start", label: "Start meeting" },
  "MT-27": { handler: "attendance_action", target: "participants", label: "Open attendance" },
  "MT-28": { handler: "quorum_verification_action", target: "participants", label: "View live quorum" },
  "MT-29": { handler: "conflict_of_interest_step", target: "participants", label: "Open participant controls" },
  "MT-30": { handler: "agenda_discussion_action", target: "agenda", label: "Open agenda" },
  "MT-31": { handler: "voting_resolutions_action", target: "motions", label: "Open motions and voting" },
  "MT-32": { handler: "action_assignment_action", target: "decisions", label: "Open decisions and actions" },
  "MT-33": { handler: "end_meeting_action", target: "end", label: "Review meeting closure" },
};

export type PreTemplateAction = "approve" | "schedule_meeting" | "publish_meeting" | "send_invitations" | "manage_rsvp" | "confirm_participants" | "publish_board_pack" | "track_acknowledgements" | "send_reminders" | "resolve_readiness";

const preRoutes: Record<string, { handler: string; actions: readonly PreTemplateAction[] }> = {
  "MT-17": { handler: "meeting_approval_action", actions: ["approve"] },
  "MT-18": { handler: "schedule_meeting_action", actions: ["schedule_meeting", "publish_meeting"] },
  "MT-19": { handler: "send_invitation_action", actions: ["send_invitations"] },
  "MT-20": { handler: "rsvp_tracking_wait", actions: ["manage_rsvp"] },
  "MT-21": { handler: "confirm_participants_action", actions: ["confirm_participants"] },
  "MT-22": { handler: "publish_materials_action", actions: ["publish_board_pack"] },
  "MT-23": { handler: "document_ack_wait", actions: ["track_acknowledgements"] },
  "MT-24": { handler: "meeting_reminders_action", actions: ["send_reminders"] },
  "MT-25": { handler: "readiness_check_action", actions: ["resolve_readiness"] },
};

/** Partial catalogue steps can open their native management UI without claiming external delivery. */
export function preTemplateActions(step: TemplateBuilderStep): readonly PreTemplateAction[] {
  if (step.phase !== "invitations" || !["supported", "partial"].includes(step.capabilityStatus) ||
      !Object.prototype.hasOwnProperty.call(preRoutes, step.catalogId)) return [];
  const route = preRoutes[step.catalogId];
  return step.handler === route.handler ? route.actions : [];
}

const postRoutes: Record<string, { handler: string; action: PostTemplateAction }> = {
  "MT-34": { handler: "prepare_minutes_action", action: "prepare_minutes" },
  "MT-35": { handler: "minutes_review_wait", action: "review_minutes" },
  "MT-36": { handler: "minutes_approval_wait", action: "review_minutes" },
  "MT-37": { handler: "publish_minutes_action", action: "publish_minutes" },
  "MT-38": { handler: "action_followup_wait", action: "action_followup" },
  "MT-39": { handler: "meeting_feedback_action", action: "meeting_feedback" },
  "MT-40": { handler: "archive_meeting_action", action: "archive_meeting" },
};

/** Allowlisted native control entry points. Never execute arbitrary saved handler strings. */
export function liveTemplateRoute(step: TemplateBuilderStep) {
  if (step.phase !== "during_meeting" || step.capabilityStatus !== "supported" ||
      !Object.prototype.hasOwnProperty.call(liveRoutes, step.catalogId)) return undefined;
  const route = liveRoutes[step.catalogId];
  return step.handler === route.handler ? route : undefined;
}

export function postTemplateAction(step: TemplateBuilderStep): PostTemplateAction | undefined {
  if (step.phase !== "post_meeting" || step.capabilityStatus !== "supported" ||
      !Object.prototype.hasOwnProperty.call(postRoutes, step.catalogId)) return undefined;
  const route = postRoutes[step.catalogId];
  return step.handler === route.handler ? route.action : undefined;
}
