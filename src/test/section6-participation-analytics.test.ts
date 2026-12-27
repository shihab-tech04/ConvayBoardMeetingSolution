import React from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  ANALYTICS_PRESENTATION,
  reportDrawer,
  reportFilters,
  reportKpis,
} from "../app/pages/archive-reports/analyticsPresentation";
import { reportCsv } from "../app/pages/archive-reports/analyticsOutput";
import { StatusBadge } from "../app/components/badges/StatusBadge";
import type { ReportResult } from "../app/pages/archive-reports/scopedAnalytics";

describe("Section 6: PR #454 participation attendance projection & Section 6 reporting", () => {
  it("projects PR #454 recorded present/away and unverified fields into participation table, drawer, mobile cards, and CSV", () => {
    const presentation = ANALYTICS_PRESENTATION.participation;
    const colKeys = presentation.cols.flatMap((c) => (c.type === "col" ? [c.col.key] : []));

    expect(colKeys).toContain("participant_count");
    expect(colKeys).toContain("attendance_status");
    expect(colKeys).toContain("current_present_count");
    expect(colKeys).toContain("current_away_count");
    expect(colKeys).toContain("attendance_history_status");
    expect(colKeys).toContain("recorded_present_people");
    expect(colKeys).toContain("recorded_away_people");
    expect(colKeys).toContain("quorum_observed");

    const drawerKeys = reportDrawer(presentation).flatMap((c) =>
      c.type === "col" ? [c.col.key] : c.group.cols.map((x) => x.key),
    );
    expect(drawerKeys).toContain("attendance_status");
    expect(drawerKeys).toContain("current_present_count");
    expect(drawerKeys).toContain("current_away_count");
    expect(drawerKeys).toContain("current_left_count");
    expect(drawerKeys).toContain("current_not_joined_count");
    expect(drawerKeys).toContain("current_excused_count");
    expect(drawerKeys).toContain("current_recused_count");
    expect(drawerKeys).toContain("attendance_history_status");
    expect(drawerKeys).toContain("recorded_present_people");
    expect(drawerKeys).toContain("recorded_away_people");
    expect(drawerKeys).not.toContain("virtual_link");

    const csv = reportCsv(presentation.cols, [
      {
        id: "m1",
        meeting_title: "Q4 Board",
        committee: "Board of Directors",
        meeting_date: "2026-12-20",
        mode: "Virtual",
        participant_count: "10",
        attendance_status: "Recorded",
        current_present_count: 8,
        current_away_count: 1,
        attendance_history_status: "Unverified",
        recorded_present_people: "Unverified",
        recorded_away_people: "Unverified",
        quorum_observed: "Met",
        approval_status: "Completed",
      },
    ]);

    expect(csv).toContain('"Attendance"');
    expect(csv).toContain('"Present"');
    expect(csv).toContain('"Away"');
    expect(csv).toContain('"Recorded"');
    expect(csv).toContain('"Unverified"');
  });

  it("retains existing participation KPI and filter behavior without fabricated zeros", () => {
    const result = {
      total: 3,
      metrics: { participants: 12, unknown_participation: 1, in_person: 1, virtual: 2 },
    } as ReportResult;
    expect(reportKpis("participation", result).map((k) => k.value)).toEqual(["3", "12", "6", "1", "2"]);
    expect(reportFilters("participation").map((f) => f.key)).toContain("mode");
  });

  it("renders Recorded and Unverified attendance badges accurately", () => {
    render(
      React.createElement(
        "div",
        null,
        React.createElement(StatusBadge, { value: "Recorded" }),
        React.createElement(StatusBadge, { value: "Unverified" }),
      ),
    );
    expect(screen.getByText("Recorded").className).toContain("badge-success");
    expect(screen.getByText("Unverified").className).toContain("badge-neutral");
  });
});
