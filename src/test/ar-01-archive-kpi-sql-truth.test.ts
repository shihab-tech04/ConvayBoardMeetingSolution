import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const page = readFileSync("src/app/pages/archive-reports/MeetingArchivePage.tsx", "utf8");
const sql = readFileSync("supabase/migrations/20261221194000_convay_scoped_meeting_archive.sql", "utf8");
describe("AR-01 Meeting Archive SQL-backed summary truth", () => {
  it("uses an authorized scoped SQL projection and only archived states", () => {
    expect(page).toContain("collectMeetingArchive(chosen.tenant_id");
    for (const status of ["Completed", "Archived", "Minutes Approved", "Awaiting Minutes", "Closed"]) expect(sql).toContain("'" + status + "'");
    expect(sql).toContain("convay_private.tenant_member_active(p_tenant_id)");
    expect(sql).toContain("convay_private.registry_authorized('bms.meetings','read')");
  });
  it("does not present zero KPIs as a successful read before SQL resolves", () => {
    expect(page).toContain("kpis: result ? [");
    expect(page).toContain("dataError: visible?.error ?? null");
    expect(page).toContain("onDataRetry: () => setRetry");
    expect(page).toContain("tableRefreshing:");
  });
  it("preserves the archive table, navigation, labels, drawer and mobile mapping", () => {
    for (const field of ["Archived Meetings", "Awaiting Minutes", "Completed", "Minutes Approved",
      "meeting_title", "committee", "meeting_date", "chairperson", "participant_count", "approval_status", "meeting_id"])
      expect(page).toContain(field);
    expect(page).toContain("mobileCardMapping:");
    expect(page).toContain("buildMeetingRegisterFilters([])");
    expect(page).toContain("drawerCols: MEETING_DRAWER_COLS");
    expect(page).toContain('id: "view_record"');
    expect(page).toContain("navigate(archiveRecordPath(row.id ?? row.meeting_id))");
  });
});
