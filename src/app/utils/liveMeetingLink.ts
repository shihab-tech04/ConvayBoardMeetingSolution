import { entityWorkspace } from "../hooks/entityRecordScope";

/**
 * LiveKit is issued by this application's authenticated Edge gateway.
 * Meeting links are ordinary same-origin navigation, not meeting credentials.
 */
export type LiveMeetingEntryRoute = "join_meeting" | "start_meeting" | "resume_meeting";
export type LiveWorkspaceSelection =
  | { kind: "implicit" }
  | { kind: "explicit"; tenantId: string | null }
  | { kind: "invalid" };
const workspaceUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** URL scope is a selector, never a credential. A malformed/repeated selector
 * may not silently broaden to a different workspace. */
export function parseLiveWorkspaceSelection(params: URLSearchParams): LiveWorkspaceSelection {
  const values = params.getAll("workspace");
  if (!values.length) return {kind:"implicit"};
  if (values.length !== 1) return {kind:"invalid"};
  if (values[0] === "legacy") return {kind:"explicit",tenantId:null};
  if (workspaceUuid.test(values[0])) return {kind:"explicit",tenantId:values[0].toLowerCase()};
  return {kind:"invalid"};
}
export function savedLiveWorkspaceSelection(record: object): LiveWorkspaceSelection {
  const tenantId=entityWorkspace(record);
  return tenantId === undefined ? {kind:"invalid"} : {kind:"explicit",tenantId};
}

export function liveMeetingRoute(
  meetingId: string,
  entry: LiveMeetingEntryRoute = "join_meeting",
  workspace?: string | null,
): string | null {
  const id = String(meetingId ?? "").trim();
  if (!id || (workspace !== undefined && workspace !== null && !workspaceUuid.test(workspace))) return null;
  const params=new URLSearchParams({entry});
  if(workspace!==undefined) params.set("workspace",workspace===null?"legacy":workspace.toLowerCase());
  return `/meetings/${encodeURIComponent(id)}/live?${params.toString()}`;
}

/** The only invitation URL uses the saved SQL meeting ID and deployed basename. */
export function liveMeetingUrl(
  meetingId: string,
  origin = typeof window === "undefined" ? "" : window.location.origin,
  basePath = import.meta.env.BASE_URL || "/",
  workspace?: string | null,
): string | null {
  const path = liveMeetingRoute(meetingId,"join_meeting",workspace);
  if (!path || !origin) return null;
  const baseParts = String(basePath).split("/").filter(Boolean);
  try {
    const url = new URL(`/${[...baseParts, path.slice(1)].join("/")}`, origin);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

export function liveMeetingInvitation(
  meetingId: string,
  origin?: string,
  basePath?: string,
  workspace?: string | null,
): string | null {
  const link = liveMeetingUrl(meetingId, origin, basePath, workspace);
  return link ? [
    "Join your LiveKit board meeting securely through Convay.",
    "Sign in with your authorized account.",
    `Meeting: ${meetingId}`,
    `Join: ${link}`,
    "Access is subject to invitation, publication and meeting permissions.",
  ].join(String.fromCharCode(10)) : null;
}


type MeetingIdentityRow = object & {id?: unknown; meeting_id?: unknown};
/** Resolve a selected table row against fresh RLS-visible registry records.
 * Missing metadata permits only a unique exact saved record, never a bare
 * business-ID alias or arbitrary first match. */
export function selectedLiveMeetingRoute(row: MeetingIdentityRow, records: readonly MeetingIdentityRow[], entry: LiveMeetingEntryRoute): string | null {
  const id=row.id, mid=row.meeting_id ?? id;
  if(typeof id!=="string" || !id.trim() || typeof mid!=="string" || !mid.trim()) return null;
  const scope=entityWorkspace(row);
  const matches=records.filter(record=>record.id===id && (record.meeting_id??record.id)===mid &&
    (scope===undefined || entityWorkspace(record)===scope));
  if(matches.length!==1) return null;
  const actual=entityWorkspace(matches[0]);
  return actual===undefined ? null : liveMeetingRoute(mid,entry,actual);
}
export function savedLiveMeetingUrl(record: MeetingIdentityRow, origin?: string, basePath?: string): string | null {
  const mid=record.meeting_id ?? record.id;
  const scope=entityWorkspace(record);
  return typeof mid==="string" && scope!==undefined ? liveMeetingUrl(mid,origin,basePath,scope) : null;
}
