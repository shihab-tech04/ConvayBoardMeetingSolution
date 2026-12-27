import React, { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, History, RefreshCw, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../../components/buttons/Button";
import { listCompanies, type CompanySummary } from "../../services/saas/companyDirectory";
import { hasAccess, useAccessSnapshot } from "../../services/supabase/convayAccess";
import { createActionRequestId } from "../../services/meetings/durableActionRecovery";
import {
  scopedOutcomesService,
  type ActionUpdateEntry,
  type OutcomeHistoryEntry,
  type OutcomeKind,
  type OutcomeRegisterRow,
  type OutcomeSort,
} from "../../services/meetings/scopedOutcomesService";

const VIEW_PERMISSION: Record<OutcomeKind, string> = {
  decision: "dec_view",
  resolution: "res_view",
  action: "act_view",
};

const TITLES: Record<OutcomeKind, string> = {
  decision: "Decisions",
  resolution: "Resolutions",
  action: "Action Items",
};

function rowTitle(kind: OutcomeKind, row: OutcomeRegisterRow): string {
  if (kind === "decision") return String(row.decision_title ?? row.id);
  if (kind === "resolution") return String(row.resolution_title ?? row.id);
  return String(row.action_title ?? row.id);
}

function rowStatus(row: OutcomeRegisterRow): string {
  return String(row.action_status ?? row.approval_status ?? row.implementation_status ?? "—");
}

function rowMeetingId(row: OutcomeRegisterRow): string {
  return String(row.meeting_id ?? row.source_meeting ?? "");
}

export function ScopedOutcomesPanel({ kind }: { kind: OutcomeKind }) {
  const access = useAccessSnapshot();
  const canView = access.loaded && hasAccess(VIEW_PERMISSION[kind], access);
  const canDecApprove = access.loaded && hasAccess("dec_approve", access);
  const canResApprove = access.loaded && hasAccess("res_approve", access);
  const canActUpdate = access.loaded && hasAccess("act_update", access);
  const canActClose = access.loaded && hasAccess("act_close", access);
  const firstCompanyTenantId = access.company_admin_tenant_ids?.[0] ?? "";

  const [companies, setCompanies] = useState<CompanySummary[]>([]);
  const [tenantId, setTenantId] = useState("");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<OutcomeSort>("title");

  const [rows, setRows] = useState<OutcomeRegisterRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selected, setSelected] = useState<OutcomeRegisterRow | null>(null);
  const [history, setHistory] = useState<OutcomeHistoryEntry[]>([]);
  const [updates, setUpdates] = useState<ActionUpdateEntry[]>([]);
  const [busy, setBusy] = useState(false);

  // Action inputs
  const [reason, setReason] = useState("");
  const [progressPct, setProgressPct] = useState("50");
  const [progressNote, setProgressNote] = useState("");
  const [extensionDue, setExtensionDue] = useState("");
  const [newOwnerId, setNewOwnerId] = useState("");

  const pendingReqRef = useRef<{ sig: string; id: string } | null>(null);
  const nextRequestId = useCallback((sig: string) => {
    if (pendingReqRef.current?.sig === sig) return pendingReqRef.current.id;
    const id = createActionRequestId();
    pendingReqRef.current = { sig, id };
    return id;
  }, []);
  const clearRequestId = useCallback(() => {
    pendingReqRef.current = null;
  }, []);

  useEffect(() => {
    if (!access.loaded) return;
    if (access.is_super_admin) {
      let active = true;
      void listCompanies()
        .then((dir) => {
          if (!active) return;
          const activeRows = dir.companies.filter((c) => c.lifecycle_state === "active");
          setCompanies(activeRows);
          if (activeRows.length === 1) setTenantId(activeRows[0].id);
        })
        .catch(() => {
          if (!active) return;
          setCompanies([]);
        });
      return () => {
        active = false;
      };
    }
    if (firstCompanyTenantId) setTenantId(firstCompanyTenantId);
  }, [access.loaded, access.is_super_admin, firstCompanyTenantId]);

  const loadRegister = useCallback(async () => {
    if (!tenantId || !canView) return;
    setLoading(true);
    setError(null);
    try {
      const res = await scopedOutcomesService.queryOutcomeRegister({
        tenantId,
        kind,
        search: search.trim() || null,
        sort,
        offset: 0,
        limit: 100,
      });
      setRows(res.rows);
      setTotal(res.total);
    } catch (err) {
      setRows([]);
      setTotal(0);
      setError(err instanceof Error ? err.message : `Could not load scoped ${TITLES[kind].toLowerCase()}.`);
    } finally {
      setLoading(false);
    }
  }, [tenantId, kind, search, sort, canView]);

  useEffect(() => {
    setSelected(null);
    setHistory([]);
    setUpdates([]);
    if (tenantId && canView) {
      void loadRegister();
    }
  }, [tenantId, kind, sort, canView, loadRegister]);

  const openDetail = async (rowId: string) => {
    if (!tenantId) return;
    setBusy(true);
    setError(null);
    try {
      const detail = await scopedOutcomesService.readOutcomeDetail(tenantId, kind, rowId);
      setSelected(detail.rows[0] ?? null);
      setHistory(detail.history ?? []);
      setUpdates(detail.updates ?? []);
      setReason("");
      setProgressNote("");
      setExtensionDue("");
      setNewOwnerId("");
      clearRequestId();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load outcome history.");
    } finally {
      setBusy(false);
    }
  };

  const runAction = async (label: string, sig: string, fn: (requestId: string) => Promise<unknown>) => {
    if (!selected || !tenantId) return;
    setBusy(true);
    setError(null);
    try {
      const reqId = nextRequestId(sig);
      await fn(reqId);
      clearRequestId();
      toast.success(`${label} recorded.`);
      await loadRegister();
      await openDetail(selected.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : `${label} failed.`);
    } finally {
      setBusy(false);
    }
  };

  if (!access.loaded || !canView) return null;

  return (
    <section
      aria-label={`Scoped ${TITLES[kind]}`}
      className="mx-4 mb-6 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-[var(--foreground)]">
            Scoped {TITLES[kind]} (SQL-Backed)
          </h3>
          <p className="text-xs text-[var(--muted-foreground)]">
            Version-checked commands via <code>convay_outcome_command</code> with immutable audit history. Never writes generic records.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {companies.length > 0 ? (
            <select
              aria-label={`Company workspace for ${TITLES[kind]}`}
              className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-xs"
              value={tenantId}
              onChange={(e) => setTenantId(e.target.value)}
            >
              <option value="">Select company workspace</option>
              {companies.map((c) => (
                <option key={c.id} value={c.id}>{c.display_name}</option>
              ))}
            </select>
          ) : (
            <input
              aria-label={`Company workspace UUID for ${TITLES[kind]}`}
              className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-xs"
              placeholder="Company UUID"
              value={tenantId}
              onChange={(e) => setTenantId(e.target.value)}
            />
          )}
          <input
            aria-label={`Search scoped ${TITLES[kind]}`}
            className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-xs"
            placeholder="Search…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select
            aria-label={`Sort scoped ${TITLES[kind]}`}
            className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-xs"
            value={sort}
            onChange={(e) => setSort(e.target.value as OutcomeSort)}
          >
            <option value="title">Title</option>
            <option value="date">Date</option>
            <option value="status">Status</option>
            {kind === "action" && <option value="priority">Priority</option>}
          </select>
          <Button variant="secondary" size="sm" onClick={() => void loadRegister()} disabled={!tenantId || loading}>
            <RefreshCw size={14} /> Refresh
          </Button>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          {error}
        </div>
      )}

      {!tenantId && (
        <p className="text-xs text-[var(--muted-foreground)]" role="status">
          Select an active company workspace to inspect version-checked {TITLES[kind].toLowerCase()}.
        </p>
      )}

      {tenantId && loading && (
        <p className="text-xs text-[var(--muted-foreground)]" role="status">
          Loading scoped {TITLES[kind].toLowerCase()}…
        </p>
      )}

      {tenantId && !loading && rows.length === 0 && (
        <p className="text-xs text-[var(--muted-foreground)]" role="status">
          No company-scoped {TITLES[kind].toLowerCase()} found ({total} total).
        </p>
      )}

      {tenantId && rows.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
          <table className="w-full text-left text-xs">
            <thead className="bg-[var(--background)] text-[var(--muted-foreground)]">
              <tr>
                <th className="px-3 py-2 font-medium">ID</th>
                <th className="px-3 py-2 font-medium">Title</th>
                <th className="px-3 py-2 font-medium">Meeting</th>
                <th className="px-3 py-2 font-medium">Revision</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-t border-[var(--border)]">
                  <td className="px-3 py-2 font-mono">{row.id}</td>
                  <td className="px-3 py-2 font-medium text-[var(--foreground)]">{rowTitle(kind, row)}</td>
                  <td className="px-3 py-2">{rowMeetingId(row) || "—"}</td>
                  <td className="px-3 py-2">r{row.revision}</td>
                  <td className="px-3 py-2">{rowStatus(row)}</td>
                  <td className="px-3 py-2 text-right">
                    <Button variant="secondary" size="sm" onClick={() => void openDetail(row.id)} disabled={busy}>
                      Inspect
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {selected && (
        <div className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-semibold text-[var(--foreground)]">
                {rowTitle(kind, selected)} ({selected.id} · r{selected.revision})
              </h4>
              <p className="text-xs text-[var(--muted-foreground)]">
                Status: <strong>{rowStatus(selected)}</strong> · Meeting: {rowMeetingId(selected) || "—"}
              </p>
            </div>
            <Button variant="secondary" size="sm" onClick={() => { setSelected(null); clearRequestId(); }} disabled={busy}>
              Close
            </Button>
          </div>

          {kind === "decision" && (canDecApprove || canView) && (
            <div className="space-y-2 border-t border-[var(--border)] pt-3">
              <input
                aria-label="Decision review reason"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs"
                placeholder="Reason (required for defer)"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <div className="flex flex-wrap gap-2">
                {canDecApprove && selected.approval_status === "Pending" && (
                  <>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void runAction("Decision approval", `dec-approve:${selected.id}:${selected.revision}:${reason}`, (req) =>
                          scopedOutcomesService.approveDecision({
                            tenantId,
                            meetingRecordId: rowMeetingId(selected),
                            recordId: selected.id,
                            expectedRevision: selected.revision,
                            reason: reason.trim() || undefined,
                            requestId: req,
                          }),
                        )
                      }
                    >
                      <CheckCircle2 size={14} /> Approve
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void runAction("Decision deferral", `dec-defer:${selected.id}:${selected.revision}:${reason}`, (req) =>
                          scopedOutcomesService.deferDecision({
                            tenantId,
                            meetingRecordId: rowMeetingId(selected),
                            recordId: selected.id,
                            expectedRevision: selected.revision,
                            reason,
                            requestId: req,
                          }),
                        )
                      }
                    >
                      <XCircle size={14} /> Defer
                    </Button>
                  </>
                )}
                {selected.approval_status === "Approved" && selected.implementation_status !== "Implemented" && (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      void runAction("Decision implementation", `dec-implement:${selected.id}:${selected.revision}:${reason}`, (req) =>
                        scopedOutcomesService.implementDecision({
                          tenantId,
                          meetingRecordId: rowMeetingId(selected),
                          recordId: selected.id,
                          expectedRevision: selected.revision,
                          reason: reason.trim() || undefined,
                          requestId: req,
                        }),
                      )
                    }
                  >
                    Mark Implemented
                  </Button>
                )}
              </div>
            </div>
          )}

          {kind === "resolution" && canResApprove && selected.approval_status === "Pending" && (
            <div className="space-y-2 border-t border-[var(--border)] pt-3">
              <input
                aria-label="Resolution review reason"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs"
                placeholder="Reason (required for reject)"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="primary"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void runAction("Resolution adoption", `res-adopt:${selected.id}:${selected.revision}:${reason}`, (req) =>
                      scopedOutcomesService.adoptResolution({
                        tenantId,
                        meetingRecordId: rowMeetingId(selected),
                        recordId: selected.id,
                        expectedRevision: selected.revision,
                        reason: reason.trim() || undefined,
                        requestId: req,
                      }),
                    )
                  }
                >
                  <CheckCircle2 size={14} /> Adopt
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void runAction("Resolution rejection", `res-reject:${selected.id}:${selected.revision}:${reason}`, (req) =>
                      scopedOutcomesService.rejectResolution({
                        tenantId,
                        meetingRecordId: rowMeetingId(selected),
                        recordId: selected.id,
                        expectedRevision: selected.revision,
                        reason,
                        requestId: req,
                      }),
                    )
                  }
                >
                  <XCircle size={14} /> Reject
                </Button>
              </div>
            </div>
          )}

          {kind === "action" && (canActUpdate || canActClose) && (
            <div className="space-y-3 border-t border-[var(--border)] pt-3 text-xs">
              {canActUpdate && (
                <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                  <input
                    aria-label="Progress percent"
                    type="number"
                    min={0}
                    max={100}
                    className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5"
                    value={progressPct}
                    onChange={(e) => setProgressPct(e.target.value)}
                  />
                  <input
                    aria-label="Progress note"
                    className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 md:col-span-2"
                    placeholder="Progress note"
                    value={progressNote}
                    onChange={(e) => setProgressNote(e.target.value)}
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      void runAction("Progress update", `act-prog:${selected.id}:${selected.revision}:${progressPct}:${progressNote}`, (req) =>
                        scopedOutcomesService.recordActionProgress({
                          tenantId,
                          meetingRecordId: rowMeetingId(selected),
                          recordId: selected.id,
                          expectedRevision: selected.revision,
                          payload: {
                            percent: Number.parseInt(progressPct, 10),
                            note: progressNote,
                          },
                          requestId: req,
                        }),
                      )
                    }
                  >
                    Record Progress
                  </Button>
                  <input
                    aria-label="Requested extension due date"
                    type="date"
                    className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5"
                    value={extensionDue}
                    onChange={(e) => setExtensionDue(e.target.value)}
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      void runAction("Extension request", `act-ext:${selected.id}:${selected.revision}:${extensionDue}:${reason}`, (req) =>
                        scopedOutcomesService.requestActionExtension({
                          tenantId,
                          meetingRecordId: rowMeetingId(selected),
                          recordId: selected.id,
                          expectedRevision: selected.revision,
                          due_date: extensionDue,
                          reason,
                          requestId: req,
                        }),
                      )
                    }
                  >
                    Request Extension
                  </Button>
                </div>
              )}

              <input
                aria-label="Action review or reassignment reason"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5"
                placeholder="Reason (extension, reassignment, or completion review)"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />

              {canActClose && (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    aria-label="New owner UUID"
                    className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5"
                    placeholder="New owner UUID"
                    value={newOwnerId}
                    onChange={(e) => setNewOwnerId(e.target.value)}
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      void runAction("Reassignment", `act-reassign:${selected.id}:${selected.revision}:${newOwnerId}:${reason}`, (req) =>
                        scopedOutcomesService.reassignActionItem({
                          tenantId,
                          meetingRecordId: rowMeetingId(selected),
                          recordId: selected.id,
                          expectedRevision: selected.revision,
                          owner_id: newOwnerId,
                          reason,
                          requestId: req,
                        }),
                      )
                    }
                  >
                    Reassign
                  </Button>
                  {Boolean(selected.pending_extension_id) && (
                    <>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          void runAction("Extension approval", `act-rev-ext-ok:${selected.id}:${selected.revision}:${reason}`, (req) =>
                            scopedOutcomesService.reviewActionExtension({
                              tenantId,
                              meetingRecordId: rowMeetingId(selected),
                              recordId: selected.id,
                              expectedRevision: selected.revision,
                              accept: true,
                              reason,
                              requestId: req,
                            }),
                          )
                        }
                      >
                        Approve Extension
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          void runAction("Extension rejection", `act-rev-ext-no:${selected.id}:${selected.revision}:${reason}`, (req) =>
                            scopedOutcomesService.reviewActionExtension({
                              tenantId,
                              meetingRecordId: rowMeetingId(selected),
                              recordId: selected.id,
                              expectedRevision: selected.revision,
                              accept: false,
                              reason,
                              requestId: req,
                            }),
                          )
                        }
                      >
                        Reject Extension
                      </Button>
                    </>
                  )}
                  {selected.action_status === "Awaiting Completion Review" && (
                    <>
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          void runAction("Completion approval", `act-rev-cmp-ok:${selected.id}:${selected.revision}:${reason}`, (req) =>
                            scopedOutcomesService.reviewActionCompletion({
                              tenantId,
                              meetingRecordId: rowMeetingId(selected),
                              recordId: selected.id,
                              expectedRevision: selected.revision,
                              accept: true,
                              reason,
                              requestId: req,
                            }),
                          )
                        }
                      >
                        Approve Completion
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          void runAction("Completion return", `act-rev-cmp-no:${selected.id}:${selected.revision}:${reason}`, (req) =>
                            scopedOutcomesService.reviewActionCompletion({
                              tenantId,
                              meetingRecordId: rowMeetingId(selected),
                              recordId: selected.id,
                              expectedRevision: selected.revision,
                              accept: false,
                              reason,
                              requestId: req,
                            }),
                          )
                        }
                      >
                        Return Completion
                      </Button>
                    </>
                  )}
                  {selected.action_status === "Completion Approved" && !selected.pending_extension_id && (
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void runAction("Action closure", `act-close:${selected.id}:${selected.revision}`, (req) =>
                          scopedOutcomesService.closeActionItem({
                            tenantId,
                            meetingRecordId: rowMeetingId(selected),
                            recordId: selected.id,
                            expectedRevision: selected.revision,
                            requestId: req,
                          }),
                        )
                      }
                    >
                      Close Action
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}

          {history.length > 0 && (
            <div className="border-t border-[var(--border)] pt-3 space-y-1.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--muted-foreground)]">
                <History size={13} /> Immutable Outcome History
              </div>
              <ul className="space-y-1 text-xs">
                {history.map((entry, idx) => (
                  <li key={`${entry.revision}-${entry.action}-${idx}`} className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      <strong>{entry.action}</strong> (r{entry.revision}) — {entry.status ?? "—"}
                      {entry.reason ? ` · ${entry.reason}` : ""}
                    </span>
                    <span className="text-[var(--muted-foreground)]">
                      {String(entry.at ?? "").slice(0, 19).replace("T", " ")}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {kind === "action" && updates.length > 0 && (
            <div className="border-t border-[var(--border)] pt-3 space-y-1.5">
              <div className="text-xs font-semibold text-[var(--muted-foreground)]">
                Recorded Progress / Extension / Completion Updates
              </div>
              <ul className="space-y-1 text-xs">
                {updates.map((u) => (
                  <li key={u.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      <strong>{u.id}</strong> ({u.kind.replace("bms.", "")})
                    </span>
                    <span className="text-[var(--muted-foreground)]">
                      {String(u.record.progress ?? u.record.status ?? u.record.reason ?? "")}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
