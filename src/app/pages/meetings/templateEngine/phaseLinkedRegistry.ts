/** Validate authoritative registry rows before exposing linked options. */
export function parsePhaseLinkedRegistryRows(value: unknown): Array<Record<string, unknown> & { id: string }> {
  if (!Array.isArray(value)) throw new Error("Unable to load linked field options for this workspace.");
  const seen = new Set<string>();
  return value.map((row: unknown) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      throw new Error("Unable to load linked field options for this workspace.");
    }
    const { record_id, payload } = row as Record<string, unknown>;
    if (typeof record_id !== "string" || !record_id.trim() || record_id.trim() !== record_id ||
        !payload || typeof payload !== "object" || Array.isArray(payload) || seen.has(record_id)) {
      throw new Error("Unable to load linked field options for this workspace.");
    }
    seen.add(record_id);
    return { ...(payload as Record<string, unknown>), id: record_id };
  });
}
