import test from "node:test";
import assert from "node:assert/strict";
import { confirmsVotingMutation, parseDiscovery, parseRequest, projectReceipt, record, uuid, verifiedSession, type Scope, type WorkspaceView } from "./contract";

const scope: Scope = {
  tenantId: "11111111-1111-4111-8111-111111111111",
  meetingId: "MTG-2026-001",
  sessionId: "SES-2026-001",
};
const actor = "22222222-2222-4222-8222-222222222222";
const motionId = "33333333-3333-4333-8333-333333333333";
const roundId = "44444444-4444-4444-8444-444444444444";
const requestId = "vote_request_1234567890123456";

function workspace(): WorkspaceView {
  return {
    ...scope, quorumMet: true, canManage: true, eligibleAgendaIds: ["AG-1"], recusals: [],
    policies: [{ policyId: "POL-1", version: 1, method: "Open", comparison: "gt", numerator: 1, denominator: 2, basis: "cast", seconderRequired: false, reopenAllowed: true }],
    motions: [{ motionId, agendaId: "AG-1", title: "Approve Q4 Budget", wording: "Approve the budget.", proposerId: actor, seconderId: null, notes: "", amendments: "", votingRequired: true, createdAt: "2026-12-30T10:00:00Z" }],
    rounds: [{ roundId, motionId, round: 1, state: "Open", method: "Open", policyId: "POL-1", policyVersion: 1, priorRound: null, reopenReason: null, voteTitle: "Approve Q4 Budget", voteNotes: "", for: 1, against: 0, abstain: 0, myRecorded: true, canCast: false, reopenAllowed: true, ballots: [{ voter: actor, choice: "For" }] }],
  };
}

test("validates identities, discovery, commands and verified token session", () => {
  assert.equal(record(null), false);
  assert.equal(record([]), false);
  assert.equal(uuid(scope.tenantId), true);
  assert.equal(uuid("invalid"), false);
  assert.deepEqual(parseDiscovery({ meetingId: scope.meetingId, sessionId: scope.sessionId, command: { action: "discover" } }), { meetingId: scope.meetingId, sessionId: scope.sessionId });
  assert.equal(parseDiscovery({ meetingId: scope.meetingId, sessionId: scope.sessionId, command: { action: "discover", actor } }), null);
  const command = { action: "cast", roundId, choice: "For", requestId };
  assert.deepEqual(parseRequest({ ...scope, command }), { scope, command });
  assert.equal(parseRequest({ ...scope, command: { ...command, choice: "Maybe" } }), null);
  assert.equal(parseRequest({ ...scope, tenantId: "invalid", command }), null);
  assert.equal(parseRequest({ ...scope, command: { ...command, actor } }), null);
  assert.equal(parseRequest({ ...scope, command: { ...command, requestId: "short" } }), null);
  const claims = Buffer.from(JSON.stringify({ sub: actor, session_id: scope.tenantId, exp: 2000 })).toString("base64url");
  assert.equal(verifiedSession(`x.${claims}.y`, actor, 1000), scope.tenantId);
  assert.equal(verifiedSession(`x.${claims}.y`, actor, 2000000), null);
  assert.equal(verifiedSession(`x.${claims}.y`, scope.tenantId, 1000), null);
});

test("projects only consistent, scoped and sealed voting data", () => {
  const valid = workspace();
  assert.ok(projectReceipt(valid, scope, { action: "workspace" }));
  const duplicate = workspace();
  duplicate.motions.push({ ...duplicate.motions[0], motionId: motionId.toUpperCase() });
  assert.equal(projectReceipt(duplicate, scope, { action: "workspace" }), null);
  const mismatch = workspace();
  mismatch.rounds[0].for = 2;
  assert.equal(projectReceipt(mismatch, scope, { action: "workspace" }), null);
  const secret = workspace();
  secret.rounds[0] = { roundId, motionId, round: 1, state: "Open", method: "Secret Ballot", policyId: "POL-1", policyVersion: 1, priorRound: null, reopenReason: null, myRecorded: true, canCast: false, reopenAllowed: true };
  assert.ok(projectReceipt(secret, scope, { action: "workspace" }));
  secret.rounds[0].for = 1;
  const projected = projectReceipt(secret, scope, { action: "workspace" });
  assert.ok(projected);
  const projectedRound = (projected.rounds as Array<Record<string, unknown>>)[0];
  assert.equal("for" in projectedRound, false);
  assert.equal("ballots" in projectedRound, false);
  assert.equal(projectReceipt(valid, { ...scope, sessionId: "other" }, { action: "workspace" }), null);
});

test("confirms mutations against independent readback", () => {
  const ws = workspace();
  const cast = { action: "cast" as const, roundId, choice: "For" as const, requestId };
  const receipt = projectReceipt({ ...scope, roundId, recorded: true, replayed: false }, scope, cast);
  assert.ok(receipt);
  assert.equal(confirmsVotingMutation(scope, actor, cast, receipt, ws), true);
  ws.rounds[0].myRecorded = false;
  assert.equal(confirmsVotingMutation(scope, actor, cast, receipt, ws), false);
  const recuse = { action: "recuse" as const, agendaId: "AG-1", voterId: actor, requestId };
  const recusalReceipt = projectReceipt({ ...scope, agendaId: "AG-1", voterId: actor, recorded: true, replayed: false }, scope, recuse);
  assert.ok(recusalReceipt);
  assert.equal(confirmsVotingMutation(scope, actor, recuse, recusalReceipt, ws), false);
  ws.recusals.push({ agendaId: "AG-1", voterId: actor });
  assert.equal(confirmsVotingMutation(scope, actor, recuse, recusalReceipt, ws), true);
});
