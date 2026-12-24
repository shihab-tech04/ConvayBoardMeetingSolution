import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotificationDropdown } from "../app/components/dropdowns/NotificationDropdown";
import { UserProfileDropdown } from "../app/components/dropdowns/UserProfileDropdown";
import { MobileNavigationDrawer } from "../app/components/navigation/MobileNavigationDrawer";
import { AppearanceIconButton } from "../app/components/appearance/AppearanceIconButton";
import type { Notification } from "../app/store/notificationsSlice";

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  isDesktop: true,
}));

vi.mock("react-redux", () => ({
  useDispatch: () => mocks.dispatch,
}));

vi.mock("../app/hooks/useUI", () => ({
  useUIState: () => ({ isDesktop: mocks.isDesktop }),
}));

vi.mock("../app/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({
    name: "Amina Rahman",
    shortName: "AR",
    designation: "Company Secretary",
    email: "amina@example.com",
    employeeId: "EMP-101",
    zone: "HQ",
    circle: "Board",
  }),
}));

vi.mock("../app/services/supabase/convayAccess", () => ({
  useAccessSnapshot: () => ({}),
}));

vi.mock("../app/hooks/useRouteNav", () => ({
  useRouteNav: () => ({ activeMain: "home", activeSub: "", activeThird: "" }),
}));

vi.mock("../app/data/navigation", () => ({
  getVisibleNav: () => [
    {
      id: "home",
      label: "Home",
      icon: () => <span data-testid="nav-icon" />,
      children: [],
    },
  ],
}));

vi.mock("../app/components/navigation/SidebarLogo", () => ({
  SidebarLogo: () => <div>Logo</div>,
}));

vi.mock("../app/components/appearance/AppearanceSettingsPanel", () => ({
  AppearanceSettingsPanel: ({ onClose }: { onClose: () => void }) => (
    <div role="dialog" aria-label="Appearance settings">
      <button type="button" onClick={onClose}>Close appearance</button>
    </div>
  ),
}));

const sampleNotification: Notification = {
  id: "n-1",
  type: "approval",
  priority: "high",
  title: "Board pack pending",
  message: "Review Q4 board pack",
  module: "Meetings",
  time: "2m ago",
  isRead: false,
  destination: { page: "meetings" },
};

beforeEach(() => {
  mocks.dispatch.mockReset();
  mocks.isDesktop = true;
});

describe("Topbar dropdowns and mobile navigation drawer accessibility", () => {
  it("NotificationDropdown exposes dialog semantics, aria-pressed filters, button types, and Escape dismissal", () => {
    const onClose = vi.fn();
    render(
      <NotificationDropdown
        notifications={[sampleNotification]}
        onClose={onClose}
        onNotificationClick={vi.fn()}
        onMarkAllRead={vi.fn()}
        onSeeAll={vi.fn()}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "Notifications" });
    expect(dialog).toBeTruthy();

    const allFilter = screen.getByRole("button", { name: "All" });
    const unreadFilter = screen.getByRole("button", { name: "Unread" });
    expect(allFilter.getAttribute("type")).toBe("button");
    expect(allFilter.getAttribute("aria-pressed")).toBe("true");
    expect(unreadFilter.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(unreadFilter);
    expect(unreadFilter.getAttribute("aria-pressed")).toBe("true");

    expect(screen.getByRole("button", { name: "Mark all as read" }).getAttribute("type")).toBe("button");
    expect(screen.getByRole("button", { name: "See all notifications" }).getAttribute("type")).toBe("button");
    expect(screen.getByRole("button", { name: /Board pack pending/i }).getAttribute("type")).toBe("button");

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("UserProfileDropdown exposes dialog semantics, explicit button types, and Escape dismissal", () => {
    const onClose = vi.fn();
    render(<UserProfileDropdown onClose={onClose} />);

    expect(screen.getByRole("dialog", { name: "User profile" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "View Profile" }).getAttribute("type")).toBe("button");
    expect(screen.getByRole("button", { name: "Change Password" }).getAttribute("type")).toBe("button");
    expect(screen.getByRole("button", { name: "Sign Out" }).getAttribute("type")).toBe("button");

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("MobileNavigationDrawer dismisses on Escape only when open and child Appearance panel is closed", () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <MobileNavigationDrawer
        isOpen={false}
        onLogoClick={vi.fn()}
        onMainNavClick={vi.fn()}
        onSubNavClick={vi.fn()}
        onThirdNavClick={vi.fn()}
        onClose={onClose}
      />,
    );

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();

    rerender(
      <MobileNavigationDrawer
        isOpen
        onLogoClick={vi.fn()}
        onMainNavClick={vi.fn()}
        onSubNavClick={vi.fn()}
        onThirdNavClick={vi.fn()}
        onClose={onClose}
      />,
    );

    expect(screen.getByRole("button", { name: "Home" }).getAttribute("type")).toBe("button");
    expect(screen.getByRole("button", { name: "Appearance settings" }).getAttribute("type")).toBe("button");

    fireEvent.click(screen.getByRole("button", { name: "Appearance settings" }));
    expect(screen.getByRole("dialog", { name: "Appearance settings" })).toBeTruthy();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Close appearance" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("AppearanceIconButton exposes explicit type=button and dialog disclosure attributes", () => {
    render(<AppearanceIconButton onClick={vi.fn()} open={false} />);
    const btn = screen.getByRole("button", { name: "Appearance settings" });
    expect(btn.getAttribute("type")).toBe("button");
    expect(btn.getAttribute("aria-haspopup")).toBe("dialog");
    expect(btn.getAttribute("aria-expanded")).toBe("false");
  });
});
