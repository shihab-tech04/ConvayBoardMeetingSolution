import type { AgendaSubmission } from "../../data/boardMeetingData";
import {
  selectBindableApprovedAgendaVersion,
  type ApprovedVersionPinSelectionOptions,
} from "../../components/agenda/studio/agendaLifecycleIntegration";
import { isStudioManagedAgendaTree } from "../../components/agenda/studio/agendaValidationAndReadiness";

function buildRedactedUnavailableStudioRoot(root: AgendaSubmission): AgendaSubmission {
  return {
    id: root.id,
    agenda_id: root.agenda_id || root.id,
    agenda_reference: "",
    agenda_title: "",
    committee: "",
    meeting_type: "",
    agenda_category: "" as AgendaSubmission["agenda_category"],
    submitting_division: "",
    meeting_id: "",
    meeting_title: "",
    submitted_by: "",
    submission_date: "",
    purpose: "For Information",
    priority: "Medium",
    confidentiality: "Confidential",
    voting_required: "No",
    description: "",
    estimated_duration: "0",
    proposed_decision: "",
    financial_impact: "",
    approval_status: "Draft",
    created_at: "",
  };
}

/** For Studio-managed agendas with a bindable approved version snapshot,
 * project root fields strictly from the frozen approved snapshot rather than a reopened working draft.
 * If the approved snapshot is missing or corrupt, fail closed with an empty redacted projection (never mutable root). */
export function resolveMeetingProjectedAgendaRoot(
  root: AgendaSubmission,
  rows: readonly AgendaSubmission[],
  pinOptions?: ApprovedVersionPinSelectionOptions,
): AgendaSubmission {
  if (!isStudioManagedAgendaTree(root, rows)) return root;
  const bindCheck = selectBindableApprovedAgendaVersion(root, undefined, pinOptions);
  if (!bindCheck.eligible || !bindCheck.candidate) {
    return buildRedactedUnavailableStudioRoot(root);
  }
  const snapRoot = (bindCheck.candidate.approvedSnapshot.root ?? {}) as Partial<AgendaSubmission> &
    Record<string, unknown>;
  return {
    id: String(snapRoot.id ?? root.id),
    agenda_id: String(snapRoot.agenda_id ?? snapRoot.id ?? root.agenda_id ?? root.id),
    agenda_reference: typeof snapRoot.agenda_reference === "string" ? snapRoot.agenda_reference : "",
    agenda_title: typeof snapRoot.agenda_title === "string" ? snapRoot.agenda_title : "",
    committee: typeof snapRoot.committee === "string" ? snapRoot.committee : "",
    meeting_type: typeof snapRoot.meeting_type === "string" ? snapRoot.meeting_type : "",
    agenda_category:
      (snapRoot.agenda_category as AgendaSubmission["agenda_category"]) ??
      ("" as AgendaSubmission["agenda_category"]),
    submitting_division:
      typeof snapRoot.submitting_division === "string" ? snapRoot.submitting_division : "",
    meeting_id: typeof snapRoot.meeting_id === "string" ? snapRoot.meeting_id : "",
    meeting_title: typeof snapRoot.meeting_title === "string" ? snapRoot.meeting_title : "",
    submitted_by: typeof snapRoot.submitted_by === "string" ? snapRoot.submitted_by : "",
    submission_date: typeof snapRoot.submission_date === "string" ? snapRoot.submission_date : "",
    purpose: (snapRoot.purpose as AgendaSubmission["purpose"]) ?? "For Information",
    priority: (snapRoot.priority as AgendaSubmission["priority"]) ?? "Medium",
    confidentiality:
      (snapRoot.confidentiality as AgendaSubmission["confidentiality"]) ?? "Confidential",
    voting_required:
      (snapRoot.voting_required as AgendaSubmission["voting_required"]) ?? "No",
    description: typeof snapRoot.description === "string" ? snapRoot.description : "",
    estimated_duration:
      typeof snapRoot.estimated_duration === "string"
        ? snapRoot.estimated_duration
        : String(snapRoot.estimated_duration ?? ""),
    proposed_decision:
      typeof snapRoot.proposed_decision === "string" ? snapRoot.proposed_decision : "",
    financial_impact:
      typeof snapRoot.financial_impact === "string" ? snapRoot.financial_impact : "",
    display_order: typeof snapRoot.display_order === "number" ? snapRoot.display_order : 1,
    approval_status: "Approved",
    created_at:
      typeof snapRoot.created_at === "string"
        ? snapRoot.created_at
        : bindCheck.candidate.approvedSnapshot.frozen_at ?? "",
  };
}

function buildSnapshotProjectionRows(
  root: AgendaSubmission,
  rows: readonly AgendaSubmission[],
  pinOptions?: ApprovedVersionPinSelectionOptions,
): { projectedRoot: AgendaSubmission; projectedRows: readonly AgendaSubmission[] } {
  if (!isStudioManagedAgendaTree(root, rows)) {
    return { projectedRoot: root, projectedRows: rows };
  }
  const bindCheck = selectBindableApprovedAgendaVersion(root, undefined, pinOptions);
  const projectedRoot = resolveMeetingProjectedAgendaRoot(root, rows, pinOptions);
  if (!bindCheck.eligible || !bindCheck.candidate) {
    return { projectedRoot, projectedRows: [] };
  }
  const snap = bindCheck.candidate.approvedSnapshot;
  const projectedItems: AgendaSubmission[] = (snap.items ?? [])
    .filter((rawItem) => {
      const rec = rawItem as { id?: unknown };
      return typeof rec?.id === "string" && rec.id.trim().length > 0;
    })
    .map((rawItem, idx) => {
      const item = rawItem as Partial<AgendaSubmission> & Record<string, unknown>;
      const itemId = String(item.id).trim();
      return {
        id: itemId,
        agenda_id:
          typeof item.agenda_id === "string" && item.agenda_id.trim() ? item.agenda_id : itemId,
        agenda_reference: typeof item.agenda_reference === "string" ? item.agenda_reference : "",
        parent_agenda_id:
          typeof item.parent_agenda_id === "string" && item.parent_agenda_id.trim()
            ? item.parent_agenda_id
            : projectedRoot.id,
        agenda_title: typeof item.agenda_title === "string" ? item.agenda_title : "",
        description: typeof item.description === "string" ? item.description : "",
        committee: typeof item.committee === "string" ? item.committee : projectedRoot.committee,
        meeting_type:
          typeof item.meeting_type === "string" ? item.meeting_type : projectedRoot.meeting_type,
        submitting_division:
          typeof item.submitting_division === "string"
            ? item.submitting_division
            : projectedRoot.submitting_division,
        meeting_id: typeof item.meeting_id === "string" ? item.meeting_id : "",
        meeting_title:
          typeof item.meeting_title === "string" ? item.meeting_title : projectedRoot.meeting_title,
        submitted_by:
          typeof item.submitted_by === "string" ? item.submitted_by : projectedRoot.submitted_by,
        submission_date:
          typeof item.submission_date === "string"
            ? item.submission_date
            : projectedRoot.submission_date,
        display_order: typeof item.display_order === "number" ? item.display_order : idx + 1,
        estimated_duration:
          typeof item.estimated_duration === "string"
            ? item.estimated_duration
            : String(item.estimated_duration ?? ""),
        purpose: (item.purpose as AgendaSubmission["purpose"]) ?? projectedRoot.purpose,
        priority: (item.priority as AgendaSubmission["priority"]) ?? projectedRoot.priority,
        agenda_category:
          (item.agenda_category as AgendaSubmission["agenda_category"]) ??
          projectedRoot.agenda_category,
        confidentiality:
          (item.confidentiality as AgendaSubmission["confidentiality"]) ??
          projectedRoot.confidentiality,
        voting_required:
          (item.voting_required as AgendaSubmission["voting_required"]) ??
          projectedRoot.voting_required,
        proposed_decision:
          typeof item.proposed_decision === "string" ? item.proposed_decision : "",
        financial_impact:
          typeof item.financial_impact === "string" ? item.financial_impact : "",
        approval_status: "Approved",
        created_at:
          typeof item.created_at === "string" ? item.created_at : projectedRoot.created_at,
        archived_at: typeof item.archived_at === "string" ? item.archived_at : undefined,
      };
    });
  return {
    projectedRoot,
    projectedRows: [projectedRoot, ...projectedItems],
  };
}

/** Read-only meeting projection. Keep active descendants, including those below
 * archived ancestors, consistent with recursive meeting eligibility and the
 * authoritative meeting document plan. Accept record and legacy agenda IDs. */
export function meetingAgendaOutline(
  root: AgendaSubmission,
  rows: readonly AgendaSubmission[],
  pinOptions?: ApprovedVersionPinSelectionOptions,
) {
  const { projectedRoot, projectedRows } = buildSnapshotProjectionRows(root, rows, pinOptions);
  if (projectedRows.length === 0) return [];
  const seen = new Set<string>([projectedRoot.id, projectedRoot.agenda_id].filter(Boolean));
  const result: Array<{item: AgendaSubmission; outline: string; level: number}> = [];
  const visit = (parent: AgendaSubmission, prefix: string, level: number) => {
    const children = projectedRows.filter(row => row.parent_agenda_id &&
      (row.parent_agenda_id === parent.id || row.parent_agenda_id === parent.agenda_id))
      .sort((a,b) => (a.display_order ?? 0) - (b.display_order ?? 0));
    let index = 0;
    for (const item of children) {
      if (seen.has(item.id) || (item.agenda_id && seen.has(item.agenda_id))) continue;
      seen.add(item.id);
      if (item.agenda_id) seen.add(item.agenda_id);
      const outline = prefix + "." + (++index);
      if (!item.archived_at) result.push({item, outline, level});
      visit(item, outline, level + 1);
    }
  };
  visit(projectedRoot, "1", 2);
  return result;
}

function durationMinutes(value: string | undefined): number {
  if (!value) return 0;
  const raw = value.trim();
  const hours = raw.match(/(\d+)\s*h(?:ours?)?/i);
  const minutes = raw.match(/(\d+)\s*m(?:in(?:utes?)?)?/i);
  if (hours || minutes) return Number(hours?.[1] ?? 0) * 60 + Number(minutes?.[1] ?? 0);
  return /^\d+$/.test(raw) ? Number(raw) : 0;
}

export function meetingAgendaDuration(
  root: AgendaSubmission,
  rows: readonly AgendaSubmission[],
  pinOptions?: ApprovedVersionPinSelectionOptions,
): number {
  if (root.archived_at) return 0;
  if (isStudioManagedAgendaTree(root, rows)) {
    const bindCheck = selectBindableApprovedAgendaVersion(root, undefined, pinOptions);
    if (!bindCheck.eligible || !bindCheck.candidate) return 0;
  }
  const projectedRoot = resolveMeetingProjectedAgendaRoot(root, rows, pinOptions);
  return durationMinutes(projectedRoot.estimated_duration) + meetingAgendaOutline(root, rows, pinOptions)
    .reduce((sum, row) => sum + durationMinutes(row.item.estimated_duration), 0);
}

export function meetingAgendaRelatedIds(selected: readonly string[], rows: readonly AgendaSubmission[]): Set<string> {
  const ids = new Set<string>();
  const add = (item: AgendaSubmission) => {
    ids.add(item.id);
    if (item.agenda_id) ids.add(item.agenda_id);
  };
  for (const id of selected) {
    const root = rows.find(row => row.id === id || row.agenda_id === id);
    if (!root || root.archived_at) continue;
    add(root);
    for (const {item} of meetingAgendaOutline(root, rows)) add(item);
  }
  return ids;
}
