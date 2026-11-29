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
  value?: string | string[] | boolean;
}

export interface TemplateFieldValidation {
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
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
  defaultValue?: string | string[] | boolean;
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
  stepKind: StepKind;
  componentId: StepComponentId;
  canonicalBinding?: CanonicalStepBinding;
  allowMultiple: boolean;
  capabilityStatus: StepCapabilityStatus;
  unavailableReason?: string;
  prerequisites: string[];
  completionCondition: string;
  allowedRoles: string[];
  sections: Omit<TemplateBuilderSection, "id" | "fields"> & {
    idPrefix: string;
    fields: Omit<TemplateBuilderField, "id">[];
  } extends infer S
    ? Array<
        S & {
          title: string;
          description?: string;
          iconKey?: string;
        }
      >
    : never;
}

export const PHASE_LABELS: Record<StepPhaseId, string> = {
  planning: "Planning & configuration",
  invitations: "Invitations & preparation",
  during_meeting: "During meeting",
  post_meeting: "Post-meeting",
};

export const STEP_PHASES: StepPhaseId[] = [
  "planning",
  "invitations",
  "during_meeting",
  "post_meeting",
];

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
  let movedField: TemplateBuilderField | null = null;
  const withoutField = definition.steps.map((step) => {
    if (step.id !== sourceStepId) return step;
    return {
      ...step,
      sections: step.sections.map((section) => {
        if (section.id !== sourceSectionId) return section;
        const found = section.fields.find((f) => f.id === fieldId);
        if (!found) return section;
        movedField = found;
        return { ...section, fields: section.fields.filter((f) => f.id !== fieldId) };
      }),
    };
  });
  if (!movedField) return definition;
  const fieldToInsert = movedField;
  return {
    steps: withoutField.map((step) => {
      if (step.id !== targetStepId) return step;
      return {
        ...step,
        sections: step.sections.map((section) => {
          if (section.id !== targetSectionId) return section;
          const existingIds = new Set(collectStepFields(step).map((f) => f.id));
          const safeId = existingIds.has(fieldToInsert.id)
            ? createUniqueId(fieldToInsert.key || "field", existingIds)
            : fieldToInsert.id;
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

/**
 * Serialize V3 builder definition into a validated SQL MeetingTemplateDefinition
 * while preserving full V3 sections, widgets, conditions, and component bindings
 * inside approvals.v3_layout so strict JSONB filtering never loses layout info.
 */
export function serializeToSqlDefinition(
  builder: TemplateBuilderDefinition,
  existingApprovals?: Record<string, unknown>,
): MeetingTemplateDefinition {
  const usedStepIds = new Set<string>();
  const normalizedSteps: TemplateBuilderStep[] = builder.steps.map((step) => {
    const safeStepId =
      /^[a-z][a-z0-9_-]{1,63}$/.test(step.id) && !usedStepIds.has(step.id)
        ? step.id
        : createUniqueId(step.catalogId || "step", usedStepIds);
    usedStepIds.add(safeStepId);

    const usedFieldIds = new Set<string>();
    const sections = step.sections.map((sec) => ({
      ...sec,
      fields: sec.fields.map((f) => {
        const safeFieldId =
          /^[a-z][a-z0-9_-]{1,63}$/.test(f.id) && !usedFieldIds.has(f.id)
            ? f.id
            : createUniqueId(f.key || "field", usedFieldIds);
        usedFieldIds.add(safeFieldId);
        return {
          ...f,
          id: safeFieldId,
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
    const stepFields: MeetingTemplateField[] = collectStepFields(step)
      .slice(0, 30)
      .map((field) => {
        const sqlType = mapWidgetToSqlType(field.uiType);
        const safeLabel = field.label.trim().slice(0, 100);
        const out: MeetingTemplateField = {
          id: field.id,
          label: safeLabel,
          type: sqlType,
          required: Boolean(field.required),
        };
        if (sqlType === "select" || sqlType === "multiselect") {
          const cleanOpts = (field.options ?? [])
            .map((o) => String(o).trim())
            .filter(Boolean)
            .slice(0, 30);
          out.options = cleanOpts.length > 0 ? cleanOpts : ["Configured at runtime"];
        }
        return out;
      });

    // If a component-backed preset step has 0 standard fields (e.g. Participants or Review),
    // SQL allows 0 fields per step (validateMeetingTemplateDefinition accepts 0..30).
    return {
      id: step.id,
      title: step.title.trim().slice(0, 100),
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
 * Falls back cleanly for legacy/minimal SQL templates that lack v3_layout metadata.
 */
export function hydrateFromSqlDefinition(
  sqlDef: MeetingTemplateDefinition | null | undefined,
): TemplateBuilderDefinition {
  if (!sqlDef || !Array.isArray(sqlDef.steps)) {
    return { steps: [] };
  }
  const maybeV3 = sqlDef.approvals?.v3_layout as Partial<V3LayoutPayload> | undefined;
  if (maybeV3 && maybeV3.version === 3 && Array.isArray(maybeV3.steps)) {
    return {
      steps: maybeV3.steps.map((step) => ({
        ...step,
        sections: Array.isArray(step.sections)
          ? step.sections.map((sec) => ({
              ...sec,
              fields: Array.isArray(sec.fields) ? sec.fields.map((f) => ({ ...f })) : [],
            }))
          : [],
      })),
    };
  }

  // Fallback for legacy SQL templates without v3_layout metadata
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
        stepKind: "input",
        componentId: inferredComponent,
        canonicalBinding,
        capabilityStatus: "supported",
        sections: [
          {
            id: `${step.id || `step_${index + 1}`}_main`,
            title: step.title,
            iconKey: "layers",
            fields: sqlFields.map((f) => ({
              id: f.id,
              key: f.id,
              label: f.label,
              uiType: mapSqlTypeToWidget(f.type),
              sqlType: f.type,
              width: f.type === "textarea" || f.type === "file" ? "full" : "half",
              required: Boolean(f.required),
              options: Array.isArray(f.options) ? f.options : undefined,
              optionsSource: "static",
            })),
          },
        ],
      };
    }),
  };
}
