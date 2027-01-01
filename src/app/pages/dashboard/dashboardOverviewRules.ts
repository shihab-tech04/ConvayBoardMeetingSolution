/**
 * HM-01 overview rules.
 *
 * Board meeting dates are stored as ISO calendar dates (YYYY-MM-DD).
 * UTC serialization of a browser-local date shifts "today" before 06:00 in
 * Bangladesh, making due-today meetings disappear from the overview.
 * Keep date arithmetic in the user's local calendar, including DST days.
 */
function calendarKey(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function dashboardCalendarWindow(now: Date): { today: string; weekEnd: string } {
  const localMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const inSevenCalendarDays = new Date(
    localMidnight.getFullYear(), localMidnight.getMonth(), localMidnight.getDate() + 7,
  );
  return { today: calendarKey(localMidnight), weekEnd: calendarKey(inSevenCalendarDays) };
}

/**
 * HM-03: compare completed-action timestamps in the same local calendar as
 * dashboardCalendarWindow. A database UTC/offset timestamp represents an
 * instant; a bare date represents a calendar day and must never shift zones.
 */
export function dashboardRecordCalendarMonth(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const key = value.trim();
  const day = /^(\d{4}-\d{2}-\d{2})(?:$|[T ]\d{2}:\d{2})/.exec(key);
  if (!day) return null;
  const normalized = new Date(day[1] + "T00:00:00.000Z");
  // Reject impossible dates (Date may normalize Feb 30 into March).
  if (!Number.isFinite(normalized.getTime()) || normalized.toISOString().slice(0, 10) !== day[1]) {
    return null;
  }
  if (key === day[1]) return day[1].slice(0, 7);
  // Supabase/Postgres supplies ISO timestamps (including timezone offsets).
  // Legacy timezone-less ISO date-times use the browser's local calendar.
  const timestamp = new Date(key);
  return Number.isFinite(timestamp.getTime()) ? calendarKey(timestamp).slice(0, 7) : null;
}

/** Preparing minutes is follow-up work, not an approval waiting for a reviewer. */
export function isMeetingApprovalPending(status: unknown): boolean {
  return status === "Pending Approval" || status === "Awaiting Approval";
}
