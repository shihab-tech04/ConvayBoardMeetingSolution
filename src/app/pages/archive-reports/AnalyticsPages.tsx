import React from "react";
import { ScopedAnalyticsPage } from "./ScopedAnalyticsPage";

export function MeetingPerformanceAnalyticsPage() { return <ScopedAnalyticsPage report="meeting_performance" />; }
export function ParticipationAnalyticsPage() { return <ScopedAnalyticsPage report="participation" />; }
export function GovernanceReportPage() { return <ScopedAnalyticsPage report="governance" />; }
export function DecisionsActionsAnalyticsPage() { return <ScopedAnalyticsPage report="decisions_actions" />; }
export function FinancialResourceImpactPage() { return <ScopedAnalyticsPage report="financial_resource_impact" />; }
