import React from "react";
import { Menu } from "lucide-react";
import { useLocation } from "react-router";
import { useAccessSnapshot } from "../../services/supabase/convayAccess";
import { getVisibleNav } from "../../data/navigation";
import { useRouteNav } from "../../hooks/useRouteNav";
import { useNavigation } from "../../hooks/useNavigation";
import { useUIState } from "../../hooks/useUI";
import { useBreadcrumbs } from "../../hooks/useBreadcrumbs";
import {
  MOBILE_MENU_TAB_ID,
  resolveMobileBottomTabs,
  resolveMobileHeaderMeta,
} from "./mobileNavHelpers";

interface MobileBottomTabBarProps {
  onMenuToggle: () => void;
}

/**
 * Native-app-style fixed bottom tab bar shown on mobile viewports (< 768px).
 * Displays up to 4 permission-authorized primary modules plus a Menu tab that
 * opens the full navigation drawer for secondary modules and settings.
 */
export function MobileBottomTabBar({ onMenuToggle }: MobileBottomTabBarProps) {
  useAccessSnapshot();
  const { activeMain } = useRouteNav();
  const { mobileDrawerOpen } = useUIState();
  const { handleMainNavClick } = useNavigation();

  const visibleNav = getVisibleNav();
  const navById = new Map(visibleNav.map(item => [item.id, item]));
  const tabs = resolveMobileBottomTabs(visibleNav, activeMain, mobileDrawerOpen);

  return (
    <nav className="mobile-bottom-nav" aria-label="Primary mobile navigation">
      {tabs.map(tab => {
        const navDef = !tab.isMenu ? navById.get(tab.id) : undefined;
        const Icon = tab.isMenu ? Menu : navDef?.icon ?? Menu;

        return (
          <button
            key={tab.id}
            type="button"
            className={`mobile-bottom-nav__item${tab.isActive ? " is-active" : ""}`}
            aria-current={!tab.isMenu && tab.isActive ? "page" : undefined}
            aria-expanded={tab.isMenu ? mobileDrawerOpen : undefined}
            onClick={() => {
              if (tab.id === MOBILE_MENU_TAB_ID) {
                onMenuToggle();
              } else {
                handleMainNavClick(tab.id);
              }
            }}
          >
            <span className="mobile-bottom-nav__icon-wrap" aria-hidden="true">
              <Icon size={20} strokeWidth={tab.isActive ? 2.25 : 1.75} />
            </span>
            <span className="mobile-bottom-nav__label">{tab.label}</span>
          </button>
        );
      })}
    </nav>
  );
}

/**
 * Compact native horizontal segmented sub-navigation strip shown on mobile (< 768px)
 * whenever the active primary section has 2+ sub-views (e.g. Overview / My Tasks / My Calendar,
 * or All Meetings / Calendar / Meeting Template). Eliminates drawer round-trips on mobile.
 */
export function MobileSubNavStrip() {
  useAccessSnapshot();
  const { pathname } = useLocation();
  const { activeMain, activeSub, activeThird } = useRouteNav();
  const { breadcrumbs } = useBreadcrumbs();
  const { handleSubNavClick } = useNavigation();

  const headerMeta = resolveMobileHeaderMeta(breadcrumbs, pathname);
  if (headerMeta.hideSubStrip) return null;

  const visibleNav = getVisibleNav();
  const activeMainItem = visibleNav.find(item => item.id === activeMain);
  if (!activeMainItem || activeMainItem.children.length < 2) return null;

  return (
    <div className="mobile-subnav-strip" role="navigation" aria-label={`${activeMainItem.label} sections`}>
      <div className="mobile-subnav-strip__track">
        {activeMainItem.children.map(sub => {
          const isActive = sub.children && sub.children.length > 0
            ? sub.children.some(child => child.id === activeThird) || activeSub === sub.id
            : activeSub === sub.id;

          return (
            <button
              key={sub.id}
              type="button"
              className={`mobile-subnav-strip__pill${isActive ? " is-active" : ""}`}
              aria-current={isActive ? "page" : undefined}
              onClick={() => handleSubNavClick(activeMainItem.id, sub.id)}
            >
              {sub.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
