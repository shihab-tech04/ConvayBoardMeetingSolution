import React from "react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../../hooks/useAuth";
import { userDirectoryCsvCell } from "./userDirectoryExport";
import { useNavigate } from "react-router";
import { Eye, Shield, UserCheck, UserPlus, UserX, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../../components/buttons/Button";
import { StatCard } from "../../components/cards/StatCard";
import { AppModal } from "../../components/modals/AppModal";
import { SConfirmModal } from "../../components/modals/SConfirmModal";
import { AppTextField } from "../../components/forms/AppTextField";
import { AppSelectField } from "../../components/forms/AppSelectField";
import { AppPasswordField } from "../../components/forms/AppPasswordField";
import { AppCheckbox } from "../../components/forms/AppCheckbox";
import { useAccessSnapshot, readAccessSnapshot, reloadAccessSnapshot } from "../../services/supabase/convayAccess";
import { ResponsiveOverlay } from "../../components/shared/ResponsiveOverlay";
import { UnifiedDataTable } from "../../components/tables";
import { fc, BADGE } from "../modulePageUtils";
import type { ColDef, FilterDef } from "../modulePageUtils";
import { convayAuth, type ConvayProfile } from "../../services/supabase/convayAuth";
import { USER_TYPES, userBusinessFields, validateUserBusinessFields } from "./userBusinessFields";
import { createLatestUserDirectoryRead, isUserDirectoryStatsUnavailable } from "./userDirectoryRead";
import { userDirectoryCountLabel } from "./userDirectorySubtitle";
import { requireUserMutationAck } from "./userMutationAck";
import { requireRoleAssignmentReadback } from "./roleAssignmentReadback";
import { canCompleteInvitationRoleStep, needsRoleAssignment } from "./invitationRoleState";

type Mode = "invite" | "edit" | "password" | null;
type StatusAction = "active" | "suspended" | "inactive" | "delete";
interface FormState { name: string; username: string; email: string; password: string; phone: string; employeeId: string; userType: string; roleId: string; }
const blank: FormState = { name: "", username: "", email: "", password: "", phone: "", employeeId: "", userType: "Internal Employee", roleId: "" };
const columns: ColDef[] = [
  fc("employeeId", "ID"),
  fc("name", "User"),
  fc("email", "Email"),
  fc("userType", "User Type"),
  fc("primaryRole", "Primary Role"),
  BADGE("accountStatus", "Account Status"),
  fc("lastActive", "Last Active"),
];
const filters: FilterDef[] = [
  { key: "status", label: "Account Status", type: "select", options: ["All", "Active", "Awaiting verification", "Finish account setup", "Inactive", "Suspended"] },
  { key: "role", label: "Role", type: "select", options: ["All", "Super Admin", "User", "Needs assignment"] },
];
function displayStatus(status: string) {
  return status.charAt(0).toUpperCase() + status.slice(1);
}
function displayAccountStatus(user: ConvayProfile) {
  if (user.invitation_status === "pending") return "Awaiting verification";
  if (user.invitation_status === "verified") return "Finish account setup";
  return displayStatus(user.account_status);
}
export function SupabaseUserManagementPage() {
  const { isAuthenticated, userId } = useAuth();
  const access = useAccessSnapshot();
  const canUse = Boolean(isAuthenticated && userId && access.loaded && access.is_super_admin);
  return <ScopedUserManagementPage key={JSON.stringify([userId, canUse])} access={access} canUse={canUse}/>;
}

function ScopedUserManagementPage({ access, canUse }: {
  access: ReturnType<typeof useAccessSnapshot>; canUse: boolean;
}) {
  const navigate = useNavigate();
  const alive = useRef(false);
  useLayoutEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const isCurrent = () => alive.current && canUse && readAccessSnapshot().loaded && readAccessSnapshot().is_super_admin;
  const [users, setUsers] = useState<ConvayProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [formError, setFormError] = useState("");
  const [search, setSearch] = useState("");
  const [filtersSelected, setFiltersSelected] = useState<Record<string, string>>({});
  const [applied, setApplied] = useState<Record<string, string>>({});
  const [page, setPage] = useState(1);
  const [mode, setMode] = useState<Mode>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ id: string; action: StatusAction } | null>(null);
  const [form, setForm] = useState<FormState>(blank);
  const [roleAssignId, setRoleAssignId] = useState<string | null>(null);
  const [roleAssignFromInvite, setRoleAssignFromInvite] = useState(false);
  const [selectedRoles, setSelectedRoles] = useState<string[]>([]);
  const [assignError, setAssignError] = useState("");

  // UAM-01: fail closed on denied/failed reads, and never publish another
  // account's late response after logout, permissions refresh or retry.
  const directoryRead = useRef(createLatestUserDirectoryRead<ConvayProfile>());
  const loadUsers = async (): Promise<boolean> => {
    if (!alive.current) return false;
    if (!isCurrent()) {
      directoryRead.current.invalidate();
      setUsers([]);
      setLoading(false);
      setLoadError("Super Admin access required");
      return false;
    }
    return directoryRead.current.load(
      () => convayAuth.users("list"),
      update => {
        if (!isCurrent()) return;
        setUsers(update.users);
        setLoading(update.phase === "loading");
        setLoadError(update.error);
      },
    );
  };
  useEffect(() => {
    if (canUse) {
      void loadUsers();
    } else {
      directoryRead.current.invalidate();
      setUsers([]);
      setLoading(false);
      setLoadError("");
    }
    return () => { directoryRead.current.invalidate(); };
    // Reload only when effective Super Admin access changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canUse]);

  const selected = users.find(u => u.user_id === selectedId) ?? null;
  const editing = users.find(u => u.user_id === editId) ?? null;

  const filtered = useMemo(() => users.filter(u => {
    const q = search.trim().toLowerCase();
    if (q && ![u.username, u.display_name, u.email, u.employee_id, u.phone]
      .some(text => String(text ?? "").toLowerCase().includes(q))) return false;
    if (applied.status && applied.status !== "All" && displayAccountStatus(u) !== applied.status) return false;
    if (applied.role === "Needs assignment") {
      if (!needsRoleAssignment(u, access.user_assignments)) return false;
    } else if (applied.role && applied.role !== "All"
      && (u.account_role === "super_admin" ? "Super Admin" : "User") !== applied.role) return false;
    return true;
  }), [users, search, applied, access.user_assignments]);
  useEffect(() => {
    // A pending directory refresh has no authoritative row count. Keep the
    // current page until the new successful response actually shrinks it.
    if (canUse && !loading && !loadError) {
      setPage(old => Math.min(old, Math.max(1, Math.ceil(filtered.length / 10))));
    }
  }, [filtered.length, loading, loadError, canUse]);
  const pendingRoleCount = users.filter(u => needsRoleAssignment(u, access.user_assignments)).length;
  const activeInviteRoles = access.roles.filter(role => role.status === "Active" && !role.is_system_role);

  const pageRows = filtered.slice((page - 1) * 10, page * 10).map(u => ({
    id: u.user_id,
    employeeId: u.employee_id || "—",
    name: u.display_name,
    email: u.email,
    userType: u.user_type || "Internal Employee",
    primaryRole: u.account_role === "super_admin" ? "Super Admin" :
      access.user_assignments.filter(a => a.user_id === u.user_id)
        .map(a => access.roles.find(r => r.id === a.role_id)?.name).filter(Boolean).join(", ")
        || (needsRoleAssignment(u, access.user_assignments) ? "Unassigned — needs role" : "Unassigned"),
    accountStatus: displayAccountStatus(u),
    lastActive: u.last_sign_in_at ? new Date(u.last_sign_in_at).toLocaleString() : "—",
  }));
  const stats = [
    { label: "Total Users", value: users.length, Icon: Users, tone: "primary" as const },
    { label: "Active", value: users.filter(u => u.account_status === "active").length, Icon: UserCheck, tone: "success" as const },
    { label: "Inactive / Suspended", value: users.filter(u => u.account_status !== "active").length, Icon: UserX, tone: "neutral" as const },
    { label: "Super Admins", value: users.filter(u => u.account_role === "super_admin").length, Icon: Shield, tone: "primary" as const },
  ];
  const statsUnavailable = isUserDirectoryStatsUnavailable({
    accessLoaded: access.loaded,
    isSuperAdmin: canUse,
    loading,
    error: loadError,
  });

  const openRoleAssignment = (user: ConvayProfile) => {
    if (!isCurrent() || working || user.account_role === "super_admin") return;
    setSelectedId(null);
    setRoleAssignFromInvite(false);
    setRoleAssignId(user.user_id);
    setSelectedRoles(access.user_assignments.filter(a => a.user_id === user.user_id).map(a => a.role_id));
    setAssignError("");
  };
  const saveRoleAssignments = async () => {
    if (!isCurrent() || !roleAssignId || working) return;
    if (!users.some(u => u.user_id === roleAssignId && u.account_role !== "super_admin")) {
      setAssignError("User is no longer available. Refresh User Management and try again.");
      return;
    }
    if (!canCompleteInvitationRoleStep(roleAssignFromInvite, selectedRoles)) {
      setAssignError("Select at least one active role to finish invitation access setup.");
      return;
    }
    setWorking(true);
    setAssignError("");
    try {
      const confirmation = await convayAuth.access<{ ok?: boolean }>("assign_roles", {
        user_id: roleAssignId, role_ids: selectedRoles,
      });
      if (!isCurrent()) return;
      const confirmedSnapshot = await reloadAccessSnapshot();
      if (!isCurrent()) return;
      requireRoleAssignmentReadback(confirmation, confirmedSnapshot, roleAssignId, selectedRoles);
      setRoleAssignId(null);
      setRoleAssignFromInvite(false);
      toast.success("User roles updated and verified");
    } catch (error) {
      if (isCurrent()) setAssignError(error instanceof Error ? error.message : "Unable to assign roles");
    } finally {
      if (isCurrent()) setWorking(false);
    }
  };
  const closeForm = () => {
    if (working) return;
    setMode(null);
    setEditId(null);
    setForm(blank);
    setFormError("");
  };
  const openInvite = () => {
    if (!isCurrent() || working) return;
    setForm(blank);
    setFormError("");
    setEditId(null);
    setMode("invite");
    void reloadAccessSnapshot().catch(() => {
      if (isCurrent()) setFormError("Unable to refresh roles. Reload User Management and try again.");
    });
  };
  const openEdit = (user: ConvayProfile) => {
    if (!isCurrent() || working || user.account_role === "super_admin") return;
    setSelectedId(null);
    setEditId(user.user_id);
    setForm({ name: user.display_name, username: user.username, email: user.email,
      password: "", phone: user.phone ?? "", employeeId: user.employee_id ?? "",
      userType: user.user_type ?? "Internal Employee", roleId: "" });
    setFormError("");
    setMode("edit");
  };
  const openPassword = (user: ConvayProfile) => {
    if (!isCurrent() || working || user.account_role === "super_admin") return;
    setSelectedId(null);
    setEditId(user.user_id);
    setForm({ name: user.display_name, username: user.username, email: user.email,
      password: "", phone: user.phone ?? "", employeeId: user.employee_id ?? "",
      userType: user.user_type ?? "Internal Employee", roleId: "" });
    setFormError("");
    setMode("password");
  };
  const setField = (field: keyof FormState, value: string) =>
    setForm(prev => ({ ...prev, [field]: value }));

  const save = async () => {
    if (!isCurrent() || !mode || working) return;
    if (mode !== "password" && (!form.name.trim() || !form.email.trim())) {
      setFormError("User name and email are required");
      return;
    }
    if (mode !== "password") {
      const businessError = validateUserBusinessFields(form);
      if (businessError) { setFormError(businessError); return; }
    }
    if (mode === "invite" && !activeInviteRoles.some(role => role.id === form.roleId)) {
      setFormError("Select an active role before sending the invitation.");
      return;
    }
    if (mode === "password" && form.password.length < 6) {
      setFormError("Password must be at least 6 characters");
      return;
    }
    setWorking(true);
    setFormError("");
    try {
      if (mode === "invite") {
        const confirmed = await convayAuth.users("invite", {
          name: form.name.trim(), username: form.username.trim() || undefined,
          email: form.email.trim(), role_id: form.roleId,
          phone: form.phone.trim() || undefined,
          ...userBusinessFields(form),
        });
        if (!isCurrent()) return;
        requireUserMutationAck("invite", confirmed, {
          email: form.email.trim(), roleId: form.roleId, displayName: form.name.trim(),
          username: (form.username.trim() || form.email.trim().split("@")[0]).toLowerCase(),
          phone: form.phone.trim() || null, employeeId: form.employeeId.trim() || null,
          userType: form.userType,
        });
        toast.success("Invitation sent and selected role assigned.");
      } else if (mode === "edit" && editing) {
        const confirmed = await convayAuth.users("update", {
          user_id: editing.user_id, name: form.name.trim(), username: form.username.trim(),
          phone: form.phone.trim(), ...userBusinessFields(form),
        });
        if (!isCurrent()) return;
        requireUserMutationAck("update", confirmed, {
          userId: editing.user_id, displayName: form.name.trim(),
          username: form.username.trim().toLowerCase(), phone: form.phone.trim() || null,
          employeeId: form.employeeId.trim() || null, userType: form.userType,
        });
        toast.success("User updated");
      } else if (mode === "password" && editing) {
        const confirmed = await convayAuth.users("set_password", {
          user_id: editing.user_id, password: form.password,
        });
        if (!isCurrent()) return;
        requireUserMutationAck("set_password", confirmed, { userId: editing.user_id });
        toast.success("Password updated");
      } else {
        throw new Error("User not found");
      }
      setMode(null);
      setEditId(null);
      setForm(blank);
      await loadUsers();
    } catch (error) {
      if (isCurrent()) setFormError(error instanceof Error ? error.message : "Unable to save user");
    } finally {
      if (isCurrent()) setWorking(false);
    }
  };

  const runConfirmedAction = async () => {
    if (!isCurrent() || !confirm || working) return;
    if (!users.some(u => u.user_id === confirm.id && u.account_role !== "super_admin")) {
      setConfirm(null);
      setLoadError("User is no longer available. Refresh User Management and try again.");
      return;
    }
    setWorking(true);
    setLoadError("");
    try {
      if (confirm.action === "delete") {
        const confirmed = await convayAuth.users("delete", { user_id: confirm.id });
        if (!isCurrent()) return;
        requireUserMutationAck("delete", confirmed, { userId: confirm.id });
        toast.success("User removed");
      } else {
        const confirmed = await convayAuth.users("set_status", { user_id: confirm.id, status: confirm.action });
        if (!isCurrent()) return;
        requireUserMutationAck("set_status", confirmed, { userId: confirm.id, status: confirm.action });
        toast.success("Account status updated");
      }
      setConfirm(null);
      setSelectedId(null);
      await loadUsers();
    } catch (error) {
      if (isCurrent()) {
        setLoadError(error instanceof Error ? error.message : "Unable to update account");
        setConfirm(null);
      }
    } finally {
      if (isCurrent()) setWorking(false);
    }
  };
  const exportUsers = () => {
    if (!isCurrent() || statsUnavailable) return;
    const csvText = [
      ["User name", "Email", "Role", "Status"].map(userDirectoryCsvCell).join(","),
      ...filtered.map(u => [u.display_name, u.email,
        u.account_role === "super_admin" ? "Super Admin" : "User",
        displayStatus(u.account_status)].map(userDirectoryCsvCell).join(",")),
    ].join("\r\n");
    const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "convay-users.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="user-management">
      <div className="user-management__header">
        <div className="user-management__header-row">
          <div>
            <h1 className="user-management__title">User Management</h1>
            <p className="user-management__subtitle">
              {userDirectoryCountLabel(statsUnavailable, loading, users.length)}
            </p>
          </div>
          <div className="user-management__actions">
            <Button variant="secondary" size="sm" leadingIcon={Shield} onClick={() => navigate("/administration/roles-permissions/roles")}>Manage Roles</Button>
            <Button variant="primary" size="lg" leadingIcon={UserPlus} disabled={!canUse || working} onClick={openInvite}>Invite User</Button>
          </div>
        </div>
      </div>
      <div className="user-management__stats">
        {stats.map(({ label, value, Icon, tone }) => (
          <StatCard key={label} icon={Icon} value={String(value)} label={label} tone={tone} loading={statsUnavailable} />
        ))}
      </div>
      {loadError && <p role="alert" className="text-red-600 text-sm my-3">{loadError}</p>}
      {!statsUnavailable && pendingRoleCount > 0 && (
        <p role="status" className="text-sm text-slate-600 my-3">
          {pendingRoleCount} {pendingRoleCount === 1 ? "account needs" : "accounts need"} an authorized role before workspace access.
          Use Filter → Role → Needs assignment, then View Details → Assign Roles.
        </p>
      )}
      <UnifiedDataTable
        title="Users" countLabel="users" singularLabel="user" totalCount={filtered.length}
        cols={columns} rows={pageRows}
        actions={[{ id: "view", label: "View Details", icon: Eye }]}
        onViewRow={row => { if (isCurrent() && !statsUnavailable) setSelectedId(String(row.id)); }}
        search={search} searchPlaceholder="Search by name, email or username…"
        onSearchChange={v => { setSearch(v); setPage(1); }}
        filterDefs={filters} filterValues={filtersSelected} appliedFilters={applied}
        onFilterChange={(k, v) => setFiltersSelected(p => ({ ...p, [k]: v }))}
        onApplyFilters={() => { setApplied(filtersSelected); setPage(1); }}
        onResetFilters={() => { setFiltersSelected({}); setApplied({}); setPage(1); }}
        onExport={exportUsers}
        loading={loading} error={loadError || undefined} onRetry={() => void loadUsers()}
        page={page} perPage={10} onPageChange={setPage}
        mobileCardMapping={{ primary: "name", identifier: "email",
          meta: ["userType", "primaryRole"], status: "accountStatus" }}
        emptyLabel="No accounts yet. Invite a user to get started."
        filteredEmptyLabel="No users match your search or filters."
        aria-label="User Management"
      />

      {selected && (
        <ResponsiveOverlay
          open={true} onClose={() => setSelectedId(null)} title="User Details"
          desktopWidth="26rem"
          footer={selected.account_role !== "super_admin" ? (
            <div className="user-drawer-footer">
              <div className="flex flex-col gap-2">
                <Button variant="primary" size="lg" fullWidth onClick={() => openEdit(selected)}>Edit User</Button>
                <Button variant="secondary" size="md" fullWidth onClick={() => openPassword(selected)}
                  disabled={selected.invitation_status === "pending" || selected.invitation_status === "verified"}>
                  Set Password
                </Button>
                <Button variant="secondary" size="md" fullWidth onClick={() => openRoleAssignment(selected)}>Assign Roles</Button>
                <Button variant="secondary" size="md" fullWidth onClick={() => {
                  setConfirm({ id: selected.user_id, action: selected.account_status === "active" ? "suspended" : "active" });
                }} disabled={selected.account_status !== "active" &&
                  (selected.invitation_status === "pending" || selected.invitation_status === "verified")}>
                  {selected.account_status === "active" ? "Suspend User" : "Activate User"}
                </Button>
                <Button variant="secondary" size="md" fullWidth onClick={() => {
                  setConfirm({ id: selected.user_id, action: "inactive" });
                }}>Deactivate User</Button>
                <Button variant="destructive" size="md" fullWidth onClick={() => {
                  setConfirm({ id: selected.user_id, action: "delete" });
                }}>Delete User</Button>
              </div>
            </div>
          ) : undefined}
        >
          <div className="detail-section">
            <h3>{selected.display_name}</h3>
            <p>Username: {selected.username}</p>
            <p>Email: {selected.email}</p>
            <p>Roles: {selected.account_role === "super_admin" ? "Super Admin" :
              access.user_assignments.filter(a => a.user_id === selected.user_id)
                .map(a => access.roles.find(r => r.id === a.role_id)?.name).filter(Boolean).join(", ") || "Unassigned"}</p>
            <p>Status: {displayAccountStatus(selected)}</p>
            {needsRoleAssignment(selected, access.user_assignments) && (
              <p role="status">Workspace access: Pending role assignment. Select Assign Roles below to grant only the permissions this user needs.</p>
            )}
            {selected.invitation_status && selected.invitation_status !== "accepted" && (
              <p>Email verification: {selected.email_verified_at ? "Verified — the invitee must finish setting a password." : "Pending — access stays inactive until the invitee verifies this address."}</p>
            )}
            <p>Employee ID: {selected.employee_id || "—"}</p>
            <p>User Type: {selected.user_type || "Internal Employee"}</p>
            {selected.phone && <p>Phone: {selected.phone}</p>}
          </div>
        </ResponsiveOverlay>
      )}

      <AppModal
        open={mode !== null} onClose={closeForm}
        title={mode === "invite" ? "Invite User" : mode === "password" ? "Set User Password" : "Edit User"}
        icon={<UserPlus size={16}/>} size="md"
        footer={<div className="flex justify-end gap-2">
          <Button variant="ghost" size="lg" onClick={closeForm} disabled={working}>Cancel</Button>
          <Button variant="primary" size="lg" onClick={() => void save()} loading={working}
            disabled={mode === "invite" && activeInviteRoles.length === 0}>
            {mode === "invite" ? "Send invitation" : mode === "password" ? "Save Password" : "Save Changes"}
          </Button>
        </div>}
      >
        <div className="flex flex-col gap-4">
          {mode !== "password" && (
            <>
              <AppTextField id="convay-user-name" label="User name" value={form.name}
                onChange={v => setField("name", v)} required placeholder="Enter user's name"/>
              <AppTextField id="convay-username" label="Account username (optional)" value={form.username}
                onChange={v => setField("username", v)} placeholder="Optional unique account username"/>
              <AppTextField id="convay-user-email" label="Email address" value={form.email}
                onChange={v => setField("email", v)} required placeholder="user@example.com"
                readOnly={mode === "edit"}
                helper={mode === "edit" ? "Email changes require a separate verified process." : "The user must verify this address before access is activated."}/>
              <AppSelectField id="convay-user-type" label="User Type" required value={form.userType}
                onChange={v => setField("userType", v)} options={[...USER_TYPES]}/>
              {mode === "invite" && (
                <AppSelectField id="convay-user-role" label="Assign Role" required
                  value={form.roleId} onChange={value => { setField("roleId", value); setFormError(""); }}
                  options={activeInviteRoles.length > 0
                    ? [{ value: "", label: "Select a role" }, ...activeInviteRoles.map(role => ({ value: role.id, label: role.name }))]
                    : []}
                  emptyMessage="No active assignable roles. Create one in Manage Roles."
                />
              )}
              <AppTextField id="convay-employee-id" label="Employee ID (optional)" value={form.employeeId}
                onChange={v => setField("employeeId", v)} placeholder="Employee ID or reference"/>
              <AppTextField id="convay-user-phone" label="Phone (optional)" value={form.phone}
                onChange={v => setField("phone", v)} placeholder="Phone number"/>
            </>
          )}
          {mode === "invite" && <p className="text-sm text-slate-600">Convay emails the invitation and assigns the selected role together. Access activates after the recipient verifies their email and creates a password.</p>}
          {mode === "password" && (
            <AppPasswordField id="convay-user-password" label="Password" value={form.password}
              onChange={v => setField("password", v)} autoComplete="new-password"
              placeholder="Set login password"/>
          )}
          {formError && <p role="alert" className="text-red-600 text-sm">{formError}</p>}
        </div>
      </AppModal>
      <AppModal open={roleAssignId !== null}
        title="Assign User Roles"
        size="md"
        onClose={() => { if (!working) { setRoleAssignId(null); setRoleAssignFromInvite(false); } }}
        footer={<div className="flex justify-end gap-2">
          <Button variant="ghost" size="lg" onClick={() => { setRoleAssignId(null); setRoleAssignFromInvite(false); }} disabled={working}>Cancel</Button>
          <Button variant="primary" size="lg" onClick={() => { void saveRoleAssignments(); }} loading={working}>Save Roles</Button>
        </div>}>
        <div className="flex flex-col gap-3">
          <p>Select which application roles this user may use. Permissions take effect from the selected roles. An invited user can complete password setup without a role, but will see an access-pending screen until an authorized role is assigned.</p>
          {roleAssignFromInvite && <p role="status">Invitation sent. Choose at least one role to finish the administrator's access setup for this user.</p>}
          {access.roles.filter(r => r.status === "Active" && !r.is_system_role).length === 0 &&
            <p>No custom roles yet. Create one from Role Management.</p>}
          {access.roles.filter(r => r.status === "Active" && !r.is_system_role).map(r => (
            <AppCheckbox key={r.id} id={"assign-" + r.id} label={r.name}
              checked={selectedRoles.includes(r.id)}
              onChange={checked => setSelectedRoles(old => checked
                ? [...old, r.id] : old.filter(id => id !== r.id))} />
          ))}
          {assignError && <p role="alert" className="text-red-600 text-sm">{assignError}</p>}
        </div>
      </AppModal>
      {confirm && (
        <SConfirmModal
          title={confirm.action === "delete" ? "Delete User" : "Change User Status"}
          message={confirm.action === "delete"
            ? "Permanently delete this user and their login? This cannot be undone."
            : "Confirm the account status change for this user."}
          confirmLabel="Confirm"
          onConfirm={() => { void runConfirmedAction(); }}
          onClose={() => { if (!working) setConfirm(null); }}
          danger={confirm.action === "delete" || confirm.action === "suspended"}
        />
      )}
    </div>
  );
}
