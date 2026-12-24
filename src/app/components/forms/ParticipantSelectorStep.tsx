/**
 * ParticipantSelectorStep — canonical multi-source participant selection for Step 1.
 *
 * Tabs: Quorum Members | General Members | Division | Department | Individual
 * Writes selected participants as JSON to values.participant_links_json.
 */
import React, { useState, useMemo, useCallback, useEffect, useRef } from "react";
import {
  Users, Building2, User, Network, ShieldCheck,
} from "lucide-react";
import { AppSearchField } from "./AppSearchField";
import type { BmsUser } from "../../data/bmsUsers";
import type { OrgUnit, GovernanceBody } from "../../data/boardMeetingData";
import type { GovernanceMembership } from "../../data/governanceMemberships";
import type { EntryFormValue } from "./EntryForm";
import { resolveUnitUsers } from "../../utils/orgHierarchy";
import { resolveMeetingLeadership } from "../../pages/return-register/meetingLeadership";
import { appendParticipantSource, removeParticipantSource, hasParticipantSource, resolveSelectedBody, effectiveBoardMemberships, consistentParticipantClassification } from "../../pages/return-register/participantSourceSelection";
import { leadershipRosterRoles } from "../../pages/return-register/leadershipRoster";
import { attendanceRequirementPatch } from "../../pages/return-register/attendanceRequirement";
import { Button } from "../buttons/Button";
import {
  SOURCE_TABS,
  isActive,
  resolveUserById,
  roleForField,
  membershipRoleToMeetingRole,
  buildDraft,
  Summary,
  AvailableUserRow,
  SelectedCard,
  OrgUnitBlock,
} from "./participantSelectorParts";
import type {
  MemberCategory,
  SourceTab,
  DraftParticipantLink,
} from "./participantSelectorParts";

export type { MemberCategory, DraftParticipantLink };

// ── Props ────────────────────────────────────────────────────────────────────

export interface ParticipantSelectorStepProps {
  values: Record<string, EntryFormValue>;
  onValuesChange: (patch: Record<string, EntryFormValue>) => void;
  bmsUsers: BmsUser[];
  orgUnits: OrgUnit[];
  governanceBodies: GovernanceBody[];
  governanceMemberships: GovernanceMembership[];
  disabled?: boolean;
}

// ── Main component ────────────────────────────────────────────────────────────

export function ParticipantSelectorStep({
  values,
  onValuesChange,
  bmsUsers,
  orgUnits,
  governanceBodies,
  governanceMemberships,
  disabled = false,
}: ParticipantSelectorStepProps) {

  const committeeValue = String(values.committee ?? "");

  const govBody = useMemo(() => resolveSelectedBody(governanceBodies,committeeValue),[governanceBodies,committeeValue]);
  const meetingDate = String(values.meeting_date ?? "");
  const boardMemberships = useMemo(() => effectiveBoardMemberships(govBody,governanceMemberships,meetingDate),[govBody,governanceMemberships,meetingDate]);
  const quorumMemberships = useMemo(() => boardMemberships.filter(m=>m.counts_for_quorum && m.membership_role!=="observer"),[boardMemberships]);
  const generalMemberships = useMemo(() => boardMemberships.filter(m=>!m.counts_for_quorum || m.membership_role==="observer"),[boardMemberships]);

  // Resolve BmsUser objects for memberships
  const quorumUsers = useMemo(
    () => quorumMemberships
      .map(m => ({ membership: m, user: resolveUserById(m.user_id, bmsUsers) }))
      .filter((e): e is { membership: GovernanceMembership; user: BmsUser } => !!e.user && isActive(e.user)),
    [quorumMemberships, bmsUsers],
  );

  const generalUsers = useMemo(
    () => generalMemberships
      .map(m => ({ membership: m, user: resolveUserById(m.user_id, bmsUsers) }))
      .filter((e): e is { membership: GovernanceMembership; user: BmsUser } => !!e.user && isActive(e.user)),
    [generalMemberships, bmsUsers],
  );

  // Org units by type
  const divisionUnits = useMemo(
    () => orgUnits.filter(u => u.unit_type === "Division" && (u.status ?? "Active") !== "Inactive"),
    [orgUnits],
  );
  const departmentUnits = useMemo(
    () => orgUnits.filter(u => u.unit_type === "Department" && (u.status ?? "Active") !== "Inactive"),
    [orgUnits],
  );

  // Users per unit (lazy-resolved on render via resolveUnitUsers)
  const unitUsersMap = useMemo(() => {
    const map = new Map<string, BmsUser[]>();
    [...divisionUnits, ...departmentUnits].forEach(u => {
      const uid = u.id ?? u.unit_id ?? "";
      if (uid) map.set(uid, resolveUnitUsers(uid, bmsUsers));
    });
    return map;
  }, [divisionUnits, departmentUnits, bmsUsers]);

  // Parent division label for a department
  const parentDivisionLabel = useCallback((dept: OrgUnit): string | undefined => {
    const parentId = dept.parent_unit_id ?? dept.parent_id ?? "";
    if (!parentId) return undefined;
    const parent = orgUnits.find(u => u.id === parentId || u.unit_id === parentId);
    return parent?.unit_name;
  }, [orgUnits]);

  // ── Initialize links from stored JSON + auto-add Step 0 leaders ──────────
  const protectedRoles = leadershipRosterRoles(resolveMeetingLeadership(values, bmsUsers.filter(isActive)));
  const protectLink = (link: DraftParticipantLink): DraftParticipantLink => {
    const roles = protectedRoles.get(link.user_id);
    if (!roles?.length) return link;
    return { ...link, ...attendanceRequirementPatch("Mandatory"), participant_type: roles.some(role => role === link.participant_type) ? link.participant_type : roles[0] };
  };
  const initialised = useRef(false);
  const [links, setLinks] = useState<DraftParticipantLink[]>(() => {
    let stored: DraftParticipantLink[] = [];
    try {
      const raw = String(values.participant_links_json ?? "[]");
      if (raw !== "[]") stored = JSON.parse(raw) as DraftParticipantLink[];
    } catch { /* ignore */ }

    // Auto-add chairperson / secretary / organizer from Step 0 using user IDs
    const autoLeaders: DraftParticipantLink[] = [];
    for (const field of ["chairperson", "secretary", "organizer"] as const) {
      const rawVal = String(values[field] ?? "");
      if (!rawVal) continue;
      // Support both user ID (new) and "Name — Designation" rich label (legacy)
      let user: BmsUser | undefined = resolveUserById(rawVal, bmsUsers);
      if (!user && rawVal.includes(" — ")) {
        const name = rawVal.split(" — ")[0].trim();
        user = bmsUsers.find(u => u.name === name && isActive(u));
      }
      if (!user) continue;
      const alreadyIn = [...stored, ...autoLeaders].some(l => l.user_id === user!.id);
      if (alreadyIn) continue;
      // Determine member_category from quorum membership
      const isMember = quorumMemberships.some(m => m.user_id === user!.id);
      autoLeaders.push(buildDraft(
        user,
        roleForField(field),
        isMember ? "quorum" : "general",
        true,
        field === "chairperson",
        field === "chairperson",
        { type: "individual", source_id: user.id, source_label: "Meeting Leadership" },
        orgUnits,
      ));
    }
    return [...stored, ...autoLeaders.map(consistentParticipantClassification)].map(protectLink);
  });

  const updateLinks = useCallback((next: DraftParticipantLink[]) => {
    if (disabled) return;
    setLinks(next);
    onValuesChange({ participant_links_json: JSON.stringify(next) });
  }, [disabled, onValuesChange]);

  useEffect(() => {
    if (!initialised.current) {
      initialised.current = true;
      if (!disabled) {
        onValuesChange({ participant_links_json: JSON.stringify(links) });
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Source tab state ───────────────────────────────────────────────────────
  const [activeTab, setActiveTab] = useState<SourceTab>("quorum_members");
  const [search, setSearch]       = useState("");
  const [pending, setPending] = useState<Map<string,{userId:string;unitId?:string;unitName?:string}>>(new Map());
  const pendingKey = (userId:string,unitId?:string) => JSON.stringify([userId,unitId??""]);
  const pendingUserIds = new Set([...pending.values()].map(p=>p.userId));
  const isSourceSelected = (userId:string,type:string,sourceId:string) => links.some(link=>link.user_id===userId&&hasParticipantSource(link,type,sourceId));
  const togglePending = useCallback((user: BmsUser, unitId?: string, unitName?: string) => {
    if (disabled) return;
    setPending(prev => {
      const next = new Map(prev), key = JSON.stringify([user.id,unitId??""]);
      if (next.has(key)) next.delete(key);
      else next.set(key,{userId:user.id,unitId,unitName});
      return next;
    });
  }, [disabled]);
  const switchTab = (tab: SourceTab) => {
    setActiveTab(tab);
    setSearch("");
    setPending(new Map());
  };

  // Filter helpers
  const filterBySearch = useCallback((u: BmsUser) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return u.name.toLowerCase().includes(q) ||
      (u.designation ?? "").toLowerCase().includes(q) ||
      (u.email ?? "").toLowerCase().includes(q);
  }, [search]);

  // Membership-tab source lists
  const filteredQuorumUsers = useMemo(
    () => quorumUsers.filter(e => filterBySearch(e.user)),
    [quorumUsers, filterBySearch],
  );
  const filteredGeneralUsers = useMemo(
    () => generalUsers.filter(e => filterBySearch(e.user)),
    [generalUsers, filterBySearch],
  );
  const filteredIndividualUsers = useMemo(
    () => bmsUsers.filter(isActive).filter(filterBySearch).slice(0, 40),
    [bmsUsers, filterBySearch],
  );

  // Add all from a membership list
  const addMemberships = useCallback((
    entries: { membership: GovernanceMembership; user: BmsUser }[],
    category: MemberCategory,
    sourceLabel: string,
  ) => {
    let next = [...links];
    for (const { membership: m, user } of entries) {
      const source = {
        type: category === "quorum" ? "quorum" : "general",
        source_id: m.gov_body_id,
        source_label: sourceLabel,
      };
      const existingIdx = next.findIndex(l => l.user_id === user.id);
      if (existingIdx >= 0) {
        next[existingIdx] = appendParticipantSource(next[existingIdx], source);
      } else {
        next.push(buildDraft(
          user,
          membershipRoleToMeetingRole(m.membership_role),
          category,
          false,
          m.membership_role !== "observer" && m.is_voting_member,
          category === "quorum" && m.membership_role !== "observer",
          source,
          orgUnits,
        ));
      }
    }
    updateLinks(next);
    setPending(new Map());
  }, [links, orgUnits, updateLinks]);

  // Add pending users from org/individual tabs.
  // Preserve real unit identity for every pending selection.
  const addPendingUsers = useCallback((category: MemberCategory, sourceLabel: string, sourceType: string) => {
    if (pending.size === 0) return;
    let next = [...links];
    for (const item of pending.values()) {
      const uid = item.userId;
      const user = resolveUserById(uid,bmsUsers);
      if (!user || !isActive(user)) continue;
      if (sourceType!=="individual" && (!item.unitId || !unitUsersMap.get(item.unitId)?.some(u=>u.id===uid))) continue;
      const resolvedId = sourceType==="individual" ? uid : item.unitId!;
      const resolvedLabel = item.unitName ?? sourceLabel;
      const source = { type: sourceType, source_id: resolvedId, source_label: resolvedLabel };
      const existingIdx = next.findIndex(l => l.user_id === uid);
      if (existingIdx >= 0) {
        next[existingIdx] = appendParticipantSource(next[existingIdx], source);
      } else {
        next.push(buildDraft(user, "Member", category, false, false, category === "quorum", source, orgUnits));
      }
    }
    updateLinks(next);
    setPending(new Map());
  }, [pending, bmsUsers, links, orgUnits, unitUsersMap, updateLinks]);

  const removeLink = (id: string) => {
    if (links.some(link => link.id === id && protectedRoles.has(link.user_id))) return;
    updateLinks(links.filter(link => link.id !== id));
  };
  const updateLink = (updated: DraftParticipantLink) => updateLinks(links.map(link => link.id === updated.id ? consistentParticipantClassification(protectLink(updated)) : link));
  const removeSource = (id:string,type:string,sourceId:string) => updateLinks(links.flatMap(link => {
    if (link.id!==id) return [link];
    const next=removeParticipantSource(link,type,sourceId,protectedRoles.has(link.user_id)||link.is_required);
    return next?[next]:[];
  }));

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div className="space-y-4">
      <Summary links={links} />

      {/* Source panel */}
      <fieldset disabled={disabled} className="border border-[var(--border)] rounded-xl overflow-hidden bg-[var(--surface)] shadow-sm m-0 p-0 min-w-0">
        {/* Tab bar */}
        <div role="group" aria-label="Participant sources" className="grid border-b-2 border-[var(--border)] bg-[var(--background)]" style={{ gridTemplateColumns: `repeat(${SOURCE_TABS.length}, 1fr)` }}>
          {SOURCE_TABS.map(tab => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-pressed={isActive}
                onClick={() => switchTab(tab.id)}
                className="relative flex flex-col items-center justify-center gap-1.5 py-3 px-2 transition-all"
                style={isActive ? { color: "var(--color-primary)", background: "rgba(75,86,148,.06)" } : { color: "#626981" }}
              >
                <span
                  className="flex items-center justify-center w-8 h-8 rounded-xl transition-all"
                  style={isActive
                    ? { background: "var(--color-primary)", color: "var(--color-text-on-primary, #fff)", boxShadow: "0 2px 8px var(--color-primary-shadow, rgba(75,86,148,.3))" }
                    : { background: "rgba(98,105,129,.12)", color: "#626981" }}
                >
                  <Icon size={15} strokeWidth={2} aria-hidden="true" />
                </span>
                <span className="text-[11px] font-semibold whitespace-nowrap leading-none">{tab.label}</span>
                {isActive && <span className="absolute bottom-0 left-0 right-0 h-[3px] bg-[var(--primary)] rounded-t-sm" />}
              </button>
            );
          })}
        </div>

        <div className="p-4 space-y-3">
          {/* Quorum Members tab */}
          {activeTab === "quorum_members" && (
            <>
              {!committeeValue ? (
                <div className="flex flex-col items-center justify-center py-8 gap-2 text-center">
                  <ShieldCheck size={32} strokeWidth={1.5} className="text-[var(--primary)]/60" />
                  <p className="text-sm font-semibold text-[var(--foreground)]">No board selected</p>
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between">
                    <p className="text-xs text-[var(--muted-foreground)]">
                      <span className="font-bold text-[var(--foreground)]">{quorumUsers.length}</span> quorum member{quorumUsers.length !== 1 ? "s" : ""}
                      {govBody && <> · <span className="font-medium text-[var(--foreground)]">{govBody.body_name}</span></>}
                    </p>
                    {quorumUsers.length > 0 && (
                      <Button variant="ghost" size="xs" onClick={() => addMemberships(quorumUsers, "quorum", govBody?.body_name ?? committeeValue)}>
                        Add all
                      </Button>
                    )}
                  </div>
                  <AppSearchField
                    label="Search quorum members"
                    placeholder="Search members…"
                    value={search}
                    onChange={setSearch}
                    size="compact"
                  />
                  <div className="max-h-52 overflow-y-auto space-y-0.5">
                    {filteredQuorumUsers.length > 0 ? (
                      filteredQuorumUsers.map(({ user, membership: m }) => (
                        <AvailableUserRow key={user.id} user={user} orgUnits={orgUnits}
                          checked={isSourceSelected(user.id,"quorum",m.gov_body_id) || pendingUserIds.has(user.id)}
                          onToggle={togglePending} badge={m.membership_role}
                          disabled={isSourceSelected(user.id,"quorum",m.gov_body_id)} />
                      ))
                    ) : (
                      <div className="flex flex-col items-center py-8 gap-2 text-center">
                        <Users size={28} strokeWidth={1.5} className="text-[var(--muted-foreground)]/60" />
                        <p className="text-sm text-[var(--muted-foreground)]">{!govBody ? "Selected board is unavailable" : "No effective quorum members found"}</p>
                      </div>
                    )}
                  </div>
                  {pendingUserIds.size > 0 && (
                    <Button variant="primary" size="md" fullWidth onClick={() => addMemberships(quorumUsers.filter(e => pendingUserIds.has(e.user.id)), "quorum", govBody?.body_name ?? committeeValue)}>
                      Add {pendingUserIds.size} quorum member{pendingUserIds.size !== 1 ? "s" : ""} →
                    </Button>
                  )}
                </>
              )}
            </>
          )}

          {/* General Members tab */}
          {activeTab === "general_members" && (
            <>
              {!committeeValue ? (
                <div className="flex flex-col items-center justify-center py-8 gap-2 text-center">
                  <Users size={32} strokeWidth={1.5} className="text-[var(--primary)]/60" />
                  <p className="text-sm font-semibold text-[var(--foreground)]">No board selected</p>
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between">
                    <p className="text-xs text-[var(--muted-foreground)]">
                      <span className="font-bold text-[var(--foreground)]">{generalUsers.length}</span> general member{generalUsers.length !== 1 ? "s" : ""}
                      {govBody && <> · <span className="font-medium text-[var(--foreground)]">{govBody.body_name}</span></>}
                    </p>
                    {generalUsers.length > 0 && (
                      <Button variant="ghost" size="xs" onClick={() => addMemberships(generalUsers, "general", govBody?.body_name ?? committeeValue)}>
                        Add all
                      </Button>
                    )}
                  </div>
                  <AppSearchField
                    label="Search general members"
                    placeholder="Search members…"
                    value={search}
                    onChange={setSearch}
                    size="compact"
                  />
                  <div className="max-h-52 overflow-y-auto space-y-0.5">
                    {filteredGeneralUsers.length > 0 ? (
                      filteredGeneralUsers.map(({ user, membership: m }) => (
                        <AvailableUserRow key={user.id} user={user} orgUnits={orgUnits}
                          checked={isSourceSelected(user.id,"general",m.gov_body_id) || pendingUserIds.has(user.id)}
                          onToggle={togglePending} badge={m.membership_role}
                          disabled={isSourceSelected(user.id,"general",m.gov_body_id)} />
                      ))
                    ) : (
                      <div className="flex flex-col items-center py-8 gap-2 text-center">
                        <Users size={28} strokeWidth={1.5} className="text-[var(--muted-foreground)]/60" />
                        <p className="text-sm text-[var(--muted-foreground)]">{!govBody ? "Selected board is unavailable" : "No effective general members found"}</p>
                      </div>
                    )}
                  </div>
                  {pendingUserIds.size > 0 && (
                    <Button variant="primary" size="md" fullWidth onClick={() => addMemberships(generalUsers.filter(e => pendingUserIds.has(e.user.id)), "general", govBody?.body_name ?? committeeValue)}>
                      Add {pendingUserIds.size} general member{pendingUserIds.size !== 1 ? "s" : ""} →
                    </Button>
                  )}
                </>
              )}
            </>
          )}

          {/* Division tab */}
          {activeTab === "division" && (
            <>
              {divisionUnits.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-8 gap-2 text-center">
                  <Building2 size={32} strokeWidth={1.5} className="text-[var(--primary)]/60" />
                  <p className="text-sm font-semibold text-[var(--foreground)]">No divisions configured</p>
                </div>
              ) : (
                <>
                  <AppSearchField
                    label="Filter divisions"
                    placeholder="Filter divisions…"
                    value={search}
                    onChange={setSearch}
                    size="compact"
                  />
                  <div className="max-h-64 overflow-y-auto space-y-1">
                    {divisionUnits.filter(u => !search.trim() || u.unit_name.toLowerCase().includes(search.toLowerCase())).map(unit => {
                      const uid = unit.id ?? unit.unit_id ?? "";
                      return <OrgUnitBlock key={uid} unit={unit} users={unitUsersMap.get(uid) ?? []} orgUnits={orgUnits}
                        isSourceSelected={(u,id)=>isSourceSelected(u,"division",id)} isSourcePending={(u,id)=>pending.has(pendingKey(u,id))} onToggle={togglePending} />;
                    })}
                  </div>
                  {pendingUserIds.size > 0 && (
                    <Button variant="primary" size="md" fullWidth onClick={() => addPendingUsers("general", "Division", "division")}>
                      Add {pendingUserIds.size} participant{pendingUserIds.size !== 1 ? "s" : ""} →
                    </Button>
                  )}
                </>
              )}
            </>
          )}

          {/* Department tab */}
          {activeTab === "department" && (
            <>
              {departmentUnits.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-8 gap-2 text-center">
                  <Network size={32} strokeWidth={1.5} className="text-[var(--primary)]/60" />
                  <p className="text-sm font-semibold text-[var(--foreground)]">No departments configured</p>
                </div>
              ) : (
                <>
                  <AppSearchField
                    label="Filter departments"
                    placeholder="Filter departments…"
                    value={search}
                    onChange={setSearch}
                    size="compact"
                  />
                  <div className="max-h-64 overflow-y-auto space-y-1">
                    {departmentUnits.filter(u => !search.trim() || u.unit_name.toLowerCase().includes(search.toLowerCase())).map(unit => {
                      const uid = unit.id ?? unit.unit_id ?? "";
                      return <OrgUnitBlock key={uid} unit={unit} users={unitUsersMap.get(uid) ?? []} orgUnits={orgUnits}
                        isSourceSelected={(u,id)=>isSourceSelected(u,"department",id)} isSourcePending={(u,id)=>pending.has(pendingKey(u,id))} onToggle={togglePending}
                        parentLabel={parentDivisionLabel(unit)} />;
                    })}
                  </div>
                  {pendingUserIds.size > 0 && (
                    <Button variant="primary" size="md" fullWidth onClick={() => addPendingUsers("general", "Department", "department")}>
                      Add {pendingUserIds.size} participant{pendingUserIds.size !== 1 ? "s" : ""} →
                    </Button>
                  )}
                </>
              )}
            </>
          )}

          {/* Individual tab */}
          {activeTab === "individual" && (
            <>
              <AppSearchField
                label="Search users"
                placeholder="Search by name, designation, or email…"
                value={search}
                onChange={setSearch}
                size="compact"
              />
              <div className="max-h-52 overflow-y-auto space-y-0.5">
                {filteredIndividualUsers.length === 0 ? (
                  <div className="flex flex-col items-center py-8 gap-2 text-center">
                    <User size={28} strokeWidth={1.5} className="text-[var(--muted-foreground)]/60" />
                    <p className="text-sm text-[var(--muted-foreground)]">
                      {search.trim() ? `No users found for "${search}"` : "No users found"}
                    </p>
                  </div>
                ) : (
                  filteredIndividualUsers.map(u => (
                    <AvailableUserRow key={u.id} user={u} orgUnits={orgUnits}
                      checked={isSourceSelected(u.id,"individual",u.id) || pendingUserIds.has(u.id)}
                      onToggle={togglePending} disabled={isSourceSelected(u.id,"individual",u.id)} />
                  ))
                )}
              </div>
              {pendingUserIds.size > 0 && (
                <Button variant="primary" size="md" fullWidth onClick={() => addPendingUsers("general", "Individual", "individual")}>
                  Add {pendingUserIds.size} participant{pendingUserIds.size !== 1 ? "s" : ""} →
                </Button>
              )}
            </>
          )}
        </div>
      </fieldset>

      {/* Selected list */}
      {links.length > 0 && (
        <div>
          <div className="flex items-center gap-2 mb-2">
            <span className="text-sm font-bold text-[var(--foreground)]">
              Selected Participants
            </span>
            <span className="text-xs font-medium text-[var(--muted-foreground)]">
              ({links.length})
            </span>
          </div>
          <div className="space-y-2">
            {links.map(link => (
              <SelectedCard key={link.id} link={protectLink(link)} leaderRoles={protectedRoles.get(link.user_id)} onChange={updateLink} onRemove={removeLink} onRemoveSource={removeSource} disabled={disabled} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
