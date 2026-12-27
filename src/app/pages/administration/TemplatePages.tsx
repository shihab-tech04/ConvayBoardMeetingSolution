import React from "react";
/**
 * Template administration pages:
 *  - MeetingAgendaTemplatesPage
 *  - MinutesResolutionTemplatesPage
 *  - DocumentTemplatesPage
 *  - CommunicationTemplatesPage
 */
import {
  Pencil, Copy, Archive, Download, Eye,
  CheckCircle, Pause, Send, Play,
} from "lucide-react";
import { GenPage } from "../../components/pages/GeneratedTablePage";
import type { PageCfg, ColDef } from "../modulePageUtils";
import { fc, BADGE, BASE_FILTERS, dg } from "../modulePageUtils";
import { ROW_VIEW } from "../../data/modulePageConfigs";
import { TEMPLATE_DRAWER_COLS } from "../boardMeetingDrawerSchemas";
import { unverifiedMeetingAgendaTemplatesView } from "./meetingAgendaTemplatesEvidence";
import { unverifiedMinutesResolutionTemplatesView } from "./minutesResolutionTemplatesEvidence";
import { unverifiedDocumentTemplatesView } from "./documentTemplatesEvidence";
import { CommunicationTemplateManager } from "./CommunicationTemplateManager";
import { GovernedContentTemplatePanel } from "./GovernedContentTemplatePanel";

const DOC_TEMPLATE_DRAWER_COLS: ColDef[] = [
  dg("Template", [
    { key: "template_id",    label: "Template ID" },
    { key: "template_name",  label: "Template Name" },
    { key: "template_type",  label: "Type" },
    { key: "category",       label: "Category" },
    { key: "status",         label: "Status", badge: true },
    { key: "description",    label: "Description" },
  ]),
  dg("Scope", [
    { key: "committee",    label: "Governance Body" },
    { key: "meeting_type", label: "Meeting Type" },
    { key: "language",     label: "Language" },
    { key: "file_format",  label: "File Format" },
  ]),
  dg("Version", [
    { key: "version",     label: "Version" },
    { key: "created_by",  label: "Created By" },
    { key: "created_at",  label: "Created At" },
    { key: "updated_at",  label: "Last Updated" },
  ]),
];

// ─── Pages ────────────────────────────────────────────────────────────────────

export function MeetingAgendaTemplatesPage() {
  const evidence = unverifiedMeetingAgendaTemplatesView();

  const cfg: PageCfg = {
    title: "Meeting & Agenda Templates",
    desc:  "Manage reusable meeting agenda templates for different governance bodies and meeting types.",
    cols: [
      fc("template_id",   "Template ID"),
      fc("template_name", "Template Name"),
      fc("committee",     "Governance Body"),
      fc("meeting_type",  "Meeting Type"),
      fc("language",      "Language"),
      fc("version",       "Version"),
      BADGE("status",     "Status"),
    ],
    mobileCardMapping: {
      primary:    "template_name",
      identifier: "template_id",
      meta:       ["committee", "meeting_type", "language"],
      status:     "status",
    },
    filters:      BASE_FILTERS,
    actions:      ROW_VIEW,
    drawerTitle:  "Agenda Template Details",
    drawerCols:   TEMPLATE_DRAWER_COLS,
    drawerActions: [
      { id: "edit",       label: "Edit Template",  icon: Pencil,      color: "#3b82f6" },
      { id: "preview",    label: "Preview",        icon: Eye,         color: "#8b5cf6" },
      { id: "activate",   label: "Activate",       icon: CheckCircle, color: "#22c55e" },
      { id: "duplicate",  label: "Duplicate",      icon: Copy,        color: "#6b7280" },
      { id: "download",   label: "Download",       icon: Download,    color: "#6b7280" },
      { id: "archive",    label: "Archive",        icon: Archive,     color: "#ef4444" },
    ],
    rows:      evidence.rows,
    dataError: evidence.unavailableReason,
    dataErrorTitle: "Meeting and agenda templates are unavailable",
    dataErrorDescription: evidence.unavailableReason,
    entryBtn:  "Create Agenda Template",
    searchPlaceholder: "Search agenda templates",
  };

  return <GenPage cfg={cfg} />;
}

export function MinutesResolutionTemplatesPage() {
  const evidence = unverifiedMinutesResolutionTemplatesView();

  const cfg: PageCfg = {
    title: "Minutes & Resolution Templates",
    desc:  "Manage standardised templates for meeting minutes, resolutions, and related governance documents.",
    cols: [
      fc("template_id",   "Template ID"),
      fc("template_name", "Template Name"),
      fc("template_type", "Type"),
      fc("committee",     "Governance Body"),
      fc("language",      "Language"),
      fc("version",       "Version"),
      BADGE("status",     "Status"),
    ],
    mobileCardMapping: {
      primary:    "template_name",
      identifier: "template_id",
      meta:       ["template_type", "committee", "language"],
      status:     "status",
    },
    filters:      BASE_FILTERS,
    actions:      ROW_VIEW,
    drawerTitle:  "Minutes Template Details",
    drawerCols:   TEMPLATE_DRAWER_COLS,
    drawerActions: [
      { id: "edit",      label: "Edit Template",  icon: Pencil,      color: "#3b82f6" },
      { id: "preview",   label: "Preview",        icon: Eye,         color: "#8b5cf6" },
      { id: "activate",  label: "Activate",       icon: CheckCircle, color: "#22c55e" },
      { id: "duplicate", label: "Duplicate",      icon: Copy,        color: "#6b7280" },
      { id: "download",  label: "Download",       icon: Download,    color: "#6b7280" },
      { id: "archive",   label: "Archive",        icon: Archive,     color: "#ef4444" },
    ],
    rows:      evidence.rows,
    dataError: evidence.unavailableReason,
    dataErrorTitle: "Minutes and resolution templates are unavailable",
    dataErrorDescription: evidence.unavailableReason,
    entryBtn:  "Create Minutes Template",
    searchPlaceholder: "Search minutes templates",
  };

  return (
    <>
      <GenPage cfg={cfg} />
      <GovernedContentTemplatePanel kinds={["minutes", "resolution"]} />
    </>
  );
}

export function DocumentTemplatesPage() {
  const evidence = unverifiedDocumentTemplatesView();

  const cfg: PageCfg = {
    title: "Document Templates",
    desc:  "Manage document templates for board papers, meeting notices, attendance registers, and other governance forms.",
    cols: [
      fc("template_id",   "Template ID"),
      fc("template_name", "Template Name"),
      fc("category",      "Category"),
      fc("file_format",   "Format"),
      fc("language",      "Language"),
      fc("version",       "Version"),
      BADGE("status",     "Status"),
    ],
    mobileCardMapping: {
      primary:    "template_name",
      identifier: "template_id",
      meta:       ["category", "file_format", "language"],
      status:     "status",
    },
    filters:      BASE_FILTERS,
    actions:      ROW_VIEW,
    drawerTitle:  "Document Template Details",
    drawerCols:   DOC_TEMPLATE_DRAWER_COLS,
    drawerActions: [
      { id: "edit",      label: "Edit Template",  icon: Pencil,      color: "#3b82f6" },
      { id: "preview",   label: "Preview",        icon: Eye,         color: "#8b5cf6" },
      { id: "activate",  label: "Activate",       icon: CheckCircle, color: "#22c55e" },
      { id: "duplicate", label: "Duplicate",      icon: Copy,        color: "#6b7280" },
      { id: "download",  label: "Download",       icon: Download,    color: "#6b7280" },
      { id: "archive",   label: "Archive",        icon: Archive,     color: "#ef4444" },
    ],
    rows:      evidence.rows,
    dataError: evidence.unavailableReason,
    dataErrorTitle: "Document templates are unavailable",
    dataErrorDescription: evidence.unavailableReason,
    entryBtn:  "Create Document Template",
    searchPlaceholder: "Search document templates",
  };

  return (
    <>
      <GenPage cfg={cfg} />
      <GovernedContentTemplatePanel kinds={["document"]} />
    </>
  );
}

export function CommunicationTemplatesPage() {
  return <CommunicationTemplateManager surface="templates" />;
}
