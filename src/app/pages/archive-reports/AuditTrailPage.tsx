import React from "react";
import { GenPage } from "../../components/pages/GeneratedTablePage";
import type { PageCfg, FilterDef } from "../modulePageUtils";
import { fc, dg, BADGE, BASE_FILTERS } from "../modulePageUtils";
import { ROW_VIEW } from "../../data/modulePageConfigs";
import { hasAccess, useAccessSnapshot } from "../../services/supabase/convayAccess";
import { unverifiedAuditTrailView } from "./auditTrailEvidence";

const AUDIT_DRAWER_COLS = [
  dg("Event Summary", [
    { key: "audit_id", label: "Audit ID" },
    { key: "timestamp", label: "Timestamp" },
    { key: "actor_name", label: "Actor" },
    { key: "action", label: "Action", badge: true },
    { key: "status", label: "Result", badge: true },
  ]),
  dg("Target & Context", [
    { key: "entity_type", label: "Module / Entity" },
    { key: "entity_id", label: "Record Reference" },
    { key: "details", label: "Event Details" },
  ]),
];

export function AuditTrailPage() {
  const access = useAccessSnapshot();
  const canViewAudit = hasAccess("admin_audit_log", access);
  const evidence = unverifiedAuditTrailView();

  const filters: FilterDef[] = [
    ...BASE_FILTERS,
    {
      key: "action",
      label: "Action",
      type: "select",
      options: ["All Actions", "Created", "Updated", "Approved", "Rejected", "Archived", "Published"],
    },
  ];

  const dataLoading = !access.loaded;
  const dataError = !access.loaded
    ? null
    : !canViewAudit
      ? "Audit trail records require the admin_audit_log permission."
      : evidence.unavailableReason;

  const dataErrorTitle = !canViewAudit
    ? "Audit trail access denied"
    : "Tenant-wide audit trail unavailable";

  const cfg: PageCfg = {
    title: "Audit Trail",
    titleKey: "userActivityReport.title",
    desc: "Inspect immutable governance activity logs across meetings, agendas, decisions, resolutions, and user administration.",
    descKey: "userActivityReport.desc",
    cols: [
      fc("audit_id", "Audit ID"),
      fc("timestamp", "Timestamp"),
      fc("actor_name", "Actor"),
      fc("action", "Action"),
      fc("entity_type", "Module"),
      fc("entity_id", "Reference"),
      BADGE("status", "Status"),
    ],
    mobileCardMapping: {
      primary: "action",
      identifier: "audit_id",
      meta: ["actor_name", "entity_type", "entity_id"],
      status: "status",
      date: "timestamp",
    },
    filters,
    actions: ROW_VIEW,
    drawerTitle: "Audit Event Details",
    drawerCols: AUDIT_DRAWER_COLS,
    rows: [],
    dataLoading,
    dataError,
    dataErrorTitle,
    dataErrorDescription: dataError ?? undefined,
    searchPlaceholder: "Search audit events",
  };

  return <GenPage cfg={cfg} />;
}
