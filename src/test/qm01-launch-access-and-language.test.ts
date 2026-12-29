import { describe, expect, it } from "vitest";
import { canShowQuickMeetingLaunch } from "../app/pages/meetings/quickMeetingAccess";
import { quickMeetingText } from "../app/pages/meetings/quickMeetingCopy";
import type { AccessSnapshot } from "../app/services/supabase/convayAccess";

const access: AccessSnapshot = {
  loaded: true, error: null, is_super_admin: false, effective_permissions: ["mtg_view", "mtg_join"],
  user_role_ids: [], roles: [], permissions: [], user_assignments: [],
};
describe("Quick Meeting launch access and language", () => {
  it("requires the independent release and current creation permission", () => {
    const creator = { ...access, effective_permissions: ["mtg_create"] };
    expect(canShowQuickMeetingLaunch(true, access)).toBe(false);
    expect(canShowQuickMeetingLaunch(true, creator)).toBe(true);
    expect(canShowQuickMeetingLaunch(true, { ...access, is_super_admin: true })).toBe(true);
    expect(canShowQuickMeetingLaunch(false, creator)).toBe(false);
    expect(canShowQuickMeetingLaunch(true, { ...creator, loaded: false })).toBe(false);
    expect(canShowQuickMeetingLaunch(true, { ...creator, error: "Unavailable" })).toBe(false);
  });
  it("localizes actions and parameterized messages without translating participant names", () => {
    expect(quickMeetingText("Start Quick Meeting", "bn")).toBe("দ্রুত সভা শুরু করুন");
    expect(quickMeetingText("Remove {name}", "bn", { name: "নিলা" })).toBe("নিলা-কে সরিয়ে দিন");
    expect(quickMeetingText("Remove {name}", "en", { name: "Nila" })).toBe("Remove Nila");
    expect(quickMeetingText("Closed", "bn")).toBe("বন্ধ");
    expect(quickMeetingText("Guest admission is closed because the meeting has ended.", "bn")).not.toBe("Guest admission is closed because the meeting has ended.");
  });
});
