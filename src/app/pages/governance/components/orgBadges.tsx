import React from "react";

export const STATUS_OPTIONS = [
  "Draft",
  "Active",
  "Inactive",
  "Scheduled for Closure",
  "Deactivated",
  "Archived",
];

export const STATUS_COLOR: Record<string, string> = {
  Active:                  "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300",
  Draft:                   "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
  Inactive:                "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300",
  "Scheduled for Closure": "bg-orange-100 text-orange-800 dark:bg-orange-900/30 dark:text-orange-300",
  Deactivated:             "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300",
  Archived:                "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400",
};

export const TYPE_COLOR: Record<string, string> = {
  Organization:  "bg-violet-100 text-violet-800 dark:bg-violet-900/30 dark:text-violet-300",
  "Head Office": "bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300",
  Branch:        "bg-cyan-100 text-cyan-800 dark:bg-cyan-900/30 dark:text-cyan-300",
  Division:      "bg-indigo-100 text-indigo-800 dark:bg-indigo-900/30 dark:text-indigo-300",
  Department:    "bg-teal-100 text-teal-800 dark:bg-teal-900/30 dark:text-teal-300",
};

export function StatusBadge({ status }: { status: string }) {
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_COLOR[status] ?? "bg-slate-100 text-slate-600"}`}>
      {status}
    </span>
  );
}

export function TypeBadge({ type }: { type: string }) {
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${TYPE_COLOR[type] ?? "bg-slate-100 text-slate-600"}`}>
      {type}
    </span>
  );
}
