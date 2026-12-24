import React, { useMemo, useState } from "react";
import {
  Building2, ChevronRight, ChevronDown, Plus, Pencil,
  Users, MoreHorizontal, UserCheck, GitBranch, Crown, ArrowRight, XCircle,
} from "lucide-react";
import type { OrgUnit } from "../../../data/boardMeetingData";
import type { BmsUser } from "../../../data/bmsUsers";
import { findChildren, recalculateMemberCount } from "../../../utils/orgHierarchy";
import { StatusBadge, TypeBadge } from "./orgBadges";

export interface OrgTreeNodeProps {
  unit: OrgUnit;
  allUnits: OrgUnit[];
  users: BmsUser[];
  depth: number;
  expanded: Set<string>;
  onToggle: (id: string) => void;
  onSelect: (unit: OrgUnit) => void;
  onAddChild: (parentId: string) => void;
  onEdit: (unit: OrgUnit) => void;
  onActivate: (unit: OrgUnit) => void;
  onDeactivate: (unit: OrgUnit) => void;
  onAssignUser?: (unit: OrgUnit) => void;
  onManageHead?: (unit: OrgUnit) => void;
  onMove?: (unit: OrgUnit) => void;
}

export function OrgTreeNode({
  unit, allUnits, users, depth, expanded,
  onToggle, onSelect, onAddChild, onEdit, onActivate, onDeactivate,
  onAssignUser, onManageHead, onMove,
}: OrgTreeNodeProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const children = useMemo(() => findChildren(unit.id, allUnits), [unit.id, allUnits]);
  const memberCount = useMemo(() => recalculateMemberCount(unit.id, users), [unit.id, users]);
  const isExpanded = expanded.has(unit.id);
  const hasChildren = children.length > 0;
  const headUser = users.find(u => u.id === unit.head_user_id);
  const isActive = unit.status === "Active";

  return (
    <>
      <div
        className="group flex items-center gap-2 py-2 px-3 hover:bg-muted/50 rounded-lg transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-primary"
        style={{ paddingLeft: `${12 + Math.min(depth, 6) * 20}px` }}
        onClick={() => onSelect(unit)}
        onKeyDown={e => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelect(unit);
          } else if (e.key === "ArrowRight" && hasChildren && !isExpanded) {
            e.preventDefault();
            onToggle(unit.id);
          } else if (e.key === "ArrowLeft" && hasChildren && isExpanded) {
            e.preventDefault();
            onToggle(unit.id);
          }
        }}
        role="treeitem"
        tabIndex={0}
        aria-expanded={hasChildren ? isExpanded : undefined}
      >
        <button
          type="button"
          onClick={e => { e.stopPropagation(); if (hasChildren) onToggle(unit.id); }}
          className={`flex-shrink-0 w-5 h-5 flex items-center justify-center rounded text-muted-foreground hover:text-foreground transition-colors ${!hasChildren ? "opacity-0 pointer-events-none" : ""}`}
          aria-label={isExpanded ? "Collapse" : "Expand"}
        >
          {isExpanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
        </button>

        <Building2 size={15} className="flex-shrink-0 text-muted-foreground" />

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-medium text-foreground truncate">{unit.unit_name}</span>
            {unit.code && (
              <span className="text-xs text-muted-foreground font-mono bg-muted px-1.5 py-0.5 rounded">{unit.code}</span>
            )}
          </div>
        </div>

        <div className="hidden md:flex items-center gap-2 flex-shrink-0">
          <TypeBadge type={unit.unit_type} />
          <StatusBadge status={unit.status} />
        </div>

        <div className="hidden lg:flex items-center gap-1 text-xs text-muted-foreground flex-shrink-0 w-36">
          <UserCheck size={12} className="flex-shrink-0" />
          <span className="truncate">
            {headUser ? (headUser.display_name ?? headUser.name) : (unit.head || "—")}
          </span>
        </div>

        <div className="hidden sm:flex items-center gap-3 text-xs text-muted-foreground flex-shrink-0">
          <span className="flex items-center gap-1" title="Child units">
            <GitBranch size={12} /> {children.length}
          </span>
          <span className="flex items-center gap-1" title="Assigned users">
            <Users size={12} /> {memberCount}
          </span>
        </div>

        <div
          className="flex items-center gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100 transition-opacity flex-shrink-0"
          onClick={e => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => onAddChild(unit.id)}
            className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground"
            title="Add child unit"
            aria-label={`Add child unit to ${unit.unit_name}`}
          >
            <Plus size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => onEdit(unit)}
            className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground"
            title="Edit unit"
            aria-label={`Edit ${unit.unit_name}`}
          >
            <Pencil size={13} aria-hidden="true" />
          </button>
          <div className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen(v => !v)}
              className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground"
              title="More actions"
              aria-label={`More actions for ${unit.unit_name}`}
              aria-expanded={menuOpen}
              aria-haspopup="menu"
            >
              <MoreHorizontal size={13} aria-hidden="true" />
            </button>
            {menuOpen && (
              <div
                role="menu"
                aria-label={`Actions for ${unit.unit_name}`}
                className="absolute right-0 top-full mt-1 z-30 bg-background border border-border rounded-lg shadow-lg py-1 w-52"
                onMouseLeave={() => setMenuOpen(false)}
                onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); setMenuOpen(false); } }}
              >
                <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onSelect(unit); }} className="w-full text-left px-3 py-2 text-sm hover:bg-muted text-foreground">View Details</button>
                {onAssignUser && <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onAssignUser(unit); }} className="w-full text-left px-3 py-2 text-sm hover:bg-muted text-foreground flex items-center gap-2"><UserCheck size={13} aria-hidden="true" /> Assign User</button>}
                {onManageHead && <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onManageHead(unit); }} className="w-full text-left px-3 py-2 text-sm hover:bg-muted text-foreground flex items-center gap-2"><Crown size={13} aria-hidden="true" /> Manage Head</button>}
                {onMove && <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onMove(unit); }} className="w-full text-left px-3 py-2 text-sm hover:bg-muted text-foreground flex items-center gap-2"><ArrowRight size={13} aria-hidden="true" /> Move Unit</button>}
                <div className="my-1 border-t border-border" role="separator" />
                {isActive
                  ? <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onDeactivate(unit); }} className="w-full text-left px-3 py-2 text-sm hover:bg-muted text-amber-600 flex items-center gap-2"><XCircle size={13} aria-hidden="true" /> Deactivate</button>
                  : <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onActivate(unit); }} className="w-full text-left px-3 py-2 text-sm hover:bg-muted text-emerald-600">Activate</button>
                }
              </div>
            )}
          </div>
        </div>
      </div>

      {isExpanded && children.map(child => (
        <OrgTreeNode
          key={child.id}
          unit={child}
          allUnits={allUnits}
          users={users}
          depth={depth + 1}
          expanded={expanded}
          onToggle={onToggle}
          onSelect={onSelect}
          onAddChild={onAddChild}
          onEdit={onEdit}
          onActivate={onActivate}
          onDeactivate={onDeactivate}
          onAssignUser={onAssignUser}
          onManageHead={onManageHead}
          onMove={onMove}
        />
      ))}
    </>
  );
}
