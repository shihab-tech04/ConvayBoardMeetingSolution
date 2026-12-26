import { afterEach, describe, expect, it, vi } from "vitest";
import { waitForAgendaRenderer } from "../app/components/agenda/studio/agendaStudioRendererReadiness";
import { createAgendaStudioRpcClient } from "../app/components/agenda/studio/agendaStudioApi";
import { convayAuth } from "../app/services/supabase/convayAuth";

afterEach(() => vi.restoreAllMocks());
const request = {
  request_id: "11111111-1111-4111-8111-111111111111", root_id: "AGD-1",
  version_no: 1, expected_revision: "1", args: {}, submission_locale: "en" as const,
};

describe("agenda renderer readiness", () => {
  it("waits for certification and resets the visible state", async () => {
    let clock = 0;
    const states: boolean[] = [];
    const probe = vi.fn()
      .mockResolvedValueOnce(Response.json({ status: "starting" }))
      .mockResolvedValueOnce(Response.json({ status: "ready" }));
    expect(await waitForAgendaRenderer({
      request: probe, now: () => clock, sleep: async (ms) => { clock += ms; },
      onWaiting: (v) => states.push(v),
    })).toBe("ready");
    expect(probe).toHaveBeenCalledTimes(2);
    expect(states).toEqual([true, false]);
  });

  it("bounds transient failures and never treats failed certification as ready", async () => {
    let clock = 0;
    expect(await waitForAgendaRenderer({
      request: async () => { throw Error("network"); }, timeoutMs: 6000,
      now: () => clock, sleep: async (ms) => { clock += ms; },
    })).toBe("timeout");
    expect(clock).toBe(6000);
    expect(await waitForAgendaRenderer({
      request: async () => Response.json({ status: "unavailable" }),
    })).toBe("unavailable");
    expect(await waitForAgendaRenderer({
      request: async () => { throw Object.assign(Error("denied"), { httpStatus: 401 }); },
    })).toBe("auth");
  });

  it("does not probe after cancellation", async () => {
    const abort = new AbortController();
    abort.abort();
    const probe = vi.fn();
    expect(await waitForAgendaRenderer({ request: probe, signal: abort.signal })).toBe("aborted");
    expect(probe).not.toHaveBeenCalled();
  });

  it("only dispatches the mutation after a successful readiness response", async () => {
    const send = vi.spyOn(convayAuth, "authenticatedRequest")
      .mockResolvedValueOnce(Response.json({ status: "ready" }))
      .mockResolvedValueOnce(Response.json({ ok: false }));
    await createAgendaStudioRpcClient().invoke("send_submit", request);
    expect(send.mock.calls.map(([path, init]) => [path, init?.method])).toEqual([
      ["/functions/v1/convay-agenda-submit?action=renderer_readiness", "GET"],
      ["/functions/v1/convay-agenda-submit", "POST"],
    ]);
    expect(JSON.parse(String(send.mock.calls[1][1]?.body)).p_locale).toBe("en");
  });

  it("reports an authoritative pre-dispatch failure without sending a mutation", async () => {
    const send = vi.spyOn(convayAuth, "authenticatedRequest")
      .mockResolvedValue(Response.json({ status: "unavailable" }));
    expect(await createAgendaStudioRpcClient().invoke("send_submit", request)).toMatchObject({
      ok: false, request_id: request.request_id, classification: "pre_dispatch_validation",
      authoritative_noncommit: true,
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][1]?.method).toBe("GET");
  });
});
