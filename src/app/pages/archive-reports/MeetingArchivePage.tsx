import React, { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { archiveRecordPath } from "./archiveRecordPath";
import { GenPage } from "../../components/pages/GeneratedTablePage";
import type { PageCfg, TableRow } from "../modulePageUtils";
import { fc, BADGE } from "../modulePageUtils";
import { buildMeetingRegisterFilters } from "../return-register/meetingRegisterReadiness";
import { ROW_VIEW } from "../../data/modulePageConfigs";
import { MEETING_DRAWER_COLS } from "../boardMeetingDrawerSchemas";
import { getAuthSessionEpoch } from "../../services/supabase/convayAuth";
import { hasAccess, readAccessSnapshot, useAccessSnapshot, type AccessSnapshot } from "../../services/supabase/convayAccess";
import { AnalyticsPrint, downloadReport } from "./analyticsOutput";
import { collectMeetingArchive, meetingArchiveScopes, ARCHIVE_MEETING_DIMENSIONS,
  type MeetingArchiveQuery, type MeetingArchiveResult } from "./scopedMeetingArchive";
import type { ReportScope } from "./scopedAnalytics";

const initial = (): MeetingArchiveQuery => ({ search: "", from: "", to: "", filters: {} });
const scopeKey = (s: ReportScope) => s.tenant_id ?? "legacy";
const allowed = (a: AccessSnapshot) => a.loaded && hasAccess("arc_view", a) && hasAccess("mtg_view", a);
const message = (e: unknown) => e instanceof Error ? e.message : "Meeting archive unavailable.";
const cols = [
  fc("meeting_title", "Meeting Title", { headerKey: "headers.meetingTitle" }),
  fc("committee", "Committee", { headerKey: "headers.committee" }),
  fc("meeting_date", "Date", { headerKey: "headers.date" }),
  fc("chairperson", "Chairperson", { headerKey: "headers.submittedBy" }),
  fc("participant_count", "Participants", { headerKey: "headers.totalEntry" }),
  BADGE("approval_status", "Status"),
];

export function MeetingArchivePage() {
  const navigate = useNavigate(), access = useAccessSnapshot(), permitted = allowed(access);
  const [scopes, setScopes] = useState<ReportScope[] | null>(null), [scopeError, setScopeError] = useState("");
  const [selected, setSelected] = useState(""), [query, setQuery] = useState<MeetingArchiveQuery>(initial);
  const [retry, setRetry] = useState(0), [status, setStatus] = useState("all"), [busy, setBusy] = useState(false);
  const [state, setState] = useState<{ key: string; scope: string; result?: MeetingArchiveResult; error?: string } | null>(null);
  const [printing, setPrinting] = useState<{ rows: TableRow[]; key: string; epoch: number; label: string } | null>(null);
  const active = useRef(true), inFlight = useRef(false), keyRef = useRef(""), outputKey = useRef("");
  const chosen = scopes?.find(s => scopeKey(s) === selected);
  const valid = !query.from || !query.to || query.from <= query.to;
  const key = JSON.stringify([selected, query, retry, getAuthSessionEpoch()]); keyRef.current = key;
  const viewKey = JSON.stringify([key, status]); outputKey.current = viewKey;
  const visible = permitted && valid && state?.key === key ? state : null, result = visible?.result;
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => {
    let cancelled = false;
    setScopes(null); setScopeError(""); setSelected(""); setState(null); setQuery(initial()); setStatus("all"); setPrinting(null);
    if (permitted) void meetingArchiveScopes().then(s => {
      if (cancelled) return; setScopes(s); if (s.length === 1) setSelected(scopeKey(s[0]));
    }).catch(e => { if (!cancelled) setScopeError(message(e)); });
    return () => { cancelled = true; };
  }, [permitted, retry]);
  useEffect(() => {
    if (!permitted || !chosen || !valid) return;
    const epoch = getAuthSessionEpoch();
    const current = () => active.current && keyRef.current === key && getAuthSessionEpoch() === epoch && allowed(readAccessSnapshot());
    const timer = window.setTimeout(() => {
      void collectMeetingArchive(chosen.tenant_id, query, "read", current)
        .then(data => { if (current()) setState({ key, scope: selected, result: data }); })
        .catch(e => { if (current()) setState({ key, scope: selected, error: message(e) }); });
    }, query.search ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [permitted, chosen, valid, key, query, selected]);
  useEffect(() => { setPrinting(null); }, [viewKey, permitted]);
  useEffect(() => {
    if (!printing) return;
    const clear = () => setPrinting(null);
    window.addEventListener("afterprint", clear, { once: true });
    const timer = window.setTimeout(() => {
      if (!active.current || outputKey.current !== printing.key || getAuthSessionEpoch() !== printing.epoch ||
          !allowed(readAccessSnapshot()) || !hasAccess("rep_print", readAccessSnapshot())) { clear(); return; }
      try { window.print(); } catch { clear(); toast.error("Unable to print the archive."); }
    }, 0);
    return () => { window.clearTimeout(timer); window.removeEventListener("afterprint", clear); };
  }, [printing]);
  const onQuery = useCallback((search: string, filters: Record<string, string>) => {
    const dimensions: Record<string, string> = {};
    for (const f of ARCHIVE_MEETING_DIMENSIONS) if (filters[f] && filters[f] !== "All") dimensions[f] = filters[f];
    const next = { search, from: filters.from ?? "", to: filters.to ?? "", filters: dimensions };
    setQuery(old => JSON.stringify(old) === JSON.stringify(next) ? old : next);
  }, []);
  async function prepare(purpose: "export" | "print") {
    const permission = purpose === "export" ? "rep_export" : "rep_print";
    if (!chosen || !result || inFlight.current || !allowed(readAccessSnapshot()) || !hasAccess(permission, readAccessSnapshot())) return;
    const epoch = getAuthSessionEpoch();
    const current = () => active.current && outputKey.current === viewKey && getAuthSessionEpoch() === epoch &&
      allowed(readAccessSnapshot()) && hasAccess(permission, readAccessSnapshot());
    inFlight.current = true; setBusy(true);
    try {
      const fresh = await collectMeetingArchive(chosen.tenant_id, query, purpose, current);
      if (!current() || fresh.fingerprint !== result.fingerprint) throw new Error("Meeting archive changed. Refresh and retry.");
      const rows = status === "all" ? fresh.rows : fresh.rows.filter(r => String(r.approval_status ?? "").toLowerCase() === status.toLowerCase());
      if (purpose === "export") downloadReport("meeting-archive", cols, rows);
      else setPrinting({ rows, key: viewKey, epoch, label: chosen.label });
    } catch (e) { if (current()) toast.error(message(e)); }
    finally { inFlight.current = false; if (active.current) setBusy(false); }
  }
  if (access.loaded && !permitted) return <p role="alert">Meeting archive access denied.</p>;
  if (!access.loaded || !scopes && !scopeError) return <p role="status">Loading archive workspaces…</p>;
  if (scopeError) return <section role="alert">{scopeError} <button type="button" onClick={() => setRetry(v => v + 1)}>Retry</button></section>;
  if (!scopes?.length) return <p role="status">No authorized archive workspace is available.</p>;
  const options = result?.options ?? (state?.scope === selected ? state.result?.options : undefined);
  const filters = buildMeetingRegisterFilters([]).map(f => f.type === "select"
    ? { ...f, options: ["All", ...(options?.[f.key] ?? []).filter(v => v.toLowerCase() !== "all").sort((a, b) => f.key === "meeting_year" ? b.localeCompare(a) : a.localeCompare(b))] } : f);
  const cfg: PageCfg = {
    title: "Meeting Archive", desc: "Archive of completed and closed board and committee meetings. Select a meeting to open its full record.",
    cols, mobileCardMapping: { primary: "meeting_title", identifier: "meeting_id", meta: ["committee", "chairperson"],
      status: "approval_status", date: "meeting_date" },
    filters, actions: ROW_VIEW, drawerActions: [{ id: "view_record", label: "Open Full Meeting Record", icon: ExternalLink, color: "#2563eb" }],
    drawerTitle: "Meeting Details", drawerCols: MEETING_DRAWER_COLS, rows: result?.rows ?? [],
    tableRefreshing: Boolean(chosen && valid && !visible), dataError: visible?.error ?? null,
    onDataRetry: () => setRetry(v => v + 1), onRemoteQueryChange: onQuery, onStatusTabChange: setStatus, remoteSearchMaxLength: 200,
    kpis: result ? [
      { label: "Archived Meetings", value: String(result.total), tone: "primary" },
      { label: "Awaiting Minutes", value: String(result.metrics.awaiting), tone: "warning" },
      { label: "Completed", value: String(result.metrics.completed), tone: "success" },
      { label: "Minutes Approved", value: String(result.metrics.minutes_approved), tone: "success" },
    ] : [],
    showExport: Boolean(result && !busy && hasAccess("rep_export", access)),
    showPrint: Boolean(result && !busy && hasAccess("rep_print", access)),
    onExport: () => void prepare("export"), onPrint: () => void prepare("print"),
    onCustomAction(actionId, row) {
      if (actionId === "view_record") try { navigate(archiveRecordPath(row.id ?? row.meeting_id)); }
      catch (e) { toast.error(message(e)); }
    },
  };
  return <>
    <label>Workspace <select aria-label="Meeting archive workspace" value={selected} onChange={e => {
      setSelected(e.target.value); setState(null); setQuery(initial()); setStatus("all");
    }}><option value="" disabled>Select a workspace</option>
      {scopes.map(s => <option key={scopeKey(s)} value={scopeKey(s)}>{s.label}</option>)}</select></label>
    {!chosen ? <p role="status">Select a workspace to view its archive.</p> : <>
      {!valid && <p role="alert">The start date must be on or before the end date.</p>}
      {busy && <p role="status">Preparing the authorized archive…</p>}
      <GenPage key={selected} cfg={cfg} />
    </>}
    {printing && chosen && printing.key === viewKey && allowed(access) && hasAccess("rep_print", access) &&
      <AnalyticsPrint title="Meeting Archive" workspace={printing.label} cols={cols} rows={printing.rows} />}
  </>;
}
