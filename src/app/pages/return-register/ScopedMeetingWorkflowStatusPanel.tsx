import React, { useEffect, useState } from "react";
import type { TableRow } from "../modulePageUtils";
import { entityWorkspace } from "../../hooks/entityRecordScope";
import {
  meetingWorkflowAdminService,
  type MeetingWorkflowRuntimeStatus,
} from "../../services/administration/meetingWorkflowAdminService";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function ScopedMeetingWorkflowStatusPanel({ meeting }: { meeting: TableRow }) {
  const scopeRaw = entityWorkspace(meeting) ?? (typeof meeting.tenant_id === "string" ? meeting.tenant_id : null);
  const tenantId = typeof scopeRaw === "string" && UUID_REGEX.test(scopeRaw) ? scopeRaw : null;
  const recordId = String(meeting.id ?? meeting.meeting_id ?? "").trim();
  const statusHint = String(meeting.approval_status ?? "").trim();

  const [runtimeStatus, setRuntimeStatus] = useState<MeetingWorkflowRuntimeStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!tenantId || !recordId || statusHint === "Draft") {
      setRuntimeStatus(null);
      setError(null);
      return;
    }
    let active = true;
    void meetingWorkflowAdminService
      .readMeetingStatus(tenantId, recordId)
      .then((res) => {
        if (!active) return;
        setRuntimeStatus(res);
        setError(null);
      })
      .catch((err) => {
        if (!active) return;
        setRuntimeStatus(null);
        setError(err instanceof Error ? err.message : "Could not read workflow progress.");
      });
    return () => { active = false; };
  }, [tenantId, recordId, statusHint]);

  if (!tenantId) return null;
  if (error) {
    return (
      <div className="mt-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 text-xs text-red-600" role="alert">
        {error}
      </div>
    );
  }
  if (!runtimeStatus || !runtimeStatus.configured) return null;

  return (
    <section
      aria-label="Approval Workflow Progress"
      className="mt-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-sm font-semibold text-[var(--foreground)]">
            Approval Workflow (V{runtimeStatus.version} · Attempt #{runtimeStatus.attempt})
          </h4>
          <p className="text-xs text-[var(--muted-foreground)]">
            State: <strong>{runtimeStatus.state}</strong> · Step {Math.min(runtimeStatus.next_step, runtimeStatus.steps.length)} of {runtimeStatus.steps.length}
          </p>
        </div>
      </div>

      <ol className="flex flex-wrap gap-2 text-xs">
        {runtimeStatus.steps.map((step, index) => {
          const stepNum = index + 1;
          const isCompleted =
            runtimeStatus.state === "Approved" ||
            (runtimeStatus.state === "Pending Approval" && stepNum < runtimeStatus.next_step);
          const isCurrent = runtimeStatus.state === "Pending Approval" && stepNum === runtimeStatus.next_step;
          return (
            <li
              key={`${stepNum}-${step.name}`}
              className="rounded-lg border border-[var(--border)] px-2.5 py-1.5"
              style={{
                background: isCurrent ? "var(--primary-50, #eff6ff)" : isCompleted ? "var(--success-50, #f0fdf4)" : "var(--background)",
                fontWeight: isCurrent ? 600 : 400,
              }}
            >
              {stepNum}. {step.name} {isCompleted ? "✓" : isCurrent ? "(Current)" : ""}
            </li>
          );
        })}
      </ol>

      {runtimeStatus.events.length > 0 && (
        <div className="space-y-1.5 border-t border-[var(--border)] pt-2">
          <div className="text-xs font-semibold text-[var(--muted-foreground)]">Recorded Approval Trail</div>
          <ul className="space-y-1 text-xs">
            {runtimeStatus.events.map((ev, idx) => (
              <li key={`${ev.attempt}-${ev.step}-${idx}`} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <strong className="capitalize">{ev.action.replace("_", " ")}</strong>
                  {ev.step > 0 ? ` (Step ${ev.step})` : ""}
                  {ev.reason ? ` — ${ev.reason}` : ""}
                </span>
                <span className="text-[var(--muted-foreground)]">
                  {String(ev.occurred_at ?? "").slice(0, 19).replace("T", " ")}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
