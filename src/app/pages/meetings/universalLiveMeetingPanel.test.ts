import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const shellSrc = readFileSync("src/app/pages/meetings/UniversalLiveMeetingShell.tsx", "utf8");
const regularSrc = readFileSync("src/app/pages/meetings/LiveMeetingWorkspace.tsx", "utf8");
const quickSrc = readFileSync("src/app/pages/meetings/QuickMeetingPages.tsx", "utf8");
const cssSrc = readFileSync("src/styles/live-meeting-responsive.css", "utf8");

test("G01: all three live meeting modes share UniversalLiveMeetingShell", () => {
  assert.match(regularSrc, /<UniversalLiveMeetingShell[\s\S]*mode="regular"/);
  assert.match(quickSrc, /<UniversalLiveMeetingShell[\s\S]*mode="quick-host"/);
  assert.match(quickSrc, /<UniversalLiveMeetingShell[\s\S]*mode="quick-guest"/);
});

test("G01: legacy duplicate quick-meeting live workspace wrappers are removed", () => {
  assert.doesNotMatch(quickSrc, /className="qm-workspace"/);
  assert.doesNotMatch(quickSrc, /className="qm-guest-live"/);
});

test("G01: Quick Guest live shell strictly excludes governance panels and tabs", () => {
  const guestStart = quickSrc.indexOf("function QuickMeetingGuestFlow");
  assert.ok(guestStart > 0, "QuickMeetingGuestFlow must exist");
  const guestSection = quickSrc.slice(guestStart);

  assert.match(guestSection, /mode="quick-guest"/);
  assert.doesNotMatch(guestSection, /panelTabs\s*=/);
  assert.doesNotMatch(guestSection, /panelContent\s*=/);
  assert.doesNotMatch(guestSection, /quorumChip\s*=/);
  assert.doesNotMatch(guestSection, /activeVoteAlert\s*=/);
});

test("G01: UniversalLiveMeetingShell keeps stageContent in one single stable DOM slot", () => {
  const stageSlotMatches = shellSrc.match(/\{stageContent\}/g) ?? [];
  assert.equal(stageSlotMatches.length, 1, "stageContent must be rendered once to prevent media remounts");
  assert.match(shellSrc, /data-live-meeting-shell="universal"/);
  assert.match(shellSrc, /import "\.\.\/\.\.\/\.\.\/styles\/live-meeting-responsive\.css";/);
});

test("Native Mobile App View: shell and CSS define dedicated mobile dock, bottom sheet, and overflow sheet", () => {
  assert.match(shellSrc, /className="convay-mobile-dock"/);
  assert.match(shellSrc, /className="convay-mobile-sheet-backdrop"/);
  assert.match(shellSrc, /className="convay-mobile-overflow-sheet"/);
  assert.match(cssSrc, /@media \(max-width: 767px\)/);
  assert.match(cssSrc, /\.convay-mobile-dock-btn__circle/);
  assert.match(cssSrc, /\.convay-mobile-sheet-handle/);
});
