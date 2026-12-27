import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const authenticatedRequest = vi.fn();
const listCompaniesMock = vi.fn();
const toastSuccess = vi.fn();

vi.mock("../app/services/supabase/convayAuth", () => ({
  convayAuth: {
    authenticatedRequest: (...args: unknown[]) => authenticatedRequest(...args),
  },
}));

vi.mock("../app/services/saas/companyDirectory", () => ({
  listCompanies: (...args: unknown[]) => listCompaniesMock(...args),
}));

vi.mock("../app/services/supabase/convayAccess", () => ({
  useAccessSnapshot: () => ({
    loaded: true,
    is_super_admin: true,
    company_admin_tenant_ids: [],
    permissions: ["dec_view", "dec_approve", "res_view", "res_approve", "act_view", "act_update", "act_close"],
  }),
  hasAccess: (perm: string, snap: { permissions?: string[]; is_super_admin?: boolean }) =>
    Boolean(snap.is_super_admin || snap.permissions?.includes(perm)),
}));

vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: vi.fn(),
  },
}));

import { ScopedOutcomesPanel } from "../app/pages/psr-verification/ScopedOutcomesPanel";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("ScopedOutcomesPanel (PR #464)", () => {
  beforeEach(() => {
    authenticatedRequest.mockReset();
    listCompaniesMock.mockReset();
    toastSuccess.mockReset();
    listCompaniesMock.mockResolvedValue({
      companies: [
        { id: TENANT_ID, display_name: "Acme Holdings", lifecycle_state: "active" },
      ],
    });
  });

  it("loads scoped decisions, displays immutable history, and reuses request_id when retrying failed approve", async () => {
    const commandRequests: string[] = [];
    let approveCalls = 0;

    authenticatedRequest.mockImplementation(async (url: string, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? "{}"));
      if (url.endsWith("/convay_outcome_register")) {
        if (parsed.p_record) {
          return jsonResponse({
            kind: "decision",
            tenantId: TENANT_ID,
            total: 1,
            rows: [
              {
                id: "DEC-100",
                revision: 2,
                decision_title: "Approve Capex",
                meeting_id: "MTG-2026-01",
                approval_status: "Pending",
              },
            ],
            history: [
              {
                action: "create",
                actorId: "actor-1",
                at: "2026-12-27T01:00:00Z",
                revision: 1,
                reason: null,
                previousOwner: null,
                owner: "actor-1",
                previousDueDate: null,
                dueDate: null,
                status: "Pending",
              },
            ],
          });
        }
        return jsonResponse({
          kind: "decision",
          tenantId: TENANT_ID,
          total: 1,
          rows: [
            {
              id: "DEC-100",
              revision: 2,
              decision_title: "Approve Capex",
              meeting_id: "MTG-2026-01",
              approval_status: "Pending",
            },
          ],
        });
      }

      commandRequests.push(parsed.p_request);
      approveCalls += 1;
      if (approveCalls === 1) {
        return jsonResponse({ message: "Temporary network error" }, 503);
      }
      return jsonResponse({
        kind: "decision",
        recordId: "DEC-100",
        meetingId: "MTG-2026-01",
        revision: 3,
        status: "Approved",
        replayed: false,
      });
    });

    render(<ScopedOutcomesPanel kind="decision" />);
    await waitFor(() => expect(screen.getByText("Approve Capex")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /^Inspect$/i }));
    await waitFor(() => expect(screen.getByText(/Immutable Outcome History/i)).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /^Approve$/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Temporary network error/i));

    fireEvent.click(screen.getByRole("button", { name: /^Approve$/i }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Decision approval recorded."));
    expect(commandRequests).toHaveLength(2);
    expect(commandRequests[1]).toBe(commandRequests[0]);
  });
});
