import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { syntheticClaim, templateKeys, verifyDeployedRenderer } from "./deployed-certification.mjs";

const token = "synthetic-test-token-with-32-characters";
const assets = { bundle_sha256: "a".repeat(64), css_sha256: "b".repeat(64), font_css_sha256: "c".repeat(64), chromium_version: "fixture" };
const configurations = ["en", "bn"].map(locale => ({
  tenant_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", locale,
  rendererRevision: "convay-agenda-print-v1", organization: { name: "Fixture" },
}));
const pdf = await PDFDocument.create({ updateMetadata: false });
pdf.addPage();
const bytes = await pdf.save({ useObjectStreams: false });

test("checks every template in both locales and compares exact retries", async () => {
  const seen = [];
  const fetchImpl = async (_url, options) => {
    if (!options.headers) return new Response(null, { status: 401 });
    assert.equal(options.headers.Authorization, "Bearer " + token);
    const claim = JSON.parse(options.body);
    seen.push([claim.presentation.locale, claim.content.root.agenda_studio.template_key]);
    return new Response(bytes, { headers: {
      "Content-Type": "application/pdf", "x-convay-render-sha256": claim.render_sha256,
      "x-convay-renderer-revision": claim.presentation.renderer_revision,
    } });
  };
  assert.deepEqual(await verifyDeployedRenderer({ origin: "http://localhost", token, certifications: configurations, assets, fetchImpl }), { checked: 8, templates: 4 });
  assert.deepEqual(seen, configurations.flatMap(c => templateKeys.flatMap(key => [[c.locale, key], [c.locale, key]])));
});

test("rejects mismatched or non-reproducible output", async () => {
  let attempt = 0;
  const fetchImpl = async (_url, options) => {
    if (!options.headers) return new Response(null, { status: 401 });
    const claim = JSON.parse(options.body);
    const body = Buffer.from(bytes);
    if (++attempt === 2) body[body.length - 1] ^= 1;
    return new Response(body, { headers: {
      "Content-Type": "application/pdf", "x-convay-render-sha256": claim.render_sha256,
      "x-convay-renderer-revision": claim.presentation.renderer_revision,
    } });
  };
  await assert.rejects(() => verifyDeployedRenderer({ origin: "http://localhost", token, certifications: configurations, assets, fetchImpl }));
  assert.equal(syntheticClaim(configurations[1], assets, templateKeys[0]).presentation.locale, "bn");
});
