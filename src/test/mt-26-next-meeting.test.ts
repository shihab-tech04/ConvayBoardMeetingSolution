import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { convayAuth } from "../app/services/supabase/convayAuth";
import { createNextMeeting, nextMeetingDefaults, readNextMeetingSource } from "../app/pages/return-register/meetingNextCreation";

vi.mock("../app/services/supabase/convayAuth", () => ({
  convayAuth: { authenticatedRequest: vi.fn() },
}));
const send = vi.mocked(convayAuth.authenticatedRequest);
beforeEach(() => send.mockReset());

const next = {
  meeting_title: "Next Meeting", committee: "Board", meeting_type: "Regular",
  meeting_date: "2026-12-18", start_time: "10:00", end_time: "12:00",
  time_zone: "Asia/Dhaka (GMT+6)", mode: "Physical",
};
const command = {
  sourceMeetingId: "MTG-2026-001", sourceTenantId: null, sourceRevision: 3, requestId: "intent-1", next,
};
const newId = "MTG-2026-002";
const successAck = {
  source_meeting_id: command.sourceMeetingId,
  new_meeting_id: newId,
  request_id: command.requestId,
  outcome: "created",
};
const validRow = {
  record_id: newId, revision: 1, tenant_id: null,
  payload: {
    id: newId,
    meeting_id: newId,
    source_meeting_id: command.sourceMeetingId,
    approval_status: "Draft",
  },
};
function mockJson(value: unknown): Response {
  return { json: async () => value } as Response;
}

describe("MT-26 Create Next Meeting fail-closed source contract", () => {
  it("offers allowed context only from Completed, without carrying old sensitive fields", () => {
    expect(nextMeetingDefaults({
      id: command.sourceMeetingId, approval_status: "Completed",
      meeting_title: "Board Meeting", committee: "Board", meeting_type: "Regular",
      language: "English", meeting_date: "2024-01-01",
      activity_history: ["private"], approval_remark: "private", tenant_id: "forged",
    })).toEqual({
      meeting_title: "Board Meeting", committee: "Board",
      meeting_type: "Regular", language: "English",
    });
  });

  it("denies other statuses and missing source ID before any network call", () => {
    expect(() => nextMeetingDefaults({ id: "1", status: "Cancelled" })).toThrow();
    expect(() => nextMeetingDefaults({ id: "1", status: "Draft" })).toThrow();
    expect(() => nextMeetingDefaults({ status: "Completed" })).toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it("uses a stable request key, exact revision, then independently verifies saved Draft", async () => {
    send.mockResolvedValueOnce(mockJson(successAck)).mockResolvedValueOnce(mockJson([validRow]));
    await expect(createNextMeeting(command)).resolves.toMatchObject({
      new_meeting_id: newId, outcome: "created",
    });
    expect(send).toHaveBeenCalledTimes(2);
    const [path, options] = send.mock.calls[0];
    expect(path).toBe("/rest/v1/rpc/convay_create_next_meeting");
    const payload = JSON.parse(String(options?.body));
    expect(payload).toEqual({
      p_source_meeting_id: command.sourceMeetingId,
      p_expected_source_revision: 3,
      p_request_id: "intent-1",
      p_next_values: next,
    });
    expect(send.mock.calls[1][0]).toContain("record_id=eq." + newId);
    expect(send.mock.calls[1][1]).toMatchObject({ method: "GET" });
  });

  it("accepts explicit idempotent retry only if record is independently persisted", async () => {
    send.mockResolvedValueOnce(mockJson({
      ...successAck, outcome: "already_created",
    })).mockResolvedValueOnce(mockJson([validRow]));
    await expect(createNextMeeting(command)).resolves.toMatchObject({
      new_meeting_id: newId, outcome: "already_created",
    });
  });

  it("rejects malformed review, missing revision or extra forged field without network", async () => {
    await expect(createNextMeeting({ ...command, sourceRevision: 0 })).rejects.toThrow("revision");
    await expect(createNextMeeting({
      ...command, next: { ...next, approval_status: "Approved" } as never,
    })).rejects.toThrow("Unapproved");
    await expect(createNextMeeting({
      ...command, next: { ...next, meeting_date: "" },
    })).rejects.toThrow("Missing meeting_date");
    expect(send).not.toHaveBeenCalled();
  });

  it("denies invalid next meeting schedules without calling the backend RPC", async () => {
    for (const changes of [
      { meeting_date: "2026-02-30" },
      { start_time: "14:00", end_time: "13:00" },
      { start_time: "25:00" },
      { time_zone: "Unapproved/Zone" },
    ]) {
      await expect(createNextMeeting({
        ...command, next: { ...next, ...changes },
      })).rejects.toThrow();
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses wrong-source, source-ID reuse and missing ACK without readback", async () => {
    send.mockResolvedValueOnce(mockJson({
      ...successAck, source_meeting_id: "wrong",
    }));
    await expect(createNextMeeting(command)).rejects.toThrow("did not confirm");
    send.mockResolvedValueOnce(mockJson({
      ...successAck, new_meeting_id: command.sourceMeetingId,
    }));
    await expect(createNextMeeting(command)).rejects.toThrow("did not confirm");
    send.mockResolvedValueOnce(mockJson(null));
    await expect(createNextMeeting(command)).rejects.toThrow("did not confirm");
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("rejects absent, duplicated, malformed or unreadable persisted records", async () => {
    for (const badRows of [[], [validRow, validRow], null, [{}], [{ record_id: newId }]]) {
      send.mockResolvedValueOnce(mockJson(successAck)).mockResolvedValueOnce(mockJson(badRows));
      await expect(createNextMeeting(command)).rejects.toThrow("could not be verified");
    }
  });

  it("rejects altered source provenance, state, identity or nonpositive revision", async () => {
    const badRows = [
      { ...validRow, payload: { ...validRow.payload, source_meeting_id: "OTHER" } },
      { ...validRow, payload: { ...validRow.payload, approval_status: "Completed" } },
      { ...validRow, payload: { ...validRow.payload, id: "wrong" } },
      { ...validRow, revision: 0 },
      { ...validRow, record_id: "other" },
    ];
    for (const row of badRows) {
      send.mockResolvedValueOnce(mockJson(successAck)).mockResolvedValueOnce(mockJson([row]));
      await expect(createNextMeeting(command)).rejects.toThrow("did not persist");
    }
  });

  it("propagates readback failures and keeps retry ID unchanged", async () => {
    send.mockResolvedValueOnce(mockJson(successAck))
      .mockRejectedValueOnce(new Error("Record read denied"))
      .mockResolvedValueOnce(mockJson({ ...successAck, outcome: "already_created" }))
      .mockResolvedValueOnce(mockJson([validRow]));
    await expect(createNextMeeting(command)).rejects.toThrow("Record read denied");
    await expect(createNextMeeting(command)).resolves.toMatchObject({
      outcome: "already_created",
    });
    const initial = JSON.parse(String(send.mock.calls[0][1]?.body));
    const retried = JSON.parse(String(send.mock.calls[2][1]?.body));
    expect(initial.p_request_id).toBe(retried.p_request_id);
  });
});

describe("MT-26 deployed company scope", () => {
  const tenant = "11111111-1111-4111-8111-111111111111";
  const other = "22222222-2222-4222-8222-222222222222";
  const source = {
    record_id: command.sourceMeetingId, tenant_id: tenant, revision: 3,
    payload: {
      id: command.sourceMeetingId, meeting_id: command.sourceMeetingId, approval_status: "Completed",
      meeting_title: "Source Board", committee: "Board", meeting_type: "Regular",
    },
  };

  it("loads the authoritative company source and preserves its verified revision, context and workspace", async () => {
    send.mockResolvedValueOnce(mockJson([source]));
    await expect(readNextMeetingSource(command.sourceMeetingId, tenant)).resolves.toMatchObject({
      sourceMeetingId: command.sourceMeetingId, sourceTenantId: tenant, sourceRevision: 3,
      defaults: { meeting_title: "Source Board", committee: "Board", meeting_type: "Regular" },
    });
    expect(send.mock.calls[0][0]).toContain("select=record_id%2Crevision%2Cpayload%2Ctenant_id");
    expect(send.mock.calls[0][1]).toMatchObject({ method: "GET" });
  });

  it("preserves verified legacy null scope and accepts authoritative scope for an unbound register row", async () => {
    send.mockResolvedValueOnce(mockJson([{ ...source, tenant_id: null }]));
    await expect(readNextMeetingSource(command.sourceMeetingId, null)).resolves.toMatchObject({ sourceTenantId: null });
    send.mockResolvedValueOnce(mockJson([source]));
    await expect(readNextMeetingSource(command.sourceMeetingId)).resolves.toMatchObject({ sourceTenantId: tenant });
  });

  it("rejects stale or cross-company source rows, unverified scope, duplicate identity and non-completed source", async () => {
    for (const rows of [null, [], [source, source], [{ ...source, tenant_id: other }],
      [{ ...source, tenant_id: undefined }], [{ ...source, tenant_id: "invalid" }],
      [{ ...source, record_id: "wrong" }], [{ ...source, revision: 0 }],
      [{ ...source, payload: { ...source.payload, id: "wrong" } }],
      [{ ...source, payload: { ...source.payload, meeting_id: "wrong" } }],
      [{ ...source, payload: { ...source.payload, approval_status: "Draft" } }]]) {
      send.mockResolvedValueOnce(mockJson(rows));
      await expect(readNextMeetingSource(command.sourceMeetingId, tenant)).rejects.toThrow();
    }
  });

  it("creates company follow-up through existing RPC without writable tenant metadata and verifies the exact persisted workspace", async () => {
    send.mockResolvedValueOnce(mockJson(successAck)).mockResolvedValueOnce(mockJson([{ ...validRow, tenant_id: tenant }]));
    await expect(createNextMeeting({ ...command, sourceTenantId: tenant })).resolves.toMatchObject({ new_meeting_id: newId });
    expect(JSON.parse(String(send.mock.calls[0][1]?.body))).toEqual({
      p_source_meeting_id: command.sourceMeetingId, p_expected_source_revision: 3,
      p_request_id: "intent-1", p_next_values: next,
    });
    expect(send.mock.calls[1][0]).toContain("select=record_id,payload,revision,tenant_id");
  });

  it("rejects missing or cross-company readback and invalid caller scope", async () => {
    for (const tenant_id of [undefined, null, other]) {
      send.mockResolvedValueOnce(mockJson(successAck)).mockResolvedValueOnce(mockJson([{ ...validRow, tenant_id }]));
      await expect(createNextMeeting({ ...command, sourceTenantId: tenant })).rejects.toThrow("workspace");
    }
    await expect(createNextMeeting({ ...command, sourceTenantId: "invalid" })).rejects.toThrow("workspace");
    expect(send).toHaveBeenCalledTimes(6);
  });

  it("uses the same reviewed modal and authoritative read/write path for legacy and company sources", () => {
    const page = readFileSync("src/app/pages/return-register/OnlineReturnRegisterPage.tsx", "utf8");
    expect(page).not.toContain("scoped_blocked");
    expect(page).not.toContain("Pending Backend PR #463");
    expect(page).toContain("readNextMeetingSource(sourceId, entityWorkspace(row))");
    expect(page).toContain("sourceTenantId: source.sourceTenantId");
    expect(page).toContain("sourceTenantId: nextMeetingModal.sourceTenantId");
    expect(page).toContain("entityWorkspace(body) === nextMeetingModal.sourceTenantId");
    expect(page).toContain("void handleSubmitNextMeeting()");
  });
});
