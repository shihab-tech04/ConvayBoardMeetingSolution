import React, { useMemo, useState, useCallback } from "react";
import {
  Info,
  ShieldCheck,
  Users,
  CheckCircle2,
  AlertTriangle,
  Lock,
  Vote,
  Scale,
  Search,
  UserCheck,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import type { BmsUser } from "../../data/bmsUsers";
import type { OrgUnit, GovernanceBody } from "../../data/boardMeetingData";
import type { GovernanceMembership } from "../../data/governanceMemberships";
import type { EntryFormValue } from "./EntryForm";
import type { DraftParticipantLink, MemberCategory } from "./ParticipantSelectorStep";
import {
  ATTENDANCE_REQUIREMENT_VALUES,
  attendanceRequirementPatch,
  readAttendanceRequirement,
  type AttendanceRequirement,
} from "../../pages/return-register/attendanceRequirement";
import { resolveMeetingLeadership } from "../../pages/return-register/meetingLeadership";
import { leadershipRosterRoles } from "../../pages/return-register/leadershipRoster";

const MEETING_ROLES = [
  "Chairperson",
  "Meeting Secretary",
  "Member",
  "Presenter",
  "Invitee",
  "Observer",
  "Organizer",
] as const;

export interface ParticipantRolesPanelProps {
  values: Record<string, EntryFormValue>;
  onValuesChange: (patch: Record<string, EntryFormValue>) => void;
  bmsUsers: BmsUser[];
  orgUnits?: OrgUnit[];
  governanceBodies?: GovernanceBody[];
  governanceMemberships?: GovernanceMembership[];
  disabled?: boolean;
}

export function ParticipantRolesPanel({
  values,
  onValuesChange,
  bmsUsers,
  orgUnits = [],
  governanceBodies = [],
  governanceMemberships = [],
  disabled = false,
}: ParticipantRolesPanelProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<string>("all");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Parse draft participants from values
  const participants = useMemo<DraftParticipantLink[]>(() => {
    try {
      const parsed = JSON.parse(String(values.participant_links_json ?? "[]"));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }, [values.participant_links_json]);

  // Meeting leadership from Details step
  const leadership = useMemo(
    () => resolveMeetingLeadership(values, bmsUsers),
    [values, bmsUsers],
  );

  const assignedRoles = useMemo(() => leadershipRosterRoles(leadership), [leadership]);
  const protectedRolesFor = (link: DraftParticipantLink) => assignedRoles.get(link.user_id) ??
    (["Chairperson", "Meeting Secretary", "Organizer"].includes(link.participant_type) ? [link.participant_type] : []);

  // Proxy settings from values (legacy serialized false is not truthy).
  const allowProxy = values.allow_proxy_attendance === true || values.allow_proxy_attendance === "true";
  const proxyCutoffHours = values.proxy_cutoff_hours !== undefined && values.proxy_cutoff_hours !== ""
    ? String(values.proxy_cutoff_hours)
    : "24";

  const handleUpdateParticipants = useCallback(
    (updated: DraftParticipantLink[]) => {
      if (disabled) return;
      onValuesChange({
        participant_links_json: JSON.stringify(updated),
      });
    },
    [onValuesChange, disabled],
  );

  const handleToggleAllowProxy = (checked: boolean) => {
    if (disabled) return;
    onValuesChange({
      allow_proxy_attendance: checked,
      ...(checked && values.proxy_cutoff_hours === undefined
        ? { proxy_cutoff_hours: 24 }
        : {}),
    });
  };

  const handleProxyCutoffChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (disabled) return;
    const val = e.target.value.trim();
    if (val === "") {
      onValuesChange({ proxy_cutoff_hours: "" });
      return;
    }
    const parsed = Number(val);
    if (!/^\d+$/.test(val) || !Number.isInteger(parsed) || parsed < 0 || parsed > 168) return;
    onValuesChange({ proxy_cutoff_hours: parsed });
  };

  const handleParticipantChange = (
    id: string,
    patch: Partial<DraftParticipantLink>,
  ) => {
    const next = participants.map((p) => {
      if (p.id !== id) return p;
      const roles = protectedRolesFor(p);
      if (patch.participant_type && (roles.length ? !roles.some(role => role === patch.participant_type) : ["Chairperson", "Meeting Secretary", "Organizer"].includes(patch.participant_type))) return p;
      if (roles.length && (patch.is_required === false || (patch.attendance_requirement && patch.attendance_requirement !== "Mandatory"))) return p;
      if (roles.some(role => role === "Chairperson" || role === "Meeting Secretary") && patch.quorum_eligible === false) return p;
      const updated = { ...p, ...patch };
      // Keep is_required in sync with attendance_requirement if updated
      if (patch.attendance_requirement) {
        Object.assign(
          updated,
          attendanceRequirementPatch(patch.attendance_requirement),
        );
      } else if (patch.is_required !== undefined) {
        Object.assign(
          updated,
          attendanceRequirementPatch(patch.is_required ? "Mandatory" : "Optional"),
        );
      }
      return updated;
    });
    if (next.some((p, index) => p !== participants[index])) handleUpdateParticipants(next);
  };

  // Metrics
  const totalCount = participants.length;
  const quorumCount = participants.filter((p) => p.quorum_eligible).length;
  const votingCount = participants.filter((p) => p.voting_eligible).length;
  const requiredCount = participants.filter((p) => p.is_required).length;
  const proxyAllowedCount = participants.filter((p) => p.allow_proxy ?? p.voting_eligible).length;

  const filteredParticipants = useMemo(() => {
    return participants.filter((p) => {
      if (roleFilter !== "all" && p.participant_type !== roleFilter) {
        return false;
      }
      if (searchQuery.trim()) {
        const query = searchQuery.toLowerCase();
        const nameMatch = p.user_name.toLowerCase().includes(query);
        const roleMatch = p.participant_type.toLowerCase().includes(query);
        const orgMatch = (p.org_path ?? "").toLowerCase().includes(query);
        return nameMatch || roleMatch || orgMatch;
      }
      return true;
    });
  }, [participants, roleFilter, searchQuery]);

  // Bulk actions
  const handleBulkSetVotingForQuorum = () => {
    const next = participants.map((p) => {
      if (p.member_category === "quorum" || p.quorum_eligible) {
        return { ...p, voting_eligible: true };
      }
      return p;
    });
    handleUpdateParticipants(next);
  };

  const handleBulkSetMandatoryForLeaders = () => {
    const next = participants.map((p) => {
      const roles = protectedRolesFor(p);
      if (roles.length > 0) {
        // Organizer identity alone does not confer voting or quorum eligibility.
        const chairOrSecretary = roles.some(role => role === "Chairperson" || role === "Meeting Secretary");
        return {
          ...p,
          ...attendanceRequirementPatch("Mandatory"),
          ...(chairOrSecretary ? { quorum_eligible: true, voting_eligible: true } : {}),
        };
      }
      return p;
    });
    handleUpdateParticipants(next);
  };

  const handleBulkAllowProxyForVoting = () => {
    const next = participants.map((p) => ({
      ...p,
      allow_proxy: Boolean(p.voting_eligible),
    }));
    handleUpdateParticipants(next);
  };

  const handleBulkDisableProxy = () => {
    const next = participants.map((p) => ({
      ...p,
      allow_proxy: false,
    }));
    handleUpdateParticipants(next);
  };

  return (
    <div className="space-y-4">
      {/* Step Status Banner for Template Planning Metadata */}
      <div
        role="status"
        className="flex items-start gap-2.5 p-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-xs text-[var(--muted-foreground)]"
      >
        <Info
          size={16}
          className="text-[var(--primary)] shrink-0 mt-0.5"
          aria-hidden="true"
        />
        <div className="space-y-0.5">
          <p className="font-semibold text-[var(--foreground)]">
            Participant Roles & Proxy Configuration
          </p>
          <p>
            Configure authoritative attendance roles, quorum and voting eligibility,
            and proxy appointment policies. Changes are saved as template planning
            metadata with the meeting record.
          </p>
        </div>
      </div>

      {/* Proxy Policy Card */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Scale size={16} className="text-[var(--primary)]" aria-hidden="true" />
            <div>
              <h4 className="text-xs font-bold text-[var(--foreground)] uppercase tracking-wider">
                Proxy Policy & Governance Rules
              </h4>
              <p className="text-[11px] text-[var(--muted-foreground)]">
                Allow eligible members to designate an authorized proxy attendee.
              </p>
            </div>
          </div>
          <label className="relative inline-flex items-center cursor-pointer">
            <input
              type="checkbox"
              id="allow-proxy-toggle"
              aria-label="Allow Proxy Nominations"
              checked={allowProxy}
              disabled={disabled}
              onChange={(e) => handleToggleAllowProxy(e.target.checked)}
              className="sr-only peer"
            />
            <div className="w-10 h-5 bg-gray-200 peer-focus:outline-none rounded-full peer dark:bg-gray-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-[var(--primary)]" />
            <span className="ml-2 text-xs font-medium text-[var(--foreground)]">
              {allowProxy ? "Enabled" : "Disabled"}
            </span>
          </label>
        </div>

        {allowProxy && (
          <div className="mt-3 pt-3 border-t border-[var(--border)] grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="proxy-lead-hours-input"
                className="block text-xs font-semibold text-[var(--foreground)] mb-1"
              >
                Proxy Notice Lead (Hours)
              </label>
              <input
                id="proxy-lead-hours-input"
                type="number"
                min="0"
                max="168"
                step="1"
                disabled={disabled}
                value={proxyCutoffHours}
                onChange={handleProxyCutoffChange}
                placeholder="e.g. 24"
                className="w-full text-xs px-3 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] focus:ring-1 focus:ring-[var(--primary)] focus:outline-none"
              />
              <p className="text-[10px] text-[var(--muted-foreground)] mt-1">
                Deadlines prior to scheduled meeting time to register a proxy (0–168 hrs).
              </p>
            </div>
            <div className="rounded-lg bg-[var(--background)] border border-[var(--border)] p-2.5 text-[11px] text-[var(--muted-foreground)] flex flex-col justify-center">
              <span className="font-semibold text-[var(--foreground)] flex items-center gap-1 mb-0.5">
                <CheckCircle2 size={13} className="text-emerald-500" aria-hidden="true" />
                Proxy Delegation Authority
              </span>
              Voting members may nominate a verified attendee. Nominees inherit
              voting rights during active resolution ballots.
            </div>
          </div>
        )}
      </div>

      {/* Roster & Role Matrix Card */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
        {/* Metric Summary Bar */}
        <div className="grid grid-cols-2 sm:grid-cols-5 divide-x divide-[var(--border)] border-b border-[var(--border)] bg-[var(--surface-raised)]">
          <div className="px-3 py-2 text-center">
            <span className="text-base font-bold text-[var(--foreground)] leading-tight block">
              {totalCount}
            </span>
            <span className="text-[10px] uppercase font-semibold text-[var(--muted-foreground)]">
              Total Roster
            </span>
          </div>
          <div className="px-3 py-2 text-center">
            <span className="text-base font-bold text-[var(--primary)] leading-tight block">
              {quorumCount}
            </span>
            <span className="text-[10px] uppercase font-semibold text-[var(--muted-foreground)]">
              Quorum Eligible
            </span>
          </div>
          <div className="px-3 py-2 text-center">
            <span className="text-base font-bold text-emerald-600 dark:text-emerald-400 leading-tight block">
              {votingCount}
            </span>
            <span className="text-[10px] uppercase font-semibold text-[var(--muted-foreground)]">
              Voting Rights
            </span>
          </div>
          <div className="px-3 py-2 text-center">
            <span className="text-base font-bold text-amber-600 dark:text-amber-400 leading-tight block">
              {requiredCount}
            </span>
            <span className="text-[10px] uppercase font-semibold text-[var(--muted-foreground)]">
              Mandatory
            </span>
          </div>
          <div className="px-3 py-2 text-center col-span-2 sm:col-span-1">
            <span className="text-base font-bold text-purple-600 dark:text-purple-400 leading-tight block">
              {allowProxy ? proxyAllowedCount : 0}
            </span>
            <span className="text-[10px] uppercase font-semibold text-[var(--muted-foreground)]">
              Proxy Eligible
            </span>
          </div>
        </div>

        {/* Filters and Controls */}
        <div className="p-3 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2 bg-[var(--background)]">
          <div className="flex items-center gap-2 flex-1 min-w-[200px]">
            <div className="relative flex-1">
              <Search
                size={13}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--muted-foreground)]"
                aria-hidden="true"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search participant name, role, department..."
                aria-label="Filter participant roster"
                className="w-full text-xs pl-8 pr-3 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--foreground)] focus:ring-1 focus:ring-[var(--primary)] focus:outline-none"
              />
            </div>
            <select
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
              aria-label="Filter by participant role"
              className="text-xs px-2.5 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--foreground)] focus:outline-none"
            >
              <option value="all">All Roles</option>
              {MEETING_ROLES.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={disabled || totalCount === 0}
              onClick={handleBulkSetVotingForQuorum}
              className="text-[11px] font-medium px-2.5 py-1 rounded-md border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-raised)] text-[var(--foreground)] transition-colors disabled:opacity-50"
            >
              Enable Quorum Voting
            </button>
            <button
              type="button"
              disabled={disabled || totalCount === 0}
              onClick={handleBulkSetMandatoryForLeaders}
              className="text-[11px] font-medium px-2.5 py-1 rounded-md border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-raised)] text-[var(--foreground)] transition-colors disabled:opacity-50"
            >
              Protect Leaders
            </button>
            {allowProxy && (
              <>
                <button
                  type="button"
                  disabled={disabled || totalCount === 0}
                  onClick={handleBulkAllowProxyForVoting}
                  className="text-[11px] font-medium px-2.5 py-1 rounded-md border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-raised)] text-[var(--foreground)] transition-colors disabled:opacity-50"
                >
                  Allow Proxy for Voting
                </button>
                <button
                  type="button"
                  disabled={disabled || totalCount === 0}
                  onClick={handleBulkDisableProxy}
                  className="text-[11px] font-medium px-2.5 py-1 rounded-md border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-raised)] text-[var(--foreground)] transition-colors disabled:opacity-50"
                >
                  Disable Proxy for All
                </button>
              </>
            )}
          </div>
        </div>

        {/* Participant List / Empty State */}
        {participants.length === 0 ? (
          <div className="p-8 text-center space-y-2">
            <Users
              size={32}
              className="mx-auto text-[var(--muted-foreground)] opacity-60"
              aria-hidden="true"
            />
            <p className="text-sm font-semibold text-[var(--foreground)]">
              No Participants in Roster
            </p>
            <p className="text-xs text-[var(--muted-foreground)] max-w-md mx-auto">
              Add participants in the Participants step or select an active Board /
              Committee in Details. Once added, you can customize their voting,
              quorum, and proxy privileges here.
            </p>
          </div>
        ) : filteredParticipants.length === 0 ? (
          <div className="p-6 text-center text-xs text-[var(--muted-foreground)]">
            No participants match your search filter.
          </div>
        ) : (
          <div className="divide-y divide-[var(--border)] max-h-[460px] overflow-y-auto">
            {filteredParticipants.map((link) => {
              const leaderRoles = protectedRolesFor(link);
              const isProtectedLeader = leaderRoles.length > 0;
              const isProtectedQuorumLeader = leaderRoles.some(role => role === "Chairperson" || role === "Meeting Secretary");
              const selectableRoles = isProtectedLeader ? leaderRoles : MEETING_ROLES.filter(role => !["Chairperson", "Meeting Secretary", "Organizer"].includes(role));

              const isExpanded = expandedId === link.id;
              const initial = (link.user_name || "?").charAt(0).toUpperCase();

              return (
                <div
                  key={link.id}
                  className={`transition-colors ${
                    isExpanded ? "bg-[var(--surface-raised)]" : "hover:bg-[var(--surface)]"
                  }`}
                >
                  {/* Summary Row */}
                  <div className="p-3 flex items-center gap-3">
                    <div
                      className={`w-9 h-9 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${
                        link.member_category === "quorum"
                          ? "bg-[var(--primary)] text-white"
                          : "bg-[var(--primary)]/10 text-[var(--primary)]"
                      }`}
                    >
                      {initial}
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-bold text-[var(--foreground)] truncate">
                          {link.user_name}
                        </span>
                        {link.member_category === "quorum" ? (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300 font-semibold">
                            Quorum
                          </span>
                        ) : (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-[var(--foreground)]/8 text-[var(--foreground)] font-medium">
                            General
                          </span>
                        )}
                        <span className="text-[10px] px-2 py-0.5 rounded-full border border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] font-medium">
                          {link.participant_type}
                        </span>
                        {link.voting_eligible && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300 font-medium">
                            Voting
                          </span>
                        )}
                        {link.is_required && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400 font-semibold">
                            Mandatory
                          </span>
                        )}
                        {isProtectedLeader && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300 font-semibold flex items-center gap-1">
                            <Lock size={10} aria-hidden="true" /> Protected
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[var(--muted-foreground)] truncate mt-0.5">
                        {[link.user_designation, link.org_path].filter(Boolean).join(" · ")}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setExpandedId(isExpanded ? null : link.id)}
                        className="p-1.5 rounded-lg border border-[var(--border)] hover:bg-[var(--surface-raised)] text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors"
                        aria-label={`Configure roles for ${link.user_name}`}
                      >
                        {isExpanded ? (
                          <ChevronUp size={14} strokeWidth={2} />
                        ) : (
                          <ChevronDown size={14} strokeWidth={2} />
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Expanded Edit Form */}
                  {isExpanded && (
                    <div className="px-4 pb-4 pt-1 border-t border-[var(--border)] bg-[var(--background)] space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        {/* Role selection */}
                        <div>
                          <label
                            htmlFor={`role-select-${link.id}`}
                            className="block text-[11px] font-semibold text-[var(--foreground)] mb-1"
                          >
                            Meeting Role
                          </label>
                          <select
                            id={`role-select-${link.id}`}
                            aria-label={`Meeting Role for ${link.user_name}`}
                            disabled={disabled || (isProtectedLeader && leaderRoles.length === 1)}
                            value={link.participant_type}
                            onChange={(e) =>
                              handleParticipantChange(link.id, {
                                participant_type: e.target.value as DraftParticipantLink["participant_type"],
                              })
                            }
                            className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--foreground)] focus:outline-none"
                          >
                            {selectableRoles.map((r) => (
                              <option key={r} value={r}>
                                {r}
                              </option>
                            ))}
                          </select>
                        </div>

                        {/* Category selection */}
                        <div>
                          <label
                            htmlFor={`category-select-${link.id}`}
                            className="block text-[11px] font-semibold text-[var(--foreground)] mb-1"
                          >
                            Membership Category
                          </label>
                          <select
                            id={`category-select-${link.id}`}
                            aria-label={`Membership Category for ${link.user_name}`}
                            disabled={disabled}
                            value={link.member_category}
                            onChange={(e) =>
                              handleParticipantChange(link.id, {
                                member_category: e.target.value as MemberCategory,
                              })
                            }
                            className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--foreground)] focus:outline-none"
                          >
                            <option value="quorum">Quorum Member</option>
                            <option value="general">General Member</option>
                          </select>
                        </div>

                        {/* Attendance requirement */}
                        <div>
                          <label
                            htmlFor={`attendance-select-${link.id}`}
                            className="block text-[11px] font-semibold text-[var(--foreground)] mb-1"
                          >
                            Attendance Requirement
                          </label>
                          <select
                            id={`attendance-select-${link.id}`}
                            aria-label={`Attendance Requirement for ${link.user_name}`}
                            disabled={disabled || isProtectedLeader}
                            value={readAttendanceRequirement(link) ?? "Optional"}
                            onChange={(e) =>
                              handleParticipantChange(link.id, {
                                attendance_requirement: e.target.value as AttendanceRequirement,
                              })
                            }
                            className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--foreground)] focus:outline-none"
                          >
                            {ATTENDANCE_REQUIREMENT_VALUES.map((v) => (
                              <option key={v} value={v}>
                                {v}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {/* Privileges & Governance Toggles */}
                      <div className="flex flex-wrap items-center gap-4 pt-2 border-t border-[var(--border)] text-xs">
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={link.voting_eligible}
                            disabled={disabled}
                            onChange={(e) =>
                              handleParticipantChange(link.id, {
                                voting_eligible: e.target.checked,
                              })
                            }
                            className="rounded accent-[var(--primary)]"
                          />
                          <span className="font-medium text-[var(--foreground)] flex items-center gap-1">
                            <Vote size={13} className="text-emerald-500" aria-hidden="true" />
                            Voting Eligible
                          </span>
                        </label>

                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={link.quorum_eligible}
                            disabled={disabled || isProtectedQuorumLeader}
                            onChange={(e) =>
                              handleParticipantChange(link.id, {
                                quorum_eligible: e.target.checked,
                              })
                            }
                            className="rounded accent-[var(--primary)]"
                          />
                          <span className="font-medium text-[var(--foreground)] flex items-center gap-1">
                            <ShieldCheck size={13} className="text-blue-500" aria-hidden="true" />
                            Quorum Eligible
                          </span>
                        </label>

                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={link.is_required}
                            disabled={disabled || isProtectedLeader}
                            onChange={(e) =>
                              handleParticipantChange(link.id, {
                                is_required: e.target.checked,
                              })
                            }
                            className="rounded accent-[var(--primary)]"
                          />
                          <span className="font-medium text-[var(--foreground)] flex items-center gap-1">
                            <UserCheck size={13} className="text-red-500" aria-hidden="true" />
                            Mandatory Attendance
                          </span>
                        </label>

                        {allowProxy && (
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={link.allow_proxy ?? link.voting_eligible}
                              disabled={disabled}
                              onChange={(e) =>
                                handleParticipantChange(link.id, {
                                  allow_proxy: e.target.checked,
                                })
                              }
                              className="rounded accent-[var(--primary)]"
                            />
                            <span className="font-medium text-[var(--foreground)] flex items-center gap-1">
                              <Scale size={13} className="text-purple-500" aria-hidden="true" />
                              Proxy Nomination Allowed
                            </span>
                          </label>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
