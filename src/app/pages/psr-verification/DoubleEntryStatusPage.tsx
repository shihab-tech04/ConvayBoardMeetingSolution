import React from "react";
import { GenPage } from "../../components/pages/GeneratedTablePage";
import type { PageCfg, KpiDef, TableRow } from "../modulePageUtils";
import { fc, BADGE, BASE_FILTERS } from "../modulePageUtils";
import { ROW_VIEW, EDIT } from "../../data/modulePageConfigs";
import { ACTION_DRAWER_COLS } from "../boardMeetingDrawerSchemas";
import { BarChart2, Calendar, CheckCircle } from "lucide-react";
import {
  useActionItemRegistry,
  useMeetingRegistry,
  useGovernanceRegistry,
  useProgressUpdateRegistry,
  useExtensionRequestRegistry,
  useCompletionRegistry,
  generateId,
} from "../../data/boardMeetingData";
import { patchFormOptions } from "../../utils/patchFormOptions";
import { useSearchParams } from "react-router";
import {
  ACTION_ITEM_FORM_FIELDS,
  PROGRESS_UPDATE_FORM_FIELDS,
  EXTENSION_REQUEST_FORM_FIELDS,
  COMPLETION_FORM_FIELDS,
} from "../boardMeetingFormFields";
import { ScopedOutcomesPanel } from "./ScopedOutcomesPanel";

export function DoubleEntryStatusPage() {
  const [searchParams] = useSearchParams();
  const registry = useActionItemRegistry();
  const meetingReg = useMeetingRegistry();
  const govReg = useGovernanceRegistry();
  const progressReg = useProgressUpdateRegistry();
  const extensionReg = useExtensionRequestRegistry();
  const completionReg = useCompletionRegistry();
  const actionOptions = registry.items.map(a => ({
    value: a.id,
    label: `${a.action_id} — ${a.action_title}`,
  }));
  const withActionTarget = <T extends object>(fields: T[]) => [
    { key: "action_item_id", label: "Action Item", type: "select", required: true, options: actionOptions, span: true },
    ...fields,
  ];
  const dynamicFields = patchFormOptions(ACTION_ITEM_FORM_FIELDS, {
    source_meeting: meetingReg.items.map(m => m.meeting_id + " — " + m.meeting_title),
    committee: govReg.items.map(g => g.body_name),
    governance_body: govReg.items.map(g => g.body_name),
  });
  const today = new Date().toISOString().slice(0, 10);

  const rows: TableRow[] = registry.items.map(a => ({ ...a, id: a.id }));

  const overdue   = rows.filter(r => r.due_date && String(r.due_date) < today && r.implementation_status !== "Completed").length;
  const completed = rows.filter(r => r.implementation_status === "Completed").length;
  const inProgress = rows.filter(r => r.implementation_status === "In Progress").length;

  const kpis: KpiDef[] = [
    { label: "Total Actions",  value: String(rows.length),  tone: "primary" },
    { label: "In Progress",    value: String(inProgress),   tone: "warning" },
    { label: "Completed",      value: String(completed),    tone: "success" },
    { label: "Overdue",        value: String(overdue),      tone: "error"   },
  ];

  const cfg: PageCfg = {
    title: "Action Items",
    titleKey: "doubleEntryStatus.title",
    desc: "Track action items arising from board and committee meetings.",
    descKey: "doubleEntryStatus.desc",
    cols: [
      fc("action_title",         "Action",          { headerKey: "headers.meetingTitle" }),
      fc("source_meeting",       "Source Meeting",  { headerKey: "headers.meetingId" }),
      fc("assigned_to",          "Assigned To",     { headerKey: "headers.submittedBy" }),
      fc("due_date",             "Due Date",        { headerKey: "headers.date" }),
      fc("progress",             "Progress",        { headerKey: "headers.totalEntry" }),
      BADGE("implementation_status", "Status"),
    ],
    mobileCardMapping: {
      primary:    "action_title",
      identifier: "action_id",
      meta:       ["source_meeting", "assigned_to"],
      status:     "implementation_status",
      date:       "due_date",
    },
    filters:      BASE_FILTERS,
    actions:      ROW_VIEW,
    drawerActions: EDIT,
    approvalPermission: "act_close",
    approvalStatusField: "approval_status",
    rejectionPermission: "act_close",
    rejectionStatusField: "approval_status",
    drawerTitle: "Action Item Details",
    drawerCols: ACTION_DRAWER_COLS,
    rows,
    initialDrawerRowId: searchParams.get("view") ?? undefined,
    dataLoading: Boolean(registry.loading),
    dataError: registry.error ?? null,
    onDataRetry: registry.refresh,
    kpis: registry.loading || registry.error ? undefined : kpis,
    entryBtn:      "Add Action Item",
    formFields:    dynamicFields,
    extraBtns: [
      {
        id: "progress-update",
        label: "Add Progress Update",
        icon: BarChart2,
        tone: "primary" as const,
        formTitle: "Add Progress Update",
        formFields: withActionTarget(PROGRESS_UPDATE_FORM_FIELDS),
        successMessage: "Progress update recorded.",
        async onSubmit(values) {
          const target = registry.items.find(a => a.id === String(values.action_item_id ?? ""));
          if (!target) throw new Error("Select a valid action item first.");
          const rawPct = Number(values.progress_pct ?? 0);
          const pct = `${Math.min(100, Math.max(0, Number.isFinite(rawPct) ? rawPct : 0))}%`;
          const nextStatus = String(values.status ?? target.implementation_status ?? "In Progress");
          const updId = generateId("UPD", progressReg.items.map((p: { id?: string }) => String(p.id ?? "")));
          const created = await progressReg.add({
            id: updId,
            action_id: target.action_id,
            action_title: target.action_title,
            progress_pct: pct,
            status: nextStatus,
            update_summary: String(values.update_summary ?? ""),
            blocker: String(values.blocker ?? ""),
            forecast_date: String(values.forecast_date ?? ""),
            created_at: new Date().toISOString(),
          });
          if (created === false) return false;
          return registry.update(target.id, {
            progress: pct,
            implementation_status: nextStatus,
            updated_at: new Date().toISOString(),
          });
        },
      },
      {
        id: "extension-request",
        label: "Request Extension",
        icon: Calendar,
        tone: "warning" as const,
        formTitle: "Request Deadline Extension",
        formFields: withActionTarget(EXTENSION_REQUEST_FORM_FIELDS),
        successMessage: "Deadline extension request submitted.",
        async onSubmit(values) {
          const target = registry.items.find(a => a.id === String(values.action_item_id ?? ""));
          if (!target) throw new Error("Select a valid action item first.");
          const reqId = generateId("EXT", extensionReg.items.map(r => r.request_id));
          return extensionReg.add({
            id: reqId,
            request_id: reqId,
            action_id: target.action_id,
            action_title: target.action_title,
            original_due_date: String(values.current_due_date ?? target.due_date ?? ""),
            requested_due_date: String(values.requested_due_date ?? ""),
            extension_reason: String(values.reason ?? ""),
            approved_by: String(values.approver ?? ""),
            approval_status: "Pending",
            created_at: new Date().toISOString(),
          });
        },
      },
      {
        id: "submit-completion",
        label: "Submit Completion",
        icon: CheckCircle,
        tone: "neutral" as const,
        formTitle: "Submit Completion Evidence",
        formFields: withActionTarget(COMPLETION_FORM_FIELDS),
        successMessage: "Action item completion recorded.",
        async onSubmit(values) {
          const target = registry.items.find(a => a.id === String(values.action_item_id ?? ""));
          if (!target) throw new Error("Select a valid action item first.");
          const compId = generateId("CMP", completionReg.items.map((c: { id?: string }) => String(c.id ?? "")));
          const created = await completionReg.add({
            id: compId,
            action_id: target.action_id,
            action_title: target.action_title,
            completion_date: String(values.completion_date ?? today),
            outcome: String(values.outcome ?? "Fully Completed"),
            completion_summary: String(values.completion_summary ?? ""),
            final_remarks: String(values.final_remarks ?? ""),
            created_at: new Date().toISOString(),
          });
          if (created === false) return false;
          return registry.update(target.id, {
            completion_date: String(values.completion_date ?? today),
            progress: "100%",
            implementation_status: "Completed",
            completion_status: "Completed",
            updated_at: new Date().toISOString(),
          });
        },
      },
    ],
    onRowCreate(values) {
      const actId = generateId("ACT", registry.items.map(a => a.action_id));
      return registry.add({
        id:                    actId,
        action_id:             actId,
        action_title:          String(values.action_title ?? ""),
        source_meeting:        String(values.source_meeting ?? ""),
        source_decision:       String(values.source_decision ?? ""),
        assigned_to:           String(values.assigned_to ?? ""),
        priority:              String(values.priority ?? "Normal"),
        due_date:              String(values.due_date ?? ""),
        completion_date:       "",
        progress:              "0",
        implementation_status: "Not Started",
        approval_status:       "Open",
        created_at:            new Date().toISOString(),
        activity_history:      [{ action: "Action item created", by: "User", at: new Date().toISOString() }],
      });
    },
    onRowUpdate(id, values) {
      return registry.update(id, {
        action_title:    values.action_title != null ? String(values.action_title) : undefined,
        source_meeting:  values.source_meeting != null ? String(values.source_meeting) : undefined,
        source_decision: values.source_decision != null ? String(values.source_decision) : undefined,
        assigned_to:     values.assigned_to != null ? String(values.assigned_to) : undefined,
        priority:        values.priority != null ? String(values.priority) : undefined,
        due_date:        values.due_date != null ? String(values.due_date) : undefined,
        updated_at:      new Date().toISOString(),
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
      <ScopedOutcomesPanel kind="action" />
    </>
  );
}
