import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  Building2, Plus, Pencil, Eye, Users, X, MoreHorizontal,
  UserCheck, GitBranch, CheckCircle, Phone, Mail, MapPin, History,
  Crown, ArrowRight, XCircle,
} from "lucide-react";
import type { OrgUnit, AuditEvent } from "../../../data/boardMeetingData";
import type { BmsUser } from "../../../data/bmsUsers";
import { convayAuth } from "../../../services/supabase/convayAuth";
import { findChildren, findParent, buildPathLabel, resolveUnitUsers } from "../../../utils/orgHierarchy";
import { StatusBadge, TypeBadge } from "./orgBadges";

type DrawerTab = "overview" | "hierarchy" | "users" | "history";

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-sm font-medium text-foreground mt-0.5 break-words">{value || "—"}</p>
    </div>
  );
}

function FooterActions({
  unit, isActive,
  onEdit, onAddChild, onAssignUser, onManageHead, onMove,
  onActivate, onDeactivate, onClose,
}: {
  unit: OrgUnit;
  isActive: boolean;
  onEdit: (u: OrgUnit) => void;
  onAddChild: (id: string) => void;
  onAssignUser?: (u: OrgUnit) => void;
  onManageHead?: (u: OrgUnit) => void;
  onMove?: (u: OrgUnit) => void;
  onActivate: (u: OrgUnit) => void;
  onDeactivate: (u: OrgUnit) => void;
  onClose: () => void;
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const hasSecondary = onAssignUser || onManageHead || onMove;

  return (
    <div className="flex items-center gap-2 px-4 py-3 border-t border-border flex-shrink-0 flex-wrap">
      <button
        type="button"
        onClick={() => onEdit(unit)}
        className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-foreground bg-muted hover:bg-muted/80 rounded-lg transition-colors"
      >
        <Pencil size={13} /> Edit
      </button>
      <button
        type="button"
        onClick={() => onAddChild(unit.id)}
        className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-foreground bg-muted hover:bg-muted/80 rounded-lg transition-colors"
      >
        <Plus size={13} /> Add Child
      </button>

      {hasSecondary && (
        <div className="relative">
          <button
            type="button"
            onClick={() => setMoreOpen(v => !v)}
            className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-foreground bg-muted hover:bg-muted/80 rounded-lg transition-colors"
          >
            <MoreHorizontal size={13} /> More
          </button>
          {moreOpen && (
            <div
              className="absolute bottom-full mb-1 left-0 z-[10] bg-background border border-border rounded-lg shadow-lg py-1 w-44"
              onMouseLeave={() => setMoreOpen(false)}
            >
              {onAssignUser && (
                <button type="button" onClick={() => { setMoreOpen(false); onAssignUser(unit); }} className="w-full text-left px-3 py-2 text-sm hover:bg-muted text-foreground flex items-center gap-2">
                  <UserCheck size={13} /> Assign User
                </button>
              )}
              {onManageHead && (
                <button type="button" onClick={() => { setMoreOpen(false); onManageHead(unit); }} className="w-full text-left px-3 py-2 text-sm hover:bg-muted text-foreground flex items-center gap-2">
                  <Crown size={13} /> Manage Head
                </button>
              )}
              {onMove && (
                <button type="button" onClick={() => { setMoreOpen(false); onMove(unit); }} className="w-full text-left px-3 py-2 text-sm hover:bg-muted text-foreground flex items-center gap-2">
                  <ArrowRight size={13} /> Move Unit
                </button>
              )}
            </div>
          )}
        </div>
      )}

      <div className="ml-auto">
        {isActive ? (
          <button
            type="button"
            onClick={() => { onDeactivate(unit); onClose(); }}
            className="px-3 py-1.5 text-sm font-medium text-amber-700 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/20 rounded-lg transition-colors flex items-center gap-1.5"
          >
            <XCircle size={13} /> Deactivate
          </button>
        ) : (
          <button
            type="button"
            onClick={() => { onActivate(unit); onClose(); }}
            className="px-3 py-1.5 text-sm font-medium text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/20 rounded-lg transition-colors flex items-center gap-1.5"
          >
            <CheckCircle size={13} /> Activate
          </button>
        )}
      </div>
    </div>
  );
}

export interface UnitDetailDrawerProps {
  unit: OrgUnit;
  allUnits: OrgUnit[];
  users: BmsUser[];
  auditItems: AuditEvent[];
  onClose: () => void;
  onEdit: (u: OrgUnit) => void;
  onAddChild: (parentId: string) => void;
  onActivate: (u: OrgUnit) => void;
  onDeactivate: (u: OrgUnit) => void;
  onAssignUser?: (u: OrgUnit) => void;
  onManageHead?: (u: OrgUnit) => void;
  onTransferUser?: (u: OrgUnit) => void;
  onMove?: (u: OrgUnit) => void;
}

export function UnitDetailDrawer({
  unit,
  allUnits,
  users,
  auditItems,
  onClose,
  onEdit,
  onAddChild,
  onActivate,
  onDeactivate,
  onAssignUser,
  onManageHead,
  onMove,
}: UnitDetailDrawerProps) {
  const [tab, setTab] = useState<DrawerTab>("overview");
  const [sqlAudit, setSqlAudit] = useState<AuditEvent[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyRetry, setHistoryRetry] = useState(0);

  useEffect(() => {
    if (tab !== "history" || import.meta.env.MODE === "test") return;
    let active = true;
    setHistoryLoading(true);
    setHistoryError(null);
    void convayAuth.orgUnitHistory(unit.id).then(rows => {
      if (active) setSqlAudit(rows);
    }).catch(err => {
      if (active) {
        setSqlAudit([]);
        setHistoryError(err instanceof Error ? err.message : "Organization audit history unavailable");
      }
    }).finally(() => {
      if (active) setHistoryLoading(false);
    });
    return () => { active = false; };
  }, [tab, unit.id, historyRetry]);

  const children = useMemo(() => findChildren(unit.id, allUnits), [unit.id, allUnits]);
  const parent = useMemo(() => findParent(unit, allUnits), [unit, allUnits]);
  const siblings = useMemo(() => {
    if (!unit.parent_unit_id) return [];
    return allUnits.filter(u => u.parent_unit_id === unit.parent_unit_id && u.id !== unit.id);
  }, [unit, allUnits]);
  const pathLabel = useMemo(() => buildPathLabel(unit.id, allUnits), [unit.id, allUnits]);
  const assignedUsers = useMemo(() => resolveUnitUsers(unit.id, users), [unit.id, users]);
  const headUser = users.find(u => u.id === unit.head_user_id);
  const deputyUser = users.find(u => u.id === unit.deputy_user_id);
  const unitAudit = useMemo(() =>
    (import.meta.env.MODE === "test"
      ? auditItems.filter(a => a.entity_id === unit.id || a.entity_id === unit.unit_id)
      : sqlAudit
    ).slice().sort((a, b) => b.timestamp.localeCompare(a.timestamp)),
    [auditItems, unit, sqlAudit],
  );

  const isActive = unit.status === "Active";

  const TABS: { id: DrawerTab; label: string; icon: typeof Eye }[] = [
    { id: "overview",  label: "Overview",  icon: Eye },
    { id: "hierarchy", label: "Hierarchy", icon: GitBranch },
    { id: "users",     label: "Users",     icon: Users },
    { id: "history",   label: "History",   icon: History },
  ];

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return createPortal(
    <div className="fixed inset-0 z-[60]">
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={onClose} aria-hidden="true" />

      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="unit-detail-drawer-title"
        className="absolute right-0 top-0 h-full w-full max-w-xl bg-background border-l border-border flex flex-col overflow-hidden"
      >
        <div className="flex items-start justify-between px-4 sm:px-6 py-4 border-b border-border flex-shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <Building2 size={20} className="text-primary flex-shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <h2 id="unit-detail-drawer-title" className="font-semibold text-foreground truncate m-0">{unit.unit_name}</h2>
              <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                {unit.code && <span className="text-xs font-mono text-muted-foreground">{unit.code}</span>}
                <TypeBadge type={unit.unit_type} />
                <StatusBadge status={unit.status} />
              </div>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close drawer" className="p-1 rounded hover:bg-muted text-muted-foreground flex-shrink-0 ml-2">
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="flex border-b border-border px-2 sm:px-4 flex-shrink-0 overflow-x-auto">
          {TABS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`flex items-center gap-1.5 px-3 py-3 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
                tab === id ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              <Icon size={14} aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5">
          {tab === "overview" && (
            <div className="space-y-5">
              {unit.description && (
                <p className="text-sm text-muted-foreground">{unit.description}</p>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                <InfoRow label="Unit ID" value={unit.unit_id} />
                <InfoRow label="Effective From" value={unit.effective_start_at ? unit.effective_start_at.slice(0, 10) : "—"} />
                <InfoRow label="Created" value={unit.created_at.slice(0, 10)} />
                {unit.effective_end_at && <InfoRow label="Closes" value={unit.effective_end_at.slice(0, 10)} />}
                {unit.updated_at && <InfoRow label="Last Updated" value={unit.updated_at.slice(0, 10)} />}
              </div>
              {(unit.phone || unit.email || unit.address) && (
                <div className="space-y-2">
                  <p className="text-xs font-medium text-muted-foreground">Contact</p>
                  {unit.phone && <p className="flex items-center gap-2 text-sm"><Phone size={14} className="text-muted-foreground" />{unit.phone}</p>}
                  {unit.email && <p className="flex items-center gap-2 text-sm break-all"><Mail size={14} className="text-muted-foreground flex-shrink-0" />{unit.email}</p>}
                  {unit.address && <p className="flex items-center gap-2 text-sm"><MapPin size={14} className="text-muted-foreground flex-shrink-0" />{unit.address}</p>}
                </div>
              )}
              <div className="space-y-2">
                <p className="text-xs font-medium text-muted-foreground">Leadership</p>
                <InfoRow label="Unit Head" value={headUser ? (headUser.display_name ?? headUser.name) : (unit.head || "—")} />
                {deputyUser && <InfoRow label="Deputy Head" value={deputyUser.display_name ?? deputyUser.name} />}
              </div>
            </div>
          )}

          {tab === "hierarchy" && (
            <div className="space-y-5">
              <div>
                <p className="text-xs font-medium text-muted-foreground mb-2">Full Path</p>
                <p className="text-sm text-foreground bg-muted/40 rounded-lg p-3 break-words">{pathLabel || unit.unit_name}</p>
              </div>
              <div>
                <p className="text-xs font-medium text-muted-foreground mb-2">Parent Unit</p>
                {parent ? (
                  <div className="flex items-center gap-2 p-3 rounded-lg bg-muted/40 text-sm flex-wrap">
                    <Building2 size={14} className="text-muted-foreground" />
                    <p className="font-medium">{parent.unit_name}</p>
                    <TypeBadge type={parent.unit_type} />
                  </div>
                ) : <p className="text-sm text-muted-foreground">Root unit (no parent)</p>}
              </div>
              <div>
                <p className="text-xs font-medium text-muted-foreground mb-2">
                  Child Units ({children.length})
                </p>
                {children.length > 0 ? (
                  <div className="space-y-1">
                    {children.map(c => (
                      <div key={c.id} className="flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-muted/50 text-sm flex-wrap">
                        <Building2 size={13} className="text-muted-foreground" />
                        <p className="flex-1 min-w-0 truncate">{c.unit_name}</p>
                        <TypeBadge type={c.unit_type} />
                        <StatusBadge status={c.status} />
                      </div>
                    ))}
                  </div>
                ) : <p className="text-sm text-muted-foreground">No child units</p>}
              </div>
              {siblings.length > 0 && (
                <div>
                  <p className="text-xs font-medium text-muted-foreground mb-2">
                    Sibling Units ({siblings.length})
                  </p>
                  <div className="space-y-1">
                    {siblings.map(s => (
                      <div key={s.id} className="flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-muted-foreground flex-wrap">
                        <Building2 size={13} className="text-muted-foreground" />
                        <p className="flex-1 min-w-0 truncate">{s.unit_name}</p>
                        <TypeBadge type={s.unit_type} />
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === "users" && (
            <div className="space-y-4">
              <p className="text-xs font-medium text-muted-foreground">
                Assigned Users ({assignedUsers.length})
              </p>
              {assignedUsers.length === 0 ? (
                <p className="text-center py-8 text-sm text-muted-foreground">No users assigned to this unit</p>
              ) : (
                <div className="space-y-2">
                  {assignedUsers.map(u => (
                    <div key={u.id} className="flex items-center gap-3 p-3 rounded-lg bg-muted/40 text-sm">
                      <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center text-primary font-semibold text-xs flex-shrink-0">
                        {(u.display_name ?? u.name).charAt(0).toUpperCase()}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="font-medium truncate">{u.display_name ?? u.name}</p>
                        <p className="text-xs text-muted-foreground truncate">{u.email}</p>
                      </div>
                      <StatusBadge status={u.account_status ?? "inactive"} />
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === "history" && (
            <div className="space-y-3">
              <p className="text-xs font-medium text-muted-foreground">Audit History</p>
              {historyLoading ? (
                <div role="status" className="text-center py-8 text-sm text-muted-foreground">Loading verified SQL audit history…</div>
              ) : historyError ? (
                <div role="alert" className="space-y-2 py-5 text-sm">
                  <p className="text-destructive">{historyError}</p>
                  <button type="button" className="text-primary underline underline-offset-2"
                    onClick={() => setHistoryRetry(n => n + 1)}>Retry audit history</button>
                </div>
              ) : unitAudit.length === 0 ? (
                <div className="text-center py-8 text-sm text-muted-foreground">No SQL audit events for this unit</div>
              ) : (
                <div className="space-y-2">
                  {unitAudit.map(a => (
                    <div key={a.id} className="p-3 rounded-lg border border-border text-sm">
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span className="font-medium text-foreground capitalize">{a.action.replace(/_/g, " ")}</span>
                        <span className="text-xs text-muted-foreground tabular-nums">{a.timestamp.slice(0, 10)}</span>
                      </div>
                      <p className="text-xs text-muted-foreground">{a.details}</p>
                      {a.actor && <p className="text-xs text-muted-foreground mt-1">by {a.actor}</p>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <FooterActions
          unit={unit}
          isActive={isActive}
          onEdit={onEdit}
          onAddChild={onAddChild}
          onAssignUser={onAssignUser}
          onManageHead={onManageHead}
          onMove={onMove}
          onActivate={onActivate}
          onDeactivate={onDeactivate}
          onClose={onClose}
        />
      </div>
    </div>,
    document.body,
  );
}
