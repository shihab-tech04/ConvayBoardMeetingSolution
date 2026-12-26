import React, { useEffect, useRef, useState } from "react";
import { Button } from "../../components/buttons/Button";
import { invalidateMeetingStatusPresentations } from "../../components/badges/ScopedMeetingStatusBadge";
import { hasAccess, useAccessSnapshot } from "../../services/supabase/convayAccess";
import { listNumberingScopes, type NumberingScope } from "./meetingNumbering";
import { readStatusSettings, saveStatusSetting, type StatusIntent, type StatusSetting, type StatusTone } from "./meetingStatusPresentation";

const tones: StatusTone[] = ["neutral", "success", "warning", "error", "secondary"];
const message = (e: unknown) => e instanceof Error ? e.message : "Meeting status settings are unavailable.";

export function MeetingStatusPanel() {
  const access = useAccessSnapshot();
  const allowed = access.loaded && access.is_super_admin && hasAccess("admin_config", access);
  const [scopes, setScopes] = useState<NumberingScope[]>([]);
  const [scope, setScope] = useState("");
  const [settings, setSettings] = useState<StatusSetting[]>([]);
  const [key, setKey] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [en, setEn] = useState("");
  const [bn, setBn] = useState("");
  const [tone, setTone] = useState<StatusTone>("neutral");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const generation = useRef(0);
  const scopeGeneration = useRef(0);
  const pending = useRef<StatusIntent | null>(null);

  function display(s: StatusSetting | undefined) {
    setKey(s?.status_key ?? ""); setEnabled(s?.enabled ?? false);
    setEn(s?.label_en ?? s?.default_label ?? ""); setBn(s?.label_bn ?? "");
    setTone(s?.tone ?? s?.default_tone ?? "neutral"); pending.current = null;
  }
  useEffect(() => {
    const g = ++scopeGeneration.current;
    setScopes([]); setScope(""); setSettings([]); setError(""); setNotice(""); setBusy(false);
    pending.current = null;
    if (allowed) {
      setBusy(true);
      void listNumberingScopes().then(s => {
        if (scopeGeneration.current !== g) return;
        setScopes(s); setScope(s[0]?.tenant_id ?? (s.length ? "legacy" : ""));
      }).catch(e => { if (scopeGeneration.current === g) setError(message(e)); })
        .finally(() => { if (scopeGeneration.current === g) setBusy(false); });
    }
    return () => { scopeGeneration.current++; };
  }, [allowed, access, reload]);
  useEffect(() => {
    const g = ++generation.current;
    setSettings([]); display(undefined); setError(""); setNotice("");
    if (allowed && scope) {
      setBusy(true);
      void readStatusSettings(scope === "legacy" ? null : scope).then(s => {
        if (generation.current !== g) return;
        setSettings(s); display(s[0]);
      }).catch(e => { if (generation.current === g) setError(message(e)); })
        .finally(() => { if (generation.current === g) setBusy(false); });
    }
    return () => { generation.current++; };
  }, [allowed, access, scope, reload]);

  const save = async () => {
    const selected = settings.find(s => s.status_key === key);
    if (!selected || !scope || busy) return;
    const g = generation.current;
    const values = { tenant: scope === "legacy" ? null : scope, key, revision: selected.revision,
      enabled, labelEn: en.trim(), labelBn: bn.trim(), tone };
    const old = pending.current;
    const same = old && Object.entries(values).every(([k,v]) => old[k as keyof StatusIntent] === v);
    const intent = old && same ? old : { ...values, requestId: crypto.randomUUID() };
    pending.current = intent; setBusy(true); setError(""); setNotice("");
    try {
      const saved = await saveStatusSetting(intent);
      invalidateMeetingStatusPresentations();
      if (generation.current === g) {
        setSettings(saved); display(saved.find(s => s.status_key === key));
        setNotice("Meeting status presentation saved and verified.");
      }
    } catch (e) {
      if (generation.current === g) setError(message(e) + " Retry the same values or reload to check the saved configuration.");
    } finally { if (generation.current === g) setBusy(false); }
  };
  if (!allowed) return null;
  const field = "mt-1 block w-full rounded border p-2";
  return <section aria-label="Meeting status presentation" className="mx-4 my-4 rounded-lg border border-[var(--border)] p-4 sm:mx-6">
    <h2 className="text-lg font-semibold">Meeting status presentation</h2>
    <p className="mt-1 text-sm text-[var(--muted-foreground)]">Set display labels and colors for existing meeting states. State keys and transition rules remain unchanged.</p>
    <div className="mt-4 grid gap-3 sm:grid-cols-2">
      {scopes.length > 0 && <label>Workspace<select className={field} value={scope} disabled={busy}
        onChange={e => setScope(e.target.value)}>{scopes.map(s => <option key={s.tenant_id ?? "legacy"} value={s.tenant_id ?? "legacy"}>{s.label}</option>)}</select></label>}
      {settings.length > 0 && <label>Machine state<select className={field} value={key} disabled={busy}
        onChange={e => display(settings.find(s => s.status_key === e.target.value))}>{settings.map(s =>
          <option key={s.status_key} value={s.status_key}>{s.status_key}</option>)}</select></label>}
      {key && <>
        <label className="flex items-center gap-2"><input type="checkbox" checked={enabled} disabled={busy}
          onChange={e => setEnabled(e.target.checked)} />Use custom presentation</label>
        <label>English label<input className={field} value={en} maxLength={80} disabled={busy || !enabled} onChange={e => setEn(e.target.value)} /></label>
        <label>Bengali label<input className={field} value={bn} maxLength={80} disabled={busy || !enabled} onChange={e => setBn(e.target.value)} /></label>
        <label>Color<select className={field} value={tone} disabled={busy || !enabled}
          onChange={e => setTone(e.target.value as StatusTone)}>{tones.map(t => <option key={t} value={t}>{t}</option>)}</select></label>
      </>}
    </div>
    {error && <p role="alert" className="mt-3 text-sm">{error}</p>}
    {notice && <p role="status" className="mt-3 text-sm">{notice}</p>}
    {busy && <p role="status" className="mt-3 text-sm">Loading or saving status settings…</p>}
    {!busy && !scopes.length && !error && <p className="mt-3 text-sm">No authorized workspace is available.</p>}
    <div className="mt-4 flex gap-2">
      {key && <Button disabled={busy} onClick={() => void save()}>Save status display</Button>}
      <Button disabled={busy} onClick={() => setReload(v => v + 1)}>Reload</Button>
    </div>
  </section>;
}
