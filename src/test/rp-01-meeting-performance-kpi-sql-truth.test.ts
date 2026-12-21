import { describe, expect, it } from "vitest";
import { ANALYTICS_PRESENTATION, reportDrawer, reportFilters, reportKpis } from "../app/pages/archive-reports/analyticsPresentation";
import type { ReportResult } from "../app/pages/archive-reports/scopedAnalytics";

const result = { total: 4, metrics: { completed: 2, scheduled: 1, cancelled: 1, quorum_met: 1 } } as ReportResult;
describe("RP-01 meeting performance presentation", () => {
  it("uses filtered server metrics and recorded quorum", () => {
    expect(reportKpis("meeting_performance", result).map(k => [k.label, k.value])).toEqual([
      ["Total Meetings", "4"], ["Completed", "2"], ["Scheduled", "1"], ["Cancelled", "1"], ["Quorum Met", "1"],
    ]);
    expect(ANALYTICS_PRESENTATION.meeting_performance.cols.flatMap(c => c.type === "col" ? [c.col.key] : []))
      .toContain("quorum_observed");
  });
  it("retains meeting filters and excludes access links from report details", () => {
    expect(reportFilters("meeting_performance").map(f => f.key)).toEqual([
      "body_scope", "meeting_type", "committee", "meeting_year", "approval_status", "from", "to",
    ]);
    const keys = reportDrawer(ANALYTICS_PRESENTATION.meeting_performance).flatMap(c => c.type === "col" ? [c.col.key] : c.group.cols.map(x => x.key));
    expect(keys).toContain("meeting_id"); expect(keys).not.toContain("virtual_link");
  });
});
