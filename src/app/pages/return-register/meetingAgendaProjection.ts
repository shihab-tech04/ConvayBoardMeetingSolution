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

export interface LiveProjectedAgendaItem {
  key: string;
  title: string;
  duration: number;
  purpose: string;
  presenter: string;
  level: number;
  parentKey?: string;
  description: string;
  owner?: string;
}

export interface LiveProjectedDocLink {
  agenda_id: string;
  document_id: string;
  document_version_id?: string;
  display_order: number;
  is_primary?: boolean;
}

export interface LiveMeetingAgendaLinkInput {
  meeting_id: string;
  agenda_id: string;
  display_order?: number;
  approved_version_no?: number;
  approved_content_sha256?: string;
  snapshot_sha256?: string;
}

export interface LiveMeetingAgendaDocLinkInput {
  agenda_id: string;
  document_id: string;
  document_version_id?: string;
  display_order?: number;
  is_primary?: boolean;
}

/**
 * Pure live-meeting agenda and attachment projector.
 * - Studio-managed agenda links project strictly from their pinned frozen approved snapshot
 *   (version + 64-hex sha256, rejecting conflicting aliases or unpinned/missing roots).
 * - Legacy non-Studio links and live temporary agendas preserve existing expansion & doc link behavior.
 */
export function projectLiveMeetingAgendasAndDocs(params: {
  meetingId: string;
  meetingAgendaLinks: readonly LiveMeetingAgendaLinkInput[];
  allAgendaItems: readonly AgendaSubmission[];
  agendaDocLinks: readonly LiveMeetingAgendaDocLinkInput[];
}): {
  agendaItems: LiveProjectedAgendaItem[];
  docLinks: LiveProjectedDocLink[];
  unavailableStudioAgendaIds: string[];
} {
  const { meetingId, meetingAgendaLinks, allAgendaItems, agendaDocLinks } = params;
  const links = meetingAgendaLinks
    .filter((l) => l.meeting_id === meetingId)
    .sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0));

  const agendaItems: LiveProjectedAgendaItem[] = [];
  const docLinks: LiveProjectedDocLink[] = [];
  const unavailableStudioAgendaIds: string[] = [];
  const emittedKeys = new Set<string>();
  const legacyItemKeys = new Set<string>();

  const resolveParentKey = (pid: string | undefined, pool: readonly AgendaSubmission[]): string | undefined => {
    if (!pid) return undefined;
    const p = pool.find((a) => a.id === pid || a.agenda_id === pid);
    return p ? (p.agenda_id ?? p.id) : pid;
  };

  const toLiveItem = (a: AgendaSubmission, pool: readonly AgendaSubmission[], levelOverride?: number): LiveProjectedAgendaItem => ({
    key: a.agenda_id ?? a.id,
    title: a.agenda_title,
    duration: parseInt(a.estimated_duration) || 15,
    purpose: a.purpose ?? "",
    presenter: (a as unknown as { presenter?: string }).presenter ?? "",
    level: levelOverride ?? a.agenda_level ?? 1,
    parentKey: resolveParentKey(a.parent_agenda_id, pool),
    description: a.description ?? "",
    owner: (a as unknown as { owner?: string }).owner ?? "",
  });

  if (links.length > 0) {
    for (const link of links) {
      const matchedRoot = allAgendaItems.find((a) => a.agenda_id === link.agenda_id || a.id === link.agenda_id);
      const hasAnyStudioPin =
        link.approved_version_no !== undefined ||
        link.approved_content_sha256 !== undefined ||
        link.snapshot_sha256 !== undefined;

      if (!matchedRoot) {
        if (hasAnyStudioPin) {
          unavailableStudioAgendaIds.push(link.agenda_id);
        }
        continue;
      }

      if (isStudioManagedAgendaTree(matchedRoot, allAgendaItems)) {
        const pinOptions: ApprovedVersionPinSelectionOptions = {
          pinnedVersionNo: link.approved_version_no ?? null,
          pinnedContentSha256: link.approved_content_sha256 ?? null,
          pinnedSnapshotSha256: link.snapshot_sha256 ?? null,
          requireBoundPin: true,
        };
        const bindCheck = selectBindableApprovedAgendaVersion(matchedRoot, undefined, pinOptions);
        if (!bindCheck.eligible || !bindCheck.candidate) {
          unavailableStudioAgendaIds.push(link.agenda_id);
          continue;
        }
        const projectedRoot = resolveMeetingProjectedAgendaRoot(matchedRoot, allAgendaItems, pinOptions);
        const outline = meetingAgendaOutline(matchedRoot, allAgendaItems, pinOptions);
        const snapPool = [projectedRoot, ...outline.map((o) => o.item)];
        const rootLive = toLiveItem(projectedRoot, snapPool, 1);
        if (!emittedKeys.has(rootLive.key)) {
          emittedKeys.add(rootLive.key);
          agendaItems.push(rootLive);
        }
        for (const entry of outline) {
          const childLive = toLiveItem(entry.item, snapPool, entry.level);
          if (!emittedKeys.has(childLive.key)) {
            emittedKeys.add(childLive.key);
            agendaItems.push(childLive);
          }
        }
        const snapAttachLinks = bindCheck.candidate.approvedSnapshot.attachment_links ?? [];
        const idToKey = new Map<string, string>();
        for (const item of snapPool) {
          const k = item.agenda_id ?? item.id;
          idToKey.set(item.id, k);
          if (item.agenda_id) idToKey.set(item.agenda_id, k);
        }
        snapAttachLinks.forEach((rawLink, idx) => {
          const rec = rawLink as {
            origin?: string;
            agenda_item_id?: string;
            agenda_id?: string;
            document_id?: string;
            document_version_id?: string;
            version_id?: string;
            display_order?: number;
            is_primary?: boolean;
          };
          if (rec.origin === "staged") return;
          const docId = typeof rec.document_id === "string" ? rec.document_id.trim() : "";
          if (!docId) return;
          const targetItemRaw = (rec.agenda_item_id || rec.agenda_id || projectedRoot.id).trim();
          const targetKey = idToKey.get(targetItemRaw) ?? rootLive.key;
          docLinks.push({
            agenda_id: targetKey,
            document_id: docId,
            document_version_id: (rec.document_version_id || rec.version_id || undefined),
            display_order: typeof rec.display_order === "number" ? rec.display_order : idx + 1,
            is_primary: Boolean(rec.is_primary),
          });
        });
        continue;
      }

      // Legacy non-Studio agenda: preserve recursive descendant expansion (depth <= 3)
      const collect = (id: string, depth: number) => {
        if (depth > 3) return;
        const item = allAgendaItems.find((a) => a.id === id || a.agenda_id === id);
        if (!item) return;
        const key = item.agenda_id ?? item.id;
        if (emittedKeys.has(key)) return;
        emittedKeys.add(key);
        legacyItemKeys.add(key);
        legacyItemKeys.add(item.id);
        agendaItems.push(toLiveItem(item, allAgendaItems));
        allAgendaItems
          .filter((c) => c.parent_agenda_id === item.id)
          .sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0))
          .forEach((c) => collect(c.id, depth + 1));
      };
      collect(matchedRoot.id, 1);
    }

    // Append any live temporary agendas attached directly to this meeting
    for (const temp of allAgendaItems.filter((a) => a.is_temporary && a.meeting_id === meetingId)) {
      const key = temp.agenda_id ?? temp.id;
      if (!emittedKeys.has(key)) {
        emittedKeys.add(key);
        legacyItemKeys.add(key);
        legacyItemKeys.add(temp.id);
        agendaItems.push(toLiveItem(temp, allAgendaItems));
      }
    }
  } else {
    // Fallback when no meetingAgendaLinks exist: direct meeting_id filter (skip unpinned Studio roots unless temporary)
    const fromReg = allAgendaItems.filter(
      (a) =>
        a.meeting_id === meetingId &&
        (a.is_temporary || !isStudioManagedAgendaTree(a, allAgendaItems)),
    );
    for (const item of fromReg) {
      const key = item.agenda_id ?? item.id;
      if (!emittedKeys.has(key)) {
        emittedKeys.add(key);
        legacyItemKeys.add(key);
        legacyItemKeys.add(item.id);
        agendaItems.push(toLiveItem(item, allAgendaItems));
      }
    }
  }

  for (const dl of agendaDocLinks) {
    if (legacyItemKeys.has(dl.agenda_id)) {
      docLinks.push({
        agenda_id: dl.agenda_id,
        document_id: dl.document_id,
        document_version_id: dl.document_version_id,
        display_order: dl.display_order ?? 0,
        is_primary: dl.is_primary,
      });
    }
  }

  return { agendaItems, docLinks, unavailableStudioAgendaIds };
}

