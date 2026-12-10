/** MT-04: a meeting has zero or more agendas. Selected agendas must remain valid.
 * Reuse this contract in Step 3, Review and the authoritative save handler.
 */
import type { AgendaSubmission } from "../../data/boardMeetingData";
import type { SelectedAgendaEntry } from "../../components/forms/AgendaDocumentStep";
import { selectBindableApprovedAgendaVersion } from "../../components/agenda/studio/agendaLifecycleIntegration";
import { readAgendaStudioMetadata } from "../../components/agenda/studio/agendaStudioTypes";
import { isStudioManagedAgendaTree } from "../../components/agenda/studio/agendaValidationAndReadiness";

export function parseOptionalMeetingAgendas(raw: unknown): SelectedAgendaEntry[] | null {
  try {
    const entries: unknown = JSON.parse(String(raw ?? "[]"));
    if (
      !Array.isArray(entries) ||
      !entries.every((entry) => {
        if (!entry || typeof entry !== "object") return false;
        const rec = entry as Record<string, unknown>;
        if (typeof rec.agenda_id !== "string" || rec.agenda_id.trim().length === 0) return false;
        if (!Number.isInteger(rec.display_order) || Number(rec.display_order) <= 0) return false;
        if (
          rec.approved_version_no !== undefined &&
          (!Number.isInteger(rec.approved_version_no) || Number(rec.approved_version_no) <= 0)
        ) {
          return false;
        }
        if (
          rec.approved_content_sha256 !== undefined &&
          (typeof rec.approved_content_sha256 !== "string" ||
            !/^[0-9a-f]{64}$/i.test(rec.approved_content_sha256))
        ) {
          return false;
        }
        if (
          rec.snapshot_sha256 !== undefined &&
          (typeof rec.snapshot_sha256 !== "string" ||
            !/^[0-9a-f]{64}$/i.test(rec.snapshot_sha256))
        ) {
          return false;
        }
        if (
          rec.approved_content_sha256 !== undefined &&
          rec.snapshot_sha256 !== undefined &&
          String(rec.approved_content_sha256).toLowerCase() !== String(rec.snapshot_sha256).toLowerCase()
        ) {
          return false;
        }
        const hasVer = rec.approved_version_no !== undefined;
        const hasSha = rec.approved_content_sha256 !== undefined || rec.snapshot_sha256 !== undefined;
        if (hasVer !== hasSha) {
          return false;
        }
        return true;
      })
    ) {
      return null;
    }
    return (entries as Array<SelectedAgendaEntry & { snapshot_sha256?: string }>).map((e) => ({
      agenda_id: e.agenda_id,
      display_order: e.display_order,
      ...(e.approved_version_no !== undefined ? { approved_version_no: e.approved_version_no } : {}),
      ...((e.approved_content_sha256 ?? e.snapshot_sha256) !== undefined
        ? { approved_content_sha256: e.approved_content_sha256 ?? e.snapshot_sha256 }
        : {}),
    }));
  } catch {
    return null;
  }
}

/** Mirrors the SQL recursive meeting-link guard: even a third-level agenda
 * must be approved if it has no archived_at. Traverse archived ancestors as
 * SQL does, while ignoring repeated records/cycles defensively. Accept both
 * canonical record ID and agenda_id references from older persisted drafts. */
export function hasUnapprovedActiveAgendaDescendant(
  agenda: AgendaSubmission,
  allAgendas: readonly AgendaSubmission[],
): boolean {
  const byParent = new Map<string, AgendaSubmission[]>();
  for (const item of allAgendas) {
    if (!item.parent_agenda_id) continue;
    const children = byParent.get(item.parent_agenda_id) ?? [];
    children.push(item);
    byParent.set(item.parent_agenda_id, children);
  }
  const visited = new Set<string>();
  const pending: string[] = [agenda.id, agenda.agenda_id].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  while (pending.length) {
    const parentId = pending.shift()!;
    for (const child of byParent.get(parentId) ?? []) {
      const childId = child.id || child.agenda_id;
      if (!childId || visited.has(childId) || childId === agenda.id) continue;
      visited.add(childId);
      if (!child.archived_at && child.approval_status !== "Approved") return true;
      if (child.id) pending.push(child.id);
      if (child.agenda_id && child.agenda_id !== child.id) pending.push(child.agenda_id);
    }
  }
  return false;
}

/** Shared by picker, review, and save. The SQL meeting-link guard checks
 * every child and grandchild; a direct-child-only UI check is insufficient.
 * For Studio-managed agenda trees (C15), binding targets the immutable frozen
 * approved version snapshot via selectBindableApprovedAgendaVersion, so an
 * approved v1 snapshot remains bindable even while a v2 working draft is open. */
export function isAgendaMeetingReady(
  agenda: AgendaSubmission,
  allAgendas: readonly AgendaSubmission[],
): boolean {
  if (!agenda || agenda.is_temporary) return false;
  if (agenda.archived_at || agenda.approval_status === "Archived" || agenda.parent_agenda_id != null) {
    return false;
  }
  if (isStudioManagedAgendaTree(agenda, allAgendas)) {
    const bindCheck = selectBindableApprovedAgendaVersion(agenda);
    if (!bindCheck.eligible || !bindCheck.candidate) return false;
    // If the working draft is at the same version as approved_version, also honor
    // any explicit non-ready flag or unapproved active live descendants.
    const meta = readAgendaStudioMetadata(agenda);
    if (
      meta.business_version <= bindCheck.candidate.approvedVersionNo &&
      agenda.approval_status === "Approved"
    ) {
      const readiness = (agenda as { meeting_readiness?: string }).meeting_readiness;
      if (readiness && readiness !== "Meeting Ready") return false;
      if (hasUnapprovedActiveAgendaDescendant(agenda, allAgendas)) return false;
    }
    return true;
  }
  if (agenda.approval_status !== "Approved") return false;
  const readiness = (agenda as { meeting_readiness?: string }).meeting_readiness;
  if (readiness && readiness !== "Meeting Ready") return false;
  if (hasUnapprovedActiveAgendaDescendant(agenda, allAgendas)) return false;
  return true;
}

/** Empty selection is valid; a stale, draft, archived or non-ready selection isn't. */
export function validateOptionalMeetingAgendas(
  selected: readonly SelectedAgendaEntry[] | null,
  allAgendas: readonly AgendaSubmission[],
): string[] {
  if (selected === null) return ["Agenda selection is invalid. Reopen the Agendas step."];
  if (selected.length === 0) return [];

  const errors: string[] = [];
  const seen = new Set<string>();
  for (const entry of selected) {
    const id = entry.agenda_id;
    if (seen.has(id)) {
      errors.push("The same agenda is selected more than once. Remove the duplicate.");
      continue;
    }
    seen.add(id);
    const agenda = allAgendas.find((a) => (a.agenda_id ?? a.id) === id);
    if (!agenda || agenda.archived_at || agenda.parent_agenda_id != null) {
      errors.push(
        "A selected agenda is missing, archived or not a parent agenda. Remove it to continue without an agenda.",
      );
    } else if (agenda.is_temporary) {
      errors.push(
        `Agenda "${agenda.agenda_title || id}" is temporary and cannot be scheduled as a permanent agenda. Remove it to continue.`,
      );
    } else if (isStudioManagedAgendaTree(agenda, allAgendas)) {
      const pinnedVer = entry.approved_version_no;
      const pinnedSha =
        entry.approved_content_sha256 ??
        (entry as { snapshot_sha256?: string }).snapshot_sha256;
      if (
        pinnedVer === undefined ||
        !Number.isInteger(pinnedVer) ||
        pinnedVer < 1 ||
        typeof pinnedSha !== "string" ||
        !/^[0-9a-f]{64}$/i.test(pinnedSha)
      ) {
        errors.push(
          `Agenda "${agenda.agenda_title || id}" requires an exact pinned approved_version_no and 64-character hex approved_content_sha256.`,
        );
        continue;
      }
      const bindCheck = selectBindableApprovedAgendaVersion(agenda, undefined, {
        pinnedVersionNo: pinnedVer,
        pinnedContentSha256: pinnedSha,
      });
      if (!bindCheck.eligible || !bindCheck.candidate || !isAgendaMeetingReady(agenda, allAgendas)) {
        errors.push(
          bindCheck.eligible
            ? `Agenda "${agenda.agenda_title || id}" must be Approved and Meeting Ready, or removed to continue without an agenda.`
            : `Agenda "${agenda.agenda_title || id}" pinned version/hash is not a verified approved snapshot: ${bindCheck.reason}`,
        );
      }
    } else if (!isAgendaMeetingReady(agenda, allAgendas)) {
      errors.push(
        `Agenda "${agenda.agenda_title || id}" must be Approved and Meeting Ready, or removed to continue without an agenda.`,
      );
    }
  }
  return errors;
}
