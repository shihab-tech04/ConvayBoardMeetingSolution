import { describe, expect, it } from "vitest";
import { validateSetupStage, validateFinalSendReadiness } from "../app/components/agenda/studio/agendaValidationAndReadiness";
import { createDefaultStudioMetadata } from "../app/components/agenda/studio/agendaStudioTypes";
import type { AccessSnapshot } from "../app/services/supabase/convayAccess";
import type { AgendaSubmission } from "../app/data/boardMeetingData";

const access: AccessSnapshot = {
  loaded: true, error: null, is_super_admin: false,
  effective_permissions: ["agd_view", "agd_submit", "agd_approve"],
  user_role_ids: [], roles: [], permissions: [], user_assignments: [],
};
const to = "11111111-1111-4111-8111-111111111111";
const cc = "22222222-2222-4222-8222-222222222222";
const recipient = { user_id: to, name: "Checker", email: "", kind: "to" as const };
const scopedEligibility = { to: new Set([to]), cc: new Set([to, cc]) };

describe("Studio scoped submission", () => {
  it("accepts server-eligible Auth IDs absent from the legacy user registry", () => {
    const result = validateSetupStage({
      title: "Board review", recipientsTo: [recipient], recipientsCc: [],
      activeUsers: [], access, ownerUserId: cc, presenterUserId: cc, scopedEligibility,
    });
    expect(result).toEqual({ valid: true, errors: {} });
  });

  it("rejects recipients removed from the scoped directory", () => {
    const result = validateSetupStage({
      title: "Board review", recipientsTo: [recipient], recipientsCc: [],
      activeUsers: [], access, ownerUserId: cc,
      scopedEligibility: { to: new Set(), cc: new Set() },
    });
    expect(result.errors.recipientsTo).toMatch(/unavailable/);
    expect(result.errors.owner_user_id).toBeDefined();
  });

  it("uses the scoped directory for final readiness with the authoritative tree", () => {
    const root = {
      id: "root", agenda_id: "A1", agenda_title: "Board review", parent_agenda_id: null,
      description: "<p>Overview</p>", committee: "Board", governance_body_id: "body",
      meeting_type: "Regular", agenda_category: "Governance", submitting_division: "Finance",
      owner_user_id: cc, presenter_user_id: cc, purpose: "For Discussion", priority: "Normal",
      confidentiality: "Internal", voting_required: "No", approval_status: "Draft",
    } as unknown as AgendaSubmission;
    const child = {
      id: "child", agenda_id: "A1-1", agenda_title: "Item", parent_agenda_id: "root",
      description: "<p>Item details</p>", purpose: "For Discussion", priority: "Normal",
      confidentiality: "Internal", voting_required: "No", estimated_duration: "15 min",
      approval_status: "Draft",
    } as unknown as AgendaSubmission;
    const studio = createDefaultStudioMetadata({ recipients_to: [recipient], template_confirmed: true });
    const result = validateFinalSendReadiness({
      root, allAgendas: [root, child], docLinks: [], documents: [], activeUsers: [],
      access, currentUserId: to, subject: "Board review", studioOverride: studio, scopedEligibility,
    });
    expect(result.blockingReasons.join(" ")).not.toMatch(/Approver\(s\) unavailable|Add at least one agenda item|Select an active (owner|presenter)/);
  });
});
