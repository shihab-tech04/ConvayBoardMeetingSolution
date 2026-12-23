import React, { useState, useMemo, useCallback, useRef } from "react";
import { toast } from "sonner";
import { persistOrgUnitChange, verifyOrgUnitSqlReadback, type OrgSaveResult } from "./orgUnitPersistence";
import { type UnitFormValues } from "./orgUnitFormValidation";
import {
  Building2, ChevronRight, Plus, Pencil, Eye, Users, X, List, FolderTree,
  GitBranch, CheckCircle, Filter, ChevronsDownUp, ChevronsUpDown,
  Network, Lock,
} from "lucide-react";

import type { OrgUnit } from "../../data/boardMeetingData";
import { useOrgUnitRegistry, useAuditEventRegistry, generateId } from "../../data/boardMeetingData";
import { useBmsUserRegistry } from "../../data/bmsUsers";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { convayAuth } from "../../services/supabase/convayAuth";
import {
  findChildren, findDescendants, findParent, buildPathLabel, buildPathIds,
  recalculateChildCount, recalculateMemberCount,
  isUnitAssignable, PHASE1_UNIT_TYPES,
} from "../../utils/orgHierarchy";
import { useOrgPermissions } from "../../utils/orgPermissions";
import { AppSearchField } from "../../components/forms/AppSearchField";
import { SConfirmModal } from "../../components/modals/SConfirmModal";
import { PrimaryButton } from "../../components/buttons/PrimaryButton";
import { StatCard } from "../../components/cards/StatCard";
import { AssignUserModal }    from "./modals/AssignUserModal";
import { ManageHeadModal }    from "./modals/ManageHeadModal";
import { TransferUserModal }  from "./modals/TransferUserModal";
import { MoveUnitModal }      from "./modals/MoveUnitModal";
import { DeactivateUnitModal } from "./modals/DeactivateUnitModal";
import { STATUS_OPTIONS, StatusBadge, TypeBadge } from "./components/orgBadges";
import { OrgTreeNode } from "./components/OrgTreeNode";
import { UnitDetailDrawer } from "./components/UnitDetailDrawer";
import { UnitFormModal } from "./components/UnitFormModal";

// ── Constants ──────────────────────────────────────────────────────────────────

const PHASE1_TYPES = [...PHASE1_UNIT_TYPES];

// ── Filter panel ───────────────────────────────────────────────────────────────

interface Filters {
  type: string;
  status: string;
  parent: string;
  hasUsers: boolean | null;
  hasChildren: boolean | null;
}

// ── Main Page ─────────────────────────────────────────────────────────────────

export function OrganizationStructurePage() {
  const orgReg    = useOrgUnitRegistry();
  const bmsUsers  = useBmsUserRegistry();
  const auditReg  = useAuditEventRegistry();
  const currentUser = useCurrentUser();
  const perm      = useOrgPermissions();

  const [view, setView] = useState<"tree" | "list">("tree");
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState<Filters>({ type: "", status: "", parent: "", hasUsers: null, hasChildren: null });
  const [filterOpen, setFilterOpen] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    const s = new Set<string>();
    orgReg.items.forEach(u => { if (!u.parent_unit_id) s.add(u.id); });
    return s;
  });
  const [selectedUnit,     setSelectedUnit]     = useState<OrgUnit | null>(null);
  const [formOpen,         setFormOpen]         = useState(false);
  const [editingUnit,      setEditingUnit]       = useState<OrgUnit | undefined>(undefined);
  const [defaultParentId,  setDefaultParentId]  = useState<string | undefined>(undefined);

  // O3 modals
  const [assignUserTarget,    setAssignUserTarget]    = useState<OrgUnit | null>(null);
  const [manageHeadTarget,    setManageHeadTarget]    = useState<OrgUnit | null>(null);
  const [transferUserTarget,  setTransferUserTarget]  = useState<OrgUnit | null>(null);
  const [moveUnitTarget,      setMoveUnitTarget]      = useState<OrgUnit | null>(null);
  const [deactivateTarget,    setDeactivateTarget]    = useState<OrgUnit | null>(null);

  const units = orgReg.items;
  const users = bmsUsers.items;

  // ── Derived data ─────────────────────────────────────────────────────────────

  const activeFilterCount = [
    filters.type, filters.status, filters.parent,
    filters.hasUsers !== null ? "1" : "",
    filters.hasChildren !== null ? "1" : "",
  ].filter(Boolean).length + (search ? 1 : 0);

  const filteredUnits = useMemo(() => {
    let list = units;
    if (search) {
      const q = search.toLowerCase();
      list = list.filter(u =>
        u.unit_name.toLowerCase().includes(q) ||
        (u.code ?? "").toLowerCase().includes(q) ||
        (u.parent_unit ?? "").toLowerCase().includes(q) ||
        (u.head ?? "").toLowerCase().includes(q) ||
        (u.address ?? "").toLowerCase().includes(q),
      );
    }
    if (filters.type)   list = list.filter(u => u.unit_type === filters.type);
    if (filters.status) list = list.filter(u => u.status === filters.status);
    if (filters.parent) list = list.filter(u => u.parent_unit_id === filters.parent);
    if (filters.hasUsers === true)  list = list.filter(u => recalculateMemberCount(u.id, users) > 0);
    if (filters.hasUsers === false) list = list.filter(u => recalculateMemberCount(u.id, users) === 0);
    if (filters.hasChildren === true)  list = list.filter(u => findChildren(u.id, units).length > 0);
    if (filters.hasChildren === false) list = list.filter(u => findChildren(u.id, units).length === 0);
    return list;
  }, [units, users, search, filters]);

  // Tree roots: units with no parent, or whose parent is not in the filtered set
  const treeRoots = useMemo(() => {
    const filteredIds = new Set(filteredUnits.map(u => u.id));
    return filteredUnits.filter(u => !u.parent_unit_id || !filteredIds.has(u.parent_unit_id));
  }, [filteredUnits]);

  // KPIs
  const totalUnits     = units.length;
  const activeUnits    = units.filter(u => u.status === "Active").length;
  const branchCount    = units.filter(u => u.unit_type === "Branch").length;
  const divisionCount  = units.filter(u => u.unit_type === "Division").length;
  const deptCount      = units.filter(u => u.unit_type === "Department").length;

  // Parent options for filter
  const parentFilterOptions = useMemo(() => [
    { value: "", label: "All Parents" },
    ...units.filter(u => findChildren(u.id, units).length > 0)
      .map(u => ({ value: u.id, label: u.unit_name })),
  ], [units]);

  // ── Callbacks ─────────────────────────────────────────────────────────────────

  const toggleExpand = useCallback((id: string) => {
    setExpanded(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  const expandAll = useCallback(() => {
    setExpanded(new Set(units.map(u => u.id)));
  }, [units]);

  const collapseAll = useCallback(() => {
    setExpanded(new Set());
  }, []);

  const handleFormConfirm = useCallback(async (values: UnitFormValues): Promise<boolean> => {
    if (editingUnit ? !perm.edit_units : !perm.create_units) return false;
    const now = new Date().toISOString();
    let result: OrgSaveResult;
    let savedRecordId = editingUnit?.id ?? "";
    if (editingUnit) {
      result = await persistOrgUnitChange(
        () => orgReg.update(editingUnit.id, {
          unit_name:          values.unit_name,
          unit_type:          values.unit_type,
          code:               values.code || undefined,
          description:        values.description || undefined,
          phone:              values.phone || undefined,
          email:              values.email || undefined,
          address:            values.address || undefined,
          parent_unit_id:     values.parent_unit_id || undefined,
          parent_unit:        allUnits.find(u => u.id === values.parent_unit_id)?.unit_name ?? "—",
          head_user_id:       values.head_user_id || undefined,
          deputy_user_id:     values.deputy_user_id || undefined,
          effective_start_at: values.effective_start_at || undefined,
          status:             values.status,
          updated_at:         now,
          updated_by:         currentUser?.id,
          path_ids:           values.parent_unit_id ? buildPathIds(values.parent_unit_id, units).concat(editingUnit.id) : [editingUnit.id],
          path_label:         values.parent_unit_id ? `${buildPathLabel(values.parent_unit_id, units)} › ${values.unit_name}` : values.unit_name,
        }),
        // SQL BEFORE trigger convay_entity_track writes immutable entity_changes
        // in the same transaction. bms.audit direct INSERT is denied in production.
        () => true,
      );
    } else {
      const newId = generateId("OU", units.map(u => u.unit_id));
      savedRecordId = newId;
      const parentPath = values.parent_unit_id ? buildPathLabel(values.parent_unit_id, units) : "";
      result = await persistOrgUnitChange(
        () => orgReg.add({
          id:                 newId,
          unit_id:            newId,
          unit_name:          values.unit_name,
          unit_type:          values.unit_type,
          code:               values.code || undefined,
          description:        values.description || undefined,
          phone:              values.phone || undefined,
          email:              values.email || undefined,
          address:            values.address || undefined,
          parent_unit:        allUnits.find(u => u.id === values.parent_unit_id)?.unit_name ?? "—",
          parent_unit_id:     values.parent_unit_id || undefined,
          head:               "",
          head_user_id:       values.head_user_id || undefined,
          deputy_user_id:     values.deputy_user_id || undefined,
          member_count:       "0",
          effective_start_at: values.effective_start_at || undefined,
          status:             values.status,
          created_at:         now,
          created_by:         currentUser?.id,
          path_ids:           values.parent_unit_id ? [...buildPathIds(values.parent_unit_id, units), newId] : [newId],
          path_label:         parentPath ? `${parentPath} › ${values.unit_name}` : values.unit_name,
        }),
        // The server mutation atomically writes entity_changes via convay_entity_track.
        () => true,
      );
    }
    if (result === "not-saved") return false;
    if (result === "audit-unverified") {
      toast.warning("The organization record was saved, but its activity journal could not be confirmed.");
    }
    // Production registry is SQL-backed. Re-fetch the authoritative record
    // before announcing a completed mutation; never retry a confirmed write
    // automatically if this independent read fails.
    if (orgReg.refresh) {
      const readbackConfirmed = await verifyOrgUnitSqlReadback(
        orgReg.refresh,
        orgReg.getById,
        {
          id: savedRecordId,
          unit_name: values.unit_name,
          unit_type: values.unit_type,
          status: values.status,
          code: values.code || undefined,
          description: values.description || undefined,
          phone: values.phone || undefined,
          email: values.email || undefined,
          address: values.address || undefined,
          effective_start_at: values.effective_start_at || undefined,
          parent_unit_id: values.parent_unit_id || undefined,
          parent_unit: allUnits.find(u => u.id === values.parent_unit_id)?.unit_name ?? "—",
          path_ids: values.parent_unit_id
            ? [...buildPathIds(values.parent_unit_id, units), savedRecordId] : [savedRecordId],
          path_label: values.parent_unit_id
            ? `${buildPathLabel(values.parent_unit_id, units)} › ${values.unit_name}` : values.unit_name,
          head_user_id: values.head_user_id || undefined,
          deputy_user_id: values.deputy_user_id || undefined,
        },
      );
      if (!readbackConfirmed) {
        toast.warning("Unit write was acknowledged, but SQL readback could not be confirmed. Refresh Organization Structure before making further changes.");
      }
    }
    setFormOpen(false);
    setEditingUnit(undefined);
    setDefaultParentId(undefined);
    return true;
  }, [editingUnit, orgReg, units, currentUser, perm.edit_units, perm.create_units]);

  // Alias for path functions inside handleFormConfirm
  const allUnits = units;

  const handleActivate = useCallback(async (unit: OrgUnit): Promise<void> => {
    if (!perm.activate_units) return;
    const now = new Date().toISOString();
    // The server's convay_entity_track trigger records this change atomically.
    // A direct client bms.audit INSERT is forbidden by the registry contract.
    const result = await persistOrgUnitChange(
      () => orgReg.update(unit.id, {
        status: "Active", updated_at: now, updated_by: currentUser?.id,
      }),
      () => true,
    );
    if (result === "not-saved") {
      toast.error("Activation was not saved. Check permissions and retry.");
      return;
    }
    if (!orgReg.refresh) {
      toast.warning("Activation acknowledged but SQL readback is unavailable. Refresh before editing.");
      return;
    }
    const confirmed = await verifyOrgUnitSqlReadback(
      orgReg.refresh, orgReg.getById,
      {
        id: unit.id, unit_name: unit.unit_name, unit_type: unit.unit_type,
        status: "Active", code: unit.code,
        description: unit.description, phone: unit.phone, email: unit.email,
        address: unit.address, effective_start_at: unit.effective_start_at,
        parent_unit_id: unit.parent_unit_id, parent_unit: unit.parent_unit,
        path_ids: unit.path_ids, path_label: unit.path_label,
        head_user_id: unit.head_user_id, deputy_user_id: unit.deputy_user_id,
      },
    );
    if (!confirmed) toast.warning("Activation acknowledged but SQL readback is unverified. Refresh before editing.");
  }, [perm.activate_units, orgReg, currentUser]);

  const handleDeactivate = useCallback((unit: OrgUnit) => {
    if (!perm.deactivate_units) return;
    // Open guided deactivation modal instead of direct deactivate
    setDeactivateTarget(unit);
  }, [perm.deactivate_units]);

  const openCreate = (parentId?: string) => {
    if (!perm.create_units) return;
    setEditingUnit(undefined);
    setDefaultParentId(parentId);
    setFormOpen(true);
  };

  const openEdit = (unit: OrgUnit) => {
    if (!perm.edit_units) return;
    setEditingUnit(unit);
    setDefaultParentId(undefined);
    setFormOpen(true);
    setSelectedUnit(null);
  };

  // ── List view columns ─────────────────────────────────────────────────────────

  const listCols = [
    { key: "unit_name", label: "Unit" },
    { key: "code",      label: "Code" },
    { key: "unit_type", label: "Type" },
    { key: "parent",   label: "Parent" },
    { key: "head",     label: "Unit Head" },
    { key: "users",    label: "Users" },
    { key: "children", label: "Child Units" },
    { key: "status",   label: "Status" },
    { key: "effective", label: "Effective Date" },
  ];

  return (
    <div className="flex flex-col gap-6 p-4 md:p-6 min-h-full">
      {/* Page header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-foreground">Organization Structure</h1>
        </div>
        <div className="flex items-center gap-2 self-start sm:self-auto">
          {perm.create_units && (
            <PrimaryButton type="button" onClick={() => openCreate()}>
              <Plus size={16} /> Add Unit
            </PrimaryButton>
          )}
          {!perm.create_units && (
            <div className="flex items-center gap-1.5 px-3 py-2 text-xs text-muted-foreground bg-muted rounded-lg">
              <Lock size={12} /> View Only
            </div>
          )}
        </div>
      </div>

      {/* KPI cards — same approved StatCard component as other Convay pages. */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3">
        <StatCard icon={Building2} value={String(totalUnits)} label="Total Units" tone="primary" loading={orgReg.loading} />
        <StatCard icon={CheckCircle} value={String(activeUnits)} label="Active" tone="success" loading={orgReg.loading} />
        <StatCard icon={GitBranch} value={String(branchCount)} label="Branches" tone="primary" loading={orgReg.loading} />
        <StatCard icon={Network} value={String(divisionCount)} label="Divisions" tone="primary" loading={orgReg.loading} />
        <StatCard icon={FolderTree} value={String(deptCount)} label="Departments" tone="primary" loading={orgReg.loading} />
      </div>

      {/* Toolbar */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="flex-1 min-w-0">
          <AppSearchField
            label="Search organization units"
            value={search}
            onChange={setSearch}
            placeholder="Search by name, code, head, address…"
            size="standard"
          />
        </div>

        {/* Filters button */}
        <button
          onClick={() => setFilterOpen(v => !v)}
          className={`flex items-center gap-2 px-3 py-2 text-sm rounded-lg border transition-colors ${filterOpen || activeFilterCount > 0 ? "border-primary text-primary bg-primary/5" : "border-border text-muted-foreground hover:text-foreground hover:bg-muted/50"}`}
        >
          <Filter size={14} />
          Filters
          {activeFilterCount > 0 && (
            <span className="bg-primary text-white text-xs rounded-full w-4 h-4 flex items-center justify-center">{activeFilterCount}</span>
          )}
        </button>

        {/* View toggle */}
        <div className="flex items-center border border-border rounded-lg overflow-hidden">
          <button
            onClick={() => setView("tree")}
            title="Tree View"
            className={`flex items-center gap-1.5 px-3 py-2 text-sm transition-colors ${view === "tree" ? "bg-primary text-white" : "text-muted-foreground hover:bg-muted/50"}`}
          >
            <FolderTree size={14} /> <span className="hidden sm:inline">Tree</span>
          </button>
          <button
            onClick={() => setView("list")}
            title="List View"
            className={`flex items-center gap-1.5 px-3 py-2 text-sm transition-colors ${view === "list" ? "bg-primary text-white" : "text-muted-foreground hover:bg-muted/50"}`}
          >
            <List size={14} /> <span className="hidden sm:inline">List</span>
          </button>
        </div>
      </div>

      {/* Filter panel */}
      {filterOpen && (
        <div className="rounded-xl border border-border bg-background p-4 grid grid-cols-2 md:grid-cols-4 gap-4">
          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1.5">Unit Type</label>
            <select
              value={filters.type}
              onChange={e => setFilters(f => ({ ...f, type: e.target.value }))}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
            >
              <option value="">All Types</option>
              {PHASE1_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1.5">Status</label>
            <select
              value={filters.status}
              onChange={e => setFilters(f => ({ ...f, status: e.target.value }))}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
            >
              <option value="">All Statuses</option>
              {STATUS_OPTIONS.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1.5">Parent Unit</label>
            <select
              value={filters.parent}
              onChange={e => setFilters(f => ({ ...f, parent: e.target.value }))}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
            >
              {parentFilterOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1.5">Has Users</label>
            <select
              value={filters.hasUsers === null ? "" : String(filters.hasUsers)}
              onChange={e => setFilters(f => ({ ...f, hasUsers: e.target.value === "" ? null : e.target.value === "true" }))}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
            >
              <option value="">Any</option>
              <option value="true">Has users</option>
              <option value="false">No users</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1.5">Has Children</label>
            <select
              value={filters.hasChildren === null ? "" : String(filters.hasChildren)}
              onChange={e => setFilters(f => ({ ...f, hasChildren: e.target.value === "" ? null : e.target.value === "true" }))}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
            >
              <option value="">Any</option>
              <option value="true">Has child units</option>
              <option value="false">No children</option>
            </select>
          </div>
          <div className="col-span-2 md:col-span-4 flex justify-end">
            <button
              onClick={() => { setFilters({ type: "", status: "", parent: "", hasUsers: null, hasChildren: null }); setSearch(""); }}
              className="text-sm text-muted-foreground hover:text-foreground flex items-center gap-1"
            >
              <X size={13} /> Clear All
            </button>
          </div>
        </div>
      )}

      {/* Tree expand/collapse controls */}
      {view === "tree" && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <button onClick={expandAll} className="flex items-center gap-1 hover:text-foreground transition-colors"><ChevronsUpDown size={12} /> Expand All</button>
          <span>·</span>
          <button onClick={collapseAll} className="flex items-center gap-1 hover:text-foreground transition-colors"><ChevronsDownUp size={12} /> Collapse All</button>
          <span className="ml-auto">{filteredUnits.length} unit{filteredUnits.length !== 1 ? "s" : ""}</span>
        </div>
      )}

      {/* Content area */}
      <div className="bg-background border border-border rounded-xl overflow-hidden">
        {orgReg.loading ? (
          <div role="status" className="py-16 text-center text-sm text-muted-foreground">Loading organization units…</div>
        ) : orgReg.error ? (
          <div role="alert" className="flex flex-col items-center gap-3 py-12 px-4 text-center">
            <p className="text-sm text-destructive">Unable to load units: {orgReg.error}</p>
            <button onClick={() => { void orgReg.refresh?.(); }}
              className="rounded-lg px-4 py-2 text-sm bg-primary text-primary-foreground">Retry loading</button>
          </div>
        ) : filteredUnits.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <Network size={40} className="text-muted-foreground mb-3 opacity-40" />
            <p className="text-sm font-medium text-muted-foreground">{units.length === 0 ? "No organization units yet" : "No units match your filters"}</p>
            {units.length === 0 && perm.create_units && <button onClick={() => openCreate()} className="mt-3 rounded-lg px-4 py-2 bg-primary text-primary-foreground text-sm">Create first Organization</button>}
            {(search || activeFilterCount > 0) && (
              <button onClick={() => { setSearch(""); setFilters({ type: "", status: "", parent: "", hasUsers: null, hasChildren: null }); }} className="mt-2 text-xs text-primary hover:underline">Clear filters</button>
            )}
          </div>
        ) : view === "tree" ? (
          /* ── Tree View ── */
          <div className="py-2" role="tree" aria-label="Organization hierarchy">
            {treeRoots.map(root => (
              <OrgTreeNode
                key={root.id}
                unit={root}
                allUnits={filteredUnits}
                users={users}
                depth={0}
                expanded={expanded}
                onToggle={toggleExpand}
                onSelect={setSelectedUnit}
                onAddChild={openCreate}
                onEdit={openEdit}
                onActivate={handleActivate}
                onDeactivate={handleDeactivate}
                onAssignUser={perm.assign_users ? (u) => setAssignUserTarget(u) : undefined}
                onManageHead={perm.assign_heads ? (u) => setManageHeadTarget(u) : undefined}
                onMove={perm.move_units ? (u) => setMoveUnitTarget(u) : undefined}
              />
            ))}
          </div>
        ) : (
          /* ── List View ── */
          <>
            {/* Desktop table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/30">
                    {listCols.map(c => (
                      <th key={c.key} className="text-left px-4 py-3 text-xs font-medium text-muted-foreground">{c.label}</th>
                    ))}
                    <th className="text-right px-4 py-3 text-xs font-medium text-muted-foreground">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filteredUnits.map(u => {
                    const mc = recalculateMemberCount(u.id, users);
                    const cc = recalculateChildCount(u.id, units);
                    const parent = findParent(u, units);
                    const headUser = users.find(usr => usr.id === u.head_user_id);
                    return (
                      <tr key={u.id} className="hover:bg-muted/30 transition-colors">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <Building2 size={14} className="text-muted-foreground flex-shrink-0" />
                            <span className="font-medium text-foreground">{u.unit_name}</span>
                          </div>
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-muted-foreground">{u.code || "—"}</td>
                        <td className="px-4 py-3"><TypeBadge type={u.unit_type} /></td>
                        <td className="px-4 py-3 text-muted-foreground">{parent?.unit_name ?? "—"}</td>
                        <td className="px-4 py-3 text-muted-foreground truncate max-w-[140px]">
                          {headUser ? (headUser.display_name ?? headUser.name) : (u.head || "—")}
                        </td>
                        <td className="px-4 py-3 text-center">{mc}</td>
                        <td className="px-4 py-3 text-center">{cc}</td>
                        <td className="px-4 py-3"><StatusBadge status={u.status} /></td>
                        <td className="px-4 py-3 text-muted-foreground">{u.effective_start_at ? u.effective_start_at.slice(0, 10) : "—"}</td>
                        <td className="px-4 py-3 text-right">
                          <button
                            onClick={() => setSelectedUnit(u)}
                            className="flex items-center gap-1 px-2 py-1 text-xs font-medium text-primary hover:bg-primary/10 rounded transition-colors ml-auto"
                          >
                            <Eye size={12} /> View
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile cards */}
            <div className="md:hidden divide-y divide-border">
              {filteredUnits.map(u => {
                const mc = recalculateMemberCount(u.id, users);
                const cc = recalculateChildCount(u.id, units);
                return (
                  <button
                    key={u.id}
                    onClick={() => setSelectedUnit(u)}
                    className="w-full text-left p-4 hover:bg-muted/30 transition-colors"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 mb-1 flex-wrap">
                          <span className="font-medium text-foreground">{u.unit_name}</span>
                          {u.code && <span className="text-xs font-mono text-muted-foreground">{u.code}</span>}
                        </div>
                        <div className="flex items-center gap-2 flex-wrap mb-2">
                          <TypeBadge type={u.unit_type} />
                          <StatusBadge status={u.status} />
                        </div>
                        <div className="flex items-center gap-3 text-xs text-muted-foreground">
                          <span className="flex items-center gap-1"><GitBranch size={11} />{cc} children</span>
                          <span className="flex items-center gap-1"><Users size={11} />{mc} users</span>
                        </div>
                      </div>
                      <ChevronRight size={16} className="text-muted-foreground flex-shrink-0 mt-1" />
                    </div>
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* Detail drawer */}
      {selectedUnit && (
        <UnitDetailDrawer
          unit={selectedUnit}
          allUnits={units}
          users={users}
          auditItems={auditReg.items}
          onClose={() => setSelectedUnit(null)}
          onEdit={openEdit}
          onAddChild={openCreate}
          onActivate={handleActivate}
          onDeactivate={handleDeactivate}
          onAssignUser={perm.assign_users ? (u) => { setSelectedUnit(null); setAssignUserTarget(u); } : undefined}
          onManageHead={perm.assign_heads ? (u) => { setSelectedUnit(null); setManageHeadTarget(u); } : undefined}
          onTransferUser={perm.transfer_users ? (u) => { setSelectedUnit(null); setTransferUserTarget(u); } : undefined}
          onMove={perm.move_units ? (u) => { setSelectedUnit(null); setMoveUnitTarget(u); } : undefined}
        />
      )}

      {/* Create / edit modal */}
      {formOpen && (
        <UnitFormModal
          editUnit={editingUnit}
          defaultParentId={defaultParentId}
          allUnits={units}
          users={users}
          onConfirm={handleFormConfirm}
          onClose={() => { setFormOpen(false); setEditingUnit(undefined); setDefaultParentId(undefined); }}
        />
      )}

      {/* Assign user modal */}
      {assignUserTarget && (
        <AssignUserModal
          unit={assignUserTarget}
          allUnits={units}
          onClose={() => setAssignUserTarget(null)}
          onSuccess={() => setAssignUserTarget(null)}
        />
      )}

      {/* Manage head modal */}
      {manageHeadTarget && (
        <ManageHeadModal
          unit={manageHeadTarget}
          onClose={() => setManageHeadTarget(null)}
          onSuccess={() => setManageHeadTarget(null)}
        />
      )}

      {/* Transfer user modal */}
      {transferUserTarget && (
        <TransferUserModal
          unit={transferUserTarget}
          allUnits={units}
          onClose={() => setTransferUserTarget(null)}
          onSuccess={() => setTransferUserTarget(null)}
        />
      )}

      {/* Move unit modal */}
      {moveUnitTarget && (
        <MoveUnitModal
          unit={moveUnitTarget}
          allUnits={units}
          onClose={() => setMoveUnitTarget(null)}
          onSuccess={() => setMoveUnitTarget(null)}
        />
      )}

      {/* Deactivate unit modal */}
      {deactivateTarget && (
        <DeactivateUnitModal
          unit={deactivateTarget}
          allUnits={units}
          onClose={() => setDeactivateTarget(null)}
          onSuccess={() => setDeactivateTarget(null)}
          onTransferUsers={(unitId) => {
            const u = units.find((x) => x.id === unitId);
            if (u) { setDeactivateTarget(null); setTransferUserTarget(u); }
          }}
          onMoveUnit={(child) => { setDeactivateTarget(null); setMoveUnitTarget(child); }}
          onManageHead={(u) => { setDeactivateTarget(null); setManageHeadTarget(u); }}
        />
      )}
    </div>
  );
}
