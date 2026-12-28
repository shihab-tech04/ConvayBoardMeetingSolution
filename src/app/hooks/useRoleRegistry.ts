/**
 * Role Management reads and writes the authoritative Supabase access model.
 * No seeded roles, browser overrides, or inferred user counts.
 */
import { useCallback, useMemo, useRef } from "react";
import type { SystemRole } from "../data/mockData";
import { convayAuth } from "../services/supabase/convayAuth";
import { useAccessSnapshot, reloadAccessSnapshot } from "../services/supabase/convayAccess";
import { requireRoleMutationReadback, requireRoleDeletionReadback } from "./accessMutationReadback";
import { requireRoleUnassigned } from "./roleDeletionImpact";

export const ROLE_STORAGE_KEY = "nbr.roleRegistry.customRoles";
export const ROLE_EVENT = "nbr:roles-updated";
export function useRoleRegistry() {
  const access = useAccessSnapshot();
  const roles: SystemRole[] = useMemo(() => access.roles.map(role => ({
    id: role.id,
    name: role.name,
    description: role.description,
    level: role.level,
    status: role.status,
    permissions: [...role.permission_ids],
    usersCount: role.users_count,
    updatedAt: role.updated_at,
  })), [access.roles]);
  const activeRoles = useMemo(() => roles.filter(r => r.status === "Active"), [roles]);
  const requestIds = useRef(new Map<string, string>());
  const requestIdFor = useCallback((key: string) => {
    const existing = requestIds.current.get(key);
    if (existing) return existing;
    const id = crypto.randomUUID();
    requestIds.current.set(key, id);
    return id;
  }, []);
  const clearRequestId = useCallback((key: string) => requestIds.current.delete(key), []);

  const addRole = useCallback(async (role: SystemRole): Promise<SystemRole> => {
    const values = {
      name: role.name, description: role.description, level: role.level,
      status: role.status, permission_ids: [...role.permissions],
    };
    const requestKey = JSON.stringify(["role_save", null, values]);
    const result = await convayAuth.access<unknown>("role_save", {
      ...values, request_id: requestIdFor(requestKey),
    });
    const verified = await reloadAccessSnapshot();
    const id = requireRoleMutationReadback(result, verified, {
      ...values, description: role.description ?? "",
    });
    clearRequestId(requestKey);
    return { ...role, id, usersCount: 0 };
  }, [requestIdFor, clearRequestId]);
  const updateRole = useCallback(async (role: SystemRole): Promise<SystemRole> => {
    const values = {
      id: role.id, name: role.name, description: role.description, level: role.level,
      status: role.status, permission_ids: [...role.permissions],
    };
    if (!role.updatedAt) throw new Error("Refresh the role before saving.");
    const requestKey = JSON.stringify(["role_save", role.id, values, role.updatedAt]);
    const result = await convayAuth.access<unknown>("role_save", {
      ...values, expected_updated_at: role.updatedAt, request_id: requestIdFor(requestKey),
    });
    const verified = await reloadAccessSnapshot();
    requireRoleMutationReadback(result, verified, {
      ...values, description: role.description ?? "",
    });
    clearRequestId(requestKey);
    return role;
  }, [requestIdFor, clearRequestId]);
  const deleteRole = useCallback(async (id: string, expectedUpdatedAt: string): Promise<void> => {
    // Re-read the authoritative server snapshot at the point of deletion.
    // The Edge function and SQL FK RESTRICT must independently enforce it.
    const before = await reloadAccessSnapshot();
    requireRoleUnassigned(before, id);
    if (!expectedUpdatedAt) throw new Error("Refresh the role before deleting.");
    const requestKey = JSON.stringify(["role_delete", id, expectedUpdatedAt]);
    const result = await convayAuth.access<unknown>("role_delete", {
      id, expected_updated_at: expectedUpdatedAt, request_id: requestIdFor(requestKey),
    });
    const verified = await reloadAccessSnapshot();
    requireRoleDeletionReadback(result, verified, id);
    clearRequestId(requestKey);
  }, [requestIdFor, clearRequestId]);
  const duplicateRole = useCallback(async (source: SystemRole): Promise<SystemRole> => {
    return addRole({
      ...source, id: "", name: source.name + " (Copy)", usersCount: 0,
    });
  }, [addRole]);
  const removePermissionFromRoles = useCallback(async (_permissionId: string) => {
    // PostgreSQL ON DELETE CASCADE guarantees deletion from every role.
    await reloadAccessSnapshot();
  }, []);

  return {
    roles, activeRoles, addRole, updateRole, deleteRole, duplicateRole,
    removePermissionFromRoles,
    isProtectedRole: (id: string) => access.roles.some(r => r.id === id && r.is_system_role),
    loading: !access.loaded, error: access.error,
    refresh: reloadAccessSnapshot,
  };
}