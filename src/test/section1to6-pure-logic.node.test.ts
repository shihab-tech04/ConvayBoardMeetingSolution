import { describe, expect, it } from "vitest";
import { validateMeetingWorkflowConfig } from "../app/services/administration/meetingWorkflowAdminService";
import {
  createDefaultVotingPolicyParameters,
  validateVotingPolicyDraft,
} from "../app/pages/administration/votingPolicyDrafts";
import {
  ANALYTICS_PRESENTATION,
  reportDrawer,
  reportKpis,
} from "../app/pages/archive-reports/analyticsPresentation";
import type { ReportResult } from "../app/pages/archive-reports/scopedAnalytics";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const USER_1 = "22222222-2222-4222-8222-222222222222";
const USER_2 = "33333333-3333-4333-8333-333333333333";

describe("Section 1–6 pure logic contracts", () => {
  it("validates meeting workflows and deduplicates sequential reviewers", () => {
    expect(() => validateMeetingWorkflowConfig({
      name: "ab",
      steps: [{ name: "Step 1", approver_ids: [USER_1] }],
    })).toThrow(/between 3 and 160/i);

    expect(() => validateMeetingWorkflowConfig({
      name: "Board Approval Flow",
      steps: [],
    })).toThrow(/between 1 and 20/i);

    expect(() => validateMeetingWorkflowConfig({
      name: "Board Approval Flow",
      steps: [{ name: "Step 1", approver_ids: ["not-a-uuid"] }],
    })).toThrow(/invalid reviewer uuid/i);

    const normalized = validateMeetingWorkflowConfig({
      name: "  Board Approval Flow  ",
      description: " Two-stage approval ",
      steps: [
        { name: "Secretary Review", approver_ids: [USER_1, USER_1] },
        { name: "Chair Sign-Off", approver_ids: [USER_2] },
      ],
    });
    expect(normalized.name).toBe("Board Approval Flow");
    expect(normalized.steps).toHaveLength(2);
    expect(normalized.steps[0].approver_ids).toEqual([USER_1]);
  });

  it("validates voting policy tenant, policy ID and majority ratio", () => {
    const validParams = {
      ...createDefaultVotingPolicyParameters(),
      applicable_to: "Board resolutions",
      eligible_voters: "Voting directors",
    };
    expect(validateVotingPolicyDraft({
      tenantId: TENANT_ID,
      policyId: "ordinary_board",
      expectedRevision: 0,
      requestId: USER_1,
      parameters: validParams,
    })).toBeNull();

    expect(validateVotingPolicyDraft({
      tenantId: TENANT_ID,
      policyId: "bad id!",
      expectedRevision: 0,
      requestId: USER_1,
      parameters: validParams,
    })).toMatch(/letters, numbers/i);
  });

  it("keeps participation reporting honest about unverified attendance", () => {
    const keys = reportDrawer(ANALYTICS_PRESENTATION.participation).flatMap((column) =>
      column.type === "col" ? [column.col.key] : column.group.cols.map((item) => item.key),
    );
    expect(keys).toContain("attendance_status");
    expect(keys).toContain("current_present_count");
    expect(keys).toContain("recorded_away_people");
    expect(keys).not.toContain("virtual_link");

    const unverifiedKpis = reportKpis("participation", {
      total: 2,
      metrics: { participants: 0, unknown_participation: 2, in_person: 0, virtual: 2 },
    } as ReportResult);
    expect(unverifiedKpis[2].value).toBe("Unverified");
  });
});
