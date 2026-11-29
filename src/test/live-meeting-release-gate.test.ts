import { afterEach, describe, expect, it, vi } from "vitest";
import { isLiveMeetingReleaseApproved } from "../app/services/liveMeetingReleaseGate";

describe("live-meeting production release gate", () => {
  it("does not activate missing backend routes by default or for ambiguous values", () => {
    for (const value of [undefined, null, false, true, "", "false", "TRUE", "1", "yes", 1, {}]) {
      expect(isLiveMeetingReleaseApproved(value)).toBe(false);
    }
  });
  it("requires an explicit exact opt-in", () => {
    expect(isLiveMeetingReleaseApproved("true")).toBe(true);
  });
});

import { readFileSync } from "node:fs";

const gateSource = readFileSync("src/app/services/liveMeetingReleaseGate.ts", "utf8");
const routerSource = readFileSync("src/app/routes.tsx", "utf8");
const workspaceSource = readFileSync("src/app/pages/meetings/LiveMeetingWorkspace.tsx", "utf8");

function collectRoutePaths(routes: Array<{ path?: string; children?: unknown[] }>): string[] {
  const out: string[] = [];
  for (const route of routes) {
    if (route.path) out.push(route.path);
    if (Array.isArray(route.children)) {
      out.push(...collectRoutePaths(route.children as Array<{ path?: string; children?: unknown[] }>));
    }
  }
  return out;
}

describe("independent regular and Quick Meeting release boundaries", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("does not expose Quick Meeting in navigation or routes when only regular online meetings are enabled", async () => {
    expect(gateSource).toContain("VITE_CONVAY_REGULAR_LIVE_ENABLED");
    expect(gateSource).toContain("VITE_CONVAY_QUICK_MEETING_ENABLED");
    expect(gateSource).not.toContain("VITE_CONVAY_LIVEKIT_ENABLED");
    expect(routerSource).toContain("QUICK_MEETINGS_RELEASED ? [");
    expect(routerSource).not.toContain("LIVE_MEETINGS_RELEASED ? [");

    vi.resetModules();
    vi.stubEnv("VITE_CONVAY_REGULAR_LIVE_ENABLED", "true");
    vi.stubEnv("VITE_CONVAY_QUICK_MEETING_ENABLED", "false");

    const gate = await import("../app/services/liveMeetingReleaseGate");
    const { NAVIGATION } = await import("../app/data/navigation");
    const { router } = await import("../app/routes");

    expect(gate.LIVE_MEETINGS_RELEASED).toBe(true);
    expect(gate.QUICK_MEETINGS_RELEASED).toBe(false);

    const meetingsNav = NAVIGATION.find((item) => item.id === "meetings");
    expect(meetingsNav?.children.map((c) => c.id)).toEqual([
      "all-meetings",
      "meeting-calendar",
      "meeting-templates",
    ]);
    expect(meetingsNav?.children.some((c) => c.id.includes("quick"))).toBe(false);

    const routePaths = collectRoutePaths(router.routes as Array<{ path?: string; children?: unknown[] }>);
    expect(routePaths).toContain("meetings/:meetingId/live");
    expect(routePaths).not.toContain("/quick-meeting");
    expect(routePaths).not.toContain("meetings/quick-meeting");
  }, 20000);

  it("registers direct Quick Meeting routes only under QUICK_MEETINGS_RELEASED while keeping navigation to three items", async () => {
    vi.resetModules();
    vi.stubEnv("VITE_CONVAY_REGULAR_LIVE_ENABLED", "false");
    vi.stubEnv("VITE_CONVAY_QUICK_MEETING_ENABLED", "true");

    const gate = await import("../app/services/liveMeetingReleaseGate");
    const { NAVIGATION } = await import("../app/data/navigation");
    const { router } = await import("../app/routes");

    expect(gate.LIVE_MEETINGS_RELEASED).toBe(false);
    expect(gate.QUICK_MEETINGS_RELEASED).toBe(true);

    const meetingsNav = NAVIGATION.find((item) => item.id === "meetings");
    expect(meetingsNav?.children.map((c) => c.id)).toEqual([
      "all-meetings",
      "meeting-calendar",
      "meeting-templates",
    ]);

    const routePaths = collectRoutePaths(router.routes as Array<{ path?: string; children?: unknown[] }>);
    expect(routePaths).toContain("/quick-meeting");
    expect(routePaths).toContain("meetings/quick-meeting");
  }, 20000);
  it("preserves physical-meeting media controls regardless of regular online release", () => {
    expect(workspaceSource).not.toContain("(!LIVE_MEETINGS_RELEASED || isOnlineMeeting)");
    expect(workspaceSource).not.toContain("!LIVE_MEETINGS_RELEASED && !isSharing");
    expect(workspaceSource).toContain('else { setIsSharing(v => !v); if (!isSharing) setViewMode("document"); }');
  });
  it("never promotes online readiness check-ins to attendee presence before SQL readback", () => {
    expect(workspaceSource).toContain("if (!isOnlineMeeting) setAttendanceMap(prev => {");
    expect(workspaceSource).toContain("const saved = await commitLiveAttendance(meetingId, id, status, mode,");
    expect(workspaceSource).toContain("() => activeAttendanceGate.current === gate");
    expect(workspaceSource).toContain("serverQuorum?.met === true");
  });
});
