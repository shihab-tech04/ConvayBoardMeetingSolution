import React, { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { GenPage } from "../../components/pages/GeneratedTablePage";
import { Button } from "../../components/buttons/Button";
import type { PageCfg } from "../modulePageUtils";
import { fc, dg, BADGE } from "../modulePageUtils";
import { ROW_VIEW } from "../../data/modulePageConfigs";
import { hasAccess, readAccessSnapshot, useAccessSnapshot } from "../../services/supabase/convayAccess";
import {
  auditEventRow, listAuditScopes, readAuditPage,
  EMPTY_AUDIT_QUERY, type AuditCursor, type AuditEvent, type AuditQuery, type AuditScope,
} from "./auditTrailEvidence";
import { AuditPrintDocument, collectAuditReport, downloadAuditCsv } from "./auditTrailReports";

const AUDIT_DRAWER_COLS = [
  dg("Event Summary", [
    { key: "audit_id", label: "Audit ID" },
    { key: "timestamp", label: "Timestamp" },
    { key: "actor_name", label: "Actor" },
    { key: "action", label: "Action", badge: true },
    { key: "status", label: "Result", badge: true },
  ]),
  dg("Target & Context", [
    { key: "entity_type", label: "Module / Entity" },
    { key: "entity_id", label: "Record Reference" },
    { key: "details", label: "Event Details" },
  ]),
];

const scopeKey = (s: AuditScope) => s.tenant_id ?? "legacy";
const message = (e: unknown) => e instanceof Error ? e.message : "Audit records could not be loaded";
type PageState = {
  key: string;
  events: AuditEvent[];
  cursor: AuditCursor | null;
  loading: boolean;
  error: string | null;
};

export function AuditTrailPage() {
  const access = useAccessSnapshot();
  const canView = hasAccess("admin_audit_log", access);
  const canExport = hasAccess("rep_export", access);
  const canPrint = hasAccess("rep_print", access);
  const [query, setQuery] = useState<AuditQuery>(EMPTY_AUDIT_QUERY);
  const [reportBusy, setReportBusy] = useState(false);
  const reportInFlight = useRef(false);
  const [printReport, setPrintReport] = useState<{ events: AuditEvent[]; workspace: string } | null>(null);
  const onRemoteQueryChange = useCallback((search: string, filters: Record<string, string>) => {
    const next = { search, from: filters.from ?? "", to: filters.to ?? "" };
    setQuery(previous => previous.search === next.search && previous.from === next.from && previous.to === next.to ? previous : next);
  }, []);
  const validQuery = !query.from || !query.to || query.from <= query.to;
  const [scopes, setScopes] = useState<AuditScope[] | null>(null);
  const [scopeError, setScopeError] = useState<string | null>(null);
  const [selected, setSelected] = useState("");
  const [retry, setRetry] = useState(0);
  const [pageRetry, setPageRetry] = useState(0);
  const [page, setPage] = useState<PageState | null>(null);
  const generation = useRef(0);

  useEffect(() => {
    let cancelled = false;
    setScopes(null);
    setScopeError(null);
    setSelected("");
    if (access.loaded && canView) {
      void listAuditScopes().then(result => {
        if (cancelled) return;
        setScopes(result);
        if (result.length === 1) setSelected(scopeKey(result[0]));
      }).catch(error => { if (!cancelled) setScopeError(message(error)); });
    }
    return () => { cancelled = true; };
  }, [access.loaded, canView, retry]);

  const chosen = scopes?.find(s => scopeKey(s) === selected);
  const chosenKey = chosen ? scopeKey(chosen) : "";
  const chosenTenant = chosen?.tenant_id;
  useEffect(() => {
    const current = ++generation.current;
    setPage(null);
    if (!canView || !chosenKey || chosenTenant === undefined) return;
    if (!validQuery) {
      setPage({ key: chosenKey, events: [], cursor: null, loading: false, error: null });
      return;
    }
    setPage({ key: chosenKey, events: [], cursor: null, loading: true, error: null });
    const timer = window.setTimeout(() => {
      void readAuditPage(chosenTenant, null, query).then(result => {
        if (generation.current !== current) return;
        setPage({ key: chosenKey, events: result.events, cursor: result.next_cursor, loading: false, error: null });
      }).catch(error => {
        if (generation.current !== current) return;
        setPage({ key: chosenKey, events: [], cursor: null, loading: false, error: message(error) });
      });
    }, query.search ? 250 : 0);
    return () => { window.clearTimeout(timer); generation.current++; };
  }, [canView, chosenKey, chosenTenant, pageRetry, query, validQuery]);

  useEffect(() => {
    if (!canView || !canPrint) setPrintReport(null);
  }, [canView, canPrint]);
  useEffect(() => {
    if (!printReport) return;
    const clear = () => setPrintReport(null);
    window.addEventListener("afterprint", clear, { once: true });
    const timer = window.setTimeout(() => {
      try { window.print(); } catch { clear(); toast.error("Unable to print the audit report."); }
    }, 0);
    return () => { window.clearTimeout(timer); window.removeEventListener("afterprint", clear); };
  }, [printReport]);

  async function loadOlder() {
    if (!page?.cursor || page.loading || !chosen || page.key !== chosenKey) return;
    const current = generation.current;
    const before = page.cursor;
    setPage({ ...page, loading: true, error: null });
    try {
      const result = await readAuditPage(chosen.tenant_id, before, query);
      if (generation.current !== current) return;
      setPage(previous => {
        if (!previous || previous.key !== chosenKey) return previous;
        const ids = new Set(previous.events.map(e => e.event_id));
        return { ...previous, events: [...previous.events, ...result.events.filter(e => !ids.has(e.event_id))],
          cursor: result.next_cursor, loading: false, error: null };
      });
    } catch (error) {
      if (generation.current === current) setPage(previous => previous && previous.key === chosenKey
        ? { ...previous, loading: false, error: message(error) } : previous);
    }
  }

  async function prepareReport(purpose: "export" | "print") {
    if (!chosen || !validQuery || reportInFlight.current || !canView || !(purpose === "export" ? canExport : canPrint)) return;
    const current = generation.current;
    reportInFlight.current = true;
    setReportBusy(true);
    try {
      const events = await collectAuditReport(chosen.tenant_id, query, purpose, () => generation.current === current);
      const latest = readAccessSnapshot();
      if (generation.current !== current || !hasAccess("admin_audit_log", latest)
        || !hasAccess(purpose === "export" ? "rep_export" : "rep_print", latest)) {
        throw new Error("Audit access changed. Please retry.");
      }
      if (purpose === "export") downloadAuditCsv(events);
      else setPrintReport({ events, workspace: chosen.label });
    } catch (error) { toast.error(message(error)); }
    finally { reportInFlight.current = false; setReportBusy(false); }
  }

  const visible = canView && page?.key === chosenKey && chosenKey ? page : null;
  const denied = access.loaded && !canView;
  const error = denied ? "Audit trail records require the admin_audit_log permission." : scopeError;
  // Keep search and filters mounted while a new query is loading or fails.
  const loading = !access.loaded || (canView && scopes === null && !scopeError)
    || Boolean(chosenKey && !visible);
  const cfg: PageCfg = {
    title: "Audit Trail", titleKey: "userActivityReport.title",
    desc: "Inspect recorded governance activity in an authorized workspace.",
    descKey: "userActivityReport.desc",
    cols: [fc("audit_id", "Audit ID"), fc("timestamp", "Timestamp"), fc("actor_name", "Actor"),
      fc("action", "Action"), fc("entity_type", "Module"), fc("entity_id", "Reference"), BADGE("status", "Status")],
    mobileCardMapping: { primary: "action", identifier: "audit_id", meta: ["actor_name", "entity_type", "entity_id"],
      status: "status", date: "timestamp" },
    filters: [
      { key: "from", label: "From Date", type: "date" }, { key: "to", label: "To Date", type: "date" },
    ],
    actions: ROW_VIEW, drawerTitle: "Audit Event Details", drawerCols: AUDIT_DRAWER_COLS,
    rows: visible?.events.map(auditEventRow) ?? [], dataLoading: loading,
    dataError: error, dataErrorTitle: denied ? "Audit trail access denied" : "Audit trail unavailable",
    dataErrorDescription: error ?? undefined,
    onDataRetry: denied ? undefined : () => scopeError ? setRetry(v => v + 1) : setPageRetry(v => v + 1),
    searchPlaceholder: "Search audit events", onRemoteQueryChange, remoteSearchMaxLength: 200,
    showExport: Boolean(canView && canExport && chosen && validQuery && !reportBusy),
    showPrint: Boolean(canView && canPrint && chosen && validQuery && !reportBusy),
    onExport: () => void prepareReport("export"), onPrint: () => void prepareReport("print"),
  };

  return <>
    {canView && scopes && <section style={{ marginBottom: 16 }}>
      {scopes.length > 0 ? <label>
        Workspace{" "}
        <select aria-label="Audit workspace" value={selected} onChange={e => setSelected(e.target.value)}
          style={{ padding: "0.5rem 0.75rem", borderRadius: 8, border: "1px solid var(--border)",
            background: "var(--card)", color: "var(--foreground)" }}>
          <option value="" disabled>Select a workspace</option>
          {scopes.map(s => <option key={scopeKey(s)} value={scopeKey(s)}>{s.label}</option>)}
        </select>
      </label> : <p role="status">No authorized audit workspace is available.</p>}
      {chosen && <p style={{ fontSize: 13, color: "var(--color-text-secondary)" }}>
        Older registry changes without recorded workspace ownership are excluded. Dates use UTC.
      </p>}
    </section>}
    {!validQuery && <p role="alert">The start date must be on or before the end date.</p>}
    {reportBusy && <p role="status">Preparing the authorized report…</p>}
    {visible?.loading && visible.events.length === 0 && <p role="status">Loading audit events…</p>}
    <GenPage cfg={cfg} />
    {printReport && canView && canPrint && <AuditPrintDocument {...printReport} />}
    {visible?.error && <p role="alert">{visible.error}{" "}
      <Button type="button" variant="secondary" size="sm" onClick={() => setPageRetry(v => v + 1)}>Retry loading</Button>
    </p>}
    {visible?.cursor && <Button type="button" variant="secondary" size="sm" disabled={visible.loading}
      onClick={() => void loadOlder()}>{visible.loading ? "Loading" : "Load older events"}</Button>}
  </>;
}
