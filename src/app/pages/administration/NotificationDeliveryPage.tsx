import React, { useEffect, useRef, useState } from "react";
import { RotateCw } from "lucide-react";
import { GenPage } from "../../components/pages/GeneratedTablePage";
import { AppModal } from "../../components/modals/AppModal";
import { PrimaryButton } from "../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../components/buttons/SecondaryButton";
import { AppSearchField } from "../../components/forms/AppSearchField";
import { ROW_VIEW } from "../../data/modulePageConfigs";
import { getAuthSessionEpoch, subscribeAuthSessionChange } from "../../services/supabase/convayAuth";
import { hasAccess, readAccessSnapshot, useAccessSnapshot } from "../../services/supabase/convayAccess";
import { BADGE, dg, fc, type PageCfg } from "../modulePageUtils";
import type { ReportScope } from "../archive-reports/scopedAnalytics";
import { notificationRuleScopes, writeNotificationRule } from "./notificationRules";
import { deliveryCsv, deliveryPage, exportDelivery, DeliveryRpcError, type DeliveryCursor, type DeliveryEvent, type DeliveryFilters } from "./notificationDelivery";

const empty: DeliveryFilters = { search: "", from: "", to: "" };
const allowed = () => { const a = readAccessSnapshot(); return a.loaded && a.is_super_admin && hasAccess("admin_notifications", a); };
const scopeKey = (s: ReportScope) => s.tenant_id ?? "legacy";
const message = (e: unknown) => e instanceof Error ? e.message : "Delivery logs are unavailable.";
type Page = { context: string; items: DeliveryEvent[]; cursor: DeliveryCursor | null };

export function NotificationDeliveryPage() {
  const access = useAccessSnapshot();
  const canUse = access.loaded && access.is_super_admin && hasAccess("admin_notifications", access);
  const [epoch, setEpoch] = useState(getAuthSessionEpoch);
  const [scopes, setScopes] = useState<{ epoch: number; items: ReportScope[] } | null>(null);
  const [selected, setSelected] = useState("");
  const [draft, setDraft] = useState<DeliveryFilters>(empty);
  const [filters, setFilters] = useState<DeliveryFilters>(empty);
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [retryEvent, setRetryEvent] = useState<DeliveryEvent | null>(null);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [scopeRetry, setScopeRetry] = useState(0);
  const generation = useRef(0);
  const pending = useRef<{ kind: string; id: string } | null>(null);
  const visibleScopes = canUse && scopes?.epoch === epoch ? scopes.items : null;
  const chosen = visibleScopes?.find(s => scopeKey(s) === selected);
  const context = JSON.stringify([epoch, selected, filters]);
  const contextRef = useRef(context); contextRef.current = context;
  const visible = canUse && chosen && page?.context === context ? page : null;
  const current = (key: string, seq: number) => generation.current === seq && contextRef.current === key
    && getAuthSessionEpoch() === epoch && allowed();

  useEffect(() => subscribeAuthSessionChange(() => setEpoch(getAuthSessionEpoch())), []);
  useEffect(() => {
    let cancelled = false; generation.current++; pending.current = null;
    setScopes(null); setSelected(""); setPage(null); setError(null); setActionError(null);
    setRetryEvent(null); setBusy(false); setNotice(""); setDraft(empty); setFilters(empty);
    if (canUse) void notificationRuleScopes().then(items => {
      if (cancelled || !allowed() || getAuthSessionEpoch() !== epoch) return;
      setScopes({ epoch, items }); if (items.length === 1) setSelected(scopeKey(items[0]));
    }).catch(e => { if (!cancelled) setError(message(e)); });
    return () => { cancelled = true; generation.current++; };
  }, [canUse, epoch, scopeRetry]);
  useEffect(() => {
    if (!chosen || !canUse) return;
    const seq = ++generation.current, key = context;
    setPage(null); setError(null); setActionError(null); setRetryEvent(null); setBusy(false); pending.current = null;
    void deliveryPage(chosen.tenant_id, filters).then(result => {
      if (current(key, seq)) setPage({ context: key, items: result.items, cursor: result.next_cursor });
    }).catch(e => { if (current(key, seq)) setError(message(e)); });
    return () => { generation.current++; };
  }, [chosen, canUse, context, refresh]);

  async function more() {
    if (!chosen || !visible?.cursor || busy || !allowed()) return;
    const key = context, seq = generation.current; setBusy(true); setActionError(null);
    try {
      const result = await deliveryPage(chosen.tenant_id, filters, visible.cursor);
      if (current(key, seq)) setPage(p => p?.context === key ? { ...p, items: [...p.items, ...result.items
        .filter(e => !p.items.some(old => old.event_id === e.event_id))], cursor: result.next_cursor } : p);
    } catch (e) { if (current(key, seq)) setActionError(message(e)); }
    finally { if (current(key, seq)) setBusy(false); }
  }
  async function exportRows() {
    if (!chosen || busy || !allowed()) return;
    const key = context, seq = generation.current;
    if (pending.current?.kind !== "export") pending.current = { kind: "export", id: crypto.randomUUID() };
    setBusy(true); setActionError(null); setNotice("");
    try {
      const items = await exportDelivery(chosen.tenant_id, filters, pending.current.id);
      if (!current(key, seq)) return;
      pending.current = null;
      const url = URL.createObjectURL(new Blob([deliveryCsv(items)], { type: "text/csv;charset=utf-8" }));
      const link = document.createElement("a"); link.href = url; link.download = "convay-delivery-logs.csv";
      document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url);
      setNotice("Export recorded.");
    } catch (e) {
      if (current(key, seq)) {
        if (e instanceof DeliveryRpcError && e.code === "40001") pending.current = null;
        setActionError(message(e));
      }
    }
    finally { if (current(key, seq)) setBusy(false); }
  }
  async function retryDelivery() {
    if (!chosen || !retryEvent?.retry_run_id || busy || !allowed()) return;
    const key = context, seq = generation.current, run = retryEvent.retry_run_id;
    if (pending.current?.kind !== run) pending.current = { kind: run, id: crypto.randomUUID() };
    setBusy(true); setActionError(null);
    try {
      await writeNotificationRule(chosen.tenant_id, "retry", { run_id: run, request_id: pending.current.id });
      if (current(key, seq)) { pending.current = null; setRetryEvent(null); setNotice("Delivery retry recorded."); setRefresh(v => v + 1); }
    } catch (e) { if (current(key, seq)) setActionError(message(e)); }
    finally { if (current(key, seq)) setBusy(false); }
  }
  const cfg: PageCfg = {
    title: "Delivery Logs", desc: "Recorded in-app rule outcomes and meeting invitation events. Times are in UTC. External delivery requires a configured provider.",
    entityPlural: "delivery events", cols: [fc("source", "Source"), fc("rule_name", "Rule"), fc("recipient_label", "Recipient"),
      fc("time_label", "Date and time"), fc("attempt_label", "Attempt"), BADGE("status", "Status")],
    drawerTitle: "Delivery Event Details", drawerCols: [dg("Delivery event", [
      { key: "event_id", label: "Event ID" }, { key: "source", label: "Source" }, { key: "rule_name", label: "Rule" },
      { key: "recipient_label", label: "Recipient" }, { key: "time_label", label: "Date and time" },
      { key: "attempt_label", label: "Attempt" }, { key: "status", label: "Status" },
    ])],
    rows: (visible?.items ?? []).map(e => ({ ...e, id: e.event_id, recipient_label: e.recipient ?? "No recipient recorded",
      time_label: new Date(e.occurred_at).toISOString(), attempt_label: e.attempt ?? "Not recorded" })),
    actions: ROW_VIEW, filters: [], hideStatusTabs: true, showExport: false, showPrint: false,
    dataLoading: Boolean(chosen && !visible && !error), dataError: error, dataErrorTitle: "Delivery logs unavailable",
    onDataRetry: () => setRefresh(v => v + 1),
    drawerActionsResolver: r => r.retry_run_id ? [{ id: "retry_delivery", label: "Retry delivery", icon: RotateCw }] : [],
    onCustomAction: (id, row) => {
      if (id === "retry_delivery" && row.retry_run_id && allowed()) { pending.current = null; setActionError(null);
        setRetryEvent(row as unknown as DeliveryEvent); }
    },
    mobileCardMapping: { primary: "source", identifier: "event_id", meta: ["rule_name", "recipient_label", "time_label"], status: "status" },
  };
  if (access.loaded && !canUse) return <p role="alert">Delivery log access denied.</p>;
  if (!access.loaded || (!visibleScopes && !error)) return <p role="status">Loading delivery workspaces…</p>;
  if (!visibleScopes) return <section role="alert" className="flex flex-wrap items-center gap-3 px-4 py-4 sm:px-6">{error} <SecondaryButton onClick={() => { setError(null); setScopeRetry(v => v + 1); }}>Retry</SecondaryButton></section>;
  if (!visibleScopes.length) return <p role="status" className="px-4 py-4 text-sm text-[var(--muted-foreground)] sm:px-6">No authorized delivery workspace is available.</p>;
  return <>
    <div className="flex flex-wrap items-center gap-3 px-4 pt-4 pb-1 sm:px-6">
      <label className="inline-flex items-center gap-2 text-sm font-medium text-[var(--foreground)]">Workspace <select
        aria-label="Delivery workspace"
        value={selected}
        disabled={busy}
        className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm text-[var(--foreground)]"
        onChange={e => { generation.current++; setPage(null); setError(null); setActionError(null); setRetryEvent(null);
          setSelected(e.target.value); setNotice(""); setDraft(empty); setFilters(empty); }}
      >
        <option value="" disabled>Select a workspace</option>
        {visibleScopes.map(s => <option key={scopeKey(s)} value={scopeKey(s)}>{s.label}</option>)}
      </select></label>
    </div>
    {chosen && <>
      <div className="flex flex-wrap items-end gap-3 px-4 py-3 sm:px-6">
        <form noValidate className="flex flex-wrap items-end gap-3" onSubmit={e => {
          e.preventDefault();
          setNotice("");
          const validDate = (value: string) =>
            !value || (/^\d{4}-\d{2}-\d{2}$/.test(value) && value >= "1900-01-01" && value <= "2100-12-31");
          if (!validDate(draft.from) || !validDate(draft.to)) {
            setActionError("Dates must be between 1900-01-01 and 2100-12-31.");
            return;
          }
          if (draft.from && draft.to && draft.from > draft.to) {
            setActionError("From date must be on or before To date.");
            return;
          }
          setActionError(null);
          setFilters({ ...draft });
        }}>
          <div className="grid min-w-[min(100%,200px)] flex-1 gap-1 text-xs font-medium text-[var(--muted-foreground)] sm:flex-none sm:w-56">
            <span>Search</span>
            <AppSearchField
              id="delivery-log-search"
              label="Search"
              placeholder="Search rule or recipient…"
              value={draft.search}
              maxLength={200}
              onChange={v => setDraft(f => ({ ...f, search: v }))}
              size="compact"
            />
          </div>
          <label className="grid gap-1 text-xs font-medium text-[var(--muted-foreground)]">From (UTC) <input
            type="date"
            min="1900-01-01"
            max="2100-12-31"
            value={draft.from}
            className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm text-[var(--foreground)]"
            onChange={e => { setActionError(null); setDraft(f => ({ ...f, from: e.target.value })); }}
          /></label>
          <label className="grid gap-1 text-xs font-medium text-[var(--muted-foreground)]">To (UTC) <input
            type="date"
            min="1900-01-01"
            max="2100-12-31"
            value={draft.to}
            className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm text-[var(--foreground)]"
            onChange={e => { setActionError(null); setDraft(f => ({ ...f, to: e.target.value })); }}
          /></label>
          <SecondaryButton type="submit" disabled={busy}>Apply filters</SecondaryButton>
        </form>
        <SecondaryButton disabled={busy || !visible} onClick={() => void exportRows()}>Export logs</SecondaryButton>
      </div>
      {actionError && !retryEvent && <p role="alert" className="px-4 text-sm text-[var(--color-error)] sm:px-6">{actionError}</p>}
      {notice && <p role="status" className="px-4 text-sm text-[var(--muted-foreground)] sm:px-6">{notice}</p>}
      <GenPage key={context} cfg={cfg} />
      {visible?.cursor && <div className="px-4 pb-4 sm:px-6"><SecondaryButton disabled={busy} onClick={() => void more()}>Load older events</SecondaryButton></div>}
    </>}
    {!chosen && <p role="status" className="px-4 py-4 text-sm text-[var(--muted-foreground)] sm:px-6">Select a workspace to view delivery logs.</p>}
    {retryEvent && <AppModal open title="Retry in-app delivery" onClose={() => { if (!busy) { setRetryEvent(null); pending.current = null; } }}
      footer={<><SecondaryButton disabled={busy} onClick={() => { setRetryEvent(null); pending.current = null; }}>Cancel</SecondaryButton>
        <PrimaryButton loading={busy} onClick={() => void retryDelivery()}>Confirm retry</PrimaryButton></>}>
      <p>Retry the failed delivery for {retryEvent.rule_name} using the current authorized meeting roster.</p>
      {actionError && <p role="alert">{actionError}</p>}
    </AppModal>}
  </>;
}
