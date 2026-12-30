import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  computeSafeInitials,
  countUnreadChatMessages,
  dedupeParticipantLinks,
  isRawEntityId,
  projectChatMessages,
  resolveEffectiveActiveSpeaker,
  resolveGovernanceContext,
  resolveUserDisplayName,
  shortDisplayName,
} from "./liveMeetingPanelHelpers.ts";

describe("liveMeetingPanelHelpers", () => {
  it("resolves governance body and quorum rule when meeting.committee stores a GB-<uuid> ID", () => {
    const bodyId = "GB-e4d69fb6-5911-45ed-ac0d-6f4aff9d0d4b";
    const result = resolveGovernanceContext({
      committeeRef: bodyId,
      meetingId: "MTG-2026-0005",
      govBodies: [
        { id: bodyId, body_id: bodyId, body_name: "Audit & Risk Committee", member_count: "5", quorum_requirement: "60%" },
      ],
      partGroups: [
        { governance_body: "Audit & Risk Committee", group_type: "Voting Members", member_count: "5", quorum_rule: "60%" },
      ],
      quorumRules: [
        { body_id: bodyId, body_name: "Audit & Risk Committee", status: "Active", quorum_percent: "60%", minimum_members: "3" },
      ],
    });

    assert.equal(result.displayName, "Audit & Risk Committee");
    assert.equal(result.govBody?.body_name, "Audit & Risk Committee");
    assert.equal(result.partGroup?.member_count, "5");
    assert.equal(result.govQuorumRule?.minimum_members, "3");
    assert.equal(result.boardCommitteeName, "Audit & Risk Committee");
  });

  it("never leaks raw GB-<uuid> as displayName when governance body list has not hydrated", () => {
    const result = resolveGovernanceContext({
      committeeRef: "GB-e4d69fb6-5911-45ed-ac0d-6f4aff9d0d4b",
      govBodies: [],
      partGroups: [],
      quorumRules: [],
    });

    assert.equal(isRawEntityId("GB-e4d69fb6-5911-45ed-ac0d-6f4aff9d0d4b"), true);
    assert.equal(result.displayName, "Governance Body");
  });

  it("resolves participant display names without leaking raw UUIDs or single-digit initials", () => {
    const uuid = "45d05d99-2e74-4b0c-ba77-1c818c647bfe";

    const fromCurrentUser = resolveUserDisplayName({
      userId: uuid,
      bmsUsers: [],
      currentUser: { id: uuid, name: "Dr. Farhana Rahman" },
      participants: [],
      fallbackRole: "Chairperson",
    });
    assert.equal(fromCurrentUser, "Dr. Farhana Rahman");
    assert.equal(computeSafeInitials(fromCurrentUser), "FR");

    const unresolvedUuid = resolveUserDisplayName({
      userId: uuid,
      bmsUsers: [],
      currentUser: { id: "other-id", name: "Other User" },
      participants: [],
      fallbackRole: "Chairperson",
    });
    assert.equal(unresolvedUuid, "Chairperson");
    assert.equal(computeSafeInitials(uuid, "Chairperson"), "CH");
    assert.equal(shortDisplayName("Dr. Farhan Chowdhury"), "Dr. Farhan");
    assert.equal(shortDisplayName("Company Secretary"), "Company Secretary");
    assert.equal(shortDisplayName("Nadia Rahman"), "Nadia Rahman");
  });

  it("deduplicates participant links by user_id preferring highest governance privilege", () => {
    const deduped = dedupeParticipantLinks([
      { meeting_id: "M1", user_id: "u1", participant_type: "Observer", voting_eligible: false, quorum_eligible: false },
      { meeting_id: "M1", user_id: "u1", participant_type: "Chairperson", voting_eligible: true, quorum_eligible: true },
      { meeting_id: "M1", user_id: "u2", participant_type: "Board Member", voting_eligible: true, quorum_eligible: true },
    ]);

    assert.equal(deduped.length, 2);
    assert.equal(deduped.find((l) => l.user_id === "u1")?.participant_type, "Chairperson");
  });

  it("never duplicates the default spotlighted active speaker in the thumbnail strip when activeSpeakerId is empty", () => {
    const list = [{ id: "u1" }, { id: "u2" }, { id: "u3" }];
    const { activeSpeaker, otherParticipants } = resolveEffectiveActiveSpeaker(list, "");

    assert.equal(activeSpeaker?.id, "u1");
    assert.deepEqual(otherParticipants.map((p) => p.id), ["u2", "u3"]);
  });

  it("projects chat messages with agenda context, resolved sender names, and accurate unread count", () => {
    const messages = projectChatMessages({
      meetingId: "MTG-1",
      agendaItems: [{ key: "AG-1", title: "Q3 Budget Review" }],
      bmsUsers: [{ id: "u-chair", name: "Amina Karim" }],
      currentUser: { id: "u-sec", name: "Tanvir Ahmed" },
      participants: [],
      interactions: [
        {
          id: "MSG-1",
          meeting_id: "MTG-1",
          agenda_id: "AG-1",
          user_id: "u-chair",
          interaction_type: "chat",
          content: "Please share slide 4.",
          metadata: { sender: "45d05d99-2e74-4b0c-ba77-1c818c647bfe" },
          created_at: "2026-12-30T08:00:00.000Z",
        },
        {
          id: "MSG-2",
          meeting_id: "MTG-1",
          agenda_id: "AG-1",
          user_id: "u-sec",
          interaction_type: "chat",
          content: "Sharing now.",
          metadata: { sender: "Tanvir Ahmed" },
          created_at: "2026-12-30T08:01:00.000Z",
        },
      ],
    });

    assert.equal(messages.length, 2);
    assert.equal(messages[0].senderName, "Amina Karim");
    assert.equal(messages[0].agendaTitle, "Q3 Budget Review");
    assert.equal(messages[0].isSelf, false);
    assert.equal(messages[1].isSelf, true);

    assert.equal(countUnreadChatMessages(messages, null, "u-sec"), 1);
    assert.equal(countUnreadChatMessages(messages, "2026-12-30T08:00:30.000Z", "u-sec"), 0);
  });
});
