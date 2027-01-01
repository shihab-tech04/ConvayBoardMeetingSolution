import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { RoomServiceClient } from "npm:livekit-server-sdk@2.19.2";
import { checkOnlineAdmission, type OnlineMeeting, type OnlineLink, type OnlineSession } from "./admission.ts";
import { attendanceScope, verifyScopedReceipt } from "./scopedReceipt.ts";
import { checkLiveKitTenantScope, resolveLiveKitRoomIdentity, opaqueId, meetingLookupParams, uniqueSavedMeeting, relatedMeetingTenantFilter, checkAttendancePersistenceScope, type SavedMeetingRow, type SqlEntity } from "../convay-livekit/tenantScope.ts";

/**
 * Authenticated regular-meeting attendance gateway.
 * Only this server can translate verified LiveKit presence into an SQL command.
 * Browser requests NEVER select the actor or pass a service-role credential.
 */
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const allowedOrigins = new Set([
  "https://shihab-tech04.github.io", "http://localhost:5173", "http://127.0.0.1:5173",
]);
const identityRegex = /^[A-Za-z0-9_-]{1,180}$/;
const requestRegex = /^[A-Za-z0-9_-]{16,120}$/;
const statuses = new Set(["Not Joined", "Present", "Left", "Temporarily Away", "Excused", "Recused"]);
function headers(req: Request): Headers {
  const out = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store", Vary: "Origin" });
  const origin = req.headers.get("Origin");
  if (origin && allowedOrigins.has(origin)) out.set("Access-Control-Allow-Origin", origin);
  out.set("Access-Control-Allow-Headers", "authorization, apikey, content-type, x-client-info");
  out.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  return out;
}
function reply(req: Request, status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status, headers: headers(req) });
}
async function authorizedFetch<T>(path: string, jwt: string, init?: RequestInit): Promise<T> {
  const res = await fetch(SUPABASE_URL + path, {
    ...init,
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: "Bearer " + jwt,
      "Content-Type": "application/json", ...init?.headers },
    cache: "no-store",
  });
  if (!res.ok) throw new Error("Authorized account or registry read rejected (" + res.status + ").");
  return await res.json() as T;
}
async function entityRows<T>(entity: string, meetingId: string, meeting: SqlEntity<OnlineMeeting>, jwt: string): Promise<SqlEntity<T>[]> {
  const params = new URLSearchParams({
    select: "tenant_id,payload", tenant_id: relatedMeetingTenantFilter(meeting), entity_key: "eq." + entity,
    "payload->>meeting_id": "eq." + meetingId, limit: "1000",
  });
  return await authorizedFetch<SqlEntity<T>[]>(
    "/rest/v1/convay_entity_records?" + params.toString(), jwt);
}
async function savedMeeting(meetingId: string, jwt: string, expectedTenantId?: unknown): Promise<SavedMeetingRow | null> {
  const lookup = async (id: string) => uniqueSavedMeeting(await authorizedFetch<SavedMeetingRow[]>(
    "/rest/v1/convay_entity_records?" + meetingLookupParams(id, expectedTenantId).toString(), jwt), id, expectedTenantId);
  const row = await lookup(meetingId);
  if (!row) return null;
  const canonical = row.payload.meeting_id ?? row.payload.id!;
  if (canonical !== meetingId) {
    const canonicalRow = await lookup(canonical);
    if (!canonicalRow || canonicalRow.record_id !== row.record_id || canonicalRow.tenant_id !== row.tenant_id) {
      throw new Error("Ambiguous meeting identity");
    }
  }
  return row;
}
async function confirmedInLiveKit(meeting: SqlEntity<OnlineMeeting>, session: OnlineSession, meetingId: string, participantId: string): Promise<boolean> {
  const url = Deno.env.get("LIVEKIT_URL") ?? "";
  const key = Deno.env.get("LIVEKIT_API_KEY") ?? "";
  const secret = Deno.env.get("LIVEKIT_API_SECRET") ?? "";
  if (!/^wss:\/\/[a-z0-9.-]+(?::\d+)?\/?$/i.test(url) || !key || !secret) {
    throw new Error("Online meeting provider is not configured.");
  }
  // Use the same tenant- and recovered-session-aware identity as the token issuer.
  const room = await opaqueId("room", resolveLiveKitRoomIdentity(meeting, session, meetingId));
  const identity = await opaqueId("user", participantId);
  const liveKit = new RoomServiceClient(url.replace(/^wss:/i, "https:"), key, secret);
  const members = await liveKit.listParticipants(room);
  return members.some(member => member.identity === identity);
}
async function serviceRpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  if (!SERVICE_KEY) throw new Error("Attendance persistence is not configured.");
  const res = await fetch(SUPABASE_URL + "/rest/v1/rpc/" + name, {
    method: "POST", cache: "no-store",
    headers: { apikey: SERVICE_KEY, Authorization: "Bearer " + SERVICE_KEY,
      "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { code?: string };
    if (body.code === "40001" || body.code === "23505")
      throw new Error("Attendance changed. Refresh and retry.");
    if (body.code === "42501") throw new Error("Meeting attendance permission denied.");
    if (body.code === "23514" || body.code === "23503")
      throw new Error("Meeting attendance cannot be changed in its current state.");
    throw new Error("Server could not confirm attendance.");
  }
  return await res.json() as T;
}

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: headers(req) });
  if (req.method !== "POST") return reply(req, 405, { error: "Method not allowed." });
  const bearer = req.headers.get("Authorization") ?? "";
  if (!bearer.startsWith("Bearer ") || !SUPABASE_URL || !SUPABASE_ANON_KEY) {
    return reply(req, 401, { error: "A valid Convay sign-in is required." });
  }
  let request: {
    action?: unknown; meetingId?: unknown; participantId?: unknown;
    nextStatus?: unknown; expectedRevision?: unknown; requestId?: unknown;
    attendanceMode?: unknown; expectedSessionId?: unknown; expectedTenantId?: unknown;
  };
  try { request = await req.json(); }
  catch { return reply(req, 400, { error: "Invalid attendance request." }); }
  const { action, meetingId, participantId, nextStatus, expectedRevision, requestId, attendanceMode, expectedSessionId, expectedTenantId } = request;
  if ((action !== "readback" && action !== "commit")
    || typeof meetingId !== "string" || !identityRegex.test(meetingId)
    || typeof participantId !== "string" || !identityRegex.test(participantId)
    || (action === "commit" && (
      typeof nextStatus !== "string" || !statuses.has(nextStatus)
      || typeof requestId !== "string" || !requestRegex.test(requestId)
      || typeof expectedRevision !== "number" || !Number.isSafeInteger(expectedRevision)
      || expectedRevision < 0 || !["Online", "In-Person"].includes(String(attendanceMode))
    ))) {
    return reply(req, 400, { error: "Invalid attendance request." });
  }

  try {
    const jwt = bearer.slice("Bearer ".length).trim();
    const user = await authorizedFetch<{ id?: string }>("/auth/v1/user", jwt);
    if (!user.id) return reply(req, 401, { error: "Sign in to Convay." });
    const profileParams = new URLSearchParams({
      select: "user_id,account_status", user_id: "eq." + user.id, limit: "1",
    });
    const profile = await authorizedFetch<Array<{ account_status: string }>>(
      "/rest/v1/user_profiles?" + profileParams.toString(), jwt);
    if (profile.length !== 1 || profile[0].account_status !== "active") {
      return reply(req, 403, { error: "Your Convay account is not active." });
    }
    const access = await authorizedFetch<{ is_super_admin?: boolean; effective_permissions?: string[] }>(
      "/functions/v1/convay-access", jwt,
      { method: "POST", body: JSON.stringify({ action: "snapshot" }) });
    const permissions = access.effective_permissions ?? [];
    if (!access.is_super_admin && !permissions.includes("mtg_view")) {
      return reply(req, 403, { error: "You cannot view this meeting." });
    }
    const meetingRow = await savedMeeting(meetingId, jwt, expectedTenantId);
    if (!meetingRow) return reply(req, 404, { error: "Saved meeting unavailable." });
    const meeting = meetingRow.payload;
    const canonicalMeetingId = meeting.meeting_id ?? meeting.id ?? meetingId;
    const [linkRows, sessions] = await Promise.all([
      entityRows<OnlineLink>("bms.meetingParticipantLinks", canonicalMeetingId, meetingRow, jwt),
      entityRows<OnlineSession>("bms.liveSessions", canonicalMeetingId, meetingRow, jwt),
    ]);
    const scope = checkLiveKitTenantScope(meetingRow, [...linkRows, ...sessions]);
    if (!scope.allowed) return reply(req, scope.status, { error: scope.error });
    const links = linkRows.map(row => row.payload);
    const matching = links.filter(link =>
      link.meeting_id === canonicalMeetingId && link.user_id === participantId);
    if (matching.length !== 1) {
      return reply(req, 403, { error: "Participant is not registered in this meeting." });
    }
    const actorIsSelf = participantId === user.id;
    const hasAttendancePermission = access.is_super_admin === true
      || permissions.includes("mtg_attendance");
    if (!actorIsSelf && !hasAttendancePermission) {
      return reply(req, 403, { error: "Attendance management permission required." });
    }
    if (actorIsSelf && !hasAttendancePermission
      && !permissions.includes("mtg_join")) {
      return reply(req, 403, { error: "Meeting join permission required." });
    }
    // The SQL attendance RPC rejects duplicate active/paused sessions.
    // Reject before contacting LiveKit rather than selecting an arbitrary row.
    const activeSessions = sessions.filter(s => s.payload.session_status === "active" || s.payload.session_status === "paused");
    if (activeSessions.length !== 1) {
      return reply(req, 409, { error: "Meeting session state is inconsistent." });
    }
    const session = activeSessions[0].payload;
    if (!session || !["active", "paused"].includes(session.session_status ?? "")) {
      return reply(req, 409, { error: "This meeting is not in an active session." });
    }
    if (session.meeting_id && session.meeting_id !== canonicalMeetingId) {
      return reply(req, 409, { error: "The online session does not match this meeting." });
    }
    if (session.reopen_started_at && (!session.id || !/^SES-[A-Za-z0-9_-]+-R[0-9]+$/.test(session.id))) {
      return reply(req, 409, { error: "Recovered meeting session identity is invalid." });
    }
    const attendanceContext = attendanceScope(
      meetingRow.tenant_id, session.id, expectedSessionId, expectedTenantId, action,
    );
    if (meeting.mode && meeting.meeting_mode && meeting.mode !== meeting.meeting_mode) {
      return reply(req, 409, { error: "Saved meeting mode is inconsistent. Refresh the meeting." });
    }
    const serverMode = meeting.mode ?? meeting.meeting_mode;
    const onlineMode = serverMode === "Hybrid" || serverMode === "Virtual";
    if (onlineMode && actorIsSelf && (action === "commit" && attendanceMode === "Online")) {
      const decision = checkOnlineAdmission({
        meeting, session, links, userId: user.id,
        isSuperAdmin: access.is_super_admin === true,
        permissions,
      });
      if (!decision.allowed) {
        return reply(req, decision.status, { error: decision.error });
      }
    }
    // Company writes and provider calls must follow affirmative SQL scope and
    // release readback. Do not use a legacy RPC if scope proof is unavailable.
    const companyRead = attendanceContext
      ? verifyScopedReceipt(await serviceRpc<Record<string, unknown>>("convay_read_live_attendance_scoped", {
          p_actor_id: user.id, p_meeting_id: canonicalMeetingId, p_participant_id: participantId,
          p_tenant_id: attendanceContext.tenantId, p_session_id: attendanceContext.sessionId,
        }), attendanceContext, canonicalMeetingId, participantId)
      : null;
    const persistence = checkAttendancePersistenceScope(meetingRow, attendanceContext ? {
      meetingId: canonicalMeetingId, sessionId: attendanceContext.sessionId, participantId, receipt: companyRead,
    } : undefined);
    if (!persistence.allowed) return reply(req, persistence.status, { error: persistence.error });
    if (action === "readback") {
      if (companyRead) return reply(req, 200, companyRead);
      const result = await serviceRpc<Record<string, unknown>>("convay_read_live_attendance", {
        p_actor_id: user.id, p_meeting_id: canonicalMeetingId, p_participant_id: participantId,
      });
      return reply(req, 200, result);
    }

    let providerVerified = false;
    if (attendanceMode === "Online" && nextStatus === "Present") {
      providerVerified = await confirmedInLiveKit(meetingRow, session, canonicalMeetingId, participantId);
      if (!providerVerified) {
        return reply(req, 409, { error: "Connect to the LiveKit room before recording attendance." });
      }
    }
    const result = await serviceRpc<Record<string, unknown>>(
      attendanceContext ? "convay_commit_live_attendance_scoped" : "convay_commit_live_attendance", {
      p_actor_id: user.id, p_meeting_id: canonicalMeetingId, p_participant_id: participantId,
      ...(attendanceContext ? { p_tenant_id: attendanceContext.tenantId, p_session_id: attendanceContext.sessionId } : {}),
      p_next_status: nextStatus, p_expected_revision: expectedRevision,
      p_request_id: requestId, p_provider_confirmed: providerVerified,
      p_attendance_mode: attendanceMode,
    });
    return reply(req, 200, attendanceContext
      ? verifyScopedReceipt(result, attendanceContext, canonicalMeetingId, participantId, attendanceMode as "Online" | "In-Person") : result);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "Unable to confirm attendance.";
    const status = /permission|denied|cannot view/i.test(message) ? 403
      : /changed|current state|not in an active session|Connect to/i.test(message) ? 409 : 502;
    console.error("convay-attendance request rejected", message);
    return reply(req, status, { error: message });
  }
});
