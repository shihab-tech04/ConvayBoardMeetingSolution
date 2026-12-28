export type QuickMeetingStatus = "active" | "ended";

export interface QuickMeetingAccessRecord {
  owner_id: string;
  meeting_kind: string;
  access_mode: string;
  status: QuickMeetingStatus;
  expires_at: string;
  admission_locked: boolean;
  max_participants: number;
}

export interface QuickMeetingLinkAccessRecord {
  expires_at: string;
  revoked_at: string | null;
}

export interface QuickMeetingAdmissionContext {
  meeting: QuickMeetingAccessRecord;
  link: QuickMeetingLinkAccessRecord;
  participantCount: number;
  identityAlreadyPresent: boolean;
  returningParticipant?: boolean;
  now?: number;
}

export type QuickMeetingAdmissionDecision =
  | { allowed: true }
  | { allowed: false; status: number; error: string };

const reject = (status: number, error: string): QuickMeetingAdmissionDecision => ({ allowed: false, status, error });

/** Host and media entry fail closed on malformed or expired server timestamps. */
export function isQuickMeetingActive(meeting: Pick<QuickMeetingAccessRecord, "status" | "expires_at">, now = Date.now()): boolean {
  const expiresAt = Date.parse(meeting.expires_at);
  return meeting.status === "active" && Number.isFinite(expiresAt) && expiresAt > now;
}

/** A conditional update rechecks the authoritative meeting state when Postgres
 * obtains its row lock; a stale host snapshot must not unlock an ended room. */
export function quickAdmissionPatchQuery(meetingId: string, ownerId: string, now: number): URLSearchParams {
  return new URLSearchParams({
    id: `eq.${meetingId}`,
    owner_id: `eq.${ownerId}`,
    status: "eq.active",
    expires_at: `gt.${new Date(now).toISOString()}`,
    select: "id,owner_id,status,expires_at,admission_locked",
  });
}

/** Only exactly one authoritative, matching row is proof of the requested change. */
export function confirmsQuickAdmissionChange(
  value: unknown, meetingId: string, ownerId: string, locked: boolean, now: number,
): boolean {
  if (!Array.isArray(value) || value.length !== 1 || !value[0] || typeof value[0] !== "object") return false;
  const row = value[0] as Record<string, unknown>;
  return row.id === meetingId && row.owner_id === ownerId && row.admission_locked === locked
    && row.status === "active" && typeof row.expires_at === "string"
    && isQuickMeetingActive({ status: row.status, expires_at: row.expires_at }, now);
}

/** A mintable media JWT must expire no later than the authoritative meeting expiry.
 * Reject sub-second deadlines instead of producing a zero/negative lifetime JWT.
 * This bounds NEW joins; it does not terminate already-connected participants.
 */
export function quickMeetingTokenLifetimeSeconds(
  expiresAt: string,
  now = Date.now(),
  maximumSeconds = 120,
  linkExpiresAt?: string,
): number | null {
  const meetingDeadline = Date.parse(expiresAt);
  const linkDeadline = linkExpiresAt === undefined ? meetingDeadline : Date.parse(linkExpiresAt);
  if (!Number.isFinite(meetingDeadline) || !Number.isFinite(linkDeadline)
    || !Number.isFinite(now) || !Number.isInteger(maximumSeconds) || maximumSeconds < 1) return null;
  const remainingSeconds = Math.floor((Math.min(meetingDeadline, linkDeadline) - now) / 1000);
  return remainingSeconds >= 1 ? Math.min(maximumSeconds, remainingSeconds) : null;
}

export function checkQuickMeetingLink(meeting: QuickMeetingAccessRecord, link: QuickMeetingLinkAccessRecord, now = Date.now()): QuickMeetingAdmissionDecision {
  if (meeting.meeting_kind !== "quick" || meeting.access_mode !== "link") return reject(404, "This quick meeting link is unavailable.");
  if (meeting.status !== "active") return reject(410, "This quick meeting has ended.");
  const meetingExpiresAt = Date.parse(meeting.expires_at);
  const linkExpiresAt = Date.parse(link.expires_at);
  if (!Number.isFinite(meetingExpiresAt) || !Number.isFinite(linkExpiresAt) || meetingExpiresAt <= now || linkExpiresAt <= now) {
    return reject(410, "This quick meeting link has expired.");
  }
  if (link.revoked_at) return reject(410, "This quick meeting link has been revoked.");
  return { allowed: true };
}

export function checkQuickGuestAdmission(context: QuickMeetingAdmissionContext): QuickMeetingAdmissionDecision {
  const linkDecision = checkQuickMeetingLink(context.meeting, context.link, context.now);
  if (!linkDecision.allowed) return linkDecision;
  if (context.meeting.admission_locked && !context.identityAlreadyPresent && !context.returningParticipant) return reject(423, "The host has paused new guest admissions. Try again shortly.");
  if (!Number.isInteger(context.meeting.max_participants) || context.meeting.max_participants < 2 || context.meeting.max_participants > 4 || !Number.isInteger(context.participantCount) || context.participantCount < 0) {
    return reject(503, "The quick meeting room is not configured correctly.");
  }
  if (!context.identityAlreadyPresent && context.participantCount >= context.meeting.max_participants) {
    return reject(409, "This quick meeting is full. Ask the host to remove someone or increase its capacity.");
  }
  return { allowed: true };
}

export function canCreateQuickMeeting(isSuperAdmin: boolean, permissions: readonly string[]): boolean {
  return isSuperAdmin || permissions.includes("mtg_create");
}

export function normalizeQuickParticipantName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return clean.length >= 2 && clean.length <= 80 ? clean : null;
}

export function isQuickMeetingSessionId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

/** A request is scoped to its verified host. The existing unique room name makes
 * concurrent retries converge on one SQL record without storing a raw link. */
export async function quickCreationRoomName(ownerId: string, requestId: string): Promise<string> {
  if (!isQuickMeetingSessionId(requestId)) throw new Error("Invalid Quick Meeting request ID.");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`convay-quick-create-v1:${ownerId}:${requestId.toLowerCase()}`)));
  const hex = Array.from(digest.slice(0, 16), n => n.toString(16).padStart(2, "0"));
  hex[6] = ((parseInt(hex[6], 16) & 0x0f) | 0x40).toString(16);
  hex[8] = ((parseInt(hex[8], 16) & 0x3f) | 0x80).toString(16);
  const id = hex.join("");
  return `qmr-${id.slice(0,8)}-${id.slice(8,12)}-${id.slice(12,16)}-${id.slice(16,20)}-${id.slice(20)}`;
}

/** A departed attendance row cannot establish current provider presence. */
export function isCurrentQuickAttendance(
  row: { participant_kind: string; left_at: string | null } | undefined,
  kind: "host" | "guest",
): boolean {
  return !!row && row.participant_kind === kind && row.left_at === null;
}

/** A provider connection is provisional until SQL confirms attendance. */
export function quickProviderParticipantAllowed(input: {
  known: boolean;
  reserved: boolean;
  linkValid: boolean;
  removed: boolean;
  host: boolean;
  expectedHost: boolean;
  locked: boolean;
  joinedAt: number | string | bigint | undefined;
  now: number;
}): boolean {
  if (input.removed || (input.host && !input.expectedHost)) return false;
  if (input.known) return input.host ? input.expectedHost : input.linkValid;
  if (!input.reserved || (!input.host && !input.linkValid)) return false;
  if (input.locked && !input.host) return false;
  // LiveKit reports joinedAt in Unix seconds. Reject missing or future times.
  const seconds = Number(input.joinedAt);
  const age = input.now - seconds * 1000;
  return Number.isFinite(seconds) && seconds > 0 && age >= 0 && age < 30_000;
}
