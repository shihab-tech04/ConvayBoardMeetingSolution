import { beforeEach, describe, expect, it, vi } from "vitest";
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../app/services/supabase/convayAuth", () => ({ convayAuth: { authenticatedRequest: request } }));
import { listNotificationRules, listRuleTemplates, notificationRuleHistory, notificationRuleScopes,
  ruleRequest, writeNotificationRule } from "../app/pages/administration/notificationRules";
const tenant = "00000000-0000-0000-0000-000000000101";
const rule = "00000000-0000-0000-0000-000000000301";
const template = "00000000-0000-0000-0000-000000000201";
const response = (data: unknown, ok = true) => ({ ok, json: async () => data });
const row = { id: rule, name: "Meeting notice", trigger_event: "Meeting Scheduled", channel: "System Notification",
  template_id: template, template_revision: 1, version: 2, active_revision: 1, status: "Active", updated_at: "2026-12-22T00:00:00Z" };
beforeEach(() => request.mockReset());
describe("NI-01 notification rules contract", () => {
  it("reads scoped rules and active in-app templates through authenticated RPCs", async () => {
    request.mockResolvedValueOnce(response([{ tenant_id: tenant, label: "Board" }]))
      .mockResolvedValueOnce(response([row]))
      .mockResolvedValueOnce(response([{ id: template, name: "Notice", channel: "System Notification", revision: 1 }]));
    expect(await notificationRuleScopes()).toHaveLength(1);
    expect(await listNotificationRules(tenant)).toEqual([row]);
    expect(await listRuleTemplates(tenant)).toHaveLength(1);
    expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ p_action: "list", p_tenant_id: tenant, p_payload: {} });
    expect(JSON.parse(request.mock.calls[2][1].body).p_action).toBe("templates");
  });
  it("rejects invalid scope, duplicate scopes, malformed versions and external channels", async () => {
    await expect(ruleRequest("other", "list")).rejects.toThrow("workspace");
    expect(request).not.toHaveBeenCalled();
    request.mockResolvedValueOnce(response([{ tenant_id: tenant, label: "A" }, { tenant_id: tenant, label: "B" }]));
    await expect(notificationRuleScopes()).rejects.toThrow("workspace");
    request.mockResolvedValueOnce(response([{ ...row, active_revision: 0 }]));
    await expect(listNotificationRules(tenant)).rejects.toThrow("response");
    request.mockResolvedValueOnce(response([{ id: template, name: "Email", channel: "Email", revision: 1 }]));
    await expect(listRuleTemplates(tenant)).rejects.toThrow("template");
  });
  it("requires a confirmed mutation and passes the stable request and expected version", async () => {
    const payload = { id: rule, expected_revision: 2, expected_active_revision: 1, request_id: "request-1" };
    request.mockResolvedValueOnce(response({ id: rule, revision: 2 }))
      .mockResolvedValueOnce(response({}))
      .mockResolvedValueOnce(response({ message: "Version changed" }, false));
    await writeNotificationRule(tenant, "activate", payload);
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ p_action: "activate", p_tenant_id: tenant, p_payload: payload });
    await expect(writeNotificationRule(tenant, "activate", payload)).rejects.toThrow("confirm");
    await expect(writeNotificationRule(tenant, "activate", payload)).rejects.toThrow("Version changed");
  });
  it("validates history and only accepts the requested retry receipt", async () => {
    const history = { versions: [{ revision: 1, name: "Notice", template_id: template, template_revision: 1, created_at: "today" }],
      events: [{ action: "activate", revision: 1, occurred_at: "today" }],
      runs: [{ id: rule, status: "failed", count: 0, attempt: 1, failure_code: "42501", updated_at: "today" }] };
    request.mockResolvedValueOnce(response(history)).mockResolvedValueOnce(response({ id: template, status: "delivered" }))
      .mockResolvedValueOnce(response({ id: rule, status: "delivered" }));
    expect(await notificationRuleHistory(tenant, rule)).toEqual(history);
    await expect(writeNotificationRule(tenant, "retry", { run_id: rule })).rejects.toThrow("confirm");
    await writeNotificationRule(tenant, "retry", { run_id: rule });
  });
});
