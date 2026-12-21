import { describe, expect, it } from "vitest";
import {
  frozenAgendaSubmissionDate,
  projectAgendaReviewAttachments,
  reviewAttachmentProjections,
} from "../app/components/agenda/studio/agendaReviewPresentation";
import type { BoardDocument, DocumentVersion } from "../app/data/boardMeetingData";
import { buildAgendaAttachmentProjections } from "../app/components/agenda/studio/agendaStudioTypes";

const hash = "a".repeat(64);
const staged = {
  id: "stage-link", agenda_id: "child", origin: "staged",
  upload_id: "upload", file_name: "Budget.xlsx", mime_type: "application/vnd.ms-excel",
  bytes: 42, sha256: hash,
};
const library = {
  id: "library-link", agenda_id: "root", origin: "library",
  document_id: "doc", document_version_id: "version", file_name: "Board pack.pdf",
  version_label: "v3",
};
const ids = new Set(["root", "child"]);

describe("agenda review presentation", () => {
  it("preserves the frozen identities and names for both attachment kinds", () => {
    const attachments = projectAgendaReviewAttachments([staged, library], [], ids, []);
    expect(attachments.map(({ kind, itemId, linkId, fileName }) => ({ kind, itemId, linkId, fileName }))).toEqual([
      { kind: "staged", itemId: "child", linkId: "stage-link", fileName: "Budget.xlsx" },
      { kind: "library", itemId: "root", linkId: "library-link", fileName: "Board pack.pdf" },
    ]);
    expect(reviewAttachmentProjections(attachments)).toMatchObject([
      { origin: "staged", upload_id: "upload", link_id: "stage-link" },
      { origin: "library", document_id: "doc", document_version_id: "version", link_id: "library-link" },
    ]);
  });

  it("filters other items, conflicting identities and malformed attachments, and deduplicates", () => {
    const attachments = projectAgendaReviewAttachments([
      staged, staged, { ...staged, link_id: "conflict" },
      { ...staged, id: "bad-hash", sha256: "bad" },
      { ...library, id: "other", agenda_id: "unrelated" }, { id: "empty", agenda_id: "root" },
    ], [], ids, []);
    expect(attachments).toHaveLength(1);
    expect(attachments[0].linkId).toBe("stage-link");
  });

  it("resolves legacy library names from available document metadata", () => {
    const docs = [{ id: "doc", doc_id: "legacy", doc_name: "Annual report" }] as BoardDocument[];
    const attachments = projectAgendaReviewAttachments([
      { id: "link", agenda_id: "root", document_id: "legacy" },
    ], [], ids, docs);
    expect(attachments[0].fileName).toBe("Annual report");
  });

  it("uses the exact pinned version for legacy snapshots without exposing identifiers", () => {
    const docs = [{ id: "doc", doc_id: "doc", version: "2.0" }] as BoardDocument[];
    const versions = [
      { id: "old", version_id: "old", document_id: "doc", version_number: "1.0" },
      { id: "new", version_id: "new", document_id: "doc", version_number: "2.0" },
      { id: "foreign", version_id: "foreign", document_id: "other", version_number: "9.0" },
    ] as DocumentVersion[];
    const link = { ...library, document_version_id: "old", version_label: undefined };
    const project = (row: unknown, catalog = versions) => reviewAttachmentProjections(
      projectAgendaReviewAttachments([row], [], ids, docs, catalog),
    )[0];
    expect(project(link)).toMatchObject({ document_version_id: "old", version_label: "v1.0" });
    expect(project({ ...link, version_label: "v1.1" })).toMatchObject({ version_label: "v1.1" });
    expect(project({ ...link, document_version_id: "foreign" })).toMatchObject({ version_label: "" });
    expect(project({ ...link, version_label: "DV-private-id" }, [])).toMatchObject({ version_label: "" });
    expect(project(link, [versions[0], versions[0]])).toMatchObject({ version_label: "" });
    expect(buildAgendaAttachmentProjections({ docLinks: [link as never], documents: docs, versions })[0]).toMatchObject({ version_label: "v1.0" });
    expect(buildAgendaAttachmentProjections({ docLinks: [link as never], documents: docs, versions: [] })[0]).toMatchObject({ version_label: "" });
  });

  it("uses the server freeze date in Dhaka only when a submission date is absent", () => {
    expect(frozenAgendaSubmissionDate("", "2026-12-21T20:00:00.123456+00:00")).toBe("2026-12-22");
    expect(frozenAgendaSubmissionDate("2026-12-20", "2026-12-21T02:46:42Z")).toBe("2026-12-20");
    expect(frozenAgendaSubmissionDate("", "2026-12-21T02:46:42")).toBe("");
    expect(frozenAgendaSubmissionDate("", "invalid")).toBe("");
    expect(frozenAgendaSubmissionDate("", null)).toBe("");
  });
});
