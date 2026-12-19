import { afterEach, describe, expect, it, vi } from "vitest";
import { convayAuth } from "../app/services/supabase/convayAuth";
import { createAgendaStudioRpcClient } from "../app/components/agenda/studio/agendaStudioApi";

const requestId = "10684607-93dd-478b-b7c2-3d8df481bdf0";
const rootId = "AGD-2026-0029";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Rev34 Agenda Studio draft-save wire contract", () => {
  it("sends the root governance identity without its server-derived label", async () => {
    const send = vi.spyOn(convayAuth, "authenticatedRequest").mockResolvedValue(
      Response.json({
        ok: true, committed: true, outcome: "committed", request_id: requestId,
        operation: "draft_save_batch", root_id: rootId, version_no: 1,
        tenant_id: "tenant-1", revision: "9", status: "committed", data: { root: {}, items: [] },
      }),
    );
    const payload = { committee: "Board", governance_body_id: "body-1", meeting_type: "Regular" };
    const result = await createAgendaStudioRpcClient().invoke("draft_save_batch", {
      request_id: requestId, root_id: rootId, version_no: 1, tenant_id: "tenant-1",
      expected_revision: "8",
      args: { operations: [
        { entity_key: "bms.agenda", action: "update", record_id: rootId, expected_revision: "8", payload },
      ] },
    });
    expect(result.ok).toBe(true);
    const body = JSON.parse(String(send.mock.calls[0][1]?.body));
    expect(body.p_request.args.items[0].field_patch).toEqual({
      governance_body_id: "body-1", meeting_type: "Regular",
    });
    expect(payload.committee).toBe("Board");
  });

  it("rejects a governance label without a root body identity", async () => {
    const send = vi.spyOn(convayAuth, "authenticatedRequest");
    const result = await createAgendaStudioRpcClient().invoke("draft_save_batch", {
      request_id: requestId, root_id: rootId, version_no: 1, tenant_id: "tenant-1",
      expected_revision: "8",
      args: { operations: [
        { entity_key: "bms.agenda", action: "update", record_id: rootId, expected_revision: "8", payload: { committee: "Board" } },
      ] },
    });
    expect(result).toMatchObject({ ok: false, code: "VALIDATION", authoritative_noncommit: true });
    expect(send).not.toHaveBeenCalled();
  });

  it("translates composer operations to the SQL items and cover contract", async () => {
    const send = vi.spyOn(convayAuth, "authenticatedRequest").mockResolvedValue(
      Response.json({
        ok: true,
        committed: true,
        outcome: "committed",
        request_id: requestId,
        operation: "draft_save_batch",
        root_id: rootId,
        version_no: 1,
        tenant_id: "tenant-1",
        revision: "9",
        status: "committed",
        data: { root: {}, items: [] },
      }),
    );
    const input = {
      request_id: requestId,
      root_id: rootId,
      version_no: 1,
      tenant_id: "tenant-1",
      expected_revision: "8",
      args: {
        operations: [
          {
            entity_key: "bms.agenda",
            action: "update",
            record_id: rootId,
            expected_revision: "8",
            payload: {
              description: "Rev34 persistence probe — বাংলা সংরক্ষণ যাচাই.",
              updated_at: "2026-12-14T10:00:00.000Z",
              agenda_studio: {
                subject: "Quarterly board meeting",
                message: "Review pending decisions",
                template_confirmed: false,
                template_confirmed_sha256: null,
              },
            },
          },
          {
            entity_key: "bms.agenda",
            action: "update",
            record_id: "AGD-2026-0030",
            expected_revision: "3",
            payload: {
              description: "Child item description",
              updated_at: "2026-12-14T10:00:00.000Z",
            },
          },
        ],
      },
    };

    const result = await createAgendaStudioRpcClient().invoke("draft_save_batch", input);

    expect(result).toMatchObject({ ok: true, revision: "9" });
    expect(JSON.parse(String(send.mock.calls[0][1]?.body))).toEqual({
      p_operation: "draft_save_batch",
      p_request: {
        ...input,
        args: {
          items: [
            {
              item_id: rootId,
              expected_revision: "8",
              field_patch: { description: "Rev34 persistence probe — বাংলা সংরক্ষণ যাচাই." },
            },
            {
              item_id: "AGD-2026-0030",
              expected_revision: "3",
              field_patch: { description: "Child item description" },
            },
          ],
          cover: {
            subject: "Quarterly board meeting",
            message: "Review pending decisions",
          },
        },
      },
    });
    expect(input.args.operations[0].payload.updated_at).toBe("2026-12-14T10:00:00.000Z");
  });

  it("rejects duplicate records before dispatch rather than making an ambiguous revision write", async () => {
    const send = vi.spyOn(convayAuth, "authenticatedRequest");
    const result = await createAgendaStudioRpcClient().invoke("draft_save_batch", {
      request_id: requestId,
      root_id: rootId,
      version_no: 1,
      tenant_id: "tenant-1",
      expected_revision: "8",
      args: {
        operations: [
          { entity_key: "bms.agenda", action: "update", record_id: rootId, expected_revision: "8", payload: { description: "first" } },
          { entity_key: "bms.agenda", action: "update", record_id: rootId, expected_revision: "8", payload: { description: "second" } },
        ],
      },
    });

    expect(result).toMatchObject({
      ok: false,
      code: "VALIDATION",
      classification: "pre_dispatch_validation",
      authoritative_noncommit: true,
    });
    expect(send).not.toHaveBeenCalled();
  });
});
