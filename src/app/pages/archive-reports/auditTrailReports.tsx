import React from "react";
import { createPortal } from "react-dom";
import { auditEventRow, readAuditPage, type AuditEvent, type AuditQuery } from "./auditTrailEvidence";

const columns = [
  ["audit_id", "Audit ID"], ["timestamp", "Timestamp"], ["actor_name", "Actor"],
  ["action", "Action"], ["entity_type", "Module"], ["entity_id", "Reference"], ["status", "Status"],
] as const;

/** Collect every page of the same authorized filter, rechecking the grant on each request. */
export async function collectAuditReport(tenant: string | null, query: AuditQuery,
  purpose: "export" | "print", current: () => boolean): Promise<AuditEvent[]> {
  const events: AuditEvent[] = [];
  const ids = new Set<string>();
  let cursor: { occurred_at: string; event_id: string } | null = null;
  do {
    if (!current()) throw new Error("Audit workspace or filters changed. Please retry.");
    const page = await readAuditPage(tenant, cursor, query, purpose);
    if (!current()) throw new Error("Audit workspace or filters changed. Please retry.");
    for (const event of page.events) {
      if (ids.has(event.event_id)) throw new Error("Audit pagination changed. Please retry.");
      ids.add(event.event_id);
      events.push(event);
    }
    if (page.next_cursor && (!page.events.length || (cursor &&
      page.next_cursor.event_id === cursor.event_id && page.next_cursor.occurred_at === cursor.occurred_at))) {
      throw new Error("Audit pagination did not advance. Please retry.");
    }
    cursor = page.next_cursor;
  } while (cursor);
  return events;
}

export function auditCsv(events: AuditEvent[]): string {
  const quote = (value: unknown) => {
    let text = String(value ?? "");
    // Spreadsheet applications may interpret these prefixes as formulas.
    if (/^[\s\u0000-\u001f]*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  };
  return "\uFEFF" + [columns.map(([, label]) => quote(label)).join(","), ...events.map(event => {
    const row = auditEventRow(event);
    return columns.map(([key]) => quote(row[key])).join(",");
  })].join("\r\n");
}

export function downloadAuditCsv(events: AuditEvent[]) {
  const url = URL.createObjectURL(new Blob([auditCsv(events)], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "convay-audit-" + new Date().toISOString().slice(0, 10) + ".csv";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function AuditPrintDocument({ events, workspace }: { events: AuditEvent[]; workspace: string }) {
  return createPortal(<section id="convay-audit-print">
    <style>{`
      #convay-audit-print { display: none; }
      @media print {
        body > *:not(#convay-audit-print) { display: none !important; }
        #convay-audit-print { display: block !important; color: #111; background: white; }
        #convay-audit-print table { width: 100%; border-collapse: collapse; font-size: 10pt; }
        #convay-audit-print th, #convay-audit-print td { padding: 4pt; border: 1px solid #777; text-align: left; overflow-wrap: anywhere; }
        #convay-audit-print thead { display: table-header-group; }
        #convay-audit-print tr { break-inside: avoid; }
      }
    `}</style>
    <h1>Audit Trail</h1><p>Workspace {workspace}</p>
    <table><thead><tr>{columns.map(([key, label]) => <th key={key}>{label}</th>)}</tr></thead>
      <tbody>{events.map(event => {
        const row = auditEventRow(event);
        return <tr key={event.event_id}>{columns.map(([key]) => <td key={key}>{String(row[key] ?? "")}</td>)}</tr>;
      })}</tbody>
    </table>
  </section>, document.body);
}
