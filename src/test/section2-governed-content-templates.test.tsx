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
    permissions: ["admin_templates"],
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

import {
  governedContentTemplateService,
  validateContentTemplateFields,
  validateContentTemplateVariables,
} from "../app/services/administration/governedContentTemplateService";
import { GovernedContentTemplatePanel } from "../app/pages/administration/GovernedContentTemplatePanel";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const TPL_ID = "22222222-2222-4222-8222-222222222222";
const REQ_ID = "33333333-3333-4333-8333-333333333333";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("PR #469/#470 governed content templates service & panel", () => {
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

  it("enforces exact SQL variable allowlist and field constraints", () => {
    expect(
      validateContentTemplateVariables("{{meeting_title}} on {{meeting_date}} — {{governance_body}}"),
    ).toBeNull();
    expect(
      validateContentTemplateVariables("Hello {{unknown_token}}"),
    ).toMatch(/Unsupported template variable/i);
    expect(
      validateContentTemplateVariables("Bad {brace} syntax"),
    ).toMatch(/Invalid template variable syntax/i);

    expect(() =>
      validateContentTemplateFields({
        name: "Board Minutes",
        category: "Minutes",
        language: "Both",
        file_format: "PDF",
        description: "Official minutes",
        body: "Invalid {{secret}}",
      }),
    ).toThrow(/Unsupported template variable/i);
  });

  it("wires create, activate, render, bind, and wrong-target denial against convay_content_template_command", async () => {
    authenticatedRequest.mockResolvedValueOnce(
      jsonResponse({ templateId: TPL_ID, revision: 1, action: "create", replayed: false }),
    );
    const created = await governedContentTemplateService.create({
      tenantId: TENANT_ID,
      kind: "minutes",
      requestId: REQ_ID,
      fields: {
        name: "Quarterly Minutes",
        category: "Board",
        language: "Both",
        file_format: "Text",
        description: "EN/BN template",
        body: "Minutes for {{meeting_title}} ({{meeting_date}})",
      },
    });
    expect(created.templateId).toBe(TPL_ID);
    expect(authenticatedRequest).toHaveBeenCalledWith(
      "/rest/v1/rpc/convay_content_template_command",
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining('"p_action":"create"'),
      }),
    );

    authenticatedRequest.mockResolvedValueOnce(
      jsonResponse({ templateId: TPL_ID, revision: 1, action: "activate", replayed: false }),
    );
    await governedContentTemplateService.activate({
      tenantId: TENANT_ID,
      kind: "minutes",
      templateId: TPL_ID,
      expectedRevision: 1,
      requestId: REQ_ID,
    });

    authenticatedRequest.mockResolvedValueOnce(
      jsonResponse({
        templateId: TPL_ID,
        revision: 1,
        body: "Minutes for Q4 Board (2026-12-27)",
        sha256: "abc123",
        fileFormat: "Text",
      }),
    );
    const rendered = await governedContentTemplateService.render({
      tenantId: TENANT_ID,
      kind: "minutes",
      templateId: TPL_ID,
      activeRevision: 1,
      meetingId: "MTG-1",
    });
    expect(rendered.body).toContain("Q4 Board");

    authenticatedRequest.mockResolvedValueOnce(
      jsonResponse({ code: "42501", message: "Matching owned draft unavailable" }, 403),
    );
    await expect(
      governedContentTemplateService.bind({
        tenantId: TENANT_ID,
        kind: "minutes",
        templateId: TPL_ID,
        activeRevision: 1,
        meetingId: "MTG-1",
        targetId: "MIN-OTHER",
        requestId: REQ_ID,
      }),
    ).rejects.toThrow(/Matching owned draft unavailable/i);
  });

  it("renders GovernedContentTemplatePanel, loads list, opens detail/history, and previews active render", async () => {
    authenticatedRequest.mockImplementation(async (_url: string, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? "{}"));
      if (parsed.p_action === "list") {
        return jsonResponse({
          templates: [
            {
              id: TPL_ID,
              kind: "minutes",
              bodyRecordId: null,
              revision: 2,
              activeRevision: 2,
              archived: false,
              name: "Standard Board Minutes",
              category: "Board",
              language: "Both",
              fileFormat: "Text",
            },
          ],
        });
      }
      if (parsed.p_action === "read") {
        return jsonResponse({
          id: TPL_ID,
          kind: "minutes",
          revision: 2,
          activeRevision: 2,
          archived: false,
          bodyRecordId: null,
          name: "Standard Board Minutes",
          category: "Board",
          language: "Both",
          fileFormat: "Text",
          description: "Bilingual standard",
          body: "Meeting: {{meeting_title}}",
          sha256: "deadbeef0123456789",
        });
      }
      if (parsed.p_action === "history") {
        return jsonResponse({
          versions: [
            { revision: 2, name: "Standard Board Minutes", createdAt: "2026-12-27T04:00:00Z", sha256: "deadbeef0123456789" },
          ],
        });
      }
      if (parsed.p_action === "render") {
        return jsonResponse({
          templateId: TPL_ID,
          revision: 2,
          body: "Meeting: Annual Board",
          sha256: "cafebabe0123",
          fileFormat: "Text",
        });
      }
      return jsonResponse({});
    });

    render(<GovernedContentTemplatePanel kinds={["minutes", "resolution"]} />);
    await waitFor(() => expect(screen.getByText("Standard Board Minutes")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /^Open$/i }));
    await waitFor(() => expect(screen.getByText(/Immutable Version History/i)).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText("Meeting Record ID"), { target: { value: "MTG-42" } });
    fireEvent.click(screen.getByRole("button", { name: /Preview Render/i }));
    await waitFor(() => expect(screen.getByText("Meeting: Annual Board")).toBeInTheDocument());
  });
});
