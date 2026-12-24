import React, { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { GenPage } from "../../components/pages/GeneratedTablePage";
import { ROW_VIEW } from "../../data/modulePageConfigs";
import { hasAccess, readAccessSnapshot, useAccessSnapshot } from "../../services/supabase/convayAccess";
import { CONFLICT_DRAWER_COLS } from "../boardMeetingDrawerSchemas";
import { BADGE, fc, type PageCfg } from "../modulePageUtils";
import { AnalyticsPrint, downloadReport } from "./analyticsOutput";
import { buildConflictRegisterFilters } from "./conflictRegisterView";
import { collectConflicts, conflictScopes, CONFLICT_FIELDS, type ConflictQuery, type ConflictResult } from "./scopedConflicts";
import type { ReportScope } from "./scopedAnalytics";

const cols = [
  fc("declared_by", "Member", { headerKey: "headers.meetingTitle" }),
  fc("meeting_id", "Meeting & Agenda", { headerKey: "headers.meetingId" }),
  fc("conflict_type", "Conflict Type", { headerKey: "headers.type" }),
  fc("action_taken", "Recusal", { headerKey: "headers.category" }),
  fc("created_at", "Declaration Date", { headerKey: "headers.date" }),
  BADGE("review_status", "Review Status"),
];
const scopeKey = (s: ReportScope) => s.tenant_id ?? "legacy";
const initial = (): ConflictQuery => ({ search: "", from: "", to: "", filters: {} });
const message = (e: unknown) => e instanceof Error ? e.message : "Conflict register unavailable";
const permitted = (a: ReturnType<typeof readAccessSnapshot>) => hasAccess("arc_view", a) && hasAccess("mtg_view", a);

export function ScopedConflictRegisterPage() {
  const access = useAccessSnapshot(), allowed = permitted(access);
  const [scopes, setScopes] = useState<ReportScope[] | null>(null);
  const [scopeError, setScopeError] = useState<string | null>(null);
  const [selected, setSelected] = useState("");
  const [query, setQuery] = useState<ConflictQuery>(initial);
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<{ key: string; scope: string; result?: ConflictResult; error?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [printing, setPrinting] = useState<ConflictResult | null>(null);
  const active = useRef(true), inFlight = useRef(false), keyRef = useRef("");
  const chosen = scopes?.find(s => scopeKey(s) === selected);
  const valid = !query.from || !query.to || query.from <= query.to;
  const key = JSON.stringify([selected, query, retry]); keyRef.current = key;
  const visible = allowed && valid && state?.key === key ? state : null;
  const result = visible?.result;
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => {
    let cancelled = false;
    setScopes(null); setScopeError(null); setSelected(""); setState(null); setQuery(initial()); setPrinting(null);
    if (access.loaded && allowed) void conflictScopes().then(items => {
      if (cancelled) return;
      setScopes(items); if (items.length === 1) setSelected(scopeKey(items[0]));
    }).catch(e => { if (!cancelled) setScopeError(message(e)); });
    return () => { cancelled = true; };
  }, [access.loaded, allowed, retry]);
  useEffect(() => {
    if (!allowed || !chosen || !valid) return;
    const current = () => active.current && keyRef.current === key && permitted(readAccessSnapshot());
    const timer = window.setTimeout(() => {
      void collectConflicts(chosen.tenant_id, query, "read", current)
        .then(data => { if (current()) setState({ key, scope: selected, result: data }); })
        .catch(e => { if (current()) setState({ key, scope: selected, error: message(e) }); });
    }, query.search ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [allowed, chosen, key, query, selected, valid]);
  useEffect(() => { setPrinting(null); }, [key, allowed]);
  useEffect(() => {
    if (!printing) return;
    const clear = () => setPrinting(null);
    window.addEventListener("afterprint", clear, { once: true });
    const timer = window.setTimeout(() => { try { window.print(); } catch { clear(); toast.error("Unable to print."); } }, 0);
    return () => { window.clearTimeout(timer); window.removeEventListener("afterprint", clear); };
  }, [printing]);
  const onQuery = useCallback((search: string, filters: Record<string, string>) => {
    const dimensions: Record<string, string> = {};
    for (const field of CONFLICT_FIELDS) if (filters[field] && filters[field] !== "All") dimensions[field] = filters[field];
    const next = { search, from: filters.from ?? "", to: filters.to ?? "", filters: dimensions };
    setQuery(old => JSON.stringify(old) === JSON.stringify(next) ? old : next);
  }, []);
  async function prepare(purpose: "export" | "print") {
    const permission = purpose === "export" ? "rep_export" : "rep_print";
    if (!chosen || !result || inFlight.current || !hasAccess(permission, readAccessSnapshot())) return;
    const current = () => active.current && keyRef.current === key && permitted(readAccessSnapshot()) && hasAccess(permission, readAccessSnapshot());
    inFlight.current = true; setBusy(true);
    try {
      const fresh = await collectConflicts(chosen.tenant_id, query, purpose, current);
      if (!current() || fresh.fingerprint !== result.fingerprint) throw new Error("Conflict register changed. Refresh and retry.");
      if (purpose === "export") downloadReport("conflict-register", cols, fresh.rows);
      else setPrinting(fresh);
    } catch (e) { if (active.current) toast.error(message(e)); }
    finally { inFlight.current = false; if (active.current) setBusy(false); }
  }
  if (access.loaded && !allowed) return <p role="alert">Conflict register access denied.</p>;
  if (!access.loaded || (!scopes && !scopeError)) return <p role="status">Loading conflict workspaces…</p>;
  if (scopeError) return <section role="alert">{scopeError} <button type="button" onClick={() => setRetry(v => v + 1)}>Retry</button></section>;
  if (!scopes?.length) return <p role="status">No authorized conflict workspace is available.</p>;
  const options = result?.options ?? (state?.scope === selected ? state.result?.options : undefined);
  const cfg: PageCfg = {
    title: "Conflict of Interest Register", desc: "Register of declared conflicts of interest by board and committee members.",
    cols, drawerCols: CONFLICT_DRAWER_COLS, drawerTitle: "Conflict of Interest Details", actions: ROW_VIEW,
    mobileCardMapping: { primary: "declared_by", identifier: "conflict_id", meta: ["meeting_id", "conflict_type", "action_taken"],
      status: "review_status", date: "created_at" },
    filters: buildConflictRegisterFilters([]).map(f => f.type === "select" ? { ...f, options: ["All", ...(options?.[f.key] ?? [])] } : f),
    rows: result?.rows ?? [], hideStatusTabs: true, tableRefreshing: !visible && Boolean(chosen && valid),
    onRemoteQueryChange: onQuery, remoteSearchMaxLength: 200, searchPlaceholder: "Search conflict declarations",
    dataError: visible?.error ?? null, dataErrorTitle: "Conflict register unavailable", dataErrorDescription: visible?.error,
    onDataRetry: () => setRetry(v => v + 1),
    kpis: result ? [
      { label: "Declared Conflicts", value: String(result.total), tone: "primary" },
      { label: "Pending Review", value: String(result.metrics.pending), tone: "warning" },
      { label: "Confirmed", value: String(result.metrics.confirmed), tone: "error" },
      { label: "Dismissed", value: String(result.metrics.dismissed), tone: "success" },
    ] : undefined,
    showExport: Boolean(result && !busy && hasAccess("rep_export", access)),
    showPrint: Boolean(result && !busy && hasAccess("rep_print", access)),
    onExport: () => void prepare("export"), onPrint: () => void prepare("print"),
  };
  return <>
    <label>Workspace <select aria-label="Conflict workspace" value={selected} onChange={e => { setSelected(e.target.value); setState(null); }}>
      <option value="" disabled>Select a workspace</option>
      {scopes.map(s => <option key={scopeKey(s)} value={scopeKey(s)}>{s.label}</option>)}
    </select></label>
    {!chosen ? <p role="status">Select a workspace to view its conflicts.</p> : <>
      {!valid && <p role="alert">The start date must be on or before the end date.</p>}
      {!visible && valid && <p role="status">Loading conflicts…</p>}
      {busy && <p role="status">Preparing the authorized report…</p>}
      <GenPage key={selected} cfg={cfg} />
    </>}
    {printing && chosen && allowed && hasAccess("rep_print", access) &&
      <AnalyticsPrint title="Conflict of Interest Register" workspace={chosen.label} cols={cols} rows={printing.rows} />}
  </>;
}
