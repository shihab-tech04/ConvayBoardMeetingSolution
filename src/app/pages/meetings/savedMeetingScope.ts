import { entityWorkspace } from "../../hooks/entityRecordScope";
import type { LiveWorkspaceSelection } from "../../utils/liveMeetingLink";

/** Fail closed on ambiguous route aliases. Existing route uses the saved
 * business meeting ID; record aliases must not shadow a different meeting. */
export function uniqueLiveWorkspaceMeeting<T extends {id: string; meeting_id: string}>(rows: readonly T[], routeId: string | undefined, selection: LiveWorkspaceSelection = {kind:"implicit"}): T | undefined {
  if (!routeId || selection.kind==="invalid") return undefined;
  const matches = rows.filter(row => (row.id === routeId || row.meeting_id === routeId) &&
    (selection.kind!=="explicit" || entityWorkspace(row)===selection.tenantId));
  return matches.length === 1 && matches[0].meeting_id === routeId && entityWorkspace(matches[0]) !== undefined ? matches[0] : undefined;
}

/** Do not combine the same business ID from another workspace, or let payload
 * tenant hints substitute for SQL transport metadata. */
export function liveWorkspaceRows<T extends object>(rows: readonly T[], tenant: string | null | undefined): T[] {
  return tenant === undefined ? [] : rows.filter(row => entityWorkspace(row) === tenant);
}

/** New company commands always require an exact scope receipt. Existing
 * ownerless legacy gateways may omit scope fields during coordinated release,
 * but a contradictory receipt is never accepted. */
export function verifyLiveScopeReceipt(value: unknown, expectedTenant?: string | null, expectedSession?: string): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Meeting scope readback unavailable.");
  }
  const row = value as Record<string, unknown>;
  if ((expectedTenant !== undefined && row.tenantId !== undefined && row.tenantId !== expectedTenant)
    || (expectedSession !== undefined && row.sessionId !== undefined && row.sessionId !== expectedSession)
    || (typeof expectedTenant === "string" && (!expectedSession || row.tenantId !== expectedTenant || row.sessionId !== expectedSession))) {
    throw new Error("Meeting readback belongs to another session or tenant.");
  }
}

/** Browser display drafts must be scoped by the verified SQL workspace and
 * authenticated actor. Never import old bare-ID drafts: their owner is unknown.
 * The old key is left untouched; authoritative server records are not changed. */
export function liveWorkspaceSessionKey(tenant: string | null | undefined, actorId: string, meetingId: string): string | undefined {
  if (tenant === undefined || !actorId || !meetingId) return undefined;
  return "bms.live.v2." + encodeURIComponent(JSON.stringify([tenant,actorId,meetingId]));
}
