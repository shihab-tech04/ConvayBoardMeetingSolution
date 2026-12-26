import React, { useState } from "react";
import {
  X, Users, Building2, User, Network,
  AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, ShieldCheck,
} from "lucide-react";
import type { BmsUser } from "../../data/bmsUsers";
import type { OrgUnit } from "../../data/boardMeetingData";
import type { MembershipRole } from "../../data/governanceMemberships";
import { buildPathLabel } from "../../utils/orgHierarchy";
import { type LeaderParticipantRole } from "../../pages/return-register/leadershipRoster";
import {
  ATTENDANCE_REQUIREMENT_VALUES,
  attendanceRequirementPatch,
  readAttendanceRequirement,
  type AttendanceRequirement,
} from "../../pages/return-register/attendanceRequirement";
import { Button } from "../buttons/Button";
import { IconButton } from "../buttons/IconButton";

// ── Constants ────────────────────────────────────────────────────────────────

export const MEETING_ROLES = [
  "Chairperson", "Meeting Secretary", "Member",
  "Presenter", "Invitee", "Observer", "Organizer",
] as const;
export type MeetingRole = (typeof MEETING_ROLES)[number];

export type MemberCategory = "quorum" | "general";

export type SourceTab = "quorum_members" | "general_members" | "division" | "department" | "individual";

export const SOURCE_TABS: { id: SourceTab; label: string; icon: React.ElementType }[] = [
  { id: "quorum_members",  label: "Quorum Members",  icon: ShieldCheck },
  { id: "general_members", label: "General Members", icon: Users },
  { id: "division",        label: "Division",        icon: Building2 },
  { id: "department",      label: "Department",      icon: Network },
  { id: "individual",      label: "Individual",      icon: User },
];

// ── Draft type ───────────────────────────────────────────────────────────────

export interface DraftParticipantLink {
  id: string;
  user_id: string;
  user_name: string;
  user_designation: string;
  org_path: string;
  member_category: MemberCategory;
  participant_type: MeetingRole;
  is_required: boolean;
  attendance_requirement?: AttendanceRequirement;
  voting_eligible: boolean;
  quorum_eligible: boolean;
  allow_proxy?: boolean;
  selection_sources: Array<{
    type: string;
    source_id: string;
    source_label: string;
  }>;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

export function isActive(u: BmsUser): boolean {
  const s = (u.account_status ?? u.status ?? "active").toLowerCase();
  return s === "active" || s === "activated";
}

export function userOrgPath(u: BmsUser, orgUnits: OrgUnit[]): string {
  const unitId = u.primary_org_unit_id ?? u.branch_id ?? u.department_id ?? "";
  if (!unitId) return u.circle ?? "";
  return buildPathLabel(unitId, orgUnits) || u.circle || "";
}

export function resolveUserById(id: string, users: BmsUser[]): BmsUser | undefined {
  if (!id) return undefined;
  return users.find(u => u.id === id);
}

export function roleForField(field: string): MeetingRole {
  if (field === "chairperson") return "Chairperson";
  if (field === "secretary")   return "Meeting Secretary";
  return "Organizer";
}

export function membershipRoleToMeetingRole(role: MembershipRole): MeetingRole {
  if (role === "chair")       return "Chairperson";
  if (role === "secretary")   return "Meeting Secretary";
  if (role === "observer")    return "Observer";
  return "Member";
}

export function buildDraft(
  user: BmsUser,
  role: MeetingRole,
  category: MemberCategory,
  isRequired: boolean,
  voting: boolean,
  quorum: boolean,
  source: { type: string; source_id: string; source_label: string },
  orgUnits: OrgUnit[],
): DraftParticipantLink {
  return {
    id: `draft-${user.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    user_id: user.id,
    user_name: user.name,
    user_designation: user.designation ?? user.position ?? "",
    org_path: userOrgPath(user, orgUnits),
    member_category: category,
    participant_type: role,
    ...attendanceRequirementPatch(isRequired ? "Mandatory" : "Optional"),
    voting_eligible: voting,
    quorum_eligible: quorum,
    selection_sources: [source],
  };
}

export function sourceSummary(sources: DraftParticipantLink["selection_sources"]): string {
  if (sources.length === 0) return "Individually added";
  if (sources.length === 1) return `Via ${sources[0].source_label}`;
  return `Via ${sources.map(s => s.source_label).join(" and ")}`;
}

// ── Summary banner ───────────────────────────────────────────────────────────

interface SummaryProps { links: DraftParticipantLink[] }
export function Summary({ links }: SummaryProps) {
  const quorumMembers  = links.filter(l => l.member_category === "quorum");
  const generalMembers = links.filter(l => l.member_category === "general");
  const hasChair = links.some(l => l.participant_type === "Chairperson");
  const hasSec   = links.some(l => l.participant_type === "Meeting Secretary");

  const warnings: string[] = [];
  if (!hasChair)              warnings.push("No Chairperson assigned");
  if (!hasSec)                warnings.push("No Meeting Secretary assigned");
  if (quorumMembers.length === 0) warnings.push("No quorum-eligible members");

  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden mb-3">
      <div className="flex flex-wrap sm:flex-nowrap items-stretch sm:divide-x divide-[var(--border)]">
        {/* Total count */}
        <div className="flex flex-col items-center justify-center px-4 sm:px-5 py-3 flex-1 sm:flex-none min-w-[72px]">
          <span className="text-xl font-bold text-[var(--foreground)] leading-none">{links.length}</span>
          <span className="text-xs font-medium text-[var(--muted-foreground)] mt-1">Total</span>
        </div>
        {/* Quorum count */}
        <div className="flex flex-col items-center justify-center px-4 sm:px-5 py-3 flex-1 sm:flex-none min-w-[72px]">
          <span className="text-xl font-bold text-[var(--primary)] leading-none">{quorumMembers.length}</span>
          <span className="text-xs font-medium text-[var(--muted-foreground)] mt-1">Quorum</span>
        </div>
        {/* General count */}
        <div className="flex flex-col items-center justify-center px-4 sm:px-5 py-3 flex-1 sm:flex-none min-w-[72px]">
          <span className="text-xl font-bold text-[var(--foreground)] leading-none">{generalMembers.length}</span>
          <span className="text-xs font-medium text-[var(--muted-foreground)] mt-1">General</span>
        </div>
        {/* Status / warnings */}
        <div className="flex flex-col justify-center px-4 py-3 w-full sm:w-auto sm:flex-1 border-t sm:border-t-0 border-[var(--border)]">
          {warnings.length > 0 ? (
            <div className="flex flex-col gap-1">
              {warnings.map(w => (
                <div key={w} className="flex items-center gap-1.5 text-xs text-amber-600 dark:text-amber-400">
                  <AlertTriangle size={12} strokeWidth={2} aria-hidden="true" />
                  {w}
                </div>
              ))}
            </div>
          ) : links.length > 0 ? (
            <div className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 size={12} strokeWidth={2} aria-hidden="true" />
              All required roles filled
            </div>
          ) : (
            <span className="text-xs text-[var(--muted-foreground)]">No participants added</span>
          )}
        </div>
      </div>
    </div>
  );
}

// ── User row in source panel ─────────────────────────────────────────────────

interface AvailableUserRowProps {
  user: BmsUser;
  orgUnits: OrgUnit[];
  checked: boolean;
  onToggle: (user: BmsUser) => void;
  badge?: string;
  disabled?: boolean;
}
export function AvailableUserRow({ user, orgUnits, checked, onToggle, badge, disabled }: AvailableUserRowProps) {
  const path = userOrgPath(user, orgUnits);
  const initial = user.name.charAt(0).toUpperCase();
  return (
    <label
      className={`flex items-center gap-3 px-3 py-2.5 rounded-lg cursor-pointer transition-colors
        ${checked ? "bg-[var(--primary)]/8" : "hover:bg-[var(--surface-raised)]"}
        ${disabled ? "opacity-50 cursor-not-allowed" : ""}`}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={() => !disabled && onToggle(user)}
        className="shrink-0 accent-[var(--primary)]"
      />
      <div className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold shrink-0
        ${checked ? "bg-[var(--primary)] text-white" : "bg-[var(--primary)]/10 text-[var(--primary)]"}`}>
        {initial}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-semibold text-[var(--foreground)] truncate">{user.name}</span>
          {badge && (
            <span className="text-xs text-[var(--muted-foreground)] font-medium shrink-0">
              {badge}
            </span>
          )}
        </div>
        <div className="text-xs text-[var(--muted-foreground)] leading-tight mt-0.5">
          {[user.designation ?? user.position, path].filter(Boolean).join(" · ")}
        </div>
      </div>
    </label>
  );
}

// ── Selected participant card ─────────────────────────────────────────────────

interface SelectedCardProps {
  link: DraftParticipantLink;
  onChange: (updated: DraftParticipantLink) => void;
  onRemove: (id: string) => void;
  onRemoveSource: (id: string, type: string, sourceId: string) => void;
  leaderRoles?: readonly LeaderParticipantRole[];
  disabled?: boolean;
}
export function SelectedCard({ link, onChange, onRemove, onRemoveSource, leaderRoles, disabled = false }: SelectedCardProps) {
  const [open, setOpen] = useState(false);
  const initial = link.user_name.charAt(0).toUpperCase();
  const protectedLeader = Boolean(leaderRoles?.length);

  return (
    <div className="border border-[var(--border)] rounded-xl overflow-hidden bg-[var(--surface)] transition-shadow hover:shadow-sm">
      <div className="flex items-center gap-3 px-3 py-2.5">
        {/* Avatar */}
        <div className={`w-9 h-9 rounded-full flex items-center justify-center text-sm font-bold shrink-0
          ${link.member_category === "quorum" ? "bg-[var(--primary)] text-white" : "bg-[var(--primary)]/10 text-[var(--primary)]"}`}>
          {initial}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-semibold text-[var(--foreground)]">{link.user_name}</span>
            <span className="text-xs font-medium text-[var(--muted-foreground)]">
              {link.member_category === "quorum" ? "Quorum" : "General"} · {link.participant_type}
            </span>
            {link.is_required && (
              <span className="text-xs font-semibold text-[var(--color-error)]">
                Required
              </span>
            )}
          </div>
          <div className="text-xs text-[var(--muted-foreground)] leading-tight mt-0.5">
            {[link.user_designation, link.org_path].filter(Boolean).join(" · ")}
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <IconButton
            icon={open ? ChevronUp : ChevronDown}
            size="xs"
            variant="ghost"
            label="Expand participant options"
            onClick={() => setOpen(v => !v)}
          />
          {(link.is_required || protectedLeader) ? (
            <span
              className="text-xs font-medium text-amber-700 dark:text-amber-400 cursor-help"
              title="Required leadership role — return to Meeting Details to replace"
            >
              Protected
            </span>
          ) : (
            <IconButton
              icon={X}
              size="xs"
              variant="ghost"
              disabled={disabled}
              label={`Remove ${link.user_name}`}
              onClick={() => !disabled && onRemove(link.id)}
            />
          )}
        </div>
      </div>

      {open && (
        <div className="px-3 py-2.5 border-t border-[var(--border)] bg-[var(--surface-raised)] space-y-2">
          <div className="flex items-center gap-2">
            <span className="text-xs text-[var(--muted-foreground)] w-20 shrink-0">Role</span>
            <select
              value={link.participant_type}
              disabled={disabled}
              onChange={e => !disabled && onChange({ ...link, participant_type: e.target.value as MeetingRole })}
              className="studio-select studio-select--compact flex-1"
            >
              {(leaderRoles?.length ? leaderRoles : MEETING_ROLES).map(r => <option key={r} value={r}>{r}</option>)}
            </select>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-[var(--muted-foreground)] w-20 shrink-0">Category</span>
            <select
              value={link.member_category}
              disabled={disabled}
              onChange={e => !disabled && onChange({ ...link, member_category: e.target.value as MemberCategory })}
              className="studio-select studio-select--compact flex-1"
            >
              <option value="quorum">Quorum</option>
              <option value="general">General</option>
            </select>
          </div>
          <div className="flex items-center gap-2">
            <label className="text-xs text-[var(--muted-foreground)] w-20 shrink-0" htmlFor={`attendance-${link.id}`}>Attendance</label>
            <select id={`attendance-${link.id}`} aria-label={`Attendance requirement for ${link.user_name}`}
              value={readAttendanceRequirement(link) ?? ""} disabled={disabled || protectedLeader}
              onChange={e => !disabled && onChange({ ...link, ...attendanceRequirementPatch(e.target.value as AttendanceRequirement) })}
              className="studio-select studio-select--compact flex-1">
              {readAttendanceRequirement(link) === null && <option value="" disabled>Choose attendance requirement</option>}
              {ATTENDANCE_REQUIREMENT_VALUES.map(value => <option key={value} value={value}>{value}</option>)}
            </select>
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {(["is_required", "voting_eligible", "quorum_eligible"] as const).map(flag => (
              <label key={flag} className={`flex items-center gap-1.5 ${disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}>
                <input
                  type="checkbox"
                  checked={!!link[flag] || (flag === "is_required" && protectedLeader)}
                  disabled={disabled || (flag === "is_required" ? protectedLeader : link.participant_type === "Observer" || (flag === "quorum_eligible" && link.member_category === "general"))}
                  onChange={e => !disabled && onChange(flag === "is_required"
                    ? { ...link, ...attendanceRequirementPatch(e.target.checked ? "Mandatory" : "Optional") }
                    : { ...link, [flag]: e.target.checked })}
                />
                <span className="text-xs text-[var(--muted-foreground)]">
                  {flag === "is_required" ? "Required" : flag === "voting_eligible" ? "Voting" : "Quorum"}
                </span>
              </label>
            ))}
          </div>
          <div className="text-xs text-[var(--muted-foreground)]">
            {sourceSummary(link.selection_sources)}
            <div className="flex flex-wrap gap-1.5 mt-1">
              {link.selection_sources.map(source => <Button key={JSON.stringify([source.type,source.source_id])} variant="secondary" size="xs"
                disabled={disabled || ((protectedLeader || link.is_required) && (link.selection_sources.length === 1 || source.source_label === "Meeting Leadership"))}
                aria-label={"Remove " + source.source_label + " source for " + link.user_name}
                onClick={() => !disabled && onRemoveSource(link.id,source.type,source.source_id)}>{source.source_label} ×</Button>)}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Expandable org unit block ────────────────────────────────────────────────

interface OrgUnitBlockProps {
  unit: OrgUnit;
  users: BmsUser[];
  orgUnits: OrgUnit[];
  isSourceSelected: (userId: string, unitId: string) => boolean;
  isSourcePending: (userId: string, unitId: string) => boolean;
  /** onToggle now receives the user AND the unit context (id + name) */
  onToggle: (u: BmsUser, unitId: string, unitName: string) => void;
  parentLabel?: string;
}
export function OrgUnitBlock({ unit, users, orgUnits, isSourceSelected, isSourcePending, onToggle, parentLabel }: OrgUnitBlockProps) {
  const [expanded, setExpanded] = useState(false);
  const activeUsers = users.filter(isActive);
  const uid = unit.id ?? unit.unit_id ?? "";

  return (
    <div className="border border-[var(--border)] rounded-lg mb-1.5 overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded(v => !v)}
        className="w-full flex items-center justify-between px-3 py-2.5 text-left hover:bg-[var(--surface-raised)] transition-colors bg-[var(--surface)]"
      >
        <div className="flex items-center gap-2">
          <span className="w-6 h-6 rounded-md bg-[var(--primary)]/10 text-[var(--primary)] flex items-center justify-center text-[10px] font-bold shrink-0">
            {unit.unit_name.charAt(0)}
          </span>
          <span className="text-xs font-semibold text-[var(--foreground)]">{unit.unit_name}</span>
          {parentLabel && (
            <span className="text-[10px] text-[var(--muted-foreground)]">· {parentLabel}</span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-xs text-[var(--muted-foreground)] font-medium">{activeUsers.length}</span>
          {expanded ? <ChevronUp size={13} strokeWidth={2} /> : <ChevronDown size={13} strokeWidth={2} />}
        </div>
      </button>
      {expanded && (
        <div className="border-t border-[var(--border)] max-h-36 overflow-y-auto">
          {activeUsers.length === 0 ? (
            <p className="text-xs text-[var(--muted-foreground)] text-center py-3">No active users</p>
          ) : (
            activeUsers.map(u => (
              <AvailableUserRow
                key={u.id}
                user={u}
                orgUnits={orgUnits}
                checked={isSourceSelected(u.id,uid) || isSourcePending(u.id,uid)}
                onToggle={(user) => onToggle(user, uid, unit.unit_name)}
                disabled={isSourceSelected(u.id,uid)}
              />
            ))
          )}
        </div>
      )}
    </div>
  );
}
