import React, { useEffect, useRef, useState } from "react";
import { Button } from "../../components/buttons/Button";
import { hasAccess, useAccessSnapshot } from "../../services/supabase/convayAccess";
import {
  listNumberingScopes, readMeetingNumbering, saveMeetingNumbering,
  type MeetingNumbering, type NumberingIntent, type NumberingScope,
} from "./meetingNumbering";

const message = (e: unknown) => e instanceof Error ? e.message : "Meeting numbering is unavailable.";

export function MeetingNumberingPanel() {
  const access = useAccessSnapshot();
  const allowed = access.loaded && access.is_super_admin && hasAccess("admin_config", access);
  const [scopes, setScopes] = useState<NumberingScope[]>([]);
  const [scope, setScope] = useState("");
  const [config, setConfig] = useState<MeetingNumbering | null>(null);
  const [prefix, setPrefix] = useState("");
  const [digits, setDigits] = useState("4");
  const [next, setNext] = useState("1");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const pending = useRef<NumberingIntent | null>(null);
  const operation = useRef(0);
  const scopeOperation = useRef(0);

  const display = (c: MeetingNumbering) => {
    setConfig(c); setPrefix(c.prefix ?? ""); setDigits(String(c.minimum_digits ?? 4));
    setNext(String(c.next_value ?? 1)); pending.current = null;
  };
  useEffect(() => {
    const current = ++scopeOperation.current;
    setScopes([]); setScope(""); setConfig(null); setError(""); setNotice(""); setBusy(false);
    pending.current = null;
    if (allowed) void listNumberingScopes().then(items => {
      if (current !== scopeOperation.current) return;
      setScopes(items); setScope(items[0]?.tenant_id ?? (items.length ? "legacy" : ""));
    }).catch(e => { if (current === scopeOperation.current) setError(message(e)); });
    return () => { scopeOperation.current++; };
  }, [allowed, access, reload]);
  useEffect(() => {
    const current = ++operation.current;
    setConfig(null); setError(""); setNotice(""); pending.current = null;
    if (allowed && scope) {
      setBusy(true);
      void readMeetingNumbering(scope === "legacy" ? null : scope).then(c => {
        if (current === operation.current) display(c);
      }).catch(e => { if (current === operation.current) setError(message(e)); })
        .finally(() => { if (current === operation.current) setBusy(false); });
    }
    return () => { operation.current++; };
  }, [allowed, access, scope, reload]);

  const save = async () => {
    if (!config || busy) return;
    const current = operation.current;
    const values = {
      tenant: config.tenant_id, expectedRevision: config.revision,
      prefix: prefix.trim(), minimumDigits: Number(digits), nextValue: Number(next),
    };
    const old = pending.current;
    const same = old && Object.entries(values).every(([key, value]) => old[key as keyof NumberingIntent] === value);
    const intent = old && same ? old : { ...values, requestId: crypto.randomUUID() };
    pending.current = intent; setBusy(true); setError(""); setNotice("");
    try {
      const saved = await saveMeetingNumbering(intent);
      if (current === operation.current) { display(saved); setNotice("Meeting numbering saved and verified."); }
    } catch (e) {
      if (current === operation.current) setError(message(e) + " Retry the same values or reload to check the current configuration.");
    } finally { if (current === operation.current) setBusy(false); }
  };
  if (!allowed) return null;
  return <section aria-label="Meeting reference numbering" className="mx-4 my-4 rounded-lg border border-[var(--border)] p-4 sm:mx-6">
    <h2 className="text-lg font-semibold">Meeting reference numbering</h2>
    <p className="mt-1 text-sm text-[var(--muted-foreground)]">Configure references for newly created meetings in an authorized workspace. Existing meeting IDs remain unchanged.</p>
    {scopes.length > 0 && <div className="mt-4 grid gap-3 sm:grid-cols-2">
      <label className="text-sm">Workspace
        <select className="mt-1 block w-full rounded border p-2" value={scope} disabled={busy}
          onChange={e => setScope(e.target.value)}>
          {scopes.map(s => <option key={s.tenant_id ?? "legacy"} value={s.tenant_id ?? "legacy"}>{s.label}</option>)}
        </select>
      </label>
      {config && <>
        <label className="text-sm">Reference prefix
          <input className="mt-1 block w-full rounded border p-2" value={prefix} maxLength={20} disabled={busy}
            placeholder="MTG-" onChange={e => setPrefix(e.target.value)} />
        </label>
        <label className="text-sm">Minimum digits
          <input className="mt-1 block w-full rounded border p-2" type="number" min={1} max={12} value={digits}
            disabled={busy} onChange={e => setDigits(e.target.value)} />
        </label>
        <label className="text-sm">Next sequence
          <input className="mt-1 block w-full rounded border p-2" type="number" min={1} max={999999999999}
            value={next} disabled={busy} onChange={e => setNext(e.target.value)} />
        </label>
        <p className="text-sm">{config.configured ? "Configuration revision " + config.revision : "No numbering configuration is active."}</p>
      </>}
    </div>}
    {error && <p role="alert" className="mt-3 text-sm text-[var(--color-error)]">{error}</p>}
    {notice && <p role="status" className="mt-3 text-sm">{notice}</p>}
    {busy && <p role="status" className="mt-3 text-sm">Loading or saving numbering…</p>}
    {!busy && scopes.length === 0 && !error && <p className="mt-3 text-sm">No authorized workspace is available.</p>}
    <div className="mt-4 flex gap-2">
      {config && <Button disabled={busy} onClick={() => void save()}>Save numbering</Button>}
      <Button disabled={busy} onClick={() => setReload(v => v + 1)}>Reload</Button>
    </div>
  </section>;
}
