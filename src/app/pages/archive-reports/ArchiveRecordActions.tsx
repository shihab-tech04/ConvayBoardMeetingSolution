import React, { useEffect, useRef, useState } from "react";
import { useSelector } from "react-redux";
import { Download, Printer } from "lucide-react";
import { toast } from "sonner";
import type { RootState } from "../../store/store";
import { getAuthSessionEpoch } from "../../services/supabase/convayAuth";
import { hasAccess, readAccessSnapshot, useAccessSnapshot, type AccessSnapshot } from "../../services/supabase/convayAccess";
import {
  archiveLabel, ArchiveRecordPrint, downloadArchiveRecord, fetchArchiveSnapshot,
  type ArchivePurpose, type ArchiveSnapshot,
} from "./scopedArchiveExport";

function allowed(access: AccessSnapshot, purpose: ArchivePurpose): boolean {
  return access.loaded && hasAccess("arc_view", access) && hasAccess("mtg_view", access) &&
    hasAccess(purpose === "export" ? "rep_export" : "rep_print", access);
}
export function ArchiveRecordActions({ recordId }: { recordId: string }) {
  const access = useAccessSnapshot();
  const language = useSelector((s: RootState) => s.settings.language) === "bn" ? "bn" : "en";
  const [busy, setBusy] = useState<ArchivePurpose | null>(null);
  const [printing, setPrinting] = useState<{ snapshot: ArchiveSnapshot; epoch: number } | null>(null);
  const active = useRef(true), currentId = useRef(recordId), inFlight = useRef(false);
  currentId.current = recordId;
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const canPrint = allowed(access, "print");
  useEffect(() => { setPrinting(null); }, [recordId, canPrint]);
  useEffect(() => {
    if (!printing) return;
    const clear = () => setPrinting(null);
    window.addEventListener("afterprint", clear, { once: true });
    const timer = window.setTimeout(() => {
      if (!active.current || currentId.current !== printing.snapshot.id ||
          getAuthSessionEpoch() !== printing.epoch || !allowed(readAccessSnapshot(), "print")) { clear(); return; }
      try { window.print(); } catch { clear(); toast.error("Unable to print the meeting record."); }
    }, 0);
    return () => { window.clearTimeout(timer); window.removeEventListener("afterprint", clear); };
  }, [printing]);

  async function prepare(purpose: ArchivePurpose) {
    if (inFlight.current || !allowed(readAccessSnapshot(), purpose)) return;
    const epoch = getAuthSessionEpoch(), id = recordId;
    const current = () => active.current && currentId.current === id && getAuthSessionEpoch() === epoch &&
      allowed(readAccessSnapshot(), purpose);
    inFlight.current = true; setBusy(purpose);
    try {
      const snapshot = await fetchArchiveSnapshot(id, purpose);
      if (!current()) return;
      if (purpose === "export") downloadArchiveRecord(snapshot, language);
      else setPrinting({ snapshot, epoch });
    } catch (error) {
      if (current()) toast.error(error instanceof Error ? error.message : "Archive output unavailable.");
    } finally {
      inFlight.current = false;
      if (active.current) setBusy(null);
    }
  }
  if (!allowed(access, "export") && !allowed(access, "print")) return null;
  return <div className="flex items-center gap-2" aria-label={archiveLabel("title", language)}>
    {allowed(access, "export") && <button type="button" disabled={!!busy} onClick={() => void prepare("export")}
      className="inline-flex items-center gap-1 rounded border border-[var(--color-border)] px-2 py-1 text-sm">
      <Download size={15} aria-hidden="true" />{archiveLabel("export", language)}</button>}
    {allowed(access, "print") && <button type="button" disabled={!!busy} onClick={() => void prepare("print")}
      className="inline-flex items-center gap-1 rounded border border-[var(--color-border)] px-2 py-1 text-sm">
      <Printer size={15} aria-hidden="true" />{archiveLabel("print", language)}</button>}
    {busy && <span role="status">{archiveLabel("preparing", language)}</span>}
    {printing && printing.snapshot.id === recordId && printing.epoch === getAuthSessionEpoch() &&
      allowed(access, "print") && <ArchiveRecordPrint snapshot={printing.snapshot} language={language} />}
  </div>;
}
