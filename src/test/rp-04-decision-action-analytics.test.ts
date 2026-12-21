import { describe, expect, it } from "vitest";
import { countOverdueActions, isActionClosed, todayInLocalTime } from "../app/pages/archive-reports/actionRegisterView";
import { ANALYTICS_PRESENTATION, reportFilters, reportKpis, reportDrawer } from "../app/pages/archive-reports/analyticsPresentation";
import type { ReportResult } from "../app/pages/archive-reports/scopedAnalytics";

describe("RP-04 decisions and actions analytics", () => {
  it("retains terminal and local-date rules", () => {
    expect(isActionClosed({ implementation_status: "Closed" })).toBe(true);
    expect(countOverdueActions([{ due_date: "2026-11-01", approval_status: "Cancelled", implementation_status: "In Progress" },
      { due_date: "2026-11-01", implementation_status: "Closed" }, { due_date: "2026-11-01", implementation_status: "In Progress" }], "2026-11-20")).toBe(1);
    expect(todayInLocalTime(new Date(2026, 10, 20))).toBe("2026-11-20");
  });
  it("uses filtered server counts and excludes financial fields from decision-only details", () => {
    const data = { total: 4, metrics: { actions: 6, implemented: 2, overdue: 1 } } as ReportResult;
    expect(reportKpis("decisions_actions", data).map(k => k.value)).toEqual(["4", "6", "2", "1"]);
    expect(reportFilters("decisions_actions").map(f => f.key)).toContain("decision_owner");
    const keys = reportDrawer(ANALYTICS_PRESENTATION.decisions_actions).flatMap(c => c.type === "col" ? [c.col.key] : c.group.cols.map(x => x.key));
    expect(keys).not.toContain("financial_impact");
  });
});
