import {
  isStagedFileReference,
  toCanonicalStagedFileReference,
  type StagedFileReference,
} from "../../services/meetings/stagedFileService";
import type { EntryFormValue, FormField } from "./entryFormTypes";

export function fieldId(f: FormField, i: number): string {
  return f.key ?? `entry-field-${i}`;
}

export function optionValue(o: string | { value: string; label: string }): string {
  return typeof o === "string" ? o : o.value;
}

export function optionLabel(o: string | { value: string; label: string }): string {
  return typeof o === "string" ? o : o.label;
}

export function initStrValues(
  fields: FormField[],
  initial?: Record<string, EntryFormValue>,
): Record<string, string> {
  const out: Record<string, string> = {};
  fields.forEach((f, i) => {
    const id = fieldId(f, i);
    if (f.type === "file" || f.type === "multiselect" || f.type === "toggle" || f.type === "checkbox" || f.type === "repeatable-group" || f.type === "conditional-group") return;
    const existing = initial?.[id] ?? initial?.[f.key ?? ""];
    out[id] =
      existing !== undefined && existing !== null
        ? String(existing)
        : f.defaultValue !== undefined && f.defaultValue !== null
          ? String(f.defaultValue)
          : "";
    if (f.subFields) {
      Object.assign(out, initStrValues(f.subFields, initial));
    }
  });
  return out;
}

export function parseBoolValue(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const norm = value.trim().toLowerCase();
    if (norm === "true" || norm === "yes") return true;
    if (norm === "false" || norm === "no") return false;
  }
  return undefined;
}

export function initBoolValues(
  fields: FormField[],
  initial?: Record<string, EntryFormValue>,
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  fields.forEach((f, i) => {
    if (f.type !== "toggle" && f.type !== "checkbox") return;
    const id = fieldId(f, i);
    const existing = initial?.[id] ?? initial?.[f.key ?? ""];
    out[id] = parseBoolValue(existing) ?? parseBoolValue(f.defaultValue) ?? false;
  });
  return out;
}

export function initMultiValues(
  fields: FormField[],
  initial?: Record<string, EntryFormValue>,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  fields.forEach((f, i) => {
    if (f.type !== "multiselect") return;
    const id = fieldId(f, i);
    const existing = initial?.[id] ?? initial?.[f.key ?? ""];
    out[id] = Array.isArray(existing)
      ? existing.map(String)
      : Array.isArray(f.defaultValue)
        ? f.defaultValue.map(String)
        : [];
  });
  return out;
}

export function initStagedFileValues(
  fields: FormField[],
  initial?: Record<string, EntryFormValue>,
): Record<string, StagedFileReference[]> {
  const out: Record<string, StagedFileReference[]> = {};
  fields.forEach((f, i) => {
    if (f.type !== "file") return;
    const id = fieldId(f, i);
    const existing = initial?.[id] ?? initial?.[f.key ?? ""];
    if (Array.isArray(existing)) {
      const staged = existing
        .filter((item): item is StagedFileReference => isStagedFileReference(item))
        .map((item) => toCanonicalStagedFileReference(item));
      if (staged.length > 0) out[id] = staged;
    }
  });
  return out;
}

export function initRawFileValues(
  fields: FormField[],
  initial?: Record<string, EntryFormValue>,
): Record<string, File[]> {
  const out: Record<string, File[]> = {};
  fields.forEach((f, i) => {
    if (f.type !== "file") return;
    const id = fieldId(f, i);
    const existing = initial?.[id] ?? initial?.[f.key ?? ""];
    if (Array.isArray(existing)) {
      const files = existing.filter((item): item is File => typeof File !== "undefined" && item instanceof File);
      if (files.length > 0) out[id] = files;
    }
  });
  return out;
}
