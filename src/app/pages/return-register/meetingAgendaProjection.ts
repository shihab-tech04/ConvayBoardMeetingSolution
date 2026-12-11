import type { AgendaSubmission, BoardDocument, DocumentVersion } from "../../data/boardMeetingData";
import { resolvePinnedAgendaPreview } from "../../components/agenda/agendaAttachmentVersions";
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
  /** True when the link came from a frozen Studio snapshot (exact version pin required). */
  from_studio_snapshot?: boolean;
  /** True when an unpublished staged attachment appeared in a frozen snapshot. */
  unpublished_staged?: boolean;
  staged_upload_id?: string;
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

export interface LiveResolvedDocumentEntry {
  key: string;
  agendaId: string;
  documentId: string;
  versionId?: string;
  versionLabel: string;
  title: string;
  docType: string;
  confidentiality: string;
  isPrimary: boolean;
  available: boolean;
  unavailableReason?: string;
  /** Safe immutable projection of the document pinned to this exact version (never relabels latest bytes). */
  doc: BoardDocument | null;
  inlineBody?: string;
  contentRef?: string;
  isCurrentVersion: boolean;
  /** Distinguishes metadata-only version record from verified inline/referenced version bytes. */
  hasVersionMetadata: boolean;
  contentProofState: "inline_verified" | "ref_present_unverified" | "unavailable";
}

/**
 * Pure live-meeting agenda and attachment projector.
 * - Any link carrying a Studio pin OR targeting a Studio-managed agenda root MUST resolve strictly
 *   from its pinned frozen approved snapshot (version + 64-hex sha256, rejecting stripped metadata,
 *   conflicting aliases, tenant mismatch, missing roots, or unknown attachment anchors).
 * - Legacy non-Studio links (without Studio pin fields or Studio metadata) and live temporary agendas
 *   preserve existing expansion & doc link behavior.
 */
export function projectLiveMeetingAgendasAndDocs(params: {
  meetingId: string;
  meetingAgendaLinks: readonly LiveMeetingAgendaLinkInput[];
  allAgendaItems: readonly AgendaSubmission[];
  agendaDocLinks: readonly LiveMeetingAgendaDocLinkInput[];
  activeTenantId?: string | null;
}): {
  agendaItems: LiveProjectedAgendaItem[];
  docLinks: LiveProjectedDocLink[];
  unavailableStudioAgendaIds: string[];
} {
  const { meetingId, meetingAgendaLinks, allAgendaItems, agendaDocLinks, activeTenantId } = params;
  const links = meetingAgendaLinks
    .filter((l) => l.meeting_id === meetingId)
    .sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0));

  const agendaItems: LiveProjectedAgendaItem[] = [];
  const docLinks: LiveProjectedDocLink[] = [];
  const unavailableStudioAgendaIds: string[] = [];
  const emittedKeys = new Set<string>();
  const legacyItemKeys = new Set<string>();
  const normalizedActiveTenant = activeTenantId?.trim() || null;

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
      const isStudioTree = Boolean(
        matchedRoot && isStudioManagedAgendaTree(matchedRoot, allAgendaItems),
      );

      // Classify as Studio whenever a Studio pin is present OR root has Studio authority.
      // Missing root, stripped metadata, or tenant mismatch MUST fail closed and NEVER fall into legacy.
      if (hasAnyStudioPin || isStudioTree) {
        if (!matchedRoot || !isStudioTree) {
          unavailableStudioAgendaIds.push(link.agenda_id);
          continue;
        }
        const rootTenant =
          typeof (matchedRoot as { tenant_id?: unknown }).tenant_id === "string"
            ? String((matchedRoot as { tenant_id?: unknown }).tenant_id).trim()
            : null;
        if (normalizedActiveTenant && rootTenant && rootTenant !== normalizedActiveTenant) {
          unavailableStudioAgendaIds.push(link.agenda_id);
          continue;
        }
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
        const snapTenant =
          typeof (bindCheck.candidate.approvedSnapshot as { tenant_id?: unknown }).tenant_id === "string"
            ? String((bindCheck.candidate.approvedSnapshot as { tenant_id?: unknown }).tenant_id).trim()
            : null;
        if (normalizedActiveTenant && snapTenant && snapTenant !== normalizedActiveTenant) {
          unavailableStudioAgendaIds.push(link.agenda_id);
          continue;
        }

        const projectedRoot = resolveMeetingProjectedAgendaRoot(matchedRoot, allAgendaItems, pinOptions);
        const outline = meetingAgendaOutline(matchedRoot, allAgendaItems, pinOptions);
        const snapPool = [projectedRoot, ...outline.map((o) => o.item)];
        const rootLive = toLiveItem(projectedRoot, snapPool, 1);

        const idToKey = new Map<string, string>();
        for (const item of snapPool) {
          const k = item.agenda_id ?? item.id;
          idToKey.set(item.id, k);
          if (item.agenda_id) idToKey.set(item.agenda_id, k);
        }

        // Validate every attachment anchor BEFORE emitting this snapshot.
        // Unknown attachment anchor MUST reject the inconsistent snapshot instead of falling back to root.
        const snapAttachLinks = bindCheck.candidate.approvedSnapshot.attachment_links ?? [];
        const stagedDocLinksForSnapshot: LiveProjectedDocLink[] = [];
        let snapshotConsistent = true;
        for (let idx = 0; idx < snapAttachLinks.length; idx += 1) {
          const rec = snapAttachLinks[idx] as {
            origin?: string;
            agenda_item_id?: string;
            agenda_id?: string;
            document_id?: string;
            document_version_id?: string;
            version_id?: string;
            upload_id?: string;
            display_order?: number;
            is_primary?: boolean;
          };
          const rawAnchor = (rec.agenda_item_id || rec.agenda_id || "").trim();
          const targetKey = rawAnchor ? idToKey.get(rawAnchor) : undefined;
          if (!targetKey) {
            snapshotConsistent = false;
            break;
          }
          const docId = typeof rec.document_id === "string" ? rec.document_id.trim() : "";
          const verId = (rec.document_version_id || rec.version_id || "").trim();
          if (rec.origin === "staged" && (!docId || !verId)) {
            stagedDocLinksForSnapshot.push({
              agenda_id: targetKey,
              document_id: rec.upload_id || docId || `${link.agenda_id}-staged-${idx + 1}`,
              display_order: typeof rec.display_order === "number" ? rec.display_order : idx + 1,
              is_primary: Boolean(rec.is_primary),
              from_studio_snapshot: true,
              unpublished_staged: true,
              staged_upload_id: rec.upload_id,
            });
            continue;
          }
          if (!docId) {
            snapshotConsistent = false;
            break;
          }
          stagedDocLinksForSnapshot.push({
            agenda_id: targetKey,
            document_id: docId,
            document_version_id: verId || undefined,
            display_order: typeof rec.display_order === "number" ? rec.display_order : idx + 1,
            is_primary: Boolean(rec.is_primary),
            from_studio_snapshot: true,
          });
        }

        if (!snapshotConsistent) {
          unavailableStudioAgendaIds.push(link.agenda_id);
          continue;
        }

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
        docLinks.push(...stagedDocLinksForSnapshot);
        continue;
      }

      if (!matchedRoot) continue;

      // Legacy non-Studio agenda (no Studio pin fields and no Studio metadata):
      // preserve recursive descendant expansion (depth <= 3)
      const collect = (id: string, depth: number) => {
        if (depth > 3) return;
        const item = allAgendaItems.find((a) => a.id === id || a.agenda_id === id);
        if (!item || isStudioManagedAgendaTree(item, allAgendaItems)) return;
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
    // Fallback when no meetingAgendaLinks exist: direct meeting_id filter (skip Studio roots unless temporary)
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
        from_studio_snapshot: false,
      });
    }
  }

  return { agendaItems, docLinks, unavailableStudioAgendaIds };
}

function isSafeVersionContentRef(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("javascript:") ||
    lower.startsWith("data:") ||
    lower.startsWith("vbscript:") ||
    lower.startsWith("blob:") ||
    trimmed.includes("..")
  ) {
    return false;
  }
  return true;
}

/**
 * Resolves live-meeting document links strictly to their pinned exact document+version identity.
 * - Dedupes by exact (documentId, resolvedVersionKey) so multiple versions of the same document stay distinct.
 * - Requires authoritative tenant and ACL scope for Studio/version-pinned documents (fails closed with zero title leak).
 * - Never substitutes mutable root doc.content_body or doc.original_file_ref for ANY version-pinned link,
 *   even when the pin matches the latest/current version or when current_version_id is missing.
 * - Separates metadata-only version presence from verified retrievable version content proof.
 * - Fails closed with explicit unavailable state for missing doc, missing/ambiguous version pin,
 *   unpublished staged attachment, invalid ref, denied access, or missing/mismatched tenant.
 */
export function resolveLiveMeetingDocumentSnapshots(params: {
  docLinks: readonly LiveProjectedDocLink[];
  allDocuments: readonly BoardDocument[];
  allVersions: readonly DocumentVersion[];
  activeTenantId?: string | null;
  filterAgendaKey?: string;
  authorizedAccess?: boolean;
  authorizedDocumentIds?: ReadonlySet<string>;
}): LiveResolvedDocumentEntry[] {
  const {
    docLinks,
    allDocuments,
    allVersions,
    activeTenantId,
    filterAgendaKey,
    authorizedAccess = true,
    authorizedDocumentIds,
  } = params;
  const normalizedTenant = activeTenantId?.trim() || null;
  const filtered = (filterAgendaKey
    ? docLinks.filter((l) => l.agenda_id === filterAgendaKey)
    : docLinks
  ).slice().sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0));

  const seen = new Set<string>();
  const resolved: LiveResolvedDocumentEntry[] = [];

  for (const link of filtered) {
    if (link.unpublished_staged) {
      const key = `staged:${link.staged_upload_id || link.document_id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      resolved.push({
        key,
        agendaId: link.agenda_id,
        documentId: link.document_id,
        versionLabel: "Unpublished",
        title: "Staged attachment unavailable",
        docType: "Staged attachment",
        confidentiality: "Restricted",
        isPrimary: Boolean(link.is_primary),
        available: false,
        unavailableReason: "Staged attachment has not been published to the Document Library.",
        doc: null,
        isCurrentVersion: false,
        hasVersionMetadata: false,
        contentProofState: "unavailable",
      });
      continue;
    }

    const docMatches = allDocuments.filter(
      (d) => d.id === link.document_id || d.doc_id === link.document_id,
    );
    const doc = docMatches.length === 1 ? docMatches[0] : undefined;
    const docTenant =
      doc && typeof (doc as { tenant_id?: unknown }).tenant_id === "string"
        ? String((doc as { tenant_id?: unknown }).tenant_id).trim() || null
        : null;

    const pinnedVersionId = link.document_version_id?.trim() || undefined;
    const isStrictPinnedLink = Boolean(link.from_studio_snapshot || pinnedVersionId);
    const canonicalDocId = doc?.doc_id || doc?.id || link.document_id;
    const dedupKey = JSON.stringify([canonicalDocId, pinnedVersionId || doc?.current_version_id || doc?.version || "unpinned"]);
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const missingAuthoritativeTenant = isStrictPinnedLink && (!normalizedTenant || !docTenant);
    const tenantMismatch = Boolean(normalizedTenant && docTenant && docTenant !== normalizedTenant);
    const accessDenied =
      !authorizedAccess ||
      Boolean(
        authorizedDocumentIds &&
          (!doc || (!authorizedDocumentIds.has(canonicalDocId) && !authorizedDocumentIds.has(doc.id))),
      );

    if (!doc || accessDenied || missingAuthoritativeTenant || tenantMismatch) {
      resolved.push({
        key: dedupKey,
        agendaId: link.agenda_id,
        documentId: link.document_id,
        versionId: pinnedVersionId,
        versionLabel: pinnedVersionId || "Unavailable",
        title: "Document unavailable",
        docType: "Document",
        confidentiality: "Restricted",
        isPrimary: Boolean(link.is_primary),
        available: false,
        unavailableReason: accessDenied
          ? "Document access is not authorized for this account."
          : tenantMismatch
            ? "Document belongs to another tenant and cannot be displayed."
            : missingAuthoritativeTenant
              ? "Authoritative tenant scope is missing for this pinned document."
              : "Document unavailable to this account.",
        doc: null,
        isCurrentVersion: false,
        hasVersionMetadata: false,
        contentProofState: "unavailable",
      });
      continue;
    }

    const docName = doc.doc_name ?? doc.file_name ?? doc.id;
    const docType = doc.doc_type ?? "Document";
    const confidentiality = doc.confidentiality ?? "Confidential";

    // Studio snapshot links & any version-pinned links ALWAYS require an exact resolvable version pin
    // and version-specific content proof (never substituting mutable root body even for latest version).
    if (isStrictPinnedLink) {
      if (!pinnedVersionId) {
        resolved.push({
          key: dedupKey,
          agendaId: link.agenda_id,
          documentId: canonicalDocId,
          versionLabel: "Unpinned",
          title: "Document unavailable",
          docType: "Document",
          confidentiality: "Restricted",
          isPrimary: Boolean(link.is_primary),
          available: false,
          unavailableReason: "Pinned document version ID is missing from the frozen agenda snapshot.",
          doc: null,
          isCurrentVersion: false,
          hasVersionMetadata: false,
          contentProofState: "unavailable",
        });
        continue;
      }

      const matchedVersion = resolvePinnedAgendaPreview(doc, pinnedVersionId, allVersions);
      if (!matchedVersion) {
        resolved.push({
          key: dedupKey,
          agendaId: link.agenda_id,
          documentId: canonicalDocId,
          versionId: pinnedVersionId,
          versionLabel: pinnedVersionId,
          title: "Document unavailable",
          docType: "Document",
          confidentiality: "Restricted",
          isPrimary: Boolean(link.is_primary),
          available: false,
          unavailableReason: "Selected document version is unavailable to this account.",
          doc: null,
          isCurrentVersion: false,
          hasVersionMetadata: false,
          contentProofState: "unavailable",
        });
        continue;
      }

      const versionTenant =
        typeof (matchedVersion as { tenant_id?: unknown }).tenant_id === "string"
          ? String((matchedVersion as { tenant_id?: unknown }).tenant_id).trim() || null
          : null;
      if (normalizedTenant && versionTenant && versionTenant !== normalizedTenant) {
        resolved.push({
          key: dedupKey,
          agendaId: link.agenda_id,
          documentId: canonicalDocId,
          versionId: pinnedVersionId,
          versionLabel: "Unavailable",
          title: "Document unavailable",
          docType: "Document",
          confidentiality: "Restricted",
          isPrimary: Boolean(link.is_primary),
          available: false,
          unavailableReason: "Document version belongs to another tenant and cannot be displayed.",
          doc: null,
          isCurrentVersion: false,
          hasVersionMetadata: false,
          contentProofState: "unavailable",
        });
        continue;
      }

      const resolvedVersionId = matchedVersion.version_id || matchedVersion.id;
      const hasExplicitCurrentPointer = Boolean(
        typeof doc.current_version_id === "string" && doc.current_version_id.trim().length > 0,
      );
      const isCurrentVersion = Boolean(
        hasExplicitCurrentPointer &&
          matchedVersion.version_number === doc.version &&
          (doc.current_version_id === matchedVersion.id ||
            doc.current_version_id === matchedVersion.version_id),
      );

      const rawVersionBody = (matchedVersion as DocumentVersion & { content_body?: unknown }).content_body;
      const versionBody =
        typeof rawVersionBody === "string" && rawVersionBody.trim().length > 0
          ? rawVersionBody
          : undefined;
      const rawVersionRef = matchedVersion.content_ref || matchedVersion.original_file_ref;
      const hasRawRef = typeof rawVersionRef === "string" && rawVersionRef.trim().length > 0;
      const versionRef = isSafeVersionContentRef(rawVersionRef) ? rawVersionRef.trim() : undefined;

      // Never substitute mutable root doc.content_body or doc.original_file_ref for ANY pinned version,
      // even when the pin matches the latest/current version or when current_version_id is missing.
      const contentProofState: LiveResolvedDocumentEntry["contentProofState"] = versionBody
        ? "inline_verified"
        : versionRef
          ? "ref_present_unverified"
          : "unavailable";
      const hasVerifiedVersionProof = contentProofState !== "unavailable";

      const pinnedDocProjection: BoardDocument = {
        ...doc,
        version: matchedVersion.version_number,
        content_body: versionBody ?? "",
        original_file_ref: versionRef,
      };

      resolved.push({
        key: dedupKey,
        agendaId: link.agenda_id,
        documentId: canonicalDocId,
        versionId: resolvedVersionId,
        versionLabel: matchedVersion.version_number,
        title: docName,
        docType,
        confidentiality,
        isPrimary: Boolean(link.is_primary),
        available: hasVerifiedVersionProof,
        unavailableReason: hasVerifiedVersionProof
          ? undefined
          : hasRawRef
            ? "Pinned document version reference is invalid or unsafe."
            : "Pinned version lacks verified immutable content; mutable document body is never substituted.",
        doc: hasVerifiedVersionProof ? pinnedDocProjection : null,
        inlineBody: versionBody,
        contentRef: versionRef,
        isCurrentVersion,
        hasVersionMetadata: true,
        contentProofState,
      });
      continue;
    }

    // Legacy unpinned document link (non-Studio agenda only)
    const matchedCurrent = doc.current_version_id
      ? resolvePinnedAgendaPreview(doc, doc.current_version_id, allVersions)
      : undefined;
    const rawCurrentRef =
      matchedCurrent?.content_ref ||
      matchedCurrent?.original_file_ref ||
      doc.original_file_ref;
    const safeCurrentRef = isSafeVersionContentRef(rawCurrentRef) ? rawCurrentRef.trim() : undefined;
    const inlineBody =
      typeof doc.content_body === "string" && doc.content_body.trim().length > 0
        ? doc.content_body
        : undefined;
    const contentProofState: LiveResolvedDocumentEntry["contentProofState"] = inlineBody
      ? "inline_verified"
      : safeCurrentRef
        ? "ref_present_unverified"
        : "unavailable";
    resolved.push({
      key: dedupKey,
      agendaId: link.agenda_id,
      documentId: canonicalDocId,
      versionId: matchedCurrent ? (matchedCurrent.version_id || matchedCurrent.id) : doc.current_version_id,
      versionLabel: matchedCurrent?.version_number || doc.version || "1.0",
      title: docName,
      docType,
      confidentiality,
      isPrimary: Boolean(link.is_primary),
      available: true,
      doc,
      inlineBody,
      contentRef: safeCurrentRef ?? inlineBody,
      isCurrentVersion: true,
      hasVersionMetadata: Boolean(matchedCurrent),
      contentProofState,
    });
  }

  return resolved;
}

