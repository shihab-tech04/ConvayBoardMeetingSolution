import React from "react";
import { Topbar } from "../components/navigation/Topbar";
import { MobileTopbar } from "../components/navigation/MobileTopbar";
import { MobileBottomTabBar, MobileSubNavStrip } from "../components/navigation/MobileBottomTabBar";
import { Breadcrumbs } from "../components/navigation/Breadcrumbs";
import { MainContentArea } from "./MainContentArea";
import { useUIState } from "../hooks/useUI";

interface MainShellProps {
  onMenuToggle: () => void;
  onSignOut: () => void;
}

/**
 * Main shell — topbar, breadcrumbs, page content, and native mobile tab bar.
 * Renders MobileTopbar + MobileSubNavStrip + MobileBottomTabBar on phones (<768px),
 * MobileTopbar + Breadcrumbs on tablets (768–1023px), and full Topbar + Breadcrumbs on desktop.
 */
export function MainShell({ onMenuToggle, onSignOut }: MainShellProps) {
  const { isDesktop } = useUIState();

  return (
    <div className="app-main-shell">
      {isDesktop ? (
        <Topbar onMenuToggle={onMenuToggle} onSignOut={onSignOut} />
      ) : (
        <>
          <MobileTopbar onMenuToggle={onMenuToggle} onSignOut={onSignOut} />
          <MobileSubNavStrip />
        </>
      )}
      <Breadcrumbs />
      <MainContentArea />
      {!isDesktop && <MobileBottomTabBar onMenuToggle={onMenuToggle} />}
    </div>
  );
}
