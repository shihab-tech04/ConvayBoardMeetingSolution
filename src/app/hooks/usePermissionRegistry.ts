/**
 * Permission Registry is a pure adapter over the live SQL catalog.
 * PERM_GROUPS supplies only the approved seven group labels and order.
 * No sample permissions or browser-local overrides are used as records.
 */
import { useCallback, useMemo, useRef } from "react";
import { PERM_GROUPS, type PermGroupDef, type PermissionItem } from "../data/permissions";
import { convayAuth } from "../services/supabase/convayAuth";
import { useAccessSnapshot, reloadAccessSnapshot, type AccessPermission } from "../services/supabase/convayAccess";
import { requirePermissionMutationReadback, requirePermissionDeletionReadback } from "./accessMutationReadback";
export const PERM_STORAGE_KEY = "nbr.permissionRegistry.customPermissions";
export const BASE_OVERRIDE_KEY = "nbr.permissionRegistry.baseOverrides";
export const PERM_EVENT = "nbr:permissions-updated";

export interface BaseOverride {
  id: string;
  label?: string;
  description?: string;
  groupId?: string;
  serviceName?: string;
  updatedAt: string;
}
export interface CustomPermission {
  id: string;
  label: string;
  description: string;
  parentPermissionId: string;
  groupId: string;
  endpoint: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  serviceName: string;
  accessLabel: "PUBLIC" | "AUTH" | "AUTHORIZE";
  status: "Active" | "Inactive";
  isCustom: true;
  createdAt: string;
  updatedAt: string;
}
export type FlatPermission = PermissionItem & { groupId: string; groupLabel: string };
function toUiPermission(p: AccessPermission): PermissionItem {
  return {
    id: p.id, label: p.label, labelKey: p.label_key || undefined,
    description: p.description ?? "", parentPermissionId: p.parent_permission_id ?? "",
    endpoint: p.endpoint, method: p.method as PermissionItem["method"],
    serviceName: p.service_name,
    accessLabel: p.access_label, status: p.status, isCustom: p.is_custom,
    createdAt: p.created_at, updatedAt: p.updated_at,
  };
}
function toCustom(p: AccessPermission): CustomPermission {
  return {
    id: p.id, label: p.label, groupId: p.group_id,
    description: p.description ?? "", parentPermissionId: p.parent_permission_id ?? "",
    endpoint: p.endpoint, method: p.method as CustomPermission["method"],
    serviceName: p.service_name, accessLabel: p.access_label, status: p.status,
    isCustom: true, createdAt: p.created_at, updatedAt: p.updated_at,
  };
}
export function usePermissionRegistry() {
  const snapshot = useAccessSnapshot();
  const permissionGroups: PermGroupDef[] = useMemo(() => PERM_GROUPS.map(g => ({
    id: g.id, label: g.label, labelKey: g.labelKey,
    permissions: snapshot.permissions
      .filter(p => p.group_id === g.id).map(toUiPermission),
  })), [snapshot.permissions]);
  const flatPermissions: FlatPermission[] = useMemo(() =>
    permissionGroups.flatMap(g => g.permissions.map(p => ({
      ...p, groupId: g.id, groupLabel: g.label,
    }))), [permissionGroups]);
  const allPermissionIds = useMemo(() => snapshot.permissions.map(p => p.id), [snapshot.permissions]);
  const customPermissions = useMemo(() => snapshot.permissions.filter(p => p.is_custom).map(toCustom), [snapshot.permissions]);
  const requestIds = useRef(new Map<string, string>());
  const requestIdFor = useCallback((key: string) => {
    const existing = requestIds.current.get(key);
    if (existing) return existing;
    const id = crypto.randomUUID();
    requestIds.current.set(key, id);
    return id;
  }, []);
  const clearRequestId = useCallback((key: string) => requestIds.current.delete(key), []);

  const addPermission = useCallback(async (perm: Omit<CustomPermission, "isCustom" | "createdAt" | "updatedAt">) => {
    const requestKey = JSON.stringify(["permission_create", perm]);
    const payload = {
      id: perm.id, label: perm.label, group_id: perm.groupId, endpoint: perm.endpoint,
      parent_permission_id: perm.parentPermissionId,
      description: perm.description,
      method: perm.method, service_name: perm.serviceName,
      access_label: perm.accessLabel, status: perm.status, request_id: requestIdFor(requestKey),
    };
    const result = await convayAuth.access<unknown>("permission_create", payload);
    const verified = await reloadAccessSnapshot();
    requirePermissionMutationReadback(result, verified, { ...payload, is_custom: true });
    clearRequestId(requestKey);
  }, [requestIdFor, clearRequestId]);
  const updatePermission = useCallback(async (id: string, patch: Partial<Omit<CustomPermission, "id" | "isCustom" | "createdAt">>, expectedUpdatedAt: string) => {
    const existing = snapshot.permissions.find(p => p.id === id);
    if (!existing) throw new Error("Permission not found");
    const values = {
      id, label: patch.label ?? existing.label, group_id: patch.groupId ?? existing.group_id,
      description: patch.description ?? existing.description ?? "",
      parent_permission_id: patch.parentPermissionId ?? existing.parent_permission_id ?? "",
      endpoint: patch.endpoint ?? existing.endpoint, method: patch.method ?? existing.method,
      service_name: patch.serviceName ?? existing.service_name,
      access_label: patch.accessLabel ?? existing.access_label,
      status: patch.status ?? existing.status,
    };
    if (!expectedUpdatedAt) throw new Error("Refresh the permission before saving.");
    const requestKey = JSON.stringify(["permission_update", values, expectedUpdatedAt]);
    const payload = { ...values, expected_updated_at: expectedUpdatedAt, request_id: requestIdFor(requestKey) };
    const result = await convayAuth.access<unknown>("permission_update", payload);
    const verified = await reloadAccessSnapshot();
    requirePermissionMutationReadback(result, verified, {
      ...payload, is_custom: existing.is_custom,
    });
    clearRequestId(requestKey);
  }, [snapshot.permissions, requestIdFor, clearRequestId]);
  const deleteCustomPermission = useCallback(async (id: string, expectedUpdatedAt: string) => {
    if (!expectedUpdatedAt) throw new Error("Refresh the permission before deleting.");
    const requestKey = JSON.stringify(["permission_delete", id, expectedUpdatedAt]);
    const result = await convayAuth.access<unknown>("permission_delete", { id, expected_updated_at: expectedUpdatedAt, request_id: requestIdFor(requestKey) });
    const verified = await reloadAccessSnapshot();
    requirePermissionDeletionReadback(result, verified, id);
    clearRequestId(requestKey);
  }, [requestIdFor, clearRequestId]);
  const updateBasePermission = useCallback(async (id: string, patch: Omit<BaseOverride, "id" | "updatedAt">, expectedUpdatedAt: string) => {
    const existing = snapshot.permissions.find(p => p.id === id);
    if (!existing) throw new Error("Permission not found");
    const values = {
      id, label: patch.label ?? existing.label, group_id: patch.groupId ?? existing.group_id,
      description: patch.description ?? existing.description ?? "",
      endpoint: existing.endpoint, method: existing.method,
      service_name: patch.serviceName ?? existing.service_name,
      access_label: existing.access_label,
      status: existing.status,
    };
    if (!expectedUpdatedAt) throw new Error("Refresh the permission before saving.");
    const requestKey = JSON.stringify(["permission_update", values, expectedUpdatedAt]);
    const payload = { ...values, expected_updated_at: expectedUpdatedAt, request_id: requestIdFor(requestKey) };
    const result = await convayAuth.access<unknown>("permission_update", payload);
    const verified = await reloadAccessSnapshot();
    requirePermissionMutationReadback(result, verified, {
      ...payload, parent_permission_id: existing.parent_permission_id ?? null, is_custom: false,
    });
    clearRequestId(requestKey);
  }, [snapshot.permissions, requestIdFor, clearRequestId]);

  return {
    flatPermissions, permissionGroups, allPermissionIds, customPermissions,
    baseOverrides: [] as BaseOverride[],
    addPermission, updatePermission, deleteCustomPermission, updateBasePermission,
    loading: !snapshot.loaded, error: snapshot.error,
    refresh: reloadAccessSnapshot,
  };
}
