import React from "react";
import { useState, useMemo, useCallback, useEffect, useRef } from "react";
import {
  Autocomplete,
  Chip,
  TextField as MuiTextField,
  FormControlLabel,
  Checkbox,
  Radio,
  RadioGroup,
  Switch,
  FormControl,
  FormLabel,
  FormHelperText,
} from "@mui/material";
import { Plus, Trash2 } from "lucide-react";
import { AppTextField } from "./AppTextField";
import { AppSelectField } from "./AppSelectField";
import { AppDateField } from "./AppDateField";
import { AppTextArea } from "./AppTextArea";
import { AppFileUpload } from "./AppFileUpload";
import { AppNumberField } from "./AppNumberField";
import { PrimaryButton } from "../buttons/PrimaryButton";
import { SecondaryButton } from "../buttons/SecondaryButton";
import {
  downloadStagedTemplateFile,
  isStagedFileReference,
  resolveStagedFileMetadata,
  toCanonicalStagedFileReference,
  type StagedFileReference,
} from "../../services/meetings/stagedFileService";
import { toast } from "sonner";

export type EntryFieldType =
  | "text" | "email" | "phone" | "number" | "date" | "time" | "datetime"
  | "textarea" | "select" | "multiselect" | "searchable-select"
  | "radio" | "checkbox" | "toggle" | "file"
  | "readonly" | "repeatable-group" | "conditional-group";

export type EntryFormValue =
  | string
  | string[]
  | boolean
  | File[]
  | StagedFileReference[]
  | Array<File | StagedFileReference>
  | number;

export interface FormField {
  key?: string;
  /** Optional row key that stores the canonical select value when the visible row key stores a display label. */
  initialValueKey?: string;
  label: string;
  type: EntryFieldType;
  options?: Array<string | { value: string; label: string }>;
  span?: boolean;
  required?: boolean;
  placeholder?: string;
  helper?: string;
  defaultValue?: string | string[] | boolean | number;
  maxFiles?: number;
  maxSizeMB?: number;
  accept?: string[];
  multiple?: boolean;
  rows?: number;
  disabled?: boolean;
  readOnly?: boolean;
  min?: number;
  max?: number;
  integer?: boolean;
  numberStep?: number | "any";
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  condition?: { field: string; value: string | string[] | boolean | number };
  /** Opt-in typed visibility for dynamic forms with an authoritative condition contract. */
  visibleWhen?: (values: Readonly<Record<string, EntryFormValue>>) => boolean;
  /** Only when visibleWhen is the authored template condition, never a permission guard. */
  previewConditionOnly?: boolean;
  subFields?: FormField[];
  minRows?: number;
  maxRows?: number;
  /** Step index this field belongs to (0-based). Used with formSteps. */
  step?: number;
  /** For repeatable-group: singular label for each item card (e.g. "Participant", "Agenda Item"). */
  itemLabel?: string;
  /** For radio: "segmented" renders compact icon+label buttons instead of radio circles. */
  variant?: "segmented";
  /** For segmented radio: icon component for each option (same order as options). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  optionIcons?: React.ElementType<any>[];
}

/** Section definition for the opt-in meeting-wizard section layout. */
export interface SectionDef {
  id: string;
  step: number;
  title: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  icon: React.ElementType<any>;
  description?: string;
  /** Keys of FormField entries that belong to this section. */
  fieldKeys: string[];
  /** Optional content rendered after the mode selector field and before the remaining fields. */
  extraContent?: (
    values: Record<string, EntryFormValue>,
    onChange: (patch: Record<string, EntryFormValue>) => void
  ) => React.ReactNode;
}

export interface EntryFormProps {
  fields: FormField[];
  onClose: () => void;
  onSubmit?: (values: Record<string, EntryFormValue>) => void | Promise<void>;
  /** Opt out of automatic closing when the parent must await a persisted save. */
  closeOnSubmit?: boolean;
  submitLabel?: string;
  initialValues?: Record<string, EntryFormValue>;
  onSaveDraft?: (values: Record<string, EntryFormValue>) => void;
  externalErrors?: Record<string, string>;
  hideFooter?: boolean;
  isLoading?: boolean;
  /** If set, only render fields whose step === visibleStep (or step is undefined) */
  visibleStep?: number;
  onNext?: (values: Record<string, EntryFormValue>) => void;
  onBack?: () => void;
  isFirstStep?: boolean;
  isLastStep?: boolean;
  /**
   * When provided, the <form> element receives this id and the internal footer
   * is suppressed. Place submit buttons with form={formId} in the parent
   * AppModal footer slot instead.
   */
  formId?: string;
  /** When provided, groups visible fields into section cards (opt-in meeting wizard layout). */
  sections?: SectionDef[];
  /** When set, renders custom content at the top of the current step (e.g. a review summary panel).
   *  Receives current allValues and a stable setter so the renderer can push values back into the form. */
  customStepRenderer?: (
    values: Record<string, EntryFormValue>,
    onValuesChange: (patch: Record<string, EntryFormValue>) => void,
  ) => React.ReactNode;
  /** Called on every allValues change so parent can read latest form state without a ref. */
  onValuesSync?: (values: Record<string, EntryFormValue>) => void;
  /** Verified workspace tenant and actor scope for staged file metadata & downloads. */
  tenantId?: string | null;
  actorUserId?: string | null;
  /** Invoked when a previously staged file reference is removed from a field. */
  onRemoveStagedFile?: (ref: StagedFileReference, fieldKey: string) => void;
  /** Render all controls read-only and bypass required validation (used for template preview). */
  readOnly?: boolean;
  /** Navigation only; read-only forms never invoke write-capable callbacks. */
  onReadOnlyContinue?: () => void;
  /** Include authored conditional fields only in a read-only template preview. */
  forceShowConditionalFields?: boolean;
}

function fieldId(f: FormField, i: number): string {
  return f.key ?? `entry-field-${i}`;
}

function optionValue(o: string | { value: string; label: string }): string {
  return typeof o === "string" ? o : o.value;
}

function optionLabel(o: string | { value: string; label: string }): string {
  return typeof o === "string" ? o : o.label;
}

function initStrValues(
  fields: FormField[],
  initial?: Record<string, EntryFormValue>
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

function parseBoolValue(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const norm = value.trim().toLowerCase();
    if (norm === "true" || norm === "yes") return true;
    if (norm === "false" || norm === "no") return false;
  }
  return undefined;
}

function initBoolValues(
  fields: FormField[],
  initial?: Record<string, EntryFormValue>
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

function initMultiValues(
  fields: FormField[],
  initial?: Record<string, EntryFormValue>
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

function initStagedFileValues(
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

function initRawFileValues(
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

export function EntryForm({
  fields,
  onClose,
  onSubmit,
  closeOnSubmit = true,
  submitLabel,
  initialValues,
  onSaveDraft,
  externalErrors,
  hideFooter,
  isLoading,
  visibleStep,
  onNext,
  onBack,
  isFirstStep,
  isLastStep,
  formId,
  sections,
  customStepRenderer,
  onValuesSync,
  tenantId,
  actorUserId,
  onRemoveStagedFile,
  readOnly = false,
  onReadOnlyContinue,
  forceShowConditionalFields = false,
}: EntryFormProps) {

  const [strValues, setStrValues] = useState<Record<string, string>>(() =>
    initStrValues(fields, initialValues)
  );
  const [boolValues, setBoolValues] = useState<Record<string, boolean>>(() =>
    initBoolValues(fields, initialValues)
  );
  const [multiValues, setMultiValues] = useState<Record<string, string[]>>(() =>
    initMultiValues(fields, initialValues)
  );
  const [stagedFilesByField, setStagedFilesByField] = useState<Record<string, StagedFileReference[]>>(() =>
    initStagedFileValues(fields, initialValues)
  );
  const [filesByField, setFilesByField] = useState<Record<string, File[]>>(() =>
    initRawFileValues(fields, initialValues)
  );
  const [stagedFileNames, setStagedFileNames] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [repeatRows, setRepeatRows] = useState<Record<string, number>>(() => {
    const out: Record<string, number> = {};
    fields.forEach((f, i) => {
      if (f.type === "repeatable-group") out[fieldId(f, i)] = f.minRows ?? 1;
    });
    return out;
  });

  const stagedRefs = useMemo(() => Object.values(stagedFilesByField).flat(), [stagedFilesByField]);
  const stagedRefsSignature = useMemo(
    () => stagedRefs.map((r) => `${r.content_id}:${r.document_id}`).sort().join("|"),
    [stagedRefs],
  );

  const effectiveTenantId =
    (typeof tenantId === "string" && tenantId.trim() ? tenantId.trim() : null) ??
    (typeof initialValues?.tenant_id === "string" && initialValues.tenant_id.trim()
      ? initialValues.tenant_id.trim()
      : null);
  const effectiveActorId =
    typeof actorUserId === "string" && actorUserId.trim() ? actorUserId.trim() : null;
  const stagedFileScope = useMemo(
    () => ({ tenantId: effectiveTenantId, actorUserId: effectiveActorId }),
    [effectiveTenantId, effectiveActorId],
  );

  // Resolve original filenames for any pre-staged attachments under RLS
  useEffect(() => {
    setStagedFileNames({});
    if (readOnly || stagedRefs.length === 0) return;
    let active = true;
    void resolveStagedFileMetadata(stagedRefs, stagedFileScope)
      .then((resolved) => {
        if (!active || Object.keys(resolved).length === 0) return;
        setStagedFileNames((prev) => {
          let changed = false;
          for (const [k, v] of Object.entries(resolved)) {
            if (prev[k] !== v) { changed = true; break; }
          }
          return changed ? { ...prev, ...resolved } : prev;
        });
      })
      .catch(() => {
        // Keep safe document_id fallback if metadata lookup is unavailable
      });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stagedRefsSignature, effectiveTenantId, effectiveActorId, readOnly]);

  // Stable setter for external components (e.g. custom step renderers) to push values into the form.
  const handleExternalChange = useCallback((patch: Record<string, EntryFormValue>) => {
    if (readOnly) return;
    const strPatch: Record<string, string>    = {};
    const boolPatch: Record<string, boolean>  = {};
    const multiPatch: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(patch)) {
      if (typeof v === "boolean") boolPatch[k] = v;
      else if (Array.isArray(v) && (v.length === 0 || typeof v[0] === "string")) multiPatch[k] = v as string[];
      else if (v !== undefined && v !== null && !Array.isArray(v)) strPatch[k] = String(v);
    }
    if (Object.keys(strPatch).length  > 0) setStrValues  (p => ({ ...p, ...strPatch  }));
    if (Object.keys(boolPatch).length > 0) setBoolValues  (p => ({ ...p, ...boolPatch  }));
    if (Object.keys(multiPatch).length> 0) setMultiValues (p => ({ ...p, ...multiPatch }));
  }, [readOnly]);

  const setStr = useCallback((id: string, v: string) => {
    if (readOnly) return;
    setStrValues(p => ({ ...p, [id]: v }));
    setErrors(p => { const n = { ...p }; delete n[id]; return n; });
  }, [readOnly]);

  const setBool = useCallback((id: string, v: boolean) => {
    if (readOnly) return;
    setBoolValues(p => ({ ...p, [id]: v }));
    setErrors(p => { const n = { ...p }; delete n[id]; return n; });
  }, [readOnly]);

  const setMulti = useCallback((id: string, v: string[]) => {
    if (readOnly) return;
    setMultiValues(p => ({ ...p, [id]: v }));
    setErrors(p => { const n = { ...p }; delete n[id]; return n; });
  }, [readOnly]);

  const allValues = useMemo((): Record<string, EntryFormValue> => {
    const out: Record<string, EntryFormValue> = { ...strValues };
    Object.assign(out, boolValues);
    Object.assign(out, multiValues);
    for (const k of new Set([...Object.keys(stagedFilesByField), ...Object.keys(filesByField)])) {
      out[k] = [...(stagedFilesByField[k] ?? []), ...(filesByField[k] ?? [])];
    }
    return out;
  }, [strValues, boolValues, multiValues, stagedFilesByField, filesByField]);

  // Sync latest allValues to parent so it can read current form state for Save Draft
  const onValuesSyncRef = useRef(onValuesSync);
  onValuesSyncRef.current = onValuesSync;
  useEffect(() => {
    if (!readOnly) onValuesSyncRef.current?.(allValues);
  }, [allValues, readOnly]);

  const conditionMet = useCallback((f: FormField): boolean => {
    if (f.visibleWhen && !f.visibleWhen(allValues)) return false;
    if (!f.condition) return true;
    const srcVal = allValues[f.condition.field];
    const cond = f.condition.value;
    const parentField = fields.find(
      (pf, idx) => pf.key === f.condition?.field || fieldId(pf, idx) === f.condition?.field,
    );
    if (Array.isArray(cond)) {
      if (Array.isArray(srcVal)) return srcVal.some((v) => cond.includes(String(v)));
      return cond.includes(String(srcVal ?? ""));
    }
    if (typeof cond === "boolean") {
      if (parentField?.type === "number") {
        const raw = typeof srcVal === "number" ? srcVal : typeof srcVal === "string" && srcVal.trim() !== "" ? Number(srcVal.trim()) : NaN;
        const isNonZero = Number.isFinite(raw) && raw !== 0;
        return cond ? isNonZero : !isNonZero;
      }
      const parsed = parseBoolValue(srcVal);
      if (parsed !== undefined) return parsed === cond;
      if (cond === true) {
        if (Array.isArray(srcVal)) return srcVal.length > 0;
        if (typeof srcVal === "string") return srcVal.trim().length > 0 && srcVal !== "false";
        return Boolean(srcVal);
      }
      return false;
    }
    if (typeof cond === "number" || parentField?.type === "number") {
      if (parentField && parentField.type !== "number") return srcVal === cond;
      const nSrc =
        typeof srcVal === "number"
          ? srcVal
          : typeof srcVal === "string" && srcVal.trim() !== ""
            ? Number(srcVal.trim())
            : NaN;
      const nCond =
        typeof cond === "number"
          ? cond
          : typeof cond === "string" && cond.trim() !== ""
            ? Number(cond.trim())
            : NaN;
      return Number.isFinite(nSrc) && Number.isFinite(nCond) && nSrc === nCond;
    }
    return srcVal === cond;
  }, [allValues, fields]);

  const shouldRenderField = useCallback((f: FormField): boolean => {
    if (f.condition?.field === "__never__") return false;
    if (readOnly && forceShowConditionalFields && f.condition) {
      return !f.visibleWhen || f.previewConditionOnly === true || f.visibleWhen(allValues);
    }
    return conditionMet(f);
  }, [readOnly, forceShowConditionalFields, conditionMet, allValues]);

  const visibleFields = useMemo(() =>
    fields.filter(f => {
      if (!shouldRenderField(f)) return false;
      if (visibleStep !== undefined && f.step !== undefined && f.step !== visibleStep) return false;
      return true;
    }), [fields, shouldRenderField, visibleStep]);

  const validate = useCallback((fieldsToValidate: FormField[]): boolean => {
    if (readOnly) {
      setErrors({});
      return true;
    }
    const errs: Record<string, string> = { ...(externalErrors ?? {}) };
    fieldsToValidate.forEach((f, i) => {
      if (!conditionMet(f)) return;
      const id = fieldId(f, i);
      const req = "This field is required";
      if (f.type === "file") {
        if (f.required) {
          const count = (stagedFilesByField[id]?.length ?? 0) + (filesByField[id]?.length ?? 0);
          if (count === 0) errs[id] = req;
        }
      } else if (f.type === "multiselect") {
        if (f.required && !multiValues[id]?.length) errs[id] = req;
      } else if (f.type === "toggle" || f.type === "checkbox") {
        // booleans are always set
      } else if (f.type === "repeatable-group") {
        // validate sub-rows individually
      } else {
        const rawVal = strValues[id] ?? "";
        const trimmed = rawVal.trim();
        if (f.required && !trimmed) {
          errs[id] = req;
        } else if (trimmed !== "") {
          if (f.minLength !== undefined && trimmed.length < f.minLength) {
            errs[id] = `Enter at least ${f.minLength} characters`;
          } else if (f.maxLength !== undefined && trimmed.length > f.maxLength) {
            errs[id] = `Enter ${f.maxLength} characters or fewer`;
          } else if (f.pattern) {
            try {
              const re = new RegExp(f.pattern);
              if (!re.test(rawVal)) {
                errs[id] = "Value does not match the required format";
              }
            } catch {
              errs[id] = "Field has an invalid pattern configuration";
            }
          }
          if (!errs[id] && f.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
            errs[id] = "Enter a valid email address";
          } else if (!errs[id] && f.type === "number") {
            const parsed = Number(trimmed);
            if (!Number.isFinite(parsed)) {
              errs[id] = "Enter a valid number";
            } else if (f.integer && !Number.isInteger(parsed)) {
              errs[id] = "Enter a whole number";
            } else if (f.min !== undefined && parsed < f.min) {
              errs[id] = `Enter a value of at least ${f.min}`;
            } else if (f.max !== undefined && parsed > f.max) {
              errs[id] = `Enter a value of ${f.max} or less`;
            }
          }
        }
      }
    });
    setErrors(errs);
    return Object.keys(errs).length === 0;
  }, [readOnly, conditionMet, stagedFilesByField, filesByField, multiValues, strValues, externalErrors]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) {
      onReadOnlyContinue?.();
      return;
    }
    if (!validate(visibleFields)) return;
    if (isLastStep === false && onNext) {
      onNext(allValues);
      return;
    }
    void onSubmit?.(allValues);
    if (closeOnSubmit) onClose();
  };

  const handleSaveDraft = () => {
    if (readOnly) return;
    onSaveDraft?.(allValues);
  };

  const renderField = (f: FormField, i: number) => {
    const id = fieldId(f, i);
    const cls = f.span ? "entry-form__field entry-form__field--span" : "entry-form__field";
    const err = errors[id] ?? "";

    const isFieldDisabled = Boolean(readOnly || f.disabled);

    switch (f.type) {
      case "select":
        return (
          <div key={id} className={cls}>
            <AppSelectField
              id={id}
              label={f.label}
              value={strValues[id] ?? ""}
              onChange={v => setStr(id, v)}
              options={f.options ?? []}
              required={f.required}
              helper={f.helper}
              emptyMessage={(f as { emptyMessage?: string }).emptyMessage}
              error={err}
              disabled={isFieldDisabled}
            />
          </div>
        );

      case "searchable-select": {
        const ssOpts = (f.options ?? []).map(o =>
          typeof o === "string" ? { value: o, label: o } : o
        );
        const ssValue = ssOpts.find(o => o.value === strValues[id]) ?? null;
        return (
          <div key={id} className={cls}>
            <Autocomplete
              options={ssOpts}
              value={ssValue}
              disabled={isFieldDisabled}
              readOnly={readOnly}
              onChange={(_, v) => setStr(id, v?.value ?? "")}
              getOptionLabel={o => o.label}
              isOptionEqualToValue={(a, b) => a.value === b.value}
              renderInput={(params) => (
                <MuiTextField
                  {...params}
                  label={f.label}
                  placeholder={f.placeholder}
                  required={f.required}
                  disabled={isFieldDisabled}
                  error={!!err}
                  helperText={err || f.helper}
                  size="small"
                />
              )}
            />
          </div>
        );
      }

      case "multiselect": {
        const msOpts = (f.options ?? []).map(o =>
          typeof o === "string" ? { value: o, label: o } : o
        );
        const msValues = (multiValues[id] ?? []).map(
          v => msOpts.find(o => o.value === v) ?? { value: v, label: v }
        );
        return (
          <div key={id} className={cls}>
            <Autocomplete
              multiple
              options={msOpts}
              value={msValues}
              disabled={isFieldDisabled}
              readOnly={readOnly}
              onChange={(_, v) => setMulti(id, v.map(o => o.value))}
              getOptionLabel={o => o.label}
              isOptionEqualToValue={(a, b) => a.value === b.value}
              renderTags={(value, getTagProps) =>
                value.map((option, index) => (
                  <Chip
                    {...getTagProps({ index })}
                    label={option.label}
                    size="small"
                    key={option.value}
                  />
                ))
              }
              renderInput={(params) => (
                <MuiTextField
                  {...params}
                  label={f.label}
                  placeholder={msValues.length ? undefined : f.placeholder}
                  required={f.required}
                  disabled={isFieldDisabled}
                  error={!!err}
                  helperText={err || f.helper}
                  size="small"
                />
              )}
            />
          </div>
        );
      }

      case "radio":
        if (f.variant === "segmented") {
          const segOpts = f.options ?? [];
          const currentVal = strValues[id] ?? f.defaultValue;
          const activeIndex = segOpts.findIndex((o) => optionValue(o) === currentVal);
          const tabStopIndex = activeIndex >= 0 ? activeIndex : 0;
          const labelId = `${id}-label`;
          const helperId = `${id}-helper`;

          const handleSegmentedKeyDown = (
            e: React.KeyboardEvent<HTMLButtonElement>,
            currentIdx: number,
          ) => {
            if (isFieldDisabled || segOpts.length === 0) return;
            let nextIdx: number | null = null;
            if (e.key === "ArrowRight" || e.key === "ArrowDown") {
              nextIdx = (currentIdx + 1) % segOpts.length;
            } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
              nextIdx = (currentIdx - 1 + segOpts.length) % segOpts.length;
            } else if (e.key === "Home") {
              nextIdx = 0;
            } else if (e.key === "End") {
              nextIdx = segOpts.length - 1;
            }
            if (nextIdx === null) return;
            e.preventDefault();
            const nextVal = optionValue(segOpts[nextIdx]);
            setStr(id, nextVal);
            const groupEl = e.currentTarget.closest('[role="radiogroup"]');
            const buttons = groupEl?.querySelectorAll<HTMLButtonElement>('[role="radio"]:not([disabled])');
            buttons?.[nextIdx]?.focus();
          };

          return (
            <div key={id} className={cls}>
              <div className="seg-radio__group">
                <span id={labelId} className="seg-radio__label">
                  {f.label}{f.required && <span className="seg-radio__req" aria-hidden="true"> *</span>}
                </span>
                <div
                  className="seg-radio"
                  role="radiogroup"
                  aria-labelledby={labelId}
                  aria-describedby={err || f.helper ? helperId : undefined}
                  aria-required={f.required}
                  aria-invalid={err ? true : undefined}
                >
                  {segOpts.map((o, oi) => {
                    const val = optionValue(o);
                    const lbl = optionLabel(o);
                    const Icon = f.optionIcons?.[oi];
                    const isActive = currentVal === val;
                    return (
                      <button
                        key={val}
                        type="button"
                        role="radio"
                        aria-checked={isActive}
                        tabIndex={isFieldDisabled ? -1 : oi === tabStopIndex ? 0 : -1}
                        disabled={isFieldDisabled}
                        className={`seg-radio__btn${isActive ? " seg-radio__btn--active" : ""}`}
                        onClick={() => setStr(id, val)}
                        onKeyDown={(e) => handleSegmentedKeyDown(e, oi)}
                      >
                        {Icon && <Icon size={14} strokeWidth={2} aria-hidden="true" />}
                        {lbl}
                      </button>
                    );
                  })}
                </div>
                {(err || f.helper) && (
                  <div
                    id={helperId}
                    role={err ? "alert" : undefined}
                    className="seg-radio__helper"
                  >
                    {err || f.helper}
                  </div>
                )}
              </div>
            </div>
          );
        }
        return (
          <div key={id} className={cls}>
            <FormControl error={!!err} required={f.required} disabled={isFieldDisabled}>
              <FormLabel sx={{ fontSize: 12, mb: 0.5 }}>{f.label}</FormLabel>
              <RadioGroup
                row
                value={strValues[id] ?? ""}
                onChange={e => setStr(id, e.target.value)}
              >
                {(f.options ?? []).map(o => (
                  <FormControlLabel
                    disableTypography
                    key={optionValue(o)}
                    value={optionValue(o)}
                    label={<p style={{ margin: 0, fontSize: "0.8125rem" }}>{optionLabel(o)}</p>}
                    disabled={isFieldDisabled}
                    control={<Radio size="small" disabled={isFieldDisabled} />}
                  />
                ))}
              </RadioGroup>
              {(err || f.helper) && <FormHelperText>{err || f.helper}</FormHelperText>}
            </FormControl>
          </div>
        );

      case "checkbox":
        return (
          <div key={id} className={cls}>
            <FormControlLabel
              disableTypography
              disabled={isFieldDisabled}
              control={
                <Checkbox
                  size="small"
                  checked={boolValues[id] ?? false}
                  disabled={isFieldDisabled}
                  onChange={e => setBool(id, e.target.checked)}
                />
              }
              label={<p style={{ margin: 0, fontSize: "0.8125rem" }}>{f.label}</p>}
            />
            {f.helper && <FormHelperText>{f.helper}</FormHelperText>}
          </div>
        );

      case "toggle":
        return (
          <div key={id} className={cls}>
            <FormControlLabel
              disableTypography
              disabled={isFieldDisabled}
              control={
                <Switch
                  size="small"
                  checked={boolValues[id] ?? false}
                  disabled={isFieldDisabled}
                  onChange={e => setBool(id, e.target.checked)}
                />
              }
              label={<p style={{ margin: 0, fontSize: "0.8125rem" }}>{f.label}</p>}
            />
            {f.helper && <FormHelperText>{f.helper}</FormHelperText>}
          </div>
        );

      case "textarea":
        return (
          <div key={id} className={cls}>
            <AppTextArea
              id={id}
              label={f.label}
              value={strValues[id] ?? ""}
              onChange={v => setStr(id, v)}
              placeholder={f.placeholder}
              required={f.required}
              disabled={isFieldDisabled}
              helper={f.helper}
              error={err}
              rows={f.rows ?? 4}
            />
          </div>
        );

      case "date":
        return (
          <div key={id} className={cls}>
            <AppDateField
              id={id}
              label={f.label}
              value={strValues[id] ?? ""}
              onChange={v => setStr(id, v)}
              required={f.required}
              disabled={isFieldDisabled}
              helper={f.helper}
              error={err}
            />
          </div>
        );

      case "time":
        return (
          <div key={id} className={cls}>
            <MuiTextField
              id={id}
              type="time"
              label={f.label}
              value={strValues[id] ?? ""}
              onChange={e => setStr(id, e.target.value)}
              required={f.required}
              disabled={isFieldDisabled}
              error={!!err}
              helperText={err || f.helper}
              placeholder={f.placeholder}
              slotProps={{ inputLabel: { shrink: true } }}
              size="small"
              fullWidth
            />
          </div>
        );

      case "datetime":
        return (
          <div key={id} className={cls}>
            <MuiTextField
              id={id}
              type="datetime-local"
              label={f.label}
              value={strValues[id] ?? ""}
              onChange={e => setStr(id, e.target.value)}
              required={f.required}
              disabled={isFieldDisabled}
              error={!!err}
              helperText={err || f.helper}
              slotProps={{ inputLabel: { shrink: true } }}
              size="small"
              fullWidth
            />
          </div>
        );

      case "number":
        return (
          <div key={id} className={cls}>
            <AppNumberField
              id={id}
              label={f.label}
              value={strValues[id] ?? ""}
              onChange={v => setStr(id, v)}
              placeholder={f.placeholder}
              required={f.required}
              disabled={isFieldDisabled}
              readOnly={readOnly}
              helper={f.helper}
              error={err}
              min={f.min}
              max={f.max}
              step={f.integer ? 1 : (f.numberStep ?? "any")}
            />
          </div>
        );

      case "email":
        return (
          <div key={id} className={cls}>
            <MuiTextField
              id={id}
              type="email"
              label={f.label}
              value={strValues[id] ?? ""}
              onChange={e => setStr(id, e.target.value)}
              placeholder={f.placeholder}
              required={f.required}
              disabled={isFieldDisabled}
              helperText={err || f.helper}
              error={!!err}
              size="small"
              fullWidth
              variant="outlined"
            />
          </div>
        );

      case "phone":
        return (
          <div key={id} className={cls}>
            <MuiTextField
              id={id}
              type="tel"
              label={f.label}
              value={strValues[id] ?? ""}
              onChange={e => setStr(id, e.target.value)}
              placeholder={f.placeholder ?? "+880..."}
              required={f.required}
              disabled={isFieldDisabled}
              helperText={err || f.helper}
              error={!!err}
              size="small"
              fullWidth
              variant="outlined"
            />
          </div>
        );

      case "readonly":
        return (
          <div key={id} className={cls}>
            <div className="entry-form__readonly">
              <span className="entry-form__readonly-label">{f.label}</span>
              <span className="entry-form__readonly-value">{strValues[id] || f.placeholder || "—"}</span>
            </div>
          </div>
        );

      case "file":
        return (
          <div key={id} className={cls}>
            <AppFileUpload
              id={id}
              label={f.label}
              value={filesByField[id] ?? []}
              onChange={files => {
                if (isFieldDisabled) return;
                setFilesByField(prev => ({ ...prev, [id]: files }));
                setErrors(p => { const n = { ...p }; delete n[id]; return n; });
              }}
              stagedFiles={stagedFilesByField[id] ?? []}
              stagedFileNames={readOnly ? undefined : stagedFileNames}
              stagedFileScope={readOnly ? undefined : stagedFileScope}
              onRemoveStagedFile={isFieldDisabled ? undefined : contentId => {
                const removed = (stagedFilesByField[id] ?? []).find(item => item.content_id === contentId);
                setStagedFilesByField(prev => ({
                  ...prev,
                  [id]: (prev[id] ?? []).filter(item => item.content_id !== contentId),
                }));
                setErrors(p => { const n = { ...p }; delete n[id]; return n; });
                if (removed) {
                  onRemoveStagedFile?.(removed, f.key ?? id);
                }
              }}
              onDownloadStagedFile={ref => {
                if (readOnly) return;
                void downloadStagedTemplateFile(ref, {
                  tenantId: effectiveTenantId,
                  actorUserId: effectiveActorId,
                }).catch(err => {
                  toast.error(err instanceof Error ? err.message : "Could not download stored attachment.");
                });
              }}
              required={f.required}
              error={err}
              helper={f.helper}
              maxFiles={f.maxFiles ?? 5}
              maxSizeMB={f.maxSizeMB ?? 2}
              accept={f.accept}
              disabled={isFieldDisabled}
            />
          </div>
        );

      case "repeatable-group": {
        const count = repeatRows[id] ?? (f.minRows ?? 1);
        const max = f.maxRows ?? 10;
        const min = f.minRows ?? 1;
        const itemLbl = f.itemLabel ?? "Row";
        return (
          <div key={id} className="entry-form__field entry-form__field--span">
            {count === 0 && (
              <p className="repeat-card__empty">No {itemLbl.toLowerCase()} details added yet.</p>
            )}
            {Array.from({ length: count }).map((_, ri) => (
              <div key={ri} className="repeat-card">
                <div className="repeat-card__header">
                  <span className="repeat-card__title">{itemLbl} {ri + 1}</span>
                  {!isFieldDisabled && count > min && (
                    <button
                      type="button"
                      className="repeat-card__remove"
                      onClick={() => setRepeatRows(p => ({ ...p, [id]: Math.max(min, (p[id] ?? 1) - 1) }))}
                      aria-label={`Remove ${itemLbl} ${ri + 1}`}
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
                <div className="repeat-card__body">
                  <div className="entry-form__grid entry-form__repeat-grid">
                    {(f.subFields ?? []).map((sf, si) => {
                      const sid = `${id}__${ri}__${sf.key ?? si}`;
                      return renderSubField(sf, sid, isFieldDisabled);
                    })}
                  </div>
                </div>
              </div>
            ))}
            {!isFieldDisabled && count < max && (
              <button
                type="button"
                className="repeat-card__add"
                onClick={() => setRepeatRows(p => ({ ...p, [id]: Math.min(max, (p[id] ?? 1) + 1) }))}
              >
                <Plus size={13} /> Add {itemLbl}
              </button>
            )}
          </div>
        );
      }

      case "conditional-group":
        if (!shouldRenderField(f)) return null;
        return (
          <div key={id} className="entry-form__field entry-form__field--span entry-form__conditional-group">
            <div className="entry-form__grid">
              {(f.subFields ?? []).map((sf, si) => renderSubField(sf, `${id}__${si}`, isFieldDisabled))}
            </div>
          </div>
        );

      default:
        return (
          <div key={id} className={cls}>
            <AppTextField
              id={id}
              label={f.label}
              value={strValues[id] ?? ""}
              onChange={v => setStr(id, v)}
              placeholder={f.placeholder}
              required={f.required}
              disabled={isFieldDisabled}
              readOnly={readOnly}
              helper={f.helper}
              error={err}
            />
          </div>
        );
    }
  };

  const renderSubField = (sf: FormField, sid: string, parentDisabled = false) => {
    const cls = sf.span ? "entry-form__field entry-form__field--span" : "entry-form__field";
    const err = errors[sid] ?? "";
    const subDisabled = Boolean(readOnly || parentDisabled || sf.disabled);
    return (
      <div key={sid} className={cls}>
        {sf.type === "select" ? (
          <AppSelectField
            id={sid}
            label={sf.label}
            value={strValues[sid] ?? ""}
            onChange={v => setStr(sid, v)}
            options={sf.options ?? []}
            required={sf.required}
            disabled={subDisabled}
            error={err}
          />
        ) : sf.type === "number" ? (
          <AppNumberField
            id={sid}
            label={sf.label}
            value={strValues[sid] ?? ""}
            onChange={v => setStr(sid, v)}
            placeholder={sf.placeholder}
            required={sf.required}
            disabled={subDisabled}
            readOnly={readOnly}
            error={err}
            min={sf.min}
            max={sf.max}
            step={sf.integer ? 1 : (sf.numberStep ?? "any")}
          />
        ) : sf.type === "date" ? (
          <AppDateField
            id={sid}
            label={sf.label}
            value={strValues[sid] ?? ""}
            onChange={v => setStr(sid, v)}
            required={sf.required}
            disabled={subDisabled}
            error={err}
          />
        ) : sf.type === "toggle" ? (
          <FormControlLabel
            disableTypography
            disabled={subDisabled}
            control={
              <Switch
                size="small"
                checked={boolValues[sid] ?? false}
                disabled={subDisabled}
                onChange={e => setBool(sid, e.target.checked)}
              />
            }
            label={<p style={{ margin: 0, fontSize: "0.8125rem" }}>{sf.label}</p>}
          />
        ) : (
          <AppTextField
            id={sid}
            label={sf.label}
            value={strValues[sid] ?? ""}
            onChange={v => setStr(sid, v)}
            placeholder={sf.placeholder}
            required={sf.required}
            disabled={subDisabled}
            readOnly={readOnly}
            error={err}
          />
        )}
      </div>
    );
  };

  if (hideFooter || formId) {
    const stepSections = (sections ?? []).filter(s => s.step === (visibleStep ?? -1));
    const useSections = stepSections.length > 0;

    if (useSections) {
      const claimedKeys = new Set(stepSections.flatMap(s => s.fieldKeys));
      return (
        <form id={formId} noValidate onSubmit={handleSubmit}>
          <div className="wiz-form-body">
            {customStepRenderer && customStepRenderer(allValues, handleExternalChange)}
            {stepSections.map(sec => {
              const SectionIcon = sec.icon;
              const sectionFields = sec.fieldKeys
                .map(key => visibleFields.find(f => f.key === key))
                .filter((f): f is FormField => f !== undefined);
              if (sectionFields.length === 0 && !sec.extraContent) return null;
              // Split fields: "mode" (first selector) renders first, extra content after it, rest after that
              const modeIdx = sectionFields.findIndex(f => f.key === "mode");
              const beforeExtra = modeIdx >= 0 ? sectionFields.slice(0, modeIdx + 1) : sectionFields;
              const afterExtra  = modeIdx >= 0 ? sectionFields.slice(modeIdx + 1) : [];
              return (
                <div key={sec.id} className="wiz-section">
                  <div className="wiz-section__header">
                    <span className="wiz-section__icon" aria-hidden="true">
                      <SectionIcon size={14} strokeWidth={2} />
                    </span>
                    <div>
                      <div className="wiz-section__title">{sec.title}</div>
                      {sec.description && <div className="wiz-section__desc">{sec.description}</div>}
                    </div>
                  </div>
                  <div className="wiz-section__body">
                    {beforeExtra.length > 0 && (
                      <div className="entry-form__grid">
                        {beforeExtra.map(f => renderField(f, fields.indexOf(f)))}
                      </div>
                    )}
                    {sec.extraContent?.(allValues, handleExternalChange)}
                    {afterExtra.length > 0 && (
                      <div className="entry-form__grid" style={{ marginTop: "1rem" }}>
                        {afterExtra.map(f => renderField(f, fields.indexOf(f)))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
            {(() => {
              const unclaimed = visibleFields.filter(f => f.key && !claimedKeys.has(f.key));
              return unclaimed.length > 0 ? (
                <div className="entry-form__grid">
                  {unclaimed.map(f => renderField(f, fields.indexOf(f)))}
                </div>
              ) : null;
            })()}
          </div>
        </form>
      );
    }

    return (
      <form id={formId} noValidate onSubmit={handleSubmit}>
        {customStepRenderer && (
          <div className="wiz-form-body">{customStepRenderer(allValues, handleExternalChange)}</div>
        )}
        <div className="entry-form__grid">
          {visibleFields.map((f, i) => renderField(f, i))}
        </div>
      </form>
    );
  }

  const isMultiStep = visibleStep !== undefined;
  const showBack = isMultiStep && !isFirstStep;
  const showNext = isMultiStep && !isLastStep;
  const showSubmit = !isMultiStep || isLastStep;

  return (
    <form noValidate onSubmit={handleSubmit}>
      <div className="entry-form__grid">
        {visibleFields.map((f, i) => renderField(f, i))}
      </div>
      <div className="entry-form__footer">
        <SecondaryButton type="button" onClick={onClose}>
          Cancel
        </SecondaryButton>
        {showBack && (
          <SecondaryButton type="button" onClick={onBack}>
            Back
          </SecondaryButton>
        )}
        {!readOnly && onSaveDraft && (
          <SecondaryButton type="button" onClick={handleSaveDraft}>
            Save Draft
          </SecondaryButton>
        )}
        {showNext && (
          <PrimaryButton type="submit" disabled={isLoading || (readOnly && !onReadOnlyContinue)}>
            Next
          </PrimaryButton>
        )}
        {showSubmit && (
          <PrimaryButton type="submit" disabled={isLoading || (readOnly && !onReadOnlyContinue)}>
            {submitLabel ?? "Submit"}
          </PrimaryButton>
        )}
      </div>
    </form>
  );
}
