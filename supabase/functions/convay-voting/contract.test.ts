import test from "node:test";
import assert from "node:assert/strict";
import {
  confirmsVotingMutation,
  parseRequest,
  projectReceipt,
  record,
  uuid,
  type Scope,
  type WorkspaceView,
} from "./contract";

const SCOPE: Scope = {
  tenantId: "11111111-1111-4111-8111-111111111111",
  meetingId: "MTG-2026-001",
  sessionId: "SES-2026-001",
};

const ACTOR_ID = "22222222-2222-4222-8222-222222222222";

function baseWorkspace(): WorkspaceView {
  return {
    ...SCOPE,
    quorumMet: true,
    canManage: true,
    eligibleAgendaIds: ["AG-1"],
    policies: [
      {
        policyId: "POL-1",
        version: 1,
        method: "Open",
        comparison: "gt",
        numerator: 1,
        denominator: 2,
        basis: "votes_cast",
      },
    ],
    motions: [
      {
        motionId: "33333333-3333-4333-8333-333333333333",
        agendaId: "AG-1",
        title: "Approve Q4 Budget",
        wording: "Resolved to approve the Q4 budget.",
        proposerId: ACTOR_ID,
        seconderId: null,
        votingRequired: true,
      },
    ],
    rounds: [
      {
        roundId: "44444444-4444-4444-8444-444444444444",
        motionId: "33333333-3333-4333-8333-333333333333",
        round: 1,
        state: "Open",
        method: "Open",
        policyId: "POL-1",
        policyVersion: 1,
        for: 1,
        against: 0,
        abstain: 0,
        myRecorded: true,
        canCast: false,
        ballots: [{ voter: ACTOR_ID, choice: "For" }],
      },
    ],
    recusals: [],
  };
}

test("record and uuid validate inputs strictly", () => {
  assert.equal(record({ a: 1 }), true);
  assert.equal(record(null), false);
  assert.equal(record([]), false);
  assert.equal(uuid(SCOPE.tenantId), true);
  assert.equal(uuid("not-a-uuid"), false);
});

test("parseRequest validates scope and commands and rejects malformed payloads", () => {
  const valid = parseRequest({
    ...SCOPE,
    command: {
      action: "cast",
      roundId: "44444444-4444-4444-8444-444444444444",
      choice: "For",
      requestId: "vote_abc123",
    },
  });
  assert.ok(valid);
  assert.equal(valid.command.action, "cast");

  const invalidChoice = parseRequest({
    ...SCOPE,
    command: {
      action: "cast",
      roundId: "44444444-4444-4444-8444-444444444444",
      choice: "Maybe",
      requestId: "vote_abc123",
    },
  });
  assert.equal(invalidChoice, null);

  const invalidTenant = parseRequest({
    ...SCOPE,
    tenantId: "bad-tenant",
    command: { action: "workspace" },
  });
  assert.equal(invalidTenant, null);
});

test("projectReceipt rejects duplicate IDs, mismatched tallies, and secret ballot leaks", () => {
  const valid = projectReceipt(baseWorkspace(), SCOPE, { action: "workspace" });
  assert.ok(valid);

  // Duplicate motion ID (case-insensitive UUID)
  const dupMotion = baseWorkspace();
  dupMotion.motions.push({
    ...dupMotion.motions[0],
    motionId: dupMotion.motions[0].motionId.toUpperCase(),
  });
  assert.equal(projectReceipt(dupMotion, SCOPE, { action: "workspace" }), null);

  // Mismatched tally vs named ballots
  const badTally = baseWorkspace();
  badTally.rounds[0].for = 2;
  assert.equal(projectReceipt(badTally, SCOPE, { action: "workspace" }), null);

  // Secret ballot leaking live totals while Open
  const secretLeak = baseWorkspace();
  secretLeak.rounds[0] = {
    ...secretLeak.rounds[0],
    method: "Secret Ballot",
    ballots: undefined,
    for: 1,
    against: 0,
    abstain: 0,
  };
  assert.equal(projectReceipt(secretLeak, SCOPE, { action: "workspace" }), null);

  // Valid sealed Open secret ballot (no ballots, no live totals)
  const validSecret = baseWorkspace();
  validSecret.rounds[0] = {
    roundId: "44444444-4444-4444-8444-444444444444",
    motionId: "33333333-3333-4333-8333-333333333333",
    round: 1,
    state: "Open",
    method: "Secret Ballot",
    policyId: "POL-1",
    policyVersion: 1,
    myRecorded: true,
  };
  assert.ok(projectReceipt(validSecret, SCOPE, { action: "workspace" }));
});

test("confirmsVotingMutation verifies server readback across mutations", () => {
  const ws = baseWorkspace();

  const castCmd = {
    action: "cast" as const,
    roundId: "44444444-4444-4444-8444-444444444444",
    choice: "For" as const,
    requestId: "vote_req_1",
  };
  const castReceipt = projectReceipt(
    { ...SCOPE, action: "cast", requestId: "vote_req_1", roundId: castCmd.roundId },
    SCOPE,
    castCmd,
  );
  assert.ok(castReceipt);
  assert.equal(confirmsVotingMutation(SCOPE, ACTOR_ID, castCmd, castReceipt, ws), true);

  const recuseCmd = {
    action: "recuse" as const,
    agendaId: "AG-1",
    voterId: ACTOR_ID,
    requestId: "vote_req_2",
  };
  const recuseReceipt = projectReceipt(
    { ...SCOPE, action: "recuse", requestId: "vote_req_2", agendaId: "AG-1", voterId: ACTOR_ID },
    SCOPE,
    recuseCmd,
  );
  assert.ok(recuseReceipt);
  assert.equal(confirmsVotingMutation(SCOPE, ACTOR_ID, recuseCmd, recuseReceipt, ws), false);

  ws.recusals.push({ agendaId: "AG-1", voterId: ACTOR_ID });
  assert.equal(confirmsVotingMutation(SCOPE, ACTOR_ID, recuseCmd, recuseReceipt, ws), true);
});
