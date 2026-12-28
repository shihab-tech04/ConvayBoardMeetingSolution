import React from "react";
import { useState, useMemo, useEffect } from "react";
import { userDirectoryCsvCell } from "./userDirectoryExport";
import { clampRegisterPage, requireRoleSaveMode, requirePermissionEditKind } from "./accessRegisterRecovery";
import { toast } from "sonner";
import { Plus, ChevronUp, ChevronDown, Pencil, Trash2 } from "lucide-react";
import { Button } from "../../components/buttons/Button";
import { handleExportDisabled } from "../../utils/exportDisabled";
import { CollapsibleKpiSection } from "../../components/cards/CollapsibleKpiSection";
import { SConfirmModal } from "../../components/modals/SConfirmModal";
import { UnifiedDataTable } from "../../components/tables";
import { usePermissionRegistry, type CustomPermission } from "../../hooks/usePermissionRegistry";
import { DynamicDetailsDrawer } from "../../components/drawers/DynamicDetailsDrawer";
import { CreateEditPermissionModal } from "../../components/permissions/CreateEditPermissionModal";
import { ROW_VIEW } from "../../data/modulePageConfigs";
import type { ColDef, FilterDef, KpiDef, TableRow } from "../modulePageUtils";
import { fc, BADGE } from "../modulePageUtils";
import { PERMISSION_METHOD_FILTER_OPTIONS, matchesPermissionMethod } from "./permissionMethodFilter";

const PER_PAGE = 10;
type EditingPermission = CustomPermission & { originCustom: boolean };

// ── Column config — headerKeys match en/tables.json headers.* ─────────────────
const PERM_COLS: ColDef[] = [
  fc("label",       "Permission Name", { headerKey: "headers.permissionName" }),
  fc("groupLabel",  "Group",           { headerKey: "headers.group" }),
  fc("accessLabel", "Access",          { headerKey: "headers.access" }),
  fc("typeLabel",   "Type",            { headerKey: "headers.type" }),
  BADGE("status",   "Status"),
];

const MOBILE_MAPPING = {
  primary: "label",
  meta: ["groupLabel", "accessLabel", "typeLabel"],
  status: "status",
};

// ── Drawer column definitions — use "name" so DynamicDetailsDrawer summary fires
const DRAWER_COLUMNS = [
  { key: "name",           label: "Permission Name",  groupLabel: "Basic Information", groupLabelKey: "groups.basicInfo" },
  { key: "permission_group", label: "Permission Group", groupLabel: "Basic Information", groupLabelKey: "groups.basicInfo" },
  { key: "description",    label: "Description",      groupLabel: "Basic Information", groupLabelKey: "groups.basicInfo" },
  { key: "status",         label: "Status",           groupLabel: "Basic Information", groupLabelKey: "groups.basicInfo" },
  { key: "type",           label: "Type",             groupLabel: "Basic Information", groupLabelKey: "groups.basicInfo" },
  { key: "endpoint",       label: "API Endpoint",     groupLabel: "API Information",   groupLabelKey: "groups.apiInfo" },
  { key: "secured_operation", label: "Secured Operation", groupLabel: "API Information", groupLabelKey: "groups.apiInfo" },
  { key: "method",         label: "Method",           groupLabel: "API Information",   groupLabelKey: "groups.apiInfo" },
  { key: "service_name",   label: "Service Name",     groupLabel: "API Information",   groupLabelKey: "groups.apiInfo" },
  { key: "access_label",   label: "API Access Label", groupLabel: "API Information",   groupLabelKey: "groups.apiInfo" },
  { key: "created_at",     label: "Created At",       groupLabel: "Audit Information", groupLabelKey: "groups.auditInfo" },
  { key: "updated_at",     label: "Updated At",       groupLabel: "Audit Information", groupLabelKey: "groups.auditInfo" },
];

// BASE_EXCLUDE removed — DynamicDetailsDrawer's own isEmpty() already hides "—" values

export function PermissionListPage() {

  const {
    flatPermissions, permissionGroups, allPermissionIds,
    addPermission, updatePermission, deleteCustomPermission, updateBasePermission, loading, error, refresh,
  } = usePermissionRegistry();
  const [search, setSearch]         = useState("");
  const [page, setPage]             = useState(1);
  const [kpiOpen, setKpiOpen]       = useState(true);
  const [fVals, setFVals]           = useState<Record<string, string>>({});
  const [applied, setApplied]       = useState<Record<string, string>>({});
  const [addOpen, setAddOpen]       = useState(false);
  const [editPerm, setEditPerm]     = useState<EditingPermission | null>(null);
  const [viewRowId, setViewRowId]   = useState<string | null>(null);
  const [deleteId, setDeleteId]     = useState<{ id: string; expectedUpdatedAt: string } | null>(null);

  // ── Filter definitions ───────────────────────────────────────────────────
  const filters: FilterDef[] = useMemo(() => [
    { key: "group",  label: "Group",  type: "select", options: ["All Groups", ...permissionGroups.map((g) => g.label)] },
    { key: "method", label: "Method", type: "select", options: [...PERMISSION_METHOD_FILTER_OPTIONS] },
    { key: "access", label: "Access", type: "select", options: ["All", "PUBLIC", "AUTH", "AUTHORIZE"] },
    { key: "status", label: "Status", type: "select", options: ["All", "Active", "Inactive"] },
    { key: "type",   label: "Type",   type: "select", options: ["All", "Base", "Custom"] },
  ], [permissionGroups]);

  // ── Table rows: custom first (newest first), then base ───────────────────
  const rows: TableRow[] = useMemo(() =>
    flatPermissions.map((p) => ({
      id:          p.id,
      label:       p.label,
      groupId:     p.groupId,
      groupLabel:  p.groupLabel,
      description: p.description ?? "",
      parentPermissionId: p.parentPermissionId ?? "",
      endpoint:    p.endpoint    ?? "—",
      method:      p.method      ?? "—",
      serviceName: p.serviceName ?? "—",
      accessLabel: p.accessLabel ?? "—",
      status:      p.status      ?? "Active",
      isCustom:    p.isCustom ? "true" : "false",
      typeLabel:   p.isCustom ? "Custom" : "Base",
      createdAt:   p.createdAt   ?? "",
      updatedAt:   p.updatedAt   ?? "",
    })),
    [flatPermissions]
  );

  const viewRow = viewRowId === null ? null : rows.find(row => String(row.id) === viewRowId) ?? null;
  useEffect(() => {
    if (!loading && !error && viewRowId !== null && !viewRow) setViewRowId(null);
  }, [loading, error, viewRowId, viewRow]);

  // ── Search + filter ───────────────────────────────────────────────────────
  const q = search.toLowerCase();
  const filtered = useMemo(() => rows.filter((r) => {
    const matchSearch = q === "" ||
      String(r.label).toLowerCase().includes(q) ||
      String(r.groupLabel).toLowerCase().includes(q) ||
      String(r.endpoint).toLowerCase().includes(q) ||
      String(r.method).toLowerCase().includes(q) ||
      String(r.serviceName).toLowerCase().includes(q) ||
      String(r.accessLabel).toLowerCase().includes(q) ||
      String(r.status).toLowerCase().includes(q) ||
      String(r.typeLabel).toLowerCase().includes(q);

    const matchGroup  = !applied.group  || applied.group  === "All Groups" || r.groupLabel === applied.group;
    const matchMethod = matchesPermissionMethod(String(r.method), applied.method);
    const matchAccess = !applied.access || applied.access === "All"        || r.accessLabel === applied.access;
    const matchStatus = !applied.status || applied.status === "All"        || r.status     === applied.status;
    const matchType   = !applied.type   || applied.type   === "All"        || r.typeLabel  === applied.type;

    return matchSearch && matchGroup && matchMethod && matchAccess && matchStatus && matchType;
  }), [rows, q, applied]);

  useEffect(() => {
    if (!loading && !error) setPage(old => clampRegisterPage(old, filtered.length, PER_PAGE));
  }, [loading, error, filtered.length]);

  const paged = useMemo(() => filtered.slice((page - 1) * PER_PAGE, page * PER_PAGE), [filtered, page]);

  // ── KPIs ─────────────────────────────────────────────────────────────────
  const kpis: KpiDef[] = useMemo(() => [
    { label: "Total Permissions", value: String(allPermissionIds.length), tone: "primary" },
    { label: "Permission Groups", value: String(permissionGroups.length), tone: "neutral" },
    { label: "Public APIs", value: String(flatPermissions.filter((p) => p.accessLabel === "PUBLIC").length), tone: "success" },
    { label: "Authorized APIs", value: String(flatPermissions.filter((p) => p.accessLabel === "AUTHORIZE").length), tone: "warning" },
  ], [allPermissionIds.length, permissionGroups.length, flatPermissions]);

  // ── Helpers ───────────────────────────────────────────────────────────────
  const isCustomRow = (row: TableRow) => row.isCustom === "true";

  const toCustomPerm = (row: TableRow): EditingPermission => ({
    originCustom: true,
    id:          String(row.id),
    label:       String(row.label),
    description: String(row.description ?? ""),
    parentPermissionId: String(row.parentPermissionId ?? ""),
    groupId:     String(row.groupId),
    endpoint:    String(row.endpoint),
    method:      String(row.method) as CustomPermission["method"],
    serviceName: String(row.serviceName),
    accessLabel: String(row.accessLabel) as CustomPermission["accessLabel"],
    status:      String(row.status) as CustomPermission["status"],
    isCustom:    true,
    createdAt:   String(row.createdAt),
    updatedAt:   String(row.updatedAt),
  });

  const handleDelete = async (target: { id: string; expectedUpdatedAt: string }) => {
    try {
      if (loading || error) throw new Error("Refresh Permission List before deleting.");
      requirePermissionEditKind(target.id, target.id, true, flatPermissions);
      await deleteCustomPermission(target.id, target.expectedUpdatedAt);
      setDeleteId(null);
      setViewRowId(null);
      setPage(1);
      toast.success("Permission deleted");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to delete permission");
    }
  };

  // Build drawer-friendly row: "name" triggers summary card, "summary_subtitle" renders under name
  const drawerRow = viewRow ? {
    id:               viewRow.id,
    name:             viewRow.label,
    summary_subtitle: `${viewRow.groupLabel} · ${viewRow.typeLabel}`,
    permission_group: viewRow.groupLabel,
    description:      viewRow.description || undefined,
    secured_operation: viewRow.parentPermissionId
      ? flatPermissions.find(permission => permission.id === viewRow.parentPermissionId)?.label ?? viewRow.parentPermissionId
      : undefined,
    status:           viewRow.status,
    type:             viewRow.typeLabel,
    endpoint:         viewRow.endpoint !== "—" ? viewRow.endpoint : undefined,
    method:           viewRow.method !== "—" ? viewRow.method : undefined,
    service_name:     viewRow.serviceName !== "—" ? viewRow.serviceName : undefined,
    access_label:     viewRow.accessLabel !== "—" ? viewRow.accessLabel : undefined,
    created_at:       viewRow.createdAt || "System default",
    updated_at:       viewRow.updatedAt || "System default",
    isCustom:         viewRow.isCustom,
  } : null;

  const existingIds = flatPermissions.map((p) => p.id);

  // ── Footer: Edit / Delete segmented ──────────────────────────────────────────
  const drawerExtraActions = viewRow ? (
    <div className="drawer-action-footer">
      <div className="drawer-action-footer__row drawer-action-footer__row--single">
        <Button
          variant="secondary" size="sm" leadingIcon={Pencil}
          title={isCustomRow(viewRow) ? undefined : "Only approved display metadata can be edited."}
          onClick={() => {
            if (isCustomRow(viewRow)) {
              setEditPerm(toCustomPerm(viewRow));
            } else {
              setEditPerm({
                originCustom: false,
                id: String(viewRow.id), label: String(viewRow.label),
                description: String(viewRow.description ?? ""),
                parentPermissionId: String(viewRow.id),
                groupId: String(viewRow.groupId),
                endpoint: viewRow.endpoint !== "—" ? String(viewRow.endpoint) : "",
                method: (viewRow.method !== "—" ? viewRow.method : "GET") as CustomPermission["method"],
                serviceName: viewRow.serviceName !== "—" ? String(viewRow.serviceName) : "",
                accessLabel: (viewRow.accessLabel !== "—" ? viewRow.accessLabel : "PUBLIC") as CustomPermission["accessLabel"],
                status: (viewRow.status as CustomPermission["status"]) ?? "Active",
                isCustom: true,
                createdAt: String(viewRow.createdAt ?? ""), updatedAt: String(viewRow.updatedAt ?? ""),
              });
            }
            setViewRowId(null);
          }}
        >{"Edit"}</Button>
      </div>
      <div className="drawer-action-footer__divider" />
      <div className="drawer-action-footer__row drawer-action-footer__row--single">
        <Button
          variant="destructive-subtle" size="sm" leadingIcon={Trash2}
          disabled={!isCustomRow(viewRow)}
          title={!isCustomRow(viewRow) ? "Base permissions cannot be deleted." : undefined}
          onClick={() => { if (isCustomRow(viewRow)) { setDeleteId({ id: String(viewRow.id), expectedUpdatedAt: String(viewRow.updatedAt ?? "") }); setViewRowId(null); } }}
        >{"Delete"}</Button>
      </div>
    </div>
  ) : undefined;

  return (
    <div className="table-page">
      {/* ── Header ─────────────────────────────────────────────── */}
      <div className="table-page__header">
        <div>
          <h1 className="table-page__title">{"Permission List"}</h1>

        </div>
        <div className="table-page__actions">
          <button
            type="button"
            onClick={() => setKpiOpen((o) => !o)}
            className="table-page__kpi-toggle"
            aria-expanded={kpiOpen}
          >
            {kpiOpen
              ? <><ChevronUp size={13} strokeWidth={2} aria-hidden="true" />{"Hide Summary"}</>
              : <><ChevronDown size={13} strokeWidth={2} aria-hidden="true" />{"Show Summary"}</>}
          </button>
          <Button variant="primary" size="lg" leadingIcon={Plus} onClick={() => setAddOpen(true)}>{"Add Permission"}</Button>
        </div>
      </div>

      {/* ── KPIs ───────────────────────────────────────────────── */}
      <CollapsibleKpiSection kpis={kpis} open={kpiOpen} />

      {/* ── Table ─────────────────────────────────────────────── */}
      <UnifiedDataTable
        title="All Permissions"
        countLabel="permissions"
        singularLabel="permission"
        totalCount={filtered.length}
        cols={PERM_COLS}
        rows={paged}
        actions={ROW_VIEW}
        onViewRow={(row) => setViewRowId(String(row.id))}
        search={search}
        searchPlaceholder="Search permissions…"
        onSearchChange={(v) => { setSearch(v); setPage(1); }}
        filterDefs={filters}
        filterValues={fVals}
        appliedFilters={applied}
        onFilterChange={(k, v) => setFVals((p) => ({ ...p, [k]: v }))}
        onApplyFilters={() => { setApplied(fVals); setPage(1); }}
        onResetFilters={() => { setFVals({}); setApplied({}); setPage(1); }}
        onExport={() => { if (loading || error) return; const csv=[["Permission","Group","Method","Endpoint","Status"],...flatPermissions.map(p=>[p.label,p.groupLabel,p.method??"",p.endpoint??"",p.status??""])].map(row=>row.map(userDirectoryCsvCell).join(",")).join("\r\n"); const a=document.createElement("a"); const url=URL.createObjectURL(new Blob([csv],{type:"text/csv"})); a.href=url; a.download="convay-permissions.csv"; a.click(); URL.revokeObjectURL(url); }}
        page={page}
        perPage={PER_PAGE}
        onPageChange={setPage}
        mobileCardMapping={MOBILE_MAPPING}
        loading={loading} error={error ?? undefined} onRetry={() => { void refresh(); }}
        aria-label="Permission List"
      />

      {/* ── Permission detail drawer ─────────────────────────────── */}
      <DynamicDetailsDrawer
        open={viewRow !== null}
        onClose={() => setViewRowId(null)}
        title="Record Details"
        columns={DRAWER_COLUMNS}
        rowData={drawerRow}
        summarySubtitleKey="summary_subtitle"
        showActions={false}
        extraFooterActions={drawerExtraActions}
      />

      {/* ── Add / Edit permission modal ─────────────────────────── */}
      <CreateEditPermissionModal
        open={addOpen || editPerm !== null}
        editing={editPerm}
        isBasePermission={editPerm !== null && !editPerm.originCustom}
        existingIds={existingIds}
        onClose={() => { setAddOpen(false); setEditPerm(null); }}
        onSave={async (perm) => {
          if (loading || error) throw new Error("Refresh Permission List before saving.");
          if (editPerm) {
            const isBaseEdit = requirePermissionEditKind(editPerm.id, perm.id, editPerm.originCustom, flatPermissions) === "base";
            if (isBaseEdit) {
              await updateBasePermission(perm.id, {
                label: perm.label, description: perm.description, groupId: perm.groupId,
                serviceName: perm.serviceName,
              }, editPerm.updatedAt);
            } else {
              await updatePermission(perm.id, {
                label: perm.label, description: perm.description,
                parentPermissionId: perm.parentPermissionId, groupId: perm.groupId,
                endpoint: perm.endpoint, method: perm.method,
                serviceName: perm.serviceName, accessLabel: perm.accessLabel,
                status: perm.status,
              }, editPerm.updatedAt);
            }
          } else {
            await addPermission(perm);
          }
          setPage(1);
          toast.success(editPerm ? "Permission updated" : "Permission created");
        }}
      />

      {/* ── Delete confirm — SConfirmModal ──────────────────────── */}
      {deleteId && (
        <SConfirmModal
          title="Delete Permission"
          message={`Are you sure you want to delete "${flatPermissions.find((p) => p.id === deleteId.id)?.label}"? This cannot be undone.`}
          confirmLabel="Delete"
          onConfirm={() => { void handleDelete(deleteId); }}
          onClose={() => setDeleteId(null)}
          danger
        />
      )}

    </div>
  );
}
