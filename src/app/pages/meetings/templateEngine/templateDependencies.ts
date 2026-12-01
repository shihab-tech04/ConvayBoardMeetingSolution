import {
  collectStepFields,
  type CanonicalStepBinding,
  type TemplateBuilderDefinition,
  type TemplateBuilderField,
  type TemplateBuilderStep,
  type TemplateFieldCondition,
} from "./templateSchema";
import { CATALOG_MEETING_MODES, CATALOG_MEETING_TYPES, CATALOG_TIME_ZONES } from "./meetingStepCatalog";

export interface ReviewStepMapping {
  detailsStep: number | null;
  leadershipStep: number | null;
  participantsStep: number | null;
  agendasStep: number | null;
  modeQuorumStep: number | null;
}

export function findStepIndexByBinding(
  definition: TemplateBuilderDefinition,
  binding: CanonicalStepBinding,
): number | null {
  const idx = definition.steps.findIndex((step) => step.canonicalBinding === binding);
  return idx >= 0 ? idx : null;
}

export function findStepIndexByFieldKey(
  definition: TemplateBuilderDefinition,
  fieldKey: string,
): number | null {
  const idx = definition.steps.findIndex((step) =>
    collectStepFields(step).some((f) => f.key === fieldKey),
  );
  return idx >= 0 ? idx : null;
}

export function resolveReviewStepMapping(
  definition: TemplateBuilderDefinition,
): ReviewStepMapping {
  const detailsIdx =
    findStepIndexByBinding(definition, "meeting_details") ??
    findStepIndexByFieldKey(definition, "meeting_title");
  const leadershipIdx =
    findStepIndexByFieldKey(definition, "chairperson") ?? detailsIdx;
  const participantsIdx = findStepIndexByBinding(definition, "participants");
  const agendasIdx = findStepIndexByBinding(definition, "agendas_documents");
  const modeQuorumIdx =
    findStepIndexByBinding(definition, "mode_quorum") ??
    findStepIndexByFieldKey(definition, "mode");
  return {
    detailsStep: detailsIdx,
    leadershipStep: leadershipIdx,
    participantsStep: participantsIdx,
    agendasStep: agendasIdx,
    modeQuorumStep: modeQuorumIdx,
  };
}

export function isFieldConditionMet(
  condition: TemplateFieldCondition | undefined,
  values: Record<string, unknown>,
): boolean {
  if (!condition) return true;
  const current = values[condition.fieldKey];
  if (condition.operator === "truthy") {
    if (Array.isArray(current)) return current.length > 0;
    if (typeof current === "string") return current.trim().length > 0 && current !== "false";
    return Boolean(current);
  }
  if (condition.operator === "in" && Array.isArray(condition.value)) {
    if (Array.isArray(current)) {
      return current.some((v) => condition.value !== undefined && Array.isArray(condition.value) && condition.value.includes(String(v)));
    }
    return condition.value.includes(String(current ?? ""));
  }
  return current === condition.value;
}

export function buildTemplateDefaultValues(
  definition: TemplateBuilderDefinition,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const step of definition.steps) {
    for (const field of collectStepFields(step)) {
      if (field.defaultValue !== undefined) {
        out[field.key] = field.defaultValue;
      }
    }
  }
  return out;
}

export function validateTemplatePublishReadiness(
  definition: TemplateBuilderDefinition,
): string[] {
  const errors: string[] = [];
  if (!definition.steps.length) {
    errors.push("Add at least one step before saving or publishing a template.");
    return errors;
  }
  if (definition.steps.length > 20) {
    errors.push("A meeting template can have at most 20 steps.");
  }
  const seenBindings = new Set<string>();
  const seenStepIds = new Set<string>();
  const globalFieldIds = new Set<string>();
  const globalFieldKeys = new Set<string>();

  for (const step of definition.steps) {
    if (!step.id.trim() || seenStepIds.has(step.id)) {
      errors.push(`Step "${step.title || step.id}" has a duplicate or invalid step ID.`);
    }
    seenStepIds.add(step.id);

    if (step.capabilityStatus === "backend_required") {
      errors.push(
        `Step "${step.title}" requires backend integration and cannot be published yet.`,
      );
    }
    if (step.title.trim().length < 2 || step.title.trim().length > 100) {
      errors.push(`Step "${step.title || step.id}" must have a title of 2–100 characters.`);
    }
    if (step.canonicalBinding) {
      if (seenBindings.has(step.canonicalBinding)) {
        errors.push(`Duplicate workflow binding detected for "${step.title}".`);
      }
      seenBindings.add(step.canonicalBinding);
    }
    const fields = collectStepFields(step);
    if (fields.length > 30) {
      errors.push(`Step "${step.title}" exceeds the maximum of 30 fields.`);
    }
    for (const field of fields) {
      if (field.label.trim().length < 2 || field.label.trim().length > 100) {
        errors.push(`Field "${field.label || field.key}" in "${step.title}" needs a 2–100 character label.`);
      }
      if (!field.id.trim() || globalFieldIds.has(field.id)) {
        errors.push(`Field "${field.label}" in "${step.title}" needs a globally unique field ID.`);
      }
      globalFieldIds.add(field.id);

      if (!field.key.trim() || globalFieldKeys.has(field.key)) {
        errors.push(`Field "${field.label}" in "${step.title}" duplicates key "${field.key}".`);
      }
      globalFieldKeys.add(field.key);

      if (
        (field.uiType === "select" ||
          field.uiType === "multiselect" ||
          field.uiType === "searchable-select" ||
          field.uiType === "radio") &&
        (!field.optionsSource || field.optionsSource === "static")
      ) {
        const cleanOpts = (field.options ?? []).map((o) => String(o).trim()).filter(Boolean);
        if (cleanOpts.length === 0) {
          errors.push(`Field "${field.label}" in "${step.title}" requires at least one choice option.`);
        } else if (cleanOpts.length > 30) {
          errors.push(`Field "${field.label}" in "${step.title}" exceeds the maximum of 30 options.`);
        }
      }

      if (field.validation?.pattern) {
        try {
          new RegExp(field.validation.pattern);
        } catch {
          errors.push(`Field "${field.label}" in "${step.title}" has an invalid validation regex pattern.`);
        }
      }
    }
  }

  for (const step of definition.steps) {
    for (const field of collectStepFields(step)) {
      if (field.condition) {
        if (field.condition.fieldKey === field.key) {
          errors.push(`Field "${field.label}" cannot depend on itself.`);
        } else if (!globalFieldKeys.has(field.condition.fieldKey)) {
          errors.push(
            `Field "${field.label}" references missing conditional field "${field.condition.fieldKey}".`,
          );
        }
      }
    }
  }

  return errors;
}

export function validateCustomFieldValue(
  field: TemplateBuilderField,
  values: Record<string, unknown>,
): string | null {
  if (!isFieldConditionMet(field.condition, values)) return null;
  const raw = values[field.key];
  if (field.required) {
    if (field.uiType === "multiselect") {
      if (!Array.isArray(raw) || raw.length === 0) return `${field.label} is required.`;
    } else if (field.uiType === "file") {
      if (!Array.isArray(raw) || raw.length === 0) return `${field.label} is required.`;
    } else if (field.uiType !== "checkbox" && field.uiType !== "toggle") {
      if (String(raw ?? "").trim() === "") return `${field.label} is required.`;
    }
  }
  if (raw === undefined || raw === null || raw === "") return null;
  const str = String(raw);
  const v = field.validation;
  if (v?.minLength !== undefined && str.trim().length < v.minLength) {
    return `${field.label} must be at least ${v.minLength} characters.`;
  }
  if (v?.maxLength !== undefined && str.trim().length > v.maxLength) {
    return `${field.label} must be ${v.maxLength} characters or fewer.`;
  }
  if (v?.pattern) {
    try {
      const re = new RegExp(v.pattern);
      if (!re.test(str)) {
        return `${field.label} does not match the required format.`;
      }
    } catch {
      return `${field.label} has an invalid pattern configuration.`;
    }
  }
  if (field.uiType === "number") {
    const num = Number(raw);
    if (Number.isNaN(num)) return `${field.label} must be a valid number.`;
    if (v?.min !== undefined && num < v.min) return `${field.label} must be at least ${v.min}.`;
    if (v?.max !== undefined && num > v.max) return `${field.label} must be ${v.max} or less.`;
  }
  if (field.uiType === "email" && str.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str.trim())) {
    return `${field.label} must be a valid email address.`;
  }
  return null;
}

export interface DependencyCheckContext {
  activeGovernanceIds?: ReadonlySet<string>;
  activeUserIds?: ReadonlySet<string>;
  participantLinks?: Array<{
    user_id: string;
    participant_type: string;
    is_required: boolean;
    quorum_eligible: boolean;
    attendance_requirement?: string;
  }>;
  agendaErrors?: string[];
  documentAccessConflicts?: number;
}

export interface StepDependencyBlocker {
  label: string;
  stepIndex: number;
}

/**
 * Pure, order-independent functional validation across template steps.
 * Validates governance, schedule, leadership, participant roster, optional
 * agendas, access/venue, and custom fields regardless of step order.
 */
export function validateTemplateWorkflowDependencies(
  definition: TemplateBuilderDefinition,
  values: Record<string, unknown>,
  ctx: DependencyCheckContext = {},
): StepDependencyBlocker[] {
  const blockers: StepDependencyBlocker[] = [];
  const mapping = resolveReviewStepMapping(definition);

  definition.steps.forEach((step, stepIndex) => {
    const stepFields = collectStepFields(step);

    // 1. Validate all visible custom / standard fields on this step
    for (const field of stepFields) {
      const fieldErr = validateCustomFieldValue(field, values);
      if (fieldErr) blockers.push({ label: fieldErr, stepIndex });
    }

    const keys = new Set(stepFields.map((f) => f.key));
    if (keys.has("meeting_type")) {
      const mType = String(values.meeting_type ?? "").trim();
      if (mType && !CATALOG_MEETING_TYPES.includes(mType)) {
        blockers.push({ label: "Select a valid meeting type.", stepIndex });
      }
    }
    if (keys.has("committee") && ctx.activeGovernanceIds) {
      const committee = String(values.committee ?? "").trim();
      if (committee && !ctx.activeGovernanceIds.has(committee)) {
        blockers.push({
          label: "Select an active Board / Committee before scheduling.",
          stepIndex,
        });
      }
    }
    if (keys.has("meeting_date") || keys.has("start_time") || keys.has("end_time")) {
      const mDate = String(values.meeting_date ?? "").trim();
      const sTime = String(values.start_time ?? "").trim();
      const eTime = String(values.end_time ?? "").trim();
      const tz = String(values.time_zone ?? "Asia/Dhaka (GMT+6)").trim();
      if (mDate) {
        const parsed = /^\d{4}-\d{2}-\d{2}$/.test(mDate) ? new Date(mDate + "T00:00:00.000Z") : new Date(Number.NaN);
        if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== mDate) {
          blockers.push({ label: "Enter a valid meeting date.", stepIndex });
        }
      }
      if (sTime && eTime) {
        const validClock = /^([01]\d|2[0-3]):[0-5]\d$/;
        if (!validClock.test(sTime) || !validClock.test(eTime)) {
          blockers.push({ label: "Enter valid start and end times.", stepIndex });
        } else if (eTime <= sTime) {
          blockers.push({ label: "End time must be later than start time.", stepIndex });
        }
      }
      if (keys.has("time_zone") && tz && !CATALOG_TIME_ZONES.includes(tz)) {
        blockers.push({ label: "Select a valid time zone.", stepIndex });
      }
    }

    if (keys.has("mode") || step.componentId === "mode_quorum_panel") {
      const mode = String(values.mode ?? "Physical").trim();
      const venue = String(values.venue ?? "").trim();
      if (!CATALOG_MEETING_MODES.includes(mode)) {
        blockers.push({ label: "Select a valid meeting mode.", stepIndex });
      } else if ((mode === "Physical" || mode === "Hybrid") && !venue) {
        blockers.push({ label: `${mode} meeting requires a venue address.`, stepIndex });
      }
    }

    // 2. Validate component-specific prerequisites
    if (step.componentId === "participant_selector") {
      const links = ctx.participantLinks ?? [];
      if (links.length === 0) {
        blockers.push({ label: "At least one participant is required.", stepIndex });
      } else {
        if (!links.some((l) => l.is_required)) {
          blockers.push({ label: "At least one required participant must be assigned.", stepIndex });
        }
        if (!links.some((l) => l.quorum_eligible)) {
          blockers.push({ label: "At least one quorum-eligible participant is required.", stepIndex });
        }
      }
    }

    if (step.componentId === "agenda_document_selector") {
      for (const err of ctx.agendaErrors ?? []) {
        blockers.push({ label: err, stepIndex });
      }
      if ((ctx.documentAccessConflicts ?? 0) > 0) {
        blockers.push({
          label: `${ctx.documentAccessConflicts} document access conflict(s) must be resolved.`,
          stepIndex,
        });
      }
    }
  });

  // Cross-step dependency: leadership roster match when both leadership fields & participant step exist
  if (
    mapping.participantsStep !== null &&
    mapping.leadershipStep !== null &&
    ctx.activeUserIds &&
    ctx.participantLinks &&
    ctx.participantLinks.length > 0
  ) {
    const requiredLeaders: Array<{ roleKey: string; participantRole: string }> = [
      { roleKey: "chairperson", participantRole: "Chairperson" },
      { roleKey: "secretary", participantRole: "Meeting Secretary" },
      { roleKey: "organizer", participantRole: "Organizer" },
    ];
    for (const leader of requiredLeaders) {
      const uid = String(values[leader.roleKey] ?? "").trim();
      if (uid && ctx.activeUserIds.has(uid)) {
        const match = ctx.participantLinks.find((l) => l.user_id === uid);
        if (!match || !match.is_required) {
          blockers.push({
            label: `Assigned ${leader.participantRole} must remain a required participant.`,
            stepIndex: mapping.participantsStep,
          });
        }
      }
    }
  }

  return blockers;
}

export function validateSingleTemplateStep(
  step: TemplateBuilderStep,
  stepIndex: number,
  definition: TemplateBuilderDefinition,
  values: Record<string, unknown>,
  ctx: DependencyCheckContext = {},
): string | null {
  const all = validateTemplateWorkflowDependencies(definition, values, ctx);
  const forThisStep = all.find((b) => b.stepIndex === stepIndex);
  if (forThisStep) return forThisStep.label;
  // Also double-check direct step fields
  for (const field of collectStepFields(step)) {
    const err = validateCustomFieldValue(field, values);
    if (err) return err;
  }
  return null;
}
