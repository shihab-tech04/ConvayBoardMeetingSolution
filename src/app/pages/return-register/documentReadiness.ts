// Read-only meeting-scoped material projection. A metadata reference is NOT
// proof of a successful download, a document grant, or an approved policy.
import type { AgendaSubmission } from "../../data/boardMeetingData";
import { selectBindableApprovedAgendaVersion } from "../../components/agenda/studio/agendaLifecycleIntegration";
import { isStudioManagedAgendaTree } from "../../components/agenda/studio/agendaValidationAndReadiness";

type Agenda = { id: string; agenda_id: string; parent_agenda_id?: string } & Partial<AgendaSubmission>;
type AgendaLink = {
  meeting_id: string;
  agenda_id: string;
  approved_version_no?: number;
  approved_content_sha256?: string;
  snapshot_sha256?: string;
};
type MeetingDoc = { id: string; meeting_id: string; document_id: string; version: string; document_version_id?: string; source: "agenda" | "additional"; source_agenda_id?: string; display_order: number };
type AgendaDoc = { id: string; agenda_id: string; document_id: string; document_version_id?: string };
type Document = { id: string; doc_id: string; doc_name: string; version: string; related_meeting: string; related_agenda: string; current_version_id?: string; original_file_ref?: string; content_body?: string };
type Version = { id: string; version_id: string; document_id: string; version_number: string; content_ref?: string; original_file_ref?: string };
export type ReadinessMaterial = { key: string; documentId: string; title: string; source: string; version: string; inSnapshot: boolean; status: "reference_present" | "missing_content" | "unavailable_document" | "unavailable_version" };
const nonempty = (s: string | undefined) => Boolean(s?.trim());
export function readDocumentReadiness(meetingId: string, agendas: readonly Agenda[], agendaLinks: readonly AgendaLink[], meetingDocs: readonly MeetingDoc[], agendaDocs: readonly AgendaDoc[], documents: readonly Document[], versions: readonly Version[], activeTenantId?: string | null) {
  const normalizedTenant = activeTenantId?.trim() || null;
  const meetingLinks = agendaLinks.filter(l => l.meeting_id === meetingId);
  const legacyAgendaIds = new Set<string>();
  const blockedStudioAgendaIds = new Set<string>();
  const studioSnapshotAgendaDocs: Array<{ document_id: string; document_version_id?: string }> = [];
  const studioUnavailableEntries: ReadinessMaterial[] = [];

  const pushUnavailableStudioRow = (keyToken: string, documentId: string, title: string, source: string, version = "Unavailable") => {
    studioUnavailableEntries.push({
      key: JSON.stringify(["studio_unavailable", keyToken, documentId, version]),
      documentId,
      title,
      source,
      version,
      inSnapshot: false,
      status: "unavailable_document",
    });
  };

  for (const link of meetingLinks) {
    const matchedRoot = agendas.find(a => a.id === link.agenda_id || a.agenda_id === link.agenda_id);
    const hasAnyStudioPinField =
      link.approved_version_no !== undefined ||
      link.approved_content_sha256 !== undefined ||
      link.snapshot_sha256 !== undefined;
    const isMatchedStudioTree = Boolean(
      matchedRoot &&
        isStudioManagedAgendaTree(matchedRoot as AgendaSubmission, agendas as readonly AgendaSubmission[]),
    );

    if (hasAnyStudioPinField || isMatchedStudioTree) {
      blockedStudioAgendaIds.add(link.agenda_id);
      if (matchedRoot) {
        blockedStudioAgendaIds.add(matchedRoot.id);
        if (matchedRoot.agenda_id) blockedStudioAgendaIds.add(matchedRoot.agenda_id);
      }

      // Missing/denied root OR pinned link whose root was stripped of agenda_studio metadata must fail closed
      // and NEVER fall through to legacy mutable lookups or leak mutable draft titles.
      if (!matchedRoot || !isMatchedStudioTree) {
        pushUnavailableStudioRow(
          `missing_studio_authority_${link.agenda_id}`,
          link.agenda_id,
          "Agenda material unavailable",
          "Studio agenda snapshot — version authority unavailable",
          link.approved_version_no !== undefined ? `v${link.approved_version_no}` : "Unavailable",
        );
        continue;
      }

      const pinnedVer = link.approved_version_no;
      const contentSha = typeof link.approved_content_sha256 === "string" ? link.approved_content_sha256.trim() : "";
      const snapSha = typeof link.snapshot_sha256 === "string" ? link.snapshot_sha256.trim() : "";
      if (contentSha && snapSha && contentSha.toLowerCase() !== snapSha.toLowerCase()) {
        pushUnavailableStudioRow(
          `conflicting_hash_${link.agenda_id}`,
          link.agenda_id,
          "Agenda material unavailable",
          "Studio agenda snapshot — conflicting content hash pin",
          pinnedVer !== undefined ? `v${pinnedVer}` : "Unavailable",
        );
        continue;
      }
      const pinnedSha = contentSha || snapSha;
      const hasValidPins =
        pinnedVer !== undefined &&
        Number.isInteger(pinnedVer) &&
        pinnedVer >= 1 &&
        /^[0-9a-f]{64}$/i.test(pinnedSha);
      if (!hasValidPins) {
        pushUnavailableStudioRow(
          `unpinned_${link.agenda_id}`,
          link.agenda_id,
          "Agenda material unavailable",
          "Studio agenda snapshot — unpinned or incomplete version pin",
          pinnedVer !== undefined ? `v${pinnedVer}` : "Unpinned",
        );
        continue;
      }
      const bindCheck = selectBindableApprovedAgendaVersion(
        matchedRoot as AgendaSubmission,
        undefined,
        {
          pinnedVersionNo: pinnedVer,
          pinnedContentSha256: contentSha || undefined,
          pinnedSnapshotSha256: snapSha || undefined,
          requireBoundPin: true,
        },
      );
      if (!bindCheck.eligible || !bindCheck.candidate) {
        pushUnavailableStudioRow(
          `invalid_snapshot_${link.agenda_id}_v${pinnedVer}`,
          link.agenda_id,
          "Agenda material unavailable",
          "Studio agenda snapshot — pinned approved version unavailable",
          `v${pinnedVer}`,
        );
        continue;
      }
      const snapLinks = bindCheck.candidate.approvedSnapshot.attachment_links ?? [];
      for (let sIdx = 0; sIdx < snapLinks.length; sIdx += 1) {
        const rec = snapLinks[sIdx] as {
          origin?: string;
          document_id?: string;
          document_version_id?: string;
          version_id?: string;
          upload_id?: string;
        };
        const docId = typeof rec.document_id === "string" ? rec.document_id.trim() : "";
        const verId = (rec.document_version_id || rec.version_id || "").trim();
        if (rec.origin === "staged" && (!docId || !verId)) {
          const stagedId = rec.upload_id || docId || `${link.agenda_id}-staged-${sIdx + 1}`;
          pushUnavailableStudioRow(
            `staged_${link.agenda_id}_${stagedId}`,
            stagedId,
            "Staged attachment unavailable",
            "Studio agenda snapshot — staged attachment not published to Library",
            "Unpublished",
          );
          continue;
        }
        if (!docId) continue;
        studioSnapshotAgendaDocs.push({
          document_id: docId,
          document_version_id: verId || undefined,
        });
      }
    } else {
      legacyAgendaIds.add(link.agenda_id);
    }
  }

  // Expand blocked Studio agenda IDs to all descendants so legacy metadata fallback can never expose draft children
  for (const a of agendas) {
    if (isStudioManagedAgendaTree(a as AgendaSubmission, agendas as readonly AgendaSubmission[])) {
      blockedStudioAgendaIds.add(a.id);
      if (a.agenda_id) blockedStudioAgendaIds.add(a.agenda_id);
    }
  }
  let blockedChanged = true;
  while (blockedChanged) {
    blockedChanged = false;
    for (const a of agendas) {
      if (
        blockedStudioAgendaIds.has(a.id) ||
        blockedStudioAgendaIds.has(a.agenda_id) ||
        (a.parent_agenda_id && blockedStudioAgendaIds.has(a.parent_agenda_id))
      ) {
        for (const id of [a.id, a.agenda_id]) {
          if (id && !blockedStudioAgendaIds.has(id)) {
            blockedStudioAgendaIds.add(id);
            blockedChanged = true;
          }
        }
      }
    }
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const a of agendas) {
      if (blockedStudioAgendaIds.has(a.id) || blockedStudioAgendaIds.has(a.agenda_id)) continue;
      if (legacyAgendaIds.has(a.id) || legacyAgendaIds.has(a.agenda_id) || (a.parent_agenda_id && legacyAgendaIds.has(a.parent_agenda_id))) {
        for (const id of [a.id, a.agenda_id]) if (id && !legacyAgendaIds.has(id)) { legacyAgendaIds.add(id); changed = true; }
      }
    }
  }
  const result: ReadinessMaterial[] = [];
  const seen = new Set<string>();
  const snapshotDocs = new Set<string>();
  const snapshotDocVersions = new Set<string>();
  const uniqueDocument = (id: string) => {
    const matches = documents.filter(d => d.id === id || d.doc_id === id);
    return matches.length === 1 ? matches[0] : undefined;
  };
  const canonical = (id: string) => uniqueDocument(id)?.doc_id || id;
  const resolveCanonicalVersionKey = (docIdRaw: string, versionNumber?: string, versionId?: string): string => {
    const doc = uniqueDocument(docIdRaw);
    const docId = doc?.doc_id || docIdRaw;
    const docVersions = doc ? versions.filter(v => v.document_id === doc.id || v.document_id === doc.doc_id) : [];
    const matchesId = (v: Version, id: string) => v.id === id || v.version_id === id;
    const currentPointer = doc?.current_version_id;
    const claimsCurrent = Boolean(doc && (!versionNumber || versionNumber === doc.version));
    const target = versionId ? docVersions.filter(v => matchesId(v, versionId))
      : currentPointer && claimsCurrent ? docVersions.filter(v => matchesId(v, currentPointer))
      : versionNumber ? docVersions.filter(v => v.version_number === versionNumber)
      : docVersions.filter(v => v.version_number === doc?.version);
    const resolved = target.length === 1 ? target[0] : undefined;
    const verToken = resolved?.version_id || resolved?.id || versionId || versionNumber || doc?.version || "Unspecified";
    return JSON.stringify([docId, verToken]);
  };
  const add = (
    id: string,
    source: string,
    inSnapshot: boolean,
    versionNumber?: string,
    versionId?: string,
    fromStudioSnapshot = false,
  ) => {
    const doc = uniqueDocument(id);
    const docId = doc?.doc_id || id;
    const isStrictPinned = Boolean(fromStudioSnapshot || versionId);
    const docTenant =
      doc && typeof (doc as { tenant_id?: string | null }).tenant_id === "string"
        ? (doc as { tenant_id?: string | null }).tenant_id!.trim() || null
        : null;
    const tenantUnauthorized = Boolean(
      doc &&
        normalizedTenant &&
        (fromStudioSnapshot ? !docTenant || docTenant !== normalizedTenant : docTenant !== null && docTenant !== normalizedTenant),
    );
    const docVersions = doc && !tenantUnauthorized
      ? versions.filter(v => v.document_id === doc.id || v.document_id === doc.doc_id)
      : [];
    // Resolve the exact saved pin first. A version label is never a replacement for a pin.
    const matchesId = (v: Version, id: string) => v.id === id || v.version_id === id;
    const label = versionNumber || versionId || (!tenantUnauthorized ? doc?.version : undefined) || "Unspecified";
    const currentPointer = doc?.current_version_id?.trim() || undefined;
    const claimsCurrent = Boolean(doc && (!versionNumber || versionNumber === doc.version));
    const target = versionId ? docVersions.filter(v => matchesId(v, versionId))
      : currentPointer && claimsCurrent ? docVersions.filter(v => matchesId(v, currentPointer))
      : versionNumber ? docVersions.filter(v => v.version_number === versionNumber)
      : docVersions.filter(v => v.version_number === doc?.version);
    const version = target.length === 1 ? target[0] : undefined;
    const versionTenant =
      version && typeof (version as { tenant_id?: string | null }).tenant_id === "string"
        ? (version as { tenant_id?: string | null }).tenant_id!.trim() || null
        : null;
    const versionTenantUnauthorized = Boolean(
      version &&
        normalizedTenant &&
        versionTenant !== null &&
        versionTenant !== normalizedTenant,
    );
    const expectedLabel = versionNumber || (!versionId ? doc?.version : undefined);
    const requiresExact = Boolean(isStrictPinned || (currentPointer && claimsCurrent) || (versionNumber && !claimsCurrent));
    const invalidVersion =
      versionTenantUnauthorized ||
      (fromStudioSnapshot && !versionId) ||
      target.length > 1 ||
      (requiresExact && !version) ||
      Boolean(version && expectedLabel && version.version_number !== expectedLabel);
    const resolvedLabel = version?.version_number || label;
    const key = JSON.stringify([docId, versionId || version?.version_id || version?.id || resolvedLabel, versionNumber || resolvedLabel, inSnapshot]);
    if (seen.has(key)) return;
    seen.add(key);
    // Current document-level bytes/ref may satisfy ONLY non-Studio links pointing to the
    // unique matching current version (including canonical row/version aliases) or legacy unpinned docs
    // without a current pointer. Strict Studio frozen links NEVER borrow mutable root content.
    const uniqueCurrentPointer = Boolean(
      currentPointer && docVersions.filter(v => matchesId(v, currentPointer)).length === 1,
    );
    const current = Boolean(
      !fromStudioSnapshot &&
      doc &&
      !tenantUnauthorized &&
      !invalidVersion &&
      (version
        ? version.version_number === doc.version &&
          (currentPointer ? uniqueCurrentPointer && matchesId(version, currentPointer) : !versionId)
        : !currentPointer && !versionId && claimsCurrent),
    );
    const versionBody =
      version && typeof (version as { content_body?: string }).content_body === "string"
        ? (version as { content_body?: string }).content_body
        : undefined;
    const hasSafeRef = (value?: string) => {
      if (!nonempty(value)) return false;
      const trimmed = value!.trim();
      if (/^(?:javascript|data|vbscript|blob):/i.test(trimmed)) return false;
      if (trimmed.includes("..")) return false;
      return true;
    };
    const hasVersionContentRef = Boolean(
      version &&
        (hasSafeRef(version.content_ref) || hasSafeRef(version.original_file_ref) || nonempty(versionBody)),
    );
    let status: ReadinessMaterial["status"];
    if (!doc || tenantUnauthorized) status = "unavailable_document";
    else if (invalidVersion) status = "unavailable_version";
    else if (hasVersionContentRef || (current && (hasSafeRef(doc.original_file_ref) || nonempty(doc.content_body)))) status = "reference_present";
    else status = "missing_content";
    const safeTitle =
      tenantUnauthorized || (fromStudioSnapshot && (status === "unavailable_document" || status === "unavailable_version"))
        ? "Document unavailable"
        : doc?.doc_name || id;
    result.push({
      key,
      documentId: docId,
      title: safeTitle,
      source,
      version: invalidVersion ? label : resolvedLabel,
      inSnapshot,
      status,
    });
  };
  for (const link of meetingDocs.filter(l => l.meeting_id === meetingId).sort((a,b) => a.display_order-b.display_order)) {
    snapshotDocs.add(canonical(link.document_id));
    snapshotDocVersions.add(resolveCanonicalVersionKey(link.document_id, link.version, link.document_version_id));
    add(link.document_id, link.source === "agenda" ? "Meeting agenda" : "Additional meeting document", true, link.version, link.document_version_id, false);
  }
  for (const link of studioSnapshotAgendaDocs) {
    // Studio frozen snapshot links dedupe by exact (documentId, resolvedVersionKey) so version mismatches are surfaced.
    const exactKey = resolveCanonicalVersionKey(link.document_id, undefined, link.document_version_id);
    if (!snapshotDocVersions.has(exactKey)) {
      add(link.document_id, "Agenda reference — not in saved meeting links", false, undefined, link.document_version_id, true);
    }
  }
  for (const entry of studioUnavailableEntries) {
    if (!seen.has(entry.key)) {
      seen.add(entry.key);
      result.push(entry);
    }
  }
  for (const link of agendaDocs.filter(l => legacyAgendaIds.has(l.agenda_id) && !blockedStudioAgendaIds.has(l.agenda_id))) {
    if (!snapshotDocs.has(canonical(link.document_id))) add(link.document_id, "Agenda reference — not in saved meeting links", false, undefined, link.document_version_id);
  }
  // Legacy metadata is a reference only, not proof of an attached meeting document.
  // Never expose documents tied to Studio-managed or Studio-pinned agendas through legacy fallback.
  for (const doc of documents.filter(d => {
    if (d.related_agenda && blockedStudioAgendaIds.has(d.related_agenda)) return false;
    return d.related_meeting === meetingId || (d.related_agenda && legacyAgendaIds.has(d.related_agenda));
  })) {
    if (!result.some(m => m.documentId === doc.doc_id)) add(doc.doc_id, "Legacy reference — not in saved meeting links", false);
  }
  return result;
}
export function materialStatusLabel(status: ReadinessMaterial["status"]) {
  return {reference_present:"Content reference present — access unverified",missing_content:"No content reference",unavailable_document:"Document unavailable to this account",unavailable_version:"Selected version unavailable to this account"}[status];
}
