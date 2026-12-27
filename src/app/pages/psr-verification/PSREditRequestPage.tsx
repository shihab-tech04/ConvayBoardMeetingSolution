import React from "react";
import { GenPage } from "../../components/pages/GeneratedTablePage";
import type { PageCfg, KpiDef, TableRow } from "../modulePageUtils";
import { fc, BADGE, BASE_FILTERS } from "../modulePageUtils";
import { ROW_VIEW, EDIT } from "../../data/modulePageConfigs";
import { RESOLUTION_DRAWER_COLS } from "../boardMeetingDrawerSchemas";
import { useResolutionRegistry, useMeetingRegistry, useGovernanceRegistry, generateId } from "../../data/boardMeetingData";
import { RESOLUTION_FORM_FIELDS } from "../boardMeetingFormFields";
import { patchFormOptions } from "../../utils/patchFormOptions";
import { ScopedOutcomesPanel } from "./ScopedOutcomesPanel";

export function PSREditRequestPage() {
  const registry = useResolutionRegistry();
  const meetingReg = useMeetingRegistry();
  const govReg = useGovernanceRegistry();
  const dynamicFields = patchFormOptions(RESOLUTION_FORM_FIELDS, {
    source_meeting: meetingReg.items.map(m => m.meeting_id + " — " + m.meeting_title),
    committee: govReg.items.map(g => g.body_name),
    governance_body: govReg.items.map(g => g.body_name),
  });

  const rows: TableRow[] = registry.items.map(r => ({ ...r, id: r.id }));

  const kpis: KpiDef[] = [
    { label: "Total Resolutions", value: String(rows.length),                                                    tone: "primary" },
    { label: "Pending",           value: String(rows.filter(r => r.approval_status === "Draft").length),         tone: "warning" },
    { label: "Adopted",           value: String(rows.filter(r => r.approval_status === "Adopted").length),       tone: "success" },
    { label: "Rejected",          value: String(rows.filter(r => r.approval_status === "Rejected").length),      tone: "error" },
  ];

  const cfg: PageCfg = {
    title: "Resolutions",
    titleKey: "psrEditRequest.title",
    desc: "Track formal resolutions, voting results, and implementation status.",
    descKey: "psrEditRequest.desc",
    cols: [
      fc("resolution_title", "Resolution Title",  { headerKey: "headers.meetingTitle" }),
      fc("source_meeting",   "Meeting",           { headerKey: "headers.meetingId" }),
      fc("proposed_by",      "Proposed By",       { headerKey: "headers.submittedBy" }),
      fc("vote_result",      "Voting Result",     { headerKey: "headers.type" }),
      fc("effective_date",   "Effective Date",    { headerKey: "headers.submissionDate" }),
      BADGE("approval_status", "Status"),
    ],
    mobileCardMapping: {
      primary:    "resolution_title",
      identifier: "resolution_id",
      meta:       ["source_meeting", "proposed_by", "resolution_type"],
      status:     "approval_status",
      date:       "effective_date",
    },
    filters:      BASE_FILTERS,
    actions:      ROW_VIEW,
    drawerActions: EDIT,
    approvalPermission: "res_approve",
    approvalStatusField: "approval_status",
    rejectionPermission: "res_approve",
    rejectionStatusField: "approval_status",
    drawerTitle: "Resolution Details",
    drawerCols: RESOLUTION_DRAWER_COLS,
    rows,
    dataLoading: Boolean(registry.loading),
    dataError: registry.error ?? null,
    onDataRetry: registry.refresh,
    kpis: registry.loading || registry.error ? undefined : kpis,
    entryBtn:      "Add Resolution",
    formFields:    dynamicFields,
    onRowCreate(values) {
      const resId = generateId("RES", registry.items.map(r => r.resolution_id));
      return registry.add({
        id:               resId,
        resolution_id:    resId,
        resolution_title: String(values.resolution_title ?? ""),
        resolution_type:  String(values.resolution_type ?? ""),
        source_meeting:   String(values.source_meeting ?? ""),
        source_decision:  String(values.source_decision ?? ""),
        resolution_text:  String(values.resolution_text ?? ""),
        proposed_by:      String(values.proposed_by ?? ""),
        seconded_by:      String(values.seconded_by ?? ""),
        vote_result:      "",
        votes_for:        String(values.votes_for ?? "0"),
        votes_against:    String(values.votes_against ?? "0"),
        abstentions:      String(values.abstentions ?? "0"),
        effective_date:   String(values.effective_date ?? ""),
        approval_status:  "Draft",
        created_at:       new Date().toISOString(),
      });
    },
    onRowUpdate(id, values) {
      return registry.update(id, {
        resolution_title: values.resolution_title != null ? String(values.resolution_title) : undefined,
        resolution_type:  values.resolution_type != null ? String(values.resolution_type) : undefined,
        source_meeting:   values.source_meeting != null ? String(values.source_meeting) : undefined,
        source_decision:  values.source_decision != null ? String(values.source_decision) : undefined,
        resolution_text:  values.resolution_text != null ? String(values.resolution_text) : undefined,
        proposed_by:      values.proposed_by != null ? String(values.proposed_by) : undefined,
        seconded_by:      values.seconded_by != null ? String(values.seconded_by) : undefined,
        votes_for:        values.votes_for != null ? String(values.votes_for) : undefined,
        votes_against:    values.votes_against != null ? String(values.votes_against) : undefined,
        abstentions:      values.abstentions != null ? String(values.abstentions) : undefined,
        effective_date:   values.effective_date != null ? String(values.effective_date) : undefined,
      });
    },
    onApproveRecord(id, values) {
      return registry.update(id, {
        approval_status: String(values.approval_status ?? "Approved"),
        approval_remark: String(values.approval_remark ?? ""),
      } as never);
    },
    onRejectRecord(id, values) {
      return registry.update(id, {
        approval_status: String(values.approval_status ?? "Rejected"),
        rejection_reason: String(values.rejection_reason ?? ""),
      } as never);
    },
  };
  return (
    <>
      <GenPage cfg={cfg} />
      <ScopedOutcomesPanel kind="resolution" />
    </>
  );
}
