import { beforeEach, describe, expect, it, vi } from "vitest";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../app/services/supabase/convayAuth", () => ({ convayAuth: { authenticatedRequest: request } }));
import { workflowEventRow, workflowHistoryPage, workflowHistoryScopes } from "../app/pages/administration/workflowHistoryEvidence";

const tenant = "00000000-0000-0000-0000-000000000101";
const event = { event_id: "studio:1", occurred_at: "2026-12-21T10:00:00Z", actor_name: "Reviewer",
  workflow_name: "Agenda review", entity_type: "Agenda", entity_id: "A-1", revision: "2",
  action: "Rejected", step: "checker", reason: "Review reason", status: "rejected" };
const query = { search: "", from: "", to: "" };
const response = (data: unknown, ok = true) => ({ ok, json: async () => data });
beforeEach(() => request.mockReset());

describe("AD-04 scoped workflow history", () => {
  it("loads authorized workspaces from the server and rejects duplicate or invalid scopes", async () => {
    request.mockResolvedValueOnce(response([{ tenant_id: tenant, label: "A" }, { tenant_id: null, label: "Legacy" }]));
    expect(await workflowHistoryScopes()).toHaveLength(2);
    expect(request.mock.calls[0][0]).toContain("convay_workflow_history_scopes");
    request.mockResolvedValueOnce(response([{ tenant_id: tenant, label: "A" }, { tenant_id: tenant, label: "A" }]));
    await expect(workflowHistoryScopes()).rejects.toThrow("workspace");
    request.mockResolvedValueOnce(response([{ tenant_id: "foreign", label: "A" }]));
    await expect(workflowHistoryScopes()).rejects.toThrow("workspace");
  });
  it("passes the exact workspace, filters and cursor to the read-only RPC", async () => {
    request.mockResolvedValueOnce(response({ tenant_id: tenant, events: [event], next_cursor: null }));
    const before = { occurred_at: event.occurred_at, event_id: event.event_id };
    const result = await workflowHistoryPage(tenant, { search: " Rejected ", from: "2026-12-01", to: "2026-12-22" }, before);
    expect(result.events[0].reason).toBe("Review reason");
    expect(request.mock.calls[0][0]).toContain("convay_workflow_history_query");
    expect(JSON.parse(request.mock.calls[0][1].body)).toMatchObject({ p_tenant_id: tenant, p_search: "Rejected",
      p_from: "2026-12-01", p_to: "2026-12-22", p_before: before.occurred_at, p_before_id: before.event_id });
  });
  it("rejects foreign, malformed, duplicate and incomplete event responses", async () => {
    const invalid = [
      { tenant_id: null, events: [event], next_cursor: null },
      { tenant_id: tenant, events: [event, event], next_cursor: null },
      { tenant_id: tenant, events: [{ ...event, reason: undefined }], next_cursor: null },
      { tenant_id: tenant, events: [{ ...event, occurred_at: "invalid" }], next_cursor: null },
      { tenant_id: tenant, events: [event], next_cursor: { event_id: "missing", occurred_at: event.occurred_at } },
    ];
    for (const data of invalid) {
      request.mockResolvedValueOnce(response(data));
      await expect(workflowHistoryPage(tenant, query)).rejects.toThrow("Invalid workflow history response");
    }
  });
  it("rejects invalid input before any request and reports server denial", async () => {
    await expect(workflowHistoryPage("other", query)).rejects.toThrow();
    await expect(workflowHistoryPage(tenant, { ...query, from: "2026-12-22", to: "2026-12-21" })).rejects.toThrow();
    await expect(workflowHistoryPage(tenant, { ...query, search: "x".repeat(201) })).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
    request.mockResolvedValueOnce(response({ message: "Workspace access denied" }, false));
    await expect(workflowHistoryPage(tenant, query)).rejects.toThrow("Workspace access denied");
  });
  it("projects the actual recorded actor, version, step and reason without manufacturing missing reasons", () => {
    expect(workflowEventRow(event)).toMatchObject({ history_id: "studio:1", actor: "Reviewer",
      revision: "2", step: "checker", reason: "Review reason", status: "rejected" });
    expect(workflowEventRow({ ...event, reason: null, status: null })).toMatchObject({
      reason: "No reason recorded", status: "Recorded",
    });
  });
});
