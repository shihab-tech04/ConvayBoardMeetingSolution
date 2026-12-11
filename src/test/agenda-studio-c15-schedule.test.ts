import { describe, expect, it, vi } from "vitest";
import { bindApprovedAgendaVersionSetToMeeting } from "../app/components/agenda/studio/agendaLifecycleIntegration";
import { DEFAULT_FAIL_CLOSED_CAPABILITIES, type AgendaStudioRpcTransport } from "../app/components/agenda/studio/agendaStudioApi";

const hash = "a".repeat(64);
const requestId = "12345678-1234-4234-8234-123456789abc";
const tenantId = "12345678-1234-4234-8234-123456789abd";
const caps = { ...DEFAULT_FAIL_CLOSED_CAPABILITIES, rpcAvailable: true, c15MeetingBindSetAvailable: true, c15MeetingScheduleAvailable: true };
const input = { capabilities: caps, meetingId: "MTG-1", expectedMeetingRevision: "9007199254740993", tenantId, requestId, scheduleNow: true,
  pins: [{ agenda_root_id: "AGD-1", approved_version_no: 1, approved_content_sha256: hash }] };
const data = { meeting_id: "MTG-1", meeting_revision: "9007199254740995",
  scheduled: true, meeting_status: "Scheduled", bindings: [{ agenda_root_id: "AGD-1", bound_version_no: 1, bound_content_sha256: hash, meeting_revision: "9007199254740994" }] };
const receipt = { ok: true, request_id: requestId, tenant_id: tenantId, revision: data.meeting_revision, data };

describe("C15 atomic schedule intent and receipt", () => {
  it("does not invoke when scheduling authorization is absent", async () => {
    const invoke = vi.fn();
    const result = await bindApprovedAgendaVersionSetToMeeting({ ...input, rpcClient: { invoke } as AgendaStudioRpcTransport, capabilities: { ...caps, c15MeetingScheduleAvailable: false } });
    expect(result.ok).toBe(false); expect(invoke).not.toHaveBeenCalled();
  });
  it("sends explicit schedule intent and preserves exact bigint revisions", async () => {
    const invoke = vi.fn().mockResolvedValue(receipt);
    const result = await bindApprovedAgendaVersionSetToMeeting({ ...input, rpcClient: { invoke } as AgendaStudioRpcTransport });
    expect(invoke.mock.calls[0][1]).toMatchObject({ request_id: requestId, tenant_id: tenantId, expected_revision: input.expectedMeetingRevision, args: { schedule_now: true, pins: input.pins } });
    expect(result.bindingSet).toMatchObject({ scheduled: true, meetingStatus: "Scheduled", meetingRevision: data.meeting_revision });
  });
  it("recovers a lost scheduling acknowledgement using only the same UUID", async () => {
    const invoke = vi.fn().mockResolvedValueOnce({ ok: false, code: "UNKNOWN_COMMIT" }).mockResolvedValueOnce(receipt);
    const result = await bindApprovedAgendaVersionSetToMeeting({ ...input, rpcClient: { invoke } as AgendaStudioRpcTransport });
    expect(invoke.mock.calls.map(call => call[0])).toEqual(["meeting_bind_approved_set", "result"]);
    expect(invoke.mock.calls[1][1]).toMatchObject({ request_id: requestId, args: { lookup_request_id: requestId, meeting_id: input.meetingId } });
    expect(result).toMatchObject({ ok: true, recovered: true, bindingSet: { scheduled: true } });
  });
  it.each([{}, { scheduled: true }, { meeting_status: "Scheduled" }, { scheduled: true, meeting_status: "Draft" }])("rejects incomplete scheduling evidence %j", async (fields) => {
    const bad = { ...receipt, data: { ...data, scheduled: undefined, meeting_status: undefined, ...fields } };
    const invoke = vi.fn().mockResolvedValue(bad);
    expect(await bindApprovedAgendaVersionSetToMeeting({ ...input, rpcClient: { invoke } as AgendaStudioRpcTransport })).toMatchObject({ ok: false, uncertain: true });
  });
  it("does not reinterpret an unexpected scheduled receipt as binding-only success", async () => {
    const invoke = vi.fn().mockResolvedValue(receipt);
    expect(await bindApprovedAgendaVersionSetToMeeting({ ...input, scheduleNow: false, rpcClient: { invoke } as AgendaStudioRpcTransport })).toMatchObject({ ok: false, uncertain: true });
    expect(invoke.mock.calls[0][1].args).not.toHaveProperty("schedule_now");
  });
});
