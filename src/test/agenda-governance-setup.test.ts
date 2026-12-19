import { beforeEach, describe, expect, it, vi } from "vitest";
import { agendaGovernanceRequest } from "../app/components/agenda/studio/agendaGovernanceApi";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../app/services/supabase/convayAuth", () => ({
  convayAuth: { authenticatedRequest: request },
}));

const catalog = {
  tenant_id: "tenant", can_manage: true, bodies: [],
  managed_bodies: [{ id: "GB-1", name: "Board" }], members: [{ id: "user", name: "Maker" }],
  changed_body_id: "GB-1",
};

beforeEach(() => {
  request.mockReset();
  request.mockResolvedValue({ json: async () => catalog });
});

describe("agenda governance setup", () => {
  it("loads the server-authorized catalog without selecting a tenant on the client", async () => {
    expect(await agendaGovernanceRequest({ action: "list" })).toEqual(catalog);
    const [path, init] = request.mock.calls[0];
    expect(path).toBe("/rest/v1/rpc/convay_agenda_governance");
    expect(JSON.parse(init.body)).toMatchObject({ p_tenant: null, p_action: "list", p_body: null, p_user: null });
  });

  it("sends explicit body and membership operations", async () => {
    await agendaGovernanceRequest({ action: "create_body", name: "Audit", type: "Committee" }, "tenant");
    expect(JSON.parse(request.mock.calls[0][1].body)).toMatchObject({
      p_tenant: "tenant", p_action: "create_body", p_name: "Audit", p_type: "Committee",
    });
    await agendaGovernanceRequest({ action: "add_member", body: "GB-1", user: "user", role: "member" }, "tenant");
    expect(JSON.parse(request.mock.calls[1][1].body)).toMatchObject({
      p_action: "add_member", p_body: "GB-1", p_user: "user", p_role: "member",
    });
  });

  it("rejects incomplete catalog responses", async () => {
    request.mockResolvedValue({ json: async () => ({ tenant_id: "tenant", bodies: [] }) });
    await expect(agendaGovernanceRequest({ action: "list" })).rejects.toThrow("Governance catalog is unavailable");
  });

  it("preserves server permission failures", async () => {
    request.mockRejectedValue(new Error("Governance management permission required"));
    await expect(agendaGovernanceRequest({ action: "create_body", name: "Board", type: "Board" }))
      .rejects.toThrow("Governance management permission required");
  });
});
