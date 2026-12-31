import React from "react";
import { useRef, useState, useEffect, startTransition } from "react";
import { Menu, Bell, ChevronLeft } from "lucide-react";
import { useDispatch } from "react-redux";
import { useNavigate, useLocation } from "react-router";
import type { AppDispatch } from "../../store/store";
import { useSettings } from "../../hooks/useSettings";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useNotificationsState } from "../../hooks/useNotificationsState";
import { useBreadcrumbs } from "../../hooks/useBreadcrumbs";
import { notificationDestinationPath } from "../../services/supabase/convayNotifications";
import { setAssessmentYear } from "../../store/settingsSlice";
import { ASSESSMENT_YEARS } from "../../data/navigation";
import { NotificationDropdown } from "../dropdowns/NotificationDropdown";
import { UserProfileDropdown } from "../dropdowns/UserProfileDropdown";
import { AppSelectField } from "../forms/AppSelectField";
import { resolveMobileHeaderMeta } from "./mobileNavHelpers";

interface MobileTopbarProps {
  onMenuToggle: () => void;
  onSignOut: () => void;
}

export function MobileTopbar({ onMenuToggle, onSignOut }: MobileTopbarProps) {
  const dispatch = useDispatch<AppDispatch>();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const isHomePage = pathname.startsWith("/home");

  const { assessmentYear } = useSettings();
  const currentUser = useCurrentUser();
  const { breadcrumbs } = useBreadcrumbs();
  const { notifications, unreadCount, markRead, markAllRead, loading, error, reload } = useNotificationsState();
  const headerMeta = resolveMobileHeaderMeta(breadcrumbs, pathname);

  const [notificationPanelOpen, setNotificationPanelOpen] = useState(false);
  const [profileDropdownOpen, setProfileDropdownOpen] = useState(false);

  const notificationRef = useRef<HTMLDivElement>(null);
  const profileRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (notificationRef.current && !notificationRef.current.contains(event.target as Node)) {
        setNotificationPanelOpen(false);
      }
      if (profileRef.current && !profileRef.current.contains(event.target as Node)) {
        setProfileDropdownOpen(false);
      }
    }
    if (notificationPanelOpen || profileDropdownOpen) {
      document.addEventListener("mousedown", handleClickOutside);
      return () => document.removeEventListener("mousedown", handleClickOutside);
    }
  }, [notificationPanelOpen, profileDropdownOpen]);

  return (
    <header className="mobile-topbar">
      {/* Left: Back button on detail screens, or tablet-only hamburger (phones use Bottom Tab Bar Menu) */}
      <div className="mobile-topbar__left">
        {headerMeta.showBack ? (
          <button
            type="button"
            onClick={() => {
              if (headerMeta.backPath) {
                startTransition(() => navigate(headerMeta.backPath!));
              } else {
                navigate(-1);
              }
            }}
            className="mobile-topbar__back-btn"
            aria-label="Go back"
          >
            <ChevronLeft size={21} strokeWidth={2} aria-hidden="true" />
          </button>
        ) : (
          <button
            type="button"
            onClick={onMenuToggle}
            className="mobile-topbar__menu-btn mobile-topbar__menu-btn--tablet-only"
            aria-label="Toggle navigation"
          >
            <Menu size={20} strokeWidth={1.75} aria-hidden="true" />
          </button>
        )}

        {/* Phone (<768px): native left-aligned route title */}
        <div className="mobile-topbar__mobile-title-wrap">
          <h1 className="mobile-topbar__mobile-title">{headerMeta.title}</h1>
        </div>
      </div>

      {/* Tablet (768px–1023px): Center system name or FY selector */}
      <div className="mobile-topbar__center mobile-topbar__center--tablet-only">
        {!isHomePage ? (
          <div className="mobile-topbar__assessment-year-wrapper">
            <AppSelectField
              id="mobile-topbar-assessment-year"
              label=""
              value={assessmentYear}
              onChange={(v) => dispatch(setAssessmentYear(v))}
              options={ASSESSMENT_YEARS.map(y => ({ value: y, label: `FY ${y}` }))}
              compact
            />
          </div>
        ) : (
          <p className="mobile-topbar__system-name">Convay Board Meeting</p>
        )}
      </div>

      {/* Right: Notification + User icons side by side */}
      <div className="mobile-topbar__right-group">
        {/* Notification bell */}
        <div className="mobile-topbar__notification-wrapper" ref={notificationRef}>
          <button
            type="button"
            onClick={() => setNotificationPanelOpen((o) => !o)}
            className="mobile-topbar__notification-button"
            aria-label={
              unreadCount > 0
                ? `${unreadCount} unread notifications`
                : "Notifications"
            }
          >
            <Bell size={19} strokeWidth={1.75} className="mobile-topbar__notification-button-icon" aria-hidden="true" />
            {unreadCount > 0 && (
              unreadCount > 9 ? (
                <p className="mobile-topbar__notification-badge">
                  {unreadCount > 99 ? "99+" : unreadCount}
                </p>
              ) : (
                <span className="mobile-topbar__notification-dot" aria-hidden="true" />
              )
            )}
          </button>
          {notificationPanelOpen && (
            <NotificationDropdown
              notifications={notifications}
              loading={loading}
              error={error}
              onRetry={() => void reload()}
              onClose={() => setNotificationPanelOpen(false)}
              onSeeAll={() => {
                startTransition(() => navigate("/home/notifications"));
                setNotificationPanelOpen(false);
              }}
              onNotificationClick={(n) => {
                void markRead(n.id);
                startTransition(() => navigate(notificationDestinationPath(n.destination)));
                setNotificationPanelOpen(false);
              }}
              onMarkAllRead={() => void markAllRead()}
              forceBottomSheet
            />
          )}
        </div>

        {/* User profile */}
        <div className="mobile-topbar__profile-wrapper" ref={profileRef}>
          <button
            type="button"
            onClick={() => setProfileDropdownOpen((o) => !o)}
            className="mobile-topbar__profile-button"
            aria-label={`User profile: ${currentUser.name}, ${currentUser.designation}`}
            aria-expanded={profileDropdownOpen}
          >
            <div className="mobile-topbar__profile-avatar">
              <p>{currentUser.shortName}</p>
            </div>
          </button>
          {profileDropdownOpen && (
            <UserProfileDropdown
              onClose={() => setProfileDropdownOpen(false)}
              onSignOut={onSignOut}
            />
          )}
        </div>
      </div>
    </header>
  );
}