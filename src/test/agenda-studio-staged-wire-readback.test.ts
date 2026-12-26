import { expect, it } from "vitest";
import {
  buildAgendaAttachmentProjections,
  createDefaultStudioMetadata,
  type AgendaStagedAttachmentLink,
} from "../app/components/agenda/studio/agendaStudioTypes";

const wirePin = {
  id: "27febe57-25b9-49c8-85eb-865b1afb0103",
  agenda_id: "AGD-TEST",
  upload_id: "UPLOAD-TEST",
  origin: "staged",
  file_name: "brief.txt",
  mime_type: "text/plain",
  bytes: 68,
  sha256: "a".repeat(64),
  display_order: 1,
  tenant_id: "TENANT-TEST",
  linked_at: "2026-12-21T02:16:32Z",
  linked_by: "MAKER",
};

it("normalizes the PostgreSQL draft_read pin identity for verification and display", () => {
  const metadata = createDefaultStudioMetadata({
    staged_attachments: [wirePin as unknown as AgendaStagedAttachmentLink],
  });
  const pin = metadata.staged_attachments?.[0];
  expect(pin?.link_id).toBe(wirePin.id);
  expect(pin?.sha256).toBe(wirePin.sha256);
  expect(buildAgendaAttachmentProjections({
    itemIds: ["AGD-TEST"], stagedAttachments: metadata.staged_attachments,
    docLinks: [], documents: [], versions: [],
  })[0]?.link_id).toBe(wirePin.id);
  expect(wirePin).not.toHaveProperty("link_id");
});

it("preserves existing link_id values and rejects conflicting or absent identities", () => {
  const { id, ...rest } = wirePin;
  const legacy = { ...rest, link_id: id } as unknown as AgendaStagedAttachmentLink;
  expect(createDefaultStudioMetadata({ staged_attachments: [legacy] }).staged_attachments?.[0]?.link_id).toBe(id);
  const conflicting = { ...wirePin, link_id: "OTHER" } as unknown as AgendaStagedAttachmentLink;
  expect(() => createDefaultStudioMetadata({ staged_attachments: [conflicting] })).toThrow(/Conflicting/);
  expect(() => createDefaultStudioMetadata({ staged_attachments: [rest as unknown as AgendaStagedAttachmentLink] })).toThrow(/Missing/);
});
