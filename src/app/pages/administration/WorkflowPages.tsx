import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
/**
 * Workflow administration pages:
 *  - WorkflowDefinitionsPage
 *  - ApprovalRulesPage
 *  - ReviewRevisionRulesPage
 *  - WorkflowHistoryPage
 */
import {
  CheckCircle, Pencil, Play, Pause, Copy, Archive, History, Plus, Trash2, ArrowUp, ArrowDown,
} from "lucide-react";
import { toast } from "sonner";
import { GenPage } from "../../components/pages/GeneratedTablePage";
import type { PageCfg, KpiDef, RowAction, TableRow } from "../modulePageUtils";
import { fc, BADGE, BASE_FILTERS } from "../modulePageUtils";
import { ROW_VIEW } from "../../data/modulePageConfigs";
import { ScopedWorkflowHistoryPage } from "./ScopedWorkflowHistoryPage";
import { unverifiedWorkflowDefinitionsView } from "./workflowDefinitionsEvidence";
import { unverifiedApprovalRulesView } from "./workflowApprovalRulesEvidence";
import { unverifiedRevisionRulesView } from "./workflowRevisionRulesEvidence";
import {
  WORKFLOW_DRAWER_COLS,
  APPROVAL_RULE_DRAWER_COLS,
  REVISION_RULE_DRAWER_COLS,
} from "../boardMeetingDrawerSchemas";
import { hasAccess, useAccessSnapshot } from "../../services/supabase/convayAccess";
import { listCompanies, readCompany, type CompanyMember, type CompanySummary } from "../../services/saas/companyDirectory";
import {
  meetingWorkflowAdminService,
  type MeetingWorkflowConfig,
  type MeetingWorkflowDefinition,
  type MeetingWorkflowHistory,
  type MeetingWorkflowStepConfig,
} from "../../services/administration/meetingWorkflowAdminService";
import { AppModal } from "../../components/modals/AppModal";
import { SConfirmModal } from "../../components/modals/SConfirmModal";
import { PrimaryButton } from "../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../components/buttons/SecondaryButton";
import { Button } from "../../components/buttons/Button";
import { Field, Input, Textarea } from "../meetings/modals/modalShared";

// ─── Pages ────────────────────────────────────────────────────────────────────

type WorkflowEditorState = {
  definitionId: string | null;
  expectedRevision: number;
  name: string;
  description: string;
  allow_self_approval: boolean;
  allow_revision: boolean;
  steps: MeetingWorkflowStepConfig[];
  requestId: string;
  saving: boolean;
  error: string;
};

type WorkflowTransitionConfirm = {
  action: "activate" | "deactivate" | "archive";
  definition: MeetingWorkflowDefinition;
  requestId: string;
};

export function WorkflowDefinitionsPage() {
  const access = useAccessSnapshot();
  const canAdmin = access.loaded && (
    access.is_super_admin || (hasAccess("admin_workflows", access) && hasAccess("admin_approvals", access))
  );
  const fallback = useMemo(() => unverifiedWorkflowDefinitionsView(), []);

  const [companies, setCompanies] = useState<CompanySummary[]>([]);
  const [companiesLoading, setCompaniesLoading] = useState(false);
  const [companiesError, setCompaniesError] = useState<string | null>(null);
  const [selectedTenant, setSelectedTenant] = useState("");

  const [definitions, setDefinitions] = useState<MeetingWorkflowDefinition[]>([]);
  const [members, setMembers] = useState<CompanyMember[]>([]);
  const [loadingDefs, setLoadingDefs] = useState(false);
  const [defsError, setDefsError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [editor, setEditor] = useState<WorkflowEditorState | null>(null);
  const [manualReviewerIds, setManualReviewerIds] = useState<Record<number, string>>({});
  const [confirmTransition, setConfirmTransition] = useState<WorkflowTransitionConfirm | null>(null);
  const [transitionSaving, setTransitionSaving] = useState(false);
  const [historyModal, setHistoryModal] = useState<{
    def: MeetingWorkflowDefinition;
    loading: boolean;
    error: string;
    history: MeetingWorkflowHistory | null;
  } | null>(null);

  const lastSaveSigRef = useRef<{ signature: string; requestId: string } | null>(null);

  useEffect(() => {
    if (!canAdmin) {
      setCompanies([]);
      setSelectedTenant("");
      setCompaniesError(null);
      return;
    }
    let active = true;
    setCompaniesLoading(true);
    setCompaniesError(null);
    void listCompanies()
      .then((directory) => {
        if (!active) return;
        const activeCompanies = directory.companies.filter((c) => c.lifecycle_state === "active");
        setCompanies(activeCompanies);
        setSelectedTenant((prev) =>
          prev && activeCompanies.some((c) => c.id === prev) ? prev : (activeCompanies[0]?.id ?? ""),
        );
      })
      .catch((err) => {
        if (active) setCompaniesError(err instanceof Error ? err.message : "Could not load active company workspaces.");
      })
      .finally(() => {
        if (active) setCompaniesLoading(false);
      });
    return () => { active = false; };
  }, [canAdmin, reloadNonce]);

  useEffect(() => {
    if (!canAdmin || !selectedTenant) {
      setDefinitions([]);
      setMembers([]);
      setDefsError(null);
      return;
    }
    let active = true;
    setLoadingDefs(true);
    setDefsError(null);
    void Promise.all([
      meetingWorkflowAdminService.listDefinitions(selectedTenant),
      readCompany(selectedTenant).catch(() => null),
    ])
      .then(([defs, profile]) => {
        if (!active) return;
        setDefinitions(defs);
        setMembers((profile?.members ?? []).filter((m) => m.membership_state === "active"));
      })
      .catch((err) => {
        if (!active) return;
        setDefinitions([]);
        setDefsError(err instanceof Error ? err.message : "Unable to load workflow definitions.");
      })
      .finally(() => {
        if (active) setLoadingDefs(false);
      });
    return () => { active = false; };
  }, [canAdmin, selectedTenant, reloadNonce]);

  const selectedCompany = companies.find((c) => c.id === selectedTenant);

  const openEditor = useCallback((def: MeetingWorkflowDefinition | null, duplicate = false) => {
    lastSaveSigRef.current = null;
    setManualReviewerIds({});
    if (!def) {
      setEditor({
        definitionId: null,
        expectedRevision: 0,
        name: "",
        description: "",
        allow_self_approval: false,
        allow_revision: true,
        steps: [{ name: "Step 1 — Committee Review", approver_ids: [] }],
        requestId: crypto.randomUUID(),
        saving: false,
        error: "",
      });
      return;
    }
    setEditor({
      definitionId: duplicate ? null : def.id,
      expectedRevision: duplicate ? 0 : def.revision,
      name: duplicate ? `${def.config.name} (Copy)` : def.config.name,
      description: def.config.description ?? "",
      allow_self_approval: Boolean(def.config.allow_self_approval),
      allow_revision: Boolean(def.config.allow_revision),
      steps: def.config.steps.map((s) => ({ name: s.name, approver_ids: [...s.approver_ids] })),
      requestId: crypto.randomUUID(),
      saving: false,
      error: "",
    });
  }, []);

  const handleSaveWorkflow = async () => {
    if (!editor || editor.saving || !selectedTenant) return;
    const mergedSteps: MeetingWorkflowStepConfig[] = editor.steps.map((step, index) => {
      const extraIds = (manualReviewerIds[index] ?? "")
        .split(/[\s,]+/)
        .map((v) => v.trim())
        .filter(Boolean);
      return {
        name: step.name,
        approver_ids: Array.from(new Set([...step.approver_ids, ...extraIds])),
      };
    });
    const config: MeetingWorkflowConfig = {
      name: editor.name,
      description: editor.description,
      allow_self_approval: editor.allow_self_approval,
      allow_revision: editor.allow_revision,
      steps: mergedSteps,
    };
    const sig = JSON.stringify({ definitionId: editor.definitionId, expectedRevision: editor.expectedRevision, config });
    const requestId = lastSaveSigRef.current?.signature === sig
      ? lastSaveSigRef.current.requestId
      : crypto.randomUUID();
    lastSaveSigRef.current = { signature: sig, requestId };

    setEditor((prev) => prev ? { ...prev, saving: true, error: "" } : prev);
    try {
      const saved = await meetingWorkflowAdminService.saveDefinition({
        tenantId: selectedTenant,
        definitionId: editor.definitionId,
        expectedRevision: editor.expectedRevision,
        config,
        requestId,
      });
      toast.success(
        editor.definitionId
          ? `Workflow updated to version V${saved.current_version}.`
          : `Workflow "${config.name.trim()}" created.`,
      );
      lastSaveSigRef.current = null;
      setEditor(null);
      setReloadNonce((n) => n + 1);
    } catch (err) {
      setEditor((prev) =>
        prev ? { ...prev, saving: false, error: err instanceof Error ? err.message : "Could not save workflow definition." } : prev,
      );
    }
  };

  const handleConfirmTransition = async () => {
    if (!confirmTransition || transitionSaving || !selectedTenant) return;
    setTransitionSaving(true);
    try {
      await meetingWorkflowAdminService.transitionDefinition({
        tenantId: selectedTenant,
        action: confirmTransition.action,
        definitionId: confirmTransition.definition.id,
        expectedRevision: confirmTransition.definition.revision,
        requestId: confirmTransition.requestId,
      });
      toast.success(
        confirmTransition.action === "activate"
          ? `Workflow "${confirmTransition.definition.config.name}" activated.`
          : confirmTransition.action === "deactivate"
            ? `Workflow "${confirmTransition.definition.config.name}" deactivated.`
            : `Workflow "${confirmTransition.definition.config.name}" archived.`,
      );
      setConfirmTransition(null);
      setReloadNonce((n) => n + 1);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Workflow lifecycle update failed.");
    } finally {
      setTransitionSaving(false);
    }
  };

  const handleOpenHistory = useCallback(async (def: MeetingWorkflowDefinition) => {
    if (!selectedTenant) return;
    setHistoryModal({ def, loading: true, error: "", history: null });
    try {
      const history = await meetingWorkflowAdminService.readHistory(selectedTenant, def.id);
      setHistoryModal({ def, loading: false, error: "", history });
    } catch (err) {
      setHistoryModal({
        def,
        loading: false,
        error: err instanceof Error ? err.message : "Unable to load workflow history.",
        history: null,
      });
    }
  }, [selectedTenant]);

  const rows: TableRow[] = useMemo(() => definitions.map((def) => ({
    id: def.id,
    workflow_id: `WF-${def.id.slice(0, 8).toUpperCase()}`,
    workflow_name: def.config.name,
    workflow_type: `Meeting Approval (V${def.current_version})`,
    committee: selectedCompany?.display_name ?? selectedTenant,
    steps: `${def.config.steps.length} step${def.config.steps.length === 1 ? "" : "s"} (${def.config.steps.map((s) => s.name).join(" → ")})`,
    status: def.archived ? "Archived" : def.active_version != null ? "Active" : "Draft",
    description: def.config.description ?? "—",
    escalation: `Self-approval: ${def.config.allow_self_approval ? "Allowed" : "Disabled"} · Revision: ${def.config.allow_revision ? "Enabled" : "Disabled"}`,
    created_by: "SQL Governed",
    created_at: "Versioned",
    updated_at: `Rev ${def.revision}`,
  })), [definitions, selectedCompany?.display_name, selectedTenant]);

  const kpis: KpiDef[] = canAdmin && selectedTenant && !defsError
    ? [
        { label: "Total Workflows", value: String(definitions.length), tone: "primary" },
        { label: "Active", value: String(definitions.filter((d) => !d.archived && d.active_version != null).length), tone: "success" },
        { label: "Draft", value: String(definitions.filter((d) => !d.archived && d.active_version == null).length), tone: "warning" },
        { label: "Archived", value: String(definitions.filter((d) => d.archived).length), tone: "neutral" },
      ]
    : fallback.kpis;

  const pageDataError = !access.loaded
    ? null
    : !canAdmin
      ? "Workflow definitions require admin_workflows and admin_approvals permissions in an active company workspace."
      : companiesError
        ? companiesError
        : !companiesLoading && companies.length === 0
          ? "No active company workspace is available for workflow configuration."
          : defsError;

  const cfg: PageCfg = {
    title: "Workflow Definitions",
    desc: canAdmin
      ? "Configure versioned multi-step meeting approval workflows per company workspace."
      : fallback.description,
    dataLoading: Boolean(!access.loaded || companiesLoading || loadingDefs),
    dataError: pageDataError,
    onDataRetry: () => setReloadNonce((n) => n + 1),
    cols: [
      fc("workflow_id",   "Workflow ID"),
      fc("workflow_name", "Workflow Name"),
      fc("workflow_type", "Type"),
      fc("committee",     "Applies To"),
      fc("steps",         "Steps"),
      BADGE("status",     "Status"),
    ],
    mobileCardMapping: {
      primary:    "workflow_name",
      identifier: "workflow_id",
      meta:       ["workflow_type", "committee", "steps"],
      status:     "status",
      date:       "created_at",
    },
    filters:      BASE_FILTERS,
    actions:      ROW_VIEW,
    drawerTitle:  "Workflow Details",
    drawerCols:   WORKFLOW_DRAWER_COLS,
    drawerActionsResolver: (row): RowAction[] => {
      const def = definitions.find((d) => d.id === String(row.id ?? ""));
      if (!def || !canAdmin) return [];
      const isActive = def.active_version != null;
      return [
        {
          id: "edit",
          label: "Edit Workflow",
          icon: Pencil,
          color: "#3b82f6",
          enabled: !def.archived,
          disabledReason: def.archived ? "Archived workflows cannot be edited." : undefined,
        },
        {
          id: "activate",
          label: isActive && def.active_version !== def.current_version ? `Activate V${def.current_version}` : "Activate",
          icon: Play,
          color: "#22c55e",
          enabled: !def.archived && def.active_version !== def.current_version,
          disabledReason: def.archived
            ? "Archived workflows cannot be activated."
            : def.active_version === def.current_version
              ? "Current version is already active."
              : undefined,
        },
        {
          id: "deactivate",
          label: "Deactivate",
          icon: Pause,
          color: "#f59e0b",
          enabled: !def.archived && isActive,
          disabledReason: !isActive ? "Workflow is not currently active." : undefined,
        },
        {
          id: "duplicate",
          label: "Duplicate",
          icon: Copy,
          color: "#8b5cf6",
          enabled: true,
        },
        {
          id: "view_history",
          label: "View History",
          icon: History,
          color: "#6b7280",
          enabled: true,
        },
        {
          id: "archive",
          label: "Archive",
          icon: Archive,
          color: "#ef4444",
          enabled: !def.archived && !isActive,
          disabledReason: def.archived
            ? "Workflow is already archived."
            : isActive
              ? "Deactivate this workflow before archiving."
              : undefined,
        },
      ];
    },
    onCustomAction: (actionId, row) => {
      const def = definitions.find((d) => d.id === String(row.id ?? ""));
      if (!def) return;
      if (actionId === "edit") openEditor(def, false);
      else if (actionId === "duplicate") openEditor(def, true);
      else if (actionId === "view_history") void handleOpenHistory(def);
      else if (actionId === "activate" || actionId === "deactivate" || actionId === "archive") {
        setConfirmTransition({ action: actionId, definition: def, requestId: crypto.randomUUID() });
      }
    },
    rows,
    kpis,
    entryBtn: canAdmin && selectedTenant ? "Create Workflow" : undefined,
    onEntryBtnClick: canAdmin && selectedTenant ? () => openEditor(null, false) : undefined,
    searchPlaceholder: "Search workflow definitions",
  };

  return (
    <>
      {canAdmin && companies.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 px-4 pt-4 pb-1 sm:px-6">
          <label className="inline-flex items-center gap-2 text-sm font-medium text-[var(--foreground)]">
            Company Workspace
            <select
              aria-label="Company Workspace"
              value={selectedTenant}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm text-[var(--foreground)]"
              onChange={(e) => setSelectedTenant(e.target.value)}
            >
              {companies.map((c) => (
                <option key={c.id} value={c.id}>{c.display_name}</option>
              ))}
            </select>
          </label>
        </div>
      )}
      <GenPage cfg={cfg} />

      {editor && (
        <AppModal
          open
          size="lg"
          title={editor.definitionId ? "Edit Meeting Approval Workflow" : "Create Meeting Approval Workflow"}
          onClose={() => { if (!editor.saving) setEditor(null); }}
          footer={
            <>
              <SecondaryButton disabled={editor.saving} onClick={() => setEditor(null)}>Cancel</SecondaryButton>
              <PrimaryButton loading={editor.saving} disabled={editor.saving} onClick={() => { void handleSaveWorkflow(); }}>
                {editor.definitionId ? "Save New Version" : "Save Workflow"}
              </PrimaryButton>
            </>
          }
        >
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Workflow Name *">
                <Input
                  disabled={editor.saving}
                  value={editor.name}
                  placeholder="e.g. Standard Board Approval"
                  onChange={(e) => setEditor((prev) => prev ? { ...prev, name: e.target.value, error: "" } : prev)}
                />
              </Field>
              <div className="flex flex-col justify-end gap-2 text-sm">
                <label className="inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    disabled={editor.saving}
                    checked={editor.allow_revision}
                    onChange={(e) => setEditor((prev) => prev ? { ...prev, allow_revision: e.target.checked } : prev)}
                  />
                  Allow revision requests
                </label>
                <label className="inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    disabled={editor.saving}
                    checked={editor.allow_self_approval}
                    onChange={(e) => setEditor((prev) => prev ? { ...prev, allow_self_approval: e.target.checked } : prev)}
                  />
                  Allow submitter self-approval
                </label>
              </div>
            </div>

            <Field label="Description (optional)">
              <Textarea
                rows={2}
                disabled={editor.saving}
                value={editor.description}
                placeholder="Describe when this workflow applies..."
                onChange={(e) => setEditor((prev) => prev ? { ...prev, description: e.target.value } : prev)}
              />
            </Field>

            <div className="space-y-3 border-t border-[var(--border)] pt-3">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-semibold text-[var(--foreground)]">Ordered Approval Steps ({editor.steps.length}/20)</h4>
                <Button
                  variant="secondary"
                  size="sm"
                  leadingIcon={Plus}
                  disabled={editor.saving || editor.steps.length >= 20}
                  onClick={() => setEditor((prev) => prev ? {
                    ...prev,
                    steps: [...prev.steps, { name: `Step ${prev.steps.length + 1}`, approver_ids: [] }],
                  } : prev)}
                >
                  Add Step
                </Button>
              </div>

              {editor.steps.map((step, index) => (
                <div key={index} className="rounded-xl border border-[var(--border)] p-3 space-y-2.5 bg-[var(--surface)]">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex-1">
                      <Field label={`Step ${index + 1} Title *`}>
                        <Input
                          disabled={editor.saving}
                          value={step.name}
                          onChange={(e) => setEditor((prev) => {
                            if (!prev) return prev;
                            const next = [...prev.steps];
                            next[index] = { ...next[index], name: e.target.value };
                            return { ...prev, steps: next, error: "" };
                          })}
                        />
                      </Field>
                    </div>
                    <div className="flex items-center gap-1 pt-5">
                      <button
                        type="button"
                        aria-label={`Move step ${index + 1} up`}
                        disabled={editor.saving || index === 0}
                        onClick={() => setEditor((prev) => {
                          if (!prev || index === 0) return prev;
                          const next = [...prev.steps];
                          [next[index - 1], next[index]] = [next[index], next[index - 1]];
                          return { ...prev, steps: next };
                        })}
                        className="p-1.5 rounded border border-[var(--border)] disabled:opacity-40"
                      >
                        <ArrowUp size={13} />
                      </button>
                      <button
                        type="button"
                        aria-label={`Move step ${index + 1} down`}
                        disabled={editor.saving || index === editor.steps.length - 1}
                        onClick={() => setEditor((prev) => {
                          if (!prev || index >= prev.steps.length - 1) return prev;
                          const next = [...prev.steps];
                          [next[index], next[index + 1]] = [next[index + 1], next[index]];
                          return { ...prev, steps: next };
                        })}
                        className="p-1.5 rounded border border-[var(--border)] disabled:opacity-40"
                      >
                        <ArrowDown size={13} />
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove step ${index + 1}`}
                        disabled={editor.saving || editor.steps.length <= 1}
                        onClick={() => setEditor((prev) => prev && prev.steps.length > 1
                          ? { ...prev, steps: prev.steps.filter((_, i) => i !== index) }
                          : prev)}
                        className="p-1.5 rounded border border-[var(--border)] text-red-600 disabled:opacity-40"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>

                  {members.length > 0 && (
                    <div>
                      <p className="text-xs font-medium text-[var(--muted-foreground)] mb-1">
                        Eligible Reviewers (must hold mtg_approve in workspace):
                      </p>
                      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 max-h-32 overflow-y-auto">
                        {members.map((m) => {
                          const checked = step.approver_ids.includes(m.user_id);
                          return (
                            <label key={m.user_id} className="inline-flex items-center gap-2 text-xs">
                              <input
                                type="checkbox"
                                disabled={editor.saving}
                                checked={checked}
                                onChange={(e) => setEditor((prev) => {
                                  if (!prev) return prev;
                                  const next = [...prev.steps];
                                  const current = next[index].approver_ids;
                                  next[index] = {
                                    ...next[index],
                                    approver_ids: e.target.checked
                                      ? Array.from(new Set([...current, m.user_id]))
                                      : current.filter((id) => id !== m.user_id),
                                  };
                                  return { ...prev, steps: next, error: "" };
                                })}
                              />
                              <span>{m.display_name || m.email}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <Field label={members.length > 0 ? "Additional Reviewer UUIDs (comma-separated, optional)" : "Reviewer UUIDs (comma-separated) *"}>
                    <Input
                      disabled={editor.saving}
                      value={manualReviewerIds[index] ?? ""}
                      placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                      onChange={(e) => setManualReviewerIds((prev) => ({ ...prev, [index]: e.target.value }))}
                    />
                  </Field>
                </div>
              ))}
            </div>

            {editor.error && <p role="alert" className="text-xs font-medium text-red-600">{editor.error}</p>}
          </div>
        </AppModal>
      )}

      {confirmTransition && (
        <SConfirmModal
          danger={confirmTransition.action === "archive"}
          title={
            confirmTransition.action === "activate"
              ? "Activate Workflow Definition"
              : confirmTransition.action === "deactivate"
                ? "Deactivate Workflow Definition"
                : "Archive Workflow Definition"
          }
          message={
            confirmTransition.action === "activate"
              ? `Activate "${confirmTransition.definition.config.name}" (V${confirmTransition.definition.current_version})? Any currently active workflow in this workspace will be deactivated.`
              : confirmTransition.action === "deactivate"
                ? `Deactivate "${confirmTransition.definition.config.name}"? New meeting submissions will revert to single-step approval.`
                : `Archive "${confirmTransition.definition.config.name}"? Archived workflows cannot be reactivated or edited.`
          }
          confirmLabel={
            confirmTransition.action === "activate"
              ? "Activate Workflow"
              : confirmTransition.action === "deactivate"
                ? "Deactivate Workflow"
                : "Archive Workflow"
          }
          onConfirm={() => { void handleConfirmTransition(); }}
          onClose={() => { if (!transitionSaving) setConfirmTransition(null); }}
        />
      )}

      {historyModal && (
        <AppModal
          open
          size="md"
          title={`Workflow History — ${historyModal.def.config.name}`}
          icon={<History size={16} />}
          onClose={() => setHistoryModal(null)}
          footer={<SecondaryButton onClick={() => setHistoryModal(null)}>Close</SecondaryButton>}
        >
          {historyModal.loading ? (
            <p className="text-sm text-[var(--muted-foreground)]">Loading immutable workflow history…</p>
          ) : historyModal.error ? (
            <p role="alert" className="text-sm text-red-600">{historyModal.error}</p>
          ) : !historyModal.history ? (
            <p className="text-sm text-[var(--muted-foreground)]">No workflow history available.</p>
          ) : (
            <div className="space-y-4">
              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wide text-[var(--muted-foreground)] mb-2">
                  Versions ({historyModal.history.versions.length})
                </h4>
                <ul className="space-y-1.5 text-xs">
                  {historyModal.history.versions.map((ver) => (
                    <li key={ver.version} className="rounded-lg border border-[var(--border)] px-3 py-2">
                      <strong>V{ver.version}</strong> — {ver.config.steps.length} step{ver.config.steps.length === 1 ? "" : "s"} ({ver.created_at.slice(0, 10)})
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wide text-[var(--muted-foreground)] mb-2">
                  Audit Events ({historyModal.history.events.length})
                </h4>
                <ul className="space-y-1.5 text-xs">
                  {historyModal.history.events.map((ev) => (
                    <li key={ev.id} className="flex items-center justify-between rounded-lg border border-[var(--border)] px-3 py-2">
                      <span className="font-medium capitalize">{ev.action} (V{ev.version})</span>
                      <span className="text-[var(--muted-foreground)]">{ev.occurred_at.slice(0, 19).replace("T", " ")}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </AppModal>
      )}
    </>
  );
}

export function ApprovalRulesPage() {
  const evidence = unverifiedApprovalRulesView();
  const kpis: KpiDef[] = evidence.kpis;

  const cfg: PageCfg = {
    title: "Approval Rules",
    desc:  evidence.description,
    dataError: evidence.unavailableReason,
    cols: [
      fc("rule_id",    "Rule ID"),
      fc("rule_name",  "Rule Name"),
      fc("rule_type",  "Approval Type"),
      fc("committee",  "Governance Body"),
      fc("approvers",  "Approvers"),
      fc("threshold",  "Threshold"),
      fc("sla_hours",  "SLA (hrs)"),
      BADGE("status",  "Status"),
    ],
    mobileCardMapping: {
      primary:    "rule_name",
      identifier: "rule_id",
      meta:       ["rule_type", "committee", "threshold"],
      status:     "status",
    },
    filters:      BASE_FILTERS,
    actions:      ROW_VIEW,
    drawerTitle:  "Approval Rule Details",
    drawerCols:   APPROVAL_RULE_DRAWER_COLS,
    drawerActions: [
      { id: "edit",       label: "Edit Rule",        icon: Pencil,      color: "#3b82f6" },
      { id: "activate",   label: "Activate",         icon: CheckCircle, color: "#22c55e" },
      { id: "deactivate", label: "Deactivate",       icon: Pause,       color: "#f59e0b" },
      { id: "duplicate",  label: "Duplicate Rule",   icon: Copy,        color: "#8b5cf6" },
      { id: "archive",    label: "Archive",          icon: Archive,     color: "#ef4444" },
    ],
    rows:      evidence.rows,
    kpis,
    entryBtn:  "Create Approval Rule",
    searchPlaceholder: "Search approval rules",
  };

  return <GenPage cfg={cfg} />;
}

export function ReviewRevisionRulesPage() {
  const evidence = unverifiedRevisionRulesView();
  const kpis: KpiDef[] = evidence.kpis;

  const cfg: PageCfg = {
    title: "Review & Revision Rules",
    desc:  evidence.description,
    dataError: evidence.unavailableReason,
    cols: [
      fc("rule_id",    "Rule ID"),
      fc("rule_name",  "Rule Name"),
      fc("rule_type",  "Rule Type"),
      fc("applies_to", "Applies To"),
      fc("conditions", "Trigger Condition"),
      fc("approvers",  "Reviewer"),
      BADGE("status",  "Status"),
    ],
    mobileCardMapping: {
      primary:    "rule_name",
      identifier: "rule_id",
      meta:       ["rule_type", "applies_to"],
      status:     "status",
    },
    filters:      BASE_FILTERS,
    actions:      ROW_VIEW,
    drawerTitle:  "Review & Revision Rule Details",
    drawerCols:   REVISION_RULE_DRAWER_COLS,
    drawerActions: [
      { id: "edit",       label: "Edit Rule",        icon: Pencil,      color: "#3b82f6" },
      { id: "activate",   label: "Activate",         icon: CheckCircle, color: "#22c55e" },
      { id: "deactivate", label: "Deactivate",       icon: Pause,       color: "#f59e0b" },
      { id: "duplicate",  label: "Duplicate",        icon: Copy,        color: "#8b5cf6" },
      { id: "archive",    label: "Archive",          icon: Archive,     color: "#ef4444" },
    ],
    rows:      evidence.rows,
    kpis,
    entryBtn:  "Create Revision Rule",
    searchPlaceholder: "Search review rules",
  };

  return <GenPage cfg={cfg} />;
}

export function WorkflowHistoryPage() {
  return <ScopedWorkflowHistoryPage />;
}
