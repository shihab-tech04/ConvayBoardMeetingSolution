import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readMeetingApprovalRecord } from "../app/pages/return-register/meetingApprovalPrerequisite";
import { convayAuth } from "../app/services/supabase/convayAuth";

const tenantA = "11111111-1111-4111-8111-111111111111";
const tenantB = "22222222-2222-4222-8222-222222222222";
const id = "MEETING-01";
const key = "convay.supabase.session.v1";
const seed = (user = "actor-a") => sessionStorage.setItem(key, JSON.stringify({
  accessToken: "jwt-" + user, refreshToken: "refresh-" + user, userId: user, expiresAt: Date.now() + 3600000,
}));
const row = (tenant: string | null, revision = 4) => ({record_id: id, tenant_id: tenant, revision, payload: {id}});
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {status, headers: {"Content-Type": "application/json"}});
const record = {id, tenant_id: tenantB, title: "Updated"}; // untrusted JSON tenant is not transport scope.
function mockTransport(handler: (url: URL, init?: RequestInit) => Response | Promise<Response>) {
  const mock = vi.fn((url: string, init?: RequestInit) => handler(new URL(url), init));
  vi.stubGlobal("fetch", mock);
  return mock;
}
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); seed(); });
afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); sessionStorage.clear(); });

describe("TEN-03 exact registry workspace and revision", () => {
  it.each([tenantA, null])("updates exactly the selected SQL workspace %s, never payload ownership", async tenant => {
    const fetcher = mockTransport((url, init) => {
      expect(url.searchParams.get("entity_key")).toBe("eq.bms.meetings");
      expect(url.searchParams.get("record_id")).toBe("eq." + id);
      expect(url.searchParams.get("tenant_id")).toBe(tenant === null ? "is.null" : "eq." + tenant);
      expect((init?.headers as Record<string,string>).Authorization).toBe("Bearer jwt-actor-a");
      if (init?.method === "PATCH") {
        expect(url.searchParams.get("revision")).toBe("eq.4");
        expect(JSON.parse(init.body as string)).toEqual({payload: record});
        return json([row(tenant, 5)]);
      }
      expect(url.searchParams.get("limit")).toBe("2");
      return json([row(tenant)]);
    });
    await expect(convayAuth.registry("bms.meetings", "update", record, 4, tenant)).resolves.toEqual({records: [], revision: 5, tenantId: tenant});
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("deletes only the prior SQL workspace and current revision", async () => {
    const fetcher = mockTransport((url, init) => {
      expect(url.searchParams.get("tenant_id")).toBe("eq." + tenantA);
      if (init?.method === "DELETE") expect(url.searchParams.get("revision")).toBe("eq.4");
      return json([row(tenantA)]);
    });
    await expect(convayAuth.registry("bms.meetings", "delete", {id}, 4, tenantA)).resolves.toMatchObject({tenantId: tenantA, revision: 4});
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it.each(["update", "delete"] as const)("never sends an unscoped %s, even when payload claims a tenant", async action => {
    const fetcher = mockTransport(() => { throw new Error("unexpected network"); });
    await expect(convayAuth.registry("bms.meetings", action, record, 4)).rejects.toThrow(/workspace/);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each([[], [row(tenantB)], [row(tenantA), row(tenantB)], [{record_id:id, revision:4}], [row(tenantA, 5)]].map(response => ({response})))("denies a missing, mismatched, ambiguous or stale preflight: $response", async ({response}) => {
    const fetcher = mockTransport((_url, init) => {
      expect(init?.method).toBeUndefined();
      return json(response);
    });
    await expect(convayAuth.registry("bms.meetings", "update", record, 4, tenantA)).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("does not accept a mutation acknowledgement with another workspace or unchanged revision", async () => {
    for (const wrong of [row(tenantB,5), row(tenantA,4)]) {
      mockTransport((_url, init) => json([init?.method === "PATCH" ? wrong : row(tenantA)]));
      await expect(convayAuth.registry("bms.meetings", "update", record, 4, tenantA)).rejects.toThrow();
    }
  });
  it("does not issue a mutation after a session change during preflight", async () => {
    const fetcher = mockTransport((_url, init) => {
      expect(init?.method).toBeUndefined();
      seed("actor-b");
      return json([row(tenantA)]);
    });
    await expect(convayAuth.registry("bms.meetings", "update", record, 4, tenantA)).rejects.toThrow(/session changed/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("rejects an unscoped ambiguous list instead of overwriting a cache keyed by bare IDs", async () => {
    mockTransport(() => json([row(tenantA), row(tenantB), row(null)]));
    await expect(convayAuth.registry("bms.meetings", "list")).rejects.toThrow(/ambiguous/);
  });
  it("enumerates the selected tenant separately, and denies contradictory SQL rows", async () => {
    for (const tenant of [tenantA, tenantB, null]) {
      mockTransport((url) => {
        expect(url.searchParams.get("tenant_id")).toBe(tenant === null ? "is.null" : "eq." + tenant);
        return json([row(tenant)]);
      });
      await expect(convayAuth.registry("bms.meetings", "list", undefined, undefined, tenant)).resolves.toEqual({ records: [row(tenant)] });
    }
    mockTransport(() => json([row(tenantB)]));
    await expect(convayAuth.registry("bms.meetings", "list", undefined, undefined, tenantA)).rejects.toThrow(/ambiguous/);
  });
  it("binds creation to the server-returned workspace without writing tenant metadata into SQL columns", async () => {
    const fetcher = mockTransport((url, init) => {
      expect(url.searchParams.get("select")).toBe("record_id,tenant_id,revision");
      expect(init?.method).toBe("POST");
      expect(JSON.parse(init.body as string)).toEqual({entity_key:"bms.meetings",record_id:id,payload:{id}});
      return json([row(tenantA,1)]);
    });
    await expect(convayAuth.registry("bms.meetings", "create", {id})).resolves.toEqual({records:[],revision:1,tenantId:tenantA});
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("rejects missing SQL ownership rather than assuming legacy", async () => {
    mockTransport(() => json([{record_id:id,revision:1,payload:{id}}]));
    await expect(convayAuth.registry("bms.meetings", "list")).rejects.toThrow(/workspace/);
  });
});

 describe("TEN-03 meeting approval selection and readback", () => {
  it.each([tenantA, null])("retains the originating SQL workspace across approval readback: %s", async tenant => {
    const requester = vi.fn(async (path: string) => {
      const url = new URL(path, "https://fixture.invalid");
      expect(url.searchParams.get("tenant_id")).toBe(tenant === null ? "is.null" : "eq." + tenant);
      return json([row(tenant)]);
    });
    await expect(readMeetingApprovalRecord(requester, id, tenant)).resolves.toEqual(row(tenant));
    await expect(readMeetingApprovalRecord(async () => json([row(tenantB)]), id, tenant)).rejects.toThrow();
  });
});
