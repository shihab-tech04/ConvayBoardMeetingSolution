/**
 * Pure helpers for Convay's native mobile navigation chrome (< 768px):
 *  - Permission-aware bottom tab resolution (up to 4 primary tabs + Menu)
 *  - Native mobile header title and back-navigation metadata
 *  - Sub-navigation strip visibility for top-level modules
 */

export interface MobileNavNode {
  id: string;
  label: string;
  children?: ReadonlyArray<{ id: string; label: string }>;
}

export interface MobileBottomTabItem {
  id: string;
  label: string;
  isMenu: boolean;
  isActive: boolean;
}

export interface MobileHeaderMeta {
  title: string;
  showBack: boolean;
  backPath: string | null;
  hideSubStrip: boolean;
}

export const MOBILE_MENU_TAB_ID = "__menu__";

export const PRIMARY_MOBILE_TAB_ORDER: readonly string[] = [
  "home",
  "meetings",
  "agenda-documents",
  "decisions-followup",
];

export const MOBILE_TAB_SHORT_LABELS: Record<string, string> = {
  home: "Home",
  meetings: "Meetings",
  "agenda-documents": "Agenda",
  "decisions-followup": "Decisions",
  "governance-org": "Org",
  "archive-reports": "Records",
  "company-management": "Company",
  subscribers: "Plans",
  administration: "Admin",
};

/**
 * Resolves the native mobile bottom tab bar items from the user's
 * permission-filtered `visibleNav` list.
 *
 * Picks up to 4 primary destinations (preferring Home, Meetings, Agenda,
 * Decisions when permitted, then backfilling from other permitted sections),
 * and appends a `Menu` tab so all remaining modules and settings remain
 * one tap away without cluttering the bar.
 */
export function resolveMobileBottomTabs(
  visibleNav: ReadonlyArray<MobileNavNode>,
  activeMain: string,
  drawerOpen = false,
): MobileBottomTabItem[] {
  if (visibleNav.length === 0) {
    return [
      {
        id: MOBILE_MENU_TAB_ID,
        label: "Menu",
        isMenu: true,
        isActive: drawerOpen,
      },
    ];
  }

  const byId = new Map(visibleNav.map(item => [item.id, item]));
  const picked: MobileNavNode[] = [];

  for (const preferredId of PRIMARY_MOBILE_TAB_ORDER) {
    const match = byId.get(preferredId);
    if (match && picked.length < 4) {
      picked.push(match);
    }
  }

  for (const item of visibleNav) {
    if (picked.length >= 4) break;
    if (!picked.some(existing => existing.id === item.id)) {
      picked.push(item);
    }
  }

  const pickedIds = new Set(picked.map(item => item.id));
  const activeIsOutsidePrimary = Boolean(activeMain) && !pickedIds.has(activeMain);

  const tabs: MobileBottomTabItem[] = picked.map(item => ({
    id: item.id,
    label: MOBILE_TAB_SHORT_LABELS[item.id] ?? item.label,
    isMenu: false,
    isActive: !drawerOpen && activeMain === item.id,
  }));

  tabs.push({
    id: MOBILE_MENU_TAB_ID,
    label: "Menu",
    isMenu: true,
    isActive: drawerOpen || activeIsOutsidePrimary,
  });

  return tabs;
}

/**
 * Derives a concise, single-line native mobile header title and whether
 * a native back button should replace the module header on detail screens.
 */
export function resolveMobileHeaderMeta(
  breadcrumbs: ReadonlyArray<string>,
  pathname: string,
): MobileHeaderMeta {
  const cleanPath = pathname.replace(/\/+$/, "") || "/home/overview";
  const parts = cleanPath.split("/").filter(Boolean);

  if (cleanPath === "/home/notifications") {
    return {
      title: "Notifications",
      showBack: true,
      backPath: "/home/overview",
      hideSubStrip: true,
    };
  }

  if (cleanPath === "/home/profile") {
    return {
      title: "Profile",
      showBack: true,
      backPath: "/home/overview",
      hideSubStrip: true,
    };
  }

  // Detail view for an archived meeting record: /archive-reports/meeting-archive/:id
  if (parts[0] === "archive-reports" && parts[1] === "meeting-archive" && parts.length >= 3) {
    return {
      title: "Meeting Record",
      showBack: true,
      backPath: "/archive-reports/meeting-archive",
      hideSubStrip: true,
    };
  }

  // Detail view for subscriber configuration: /subscribers/configure/:id
  if (parts[0] === "subscribers" && parts[1] === "configure") {
    return {
      title: "Configure Subscription",
      showBack: true,
      backPath: "/subscribers/overview",
      hideSubStrip: true,
    };
  }

  // Live or quick meeting sub-route
  if (parts[0] === "meetings" && parts[1] === "quick-meeting" && parts.length >= 3) {
    return {
      title: "Quick Meeting",
      showBack: true,
      backPath: "/meetings/quick-meeting",
      hideSubStrip: true,
    };
  }

  if (parts[0] === "home") {
    return {
      title: "Convay Board",
      showBack: false,
      backPath: null,
      hideSubStrip: false,
    };
  }

  // When a non-Home section has a sub-nav strip (e.g. ["Home", "Meetings", "All Meetings"]),
  // display the module name ("Meetings") in the native topbar so it never duplicates the active sub-pill ("All Meetings").
  if (breadcrumbs.length >= 3 && breadcrumbs[1]) {
    return {
      title: breadcrumbs[1],
      showBack: false,
      backPath: null,
      hideSubStrip: false,
    };
  }

  const lastCrumb = breadcrumbs[breadcrumbs.length - 1];
  if (lastCrumb) {
    return {
      title: lastCrumb === "Home" ? "Convay Board" : lastCrumb,
      showBack: false,
      backPath: null,
      hideSubStrip: false,
    };
  }

  return {
    title: "Convay Board",
    showBack: false,
    backPath: null,
    hideSubStrip: false,
  };
}
