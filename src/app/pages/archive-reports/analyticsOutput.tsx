import React from "react";
import { createPortal } from "react-dom";
import type { ColDef, TableRow } from "../modulePageUtils";

export function reportColumns(cols: ColDef[]): { key: string; label: string }[] {
  return cols.flatMap(c => c.type === "col" ? [c.col] : c.group.cols).map(({ key, label }) => ({ key, label }));
}
export function reportCsv(cols: ColDef[], rows: TableRow[]): string {
  const fields = reportColumns(cols);
  const quote = (value: unknown) => {
    let s = String(value ?? "");
    if (/^[\s\u0000-\u001f]*[=+\-@]/.test(s) || /^[\t\r\n]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  };
  return "\uFEFF" + [fields.map(f => quote(f.label)).join(","), ...rows.map(r => fields.map(f => quote(r[f.key])).join(","))].join("\r\n");
}
export function downloadReport(name: string, cols: ColDef[], rows: TableRow[]) {
  const url = URL.createObjectURL(new Blob([reportCsv(cols, rows)], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url; link.download = "convay-" + name + ".csv";
  document.body.appendChild(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function AnalyticsPrint({ title, workspace, cols, rows }: { title: string; workspace: string; cols: ColDef[]; rows: TableRow[] }) {
  const fields = reportColumns(cols);
  return createPortal(<section id="convay-analytics-print">
    <style>{`
      #convay-analytics-print { display: none; }
      @media print {
        body > *:not(#convay-analytics-print) { display: none !important; }
        #convay-analytics-print { display: block !important; color: #111; background: white; }
        #convay-analytics-print table { width: 100%; border-collapse: collapse; font-size: 10pt; }
        #convay-analytics-print th, #convay-analytics-print td { padding: 4pt; border: 1px solid #777; text-align: left; overflow-wrap: anywhere; }
        #convay-analytics-print thead { display: table-header-group; }
        #convay-analytics-print tr { break-inside: avoid; }
      }
    `}</style>
    <h1>{title}</h1><p>Workspace {workspace}</p>
    <table><thead><tr>{fields.map(f => <th key={f.key}>{f.label}</th>)}</tr></thead>
      <tbody>{rows.map(r => <tr key={r.id}>{fields.map(f => <td key={f.key}>{String(r[f.key] ?? "")}</td>)}</tr>)}</tbody>
    </table>
  </section>, document.body);
}
