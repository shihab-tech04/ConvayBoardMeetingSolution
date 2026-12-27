import { beforeEach, describe, expect, it, vi } from "vitest";

const authenticatedRequest = vi.fn();

vi.mock("../app/services/supabase/convayAuth", () => ({
  convayAuth: {
    authenticatedRequest: (...args: unknown[]) => authenticatedRequest(...args),
  },
}));

import {
  scopedOutcomesService,
  validateOutcomeCommandPayload,
} from "../app/services/meetings/scopedOutcomesService";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const OWNER_ID = "22222222-2222-4222-8222-222222222222";
const REVIEWER_ID = "33333333-3333-4333-8333-333333333333";
const ROUND_ID = "44444444-4444-4444-8444-444444444444";
const REQUEST_ID = "55555555-5555-4555-8555-555555555555";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("PR #464 scopedOutcomesService contract (convay_outcome_command / convay_outcome_register)", () => {
  beforeEach(() => {
    authenticatedRequest.mockReset();
  });

  it("validates decision, resolution, and action payloads strictly against SQL allowlists", () => {
    // Rejects unknown fields
    expect(() =>
      validateOutcomeCommandPayload("decision", "create", {
        title: "Approve Budget",
        type: "Financial",
        owner_id: OWNER_ID,
        reviewer_id: REVIEWER_ID,
        extra_field: "blocked",
      }),
    ).toThrow(/Unexpected field/i);

    // Rejects self-review when actorId is supplied
    expect(() =>
      validateOutcomeCommandPayload(
        "decision",
        "create",
        {
          title: "Approve Budget",
          type: "Financial",
          owner_id: OWNER_ID,
          reviewer_id: OWNER_ID,
        },
        OWNER_ID,
      ),
    ).toThrow(/independent decision reviewer/i);

    // Rejects invalid date and missing deferral/rejection reason
    expect(() =>
      validateOutcomeCommandPayload("decision", "defer", { reason: "  " }),
    ).toThrow(/Deferral reason is required/i);
    expect(() =>
      validateOutcomeCommandPayload("resolution", "reject", {}),
    ).toThrow(/Rejection reason is required/i);
    expect(() =>
      validateOutcomeCommandPayload("resolution", "create", {
        title: "Adopt Policy",
        type: "Ordinary",
        text: "Resolved that...",
        round_id: "not-a-uuid",
        effective_date: "2026-12-27",
      }),
    ).toThrow(/passed vote round UUID/i);
    expect(() =>
      validateOutcomeCommandPayload("action", "progress", {
        percent: 101,
        note: "Done",
      }),
    ).toThrow(/between 0 and 100/i);
    expect(() =>
      validateOutcomeCommandPayload("action", "progress", {
        percent: 50,
        note: "Halfway",
        document_ids: Array.from({ length: 21 }, (_, i) => `DOC-${i}`),
      }),
    ).toThrow(/at most 20/i);
    expect(() =>
      validateOutcomeCommandPayload("action", "close", { reason: "not allowed" }),
    ).toThrow(/Unexpected field/i);
    expect(validateOutcomeCommandPayload("action", "close", {})).toEqual({});
  });

  it("sends exact convay_outcome_command payloads for decisions, resolutions, and actions", async () => {
    authenticatedRequest.mockResolvedValueOnce(
      jsonResponse({
        kind: "decision",
        recordId: "DEC-1",
        meetingId: "MTG-1",
        revision: 1,
        status: "Pending",
        replayed: false,
      }),
    );

    const dec = await scopedOutcomesService.createDecision({
      tenantId: TENANT_ID,
      meetingRecordId: "MTG-REC-1",
      requestId: REQUEST_ID,
      actorId: OWNER_ID,
      payload: {
        title: "Approve FY27 Audit Plan",
        type: "Governance",
        owner_id: OWNER_ID,
        reviewer_id: REVIEWER_ID,
        effective_date: "2026-12-27",
      },
    });
    expect(dec).toEqual({
      kind: "decision",
      recordId: "DEC-1",
      meetingId: "MTG-1",
      revision: 1,
      status: "Pending",
      replayed: false,
    });
    expect(authenticatedRequest).toHaveBeenCalledWith(
      "/rest/v1/rpc/convay_outcome_command",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          p_tenant: TENANT_ID,
          p_meeting: "MTG-REC-1",
          p_kind: "decision",
          p_action: "create",
          p_record: null,
          p_expected_revision: 0,
          p_request: REQUEST_ID,
          p_payload: {
            title: "Approve FY27 Audit Plan",
            type: "Governance",
            owner_id: OWNER_ID,
            reviewer_id: REVIEWER_ID,
            effective_date: "2026-12-27",
          },
        }),
      }),
    );

    authenticatedRequest.mockResolvedValueOnce(
      jsonResponse({
        kind: "resolution",
        recordId: "RES-1",
        meetingId: "MTG-1",
        revision: 1,
        status: "Pending",
        replayed: false,
      }),
    );
    await scopedOutcomesService.createResolution({
      tenantId: TENANT_ID,
      meetingRecordId: "MTG-REC-1",
      requestId: REQUEST_ID,
      payload: {
        title: "Approve Dividend",
        type: "Ordinary",
        text: "Resolved to approve dividend.",
        round_id: ROUND_ID,
        decision_id: "DEC-1",
        effective_date: "2026-12-28",
      },
    });
    expect(authenticatedRequest).toHaveBeenLastCalledWith(
      "/rest/v1/rpc/convay_outcome_command",
      expect.objectContaining({
        body: expect.stringContaining('"p_kind":"resolution"'),
      }),
    );

    authenticatedRequest.mockResolvedValueOnce(
      jsonResponse({
        kind: "action",
        recordId: "ACT-1",
        meetingId: "MTG-1",
        revision: 3,
        status: "Completed",
        replayed: true,
      }),
    );
    const closed = await scopedOutcomesService.closeActionItem({
      tenantId: TENANT_ID,
      meetingRecordId: "MTG-REC-1",
      recordId: "ACT-1",
      expectedRevision: 2,
      requestId: REQUEST_ID,
    });
    expect(closed.replayed).toBe(true);
    expect(closed.status).toBe("Completed");
  });

  it("queries convay_outcome_register with allowlisted dimensions and rejects invalid filters or dates", async () => {
    await expect(
      scopedOutcomesService.queryOutcomeRegister({
        tenantId: TENANT_ID,
        kind: "action",
        filters: { unknown_col: "x" },
      }),
    ).rejects.toThrow(/Invalid filter dimension/i);

    await expect(
      scopedOutcomesService.queryOutcomeRegister({
        tenantId: TENANT_ID,
        kind: "decision",
        from: "2026-12-30",
        to: "2026-12-01",
      }),
    ).rejects.toThrow(/on or before end date/i);

    authenticatedRequest.mockResolvedValueOnce(
      jsonResponse({
        kind: "action",
        tenantId: TENANT_ID,
        total: 1,
        rows: [{ id: "ACT-1", revision: 2, action_title: "Submit Filing", priority: "High" }],
        history: [
          {
            action: "create",
            actorId: OWNER_ID,
            at: "2026-12-27T01:00:00Z",
            revision: 1,
            reason: null,
            previousOwner: null,
            owner: OWNER_ID,
            previousDueDate: null,
            dueDate: "2027-01-15",
            status: "Open",
          },
        ],
        updates: [{ id: "PRG-1", kind: "bms.progressupdates", record: { progress: "50%" } }],
      }),
    );

    const detail = await scopedOutcomesService.readOutcomeDetail(TENANT_ID, "action", "ACT-1");
    expect(detail.total).toBe(1);
    expect(detail.history).toHaveLength(1);
    expect(detail.updates).toHaveLength(1);
    expect(authenticatedRequest).toHaveBeenCalledWith(
      "/rest/v1/rpc/convay_outcome_register",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          p_tenant: TENANT_ID,
          p_kind: "action",
          p_record: "ACT-1",
          p_search: null,
          p_filters: {},
          p_from: null,
          p_to: null,
          p_sort: "title",
          p_offset: 0,
          p_limit: 1,
        }),
      }),
    );
  });

  it("classifies stale revision (40001) failures clearly without masking backend errors", async () => {
    authenticatedRequest.mockResolvedValueOnce(
      jsonResponse({ code: "40001", message: "Stale outcome revision" }, 409),
    );
    await expect(
      scopedOutcomesService.approveDecision({
        tenantId: TENANT_ID,
        meetingRecordId: "MTG-REC-1",
        recordId: "DEC-1",
        expectedRevision: 1,
        requestId: REQUEST_ID,
      }),
    ).rejects.toThrow(/Stale outcome revision|updated by another/i);
  });
});
