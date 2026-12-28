import { describe, expect, it } from "vitest";
import { resolvePermissionBinding, type SecuredPermissionOperation } from "../../supabase/functions/convay-access/permissionBinding";

const operation: SecuredPermissionOperation = {
  id: "mtg_view",
  endpoint: "/api/v1/meetings",
  method: "GET",
  access_label: "AUTHORIZE",
  status: "Active",
  is_custom: false,
};

describe("PAM custom permission handler binding", () => {
  it("accepts only the exact active secured Base handler mapping", () => {
    expect(resolvePermissionBinding({
      endpoint: operation.endpoint,
      method: operation.method,
      access_label: operation.access_label,
      permission_status: "Active",
    }, operation)).toEqual({ ok: true, operation });
  });

  it.each([
    { endpoint: "/api/v1/other", method: "GET", access_label: "AUTHORIZE", permission_status: "Active" },
    { endpoint: "/api/v1/meetings", method: "PATCH", access_label: "AUTHORIZE", permission_status: "Active" },
    { endpoint: "/api/v1/meetings", method: "GET", access_label: "PUBLIC", permission_status: "Active" },
  ] as const)("rejects handler drift or PUBLIC escalation: $endpoint $method $access_label", request => {
    expect(resolvePermissionBinding(request, operation)).toMatchObject({ ok: false, status: 403 });
  });

  it("rejects arbitrary, custom-parent, and inactive operations", () => {
    expect(resolvePermissionBinding({
      endpoint: operation.endpoint, method: operation.method,
      access_label: operation.access_label, permission_status: "Active",
    }, null)).toMatchObject({ ok: false, status: 400 });
    expect(resolvePermissionBinding({
      endpoint: operation.endpoint, method: operation.method,
      access_label: operation.access_label, permission_status: "Active",
    }, { ...operation, is_custom: true })).toMatchObject({ ok: false, status: 400 });
    expect(resolvePermissionBinding({
      endpoint: operation.endpoint, method: operation.method,
      access_label: operation.access_label, permission_status: "Active",
    }, { ...operation, status: "Inactive" })).toMatchObject({ ok: false, status: 409 });
  });
});
