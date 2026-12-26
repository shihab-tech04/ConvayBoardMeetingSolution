import { beforeEach, describe, expect, it, vi } from "vitest";
import { convayAuth } from "../app/services/supabase/convayAuth";
import { readMeetingNumbering, saveMeetingNumbering, validateNumberingIntent,
  type NumberingIntent } from "../app/pages/administration/meetingNumbering";

vi.mock("../app/services/supabase/convayAuth", () => ({
  convayAuth: { authenticatedRequest: vi.fn() },
}));
const intent: NumberingIntent = {
  tenant: null, expectedRevision: 0, requestId: "10000000-0000-4000-8000-000000000001",
  prefix: "MTG-", minimumDigits: 4, nextValue: 7,
};
const response = (data: unknown, ok = true) => ({ ok, json: async () => data }) as Response;
const request = vi.mocked(convayAuth.authenticatedRequest);
beforeEach(() => request.mockReset());
describe("AD-09 meeting numbering", () => {
  it("validates configuration before sending a mutation", () => {
    for (const change of [{ prefix: "" }, { prefix: "lower" }, { minimumDigits: 13 },
      { nextValue: 0 }, { nextValue: 1.5 }, { expectedRevision: -1 }])
      expect(() => validateNumberingIntent({ ...intent, ...change })).toThrow();
    expect(request).not.toHaveBeenCalled();
  });
  it("requires the exact receipt and authoritative readback, allowing allocated numbers", async () => {
    request.mockResolvedValueOnce(response({ tenant_id: null, revision: 1, request_id: intent.requestId,
      prefix: "MTG-", minimum_digits: 4, next_value: 7 }))
      .mockResolvedValueOnce(response({ tenant_id: null, configured: true, revision: 1,
        prefix: "MTG-", minimum_digits: 4, next_value: 9 }));
    expect((await saveMeetingNumbering(intent)).next_value).toBe(9);
    expect(JSON.parse(String(request.mock.calls[0][1]?.body)).p_request_id).toBe(intent.requestId);
    expect(request.mock.calls[1][0]).toContain("convay_meeting_numbering_read");
  });
  it("rejects mismatched receipts and changed readback", async () => {
    request.mockResolvedValueOnce(response({ tenant_id: null, revision: 1, request_id: "other" }));
    await expect(saveMeetingNumbering(intent)).rejects.toThrow("not confirmed");
    request.mockResolvedValueOnce(response({ tenant_id: null, revision: 1, request_id: intent.requestId,
      prefix: "MTG-", minimum_digits: 4, next_value: 7 }))
      .mockResolvedValueOnce(response({ tenant_id: null, configured: true, revision: 2,
        prefix: "OTHER-", minimum_digits: 4, next_value: 7 }));
    await expect(saveMeetingNumbering(intent)).rejects.toThrow("changed");
  });
  it("rejects a response from another workspace", async () => {
    request.mockResolvedValueOnce(response({ tenant_id: "foreign", configured: false, revision: 0 }));
    await expect(readMeetingNumbering(null)).rejects.toThrow("Invalid");
  });
});
