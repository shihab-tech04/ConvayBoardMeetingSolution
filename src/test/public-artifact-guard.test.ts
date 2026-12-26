import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const FORBIDDEN_PATTERNS = [
  /master.*prompt/i,
  /closure.*prompt/i,
  /audit.*zip/i,
];

function collectFiles(dir: string, acc: string[] = []): string[] {
  if (!existsSync(dir)) return acc;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(full, acc);
    } else {
      acc.push(full);
    }
  }
  return acc;
}

describe("public artifact hygiene guard", () => {
  it("contains no internal prompt or audit exports in public/", () => {
    const files = collectFiles(path.resolve("public"));
    const offenders = files.filter((file) => {
      const base = path.basename(file);
      return FORBIDDEN_PATTERNS.some((re) => re.test(base));
    });
    expect(offenders).toEqual([]);
  });

  it("contains no internal prompt or audit exports in dist/ when built", () => {
    const distDir = path.resolve("dist");
    if (!existsSync(distDir)) return;
    const files = collectFiles(distDir);
    const offenders = files.filter((file) => {
      const base = path.basename(file);
      return FORBIDDEN_PATTERNS.some((re) => re.test(base));
    });
    expect(offenders).toEqual([]);
  });

  it("retains the release guard inside both CI workflows", () => {
    const pagesWf = path.resolve(".github/workflows/convay-pages.yml");
    const verifyWf = path.resolve(".github/workflows/convay-meeting-widget-verify.yml");
    expect(existsSync(pagesWf)).toBe(true);
    expect(existsSync(verifyWf)).toBe(true);
    for (const wfPath of [pagesWf, verifyWf]) {
      const content = readFileSync(wfPath, "utf8");
      expect(content).toContain("dist/assets/aistudio");
      expect(content).toContain("*master*prompt*");
      expect(content).toContain("*closure*prompt*");
    }
  });
});
