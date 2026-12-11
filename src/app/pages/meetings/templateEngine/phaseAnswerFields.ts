import type { FormField, EntryFormValue } from "../../../components/forms/EntryForm";
import {
  isStagedFileReference,
  MAX_STAGED_TEMPLATE_FILES,
  toCanonicalStagedFileReference,
  type StagedFileReference,
} from "../../../services/meetings/stagedFileService";
import {
  collectStepFields,
  type TemplateBuilderField,
  type TemplateBuilderStep,
} from "./templateSchema";
import { validateCustomFieldValue } from "./templateDependencies";

export type PhaseLinkedOption = string | { value: string; label: string };

export interface PhaseLinkedReadbackLabels {
  governanceBodies?: Record<string, string>;
  bmsUsers?: Record<string, string>;
  approvedAgendas?: Record<string, string>;
}

export interface PhaseLinkedOptions {
  governanceBodies?: PhaseLinkedOption[];
  bmsUsers?: PhaseLinkedOption[];
  approvedAgendas?: PhaseLinkedOption[];
  readbackLabels?: PhaseLinkedReadbackLabels;
}

export interface ResolvePhaseEditorOptions {
  allSteps?: readonly TemplateBuilderStep[];
  baseAnswers?: Readonly<Record<string, unknown>>;
  linkedOptions?: PhaseLinkedOptions;
  /** Default true on resolvePhaseEditorFields: supports both MT-41 and non-MT-41 during/post-meeting steps with fields. */
  allowNonCustomLifecycleSteps?: boolean;
}

export interface PhaseSqlSupportAssessment {
  supportedInSqlV1: boolean;
  reasons: string[];
}

export function isCustomLifecycleStep(step: TemplateBuilderStep) {
  return (
    step.catalogId === "MT-41" &&
    step.handler === "custom_sections_step" &&
    step.componentId === "standard_sections" &&
    step.capabilityStatus === "supported" &&
    (step.phase === "during_meeting" || step.phase === "post_meeting")
  );
}

/**
 * Returns true for any during_meeting / post_meeting step whose capabilityStatus
 * is implemented (not backend_required) and defines editable template fields.
 */
export function isEditableLifecyclePhaseStep(step: TemplateBuilderStep): boolean {
  return (
    (step.phase === "during_meeting" || step.phase === "post_meeting") &&
    step.capabilityStatus !== "backend_required" &&
    collectStepFields(step).length > 0
  );
}

export function assessPhaseStepSqlSupport(
  step: TemplateBuilderStep,
  allSteps?: readonly TemplateBuilderStep[],
): PhaseSqlSupportAssessment {
  const reasons: string[] = [];
  if (!isCustomLifecycleStep(step)) {
    reasons.push("non_mt41_step");
  }
  const fields = collectStepFields(step);
  const localKeys = new Set(fields.map((f) => f.key));
  for (const field of fields) {
    if (field.uiType === "file" && !reasons.includes("file_field")) {
      reasons.push("file_field");
    }
    if (
      field.optionsSource &&
      field.optionsSource !== "static" &&
      !reasons.includes("linked_options")
    ) {
      reasons.push("linked_options");
    }
    if (field.validation?.pattern && !reasons.includes("regex_pattern")) {
      reasons.push("regex_pattern");
    }
    if (field.condition) {
      if (!localKeys.has(field.condition.fieldKey)) {
        if (allSteps?.some((s) => collectStepFields(s).some((af) => af.key === field.condition!.fieldKey))) {
          if (!reasons.includes("cross_step_condition")) reasons.push("cross_step_condition");
        } else if (!reasons.includes("unknown_condition_parent")) {
          reasons.push("unknown_condition_parent");
        }
      }
      if (
        field.condition.operator === "equals" &&
        Array.isArray(field.condition.value) &&
        !reasons.includes("equals_array_condition")
      ) {
        reasons.push("equals_array_condition");
      }
    }
  }
  return {
    supportedInSqlV1: reasons.length === 0,
    reasons,
  };
}

export function buildPhaseLinkedOptions(sources: {
  governanceBodies?: Array<{
    id?: string;
    body_id?: string;
    body_name?: string;
    status?: string;
  }>;
  bmsUsers?: Array<{
    id: string;
    name?: string;
    designation?: string;
    circle?: string;
    status?: string;
  }>;
  allAgendas?: Array<{
    id: string;
    agenda_id?: string;
    agenda_title?: string;
    approval_status?: string;
  }>;
}): PhaseLinkedOptions {
  const govReadback: Record<string, string> = {};
  for (const b of sources.governanceBodies ?? []) {
    const label = String(b.body_name ?? b.body_id ?? b.id ?? "").trim();
    if (!label) continue;
    for (const k of [b.id, b.body_id, b.body_name]) {
      if (typeof k === "string" && k.trim()) govReadback[k.trim()] = label;
    }
  }

  const userReadback: Record<string, string> = {};
  for (const u of sources.bmsUsers ?? []) {
    const label = [u.name, u.designation, u.circle].filter(Boolean).join(" — ") || u.id;
    if (typeof u.id === "string" && u.id.trim()) userReadback[u.id.trim()] = label;
  }

  const agendaReadback: Record<string, string> = {};
  for (const a of sources.allAgendas ?? []) {
    const code = String(a.agenda_id ?? a.id ?? "").trim();
    const label = code ? `${code} — ${a.agenda_title ?? "Untitled"}` : String(a.agenda_title ?? "Untitled");
    for (const k of [a.id, a.agenda_id, label]) {
      if (typeof k === "string" && k.trim()) agendaReadback[k.trim()] = label;
    }
  }

  const governanceBodies = (sources.governanceBodies ?? [])
    .filter((b) => !b.status || b.status === "Active")
    .map((b) => {
      const value = String(b.id ?? b.body_id ?? b.body_name ?? "").trim();
      const label = String(b.body_name ?? b.body_id ?? value).trim();
      return value ? { value, label: label || value } : null;
    })
    .filter((item): item is { value: string; label: string } => Boolean(item));

  const bmsUsers = (sources.bmsUsers ?? [])
    .filter((u) => !u.status || u.status === "Active")
    .map((u) => ({
      value: u.id,
      label: [u.name, u.designation, u.circle].filter(Boolean).join(" — ") || u.id,
    }));

  const approvedAgendas = (sources.allAgendas ?? [])
    .filter((a) => a.approval_status === "Approved")
    .map((a) => {
      const val = `${a.agenda_id ?? a.id} — ${a.agenda_title ?? "Untitled"}`;
      return { value: val, label: val };
    });

  return {
    governanceBodies,
    bmsUsers,
    approvedAgendas,
    readbackLabels: {
      governanceBodies: govReadback,
      bmsUsers: userReadback,
      approvedAgendas: agendaReadback,
    },
  };
}

function resolveFieldOptions(
  field: TemplateBuilderField,
  linkedOptions?: PhaseLinkedOptions,
): FormField["options"] {
  if (field.optionsSource === "governance_bodies") {
    return linkedOptions?.governanceBodies ?? field.options ?? [];
  }
  if (field.optionsSource === "bms_users") {
    return linkedOptions?.bmsUsers ?? field.options ?? [];
  }
  if (field.optionsSource === "approved_agendas") {
    return linkedOptions?.approvedAgendas ?? field.options ?? [];
  }
  return field.options;
}

function hasAcyclicDependenciesInScope(
  fields: TemplateBuilderField[],
  allSteps?: readonly TemplateBuilderStep[],
): boolean {
  const localByKey = new Map(fields.map((f) => [f.key, f]));
  if (localByKey.size !== fields.length) return false;
  const universe = new Map<string, TemplateBuilderField>();
  for (const s of allSteps ?? []) {
    for (const f of collectStepFields(s)) {
      universe.set(f.key, f);
    }
  }
  for (const f of fields) {
    universe.set(f.key, f);
  }
  return fields.every((f) => {
    const seen = new Set([f.key]);
    let dependency = f.condition?.fieldKey;
    while (dependency) {
      const target = universe.get(dependency);
      if (!target || seen.has(dependency)) return false;
      seen.add(dependency);
      dependency = target.condition?.fieldKey;
    }
    return true;
  });
}

type FieldValue = string | number | boolean | string[] | StagedFileReference[];

function typedFieldValue(
  field: TemplateBuilderField,
  raw: EntryFormValue | unknown | undefined,
  options?: { allowRawFiles?: boolean },
): FieldValue | undefined {
  if (raw === undefined) return undefined;
  if (field.uiType === "file") {
    if (!Array.isArray(raw)) throw new Error(field.label + " must be a list of staged files.");
    const refs: StagedFileReference[] = [];
    for (const item of raw) {
      if (isStagedFileReference(item)) {
        refs.push(toCanonicalStagedFileReference(item));
      } else if (options?.allowRawFiles && typeof File !== "undefined" && item instanceof File) {
        continue;
      } else {
        throw new Error(
          field.label + " contains an unverified file. Stage attachments before saving.",
        );
      }
    }
    if (refs.length > MAX_STAGED_TEMPLATE_FILES) {
      throw new Error(`${field.label} supports at most ${MAX_STAGED_TEMPLATE_FILES} attachments.`);
    }
    return refs;
  }
  if (field.uiType === "number") {
    if (raw === "" || (typeof raw === "string" && !raw.trim())) return undefined;
    if (typeof raw !== "number" && typeof raw !== "string") {
      throw new Error(field.label + " must be a valid number.");
    }
    const num = Number(raw);
    if (!Number.isFinite(num)) throw new Error(field.label + " must be a valid number.");
    return num;
  }
  if (field.uiType === "checkbox" || field.uiType === "toggle") {
    if (typeof raw !== "boolean") throw new Error(field.label + " must be a boolean.");
    return raw;
  }
  if (field.uiType === "multiselect") {
    if (!Array.isArray(raw) || !raw.every((x) => typeof x === "string")) {
      throw new Error(field.label + " has invalid options.");
    }
    return raw as string[];
  }
  if (typeof raw !== "string") throw new Error(field.label + " must be text.");
  return raw;
}

/**
 * Mirror the SQL condition contract using canonical typed values, not
 * the shared form's display strings. Hidden ancestors contribute no values.
 */
function projectVisibleFields(
  fields: TemplateBuilderField[],
  input: Readonly<Record<string, EntryFormValue>>,
  context?: {
    allSteps?: readonly TemplateBuilderStep[];
    baseAnswers?: Readonly<Record<string, unknown>>;
    allowRawFiles?: boolean;
  },
) {
  const localByKey = new Map(fields.map((f) => [f.key, f]));
  const universeByKey = new Map<string, TemplateBuilderField>();
  for (const s of context?.allSteps ?? []) {
    for (const f of collectStepFields(s)) {
      universeByKey.set(f.key, f);
    }
  }
  for (const f of fields) {
    universeByKey.set(f.key, f);
  }

  const visible = new Map<string, boolean>();
  const resolvedUniverseValues: Record<string, FieldValue> = Object.create(null);
  const localValues: Record<string, FieldValue> = Object.create(null);
  const errors = new Map<string, Error>();

  function active(field: TemplateBuilderField): boolean {
    if (visible.has(field.key)) return visible.get(field.key)!;
    const isLocal = localByKey.has(field.key);
    const condition = field.condition;
    let show = true;
    if (condition) {
      const dep = universeByKey.get(condition.fieldKey);
      if (!dep || !active(dep)) {
        visible.set(field.key, false);
        return false;
      }
      const other = resolvedUniverseValues[dep.key];
      switch (condition.operator) {
        case "equals": {
          if (typeof condition.value === "boolean" && typeof other === "string") {
            const norm = other.trim().toLowerCase();
            if (norm === "true" || norm === "yes") show = condition.value === true;
            else if (norm === "false" || norm === "no") show = condition.value === false;
            else show = false;
          } else if (
            dep.uiType === "number" &&
            other !== undefined &&
            !Array.isArray(condition.value) &&
            typeof condition.value !== "boolean"
          ) {
            const rawOther = String(other).trim();
            const rawCond = String(condition.value ?? "").trim();
            const nOther = Number(rawOther);
            const nCond = Number(rawCond);
            show =
              rawOther !== "" &&
              rawCond !== "" &&
              Number.isFinite(nOther) &&
              Number.isFinite(nCond) &&
              nOther === nCond;
          } else {
            show = other !== undefined && other === condition.value;
          }
          break;
        }
        case "in":
          show =
            Array.isArray(condition.value) &&
            (Array.isArray(other)
              ? other.some(
                  (x) =>
                    typeof x === "string" && (condition.value as string[]).includes(x),
                )
              : (condition.value as string[]).includes(String(other ?? "")));
          break;
        case "truthy":
          show = Array.isArray(other)
            ? other.length > 0
            : typeof other === "number"
              ? Number.isFinite(other) && other !== 0
              : typeof other === "string"
                ? !!other.trim() && other.trim().toLowerCase() !== "false" && other.trim().toLowerCase() !== "no"
                : Boolean(other);
          break;
      }
    }
    visible.set(field.key, show);
    if (show) {
      try {
        const hasLocalInput = Object.prototype.hasOwnProperty.call(input, field.key);
        const rawSource = isLocal && hasLocalInput
          ? input[field.key]
          : !isLocal && context?.baseAnswers && Object.prototype.hasOwnProperty.call(context.baseAnswers, field.key)
            ? context.baseAnswers[field.key]
            : undefined;
        const value = typedFieldValue(field, rawSource, {
          allowRawFiles: context?.allowRawFiles,
        });
        if (value !== undefined) {
          resolvedUniverseValues[field.key] = value;
          if (isLocal) localValues[field.key] = value;
        }
      } catch (error) {
        if (isLocal) {
          errors.set(field.key, error instanceof Error ? error : new Error("Invalid field value."));
        }
      }
    }
    return show;
  }

  for (const field of universeByKey.values()) {
    active(field);
  }
  fields.forEach(active);
  return { visible, values: localValues, errors };
}

/**
 * Certified static widgets only (backward-compatible standalone helper).
 * Linked fields, files, regex and conditions outside this step return null here;
 * use resolvePhaseEditorFields for full context-aware Phase V2 rendering.
 */
export function phaseEditorFields(step: TemplateBuilderStep): FormField[] | null {
  if (!isCustomLifecycleStep(step)) return null;
  const fields = collectStepFields(step);
  if (!fields.length || !hasAcyclicDependenciesInScope(fields)) return null;
  for (const f of fields) {
    if (
      f.uiType === "file" ||
      (f.optionsSource && f.optionsSource !== "static") ||
      f.validation?.pattern
    ) {
      return null;
    }
    if (f.condition?.operator === "equals" && Array.isArray(f.condition.value)) return null;
  }
  return fields.map((f) => ({
    key: f.key,
    label: f.label,
    type: f.uiType,
    options: f.options,
    span: f.width === "full",
    required: f.required,
    placeholder: f.placeholder,
    helper: f.helper,
    rows: f.rows,
    variant: f.variant,
    min: f.validation?.min,
    max: f.validation?.max,
    integer: f.validation?.integer,
    minLength: f.validation?.minLength,
    maxLength: f.validation?.maxLength,
    pattern: f.validation?.pattern,
    visibleWhen: f.condition
      ? (values) => projectVisibleFields(fields, values).visible.get(f.key) === true
      : undefined,
  }));
}

/**
 * Full dynamic phase editor field mapper supporting all 15 widget types (including file staging),
 * linked option sources (governance_bodies, bms_users, approved_agendas), regex patterns,
 * cross-step conditional visibility against planning/prior answers, and non-MT-41 phase steps.
 */
export function resolvePhaseEditorFields(
  step: TemplateBuilderStep,
  options: ResolvePhaseEditorOptions = {},
): FormField[] | null {
  const allowedStep =
    options.allowNonCustomLifecycleSteps === false
      ? isCustomLifecycleStep(step)
      : isEditableLifecyclePhaseStep(step);
  if (!allowedStep) return null;
  const fields = collectStepFields(step);
  if (!fields.length || !hasAcyclicDependenciesInScope(fields, options.allSteps)) return null;
  for (const f of fields) {
    if (f.condition?.operator === "equals" && Array.isArray(f.condition.value)) return null;
  }
  return fields.map((f) => {
    const isFileWidget = f.uiType === "file";
    return {
      key: f.key,
      label: f.label,
      type: f.uiType,
      options: resolveFieldOptions(f, options.linkedOptions),
      span: f.width === "full",
      required: f.required,
      maxFiles: isFileWidget ? MAX_STAGED_TEMPLATE_FILES : undefined,
      placeholder: f.placeholder,
      helper: isFileWidget
        ? f.helper || "PDF, JPG, PNG, DOC, DOCX, XLS, XLSX up to 2 MB each (max 5 files)."
        : f.helper,
      rows: f.rows,
      variant: f.variant,
      min: f.validation?.min,
      max: f.validation?.max,
      integer: f.validation?.integer,
      minLength: f.validation?.minLength,
      maxLength: f.validation?.maxLength,
      pattern: f.validation?.pattern,
      visibleWhen: f.condition
        ? (values) =>
            projectVisibleFields(fields, values, {
              allSteps: options.allSteps,
              baseAnswers: options.baseAnswers,
              allowRawFiles: true,
            }).visible.get(f.key) === true
        : undefined,
    };
  });
}

export function normalizePhaseAnswers(
  step: TemplateBuilderStep,
  input: Record<string, EntryFormValue>,
) {
  if (!phaseEditorFields(step)) {
    throw new Error("This step requires additional field integration.");
  }
  const fields = collectStepFields(step);
  const { visible, values, errors } = projectVisibleFields(fields, input);
  for (const f of fields) {
    if (!visible.get(f.key)) continue;
    const invalid = errors.get(f.key);
    if (invalid) throw invalid;
    if (f.required && (f.uiType === "checkbox" || f.uiType === "toggle") && values[f.key] === undefined) {
      throw new Error(f.label + " is required.");
    }
    const error = validateCustomFieldValue({ ...f, condition: undefined }, values);
    if (error) throw new Error(error);
  }
  return values;
}

export function normalizePhaseAnswersWithContext(
  step: TemplateBuilderStep,
  input: Record<string, EntryFormValue>,
  options: ResolvePhaseEditorOptions = {},
) {
  if (!resolvePhaseEditorFields(step, options)) {
    throw new Error("This step requires additional field integration.");
  }
  const fields = collectStepFields(step);
  const { visible, values, errors } = projectVisibleFields(fields, input, {
    allSteps: options.allSteps,
    baseAnswers: options.baseAnswers,
    allowRawFiles: false,
  });
  for (const f of fields) {
    if (!visible.get(f.key)) continue;
    const invalid = errors.get(f.key);
    if (invalid) throw invalid;
    if (f.required && (f.uiType === "checkbox" || f.uiType === "toggle") && values[f.key] === undefined) {
      throw new Error(f.label + " is required.");
    }
    const error = validateCustomFieldValue({ ...f, condition: undefined }, values);
    if (error) throw new Error(error);

    if (
      f.optionsSource &&
      f.optionsSource !== "static" &&
      values[f.key] !== undefined &&
      values[f.key] !== ""
    ) {
      const opts = resolveFieldOptions(f, options.linkedOptions) ?? [];
      if (opts.length > 0) {
        const allowed = new Set(opts.map((o) => (typeof o === "string" ? o : o.value)));
        const selected = values[f.key];
        if (Array.isArray(selected)) {
          if (selected.some((item) => typeof item !== "string" || !allowed.has(item))) {
            throw new Error(`${f.label} references an unavailable or inactive option.`);
          }
        } else if (typeof selected === "string" && !allowed.has(selected)) {
          throw new Error(`${f.label} references an unavailable or inactive option.`);
        }
      }
    }
  }
  return values;
}
