import { test } from "vitest";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const shellSrc = readFileSync("src/app/pages/meetings/UniversalLiveMeetingShell.tsx", "utf8");
const regularSrc = readFileSync("src/app/pages/meetings/LiveMeetingWorkspace.tsx", "utf8");
const quickSrc = readFileSync("src/app/pages/meetings/QuickMeetingPages.tsx", "utf8");
const dockBtnSrc = readFileSync("src/app/pages/meetings/MeetingDockButton.tsx", "utf8");
const cssSrc = readFileSync("src/styles/live-meeting-responsive.css", "utf8");
const buttonsCssSrc = readFileSync("src/styles/buttons.css", "utf8");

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
  assert.doesNotMatch(guestSection, /topBarActions\s*=/, "Quick Guest should not duplicate Leave in topbar");
});

test("G01: UniversalLiveMeetingShell keeps stageContent in one single stable DOM slot", () => {
  const stageSlotMatches = shellSrc.match(/\{stageContent\}/g) ?? [];
  assert.equal(stageSlotMatches.length, 1, "stageContent must be rendered once to prevent media remounts");
  assert.match(shellSrc, /data-live-meeting-shell="universal"/);
  assert.match(shellSrc, /import "\.\.\/\.\.\/\.\.\/styles\/live-meeting-responsive\.css";/);
});

test("Native Mobile App View: shell and CSS define dedicated mobile dock, bottom sheet, and overflow sheet without duplicate More button", () => {
  assert.match(shellSrc, /className="convay-mobile-dock"/);
  assert.match(shellSrc, /className="convay-mobile-sheet-backdrop"/);
  assert.match(shellSrc, /className="convay-mobile-overflow-sheet"/);
  assert.match(shellSrc, /mobileOverflowContent\s*&&\s*!mobileDockContent/, "Header More trigger must not duplicate mobile dock More button");
  assert.match(cssSrc, /@media \(max-width: 767px\)/);
  assert.match(cssSrc, /\.convay-mobile-dock-btn__circle/);
  assert.match(cssSrc, /\.convay-mobile-sheet-handle/);
});

test("Unified button system and compact meeting panel: shared .clw-btn/.convay-dock-btn classes and zero redundant dock stubs", () => {
  assert.match(buttonsCssSrc, /\.clw-btn\s*\{/);
  assert.match(buttonsCssSrc, /\.clw-btn--primary/);
  assert.match(buttonsCssSrc, /\.clw-btn--danger/);
  assert.match(buttonsCssSrc, /\.clw-btn--vote-for/);
  assert.match(buttonsCssSrc, /\.clw-btn--info/);
  assert.match(cssSrc, /\.convay-dock-btn\s*\{/);
  assert.match(cssSrc, /\.convay-live-leave\s*\{/);
  assert.match(cssSrc, /\.convay-live-split\s*\{/);
  assert.match(cssSrc, /\.convay-live-stats-grid\s*\{/);
  assert.match(cssSrc, /\.clw-decisions-cta-grid\s*\{/);
  assert.match(dockBtnSrc, /convay-dock-btn/);
  assert.doesNotMatch(regularSrc, /label="Record"/, "Unconfigured Record stub should not clutter desktop dock");
  assert.doesNotMatch(regularSrc, /label="Captions"/, "Unconfigured Captions stub should not clutter desktop dock");
  assert.match(regularSrc, /className="convay-live-split"/, "Agenda Present split must use responsive class");
  assert.match(regularSrc, /className="convay-live-stats-grid"/, "Minutes captured summary must use responsive grid");
  assert.doesNotMatch(cssSrc, /\.convay-live-mobile-sidebar-header button\s*\{/, "Sidebar close button must use shared .clw-btn--icon styling");
  assert.match(regularSrc, /id:\s*"template",[\s\S]*?<LayoutTemplate/, "Template tab must use a distinct icon from Agenda");
  assert.match(regularSrc, /canPublishMedia && \(\s*<button[^>]*myHandRaised[\s\S]*?Raise Hand/, "Mobile overflow Raise Hand must be hidden for view-only users who already have it on the dock");
  assert.match(cssSrc, /\.convay-dock-btn\s*\{[\s\S]*?border-radius:\s*var\(--radius-sm/, "Desktop dock buttons must share --radius-sm with .clw-btn");
  assert.match(cssSrc, /\.convay-live-leave\s*\{[\s\S]*?border-radius:\s*var\(--radius-sm/, "Leave button must share --radius-sm with .clw-btn");
  assert.match(shellSrc, /clw-header-chip/);
  assert.match(shellSrc, /clw-segmented/);
  assert.match(regularSrc, /clw-subtab/);
  assert.doesNotMatch(
    quickSrc.slice(quickSrc.indexOf("mobileOverflowContent={"), quickSrc.indexOf("panelTitle=")),
    /copyLink\(\)/,
    "Quick Host mobile overflow must not duplicate Copy link from the Host Share tab",
  );
});
