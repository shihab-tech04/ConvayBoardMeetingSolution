import type { AgendaDocumentLink, BoardDocument, DocumentVersion } from "../../../data/boardMeetingData";
import { formatAgendaDocumentVersion, resolvePinnedAgendaPreview } from "../agendaAttachmentVersions";
import type { AgendaAttachmentProjection, AgendaStagedAttachmentLink } from "./agendaStudioTypes";

type ReviewAttachment =
  | { kind: "staged"; itemId: string; linkId: string; fileName: string; staged: AgendaStagedAttachmentLink }
  | { kind: "library"; itemId: string; linkId: string; fileName: string; link: AgendaDocumentLink; versionLabel: string; mimeType?: string };

const text = (value: unknown): string => typeof value === "string" ? value.trim() : "";

/** Frozen snapshots contain both library links and private uploads in one array. */
export function projectAgendaReviewAttachments(
  rawLinks: readonly unknown[],
  stagedLinks: readonly AgendaStagedAttachmentLink[],
  itemIds: ReadonlySet<string>,
  documents: readonly BoardDocument[],
  versions: readonly DocumentVersion[] = [],
): ReviewAttachment[] {
  const result: ReviewAttachment[] = [];
  const seen = new Set<string>();
  for (const value of [...rawLinks, ...stagedLinks]) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const raw = value as Record<string, unknown>;
    const id = text(raw.id);
    const linkId = text(raw.link_id) || id;
    const itemId = text(raw.agenda_id);
    if (!linkId || (id && id !== linkId) || !itemIds.has(itemId) || seen.has(linkId)) continue;
    if (raw.origin === "staged" || text(raw.upload_id)) {
      const uploadId = text(raw.upload_id);
      const fileName = text(raw.file_name);
      const sha256 = text(raw.sha256);
      const bytes = Number(raw.bytes);
      if (!uploadId || !fileName || !/^[a-f0-9]{64}$/i.test(sha256) || !Number.isFinite(bytes) || bytes < 0) continue;
      const staged = {
        ...raw, origin: "staged", link_id: linkId, agenda_id: itemId,
        upload_id: uploadId, file_name: fileName, mime_type: text(raw.mime_type), bytes, sha256,
      } as AgendaStagedAttachmentLink;
      result.push({ kind: "staged", itemId, linkId, fileName, staged });
    } else {
      const documentId = text(raw.document_id);
      if (!documentId) continue;
      const matchingDocs = documents.filter((entry) => entry.id === documentId || entry.doc_id === documentId);
      const doc = matchingDocs.length === 1 ? matchingDocs[0] : undefined;
      const versionId = text(raw.document_version_id);
      const pinned = doc && versionId ? resolvePinnedAgendaPreview(doc, versionId, versions) : undefined;
      const fileName = text(raw.file_name) || doc?.doc_name || doc?.file_name || documentId;
      const link = { ...raw, id: linkId, agenda_id: itemId, document_id: documentId } as unknown as AgendaDocumentLink;
      const versionLabel = formatAgendaDocumentVersion(raw.version_label) || formatAgendaDocumentVersion(pinned?.version_number);
      result.push({ kind: "library", itemId, linkId, fileName, link, versionLabel, mimeType: text(raw.mime_type) || undefined });
    }
    seen.add(linkId);
  }
  return result;
}

export function reviewAttachmentProjections(attachments: readonly ReviewAttachment[]): AgendaAttachmentProjection[] {
  return attachments.map((attachment) => attachment.kind === "staged"
    ? { ...attachment.staged, visibility: "private_agenda_draft" }
    : {
        origin: "library", link_id: attachment.linkId, agenda_id: attachment.itemId,
        document_id: attachment.link.document_id,
        document_version_id: attachment.link.document_version_id ?? "",
        file_name: attachment.fileName,
        version_label: attachment.versionLabel,
        mime_type: attachment.mimeType,
      });
}

/** Use the server's submission timestamp for display without changing the snapshot. */
export function frozenAgendaSubmissionDate(existing: string | null | undefined, frozenAt: string | null | undefined): string {
  if (existing?.trim()) return existing;
  if (!frozenAt || !/T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(frozenAt)) return "";
  const date = new Date(frozenAt);
  if (!Number.isFinite(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}
