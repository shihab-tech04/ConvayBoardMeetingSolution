import React, { useCallback, useEffect, useRef, useState } from "react";
import { SecondaryButton } from "../../components/buttons/SecondaryButton";
import { GenPage } from "../../components/pages/GeneratedTablePage";
import { ROW_VIEW } from "../../data/modulePageConfigs";
import { hasAccess, readAccessSnapshot, useAccessSnapshot } from "../../services/supabase/convayAccess";
import { BADGE, dg, fc, type PageCfg } from "../modulePageUtils";
import { workflowEventRow, workflowHistoryPage, workflowHistoryScopes,
  type HistoryCursor, type HistoryQuery, type WorkflowEvent, type WorkflowScope } from "./workflowHistoryEvidence";

const scopeKey = (s: WorkflowScope) => s.tenant_id ?? "legacy";
const errorText = (e: unknown) => e instanceof Error ? e.message : "Workflow history is unavailable.";
const initial: HistoryQuery = { search: "", from: "", to: "" };
type State = { key: string; events: WorkflowEvent[]; cursor: HistoryCursor | null; loading: boolean; error: string | null };

export function ScopedWorkflowHistoryPage() {
  const access = useAccessSnapshot(), allowed = hasAccess("admin_workflows", access);
  const [scopes, setScopes] = useState<WorkflowScope[] | null>(null);
  const [scopeError, setScopeError] = useState<string | null>(null);
  const [selected, setSelected] = useState("");
  const [query, setQuery] = useState<HistoryQuery>(initial);
  const [scopeRetry, setScopeRetry] = useState(0);
  const [pageRetry, setPageRetry] = useState(0);
  const [scopeAccess, setScopeAccess] = useState<typeof access | null>(null);
  const [page, setPage] = useState<State | null>(null);
  const generation = useRef(0);
  const chosen = scopeAccess === access ? scopes?.find(s => scopeKey(s) === selected) : undefined;
  const valid = !query.from || !query.to || query.from <= query.to;
  const key = JSON.stringify([selected, query, pageRetry]);
  const keyRef = useRef(key); keyRef.current = key;
  const visible = allowed && scopeAccess === access && page?.key === key ? page : null;

  useEffect(() => {
    let cancelled = false;
    generation.current++;
    setScopes(null); setScopeAccess(null); setScopeError(null); setSelected(""); setPage(null); setQuery(initial);
    if (allowed) void workflowHistoryScopes().then(items => {
      if (cancelled || readAccessSnapshot() !== access) return;
      setScopes(items); setScopeAccess(access); if (items.length === 1) setSelected(scopeKey(items[0]));
    }).catch(e => { if (!cancelled && readAccessSnapshot() === access) setScopeError(errorText(e)); });
    return () => { cancelled = true; generation.current++; };
  }, [access, allowed, scopeRetry]);

  useEffect(() => {
    const current = ++generation.current;
    setPage(null);
    if (!allowed || !chosen || !valid) return;
    const isCurrent = () => generation.current === current && keyRef.current === key && readAccessSnapshot() === access;
    setPage({ key, events: [], cursor: null, loading: true, error: null });
    const timer = window.setTimeout(() => {
      void workflowHistoryPage(chosen.tenant_id, query).then(result => {
        if (isCurrent()) setPage({ key, events: result.events, cursor: result.next_cursor, loading: false, error: null });
      }).catch(e => {
        if (isCurrent()) setPage({ key, events: [], cursor: null, loading: false, error: errorText(e) });
      });
    }, query.search ? 250 : 0);
    return () => { window.clearTimeout(timer); generation.current++; };
  }, [access, allowed, chosen, key, query, valid]);

  const onQuery = useCallback((search: string, filters: Record<string, string>) => {
    const next = { search, from: filters.from ?? "", to: filters.to ?? "" };
    setQuery(old => old.search === next.search && old.from === next.from && old.to === next.to ? old : next);
  }, []);

  async function loadOlder() {
    if (!chosen || !visible?.cursor || visible.loading) return;
    const current = generation.current, before = visible.cursor;
    setPage({ ...visible, loading: true, error: null });
    try {
      const result = await workflowHistoryPage(chosen.tenant_id, query, before);
      if (generation.current !== current || keyRef.current !== key || readAccessSnapshot() !== access) return;
      setPage(old => {
        if (!old || old.key !== key) return old;
        const ids = new Set(old.events.map(e => e.event_id));
        return { ...old, events: [...old.events, ...result.events.filter(e => !ids.has(e.event_id))],
          cursor: result.next_cursor, loading: false, error: null };
      });
    } catch (e) {
      if (generation.current === current && keyRef.current === key && readAccessSnapshot() === access)
        setPage(old => old && old.key === key ? { ...old, loading: false, error: errorText(e) } : old);
    }
  }

  if (access.loaded && !allowed) return <p role="alert" className="px-4 py-4 text-sm text-[var(--color-error)] sm:px-6">Workflow history access denied.</p>;
  if (!access.loaded || (!scopes && !scopeError) || (scopeAccess !== access && !scopeError)) return <p role="status" className="px-4 py-4 text-sm text-[var(--muted-foreground)] sm:px-6">Loading workflow workspaces…</p>;
  if (scopeError) return <section role="alert" className="flex flex-wrap items-center gap-3 px-4 py-4 text-sm text-[var(--color-error)] sm:px-6">{scopeError} <SecondaryButton onClick={() => setScopeRetry(v => v + 1)}>Retry</SecondaryButton></section>;
  if (!scopes?.length) return <p role="status" className="px-4 py-4 text-sm text-[var(--muted-foreground)] sm:px-6">No authorized workflow workspace is available.</p>;
  const cfg: PageCfg = {
    title: "Workflow History", entityPlural: "workflow events",
    desc: "Recorded configuration changes and authorized Agenda review events. Dates use UTC.",
    cols: [fc("history_id", "Event ID"), fc("workflow_name", "Workflow"), fc("entity_type", "Entity"),
      fc("entity_id", "Subject"), fc("actor", "Performed By"), fc("action_date", "Date & Time"),
      fc("action", "Action"), BADGE("status", "Status")],
    drawerTitle: "Workflow Event Details", drawerCols: [
      dg("Event", [{ key: "history_id", label: "Event ID" }, { key: "workflow_name", label: "Workflow" },
        { key: "entity_type", label: "Entity" }, { key: "entity_id", label: "Subject" },
        { key: "revision", label: "Version" }, { key: "actor", label: "Actor" },
        { key: "action_date", label: "Date & Time" }, { key: "action", label: "Action" },
        { key: "step", label: "Step" }, { key: "reason", label: "Reason" }, { key: "status", label: "Status" }]),
    ],
    actions: ROW_VIEW, rows: visible?.events.map(workflowEventRow) ?? [], hideStatusTabs: true,
    mobileCardMapping: { primary: "workflow_name", identifier: "history_id", meta: ["entity_type", "actor", "action_date"],
      status: "status", date: "action_date" },
    filters: [{ key: "from", label: "From Date", type: "date" }, { key: "to", label: "To Date", type: "date" }],
    onRemoteQueryChange: onQuery, remoteSearchMaxLength: 200, searchPlaceholder: "Search workflow history",
    dataLoading: Boolean(chosen && valid && (!visible || (visible.loading && !visible.events.length))),
    dataError: visible?.events.length ? null : visible?.error ?? null, dataErrorTitle: "Workflow history unavailable",
    dataErrorDescription: visible?.error ?? undefined, onDataRetry: () => setPageRetry(v => v + 1),
    showExport: false, showPrint: false,
  };
  return <>
    <div className="flex flex-wrap items-center gap-3 px-4 pt-4 pb-1 sm:px-6">
      <label className="inline-flex items-center gap-2 text-sm font-medium text-[var(--foreground)]">Workspace <select
        aria-label="Workflow workspace"
        value={selected}
        className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm text-[var(--foreground)]"
        onChange={e => { generation.current++; setPage(null); setSelected(e.target.value); }}
      >
        <option value="" disabled>Select a workspace</option>
        {scopes.map(s => <option key={scopeKey(s)} value={scopeKey(s)}>{s.label}</option>)}
      </select></label>
    </div>
    {!chosen ? <p role="status" className="px-4 py-4 text-sm text-[var(--muted-foreground)] sm:px-6">Select a workspace to view its history.</p> : <>
      {!valid && <p role="alert" className="px-4 text-sm text-[var(--color-error)] sm:px-6">The start date must be on or before the end date.</p>}
      <GenPage key={selected} cfg={cfg} />
      {visible?.error && visible.events.length > 0 && <p role="alert" className="px-4 text-sm text-[var(--color-error)] sm:px-6">{visible.error}</p>}
      {visible?.cursor && <div className="px-4 pb-4 sm:px-6"><SecondaryButton disabled={visible.loading} onClick={() => void loadOlder()}>
        {visible.loading ? "Loading…" : "Load older events"}</SecondaryButton></div>}
    </>}
  </>;
}
