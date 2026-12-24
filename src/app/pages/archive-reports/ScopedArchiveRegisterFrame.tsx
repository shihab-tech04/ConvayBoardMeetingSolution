import React, { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { getAuthSessionEpoch } from "../../services/supabase/convayAuth";
import { hasAccess, readAccessSnapshot, useAccessSnapshot, type AccessSnapshot } from "../../services/supabase/convayAccess";
import type { ColDef } from "../modulePageUtils";
import { AnalyticsPrint, downloadReport } from "./analyticsOutput";
import type { ReportScope } from "./scopedAnalytics";
import { archiveRegisterScopes, collectArchiveRegister, REGISTER_DIMENSIONS, REGISTER_PERMISSIONS,
  type ArchiveRegisterKind, type RegisterQuery, type RegisterResult } from "./scopedArchiveRegisters";

const initial = (): RegisterQuery => ({ search: "", from: "", to: "", filters: {} });
const allowed = (kind: ArchiveRegisterKind, a: AccessSnapshot) => a.loaded && hasAccess("arc_view", a) && hasAccess(REGISTER_PERMISSIONS[kind], a);
const scopeKey = (s: ReportScope) => s.tenant_id ?? "legacy";
const errorText = (e: unknown) => e instanceof Error ? e.message : "Archive register unavailable.";
export function useScopedArchiveRegister(kind: ArchiveRegisterKind) {
  const access = useAccessSnapshot(), permitted = allowed(kind, access);
  const [scopes, setScopes] = useState<ReportScope[] | null>(null), [scopeError, setScopeError] = useState("");
  const [selected, setSelected] = useState(""), [query, setQuery] = useState<RegisterQuery>(initial);
  const [retry, setRetry] = useState(0), [busy, setBusy] = useState(false);
  const [state, setState] = useState<{ key: string; scope: string; result?: RegisterResult; error?: string } | null>(null);
  const [printing, setPrinting] = useState<{ result: RegisterResult; title: string; cols: ColDef[]; epoch: number; key: string } | null>(null);
  const active = useRef(true), inFlight = useRef(false), keyRef = useRef("");
  const chosen = scopes?.find(s => scopeKey(s) === selected);
  const valid = !query.from || !query.to || query.from <= query.to;
  const key = JSON.stringify([kind, selected, query, retry, getAuthSessionEpoch()]); keyRef.current = key;
  const visible = permitted && valid && state?.key === key ? state : null;
  const result = visible?.result;
  const refresh = useCallback(() => setRetry(x => x + 1), []);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => {
    let cancelled = false;
    setScopes(null); setScopeError(""); setSelected(""); setState(null); setQuery(initial()); setPrinting(null);
    if (permitted) void archiveRegisterScopes(kind).then(s => {
      if (cancelled) return; setScopes(s); if (s.length === 1) setSelected(scopeKey(s[0]));
    }).catch(e => { if (!cancelled) setScopeError(errorText(e)); });
    return () => { cancelled = true; };
  }, [kind, permitted, retry]);
  useEffect(() => {
    if (!permitted || !chosen || !valid) return;
    const epoch = getAuthSessionEpoch();
    const current = () => active.current && keyRef.current === key && getAuthSessionEpoch() === epoch && allowed(kind, readAccessSnapshot());
    const timer = window.setTimeout(() => {
      void collectArchiveRegister(kind, chosen.tenant_id, query, "read", current)
        .then(data => { if (current()) setState({ key, scope: selected, result: data }); })
        .catch(e => { if (current()) setState({ key, scope: selected, error: errorText(e) }); });
    }, query.search ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [permitted, chosen, valid, kind, key, query, selected]);
  useEffect(() => { setPrinting(null); }, [key, permitted]);
  useEffect(() => {
    if (!printing) return;
    const clear = () => setPrinting(null);
    window.addEventListener("afterprint", clear, { once: true });
    const timer = window.setTimeout(() => {
      if (!active.current || keyRef.current !== printing.key || getAuthSessionEpoch() !== printing.epoch ||
        !allowed(kind, readAccessSnapshot()) || !hasAccess("rep_print", readAccessSnapshot())) { clear(); return; }
      try { window.print(); } catch { clear(); toast.error("Unable to print the register."); }
    }, 0);
    return () => { window.clearTimeout(timer); window.removeEventListener("afterprint", clear); };
  }, [printing, kind]);
  const onQuery = useCallback((search: string, filters: Record<string, string>) => {
    const dimensions: Record<string, string> = {};
    for (const f of REGISTER_DIMENSIONS[kind]) if (filters[f] && filters[f] !== "All") dimensions[f] = filters[f];
    const next = { search, from: kind === "attendance" ? "" : filters.from ?? "", to: kind === "attendance" ? "" : filters.to ?? "", filters: dimensions };
    setQuery(old => JSON.stringify(old) === JSON.stringify(next) ? old : next);
  }, [kind]);
  async function prepare(purpose: "export" | "print", title: string, cols: ColDef[]) {
    const permission = purpose === "export" ? "rep_export" : "rep_print";
    if (!chosen || !result || inFlight.current || !allowed(kind, readAccessSnapshot()) || !hasAccess(permission, readAccessSnapshot())) return;
    const epoch = getAuthSessionEpoch();
    const current = () => active.current && keyRef.current === key && getAuthSessionEpoch() === epoch &&
      allowed(kind, readAccessSnapshot()) && hasAccess(permission, readAccessSnapshot());
    inFlight.current = true; setBusy(true);
    try {
      const fresh = await collectArchiveRegister(kind, chosen.tenant_id, query, purpose, current);
      if (!current() || fresh.fingerprint !== result.fingerprint) throw new Error("Archive register changed. Refresh and retry.");
      if (purpose === "export") downloadReport(kind, cols, fresh.rows);
      else setPrinting({ result: fresh, title: title + " · " + chosen.label, cols, epoch, key });
    } catch (e) { if (current()) toast.error(errorText(e)); }
    finally { inFlight.current = false; if (active.current) setBusy(false); }
  }
  return { kind, permitted, accessLoaded: access.loaded, scopes, scopeError, selected, chosen, valid, result, printing, busy,
    items: result?.rows ?? [], options: result?.options ?? (state?.scope === selected ? state.result?.options : undefined),
    loading: Boolean(chosen && valid && !visible), error: visible?.error ?? null, refresh, onQuery, prepare,
    select: (value: string) => { setSelected(value); setState(null); setQuery(initial()); },
    canExport: Boolean(result && !busy && hasAccess("rep_export", access)),
    canPrint: Boolean(result && !busy && hasAccess("rep_print", access)),
  };
}
export type ScopedArchiveRegisterState = ReturnType<typeof useScopedArchiveRegister>;
export function ScopedArchiveRegisterFrame({ state, children }: { state: ScopedArchiveRegisterState; children: React.ReactNode }) {
  if (state.accessLoaded && !state.permitted) return <p role="alert">Archive register access denied.</p>;
  if (!state.accessLoaded || !state.scopes && !state.scopeError) return <p role="status">Loading archive workspaces…</p>;
  if (state.scopeError) return <section role="alert">{state.scopeError} <button type="button" onClick={state.refresh}>Retry</button></section>;
  if (!state.scopes?.length) return <p role="status">No authorized archive workspace is available.</p>;
  return <>
    <label>Workspace <select aria-label="Archive workspace" value={state.selected} onChange={e => state.select(e.target.value)}>
      <option value="" disabled>Select a workspace</option>
      {state.scopes.map(s => <option key={scopeKey(s)} value={scopeKey(s)}>{s.label}</option>)}
    </select></label>
    {!state.chosen ? <p role="status">Select a workspace to view its register.</p> : <>
      {!state.valid && <p role="alert">The start date must be on or before the end date.</p>}
      {state.busy && <p role="status">Preparing the authorized register…</p>}{children}
    </>}
    {state.printing && state.canPrint && <AnalyticsPrint title={state.printing.title} workspace={state.chosen?.label ?? ""}
      cols={state.printing.cols} rows={state.printing.result.rows} />}
  </>;
}
