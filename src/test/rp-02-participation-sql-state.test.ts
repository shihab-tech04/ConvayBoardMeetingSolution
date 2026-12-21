import { describe, expect, it } from "vitest";
import { ANALYTICS_PRESENTATION, reportFilters, reportKpis } from "../app/pages/archive-reports/analyticsPresentation";
import type { ReportResult } from "../app/pages/archive-reports/scopedAnalytics";

describe("RP-02 participation report", () => {
  it("uses recorded counts and excludes unverified meetings from the average", () => {
    const data = { total: 4, metrics: { participants: 6, unknown_participation: 1, in_person: 2, virtual: 1 } } as ReportResult;
    expect(reportKpis("participation", data).map(k => k.value)).toEqual(["4", "6", "2", "2", "1"]);
    expect(reportKpis("participation", { ...data, metrics: { ...data.metrics, unknown_participation: 4 } })[2].value).toBe("Unverified");
  });
  it("offers mode and date filters and displays recorded quorum", () => {
    expect(reportFilters("participation").map(f => f.key)).toContain("mode");
    expect(ANALYTICS_PRESENTATION.participation.cols.flatMap(c => c.type === "col" ? [c.col.key] : [])).toContain("quorum_observed");
  });
});
