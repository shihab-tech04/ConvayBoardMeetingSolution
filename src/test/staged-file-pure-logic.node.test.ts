import { test, assert } from "vitest";
import {
  assertValidStagedFileScopeKey,
  assertValidStagedFileTenant,
  computeDeterministicStagedIds,
  computeFileContentSha256,
  isStagedFileReference,
  normalizeStagedFileActorDisplayName,
  resolveStagedFileConfidentiality,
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

test("assertValidStagedFileScopeKey rejects empty or shared draft/meeting/attachment fallbacks", () => {
  assert.strictEqual(assertValidStagedFileScopeKey("MTG-100", "meeting"), "MTG-100");
  assert.strictEqual(assertValidStagedFileScopeKey("brief_file", "field"), "brief_file");
  assert.throws(() => assertValidStagedFileScopeKey("", "meeting"), /scoped meeting identifier/i);
  assert.throws(() => assertValidStagedFileScopeKey("draft", "meeting"), /scoped meeting identifier/i);
  assert.throws(() => assertValidStagedFileScopeKey("meeting", "meeting"), /scoped meeting identifier/i);
  assert.throws(() => assertValidStagedFileScopeKey("attachment", "field"), /valid template field key/i);
});

test("resolveStagedFileConfidentiality defaults to Private and never downgrades Private to Internal", () => {
  assert.strictEqual(resolveStagedFileConfidentiality(undefined), "Private");
  assert.strictEqual(resolveStagedFileConfidentiality(""), "Private");
  assert.strictEqual(resolveStagedFileConfidentiality("Private"), "Private");
  assert.strictEqual(resolveStagedFileConfidentiality("Confidential"), "Confidential");
  assert.strictEqual(resolveStagedFileConfidentiality("Restricted"), "Restricted");
  assert.throws(() => resolveStagedFileConfidentiality("InvalidLevel"), /Invalid confidentiality classification/i);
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

test("computeDeterministicStagedIds produces collision-resistant 128-bit SHA-256 IDs isolated across scopes", () => {
  const base = computeDeterministicStagedIds({
    tenantId: TENANT_A,
    actorUserId: "user-1",
    meetingKey: "MTG-100",
    fieldKey: "brief_file",
    fileFingerprint: "brief.pdf:1024:100:application/pdf:sha256-deadbeef",
  });
  const same = computeDeterministicStagedIds({
    tenantId: TENANT_A,
    actorUserId: "user-1",
    meetingKey: "MTG-100",
    fieldKey: "brief_file",
    fileFingerprint: "brief.pdf:1024:100:application/pdf:sha256-deadbeef",
  });
  const otherTenant = computeDeterministicStagedIds({
    tenantId: TENANT_B,
    actorUserId: "user-1",
    meetingKey: "MTG-100",
    fieldKey: "brief_file",
    fileFingerprint: "brief.pdf:1024:100:application/pdf:sha256-deadbeef",
  });
  const otherActor = computeDeterministicStagedIds({
    tenantId: TENANT_A,
    actorUserId: "user-2",
    meetingKey: "MTG-100",
    fieldKey: "brief_file",
    fileFingerprint: "brief.pdf:1024:100:application/pdf:sha256-deadbeef",
  });

  assert.deepEqual(base, same);
  assert.match(base.documentId, /^DOC-[0-9A-F]{32}$/);
  assert.match(base.versionId, /^DV-[0-9A-F]{32}$/);
  assert.notStrictEqual(base.documentId, otherTenant.documentId);
  assert.notStrictEqual(base.documentId, otherActor.documentId);
  assert.throws(
    () =>
      computeDeterministicStagedIds({
        tenantId: TENANT_A,
        actorUserId: "user-1",
        meetingKey: "draft",
        fieldKey: "brief_file",
        fileFingerprint: "brief.pdf:1024:100:application/pdf",
      }),
    /scoped meeting identifier/i,
  );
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

test("computeFileContentSha256 matches NIST SHA-256 vectors on both WebCrypto and pure-TS fallback", async () => {
  const emptyFile = new File([], "empty.bin", { type: "application/octet-stream" });
  const abcFile = new File(["abc"], "abc.txt", { type: "text/plain" });
  const expectedEmpty = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
  const expectedAbc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

  assert.strictEqual(await computeFileContentSha256(emptyFile), expectedEmpty);
  assert.strictEqual(await computeFileContentSha256(abcFile), expectedAbc);

  // Exercise deterministic pure-TS SHA-256 fallback by temporarily stubbing subtle.digest to throw
  const originalSubtle = globalThis.crypto?.subtle;
  if (originalSubtle) {
    const origDigest = originalSubtle.digest;
    Object.defineProperty(originalSubtle, "digest", {
      configurable: true,
      value: () => Promise.reject(new Error("subtle unavailable")),
    });
    try {
      assert.strictEqual(await computeFileContentSha256(emptyFile), expectedEmpty);
      assert.strictEqual(await computeFileContentSha256(abcFile), expectedAbc);
    } finally {
      Object.defineProperty(originalSubtle, "digest", {
        configurable: true,
        value: origDigest,
      });
    }
  }
});
