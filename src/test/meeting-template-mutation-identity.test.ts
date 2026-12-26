import { beforeEach, describe, expect, it, vi } from "vitest";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../app/services/supabase/convayAuth", () => ({
  convayAuth: { authenticatedRequest: request },
}));
import { saveTemplateVersion } from "../app/services/saas/meetingTemplateControl";

const template = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const requestId = "33333333-3333-4333-8333-333333333333";
const input = { request_id: requestId, tenant_id: null, template_id: template, expected_revision: 2 };
const receipt = {
  template_id: template, tenant_id: null, request_id: requestId,
  action: "revise", revision: 3, published_revision: 1, meeting_activation_enabled: false,
};
const result = (body: unknown) => ({ ok: true, json: async () => body });

beforeEach(() => request.mockReset());

describe("meeting template mutation identity", () => {
  it("confirms the requested revision by reading back that exact template", async () => {
    request.mockResolvedValueOnce(result(receipt)).mockResolvedValueOnce(result({ template: {
      id: template, tenant_id: null, revision: 3, state: "draft", published_revision: 1,
    } }));
    await expect(saveTemplateVersion("revise", input)).resolves.toMatchObject({ id: template, revision: 3 });
    expect(JSON.parse(request.mock.calls[1][1].body).p_payload).toEqual({ template_id: template, revision: 3 });
  });

  it.each([
    { template_id: other }, { revision: 2 }, { revision: 4 },
    { action: "publish" }, { request_id: other }, { tenant_id: other },
  ])("does not read or acknowledge a receipt for a different operation: %j", async change => {
    request.mockResolvedValueOnce(result({ ...receipt, ...change }));
    await expect(saveTemplateVersion("revise", input)).rejects.toThrow(/receipt does not match/);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("requires a publication receipt to pin the requested revision", async () => {
    request.mockResolvedValueOnce(result({ ...receipt, action: "publish", revision: 2, published_revision: 1 }));
    await expect(saveTemplateVersion("publish", input)).rejects.toThrow(/receipt does not match/);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("accepts the exact published revision after readback", async () => {
    request.mockResolvedValueOnce(result({ ...receipt, action: "publish", revision: 2, published_revision: 2 }))
      .mockResolvedValueOnce(result({ template: {
        id: template, tenant_id: null, revision: 2, state: "published", published_revision: 2,
      } }));
    await expect(saveTemplateVersion("publish", input)).resolves.toMatchObject({ id: template, revision: 2 });
  });

  it("accepts a new template only after its first revision is read back", async () => {
    request.mockResolvedValueOnce(result({ ...receipt, action: "create", revision: 1, published_revision: null }))
      .mockResolvedValueOnce(result({ template: {
        id: template, tenant_id: null, revision: 1, state: "draft", published_revision: null,
      } }));
    await expect(saveTemplateVersion("create", { request_id: requestId })).resolves.toMatchObject({ id: template, revision: 1 });
  });

  it("rejects a missing identity before submitting the mutation", async () => {
    await expect(saveTemplateVersion("revise", { ...input, template_id: undefined })).rejects.toThrow(/identity/);
    expect(request).not.toHaveBeenCalled();
  });
});
