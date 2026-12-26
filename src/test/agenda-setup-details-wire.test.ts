import { describe, expect, it } from "vitest";
import { normalizeAgendaSetupArgs } from "../app/components/agenda/studio/agendaStudioApi";

const setup = {
  id: "temporary", agenda_title: "Board review", agenda_reference: "temporary",
  governance_body_id: "GB-1", committee: "Board", meeting_type: "Regular",
  owner_user_id: "owner", presenter_user_id: "presenter", confidentiality: "Internal",
  agenda_studio: { recipients_to: [{ user_id: "checker" }], recipients_cc: [{ user_id: "cc" }] },
};

describe("agenda setup wire contract", () => {
  it("sends fields, stable body ID and recipients together on create", () => {
    const args = normalizeAgendaSetupArgs(setup, true);
    expect(args).toMatchObject({
      title: "Board review", reference: "", to_user_ids: ["checker"], cc_user_ids: ["cc"],
      fields: { governance_body_id: "GB-1", meeting_type: "Regular", owner_user_id: "owner" },
    });
    expect(args.fields).not.toHaveProperty("committee");
  });
  it("preserves an explicit reference and changed recipients during updates", () => {
    const args = normalizeAgendaSetupArgs({ ...setup, agenda_reference: "BOARD-42",
      agenda_studio: { recipients_to: [{ user_id: "new-checker" }], recipients_cc: [] } }, false);
    expect(args).toMatchObject({ reference: "BOARD-42", to_user_ids: ["new-checker"], cc_user_ids: [] });
  });
  it("does not invent recipients when setup metadata is malformed", () => {
    expect(normalizeAgendaSetupArgs({ ...setup, agenda_studio: {} }, false).to_user_ids).toBeNull();
  });
});
