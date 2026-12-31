import React from "react";
import { useState, useMemo, useEffect } from "react";
import { userDirectoryCsvCell } from "./userDirectoryExport";
import { clampRegisterPage, requireRoleSaveMode, requirePermissionEditKind } from "./accessRegisterRecovery";
import { toast } from "sonner";
import { ExpandableText } from "../../components/shared/SafeText";
import { Plus, Copy, Pencil, Trash2, Lock, ChevronUp, ChevronDown } from "lucide-react";
import { Button } from "../../components/buttons/Button";
import { handleExportDisabled } from "../../utils/exportDisabled";
import { type SystemRole } from "../../data/mockData";
import { usePermissionRegistry } from "../../hooks/usePermissionRegistry";
import { useRoleRegistry } from "../../hooks/useRoleRegistry";
import { readAccessSnapshot } from "../../services/supabase/convayAccess";
import { roleDeletionImpact } from "../../hooks/roleDeletionImpact";
import { SConfirmModal } from "../../components/modals/SConfirmModal";
import { StatusBadge } from "../../components/badges/StatusBadge";
import { CollapsibleKpiSection } from "../../components/cards/CollapsibleKpiSection";
import { CreateEditRoleModal } from "../../components/roles/CreateEditRoleModal";
import { ResponsiveOverlay } from "../../components/shared/ResponsiveOverlay";
import { UnifiedDataTable } from "../../components/tables";
import { ROW_VIEW } from "../../data/modulePageConfigs";
import { fc, BADGE } from "../modulePageUtils";
import type { ColDef, FilterDef, KpiDef, TableRow } from "../modulePageUtils";

const PER_PAGE = 10;

const ROLE_COLS: ColDef[] = [
  fc("name",             "Role Name",   { headerKey: "headers.role" }),
  fc("level",            "Level",       { headerKey: "headers.level" }),
  fc("description",      "Description", { headerKey: "headers.description" }),
  fc("users_count",      "Users",       { headerKey: "headers.permissions" }),
  fc("permissions_count","Permissions", { headerKey: "headers.permissions" }),
  BADGE("status",        "Status"),
];

const ROLE_MOBILE_MAPPING = {
  primary:    "name",
  identifier: "level",
  meta:       ["description", "users_count", "permissions_count"],
  status:     "status",
};

const LEVEL_OPTIONS = ["All", "Super Admin", "Admin", "Manager", "Officer", "Viewer", "Custom"];
const PERM_COUNT_OPTIONS = ["All", "0", "1–10", "11–25", "26+"];
const USER_COUNT_OPTIONS  = ["All", "0", "1–5",  "6–20",  "21+"];

function matchPermCount(count: number, option: string): boolean {
  if (option === "All" || !option) return true;
  if (option === "0")    return count === 0;
  if (option === "1–10") return count >= 1  && count <= 10;
  if (option === "11–25")return count >= 11 && count <= 25;
  if (option === "26+")  return count >= 26;
  return true;
}

function matchUserCount(count: number, option: string): boolean {
  if (option === "All" || !option) return true;
  if (option === "0")    return count === 0;
  if (option === "1–5")  return count >= 1  && count <= 5;
  if (option === "6–20") return count >= 6  && count <= 20;
  if (option === "21+")  return count >= 21;
  return true;
}

export function RoleManagementPage() {
  const { permissionGroups, allPermissionIds } = usePermissionRegistry();
  const { roles, addRole, updateRole, deleteRole, duplicateRole, isProtectedRole, loading, error, refresh } = useRoleRegistry();

  const [selectedRoleId,    setSelectedRoleId]    = useState<string | null>(null);
  const [roleSearch,        setRoleSearch]         = useState("");
  const [confirmDeleteRole, setConfirmDeleteRole]  = useState<{ id: string; expectedUpdatedAt: string } | null>(null);
  const [createRoleOpen,    setCreateRoleOpen]     = useState(false);
  const [editRoleId,        setEditRoleId]         = useState<string | null>(null);
  const [detailsOpen,       setDetailsOpen]        = useState(false);
  const [kpiOpen,           setKpiOpen]            = useState(true);
  const [page,              setPage]               = useState(1);
  const [fVals,             setFVals]              = useState<Record<string, string>>({});
  const [applied,           setApplied]            = useState<Record<string, string>>({});

  const selectedRole = selectedRoleId ? (roles.find((r) => r.id === selectedRoleId) ?? null) : null;

  // ── Filters ─────────────────────────────────────────────────────────────
  const filters: FilterDef[] = [
    { key: "level",      label: "Level",            type: "select", options: LEVEL_OPTIONS },
    { key: "status",     label: "Status",           type: "select", options: ["All", "Active", "Inactive"] },
    { key: "permCount",  label: "Permission Count", type: "select", options: PERM_COUNT_OPTIONS },
    { key: "userCount",  label: "User Count",       type: "select", options: USER_COUNT_OPTIONS },
  ];

  const applyFilters = () => { setApplied(fVals); setPage(1); };
  const clearFilters = () => { setFVals({}); setApplied({}); setPage(1); };

  // ── Search + filter ───────────────────────────────────────────────────────
  const q = roleSearch.toLowerCase();
  const filteredRoles = useMemo(() => roles.filter((r) => {
    const matchSearch = q === "" ||
      r.name.toLowerCase().includes(q) ||
      (r.description ?? "").toLowerCase().includes(q) ||
      r.level.toLowerCase().includes(q) ||
      r.status.toLowerCase().includes(q);

    const matchLevel  = !applied.level     || applied.level     === "All" || r.level     === applied.level;
    const matchStatus = !applied.status    || applied.status    === "All" || r.status    === applied.status;
    const matchPerms  = matchPermCount(r.permissions.length, applied.permCount ?? "");
    const matchUsers  = matchUserCount(r.usersCount,         applied.userCount ?? "");

    return matchSearch && matchLevel && matchStatus && matchPerms && matchUsers;
  }), [roles, q, applied]);

  useEffect(() => {
    if (!loading && !error) setPage(old => clampRegisterPage(old, filteredRoles.length, PER_PAGE));
  }, [loading, error, filteredRoles.length]);

  const pageRoles = useMemo(
    () => filteredRoles.slice((page - 1) * PER_PAGE, page * PER_PAGE),
    [filteredRoles, page]
  );

  // ── Table rows ───────────────────────────────────────────────────────────
  const tableRows: TableRow[] = useMemo(() =>
    pageRoles.map((r) => ({
      id:                r.id,
      name:              r.name,
      level:             r.level,
      description:       r.description || "—",
      users_count:       String(r.usersCount),
      permissions_count: String(r.permissions.length),
      status:            r.status,
    })),
    [pageRoles]
  );

  // ── KPI cards ─────────────────────────────────────────────────────────────
  const kpis = useMemo<KpiDef[]>(() => {
    const active   = roles.filter((r) => r.status === "Active").length;
    const inactive = roles.filter((r) => r.status === "Inactive").length;
    const avgPerms = roles.length > 0 ? Math.round(roles.reduce((s, r) => s + r.permissions.length, 0) / roles.length) : 0;
    return [
      { label: "Total Roles",    value: String(roles.length), tone: "primary" },
      { label: "Active Roles",   value: String(active),       tone: "success" },
      { label: "Inactive Roles", value: String(inactive),     tone: "warning" },
      { label: "Avg. Permissions",      value: String(avgPerms),     tone: "neutral" },
    ];
  }, [roles]);

  // ── Actions ───────────────────────────────────────────────────────────────
  const handleSaveRole = async (saved: SystemRole) => {
    if (loading || error) throw new Error("Refresh Role Management before saving.");
    const exists = requireRoleSaveMode(editRoleId, saved.id, roles, isProtectedRole) === "update";
    const result = exists ? await updateRole(saved) : await addRole(saved);
    setSelectedRoleId(result.id);
    toast.success(exists ? "Role updated" : "Role created");
  };

  const handleDuplicate = async (role: SystemRole) => {
    try {
      if (loading || error || !roles.some(item => item.id === role.id) || isProtectedRole(role.id)) throw new Error("Role is no longer available for duplication. Refresh Role Management.");
      const cloned = await duplicateRole(role);
      setSelectedRoleId(cloned.id);
      toast.success("Role duplicated");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to duplicate role");
    }
  };

  const handleRowClick = (row: TableRow) => {
    const rid = String(row.id);
    setSelectedRoleId(rid);
    setDetailsOpen(true);
  };

  const requestRoleDelete = (roleId: string) => {
    // The server's SQL-backed join/counts decide whether this is actionable.
    const impact = roleDeletionImpact(readAccessSnapshot(), roleId);
    if (impact.status !== "ready") {
      toast.error(impact.message);
      return;
    }
    const role = roles.find(item => item.id === roleId);
    if (!role?.updatedAt) { toast.error("Refresh Role Management before deleting."); return; }
    setConfirmDeleteRole({ id: roleId, expectedUpdatedAt: role.updatedAt });
    setDetailsOpen(false);
  };

  const handleDelete = async (target: { id: string; expectedUpdatedAt: string }) => {
    try {
      await deleteRole(target.id, target.expectedUpdatedAt);
      if (selectedRoleId === target.id) { setSelectedRoleId(null); setDetailsOpen(false); }
      setConfirmDeleteRole(null);
      toast.success("Role deleted");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to delete role");
    }
  };

  // ── Drawer footer ─────────────────────────────────────────────────────────
  const detailsFooter = selectedRole && !isProtectedRole(selectedRole.id) ? (
    <div className="user-drawer-footer">
      <div className="user-drawer-footer__grid">
        <Button variant="secondary" size="md" leadingIcon={Pencil} onClick={() => { setEditRoleId(selectedRole.id); setDetailsOpen(false); }}>{"Edit"}</Button>
        <Button variant="secondary" size="md" leadingIcon={Copy} onClick={() => { void handleDuplicate(selectedRole); setDetailsOpen(false); }}>{"Duplicate Role"}</Button>
      </div>
      <div className="user-drawer-footer__divider" />
      <Button variant="destructive" size="md" fullWidth leadingIcon={Trash2} onClick={() => requestRoleDelete(selectedRole.id)}>{"Delete"}</Button>
    </div>
  ) : undefined;

  return (
    <div className="table-page">
      {/* ── Header ─────────────────────────────────────────────── */}
      <div className="table-page__header">
        <div>
          <h1 className="table-page__title">{"Role Management"}</h1>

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
              : <><ChevronDown size={13} strokeWidth={2} aria-hidden="true" />{"Show Summary"}</>
            }
          </button>
          <Button variant="primary" size="lg" leadingIcon={Plus} onClick={() => setCreateRoleOpen(true)}>{"Create New Role"}</Button>
        </div>
      </div>

      {/* ── KPIs ───────────────────────────────────────────────── */}
      <CollapsibleKpiSection kpis={kpis} open={kpiOpen} />

      {/* ── Table ─────────────────────────────────────────────── */}
      <UnifiedDataTable
        title="All Roles"
        countLabel="roles"
        singularLabel="role"
        totalCount={filteredRoles.length}
        cols={ROLE_COLS}
        rows={tableRows}
        actions={ROW_VIEW}
        onViewRow={handleRowClick}
        search={roleSearch}
        searchPlaceholder="Search roles…"
        onSearchChange={(v) => { setRoleSearch(v); setPage(1); }}
        filterDefs={filters}
        filterValues={fVals}
        appliedFilters={applied}
        onFilterChange={(k, v) => setFVals((p) => ({ ...p, [k]: v }))}
        onApplyFilters={applyFilters}
        onResetFilters={clearFilters}
        onExport={() => { if (loading || error) return; const csv = [["Role","Status","Users","Permissions"],...roles.map(r=>[r.name,r.status,String(r.usersCount),String(r.permissions.length)])].map(row=>row.map(userDirectoryCsvCell).join(",")).join("\r\n"); const a=document.createElement("a"); const url=URL.createObjectURL(new Blob([csv],{type:"text/csv"})); a.href=url; a.download="convay-roles.csv"; a.click(); URL.revokeObjectURL(url); }}
        page={page}
        perPage={PER_PAGE}
        onPageChange={setPage}
        mobileCardMapping={ROLE_MOBILE_MAPPING}
        loading={loading} error={error ?? undefined} onRetry={() => { void refresh(); }}
        aria-label="Role Management"
      />

      {/* ── Role details drawer ─────────────────────────────────── */}
      {selectedRole && (
        <ResponsiveOverlay
          open={detailsOpen}
          onClose={() => { setDetailsOpen(false); setSelectedRoleId(null); }}
          title={"Role Details"}
          footer={detailsFooter}
          closeLabel={"Close drawer"}
        >
          <div className="role-details-drawer">
            {/* Role name shown inside body, not as broken drawer title */}
            <div className="role-details-drawer__name-row">
              <ExpandableText value={selectedRole.name} collapsedLines={2} maxChars={120} as="p" className="role-details-drawer__name" />
            </div>
            <div className="role-details-drawer__meta">
              <StatusBadge value={selectedRole.status} />
              <span className="role-details-drawer__meta-item">
                <strong>{selectedRole.usersCount}</strong> {"users"}
              </span>
              <span className="role-details-drawer__meta-item">
                <strong className="text-[var(--color-primary)]">{selectedRole.permissions.length}</strong> / {allPermissionIds.length} {"perms"}
              </span>
              <span className="role-details-drawer__meta-item role-details-drawer__meta-item--muted">{selectedRole.level}</span>
            </div>

            {selectedRole.description && (
              <div className="role-details-drawer__desc">
                <ExpandableText value={selectedRole.description} collapsedLines={4} maxChars={180} />
              </div>
            )}

            <div className="role-details-drawer__section-header">
              <Lock size={13} strokeWidth={2} className="text-[var(--color-primary)]" />
              <span className="role-details-drawer__section-title">{"Permissions by Module"}</span>
            </div>

            <div className="permission-section__modules">
              {permissionGroups.map((g) => {
                const total   = g.permissions.length;
                const granted = g.permissions.filter((p) => selectedRole.permissions.includes(p.id)).length;
                const pct     = total > 0 ? Math.round((granted / total) * 100) : 0;
                return (
                  <div key={g.id} className="permission-module-card">
                    <div className="permission-module-card__header">
                      <span className="permission-module-card__title" title={g.label}>{g.label}</span>
                      <span className={`permission-module-card__count ${granted === total ? "permission-module-card__count--full" : granted > 0 ? "permission-module-card__count--partial" : "permission-module-card__count--none"}`}>
                        {granted}/{total}
                      </span>
                    </div>
                    <div className="permission-progress">
                      <div
                        className={`permission-progress__bar ${granted === total ? "permission-progress__bar--success" : "permission-progress__bar--primary"}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <div className="permission-module-card__chips">
                      {g.permissions.map((p) => {
                        const has = selectedRole.permissions.includes(p.id);
                        return (
                          <span key={p.id} title={p.label} className={`permission-chip ${has ? "permission-chip--granted" : "permission-chip--none"}`}>
                            {p.label}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </ResponsiveOverlay>
      )}

      {/* ── Modals ─────────────────────────────────────────────── */}
      {confirmDeleteRole && (
        <SConfirmModal
          title={"Delete Role"}
          message={(() => {
            const impact = roleDeletionImpact(readAccessSnapshot(), confirmDeleteRole.id);
            return impact.status === "ready"
              ? `Delete Role "${roles.find(r => r.id === confirmDeleteRole.id)?.name ?? "selected role"}"? No users are assigned. This role and its permission grants will be removed.`
              : impact.message;
          })()}
          confirmLabel={"Delete Role"}
          onConfirm={() => {
            // Re-check again inside deleteRole() against a new server snapshot.
            const impact = roleDeletionImpact(readAccessSnapshot(), confirmDeleteRole.id);
            if (impact.status !== "ready") {
              toast.error(impact.message);
              setConfirmDeleteRole(null);
              return;
            }
            void handleDelete(confirmDeleteRole);
          }}
          onClose={() => setConfirmDeleteRole(null)}
          danger
        />
      )}
      <CreateEditRoleModal
        open={createRoleOpen || editRoleId !== null}
        roleId={editRoleId}
        roles={roles}
        onClose={() => { setCreateRoleOpen(false); setEditRoleId(null); }}
        onSave={handleSaveRole}
      />

    </div>
  );
}
