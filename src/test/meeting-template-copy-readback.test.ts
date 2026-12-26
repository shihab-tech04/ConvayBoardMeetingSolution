import { beforeEach, describe, expect, it, vi } from "vitest";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../app/services/supabase/convayAuth", () => ({
  convayAuth: { authenticatedRequest: request },
}));
import { saveTemplateVersion } from "../app/services/saas/meetingTemplateControl";

const copyId = "11111111-1111-4111-8111-111111111111";
const tenant = "22222222-2222-4222-8222-222222222222";
const requestId = "33333333-3333-4333-8333-333333333333";
const source = "44444444-4444-4444-8444-444444444444";
const other = "55555555-5555-4555-8555-555555555555";
const definition = { steps: [{ id: "details", title: "Details", fields: [
  { id: "category", type: "select" as const, label: "Category", required: true, options: ["Board", "Committee"] },
] }] };
const payload = { request_id: requestId, tenant_id: tenant, source_template_id: source,
  source_template_revision: 2, definition };
const receipt = { template_id: copyId, tenant_id: tenant, request_id: requestId, action: "copy",
  revision: 1, published_revision: null, meeting_activation_enabled: false };
const version = { id: copyId, tenant_id: tenant, revision: 1, state: "draft",
  source_template_id: source, source_template_revision: 2, definition };
const result = (body: unknown) => ({ ok: true, json: async () => body });

beforeEach(() => request.mockReset());

describe("pinned meeting template copy readback", () => {
  it("accepts the requested source and edited definition even when object keys are reordered", async () => {
    const reordered = { steps: [{ fields: [{ options: ["Board", "Committee"], required: true,
      label: "Category", type: "select", id: "category" }], title: "Details", id: "details" }] };
    request.mockResolvedValueOnce(result(receipt)).mockResolvedValueOnce(result({ template: { ...version, definition: reordered } }));
    await expect(saveTemplateVersion("copy", payload)).resolves.toMatchObject({ id: copyId, source_template_revision: 2 });
  });

  it.each([
    { source_template_id: other }, { source_template_revision: 3 }, { source_template_revision: undefined },
    { definition: { steps: [] } }, { definition: { steps: [{ ...definition.steps[0], fields: [
      { ...definition.steps[0].fields[0], options: ["Committee", "Board"] },
    ] }] } },
  ])("does not acknowledge changed content or provenance: %j", async change => {
    request.mockResolvedValueOnce(result(receipt)).mockResolvedValueOnce(result({ template: { ...version, ...change } }));
    await expect(saveTemplateVersion("copy", payload)).rejects.toThrow(/content or source revision was not confirmed/);
  });

  it("rejects an invalid source revision before sending a mutation", async () => {
    await expect(saveTemplateVersion("copy", { ...payload, source_template_revision: 0 })).rejects.toThrow(/starter identity and revision/);
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps the current unpinned client contract compatible until the coordinated rollout", async () => {
    const { source_template_revision: _revision, ...legacyPayload } = payload;
    request.mockResolvedValueOnce(result(receipt)).mockResolvedValueOnce(result({ template: version }));
    await expect(saveTemplateVersion("copy", legacyPayload)).resolves.toMatchObject({ id: copyId });
  });
});
