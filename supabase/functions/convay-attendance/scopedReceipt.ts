/** Scope values are preconditions from persisted data, never authorization grants. */
const idPattern = /^[A-Za-z0-9_-]{1,180}$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type AttendanceScope = { tenantId: string; sessionId: string } | null;

export function attendanceScope(
  tenantId: unknown, actualSessionId: unknown, expectedSessionId: unknown,
  expectedTenantId: unknown, action: "readback" | "commit",
): AttendanceScope {
  if (tenantId !== null && (typeof tenantId !== "string" || !uuidPattern.test(tenantId))) {
    throw new Error("Meeting company authorization denied.");
  }
  if (expectedTenantId !== undefined && expectedTenantId !== tenantId) {
    throw new Error("Meeting company authorization denied.");
  }
  if (tenantId === null && expectedSessionId === undefined) return null;
  if (typeof actualSessionId !== "string" || !idPattern.test(actualSessionId)
      || typeof expectedSessionId !== "string" || !idPattern.test(expectedSessionId)
      || actualSessionId !== expectedSessionId) {
    throw new Error("Live session changed. Reconnect before retrying.");
  }
  if (tenantId === null) return null;
  if (action === "commit" && expectedTenantId === undefined) {
    throw new Error("Meeting company authorization denied.");
  }
  return { tenantId, sessionId: actualSessionId };
}

export function verifyScopedReceipt(
  value: unknown, scope: Exclude<AttendanceScope, null>, meetingId: string,
  participantId: string, expectedMode?: "Online" | "In-Person",
): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Attendance scope readback unavailable.");
  }
  const row = value as Record<string, unknown>;
  if (row.tenantId !== scope.tenantId || row.sessionId !== scope.sessionId
      || row.meetingId !== meetingId || row.participantId !== participantId) {
    throw new Error("Attendance scope changed. Reconnect before retrying.");
  }
  if (expectedMode !== undefined && row.attendanceMode !== expectedMode) {
    throw new Error("Attendance mode readback differs from the requested command.");
  }
  return row;
}
