import React, { useEffect, useRef, useState } from "react";
import { Archive, CheckCircle, Copy, Eye, History, Pause, Pencil, Send } from "lucide-react";
import { toast } from "sonner";
import { GenPage } from "../../components/pages/GeneratedTablePage";
import { AppModal } from "../../components/modals/AppModal";
import { SConfirmModal } from "../../components/modals/SConfirmModal";
import { AppTextField } from "../../components/forms/AppTextField";
import { AppTextArea } from "../../components/forms/AppTextArea";
import { AppSelectField } from "../../components/forms/AppSelectField";
import { PrimaryButton } from "../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../components/buttons/SecondaryButton";
import { ROW_VIEW } from "../../data/modulePageConfigs";
import { hasAccess, readAccessSnapshot, useAccessSnapshot } from "../../services/supabase/convayAccess";
import { getAuthSessionEpoch, subscribeAuthSessionChange } from "../../services/supabase/convayAuth";
import { BADGE, BASE_FILTERS, dg, fc, type PageCfg } from "../modulePageUtils";
import {
  TEMPLATE_CHANNELS, TEMPLATE_EVENTS, TEMPLATE_LANGUAGES, TEMPLATE_VARIABLES, listTemplates, previewTemplate,
  templateContent, templateHistory, templateScopes, validateCommunicationTemplateForm, writeTemplate,
  type TemplateContent, type TemplateRow, type TemplateSurface, type TemplateVersion,
} from "./communicationTemplates";
import type { ReportScope } from "../archive-reports/scopedAnalytics";

type Mode = "create" | "revise" | "preview" | "test" | "history" | "activate" | "deactivate" | "archive";
type Form = { name: string; channel: string; trigger_event: string; language: string; subject: string; body: string };
type Dialog = { context: string; mode: Mode; content: TemplateContent | null; form: Form; values: Record<string, string>;
  versions?: TemplateVersion[]; preview?: { subject: string; body: string }; error?: string; loading?: boolean };
const blank = (): Form => ({ name: "", channel: "Email", trigger_event: "Meeting Scheduled", language: "English", subject: "", body: "" });
const scopeKey = (s: ReportScope) => s.tenant_id ?? "legacy";
const permission = (surface: TemplateSurface) => surface === "templates" ? "admin_templates" : "admin_notifications";
const message = (e: unknown) => e instanceof Error ? e.message : "Communication templates are unavailable.";
const variables = (form: Form) => TEMPLATE_VARIABLES.filter(v => (form.subject + " " + form.body).includes("{{" + v + "}}"));

export function CommunicationTemplateManager({ surface }: { surface: TemplateSurface }) {
  const access = useAccessSnapshot();
  const [epoch, setEpoch] = useState(getAuthSessionEpoch);
  const [scopes, setScopes] = useState<ReportScope[] | null>(null);
  const [scopeContext, setScopeContext] = useState("");
  const [rowsContext, setRowsContext] = useState("");
  const [selected, setSelected] = useState("");
  const [rows, setRows] = useState<TemplateRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const active = useRef(true);
  const pending = useRef<{ signature: string; id: string } | null>(null);
  const allowed = hasAccess(permission(surface), access);
  const canWrite = allowed && access.is_super_admin;
  const visibleScopes = allowed && scopeContext === surface + ":" + epoch ? scopes : null;
  const chosen = visibleScopes?.find(s => scopeKey(s) === selected);
  const context = surface + ":" + epoch + ":" + selected;
  const visibleRows = rowsContext === context ? rows : null;
  const contextRef = useRef(context);
  contextRef.current = context;
  const permitted = () => hasAccess(permission(surface), readAccessSnapshot());
  useEffect(() => { active.current = true; return () => { active.current = false; generation.current++; }; }, []);
  useEffect(() => subscribeAuthSessionChange(() => setEpoch(getAuthSessionEpoch())), []);
  useEffect(() => {
    let cancelled = false;
    generation.current++; pending.current = null;
    setScopes(null); setScopeContext(""); setSelected(""); setRows(null); setRowsContext(""); setError(null); setDialog(null); setBusy(false);
    if (access.loaded && allowed) void templateScopes(surface).then(items => {
      if (cancelled) return;
      setScopes(items); setScopeContext(surface + ":" + epoch);
      if (items.length === 1) setSelected(scopeKey(items[0]));
    }).catch(e => { if (!cancelled) setError(message(e)); });
    return () => { cancelled = true; };
  }, [surface, epoch, access.loaded, allowed, retry]);
  useEffect(() => {
    let cancelled = false;
    setRows(null); setError(null); setDialog(d => d && d.context === context ? d : null); pending.current = null; generation.current++;
    if (chosen && allowed) void listTemplates(surface, chosen.tenant_id).then(items => {
      if (!cancelled && permitted() && contextRef.current === context) { setRows(items); setRowsContext(context); }
    }).catch(e => { if (!cancelled && permitted()) setError(message(e)); });
    return () => { cancelled = true; };
  }, [chosen?.tenant_id, selected, surface, epoch, allowed, retry]);

  function forceClose() {
    setConfirmDiscard(false);
    generation.current++;
    pending.current = null;
    setDialog(null);
  }
  function close() {
    if (busy) return;
    if (dialog && (dialog.mode === "create" || dialog.mode === "revise")) {
      const original: Form = dialog.content ? { name: dialog.content.name, channel: dialog.content.channel,
        trigger_event: dialog.content.trigger_event, language: dialog.content.language,
        subject: dialog.content.subject, body: dialog.content.body } : blank();
      if (JSON.stringify(dialog.form) !== JSON.stringify(original)) {
        setConfirmDiscard(true);
        return;
      }
    }
    forceClose();
  }
  function current(key: string, serial: number) {
    return active.current && contextRef.current === key && generation.current === serial && permitted();
  }
  async function open(mode: Mode, row?: TemplateRow, version?: number) {
    if (!chosen || !permitted() || (mode !== "preview" && mode !== "history" && !readAccessSnapshot().is_super_admin)) return;
    const serial = ++generation.current, key = context;
    pending.current = null;
    if (mode === "create") { setDialog({ context: key, mode, content: null, form: blank(), values: {} }); return; }
    if (!row) return;
    setDialog({ context: key, mode, content: null, form: blank(), values: {}, loading: true });
    try {
      const content = await templateContent(surface, chosen.tenant_id, row.id, version);
      const versions = mode === "history" ? await templateHistory(surface, chosen.tenant_id, row.id) : undefined;
      if (!current(key, serial)) return;
      const form: Form = { name: content.name, channel: content.channel, trigger_event: content.trigger_event,
        language: content.language, subject: content.subject, body: content.body };
      setDialog({ context: key, mode, content, form, values: Object.fromEntries(variables(form).map(v => [v, ""])), versions });
    } catch (e) {
      if (current(key, serial)) setDialog({ context: key, mode, content: null, form: blank(), values: {}, error: message(e) });
    }
  }
  async function showPreview() {
    if (!dialog?.content || !chosen || busy) return;
    const key = context, serial = generation.current;
    setBusy(true);
    try {
      const preview = await previewTemplate(surface, chosen.tenant_id, dialog.content.id, dialog.content.revision, dialog.values);
      if (current(key, serial)) setDialog(d => d && { ...d, preview, error: undefined });
    } catch (e) { if (current(key, serial)) setDialog(d => d && { ...d, error: message(e), preview: undefined }); }
    finally { if (current(key, serial)) setBusy(false); }
  }
  async function save() {
    if (!dialog || !chosen || busy || !readAccessSnapshot().is_super_admin || !permitted()) return;
    const { mode, content, form, values } = dialog;
    if (mode === "preview" || mode === "history") return;
    const action = mode === "create" || mode === "revise" || mode === "test" ||
      mode === "activate" || mode === "deactivate" || mode === "archive" ? mode : null;
    if (!action) return;
    if (mode !== "create" && !content) return;
    if (mode === "create" || mode === "revise") {
      const validationError = validateCommunicationTemplateForm(form);
      if (validationError) {
        setDialog(d => d && { ...d, error: validationError });
        return;
      }
    }
    const payload: Record<string, unknown> = {
      ...(content ? { id: content.id, expected_revision: content.current_revision, expected_active_revision: content.active_revision } : {}),
      ...(mode === "create" || mode === "revise" ? form : {}),
      ...(mode === "test" ? { values } : {}),
    };
    const signature = JSON.stringify([action, chosen.tenant_id, payload]);
    if (pending.current?.signature !== signature) pending.current = { signature, id: crypto.randomUUID() };
    const key = context, serial = generation.current;
    setBusy(true);
    try {
      await writeTemplate(surface, chosen.tenant_id, action, { ...payload, request_id: pending.current.id });
      if (!current(key, serial)) return;
      pending.current = null; setDialog(null); generation.current++;
      toast.success(mode === "test" ? "Test notification saved to your inbox." : "Template change saved.");
      try {
        const updated = await listTemplates(surface, chosen.tenant_id);
        if (active.current && contextRef.current === key && permitted()) { setRows(updated); setRowsContext(key); }
      } catch {
        if (active.current && contextRef.current === key) { setRows(null); setError("Change saved. Refresh to reload the template list."); }
      }
    } catch (e) {
      if (current(key, serial)) setDialog(d => d && { ...d, error: message(e) });
    } finally { if (active.current && contextRef.current === key) setBusy(false); }
  }
  function field(key: keyof Form, value: string) {
    setDialog(d => d && { ...d, form: { ...d.form, [key]: value }, error: undefined });
  }
  function duplicate(row: TemplateRow) {
    if (!canWrite) return;
    void open("revise", row).then(() => {
      if (!active.current || contextRef.current !== context) return;
      setDialog(d => d?.content && d.content.id === row.id ? { ...d, mode: "create", content: null,
        form: { ...d.form, name: (d.form.name + " copy").slice(0, 160) } } : d);
    });
  }
  if (access.loaded && !allowed) return <p role="alert" className="px-4 py-4 text-sm text-[var(--color-error)] sm:px-6">Communication template access denied.</p>;
  if (!access.loaded || (!visibleScopes && !error)) return <p role="status" className="px-4 py-4 text-sm text-[var(--muted-foreground)] sm:px-6">Loading template workspaces…</p>;
  if (error) return <section role="alert" className="flex flex-wrap items-center gap-3 px-4 py-4 text-sm text-[var(--color-error)] sm:px-6">{error} <SecondaryButton onClick={() => setRetry(n => n + 1)}>Retry</SecondaryButton></section>;
  if (!visibleScopes?.length) return <p role="status" className="px-4 py-4 text-sm text-[var(--muted-foreground)] sm:px-6">No authorized template workspace is available.</p>;
  const title = surface === "templates" ? "Communication Templates" : "Message Templates";
  const cfg: PageCfg = {
    title, desc: "Manage versioned communication content in the selected workspace.",
    cols: [fc("template_id", "Template ID"), fc("template_name", "Template Name"), fc("channel", "Channel"),
      fc("trigger_event", "Trigger Event"), fc("language", "Language"), fc("version", "Version"), BADGE("status", "Status")],
    drawerCols: [
      dg("Template", [{ key: "template_id", label: "Template ID" }, { key: "template_name", label: "Template Name" },
        { key: "status", label: "Status", badge: true }, { key: "channel", label: "Channel" }, { key: "trigger_event", label: "Trigger Event" },
        { key: "language", label: "Language" }]),
      dg("Content", [{ key: "subject", label: "Subject" }, { key: "body", label: "Message" }]),
      dg("Version", [{ key: "version", label: "Current Version" }, { key: "active_revision", label: "Active Version" },
        { key: "created_at", label: "Created At" }, { key: "updated_at", label: "Last Updated" }]),
    ],
    drawerTitle: "Template Details", actions: ROW_VIEW, filters: BASE_FILTERS, rows: visibleRows ?? [],
    dataLoading: !visibleRows, showExport: false, showPrint: false,
    mobileCardMapping: { primary: "template_name", identifier: "template_id", meta: ["channel", "language", "version"], status: "status" },
    entryBtn: canWrite ? "Create Template" : undefined, onEntryBtnClick: () => void open("create"),
    drawerActionsResolver: row => [
      { id: "preview_template", label: "Preview", icon: Eye },
      { id: "history_template", label: "Version history", icon: History },
      ...(canWrite ? [{ id: "duplicate_template", label: "Duplicate", icon: Copy }] : []),
      ...(canWrite && row.status !== "Archived" ? [
        { id: "revise_template", label: "Edit template", icon: Pencil },
        ...(row.active_revision !== row.version ? [{ id: "activate_template", label: "Activate version", icon: CheckCircle }] : []),
        ...(row.active_revision !== null ? [{ id: "deactivate_template", label: "Deactivate", icon: Pause }] : []),
        { id: "archive_template", label: "Archive", icon: Archive },
        { id: "test_template", label: "Send test to my inbox", icon: Send, enabled: ["System Notification", "Portal Alert"].includes(String(row.channel)),
          disabledReason: "External delivery requires an approved provider." },
      ] : []),
    ],
    onCustomAction: (action, row) => {
      if (action === "duplicate_template") { duplicate(row as TemplateRow); return; }
      const mode = action.replace("_template", "") as Mode;
      if (["preview", "history", "revise", "activate", "deactivate", "archive", "test"].includes(mode)) void open(mode, row as TemplateRow);
    },
    searchPlaceholder: "Search templates",
  };
  const editing = dialog?.mode === "create" || dialog?.mode === "revise";
  const rendering = dialog?.mode === "preview" || dialog?.mode === "test";
  const confirmation = dialog && ["activate", "deactivate", "archive"].includes(dialog.mode);
  return <>
    <div className="flex flex-wrap items-center gap-3 px-4 pt-4 pb-1 sm:px-6">
      <label className="inline-flex items-center gap-2 text-sm font-medium text-[var(--foreground)]">Workspace <select
        aria-label="Template workspace"
        value={selected}
        disabled={busy}
        onChange={e => setSelected(e.target.value)}
        className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm text-[var(--foreground)]"
      >
        <option value="" disabled>Select a workspace</option>
        {visibleScopes.map(s => <option key={scopeKey(s)} value={scopeKey(s)}>{s.label}</option>)}
      </select></label>
    </div>
    {!chosen ? <p role="status" className="px-4 py-4 text-sm text-[var(--muted-foreground)] sm:px-6">Select a workspace to view its templates.</p> : <GenPage key={selected} cfg={cfg} />}
    {dialog && dialog.context === context && <AppModal open title={dialog.mode === "create" ? "Create template" :
      dialog.mode === "revise" ? "Edit template" : dialog.mode === "history" ? "Template version history" :
      dialog.mode === "preview" ? "Preview template" : dialog.mode === "test" ? "Send test to my inbox" :
      dialog.mode[0].toUpperCase() + dialog.mode.slice(1) + " template"}
      onClose={close} size="lg" layer="top"
      footer={<><SecondaryButton onClick={close} disabled={busy}>Close</SecondaryButton>
        {(editing || confirmation || dialog.mode === "test") && <PrimaryButton onClick={() => void save()} loading={busy}
          disabled={dialog.loading || (dialog.mode !== "create" && !dialog.content)}>
          {editing ? "Save version" : dialog.mode === "test" ? "Send test" : "Confirm"}
        </PrimaryButton>}
        {dialog.mode === "preview" && <PrimaryButton onClick={() => void showPreview()} loading={busy}
          disabled={!dialog.content}>Generate preview</PrimaryButton>}</>}>
      {dialog.loading && <p role="status">Loading template…</p>}
      {dialog.error && <p role="alert">{dialog.error}</p>}
      {!dialog.loading && (editing || dialog.content) && <div className="grid gap-4">
        {editing && <>
          <AppTextField id="comm-name" label="Template name" value={dialog.form.name} onChange={v => field("name", v)} required maxLength={160} />
          <AppSelectField id="comm-channel" label="Channel" value={dialog.form.channel} onChange={v => field("channel", v)} options={[...TEMPLATE_CHANNELS]} disabled={dialog.mode === "revise"} />
          <AppSelectField id="comm-event" label="Trigger event" value={dialog.form.trigger_event} onChange={v => field("trigger_event", v)} options={[...TEMPLATE_EVENTS]} disabled={dialog.mode === "revise"} />
          <AppSelectField id="comm-language" label="Language" value={dialog.form.language} onChange={v => field("language", v)} options={[...TEMPLATE_LANGUAGES]} disabled={dialog.mode === "revise"} />
          <AppTextField id="comm-subject" label="Subject" value={dialog.form.subject} onChange={v => field("subject", v)} required maxLength={180} />
          <AppTextArea id="comm-body" label="Message" value={dialog.form.body} onChange={v => field("body", v)} required rows={6} maxLength={4000}
            helper={"Available variables " + TEMPLATE_VARIABLES.map(v => "{{" + v + "}}").join(", ")} />
        </>}
        {rendering && <>
          <p>Version {dialog.content?.revision}. Enter values for the template variables.</p>
          {variables(dialog.form).map(v => <AppTextField key={v} id={"comm-var-" + v} label={v}
            value={dialog.values[v] ?? ""} onChange={value => setDialog(d => d && { ...d, values: { ...d.values, [v]: value }, preview: undefined })} maxLength={512} />)}
          {dialog.preview && <section aria-label="Rendered preview"><h3>{dialog.preview.subject}</h3><p className="whitespace-pre-wrap">{dialog.preview.body}</p></section>}
          {dialog.mode === "test" && <p>The test is delivered only to your own in-app inbox.</p>}
        </>}
        {dialog.mode === "history" && dialog.versions?.map(v => <div key={v.revision}>
          <span>Version {v.revision} · {v.name} · {v.created_at}</span>{" "}
          <SecondaryButton size="sm" onClick={() => {
            const row = visibleRows?.find(r => r.id === dialog.content?.id);
            if (row) void open("preview", row, v.revision);
          }}>Preview version</SecondaryButton>
        </div>)}
        {confirmation && <p>{dialog.mode === "activate" ? "Activate the current version? Existing queued messages retain their pinned version." :
          dialog.mode === "deactivate" ? "Deactivate this template?" : "Archive this template? Its history will be retained."}</p>}
      </div>}
    </AppModal>}
    {confirmDiscard && (
      <SConfirmModal
        title="Discard unsaved changes?"
        message="You have unsaved changes. Close this template?"
        confirmLabel="Discard Changes"
        danger
        layer="top"
        onClose={() => setConfirmDiscard(false)}
        onConfirm={forceClose}
      />
    )}
  </>;
}
