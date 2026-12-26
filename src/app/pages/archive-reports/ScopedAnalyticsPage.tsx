import React, { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { GenPage } from "../../components/pages/GeneratedTablePage";
import { ROW_VIEW } from "../../data/modulePageConfigs";
import { hasAccess, readAccessSnapshot, useAccessSnapshot } from "../../services/supabase/convayAccess";
import type { PageCfg } from "../modulePageUtils";
import { todayInLocalTime } from "./actionRegisterView";
import { ANALYTICS_PRESENTATION, reportDrawer, reportFilters, reportKpis } from "./analyticsPresentation";
import { AnalyticsPrint, downloadReport } from "./analyticsOutput";
import { collectScopedReport, listReportScopes, REPORT_PERMISSIONS, type ReportId, type ReportQuery,
  type ReportResult, type ReportScope } from "./scopedAnalytics";

const scopeKey = (scope: ReportScope) => scope.tenant_id ?? "legacy";
const initialQuery = (): ReportQuery => ({ search: "", from: "", to: "", body: "", dimensions: {}, today: todayInLocalTime(new Date()) });
const errorText = (e: unknown) => e instanceof Error ? e.message : "Report could not be loaded";

export function ScopedAnalyticsPage({ report }: { report: ReportId }) {
  const access = useAccessSnapshot();
  const allowed = hasAccess(REPORT_PERMISSIONS[report], access);
  const [scopes, setScopes] = useState<{ report: ReportId; items: ReportScope[] } | null>(null);
  const [scopeError, setScopeError] = useState<string | null>(null);
  const [selected, setSelected] = useState("");
  const [query, setQuery] = useState<ReportQuery>(initialQuery);
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<{ key: string; scope: string; result?: ReportResult; error?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [printing, setPrinting] = useState<ReportResult | null>(null);
  const inFlight = useRef(false);
  const active = useRef(true);
  const keyRef = useRef("");
  const presentation = ANALYTICS_PRESENTATION[report];
  const available = scopes?.report === report ? scopes.items : null;
  const chosen = available?.find(s => scopeKey(s) === selected);
  const workspace = chosen ? scopeKey(chosen) : "";
  const valid = !query.from || !query.to || query.from <= query.to;
  const key = JSON.stringify([report, workspace, query, retry]);
  keyRef.current = key;
  const visible = allowed && valid && state?.key === key ? state : null;
  const result = visible?.result;
  const loading = Boolean(allowed && chosen && valid && !visible);

  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => {
    let cancelled = false;
    setScopes(null); setScopeError(null); setSelected(""); setQuery(initialQuery()); setState(null); setPrinting(null);
    if (access.loaded && allowed) void listReportScopes(report).then(items => {
      if (cancelled) return;
      setScopes({ report, items });
      if (items.length === 1) setSelected(scopeKey(items[0]));
    }).catch(e => { if (!cancelled) setScopeError(errorText(e)); });
    return () => { cancelled = true; };
  }, [access.loaded, allowed, report, retry]);

  useEffect(() => {
    if (!allowed || !chosen || !valid) return;
    const current = () => active.current && keyRef.current === key && hasAccess(REPORT_PERMISSIONS[report], readAccessSnapshot());
    const timer = window.setTimeout(() => {
      void collectScopedReport(report, chosen.tenant_id, query, "read", current)
        .then(data => { if (current()) setState({ key, scope: workspace, result: data }); })
        .catch(e => { if (current()) setState({ key, scope: workspace, error: errorText(e) }); });
    }, query.search ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [allowed, chosen, key, query, report, valid, workspace]);

  useEffect(() => { setPrinting(null); }, [key, allowed]);
  useEffect(() => {
    if (!printing) return;
    const clear = () => setPrinting(null);
    window.addEventListener("afterprint", clear, { once: true });
    const timer = window.setTimeout(() => {
      try { window.print(); } catch { clear(); toast.error("Unable to print the report."); }
    }, 0);
    return () => { window.clearTimeout(timer); window.removeEventListener("afterprint", clear); };
  }, [printing]);

  const onRemoteQueryChange = useCallback((search: string, filters: Record<string, string>) => {
    const dimensions: Record<string, string> = {};
    for (const { key: field } of ANALYTICS_PRESENTATION[report].dimensions) {
      if (filters[field] && filters[field] !== "All") dimensions[field] = filters[field];
    }
    const body = filters.body_scope && filters.body_scope !== "All" ? filters.body_scope : "";
    const next = { search, from: filters.from ?? "", to: filters.to ?? "", body, dimensions, today: todayInLocalTime(new Date()) };
    setQuery(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
  }, [report]);

  async function prepare(purpose: "export" | "print") {
    const permission = purpose === "export" ? "rep_export" : "rep_print";
    if (!chosen || !result || inFlight.current || !hasAccess(permission, readAccessSnapshot())) return;
    const current = () => active.current && keyRef.current === key
      && hasAccess(REPORT_PERMISSIONS[report], readAccessSnapshot()) && hasAccess(permission, readAccessSnapshot());
    inFlight.current = true; setBusy(true);
    try {
      const fresh = await collectScopedReport(report, chosen.tenant_id, query, purpose, current);
      if (!current() || fresh.fingerprint !== result.fingerprint) throw new Error("Report changed. Refresh and retry.");
      if (purpose === "export") downloadReport(report, presentation.cols, fresh.rows);
      else setPrinting(fresh);
    } catch (e) { if (active.current) toast.error(errorText(e)); }
    finally { inFlight.current = false; if (active.current) setBusy(false); }
  }

  if (access.loaded && !allowed) return <p role="alert">Report access denied.</p>;
  if (!access.loaded || (!available && !scopeError)) return <p role="status">Loading report workspaces…</p>;
  if (scopeError) return <section role="alert">{scopeError} <button type="button" onClick={() => setRetry(v => v + 1)}>Retry</button></section>;
  if (!available?.length) return <p role="status">No authorized report workspace is available.</p>;

  // Retain available filter choices while a new query is loading in the same workspace.
  const options = result?.options ?? (state?.scope === workspace ? state.result?.options : undefined);
  const cfg: PageCfg = {
    title: presentation.title, desc: presentation.description, cols: presentation.cols,
    drawerCols: reportDrawer(presentation),
    drawerTitle: report === "governance" ? "Governance Body Details"
      : report === "meeting_performance" || report === "participation" ? "Meeting Details" : "Decision Details",
    actions: ROW_VIEW, mobileCardMapping: presentation.mobile,
    filters: reportFilters(report, options), rows: result?.rows ?? [], hideStatusTabs: true,
    onRemoteQueryChange, remoteSearchMaxLength: 200, tableRefreshing: loading,
    dataError: visible?.error ?? null, dataErrorTitle: "Report unavailable",
    dataErrorDescription: visible?.error, onDataRetry: () => setRetry(v => v + 1),
    kpis: result ? reportKpis(report, result) : undefined,
    showExport: Boolean(result && !busy && hasAccess("rep_export", access)),
    showPrint: Boolean(result && !busy && hasAccess("rep_print", access)),
    onExport: () => void prepare("export"), onPrint: () => void prepare("print"),
  };
  return <>
    <label>Workspace {" "}<select aria-label="Report workspace" value={selected} onChange={e => { setSelected(e.target.value); setState(null); }}>
      <option value="" disabled>Select a workspace</option>
      {available.map(s => <option key={scopeKey(s)} value={scopeKey(s)}>{s.label}</option>)}
    </select></label>
    {!chosen ? <p role="status">Select a workspace to view its report.</p> : <>
      {!valid && <p role="alert">The start date must be on or before the end date.</p>}
      {loading && <p role="status">Loading report…</p>}
      {busy && <p role="status">Preparing the authorized report…</p>}
      <GenPage key={report + ":" + workspace} cfg={cfg} />
    </>}
    {printing && chosen && allowed && hasAccess("rep_print", access) && <AnalyticsPrint title={presentation.title}
      workspace={chosen.label} cols={presentation.cols} rows={printing.rows} />}
  </>;
}
