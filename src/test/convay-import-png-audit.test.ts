// @vitest-environment node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { expect, test } from "vitest";

test("inventory imported PNG references before archival (no source deletion)", () => {
  const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
  const candidates = tracked.filter(p => p.startsWith("src/imports/") && /\.png$/i.test(p));
  const sources = tracked.filter(p => !candidates.includes(p) && !p.endsWith("convay-import-png-audit.test.ts") && /\.(?:[cm]?[jt]sx?|css|scss|html|json|md|txt|ya?ml|sql|toml|svg)$/i.test(p));
  const texts = sources.map(p => ({ path: p, text: readFileSync(p, "utf8") }));
  const matches = candidates.map(path => {
    const file = basename(path);
    const refs = texts.filter(s => s.text.includes(file) || s.text.includes(encodeURIComponent(file))).map(s => s.path);
    return { path, refs };
  });
  const dynamic = texts.filter(s => /import\.meta\.glob|require\.context|figma:asset\/|src\/imports\//.test(s.text)).map(s => s.path);
  console.log("CONVAY_PNG_AUDIT", JSON.stringify({ count: candidates.length, withReferences: matches.filter(m => m.refs.length), withoutLiteralReferences: matches.filter(m => !m.refs.length).length, dynamicReferenceReview: dynamic }));
  expect(candidates.length).toBeGreaterThan(0);
});
