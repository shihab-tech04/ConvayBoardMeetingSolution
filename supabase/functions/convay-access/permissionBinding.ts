export interface SecuredPermissionOperation {
  id: string;
  endpoint: string;
  method: string;
  access_label: string;
  status: "Active" | "Inactive";
  is_custom: boolean;
}

export interface PermissionBindingRequest {
  endpoint: string;
  method: string;
  access_label: string;
  permission_status: "Active" | "Inactive";
}

export type PermissionBindingResult =
  | { ok: true; operation: SecuredPermissionOperation }
  | { ok: false; status: 400 | 403 | 409; error: string };

export function resolvePermissionBinding(
  request: PermissionBindingRequest,
  operation: SecuredPermissionOperation | null,
): PermissionBindingResult {
  if (!operation || operation.is_custom) {
    return { ok: false, status: 400, error: "Select an existing Base operation" };
  }
  if (request.permission_status === "Active" && operation.status !== "Active") {
    return { ok: false, status: 409, error: "A custom permission cannot activate an inactive Base operation" };
  }
  if (request.endpoint !== operation.endpoint || request.method !== operation.method ||
      request.access_label !== operation.access_label) {
    return { ok: false, status: 403, error: "Permission mapping must match the selected Base operation" };
  }
  return { ok: true, operation };
}
