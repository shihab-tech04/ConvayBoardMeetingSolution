import { validateBuilderDefinition, type StepPhaseId, type TemplateBuilderStep } from "./templateSchema";
import { resolveVisibleTemplateFieldKeys } from "./templateDependencies";

export interface SavedMeetingTemplateRecord {
  id?: unknown;
  meeting_id?: unknown;
  template_id?: unknown;
  template_key?: unknown;
  template_title?: unknown;
  template_revision?: unknown;
  template_snapshot_json?: unknown;
  custom_fields_json?: unknown;
  created_by?: unknown;
  chairperson?: unknown;
  secretary?: unknown;
  organizer?: unknown;
  chairperson_user_id?: unknown;
  secretary_user_id?: unknown;
  organizer_user_id?: unknown;
}

type Access = { loaded: boolean; error: string | null; is_super_admin: boolean; effective_permissions: readonly string[] };

export function hasSavedTemplateMetadata(row: SavedMeetingTemplateRecord | null | undefined): boolean {
  return !!row && [row.template_id, row.template_key, row.template_revision, row.template_snapshot_json, row.custom_fields_json]
    .some(value => value !== undefined && value !== null && value !== "");
}

/** New read-only projection is deliberately limited to verified management scope.
 * Existing registry authorization remains authoritative; never infer an actor from a name.
 */
export function mayViewSavedTemplate(row: SavedMeetingTemplateRecord | null | undefined, actorId: string, access: Access): boolean {
  if (!row || !actorId || !access.loaded || access.error) return false;
  if (access.is_super_admin) return true;
  return access.effective_permissions.includes("mtg_view") &&
    access.effective_permissions.includes("mtg_update") &&
    [row.created_by, row.chairperson, row.secretary, row.organizer,
      row.chairperson_user_id, row.secretary_user_id, row.organizer_user_id].some(id => id === actorId);
}

export type SavedTemplateProjection =
  | { status: "legacy" }
  | { status: "invalid" }
  | { status: "ready"; title: string; revision: number; steps: TemplateBuilderStep[]; answers: Record<string, unknown> };

export function projectSavedMeetingTemplate(row: SavedMeetingTemplateRecord): SavedTemplateProjection {
  if (!hasSavedTemplateMetadata(row)) return { status: "legacy" };
  const revision = typeof row.template_revision === "number" || typeof row.template_revision === "string"
    ? Number(row.template_revision) : NaN;
  if (typeof row.template_id !== "string" || !row.template_id.trim() ||
      !Number.isSafeInteger(revision) || revision < 1 ||
      typeof row.template_snapshot_json !== "string" ||
      typeof row.custom_fields_json !== "string") return { status: "invalid" };
  try {
    const definition = validateBuilderDefinition(JSON.parse(row.template_snapshot_json), { allowEmpty: false });
    const raw: unknown = JSON.parse(row.custom_fields_json);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { status: "invalid" };
    const answers = Object.create(null) as Record<string, unknown>;
    for (const step of definition.steps) for (const section of step.sections) for (const field of section.fields) {
      if (Object.prototype.hasOwnProperty.call(raw, field.key)) answers[field.key] = (raw as Record<string, unknown>)[field.key];
    }
    return {
      status: "ready",
      title: typeof row.template_title === "string" && row.template_title.trim() ? row.template_title : "Meeting Template",
      revision, steps: definition.steps, answers,
    };
  } catch {
    return { status: "invalid" };
  }
}

export function selectSavedTemplateSteps(projection: Extract<SavedTemplateProjection, { status: "ready" }>, phases: readonly StepPhaseId[]) {
  const visibleKeys = resolveVisibleTemplateFieldKeys({ steps: projection.steps }, projection.answers);
  return projection.steps.flatMap((step, index) => phases.includes(step.phase)
    ? [{ step, position: index + 1, sections: step.sections.map(section => ({
        ...section, fields: section.fields.filter(field => visibleKeys.has(field.key)),
      })) }] : []);
}

import { isStagedFileReference } from "../../../services/meetings/stagedFileService";

export function savedTemplateValue(value: unknown): string {
  if (value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0)) return "Not recorded";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (isStagedFileReference(value)) return `File: ${value.storage_path.split("/").pop() ?? value.storage_path}`;
  if (Array.isArray(value) && value.every(item => isStagedFileReference(item))) {
    return value.map(item => item.storage_path.split("/").pop() ?? item.storage_path).join(", ");
  }
  if (Array.isArray(value) && value.every(item => typeof item === "string")) return value.join(", ");
  return "Stored value requires its dedicated record view";
}
