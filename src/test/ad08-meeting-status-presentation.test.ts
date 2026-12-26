import { beforeEach, describe, expect, it, vi } from "vitest";
import { convayAuth } from "../app/services/supabase/convayAuth";
import { readStatusPresentations, readStatusSettings, saveStatusSetting, type StatusIntent } from "../app/pages/administration/meetingStatusPresentation";

vi.mock("../app/services/supabase/convayAuth", () => ({ convayAuth: { authenticatedRequest: vi.fn() } }));
const request = vi.mocked(convayAuth.authenticatedRequest);
const response = (data: unknown, ok = true) => ({ ok, json: async () => data }) as Response;
const intent: StatusIntent = { tenant: null, key: "draft", revision: 0,
  requestId: "10000000-0000-4000-8000-000000000001", enabled: true, labelEn: "Preparation", labelBn: "প্রস্তুতি", tone: "neutral" };
const presentation = { status_key: "draft", label_en: "Preparation", label_bn: "প্রস্তুতি", tone: "neutral" };
const setting = { ...presentation, default_label: "Draft", default_tone: "neutral", enabled: true, revision: 1 };
const receipt = { ...presentation, tenant_id: null, enabled: true, revision: 1, request_id: intent.requestId };
beforeEach(() => request.mockReset());
describe("meeting status presentation", () => {
  it("rejects wrong-scope and malformed reads", async () => {
    request.mockResolvedValueOnce(response({ tenant_id: "other", statuses: [presentation] }));
    await expect(readStatusPresentations(null)).rejects.toThrow("Invalid");
    request.mockResolvedValueOnce(response({ tenant_id: null, statuses: [{ ...presentation, tone: "custom-css" }] }));
    await expect(readStatusPresentations(null)).rejects.toThrow("Invalid");
    request.mockResolvedValueOnce(response({ tenant_id: null, statuses: [{ ...setting, revision: -0.5 }] }));
    await expect(readStatusSettings(null)).rejects.toThrow("Invalid");
  });
  it("saves only after a matching receipt and readback", async () => {
    request.mockResolvedValueOnce(response(receipt)).mockResolvedValueOnce(response({ tenant_id: null, statuses: [setting] }));
    expect(await saveStatusSetting(intent)).toEqual([setting]);
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toMatchObject({
      p_status_key: "draft", p_request_id: intent.requestId, p_expected_revision: 0 });
    expect(request.mock.calls[1][0]).toContain("convay_meeting_status_admin_read");
  });
  it("rejects conflicting receipts, changed readback and invalid labels", async () => {
    await expect(saveStatusSetting({ ...intent, labelEn: "" })).rejects.toThrow("valid");
    expect(request).not.toHaveBeenCalled();
    request.mockResolvedValueOnce(response({ ...receipt, request_id: "wrong" }));
    await expect(saveStatusSetting(intent)).rejects.toThrow("not confirmed");
    request.mockResolvedValueOnce(response(receipt)).mockResolvedValueOnce(response({ tenant_id: null, statuses: [{ ...setting, revision: 2 }] }));
    await expect(saveStatusSetting(intent)).rejects.toThrow("changed");
  });
  it("confirms reset without changing a machine key", async () => {
    const reset = { ...setting, enabled: false, label_en: null, label_bn: null, tone: null };
    request.mockResolvedValueOnce(response({ ...reset, tenant_id: null, request_id: intent.requestId }))
      .mockResolvedValueOnce(response({ tenant_id: null, statuses: [reset] }));
    expect(await saveStatusSetting({ ...intent, enabled: false })).toEqual([reset]);
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toMatchObject({ p_status_key: "draft", p_label_en: null, p_tone: null });
  });
});
