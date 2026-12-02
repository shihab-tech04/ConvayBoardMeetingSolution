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
  purposeStep: number | null;
  confidentialityStep: number | null;
  rolesStep: number | null;
  documentsStep: number | null;
  boardPackStep: number | null;
  votingConfigStep: number | null;
  approvalConfigStep: number | null;
  timelineStep: number | null;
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

function findStepIndexByCatalogId(
  definition: TemplateBuilderDefinition,
  catalogId: string,
): number | null {
  const idx = definition.steps.findIndex((step) => step.catalogId === catalogId);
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
    purposeStep: findStepIndexByCatalogId(definition, "MT-02") ?? findStepIndexByFieldKey(definition, "purpose"),
    confidentialityStep: findStepIndexByCatalogId(definition, "MT-09") ?? findStepIndexByFieldKey(definition, "confidentiality"),
    rolesStep: findStepIndexByCatalogId(definition, "MT-07") ?? findStepIndexByFieldKey(definition, "allow_proxy_attendance"),
    documentsStep: findStepIndexByCatalogId(definition, "MT-11") ?? findStepIndexByFieldKey(definition, "doc_distribution_lead_days"),
    boardPackStep:
      findStepIndexByCatalogId(definition, "MT-13") ??
      findStepIndexByFieldKey(definition, "create_board_pack_draft") ??
      findStepIndexByFieldKey(definition, "pack_ack_required"),
    votingConfigStep: findStepIndexByCatalogId(definition, "MT-14") ?? findStepIndexByFieldKey(definition, "default_voting_method"),
    approvalConfigStep: findStepIndexByCatalogId(definition, "MT-15") ?? findStepIndexByFieldKey(definition, "approval_submission_note"),
    timelineStep: findStepIndexByCatalogId(definition, "MT-18") ?? findStepIndexByFieldKey(definition, "invitation_date"),
  };
}

export function isFieldConditionMet(
  condition: TemplateFieldCondition | undefined,
  values: Record<string, unknown>,
  parentField?: Pick<TemplateBuilderField, "uiType">,
): boolean {
  if (!condition) return true;
  const current = values[condition.fieldKey];
  if (condition.operator === "truthy") {
    if (parentField?.uiType === "number") {
      if (typeof current === "number") return Number.isFinite(current) && current !== 0;
      if (typeof current === "string") {
        const trimmed = current.trim();
        if (!trimmed) return false;
        const n = Number(trimmed);
        return Number.isFinite(n) && n !== 0;
      }
      return false;
    }
    if (Array.isArray(current)) return current.length > 0;
    if (typeof current === "string") {
      const trimmed = current.trim().toLowerCase();
      return trimmed.length > 0 && trimmed !== "false" && trimmed !== "no";
    }
    return Boolean(current);
  }
  if (condition.operator === "in" && Array.isArray(condition.value)) {
    if (Array.isArray(current)) {
      return current.some(
        (v) =>
          condition.value !== undefined &&
          Array.isArray(condition.value) &&
          condition.value.includes(String(v)),
      );
    }
    return condition.value.includes(String(current ?? ""));
  }
  if (typeof condition.value === "boolean") {
    if (typeof current === "string") {
      const norm = current.trim().toLowerCase();
      if (norm === "true" || norm === "yes") return condition.value === true;
      if (norm === "false" || norm === "no") return condition.value === false;
    }
    return current === condition.value;
  }
  const allowNumeric =
    parentField?.uiType === "number" ||
    (!parentField && (typeof condition.value === "number" || typeof current === "number"));
  if (
    allowNumeric &&
    !Array.isArray(condition.value) &&
    (typeof condition.value === "number" ||
      typeof current === "number" ||
      (parentField?.uiType === "number" && typeof condition.value === "string"))
  ) {
    const rawCur = String(current ?? "").trim();
    const rawExp = String(condition.value ?? "").trim();
    if (rawCur !== "" && rawExp !== "") {
      const nCur = Number(rawCur);
      const nExp = Number(rawExp);
      if (Number.isFinite(nCur) && Number.isFinite(nExp)) {
        return nCur === nExp;
      }
    }
    if (parentField?.uiType === "number") return false;
  }
  return current === condition.value;
}

/**
 * Resolve every visible field key across a template definition using acyclic
 * ancestor propagation: if parent A hides B, B's stale value cannot activate C.
 */
export function resolveVisibleTemplateFieldKeys(
  definition: TemplateBuilderDefinition,
  values: Record<string, unknown>,
): Set<string> {
  const byKey = new Map<string, TemplateBuilderField>();
  for (const step of definition.steps) {
    for (const field of collectStepFields(step)) {
      byKey.set(field.key, field);
    }
  }
  const memo = new Map<string, boolean>();
  const visiting = new Set<string>();

  const check = (field: TemplateBuilderField): boolean => {
    const cached = memo.get(field.key);
    if (cached !== undefined) return cached;
    if (visiting.has(field.key)) return false;
    if (!field.condition) {
      memo.set(field.key, true);
      return true;
    }
    visiting.add(field.key);
    const parent = byKey.get(field.condition.fieldKey);
    let shown = false;
    if (parent) {
      shown = check(parent) && isFieldConditionMet(field.condition, values, parent);
    } else {
      shown = isFieldConditionMet(field.condition, values);
    }
    visiting.delete(field.key);
    memo.set(field.key, shown);
    return shown;
  };

  for (const field of byKey.values()) {
    check(field);
  }
  return new Set(
    Array.from(memo.entries())
      .filter(([, isShown]) => isShown)
      .map(([k]) => k),
  );
}

export function isTemplateFieldVisible(
  definition: TemplateBuilderDefinition,
  fieldKey: string,
  values: Record<string, unknown>,
): boolean {
  return resolveVisibleTemplateFieldKeys(definition, values).has(fieldKey);
}

/** Return only visible field values from values so hidden conditional fields
 *  never pollute persisted custom_fields_json payloads. */
export function filterVisibleCustomAnswers(
  definition: TemplateBuilderDefinition,
  values: Record<string, unknown>,
): Record<string, unknown> {
  const visibleKeys = resolveVisibleTemplateFieldKeys(definition, values);
  const out: Record<string, unknown> = {};
  for (const step of definition.steps) {
    for (const field of collectStepFields(step)) {
      if (visibleKeys.has(field.key) && values[field.key] !== undefined) {
        const val = values[field.key];
        if (
          field.uiType === "file" &&
          Array.isArray(val) &&
          val.some((item) => typeof File !== "undefined" && item instanceof File)
        ) {
          continue;
        }
        out[field.key] = val;
      }
    }
  }
  return out;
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

export function isValidIsoDateString(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + "T00:00:00.000Z");
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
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

      if (
        field.validation?.minLength !== undefined &&
        field.validation?.maxLength !== undefined &&
        field.validation.minLength > field.validation.maxLength
      ) {
        errors.push(`Field "${field.label}" in "${step.title}" has minimum length greater than maximum length.`);
      }
      if (
        field.validation?.min !== undefined &&
        field.validation?.max !== undefined &&
        field.validation.min > field.validation.max
      ) {
        errors.push(`Field "${field.label}" in "${step.title}" has minimum value greater than maximum value.`);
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

  const fieldByKey = new Map<string, TemplateBuilderField>();
  for (const step of definition.steps) {
    for (const field of collectStepFields(step)) {
      fieldByKey.set(field.key, field);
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
        } else {
          const visited = new Set<string>([field.key]);
          let depKey: string | undefined = field.condition.fieldKey;
          while (depKey) {
            if (visited.has(depKey)) {
              errors.push(`Field "${field.label}" has a circular conditional dependency chain.`);
              break;
            }
            visited.add(depKey);
            depKey = fieldByKey.get(depKey)?.condition?.fieldKey;
          }
        }
      }
    }
  }

  return errors;
}

export function validateCustomFieldValue(
  field: TemplateBuilderField,
  values: Record<string, unknown>,
  visibleKeys?: ReadonlySet<string>,
): string | null {
  if (visibleKeys ? !visibleKeys.has(field.key) : !isFieldConditionMet(field.condition, values)) {
    return null;
  }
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
    const trimmed = str.trim();
    if (trimmed !== "") {
      const num = Number(trimmed);
      if (!Number.isFinite(num)) return `${field.label} must be a valid number.`;
      if (v?.integer && !Number.isInteger(num)) return `${field.label} must be a whole number.`;
      if (v?.min !== undefined && num < v.min) return `${field.label} must be at least ${v.min}.`;
      if (v?.max !== undefined && num > v.max) return `${field.label} must be ${v.max} or less.`;
    }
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
    voting_eligible?: boolean;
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
 * Validates governance, schedule, leadership, participant roster, roles/proxy,
 * optional agendas, access/venue, document/pack rules, timeline dates, and custom fields.
 */
export function validateTemplateWorkflowDependencies(
  definition: TemplateBuilderDefinition,
  values: Record<string, unknown>,
  ctx: DependencyCheckContext = {},
): StepDependencyBlocker[] {
  const blockers: StepDependencyBlocker[] = [];
  const mapping = resolveReviewStepMapping(definition);
  const rawMeetingDate = String(values.meeting_date ?? "").trim();
  const validMeetingDate = isValidIsoDateString(rawMeetingDate) ? rawMeetingDate : "";

  const visibleKeys = resolveVisibleTemplateFieldKeys(definition, values);

  definition.steps.forEach((step, stepIndex) => {
    const stepFields = collectStepFields(step);

    // 1. Validate all visible custom / standard fields on this step
    for (const field of stepFields) {
      const fieldErr = validateCustomFieldValue(field, values, visibleKeys);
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
      if (mDate && !isValidIsoDateString(mDate)) {
        blockers.push({ label: "Enter a valid meeting date.", stepIndex });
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

    // MT-07 Proxy Lead Hours & Roles
    if (
      step.catalogId === "MT-07" ||
      step.handler === "participant_roles_step" ||
      keys.has("allow_proxy_attendance")
    ) {
      if (values.allow_proxy_attendance === true || values.allow_proxy_attendance === "true") {
        const rawHours = String(values.proxy_cutoff_hours ?? "").trim();
        if (rawHours !== "") {
          const hrs = Number(rawHours);
          if (!Number.isFinite(hrs) || hrs < 0 || hrs > 168) {
            blockers.push({ label: "Proxy notice lead time must be between 0 and 168 hours.", stepIndex });
          }
        }
      }
      if (ctx.participantLinks && ctx.participantLinks.length > 0) {
        if (!ctx.participantLinks.some((l) => l.voting_eligible === true)) {
          blockers.push({ label: "Mark at least one participant as voting-eligible.", stepIndex });
        }
      }
    }

    // MT-11 Supporting Documents distribution lead days
    if (keys.has("doc_distribution_lead_days")) {
      const rawDays = String(values.doc_distribution_lead_days ?? "").trim();
      if (rawDays !== "") {
        const days = Number(rawDays);
        if (!Number.isInteger(days) || days < 0 || days > 90) {
          blockers.push({ label: "Paper distribution lead days must be between 0 and 90.", stepIndex });
        }
      }
    }

    // MT-13 Board Pack title & acknowledgement deadline
    if (keys.has("create_board_pack_draft") || keys.has("board_pack_title")) {
      const createPack =
        values.create_board_pack_draft === true || values.create_board_pack_draft === "true";
      const packTitle = String(values.board_pack_title ?? "").trim();
      if (createPack && packTitle.length > 240) {
        blockers.push({
          label: "Board pack title must be 240 characters or fewer.",
          stepIndex,
        });
      }
    }
    if (keys.has("pack_ack_deadline")) {
      const ackReq = values.pack_ack_required === true || values.pack_ack_required === "true";
      const ackDate = String(values.pack_ack_deadline ?? "").trim();
      if (ackReq && ackDate) {
        if (!isValidIsoDateString(ackDate)) {
          blockers.push({ label: "Enter a valid board pack acknowledgement deadline.", stepIndex });
        } else if (validMeetingDate && ackDate > validMeetingDate) {
          blockers.push({
            label: "Board pack acknowledgement deadline cannot be after the meeting date.",
            stepIndex,
          });
        }
      }
    }

    // MT-14 Voting Config requires at least one voting-eligible participant when roster exists
    if (
      step.catalogId === "MT-14" ||
      step.handler === "voting_configuration_step" ||
      keys.has("default_voting_method")
    ) {
      if (ctx.participantLinks && ctx.participantLinks.length > 0) {
        if (!ctx.participantLinks.some((l) => l.voting_eligible === true)) {
          blockers.push({
            label: "Voting configuration requires at least one voting-eligible participant.",
            stepIndex: mapping.rolesStep ?? mapping.participantsStep ?? stepIndex,
          });
        }
      }
    }

    // MT-18 Timeline Dates (invitation_date, rsvp_deadline, board_pack_date)
    if (
      keys.has("invitation_date") ||
      keys.has("rsvp_deadline") ||
      keys.has("board_pack_date")
    ) {
      const invDate = String(values.invitation_date ?? "").trim();
      const rsvpDate = String(values.rsvp_deadline ?? "").trim();
      const packDate = String(values.board_pack_date ?? "").trim();

      const validInv = !invDate || isValidIsoDateString(invDate);
      const validRsvp = !rsvpDate || isValidIsoDateString(rsvpDate);
      const validPack = !packDate || isValidIsoDateString(packDate);

      if (!validInv) blockers.push({ label: "Enter a valid invitation date.", stepIndex });
      if (!validRsvp) blockers.push({ label: "Enter a valid RSVP deadline.", stepIndex });
      if (!validPack) blockers.push({ label: "Enter a valid board pack release date.", stepIndex });

      if (invDate && validInv && rsvpDate && validRsvp && invDate > rsvpDate) {
        blockers.push({ label: "Invitation date must be on or before the RSVP deadline.", stepIndex });
      }
      if (invDate && validInv && validMeetingDate && invDate > validMeetingDate) {
        blockers.push({ label: "Invitation date must be on or before the meeting date.", stepIndex });
      }
      if (rsvpDate && validRsvp && validMeetingDate && rsvpDate > validMeetingDate) {
        blockers.push({ label: "RSVP deadline must be on or before the meeting date.", stepIndex });
      }
      if (packDate && validPack && validMeetingDate && packDate > validMeetingDate) {
        blockers.push({ label: "Board pack release date must be on or before the meeting date.", stepIndex });
      }
    }

    // MT-05 Availability Check dates & candidate slots
    if (keys.has("availability_deadline") || keys.has("create_availability_poll_on_save")) {
      const deadline = String(values.availability_deadline ?? "").trim();
      if (deadline) {
        if (!isValidIsoDateString(deadline)) {
          blockers.push({ label: "Enter a valid availability response deadline.", stepIndex });
        } else if (validMeetingDate && deadline > validMeetingDate) {
          blockers.push({ label: "Availability deadline cannot be after the meeting date.", stepIndex });
        }
      }
      const openPoll =
        values.create_availability_poll_on_save === true ||
        values.create_availability_poll_on_save === "true";
      const hasSlot = [values.candidate_slot_1, values.candidate_slot_2, values.candidate_slot_3].some(
        (s) => String(s ?? "").trim().length > 0,
      );
      if (openPoll && !hasSlot) {
        blockers.push({ label: "Add at least one candidate slot when opening an availability poll.", stepIndex });
      }
    }

    // MT-12 Previous Meeting Review validation
    if (keys.has("previous_meeting_id")) {
      const prevId = String(values.previous_meeting_id ?? "").trim();
      const currentMid = String(values.meeting_id ?? values._draft_meeting_id ?? "").trim();
      if (prevId && currentMid && prevId === currentMid) {
        blockers.push({ label: "A meeting cannot reference itself as the previous meeting.", stepIndex });
      }
    }

    // MT-20 RSVP cutoff hours
    if (keys.has("rsvp_cutoff_hours")) {
      const rawCutoff = String(values.rsvp_cutoff_hours ?? "").trim();
      if (rawCutoff !== "") {
        const hrs = Number(rawCutoff);
        if (!Number.isFinite(hrs) || hrs < 0 || hrs > 720) {
          blockers.push({ label: "RSVP cutoff lead time must be between 0 and 720 hours.", stepIndex });
        }
      }
    }

    // MT-21 Proxy cutover hours
    if (keys.has("confirm_proxy_cutover_hours")) {
      const rawCutover = String(values.confirm_proxy_cutover_hours ?? "").trim();
      if (rawCutover !== "") {
        const hrs = Number(rawCutover);
        if (!Number.isFinite(hrs) || hrs < 0 || hrs > 168) {
          blockers.push({ label: "Alternate cutover lead time must be between 0 and 168 hours.", stepIndex });
        }
      }
    }

    // MT-24 Meeting Reminders validation
    if (keys.has("reminder_hours_before")) {
      const enabled = values.reminder_enabled === true || values.reminder_enabled === "true";
      const rawLead = String(values.reminder_hours_before ?? "").trim();
      if (enabled && rawLead !== "") {
        const hrs = Number(rawLead);
        if (!Number.isFinite(hrs) || hrs < 1 || hrs > 720) {
          blockers.push({ label: "Reminder lead time must be between 1 and 720 hours.", stepIndex });
        }
      }
    }

    // Batch B (MT-26..33) During-Meeting policy validations
    if (keys.has("early_join_minutes")) {
      const raw = String(values.early_join_minutes ?? "").trim();
      if (raw !== "") {
        const mins = Number(raw);
        if (!Number.isInteger(mins) || mins < 0 || mins > 120) {
          blockers.push({ label: "Early join window must be between 0 and 120 minutes.", stepIndex });
        }
      }
    }
    if (keys.has("late_arrival_threshold_mins")) {
      const raw = String(values.late_arrival_threshold_mins ?? "").trim();
      if (raw !== "") {
        const mins = Number(raw);
        if (!Number.isInteger(mins) || mins < 1 || mins > 120) {
          blockers.push({ label: "Late arrival threshold must be between 1 and 120 minutes.", stepIndex });
        }
      }
    }
    if (keys.has("default_speaker_limit_mins")) {
      const raw = String(values.default_speaker_limit_mins ?? "").trim();
      if (raw !== "") {
        const mins = Number(raw);
        if (!Number.isInteger(mins) || mins < 1 || mins > 60) {
          blockers.push({ label: "Default speaker time limit must be between 1 and 60 minutes.", stepIndex });
        }
      }
    }
    if (keys.has("resolution_code_prefix")) {
      const prefix = String(values.resolution_code_prefix ?? "").trim();
      if (prefix && !/^[A-Z0-9-]{2,12}$/.test(prefix)) {
        blockers.push({
          label: "Resolution reference prefix must be 2–12 uppercase letters, numbers, or hyphens.",
          stepIndex,
        });
      }
    }
    if (keys.has("action_default_due_days")) {
      const raw = String(values.action_default_due_days ?? "").trim();
      if (raw !== "") {
        const days = Number(raw);
        if (!Number.isInteger(days) || days < 1 || days > 365) {
          blockers.push({ label: "Default action due window must be between 1 and 365 days.", stepIndex });
        }
      }
    }

    // Batch C (MT-34..40) Post-Meeting policy validations
    if (keys.has("minutes_draft_due_days")) {
      const raw = String(values.minutes_draft_due_days ?? "").trim();
      if (raw !== "") {
        const days = Number(raw);
        if (!Number.isInteger(days) || days < 1 || days > 60) {
          blockers.push({ label: "Minutes draft turnaround SLA must be between 1 and 60 days.", stepIndex });
        }
      }
    }
    if (keys.has("minutes_review_window_days")) {
      const raw = String(values.minutes_review_window_days ?? "").trim();
      if (raw !== "") {
        const days = Number(raw);
        if (!Number.isInteger(days) || days < 1 || days > 60) {
          blockers.push({ label: "Minutes review window must be between 1 and 60 days.", stepIndex });
        }
      }
    }
    if (keys.has("followup_overdue_escalation_days")) {
      const raw = String(values.followup_overdue_escalation_days ?? "").trim();
      if (raw !== "") {
        const days = Number(raw);
        if (!Number.isInteger(days) || days < 1 || days > 90) {
          blockers.push({ label: "Overdue action escalation threshold must be between 1 and 90 days.", stepIndex });
        }
      }
    }
    if (keys.has("feedback_window_days")) {
      const enabled = values.feedback_enabled === true || values.feedback_enabled === "true";
      const raw = String(values.feedback_window_days ?? "").trim();
      if (enabled && raw !== "") {
        const days = Number(raw);
        if (!Number.isInteger(days) || days < 1 || days > 90) {
          blockers.push({ label: "Feedback collection window must be between 1 and 90 days.", stepIndex });
        }
      }
    }
    if (keys.has("archive_retention_years")) {
      const raw = String(values.archive_retention_years ?? "").trim();
      if (raw !== "") {
        const yrs = Number(raw);
        if (!Number.isInteger(yrs) || yrs < 1 || yrs > 99) {
          blockers.push({ label: "Archival retention period must be between 1 and 99 years.", stepIndex });
        }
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
  const visibleKeys = resolveVisibleTemplateFieldKeys(definition, values);
  for (const field of collectStepFields(step)) {
    const err = validateCustomFieldValue(field, values, visibleKeys);
    if (err) return err;
  }
  return null;
}
