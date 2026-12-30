import { test } from "vitest";
import assert from "node:assert/strict";
import {
  MOBILE_MENU_TAB_ID,
  resolveMobileBottomTabs,
  resolveMobileHeaderMeta,
} from "./mobileNavHelpers";

const FULL_NAV = [
  { id: "home", label: "Home" },
  { id: "meetings", label: "Meetings" },
  { id: "agenda-documents", label: "Agenda & Documents" },
  { id: "decisions-followup", label: "Decisions & Follow-up" },
  { id: "governance-org", label: "Governance & Organization" },
  { id: "archive-reports", label: "Archive & Reports" },
  { id: "administration", label: "Administration" },
];

test("resolveMobileBottomTabs selects 4 primary tabs plus Menu for full-access roles", () => {
  const tabs = resolveMobileBottomTabs(FULL_NAV, "meetings", false);
  assert.deepEqual(
    tabs.map(t => t.id),
    ["home", "meetings", "agenda-documents", "decisions-followup", MOBILE_MENU_TAB_ID],
  );
  assert.deepEqual(
    tabs.map(t => t.label),
    ["Home", "Meetings", "Agenda", "Decisions", "Menu"],
  );
  assert.equal(tabs.find(t => t.id === "meetings")?.isActive, true);
  assert.equal(tabs.find(t => t.id === MOBILE_MENU_TAB_ID)?.isActive, false);
});

test("resolveMobileBottomTabs highlights Menu when active route is outside the 4 primary tabs", () => {
  const tabs = resolveMobileBottomTabs(FULL_NAV, "governance-org", false);
  assert.equal(tabs.find(t => t.id === MOBILE_MENU_TAB_ID)?.isActive, true);
  assert.equal(tabs.filter(t => t.isActive).length, 1);
});

test("resolveMobileBottomTabs highlights Menu when the mobile navigation drawer is open", () => {
  const tabs = resolveMobileBottomTabs(FULL_NAV, "home", true);
  assert.equal(tabs.find(t => t.id === MOBILE_MENU_TAB_ID)?.isActive, true);
  assert.equal(tabs.find(t => t.id === "home")?.isActive, false);
});

test("resolveMobileBottomTabs backfills from permitted modules for restricted roles", () => {
  const restricted = [
    { id: "meetings", label: "Meetings" },
    { id: "company-management", label: "My Company" },
    { id: "archive-reports", label: "Archive & Reports" },
  ];
  const tabs = resolveMobileBottomTabs(restricted, "company-management", false);
  assert.deepEqual(
    tabs.map(t => t.id),
    ["meetings", "company-management", "archive-reports", MOBILE_MENU_TAB_ID],
  );
  assert.deepEqual(
    tabs.map(t => t.label),
    ["Meetings", "Company", "Records", "Menu"],
  );
  assert.equal(tabs.find(t => t.id === "company-management")?.isActive, true);
});

test("resolveMobileHeaderMeta returns detail back-navigation for deep screens", () => {
  const notif = resolveMobileHeaderMeta(["Home"], "/home/notifications");
  assert.equal(notif.title, "Notifications");
  assert.equal(notif.showBack, true);
  assert.equal(notif.backPath, "/home/overview");
  assert.equal(notif.hideSubStrip, true);

  const archiveDetail = resolveMobileHeaderMeta(
    ["Home", "Archive & Reports", "Meeting Records"],
    "/archive-reports/meeting-archive/mtg-123",
  );
  assert.equal(archiveDetail.title, "Meeting Record");
  assert.equal(archiveDetail.showBack, true);
  assert.equal(archiveDetail.backPath, "/archive-reports/meeting-archive");
});

test("resolveMobileHeaderMeta derives crisp module titles without duplicating sub-pill labels", () => {
  const overview = resolveMobileHeaderMeta(["Home", "Overview"], "/home/overview");
  assert.equal(overview.title, "Convay Board");
  assert.equal(overview.showBack, false);
  assert.equal(overview.hideSubStrip, false);

  const meetings = resolveMobileHeaderMeta(["Home", "Meetings", "All Meetings"], "/meetings/all-meetings");
  assert.equal(meetings.title, "Meetings");
  assert.equal(meetings.showBack, false);
});
