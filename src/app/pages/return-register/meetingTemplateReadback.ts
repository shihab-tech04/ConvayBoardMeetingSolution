import type { SubmissionTemplateMetadata } from "../../services/meetings/submissionIntentRecovery";

/** Compare JSON values without treating a changed object key order as a data change.
 * Array order and value types remain significant, including the saved step order.
 */
function equalJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) &&
      a.length === b.length && a.every((value, index) => equalJson(value, b[index]));
  }
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length &&
    keys.every(key => Object.prototype.hasOwnProperty.call(right, key) && equalJson(left[key], right[key]));
}

function readObject(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/** The SQL meeting row must match the frozen submission, not the currently
 * editable template or mutable wizard state. Never accept missing/malformed
 * layout or custom answers as proof of successful dynamic meeting creation.
 */
export function matchesFrozenTemplateReadback(
  persisted: Record<string, unknown>,
  frozen: SubmissionTemplateMetadata | undefined,
): boolean {
  if (!frozen?.template_id || !Number.isSafeInteger(frozen.template_revision) ||
      Number(frozen.template_revision) < 1 ||
      persisted.template_id !== frozen.template_id ||
      Number(persisted.template_revision) !== frozen.template_revision ||
      (frozen.template_key && persisted.template_key !== frozen.template_key) ||
      (frozen.template_title && persisted.template_title !== frozen.template_title)) return false;
  const expectedLayout = readObject(frozen.template_snapshot_json);
  const actualLayout = readObject(persisted.template_snapshot_json);
  const expectedValues = readObject(frozen.custom_fields_json);
  const actualValues = readObject(persisted.custom_fields_json);
  return !!expectedLayout && Array.isArray(expectedLayout.steps) && expectedLayout.steps.length > 0 &&
    !!actualLayout && !!expectedValues && !!actualValues &&
    equalJson(expectedLayout, actualLayout) && equalJson(expectedValues, actualValues);
}
