import React, { useContext, useEffect, useState, useSyncExternalStore } from "react";
import { ReactReduxContext } from "react-redux";
import type { RootState } from "../../store/store";
import { useAccessSnapshot } from "../../services/supabase/convayAccess";
import { readStatusPresentations, type StatusPresentation } from "../../pages/administration/meetingStatusPresentation";
import { StatusBadge } from "./StatusBadge";

export const MEETING_STATUS_UPDATED = "convay:meeting-status-presentation-updated";
// Entries are isolated by the current access snapshot and workspace.
let cache = new WeakMap<object, Map<string, Promise<StatusPresentation[]>>>();
export function invalidateMeetingStatusPresentations() {
  cache = new WeakMap();
  if (typeof window !== "undefined") window.dispatchEvent(new Event(MEETING_STATUS_UPDATED));
}
function load(access: object, tenant: string | null) {
  let entries = cache.get(access);
  if (!entries) { entries = new Map(); cache.set(access, entries); }
  const key = tenant ?? "legacy";
  let result = entries.get(key);
  if (!result) {
    const current = entries;
    result = readStatusPresentations(tenant).catch(e => { current.delete(key); throw e; });
    entries.set(key, result);
  }
  return result;
}
export function ScopedMeetingStatusBadge({ value, tenant }: { value: string; tenant: string | null | undefined }) {
  const access = useAccessSnapshot();
  const redux = useContext(ReactReduxContext);
  const store = redux?.store;
  const locale = useSyncExternalStore(
    store?.subscribe ?? (() => () => {}),
    () => (store?.getState() as RootState | undefined)?.settings?.language === "bn" ? "bn" : "en",
    () => "en",
  );
  const [result, setResult] = useState<{ access: object; tenant: string | null; values: StatusPresentation[] } | null>(null);
  useEffect(() => {
    let live = true;
    const refresh = () => {
      setResult(null);
      if (!access.loaded || tenant === undefined) return;
      void load(access, tenant).then(values => {
        if (live) setResult({ access, tenant, values });
      }).catch(() => { /* Keep the machine label if presentation cannot be read. */ });
    };
    refresh();
    window.addEventListener(MEETING_STATUS_UPDATED, refresh);
    return () => { live = false; window.removeEventListener(MEETING_STATUS_UPDATED, refresh); };
  }, [access, tenant]);
  const p = result?.access === access && result.tenant === tenant
    ? result.values.find(s => s.status_key === value.trim().toLowerCase()) : undefined;
  return p ? <span className={`badge badge-${p.tone}`}>{locale === "bn" && p.label_bn ? p.label_bn : p.label_en}</span>
    : <StatusBadge value={value} />;
}
