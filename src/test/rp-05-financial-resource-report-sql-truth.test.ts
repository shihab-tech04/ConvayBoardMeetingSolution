import { describe, expect, it } from "vitest";
import { hasReportableFinancialImpact } from "../app/pages/archive-reports/financialImpactReportView";
import { ANALYTICS_PRESENTATION, reportDrawer, reportKpis } from "../app/pages/archive-reports/analyticsPresentation";
import type { ReportResult } from "../app/pages/archive-reports/scopedAnalytics";

describe("RP-05 financial and resource impact", () => {
  it("retains real impact values and rejects absent values", () => {
    for (const v of ["৳50,000,000", "0", "BDT 1500", " Resource allocation "]) expect(hasReportableFinancialImpact(v)).toBe(true);
    for (const v of [undefined, null, 0, false, "", " ", "N/A", " n/a "]) expect(hasReportableFinancialImpact(v)).toBe(false);
  });
  it("preserves financial display without inventing accounting totals", () => {
    const data = { total: 3, metrics: { implemented: 1 } } as ReportResult;
    expect(reportKpis("financial_resource_impact", data).map(k => [k.label, k.value])).toEqual([
      ["Decisions with Financial Impact", "3"], ["Implemented", "1"], ["Pending Implementation", "2"],
    ]);
    const presentation = ANALYTICS_PRESENTATION.financial_resource_impact;
    expect(presentation.cols.flatMap(c => c.type === "col" ? [c.col.key] : [])).toContain("financial_impact");
    expect(reportDrawer(presentation).flatMap(c => c.type === "col" ? [c.col.key] : c.group.cols.map(x => x.key))).toContain("financial_impact");
  });
});
