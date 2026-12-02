import type {
  MeetingFieldType,
  MeetingTemplateDefinition,
  MeetingTemplateField,
  MeetingTemplateStep,
} from "../../../services/saas/meetingTemplateControl";

export type StepPhaseId =
  | "planning"
  | "invitations"
  | "during_meeting"
  | "post_meeting";

export type StepCapabilityStatus =
  | "supported"
  | "partial"
  | "backend_required";

export type StepKind = "input" | "action" | "waiting";

export type CanonicalStepBinding =
  | "meeting_details"
  | "participants"
  | "agendas_documents"
  | "mode_quorum"
  | "review_schedule";

export type StepComponentId =
  | "standard_sections"
  | "participant_selector"
  | "agenda_document_selector"
  | "mode_quorum_panel"
  | "review_schedule";

export type TemplateFieldWidget =
  | "text"
  | "textarea"
  | "number"
  | "date"
  | "time"
  | "datetime"
  | "email"
  | "phone"
  | "select"
  | "multiselect"
  | "searchable-select"
  | "radio"
  | "checkbox"
  | "toggle"
  | "file";

export type TemplateOptionsSource =
  | "static"
  | "governance_bodies"
  | "bms_users"
  | "approved_agendas";

export interface TemplateFieldCondition {
  fieldKey: string;
  operator: "equals" | "in" | "truthy";
  value?: string | number | string[] | boolean;
}

export interface TemplateFieldValidation {
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
  integer?: boolean;
  pattern?: string;
}

export interface TemplateBuilderField {
  id: string;
  key: string;
  label: string;
  uiType: TemplateFieldWidget;
  sqlType: MeetingFieldType;
  width: "full" | "half";
  required: boolean;
  defaultValue?: string | number | string[] | boolean;
  placeholder?: string;
  helper?: string;
  options?: string[];
  optionsSource?: TemplateOptionsSource;
  variant?: "segmented";
  rows?: number;
  condition?: TemplateFieldCondition;
  validation?: TemplateFieldValidation;
  locked?: boolean;
  initialValueKey?: string;
}

export interface TemplateBuilderSection {
  id: string;
  title: string;
  description?: string;
  iconKey?: string;
  fields: TemplateBuilderField[];
}

export interface TemplateBuilderStep {
  id: string;
  catalogId: string;
  phase: StepPhaseId;
  title: string;
  shortTitle: string;
  description: string;
  iconKey: string;
  handler?: string;
  stepKind: StepKind;
  componentId: StepComponentId;
  canonicalBinding?: CanonicalStepBinding;
  capabilityStatus: StepCapabilityStatus;
  unavailableReason?: string;
  prerequisites?: string[];
  completionCondition?: string;
  allowedRoles?: string[];
  sections: TemplateBuilderSection[];
}

export interface TemplateBuilderDefinition {
  steps: TemplateBuilderStep[];
}

export interface TemplateCatalogOption {
  catalogId: string;
  phase: StepPhaseId;
  title: string;
  shortTitle: string;
  description: string;
  iconKey: string;
  handler: string;
  stepKind: StepKind;
  componentId: StepComponentId;
  canonicalBinding?: CanonicalStepBinding;
  allowMultiple: boolean;
  capabilityStatus: StepCapabilityStatus;
  unavailableReason?: string;
  prerequisites: string[];
  completionCondition: string;
  allowedRoles: string[];
  sections: Array<
    Omit<TemplateBuilderSection, "id" | "fields"> & {
      idPrefix: string;
      fields: Array<Omit<TemplateBuilderField, "id">>;
    }
  >;
}

export const PHASE_LABELS: Record<StepPhaseId, string> = {
  planning: "Planning",
  invitations: "Pre-meeting",
  during_meeting: "During meeting",
  post_meeting: "Post-meeting",
};

export const STEP_PHASES: StepPhaseId[] = [
  "planning",
  "invitations",
  "during_meeting",
  "post_meeting",
];

const SAFE_SQL_ID_RE = /^[a-z][a-z0-9_-]{1,63}$/;
const ALLOWED_PHASES = new Set<string>(STEP_PHASES);
const ALLOWED_STEP_KINDS = new Set<string>(["input", "action", "waiting"]);
const ALLOWED_COMPONENT_IDS = new Set<string>([
  "standard_sections",
  "participant_selector",
  "agenda_document_selector",
  "mode_quorum_panel",
  "review_schedule",
]);
const ALLOWED_CAPABILITIES = new Set<string>(["supported", "partial", "backend_required"]);
const ALLOWED_WIDGETS = new Set<string>([
  "text",
  "textarea",
  "number",
  "date",
  "time",
  "datetime",
  "email",
  "phone",
  "select",
  "multiselect",
  "searchable-select",
  "radio",
  "checkbox",
  "toggle",
  "file",
]);
const ALLOWED_OPTIONS_SOURCES = new Set<string>([
  "static",
  "governance_bodies",
  "bms_users",
  "approved_agendas",
]);
const ALLOWED_CONDITION_OPS = new Set<string>(["equals", "in", "truthy"]);
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

let uidCounter = 1;

export function sanitizeSqlId(raw: string, prefix = "item"): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^[^a-z]+/, "")
    .slice(0, 48);
  return cleaned.length >= 2 ? cleaned : `${prefix}_${(uidCounter++).toString(36)}`;
}

export function createUniqueId(prefix: string, existing: ReadonlySet<string>): string {
  let candidate = "";
  let attempts = 0;
  do {
    const suffix =
      typeof globalThis.crypto?.randomUUID === "function"
        ? globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 8)
        : `${Date.now().toString(36)}${(uidCounter++).toString(36)}`;
    candidate = sanitizeSqlId(`${prefix}_${suffix}`, prefix).slice(0, 60);
    attempts += 1;
  } while (existing.has(candidate) && attempts < 20);
  while (existing.has(candidate)) {
    candidate = sanitizeSqlId(`${prefix}_${uidCounter++}`, prefix).slice(0, 60);
  }
  return candidate;
}

export function mapWidgetToSqlType(uiType: TemplateFieldWidget): MeetingFieldType {
  switch (uiType) {
    case "textarea":
      return "textarea";
    case "number":
      return "number";
    case "date":
      return "date";
    case "datetime":
      return "datetime";
    case "select":
    case "searchable-select":
    case "radio":
      return "select";
    case "multiselect":
      return "multiselect";
    case "checkbox":
    case "toggle":
      return "checkbox";
    case "file":
      return "file";
    case "time":
    case "email":
    case "phone":
    case "text":
    default:
      return "text";
  }
}

export function mapSqlTypeToWidget(sqlType: MeetingFieldType): TemplateFieldWidget {
  switch (sqlType) {
    case "textarea":
      return "textarea";
    case "number":
    case "duration":
      return "number";
    case "date":
      return "date";
    case "datetime":
      return "datetime";
    case "select":
      return "select";
    case "multiselect":
      return "multiselect";
    case "checkbox":
      return "checkbox";
    case "file":
      return "file";
    default:
      return "text";
  }
}

export function collectStepFields(step: TemplateBuilderStep): TemplateBuilderField[] {
  return step.sections.flatMap((section) => section.fields);
}

export function reorderArrayItem<T>(
  items: readonly T[],
  fromIndex: number,
  toIndex: number,
): T[] {
  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= items.length ||
    toIndex >= items.length ||
    fromIndex === toIndex
  ) {
    return items.slice();
  }
  const copy = items.slice();
  const [moved] = copy.splice(fromIndex, 1);
  copy.splice(toIndex, 0, moved);
  return copy;
}

export function insertArrayItemAt<T>(
  items: readonly T[],
  item: T,
  index?: number,
): T[] {
  const copy = items.slice();
  if (index === undefined || !Number.isInteger(index) || index < 0 || index >= copy.length) {
    copy.push(item);
    return copy;
  }
  copy.splice(index, 0, item);
  return copy;
}

export function moveFieldBetweenSections(
  definition: TemplateBuilderDefinition,
  sourceStepId: string,
  sourceSectionId: string,
  fieldId: string,
  targetStepId: string,
  targetSectionId: string,
): TemplateBuilderDefinition {
  if (sourceStepId === targetStepId && sourceSectionId === targetSectionId) {
    return definition;
  }
  const sourceStep = definition.steps.find((s) => s.id === sourceStepId);
  const sourceSection = sourceStep?.sections.find((sec) => sec.id === sourceSectionId);
  const fieldToInsert = sourceSection?.fields.find((f) => f.id === fieldId) ?? null;
  if (!fieldToInsert) return definition;

  const withoutField = definition.steps.map((step) => {
    if (step.id !== sourceStepId) return step;
    return {
      ...step,
      sections: step.sections.map((section) => {
        if (section.id !== sourceSectionId) return section;
        return { ...section, fields: section.fields.filter((f) => f.id !== fieldId) };
      }),
    };
  });

  const existingIds = new Set(
    withoutField.flatMap((step) => collectStepFields(step).map((f) => f.id)),
  );
  const safeId = existingIds.has(fieldToInsert.id)
    ? createUniqueId(fieldToInsert.key || "field", existingIds)
    : fieldToInsert.id;

  return {
    steps: withoutField.map((step) => {
      if (step.id !== targetStepId) return step;
      return {
        ...step,
        sections: step.sections.map((section) => {
          if (section.id !== targetSectionId) return section;
          return {
            ...section,
            fields: [...section.fields, { ...fieldToInsert, id: safeId }],
          };
        }),
      };
    }),
  };
}

interface V3LayoutPayload {
  version: 3;
  steps: TemplateBuilderStep[];
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

/**
 * Strictly validates a V3 TemplateBuilderDefinition (used for both
 * approvals.v3_layout hydration and resumed template_snapshot_json).
 */
export function validateBuilderDefinition(
  raw: unknown,
  options: { allowEmpty?: boolean } = {},
): TemplateBuilderDefinition {
  if (!isPlainObject(raw) || !Array.isArray(raw.steps)) {
    throw new Error("Template layout validation failed: steps array is missing.");
  }
  if (!options.allowEmpty && raw.steps.length === 0) {
    throw new Error("Template layout validation failed: at least one step is required.");
  }
  if (raw.steps.length > 20) {
    throw new Error("Template layout validation failed: maximum 20 steps exceeded.");
  }

  const seenStepIds = new Set<string>();
  const seenFieldIds = new Set<string>();
  const seenFieldKeys = new Set<string>();
  const seenBindings = new Set<string>();

  const validatedSteps: TemplateBuilderStep[] = raw.steps.map((rawStep, stepIdx) => {
    if (!isPlainObject(rawStep)) {
      throw new Error(`Template layout validation failed: step ${stepIdx + 1} is invalid.`);
    }
    const id = typeof rawStep.id === "string" ? rawStep.id.trim() : "";
    if (!SAFE_SQL_ID_RE.test(id) || seenStepIds.has(id)) {
      throw new Error(`Template layout validation failed: invalid or duplicate step id "${id}".`);
    }
    seenStepIds.add(id);

    const title = typeof rawStep.title === "string" ? rawStep.title.trim() : "";
    if (title.length < 2 || title.length > 100) {
      throw new Error(`Template layout validation failed: step "${id}" title must be 2–100 characters.`);
    }

    const phase = typeof rawStep.phase === "string" ? rawStep.phase : "";
    if (!ALLOWED_PHASES.has(phase)) {
      throw new Error(`Template layout validation failed: step "${title}" has invalid phase "${phase}".`);
    }

    const stepKind = typeof rawStep.stepKind === "string" ? rawStep.stepKind : "";
    if (!ALLOWED_STEP_KINDS.has(stepKind)) {
      throw new Error(`Template layout validation failed: step "${title}" has invalid type "${stepKind}".`);
    }

    const componentId = typeof rawStep.componentId === "string" ? rawStep.componentId : "";
    if (!ALLOWED_COMPONENT_IDS.has(componentId)) {
      throw new Error(`Template layout validation failed: disallowed component "${componentId}".`);
    }

    const capabilityStatus = typeof rawStep.capabilityStatus === "string" ? rawStep.capabilityStatus : "";
    if (!ALLOWED_CAPABILITIES.has(capabilityStatus)) {
      throw new Error(`Template layout validation failed: invalid capability status "${capabilityStatus}".`);
    }

    if (rawStep.canonicalBinding !== undefined) {
      if (typeof rawStep.canonicalBinding !== "string" || seenBindings.has(rawStep.canonicalBinding)) {
        throw new Error(`Template layout validation failed: duplicate workflow binding "${String(rawStep.canonicalBinding)}".`);
      }
      seenBindings.add(rawStep.canonicalBinding);
    }

    if (!Array.isArray(rawStep.sections)) {
      throw new Error(`Template layout validation failed: step "${title}" must contain sections array.`);
    }

    let stepFieldCount = 0;
    const seenSectionIds = new Set<string>();
    const validatedSections: TemplateBuilderSection[] = rawStep.sections.map((rawSec, secIdx) => {
      if (!isPlainObject(rawSec)) {
        throw new Error(`Template layout validation failed: invalid section ${secIdx + 1} in "${title}".`);
      }
      const secId = typeof rawSec.id === "string" ? rawSec.id.trim() : "";
      if (!secId || FORBIDDEN_KEYS.has(secId) || seenSectionIds.has(secId)) {
        throw new Error(`Template layout validation failed: invalid or duplicate section id "${secId}".`);
      }
      seenSectionIds.add(secId);

      const secTitle = typeof rawSec.title === "string" ? rawSec.title.trim() : "";
      if (!secTitle) {
        throw new Error(`Template layout validation failed: section "${secId}" requires a title.`);
      }
      if (!Array.isArray(rawSec.fields)) {
        throw new Error(`Template layout validation failed: section "${secTitle}" fields must be an array.`);
      }

      const validatedFields: TemplateBuilderField[] = rawSec.fields.map((rawField, fIdx) => {
        if (!isPlainObject(rawField)) {
          throw new Error(`Template layout validation failed: invalid field ${fIdx + 1} in "${secTitle}".`);
        }
        stepFieldCount += 1;
        if (stepFieldCount > 30) {
          throw new Error(`Template layout validation failed: step "${title}" exceeds 30 fields.`);
        }

        const fId = typeof rawField.id === "string" ? rawField.id.trim() : "";
        if (!SAFE_SQL_ID_RE.test(fId) || seenFieldIds.has(fId)) {
          throw new Error(`Template layout validation failed: duplicate or invalid field id "${fId}".`);
        }
        seenFieldIds.add(fId);

        const fKey = typeof rawField.key === "string" ? rawField.key.trim() : "";
        if (!SAFE_SQL_ID_RE.test(fKey) || FORBIDDEN_KEYS.has(fKey) || seenFieldKeys.has(fKey)) {
          throw new Error(`Template layout validation failed: duplicate or invalid field key "${fKey}".`);
        }
        seenFieldKeys.add(fKey);

        const fLabel = typeof rawField.label === "string" ? rawField.label.trim() : "";
        if (fLabel.length < 2 || fLabel.length > 100) {
          throw new Error(`Template layout validation failed: field "${fKey}" label must be 2–100 characters.`);
        }

        const uiType = typeof rawField.uiType === "string" ? rawField.uiType : "";
        if (!ALLOWED_WIDGETS.has(uiType)) {
          throw new Error(`Template layout validation failed: unsupported widget "${uiType}".`);
        }

        const width = rawField.width === "full" || rawField.width === "half" ? rawField.width : null;
        if (!width) {
          throw new Error(`Template layout validation failed: field "${fLabel}" must specify width "full" or "half".`);
        }

        if (typeof rawField.required !== "boolean") {
          throw new Error(`Template layout validation failed: field "${fLabel}" required flag must be boolean.`);
        }

        const optionsSource =
          rawField.optionsSource === undefined ? undefined : String(rawField.optionsSource);
        if (optionsSource !== undefined && !ALLOWED_OPTIONS_SOURCES.has(optionsSource)) {
          throw new Error(`Template layout validation failed: invalid optionsSource "${optionsSource}".`);
        }

        let cleanOptions: string[] | undefined;
        if (rawField.options !== undefined) {
          if (!Array.isArray(rawField.options) || rawField.options.some((o) => typeof o !== "string")) {
            throw new Error(`Template layout validation failed: field "${fLabel}" options must be strings.`);
          }
          cleanOptions = rawField.options.map((o) => o.trim()).filter(Boolean);
          if (cleanOptions.length > 30) {
            throw new Error(`Template layout validation failed: field "${fLabel}" exceeds 30 options.`);
          }
        }

        const isChoice = ["select", "multiselect", "searchable-select", "radio"].includes(uiType);
        const isStatic = !optionsSource || optionsSource === "static";
        if (isChoice && isStatic && (!cleanOptions || cleanOptions.length === 0)) {
          throw new Error(`Template layout validation failed: static choice field "${fLabel}" requires options.`);
        }

        let validatedCondition: TemplateFieldCondition | undefined;
        if (rawField.condition !== undefined) {
          if (
            !isPlainObject(rawField.condition) ||
            typeof rawField.condition.fieldKey !== "string" ||
            !rawField.condition.fieldKey.trim() ||
            typeof rawField.condition.operator !== "string" ||
            !ALLOWED_CONDITION_OPS.has(rawField.condition.operator)
          ) {
            throw new Error(`Template layout validation failed: invalid condition on "${fLabel}".`);
          }
          let validatedCondVal: TemplateFieldCondition["value"];
          if (rawField.condition.value !== undefined) {
            const cv = rawField.condition.value;
            if (typeof cv === "number") {
              if (!Number.isFinite(cv)) {
                throw new Error(`Template layout validation failed: invalid condition value on "${fLabel}".`);
              }
              validatedCondVal = cv;
            } else if (typeof cv === "string" || typeof cv === "boolean") {
              validatedCondVal = cv;
            } else if (Array.isArray(cv) && cv.every((item) => typeof item === "string")) {
              validatedCondVal = cv;
            } else {
              throw new Error(`Template layout validation failed: invalid condition value type on "${fLabel}".`);
            }
          }
          validatedCondition = {
            fieldKey: rawField.condition.fieldKey.trim(),
            operator: rawField.condition.operator as TemplateFieldCondition["operator"],
            ...(validatedCondVal !== undefined ? { value: validatedCondVal } : {}),
          };
        }

        let validatedValidation: TemplateFieldValidation | undefined;
        if (rawField.validation !== undefined) {
          if (!isPlainObject(rawField.validation)) {
            throw new Error(`Template layout validation failed: invalid validation rules on "${fLabel}".`);
          }
          const valObj: TemplateFieldValidation = {};
          for (const numKey of ["minLength", "maxLength", "min", "max"] as const) {
            const v = rawField.validation[numKey];
            if (v !== undefined) {
              if (typeof v !== "number" || !Number.isFinite(v)) {
                throw new Error(`Template layout validation failed: invalid ${numKey} on "${fLabel}".`);
              }
              valObj[numKey] = v;
            }
          }
          if (
            valObj.minLength !== undefined &&
            valObj.maxLength !== undefined &&
            valObj.minLength > valObj.maxLength
          ) {
            throw new Error(`Template layout validation failed: minLength exceeds maxLength on "${fLabel}".`);
          }
          if (
            valObj.min !== undefined &&
            valObj.max !== undefined &&
            valObj.min > valObj.max
          ) {
            throw new Error(`Template layout validation failed: min exceeds max on "${fLabel}".`);
          }
          if (rawField.validation.pattern !== undefined) {
            if (typeof rawField.validation.pattern !== "string") {
              throw new Error(`Template layout validation failed: pattern must be a string on "${fLabel}".`);
            }
            try {
              // Validate regex syntax without compiling unbounded backtracking patterns on user data
              new RegExp(rawField.validation.pattern);
            } catch {
              throw new Error(`Template layout validation failed: invalid regex pattern on "${fLabel}".`);
            }
            valObj.pattern = rawField.validation.pattern;
          }
          validatedValidation = valObj;
        }

        return {
          ...(rawField as unknown as TemplateBuilderField),
          id: fId,
          key: fKey,
          label: fLabel,
          uiType: uiType as TemplateFieldWidget,
          sqlType: mapWidgetToSqlType(uiType as TemplateFieldWidget),
          width,
          required: rawField.required,
          options: cleanOptions,
          optionsSource: (optionsSource as TemplateOptionsSource | undefined) ?? "static",
          condition: validatedCondition,
          validation: validatedValidation,
        };
      });

      return {
        id: secId,
        title: secTitle,
        description: typeof rawSec.description === "string" ? rawSec.description : undefined,
        iconKey: typeof rawSec.iconKey === "string" ? rawSec.iconKey : undefined,
        fields: validatedFields,
      };
    });

    return {
      ...(rawStep as unknown as TemplateBuilderStep),
      id,
      catalogId: typeof rawStep.catalogId === "string" ? rawStep.catalogId : "CUSTOM",
      phase: phase as StepPhaseId,
      title,
      shortTitle:
        typeof rawStep.shortTitle === "string" && rawStep.shortTitle.trim()
          ? rawStep.shortTitle.trim()
          : title.slice(0, 22),
      description: typeof rawStep.description === "string" ? rawStep.description : "",
      iconKey: typeof rawStep.iconKey === "string" ? rawStep.iconKey : "layers",
      handler: typeof rawStep.handler === "string" ? rawStep.handler : undefined,
      stepKind: stepKind as StepKind,
      componentId: componentId as StepComponentId,
      capabilityStatus: capabilityStatus as StepCapabilityStatus,
      sections: validatedSections,
    };
  });

  return { steps: validatedSteps };
}

/**
 * Serialize V3 builder definition into a validated SQL MeetingTemplateDefinition
 * while preserving full V3 sections, widgets, conditions, and component bindings
 * inside approvals.v3_layout. Rejects limit violations explicitly with zero silent truncation.
 */
export function serializeToSqlDefinition(
  builder: TemplateBuilderDefinition,
  existingApprovals?: Record<string, unknown>,
): MeetingTemplateDefinition {
  if (!builder || !Array.isArray(builder.steps) || builder.steps.length === 0) {
    throw new Error("A meeting template needs 1–20 ordered steps.");
  }
  if (builder.steps.length > 20) {
    throw new Error(`Template has ${builder.steps.length} steps, exceeding the 20-step maximum.`);
  }

  const usedStepIds = new Set<string>();
  const usedFieldIds = new Set<string>();
  const usedFieldKeys = new Set<string>();

  const normalizedSteps: TemplateBuilderStep[] = builder.steps.map((step) => {
    const safeStepId =
      SAFE_SQL_ID_RE.test(step.id) && !usedStepIds.has(step.id)
        ? step.id
        : createUniqueId(step.catalogId || "step", usedStepIds);
    usedStepIds.add(safeStepId);

    const stepFieldsTotal = collectStepFields(step);
    if (stepFieldsTotal.length > 30) {
      throw new Error(
        `Step "${step.title}" has ${stepFieldsTotal.length} fields, exceeding the 30-field limit.`,
      );
    }

    const sections = step.sections.map((sec) => ({
      ...sec,
      fields: sec.fields.map((f) => {
        const cleanKey = f.key.trim();
        if (!SAFE_SQL_ID_RE.test(cleanKey) || FORBIDDEN_KEYS.has(cleanKey)) {
          throw new Error(`Field "${f.label}" has an invalid key "${f.key}".`);
        }
        if (usedFieldKeys.has(cleanKey)) {
          throw new Error(`Duplicate field key "${cleanKey}" across template steps.`);
        }
        usedFieldKeys.add(cleanKey);

        const safeFieldId =
          SAFE_SQL_ID_RE.test(f.id) && !usedFieldIds.has(f.id)
            ? f.id
            : createUniqueId(cleanKey || "field", usedFieldIds);
        usedFieldIds.add(safeFieldId);

        const isChoice = ["select", "multiselect", "searchable-select", "radio"].includes(f.uiType);
        const isStatic = !f.optionsSource || f.optionsSource === "static";
        let normalizedOptions: string[] | undefined = f.options;
        if (isChoice && isStatic) {
          const cleaned = (f.options ?? []).map((o) => String(o).trim()).filter(Boolean);
          if (cleaned.length === 0) {
            throw new Error(`Field "${f.label}" in "${step.title}" requires at least one choice option.`);
          }
          if (cleaned.length > 30) {
            throw new Error(
              `Field "${f.label}" has ${cleaned.length} options, exceeding the 30-option limit.`,
            );
          }
          normalizedOptions = cleaned;
        }

        return {
          ...f,
          id: safeFieldId,
          key: cleanKey,
          options: normalizedOptions,
          sqlType: mapWidgetToSqlType(f.uiType),
        };
      }),
    }));

    return {
      ...step,
      id: safeStepId,
      sections,
    };
  });

  const sqlSteps: MeetingTemplateStep[] = normalizedSteps.map((step) => {
    const stepFields: MeetingTemplateField[] = collectStepFields(step).map((field) => {
      const safeLabel = field.label.trim();
      if (safeLabel.length < 2 || safeLabel.length > 100) {
        throw new Error(`Field "${field.key}" label must be 2–100 characters.`);
      }
      const isStatic = !field.optionsSource || field.optionsSource === "static";
      const sqlType = mapWidgetToSqlType(field.uiType);
      const isDynamicChoice =
        !isStatic && (sqlType === "select" || sqlType === "multiselect");

      const out: MeetingTemplateField = {
        id: field.id,
        label: safeLabel,
        type: isDynamicChoice ? "text" : sqlType,
        required: Boolean(field.required),
      };
      if (!isDynamicChoice && (sqlType === "select" || sqlType === "multiselect")) {
        out.options = (field.options ?? []).map((o) => String(o).trim()).filter(Boolean);
      }
      return out;
    });

    const safeTitle = step.title.trim();
    if (safeTitle.length < 2 || safeTitle.length > 100) {
      throw new Error(`Step "${step.id}" title must be 2–100 characters.`);
    }

    return {
      id: step.id,
      title: safeTitle,
      fields: stepFields,
    };
  });

  const v3Layout: V3LayoutPayload = {
    version: 3,
    steps: normalizedSteps,
  };

  return {
    steps: sqlSteps,
    approvals: {
      ...(existingApprovals ?? {}),
      v3_layout: v3Layout,
    },
  };
}

/**
 * Hydrate an authoritative SQL MeetingTemplateDefinition back into V3 Builder state.
 * Strictly validates approvals.v3_layout when present and never falls back silently on corrupt V3 metadata.
 * Legacy SQL-only templates lacking approvals.v3_layout map cleanly.
 */
export function hydrateFromSqlDefinition(
  sqlDef: MeetingTemplateDefinition | null | undefined,
): TemplateBuilderDefinition {
  if (!sqlDef || !Array.isArray(sqlDef.steps)) {
    return { steps: [] };
  }
  const hasV3Prop =
    isPlainObject(sqlDef.approvals) &&
    Object.prototype.hasOwnProperty.call(sqlDef.approvals, "v3_layout") &&
    sqlDef.approvals.v3_layout !== undefined;

  if (hasV3Prop) {
    const rawV3 = sqlDef.approvals?.v3_layout;
    if (!isPlainObject(rawV3) || rawV3.version !== 3) {
      throw new Error("Template layout validation failed: unsupported v3_layout version.");
    }
    return validateBuilderDefinition(rawV3);
  }

  // Fallback ONLY for legacy/minimal SQL templates that lack v3_layout metadata
  const seenKeys = new Set<string>();
  const seenIds = new Set<string>();
  return {
    steps: sqlDef.steps.map((step, index) => {
      const sqlFields = Array.isArray(step.fields) ? step.fields : [];
      const firstType = sqlFields[0]?.type;
      const inferredComponent: StepComponentId =
        firstType === "participants"
          ? "participant_selector"
          : firstType === "agenda"
            ? "agenda_document_selector"
            : firstType === "quorum" || firstType === "meeting_room"
              ? "mode_quorum_panel"
              : "standard_sections";
      const canonicalBinding: CanonicalStepBinding | undefined =
        inferredComponent === "participant_selector"
          ? "participants"
          : inferredComponent === "agenda_document_selector"
            ? "agendas_documents"
            : inferredComponent === "mode_quorum_panel"
              ? "mode_quorum"
              : undefined;
      return {
        id: step.id || `step_${index + 1}`,
        catalogId: "LEGACY",
        phase: "planning",
        title: step.title,
        shortTitle: step.title.slice(0, 20),
        description: "Template step imported from saved configuration.",
        iconKey: "layers",
        handler: "legacy_sql_step",
        stepKind: "input",
        componentId: inferredComponent,
        canonicalBinding,
        capabilityStatus: "supported",
        sections: [
          {
            id: `${step.id || `step_${index + 1}`}_main`,
            title: step.title,
            iconKey: "layers",
            fields: sqlFields.map((f) => {
              const safeId =
                SAFE_SQL_ID_RE.test(f.id) && !seenIds.has(f.id)
                  ? f.id
                  : createUniqueId(f.id || "field", seenIds);
              seenIds.add(safeId);
              const safeKey =
                SAFE_SQL_ID_RE.test(f.id) && !seenKeys.has(f.id)
                  ? f.id
                  : createUniqueId(f.id || "field", seenKeys);
              seenKeys.add(safeKey);
              return {
                id: safeId,
                key: safeKey,
                label: f.label,
                uiType: mapSqlTypeToWidget(f.type),
                sqlType: f.type,
                width: f.type === "textarea" || f.type === "file" ? "full" : "half",
                required: Boolean(f.required),
                options: Array.isArray(f.options) ? f.options : undefined,
                optionsSource: "static",
              };
            }),
          },
        ],
      };
    }),
  };
}
