/**
 * Pure projection and identity helpers for the Live Meeting Panel.
 * Keeps UUID/entity-ID sanitization, governance body resolution, participant
 * deduplication, chat enrichment, and tab counts decoupled and unit-testable.
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREFIXED_UUID_PATTERN = /^[A-Z]{2,5}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuidLike(value: string | null | undefined): boolean {
  if (!value) return false;
  return UUID_PATTERN.test(value.trim());
}

export function isRawEntityId(value: string | null | undefined): boolean {
  if (!value) return false;
  const trimmed = value.trim();
  return UUID_PATTERN.test(trimmed) || PREFIXED_UUID_PATTERN.test(trimmed);
}

export interface GovernanceBodyLike {
  id?: string;
  body_id?: string;
  body_name?: string;
  member_count?: string;
  quorum_requirement?: string;
}

export interface ParticipantGroupLike {
  governance_body?: string;
  group_type?: string;
  member_count?: string;
  quorum_rule?: string;
}

export interface QuorumRuleLike {
  body_id?: string;
  body_name?: string;
  meeting_id?: string;
  status?: string;
  quorum_percent?: string;
  minimum_members?: string;
}

export function resolveGovernanceContext<
  G extends GovernanceBodyLike,
  P extends ParticipantGroupLike,
  Q extends QuorumRuleLike,
>(args: {
  committeeRef?: string | null;
  meetingId?: string | null;
  govBodies: readonly G[];
  partGroups: readonly P[];
  quorumRules: readonly Q[];
}): {
  govBody?: G;
  partGroup?: P;
  govQuorumRule?: Q;
  displayName: string;
  boardCommitteeId: string;
  boardCommitteeName: string;
} {
  const ref = (args.committeeRef ?? "").trim();
  const refLower = ref.toLowerCase();

  const govBody = ref
    ? args.govBodies.find((g) => {
        const candidates = [g.id, g.body_id, g.body_name]
          .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
          .map((v) => v.trim().toLowerCase());
        return candidates.includes(refLower);
      })
    : undefined;

  const matchKeys = new Set(
    [ref, govBody?.id, govBody?.body_id, govBody?.body_name]
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .map((v) => v.trim().toLowerCase()),
  );

  const partGroup = args.partGroups.find(
    (g) =>
      g.group_type === "Voting Members" &&
      typeof g.governance_body === "string" &&
      matchKeys.has(g.governance_body.trim().toLowerCase()),
  );

  const meetingIdNorm = (args.meetingId ?? "").trim().toLowerCase();
  const activeRules = args.quorumRules.filter((r) => (r.status ?? "").toLowerCase() === "active");
  const govQuorumRule =
    (meetingIdNorm
      ? activeRules.find((r) => (r.meeting_id ?? "").trim().toLowerCase() === meetingIdNorm)
      : undefined) ??
    activeRules.find((r) => {
      const ruleKeys = [r.body_id, r.body_name]
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .map((v) => v.trim().toLowerCase());
      return ruleKeys.some((k) => matchKeys.has(k));
    });

  const resolvedName = govBody?.body_name?.trim() || (ref && !isRawEntityId(ref) ? ref : "");
  const displayName = resolvedName || (ref ? "Governance Body" : "");

  return {
    govBody,
    partGroup,
    govQuorumRule,
    displayName,
    boardCommitteeId: govBody?.body_id ?? govBody?.id ?? ref,
    boardCommitteeName: govBody?.body_name ?? ref,
  };
}

export interface UserProfileLike {
  id: string;
  user_id?: string;
  name?: string;
  email?: string;
  designation?: string;
}

export interface ParticipantProfileLike {
  id?: string;
  participant_id?: string;
  name?: string;
  role?: string;
}

export function resolveUserDisplayName(args: {
  userId?: string | null;
  bmsUsers?: readonly UserProfileLike[];
  currentUser?: { id?: string; name?: string; email?: string } | null;
  participants?: readonly ParticipantProfileLike[];
  fallbackRole?: string;
}): string {
  const raw = (args.userId ?? "").trim();
  if (!raw) return args.fallbackRole?.trim() || "Participant";

  const matchedUser = args.bmsUsers?.find(
    (u) => u.id === raw || u.user_id === raw || (u.email && u.email === raw),
  );
  if (matchedUser?.name && matchedUser.name.trim() && !isRawEntityId(matchedUser.name)) {
    return matchedUser.name.trim();
  }

  if (args.currentUser && args.currentUser.id === raw) {
    const cuName = args.currentUser.name?.trim();
    if (cuName && !isRawEntityId(cuName)) return cuName;
    if (args.currentUser.email?.trim()) return args.currentUser.email.trim().split("@")[0];
  }

  const matchedParticipant = args.participants?.find(
    (p) => p.participant_id === raw || p.id === raw,
  );
  if (matchedParticipant?.name && matchedParticipant.name.trim() && !isRawEntityId(matchedParticipant.name)) {
    return matchedParticipant.name.trim();
  }

  if (matchedUser?.email && matchedUser.email.includes("@")) {
    return matchedUser.email.split("@")[0];
  }

  if (!isRawEntityId(raw)) {
    return raw;
  }

  const roleLabel = args.fallbackRole?.trim();
  return roleLabel ? `${roleLabel}` : "Board Participant";
}

export function computeSafeInitials(name: string | null | undefined, fallbackRole?: string): string {
  const source = name && name.trim() && !isRawEntityId(name)
    ? name.trim()
    : (fallbackRole?.trim() || "Board Participant");

  const tokens = source
    .replace(/[^a-zA-Z\s'-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 0 && !/^(dr|mr|ms|mrs|prof)\.?$/i.test(w));

  if (tokens.length >= 2) {
    return `${tokens[0][0]}${tokens[tokens.length - 1][0]}`.toUpperCase();
  }
  if (tokens.length === 1) {
    return tokens[0].slice(0, 2).toUpperCase();
  }
  return "BP";
}

export function shortDisplayName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "Participant";
  const parts = trimmed.split(/\s+/);
  if (parts.length <= 2) return trimmed;
  if (/^(dr|mr|ms|mrs|prof)\.?$/i.test(parts[0])) {
    return `${parts[0]} ${parts[1]}`;
  }
  return `${parts[0]} ${parts[parts.length - 1]}`;
}

export interface MeetingParticipantLinkLike {
  id?: string;
  meeting_id: string;
  user_id: string;
  participant_type: string;
  member_category?: string;
  is_required?: boolean;
  quorum_eligible?: boolean;
  voting_eligible?: boolean;
}

const ROLE_PRIORITY: Record<string, number> = {
  Chairperson: 5,
  "Company Secretary": 4,
  Secretary: 4,
  "Board Member": 3,
  "Independent Director": 3,
  Observer: 1,
};

export function dedupeParticipantLinks<T extends MeetingParticipantLinkLike>(links: readonly T[]): T[] {
  const byUser = new Map<string, T>();
  for (const link of links) {
    if (!link.user_id) continue;
    const existing = byUser.get(link.user_id);
    if (!existing) {
      byUser.set(link.user_id, link);
      continue;
    }
    const existingScore =
      (ROLE_PRIORITY[existing.participant_type] ?? 2) * 10 +
      (existing.voting_eligible ? 4 : 0) +
      (existing.quorum_eligible ? 2 : 0) +
      (existing.is_required ? 1 : 0);
    const nextScore =
      (ROLE_PRIORITY[link.participant_type] ?? 2) * 10 +
      (link.voting_eligible ? 4 : 0) +
      (link.quorum_eligible ? 2 : 0) +
      (link.is_required ? 1 : 0);
    if (nextScore > existingScore) {
      byUser.set(link.user_id, link);
    }
  }
  return [...byUser.values()];
}

export function resolveEffectiveActiveSpeaker<T extends { id: string }>(
  participants: readonly T[],
  activeSpeakerId: string,
): { activeSpeaker: T | null; otherParticipants: T[] } {
  if (participants.length === 0) {
    return { activeSpeaker: null, otherParticipants: [] };
  }
  const activeSpeaker =
    (activeSpeakerId ? participants.find((p) => p.id === activeSpeakerId) : undefined) ??
    participants[0];
  const otherParticipants = participants.filter((p) => p.id !== activeSpeaker.id);
  return { activeSpeaker, otherParticipants };
}

export interface InteractionLike {
  id: string;
  meeting_id?: string;
  agenda_id?: string;
  user_id?: string;
  interaction_type?: string;
  content?: string;
  metadata?: Record<string, unknown>;
  created_at?: string;
}

export interface ProjectedChatMessage {
  id: string;
  userId: string;
  senderName: string;
  senderInitials: string;
  isSelf: boolean;
  text: string;
  createdAt: string;
  time: string;
  agendaKey?: string;
  agendaTitle?: string;
}

export function projectChatMessages(args: {
  interactions: readonly InteractionLike[];
  meetingId?: string | null;
  agendaItems: readonly { key: string; title: string }[];
  bmsUsers: readonly UserProfileLike[];
  currentUser: { id: string; name?: string; email?: string };
  participants: readonly ParticipantProfileLike[];
}): ProjectedChatMessage[] {
  if (!args.meetingId) return [];
  const agendaByKey = new Map(args.agendaItems.map((a) => [a.key, a.title]));

  return args.interactions
    .filter((event) => event.meeting_id === args.meetingId && event.interaction_type === "chat")
    .sort((a, b) => String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")))
    .map((event) => {
      const userId = event.user_id ?? "";
      const metaSender = typeof event.metadata?.sender === "string" ? event.metadata.sender.trim() : "";
      const senderName =
        metaSender && !isRawEntityId(metaSender)
          ? metaSender
          : resolveUserDisplayName({
              userId,
              bmsUsers: args.bmsUsers,
              currentUser: args.currentUser,
              participants: args.participants,
            });
      const createdAt = typeof event.created_at === "string" ? event.created_at : "";
      const parsedDate = createdAt ? new Date(createdAt) : null;
      const time =
        parsedDate && !Number.isNaN(parsedDate.getTime())
          ? parsedDate.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
          : "";
      const agendaKey = event.agenda_id || undefined;
      return {
        id: event.id,
        userId,
        senderName,
        senderInitials: computeSafeInitials(senderName),
        isSelf: Boolean(userId && userId === args.currentUser.id),
        text: event.content ?? "",
        createdAt,
        time,
        agendaKey,
        agendaTitle: agendaKey ? agendaByKey.get(agendaKey) : undefined,
      };
    });
}

export function countUnreadChatMessages(
  messages: readonly ProjectedChatMessage[],
  lastSeenAtIso: string | null,
  currentUserId: string,
): number {
  return messages.filter((m) => {
    if (m.userId && m.userId === currentUserId) return false;
    if (!lastSeenAtIso) return true;
    return m.createdAt > lastSeenAtIso;
  }).length;
}
