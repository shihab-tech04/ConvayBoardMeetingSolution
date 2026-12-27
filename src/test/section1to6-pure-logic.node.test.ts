import test from "node:test";
import assert from "node:assert/strict";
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

test("validateMeetingWorkflowConfig enforces valid name and 1..20 sequential reviewers", () => {
  assert.throws(
    () =>
      validateMeetingWorkflowConfig({
        name: "ab",
        steps: [{ name: "Step 1", approver_ids: [USER_1] }],
      }),
    /between 3 and 160/i,
  );

  assert.throws(
    () =>
      validateMeetingWorkflowConfig({
        name: "Board Approval Flow",
        steps: [],
      }),
    /between 1 and 20/i,
  );

  assert.throws(
    () =>
      validateMeetingWorkflowConfig({
        name: "Board Approval Flow",
        steps: [{ name: "Step 1", approver_ids: ["not-a-uuid"] }],
      }),
    /invalid reviewer uuid/i,
  );

  const normalized = validateMeetingWorkflowConfig({
    name: "  Board Approval Flow  ",
    description: " Two-stage approval ",
    steps: [
      { name: "Secretary Review", approver_ids: [USER_1, USER_1] },
      { name: "Chair Sign-Off", approver_ids: [USER_2] },
    ],
  });
  assert.equal(normalized.name, "Board Approval Flow");
  assert.equal(normalized.steps.length, 2);
  assert.deepEqual(normalized.steps[0].approver_ids, [USER_1]);
});

test("validateVotingPolicyDraft enforces valid tenant, policy ID, and majority ratio", () => {
  const validParams = {
    ...createDefaultVotingPolicyParameters(),
    applicable_to: "Board resolutions",
    eligible_voters: "Voting directors",
  };
  assert.equal(
    validateVotingPolicyDraft({
      tenantId: TENANT_ID,
      policyId: "ordinary_board",
      expectedRevision: 0,
      requestId: USER_1,
      parameters: validParams,
    }),
    null,
  );

  assert.match(
    validateVotingPolicyDraft({
      tenantId: TENANT_ID,
      policyId: "bad id!",
      expectedRevision: 0,
      requestId: USER_1,
      parameters: validParams,
    }) ?? "",
    /letters, numbers/i,
  );
});

test("participation presentation exposes recorded/unverified attendance fields cleanly without leaking restricted virtual links", () => {
  const keys = reportDrawer(ANALYTICS_PRESENTATION.participation).flatMap((c) =>
    c.type === "col" ? [c.col.key] : c.group.cols.map((x) => x.key),
  );
  assert.ok(keys.includes("attendance_status"));
  assert.ok(keys.includes("current_present_count"));
  assert.ok(keys.includes("recorded_away_people"));
  assert.ok(!keys.includes("virtual_link"));

  const unverifiedKpis = reportKpis("participation", {
    total: 2,
    metrics: { participants: 0, unknown_participation: 2, in_person: 0, virtual: 2 },
  } as ReportResult);
  assert.equal(unverifiedKpis[2].value, "Unverified");
});
