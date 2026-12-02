import { test, assert } from "vitest";
import {
  assertValidStagedFileTenant,
  computeDeterministicStagedIds,
  isStagedFileReference,
  normalizeStagedFileActorDisplayName,
  toCanonicalStagedFileReference,
  type StagedFileReference,
} from "../app/services/meetings/stagedFileService";
import { savedTemplateValue } from "../app/pages/meetings/templateEngine/savedMeetingTemplate";

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";

test("assertValidStagedFileTenant accepts valid UUIDs and rejects missing or guessed tenants", () => {
  assert.strictEqual(assertValidStagedFileTenant(TENANT_A), TENANT_A);
  assert.throws(() => assertValidStagedFileTenant(null), /active company workspace session/i);
  assert.throws(() => assertValidStagedFileTenant(""), /active company workspace session/i);
  assert.throws(() => assertValidStagedFileTenant("default_tenant"), /active company workspace session/i);
});

test("normalizeStagedFileActorDisplayName refuses Current User and anonymous aliases", () => {
  const actorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  assert.strictEqual(normalizeStagedFileActorDisplayName("Current User", actorId), actorId);
  assert.strictEqual(normalizeStagedFileActorDisplayName("anonymous", actorId), actorId);
  assert.strictEqual(normalizeStagedFileActorDisplayName("  ", actorId), actorId);
  assert.strictEqual(normalizeStagedFileActorDisplayName("Ayesha Rahman", actorId), "Ayesha Rahman");
});

test("isStagedFileReference & toCanonicalStagedFileReference enforce exact SQL-03 5-key contract", () => {
  const polluted = {
    document_id: "DOC-ABC1234567",
    version_id: "DV-1234567890",
    content_id: "file:DOC-ABC1234567:DV-1234567890",
    storage_path: "DOC-ABC1234567/DV-1234567890/original/99999999-9999-4999-8999-999999999999",
    storage_version: "etag-v1",
    file_name: "secret.pdf",
  };
  assert.strictEqual(isStagedFileReference(polluted), true);
  const canonical = toCanonicalStagedFileReference(polluted as StagedFileReference);
  assert.deepEqual(Object.keys(canonical).sort(), [
    "content_id",
    "document_id",
    "storage_path",
    "storage_version",
    "version_id",
  ]);
  assert.strictEqual("file_name" in canonical, false);

  assert.strictEqual(
    isStagedFileReference({
      ...polluted,
      version_id: "latest",
    }),
    false,
  );
  assert.strictEqual(
    isStagedFileReference({
      ...polluted,
      document_id: "../bad",
    }),
    false,
  );
});

test("computeDeterministicStagedIds is deterministic within scope and isolated across actors/tenants/fields", () => {
  const base = computeDeterministicStagedIds({
    tenantId: TENANT_A,
    actorUserId: "user-1",
    meetingKey: "MTG-100",
    fieldKey: "brief_file",
    fileFingerprint: "brief.pdf:1024:100:application/pdf",
  });
  const same = computeDeterministicStagedIds({
    tenantId: TENANT_A,
    actorUserId: "user-1",
    meetingKey: "MTG-100",
    fieldKey: "brief_file",
    fileFingerprint: "brief.pdf:1024:100:application/pdf",
  });
  const otherTenant = computeDeterministicStagedIds({
    tenantId: TENANT_B,
    actorUserId: "user-1",
    meetingKey: "MTG-100",
    fieldKey: "brief_file",
    fileFingerprint: "brief.pdf:1024:100:application/pdf",
  });
  const otherActor = computeDeterministicStagedIds({
    tenantId: TENANT_A,
    actorUserId: "user-2",
    meetingKey: "MTG-100",
    fieldKey: "brief_file",
    fileFingerprint: "brief.pdf:1024:100:application/pdf",
  });

  assert.deepEqual(base, same);
  assert.match(base.documentId, /^DOC-[0-9A-F]{10}$/);
  assert.match(base.versionId, /^DV-[0-9A-F]{10}$/);
  assert.notStrictEqual(base.documentId, otherTenant.documentId);
  assert.notStrictEqual(base.documentId, otherActor.documentId);
});

test("savedTemplateValue formats StagedFileReference arrays cleanly using resolved names or safe document_id fallback", () => {
  const ref: StagedFileReference = {
    document_id: "DOC-AAA111",
    version_id: "DV-BBB222",
    content_id: "file:DOC-AAA111:DV-BBB222",
    storage_path: "DOC-AAA111/DV-BBB222/original/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    storage_version: "v1",
  };
  assert.strictEqual(savedTemplateValue([ref]), "Attachment (DOC-AAA111)");
  assert.strictEqual(
    savedTemplateValue([ref], { "file:DOC-AAA111:DV-BBB222": "Board Brief.pdf" }),
    "Board Brief.pdf",
  );
});
