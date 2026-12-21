import { describe, expect, it } from "vitest";
import { buildGovernanceReportFilters } from "../app/pages/archive-reports/governanceReportView";
import { ANALYTICS_PRESENTATION, reportFilters, reportKpis } from "../app/pages/archive-reports/analyticsPresentation";
import type { ReportResult } from "../app/pages/archive-reports/scopedAnalytics";

describe("RP-03 governance report", () => {
  it("deduplicates actual governance dimensions", () => {
    const filters = buildGovernanceReportFilters([{ body_type: "Board", chairperson: "A", status: "Active" },
      { body_type: " board ", chairperson: "A", status: " " }]);
    expect(filters.map(f => f.options)).toEqual([["All", "Board"], ["All", "A"], ["All", "Active"]]);
    expect(reportFilters("governance").map(f => f.key)).toEqual(["body_scope", "body_type", "chairperson", "status", "from", "to"]);
  });
  it("uses scoped server counts for meetings and adopted resolutions", () => {
    const data = { total: 2, metrics: { active: 1, meetings_held: 5, resolutions_passed: 3 } } as ReportResult;
    expect(reportKpis("governance", data).map(k => k.value)).toEqual(["2", "1", "5", "3"]);
    expect(ANALYTICS_PRESENTATION.governance.cols.flatMap(c => c.type === "col" ? [c.col.key] : []))
      .toEqual(expect.arrayContaining(["meetings_held", "resolutions_passed", "status"]));
  });
});
