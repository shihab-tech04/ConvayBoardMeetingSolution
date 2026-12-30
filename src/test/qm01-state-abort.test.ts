import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ authenticatedRequest: vi.fn() }));
vi.mock("../app/services/supabase/convayAuth", () => ({
  convayAuth: { authenticatedRequest: mocks.authenticatedRequest },
}));

import { quickMeetingApi } from "../app/services/quickMeetingApi";

beforeEach(() => vi.resetAllMocks());

describe("Quick Meeting status requests", () => {
  it("forwards cancellation to the authenticated request", async () => {
    const controller = new AbortController();
    mocks.authenticatedRequest.mockResolvedValueOnce(new Response(JSON.stringify({ status: "active" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));

    await quickMeetingApi.state("meeting-id", controller.signal);
    expect(mocks.authenticatedRequest).toHaveBeenCalledWith(
      "/functions/v1/convay-quick-meeting",
      expect.objectContaining({ signal: controller.signal }),
    );
  });
});
