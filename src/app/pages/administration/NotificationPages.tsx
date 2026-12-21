import React from "react";
/**
 * Notification administration pages:
 *  - NotificationRulesPage
 *  - MessageTemplatesPage
 *  - DeliveryLogsPage
 */
import { Download, RefreshCw } from "lucide-react";
import { GenPage } from "../../components/pages/GeneratedTablePage";
import type { PageCfg, TableRow, KpiDef, ColDef } from "../modulePageUtils";
import { fc, BADGE, BASE_FILTERS, dg } from "../modulePageUtils";
import { ROW_VIEW } from "../../data/modulePageConfigs";
import { CommunicationTemplateManager } from "./CommunicationTemplateManager";
import { NotificationRuleManager } from "./NotificationRuleManager";

/**
 * NI-03 — Delivery logs must come from server-authoritative, provider-backed
 * audit events. The admin page has no verified delivery journal connection yet.
 * Do not show generated recipients, delivery timestamps, or success metrics.
 */
const deliveryLogRows: TableRow[] = [];

// ─── Drawer schemas ───────────────────────────────────────────────────────────

const DELIVERY_LOG_DRAWER_COLS: ColDef[] = [
  dg("Delivery Event", [
    { key: "log_id",        label: "Log ID" },
    { key: "rule_name",     label: "Notification Rule" },
    { key: "template_name", label: "Template Used" },
    { key: "channel",       label: "Channel" },
    { key: "status",        label: "Delivery Status", badge: true },
  ]),
  dg("Recipient", [
    { key: "recipient",  label: "Recipient" },
    { key: "subject",    label: "Subject" },
    { key: "committee",  label: "Governance Body" },
  ]),
  dg("Delivery Timeline", [
    { key: "sent_at",       label: "Sent At" },
    { key: "delivered_at",  label: "Delivered At" },
    { key: "retry_count",   label: "Retry Count" },
    { key: "error_message", label: "Error Detail" },
  ]),
];

// ─── Pages ────────────────────────────────────────────────────────────────────

export function NotificationRulesPage() {
  return <NotificationRuleManager />;
}

export function MessageTemplatesPage() {
  return <CommunicationTemplateManager surface="notifications" />;
}

export function DeliveryLogsPage() {
  const kpis: KpiDef[] = [
    { label: "Delivery evidence", value: "Unverified", tone: "warning" },
  ];

  const cfg: PageCfg = {
    title: "Delivery Logs",
    desc:  "Provider-backed delivery logs are not connected. Delivery outcomes and retry records remain unverified; no simulated deliveries are shown.",
    cols: [
      fc("log_id",        "Log ID"),
      fc("rule_name",     "Notification Rule"),
      fc("channel",       "Channel"),
      fc("recipient",     "Recipient"),
      fc("sent_at",       "Sent At"),
      fc("delivered_at",  "Delivered At"),
      fc("retry_count",   "Retries"),
      BADGE("status",     "Status"),
    ],
    mobileCardMapping: {
      primary:    "recipient",
      identifier: "log_id",
      meta:       ["rule_name", "channel", "sent_at"],
      status:     "status",
      date:       "sent_at",
    },
    filters:      BASE_FILTERS,
    actions:      ROW_VIEW,
    drawerTitle:  "Delivery Log Details",
    drawerCols:   DELIVERY_LOG_DRAWER_COLS,
    drawerActions: [
      { id: "retry",     label: "Retry Delivery",  icon: RefreshCw,   color: "#3b82f6", enabled: false, disabledReason: "No authenticated provider retry operation is configured." },
      { id: "download",  label: "Export Log",      icon: Download,    color: "#6b7280", enabled: false, disabledReason: "No verified delivery records are available to export." },
    ],
    rows:      deliveryLogRows,
    kpis,
    searchPlaceholder: "Search delivery logs",
  };

  return <GenPage cfg={cfg} />;
}
