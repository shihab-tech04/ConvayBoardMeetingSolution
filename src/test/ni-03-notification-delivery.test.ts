import { beforeEach, describe, expect, it, vi } from "vitest";
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../app/services/supabase/convayAuth", () => ({ convayAuth: { authenticatedRequest: request } }));
import { deliveryCsv, deliveryPage, DeliveryRpcError, exportDelivery } from "../app/pages/administration/notificationDelivery";
const tenant = "00000000-0000-0000-0000-000000000101", req = "00000000-0000-0000-0000-000000000501";
const filters = { search: " failed ", from: "2026-12-01", to: "2026-12-22" };
const event = { event_id: "rule:1", occurred_at: "2026-12-22T00:00:00Z", source: "In-app rule",
  rule_name: "Notice", recipient: null, status: "failed", attempt: 1, retry_run_id: req };
const response = (data: unknown, ok = true) => ({ ok, json: async () => data });
beforeEach(() => request.mockReset());
describe("NI-03 delivery evidence", () => {
  it("sends workspace, filters and cursor to the authenticated read endpoint", async () => {
    request.mockResolvedValueOnce(response({ tenant_id: tenant, items: [event], next_cursor: null }));
    const result = await deliveryPage(tenant, filters, { event_id: "invitation:4", occurred_at: event.occurred_at });
    expect(result.items).toEqual([event]);
    expect(request.mock.calls[0][0]).toContain("convay_notification_delivery_log");
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ p_tenant: tenant, p_search: "failed",
      p_from: filters.from, p_to: filters.to, p_before: event.occurred_at, p_before_id: "invitation:4" });
  });
  it("rejects foreign, duplicate, incomplete and fabricated responses", async () => {
    for (const data of [
      { tenant_id: null, items: [event], next_cursor: null },
      { tenant_id: tenant, items: [event, event], next_cursor: null },
      { tenant_id: tenant, items: [{ ...event, status: "success" }], next_cursor: null },
      { tenant_id: tenant, items: [{ ...event, source: "Meeting invitation" }], next_cursor: null },
      { tenant_id: tenant, items: [event], next_cursor: { event_id: "rule:2", occurred_at: event.occurred_at } },
    ]) {
      request.mockResolvedValueOnce(response(data));
      await expect(deliveryPage(tenant, filters)).rejects.toThrow("Invalid");
    }
  });
  it("audits exports with a stable request and preserves server conflict codes", async () => {
    request.mockResolvedValueOnce(response({ tenant_id: tenant, request_id: req, items: [event] }))
      .mockResolvedValueOnce(response({ code: "40001", message: "Export changed" }, false));
    expect(await exportDelivery(tenant, filters, req)).toEqual([event]);
    expect(JSON.parse(request.mock.calls[0][1].body).p_request).toBe(req);
    await expect(exportDelivery(tenant, filters, req)).rejects.toMatchObject({ code: "40001", message: "Export changed" });
    await expect(exportDelivery(tenant, { ...filters, from: "2026-12-23" }, req)).rejects.toThrow("filters");
  });
  it("escapes CSV fields and prevents spreadsheet formula execution", () => {
    const csv = deliveryCsv([{ ...event, rule_name: '=HYPERLINK("x")', recipient: "A, B" }]);
    expect(csv).toContain('"\'=HYPERLINK(""x"")"'); expect(csv).toContain('"A, B"');
  });
});
