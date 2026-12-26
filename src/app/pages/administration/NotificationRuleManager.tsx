import React, { useEffect, useRef, useState } from "react";
import { Archive, CheckCircle, History, Pause, Pencil } from "lucide-react";
import { toast } from "sonner";
import { GenPage } from "../../components/pages/GeneratedTablePage";
import { AppModal } from "../../components/modals/AppModal";
import { SConfirmModal } from "../../components/modals/SConfirmModal";
import { AppTextField } from "../../components/forms/AppTextField";
import { AppSelectField } from "../../components/forms/AppSelectField";
import { PrimaryButton } from "../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../components/buttons/SecondaryButton";
import { ROW_VIEW } from "../../data/modulePageConfigs";
import { getAuthSessionEpoch, subscribeAuthSessionChange } from "../../services/supabase/convayAuth";
import { hasAccess, readAccessSnapshot, useAccessSnapshot } from "../../services/supabase/convayAccess";
import { BADGE, BASE_FILTERS, dg, fc, type PageCfg } from "../modulePageUtils";
import type { ReportScope } from "../archive-reports/scopedAnalytics";
import { listNotificationRules, listRuleTemplates, notificationRuleHistory, notificationRuleScopes,
  writeNotificationRule, type NotificationRule, type RuleHistory, type RuleTemplate } from "./notificationRules";

type Mode = "create" | "revise" | "activate" | "deactivate" | "archive" | "history";
type Dialog = { context: string; mode: Mode; row?: NotificationRule; name: string; template: string; templates?: RuleTemplate[];
  history?: RuleHistory; error?: string; loading?: boolean };
const keyOf = (s: ReportScope) => s.tenant_id ?? "legacy";
const message = (e: unknown) => e instanceof Error ? e.message : "Notification rules are unavailable.";
const allowed = () => { const a = readAccessSnapshot(); return a.loaded && a.is_super_admin && hasAccess("admin_notifications", a); };

export function NotificationRuleManager() {
  const access = useAccessSnapshot();
  const [epoch, setEpoch] = useState(getAuthSessionEpoch);
  const [scopes, setScopes] = useState<{ epoch: number; items: ReportScope[] } | null>(null);
  const [selected, setSelected] = useState("");
  const [rows, setRows] = useState<{ context: string; items: NotificationRule[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [scopeRetry, setScopeRetry] = useState(0);
  const generation = useRef(0);
  const pending = useRef<{ signature: string; id: string } | null>(null);
  const canUse = access.loaded && access.is_super_admin && hasAccess("admin_notifications", access);
  const visibleScopes = canUse && scopes?.epoch === epoch ? scopes.items : null;
  const chosen = visibleScopes?.find(s => keyOf(s) === selected);
  const context = epoch + ":" + selected;
  const contextRef = useRef(context); contextRef.current = context;
  const visibleRows = rows?.context === context && canUse && chosen ? rows.items : null;
  const current = (key: string, seq: number) => generation.current === seq && contextRef.current === key && allowed()
    && getAuthSessionEpoch() === epoch;

  useEffect(() => subscribeAuthSessionChange(() => setEpoch(getAuthSessionEpoch())), []);
  useEffect(() => {
    let cancelled = false; generation.current++; pending.current = null;
    setScopes(null); setSelected(""); setRows(null); setDialog(null); setConfirmDiscard(false); setError(null); setBusy(false);
    if (canUse) void notificationRuleScopes().then(items => {
      if (cancelled || !allowed() || getAuthSessionEpoch() !== epoch) return;
      setScopes({ epoch, items }); if (items.length === 1) setSelected(keyOf(items[0]));
    }).catch(e => { if (!cancelled) setError(message(e)); });
    return () => { cancelled = true; generation.current++; };
  }, [canUse, epoch, scopeRetry]);
  useEffect(() => {
    if (!chosen || !canUse) return;
    const seq = ++generation.current, key = context;
    setRows(null); setDialog(d => d && d.context === key ? d : null); setConfirmDiscard(false); setError(null); pending.current = null; setBusy(false);
    void listNotificationRules(chosen.tenant_id).then(items => {
      if (current(key, seq)) setRows({ context: key, items });
    }).catch(e => { if (current(key, seq)) setError(message(e)); });
    return () => { generation.current++; };
  // The selected workspace and session determine the request.
  }, [chosen, canUse, context, retry]);

  async function open(mode: Mode, row?: NotificationRule) {
    if (!chosen || !allowed()) return;
    const key = context, seq = ++generation.current;
    setDialog({ context: key, mode, row, name: row?.name ?? "", template: row?.template_id ?? "", loading: mode === "create" || mode === "revise" || mode === "history" });
    pending.current = null;
    try {
      if (mode === "create" || mode === "revise") {
        const templates = await listRuleTemplates(chosen.tenant_id);
        if (current(key, seq)) setDialog(d => d && { ...d, templates, loading: false });
      } else if (mode === "history" && row) {
        const history = await notificationRuleHistory(chosen.tenant_id, row.id);
        if (current(key, seq)) setDialog(d => d && { ...d, history, loading: false });
      }
    } catch (e) { if (current(key, seq)) setDialog(d => d && { ...d, loading: false, error: message(e) }); }
  }

  function forceClose() {
    setConfirmDiscard(false);
    generation.current++;
    setDialog(null);
    pending.current = null;
  }

  function closeDialog() {
    if (busy) return;
    if (dialog && (dialog.mode === "create" || dialog.mode === "revise") && !dialog.loading) {
      const originalName = dialog.row?.name ?? "";
      const originalTemplate = dialog.row?.template_id ?? "";
      if (dialog.name !== originalName || dialog.template !== originalTemplate) {
        setConfirmDiscard(true);
        return;
      }
    }
    forceClose();
  }

  async function save(runId?: string) {
    if (!chosen || !dialog || busy || !allowed()) return;
    const mode = runId ? "retry" : dialog.mode;
    if (mode === "history") return;
    if (mode === "create" || mode === "revise") {
      const trimmedName = dialog.name.trim();
      if (trimmedName.length < 3 || trimmedName.length > 160) {
        setDialog(d => d && { ...d, error: "Rule name must be between 3 and 160 characters." });
        return;
      }
      if (!dialog.templates?.some(t => t.id === dialog.template)) {
        setDialog(d => d && { ...d, error: "Select an active in-app template." });
        return;
      }
    }
    const row = dialog.row;
    const payload: Record<string, unknown> = runId ? { run_id: runId } : {
      ...(row ? { id: row.id, expected_revision: row.version, expected_active_revision: row.active_revision } : {}),
      ...((mode === "create" || mode === "revise") ? { name: dialog.name.trim(), template_id: dialog.template } : {}),
    };
    const signature = JSON.stringify([context, mode, payload]);
    if (pending.current?.signature !== signature) pending.current = { signature, id: crypto.randomUUID() };
    const key = context, seq = generation.current;
    setBusy(true);
    let saved = false;
    try {
      await writeNotificationRule(chosen.tenant_id, mode, { ...payload, request_id: pending.current.id });
      saved = true;
      if (!current(key, seq)) return;
      pending.current = null;
      if (runId && row) {
        const history = await notificationRuleHistory(chosen.tenant_id, row.id);
        if (current(key, seq)) setDialog(d => d && { ...d, history, error: undefined });
      } else {
        setDialog(null);
        const items = await listNotificationRules(chosen.tenant_id);
        if (current(key, seq)) setRows({ context: key, items });
      }
      if (current(key, seq)) toast.success(runId ? "Delivery retry recorded." : "Notification rule saved.");
    } catch (e) {
      if (current(key, seq)) {
        if (saved && runId) setDialog(d => d && { ...d, history: undefined,
          error: "Retry recorded. History could not be refreshed. " + message(e) });
        else if (saved) { setRows(null); setError("Rule saved. Refresh failed. " + message(e)); }
        else setDialog(d => d && { ...d, error: message(e) });
      }
    }
    finally { if (current(key, seq)) setBusy(false); }
  }

  const cfg: PageCfg = {
    title: "Notification Rules", desc: "Manage in-app rules for scheduled meetings. Each rule uses a pinned template version and the authorized meeting roster.",
    cols: [fc("name", "Rule Name"), fc("trigger_event", "Trigger Event"), fc("channel", "Channel"),
      fc("template_revision", "Template Version"), fc("version", "Rule Version"), BADGE("status", "Status")],
    drawerTitle: "Notification Rule Details", drawerCols: [dg("Rule", [{ key: "name", label: "Rule Name" },
      { key: "trigger_event", label: "Trigger Event" }, { key: "channel", label: "Channel" },
      { key: "template_revision", label: "Template Version" }, { key: "version", label: "Rule Version" },
      { key: "active_revision", label: "Active Version" }, { key: "status", label: "Status" }])],
    rows: (visibleRows ?? []) as unknown as PageCfg["rows"], actions: ROW_VIEW, filters: BASE_FILTERS,
    mobileCardMapping: { primary: "name", identifier: "id", meta: ["trigger_event", "channel"], status: "status" },
    dataLoading: Boolean(chosen && !visibleRows && !error), dataError: error, dataErrorTitle: "Notification rules unavailable",
    dataErrorDescription: error ?? undefined, onDataRetry: () => setRetry(v => v + 1),
    entryBtn: "Create Notification Rule", onEntryBtnClick: () => void open("create"), showExport: false, showPrint: false,
    drawerActionsResolver: row => [
      { id: "history", label: "Version and delivery history", icon: History },
      ...(row.status !== "Archived" ? [
        { id: "revise", label: "Edit rule", icon: Pencil },
        ...(row.active_revision !== row.version ? [{ id: "activate", label: "Activate version", icon: CheckCircle }] : []),
        ...(row.active_revision !== null ? [{ id: "deactivate", label: "Deactivate", icon: Pause }] : []),
        { id: "archive", label: "Archive", icon: Archive },
      ] : []),
    ],
    onCustomAction: (action, row) => { if (["history", "revise", "activate", "deactivate", "archive"].includes(action))
      void open(action as Mode, row as unknown as NotificationRule); },
    searchPlaceholder: "Search notification rules",
  };
  if (access.loaded && !canUse) return <p role="alert" className="px-4 py-4 text-sm text-[var(--color-error)] sm:px-6">Notification rule access denied.</p>;
  if (!access.loaded || (!visibleScopes && !error)) return <p role="status" className="px-4 py-4 text-sm text-[var(--muted-foreground)] sm:px-6">Loading notification workspaces…</p>;
  if (!visibleScopes && error) return <section role="alert" className="flex flex-wrap items-center gap-3 px-4 py-4 text-sm text-[var(--color-error)] sm:px-6">{error} <SecondaryButton onClick={() => setScopeRetry(v => v + 1)}>Retry</SecondaryButton></section>;
  if (!visibleScopes?.length) return <p role="status" className="px-4 py-4 text-sm text-[var(--muted-foreground)] sm:px-6">No authorized notification workspace is available.</p>;
  const editing = dialog?.mode === "create" || dialog?.mode === "revise";
  return <>
    <div className="flex flex-wrap items-center gap-3 px-4 pt-4 pb-1 sm:px-6">
      <label className="inline-flex items-center gap-2 text-sm font-medium text-[var(--foreground)]">Workspace <select
        aria-label="Notification workspace"
        value={selected}
        disabled={busy}
        className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm text-[var(--foreground)]"
        onChange={e => { generation.current++; setRows(null); setDialog(null); setError(null); setSelected(e.target.value); }}
      >
        <option value="" disabled>Select a workspace</option>
        {visibleScopes.map(s => <option key={keyOf(s)} value={keyOf(s)}>{s.label}</option>)}
      </select></label>
    </div>
    {!chosen ? <p role="status" className="px-4 py-4 text-sm text-[var(--muted-foreground)] sm:px-6">Select a workspace to view its rules.</p> : <GenPage key={context} cfg={cfg} />}
    {dialog && dialog.context === context && <AppModal open size="lg" layer="top" title={dialog.mode === "create" ? "Create notification rule"
      : dialog.mode === "revise" ? "Edit notification rule" : dialog.mode === "history" ? "Rule history"
      : dialog.mode[0].toUpperCase() + dialog.mode.slice(1) + " notification rule"}
      onClose={closeDialog}
      footer={<><SecondaryButton disabled={busy} onClick={closeDialog}>Close</SecondaryButton>
        {dialog.mode !== "history" && <PrimaryButton loading={busy}
          disabled={dialog.loading || Boolean(editing && (!dialog.name.trim() || !dialog.templates?.some(t => t.id === dialog.template)))}
          onClick={() => void save()}>{editing ? "Save version" : "Confirm"}</PrimaryButton>}</>}>
      {dialog.loading && <p role="status">Loading rule details…</p>}
      {dialog.error && <p role="alert">{dialog.error}</p>}
      {dialog.mode === "history" && dialog.error && dialog.row && <SecondaryButton disabled={busy}
        onClick={() => void open("history", dialog.row)}>Reload history</SecondaryButton>}
      {editing && !dialog.loading && <div className="grid gap-4">
        <AppTextField id="notification-rule-name" label="Rule name" required maxLength={160} value={dialog.name}
          onChange={name => setDialog(d => d && { ...d, name, error: undefined })} />
        <p>Trigger event · Meeting Scheduled</p><p>Audience · Authorized meeting participants</p>
        {dialog.templates?.length ? <AppSelectField id="notification-rule-template" label="Active in-app template"
          value={dialog.template} onChange={template => setDialog(d => d && { ...d, template, error: undefined })}
          options={dialog.templates.map(t => ({ value: t.id, label: t.name + " · " + t.channel + " · v" + t.revision }))} />
          : <p role="status">Activate an in-app Meeting Scheduled template in this workspace first.</p>}
      </div>}
      {dialog.mode === "history" && dialog.history && <div className="grid gap-4">
        <h3>Versions</h3>{dialog.history.versions.map(v => <p key={v.revision}>v{v.revision} · {v.name} · template v{v.template_revision} · {v.created_at}</p>)}
        <h3>Changes</h3>{dialog.history.events.map((v, i) => <p key={i}>{v.action} · v{v.revision} · {v.occurred_at}</p>)}
        <h3>Delivery history</h3>{dialog.history.runs.length ? dialog.history.runs.map(r => <div key={r.id}>
          <p>{r.status} · {r.count} recipients · attempt {r.attempt} · {r.updated_at}</p>
          {r.status === "failed" && <SecondaryButton disabled={busy} onClick={() => void save(r.id)}>Retry delivery</SecondaryButton>}
        </div>) : <p>No delivery attempts recorded.</p>}
      </div>}
      {["activate", "deactivate", "archive"].includes(dialog.mode) && <p>Confirm this rule change. Existing delivery records remain available.</p>}
    </AppModal>}
    {confirmDiscard && (
      <SConfirmModal
        title="Discard unsaved changes?"
        message="You have unsaved changes. Close this notification rule?"
        confirmLabel="Discard Changes"
        danger
        layer="top"
        onClose={() => setConfirmDiscard(false)}
        onConfirm={forceClose}
      />
    )}
  </>;
}
