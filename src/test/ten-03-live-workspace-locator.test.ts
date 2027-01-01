import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { meetingLookupParams, uniqueSavedMeeting, assertExpectedLiveSession } from "../../supabase/functions/convay-livekit/tenantScope";
import { bindEntityWorkspace } from "../app/hooks/entityRecordScope";
import { uniqueLiveWorkspaceMeeting, liveWorkspaceRows, verifyLiveScopeReceipt, liveWorkspaceSessionKey } from "../app/pages/meetings/savedMeetingScope";
import { readLiveAttendance, commitLiveAttendance } from "../app/pages/meetings/regularMeetingAttendanceTransport";
import { convayAuth } from "../app/services/supabase/convayAuth";
const alpha = "11111111-1111-4111-8111-111111111111";
const beta = "22222222-2222-4222-8222-222222222222";
const row = (tenant_id: string | null) => ({ tenant_id, record_id: "M-1", payload: { id: "M-1", meeting_id: "M-1" } });
const meeting = (tenant: string | null, id = "M-1") => bindEntityWorkspace({ id, meeting_id: "M-1", tenant_id: tenant === alpha ? beta : alpha }, tenant);
const initial = {
  meetingId: "M-1", participantId: "U-1", requestId: "read-1", attendanceId: "", status: "Not Joined",
  attendanceRevision: 0, quorum: { revision: 0, required: 1, present: 0, met: false }, attendanceMap: {},
};
function reply(data: unknown) { return Promise.resolve(new Response(JSON.stringify(data))); }
afterEach(() => vi.restoreAllMocks());
describe("TEN-03 exact saved meeting workspace locator", () => {
  it.each([alpha, beta, null])("scopes the RLS lookup and independently checks the returned tenant %s", tenant => {
    expect(meetingLookupParams("M-1", tenant).get("tenant_id")).toBe(tenant === null ? "is.null" : "eq." + tenant);
    expect(uniqueSavedMeeting([row(tenant)], "M-1", tenant)).toEqual(row(tenant));
    expect(() => uniqueSavedMeeting([row(tenant === alpha ? beta : alpha)], "M-1", tenant)).toThrow(/workspace/);
  });
  it("keeps unspecified scope distinct from legacy; rejects unexpected same-tenant aliases and malformed selectors", () => {
    expect(meetingLookupParams("M-1").has("tenant_id")).toBe(false);
    expect(() => meetingLookupParams("M-1", "x,tenant_id.is.null")).toThrow();
    expect(() => uniqueSavedMeeting([row(alpha), row(beta)], "M-1")).toThrow(/Ambiguous/);
    expect(() => uniqueSavedMeeting([row(alpha), row(alpha)], "M-1", alpha)).toThrow(/Ambiguous/);
    expect(uniqueSavedMeeting([], "M-1", alpha)).toBeNull();
  });
  it("rejects a retired or malformed expected session before provider issuance", () => {
    expect(() => assertExpectedLiveSession("SES-1", "SES-1")).not.toThrow();
    expect(() => assertExpectedLiveSession("SES-1", "SES-1-R1")).toThrow(/session changed/);
    expect(() => assertExpectedLiveSession(null, "SES-1")).toThrow();
    expect(() => assertExpectedLiveSession("bad,session", "bad,session")).toThrow();
  });
  it("never resolves ambiguous routes, unscoped records, or foreign linked records from a payload tenant hint", () => {
    const a = meeting(alpha); const b = meeting(beta, "M-OTHER"); const legacy = meeting(null);
    const missing = { id: "M-1", meeting_id: "M-1", tenant_id: alpha };
    expect(uniqueLiveWorkspaceMeeting([a], "M-1")).toBe(a);
    expect(uniqueLiveWorkspaceMeeting([a,b], "M-1")).toBeUndefined();
    expect(uniqueLiveWorkspaceMeeting([missing], "M-1")).toBeUndefined();
    expect(liveWorkspaceRows([a,b,legacy,missing], alpha)).toEqual([a]);
    expect(liveWorkspaceRows([a,b,legacy,missing], null)).toEqual([legacy]);
    expect(liveWorkspaceRows([a,b,legacy,missing], undefined)).toEqual([]);
  });
  it("separates browser drafts by actor, workspace and meeting without importing bare-ID drafts", () => {
    expect(new Set([
      liveWorkspaceSessionKey(alpha,"actor-1","M-1"),liveWorkspaceSessionKey(beta,"actor-1","M-1"),
      liveWorkspaceSessionKey(null,"actor-1","M-1"),liveWorkspaceSessionKey(alpha,"actor-2","M-1"),
      liveWorkspaceSessionKey(alpha,"actor-1","M-2"),
    ]).size).toBe(5);
    expect(liveWorkspaceSessionKey(undefined,"actor-1","M-1")).toBeUndefined();
    expect(liveWorkspaceSessionKey(alpha,"","M-1")).toBeUndefined();
    expect(liveWorkspaceSessionKey(null,"actor-1","M-1")).not.toBe("bms.live.M-1");
  });
  it("requires company receipt tenant and session, while a legacy gateway can omit its scope but never contradict it", () => {
    expect(() => verifyLiveScopeReceipt({ tenantId: alpha, sessionId: "SES-1" }, alpha, "SES-1")).not.toThrow();
    for (const result of [{}, {tenantId:alpha}, {sessionId:"SES-1"}, {tenantId:beta,sessionId:"SES-1"}, {tenantId:alpha,sessionId:"old"}]) {
      expect(() => verifyLiveScopeReceipt(result, alpha, "SES-1")).toThrow(/session or tenant/);
    }
    expect(() => verifyLiveScopeReceipt({}, null, "SES-1")).not.toThrow();
    expect(() => verifyLiveScopeReceipt({tenantId:alpha,sessionId:"SES-1"}, null, "SES-1")).toThrow();
  });
  it("submits the explicit SQL-selected tenant on the initial attendance read, commit and independent readback", async () => {
    const calls: Record<string, unknown>[] = [];
    let saved: Record<string, unknown> | undefined;
    vi.spyOn(convayAuth,"authenticatedRequest").mockImplementation(async (_path, init) => {
      const body=JSON.parse(String(init?.body)); calls.push(body);
      if(body.action==="commit") {
        saved = {...initial, requestId:body.requestId, attendanceId:"ATT-1", status:"Present", attendanceRevision:1,
          quorum:{revision:1,required:1,present:1,met:true}, attendanceMap:{"U-1":"Present"}, tenantId:alpha, sessionId:"SES-1"};
        return reply(saved);
      }
      return reply(saved ?? {...initial,tenantId:alpha,sessionId:"SES-1"});
    });
    await expect(commitLiveAttendance("M-1","U-1","Present","Online",()=>true,"SES-1",alpha)).resolves.toMatchObject({tenantId:alpha, sessionId:"SES-1", status:"Present"});
    expect(calls.map(c=>[c.action,c.expectedTenantId,c.expectedSessionId])).toEqual([
      ["readback",alpha,"SES-1"], ["commit",alpha,"SES-1"], ["readback",alpha,"SES-1"],
    ]);
  });
  it.each([{}, {tenantId:beta,sessionId:"SES-1"}, {tenantId:alpha,sessionId:"old"}])("never commits if initial company readback is absent or wrong %j", async scope => {
    const auth=vi.spyOn(convayAuth,"authenticatedRequest").mockImplementation(async ()=>reply({...initial,...scope}));
    await expect(commitLiveAttendance("M-1","U-1","Present","Online",()=>true,"SES-1",alpha)).rejects.toThrow();
    expect(auth).toHaveBeenCalledTimes(1);
  });
  it("rejects a missing scoped company command acknowledgement before independent readback", async () => {
    const calls: string[] = [];
    vi.spyOn(convayAuth,"authenticatedRequest").mockImplementation(async (_path,init)=>{
      const body=JSON.parse(String(init?.body)); calls.push(body.action);
      return reply(body.action==="readback"?{...initial,tenantId:alpha,sessionId:"SES-1"}:{...initial,requestId:body.requestId,status:"Present"});
    });
    await expect(commitLiveAttendance("M-1","U-1","Present","Online",()=>true,"SES-1",alpha)).rejects.toThrow(/acknowledgement/);
    expect(calls).toEqual(["readback","commit"]);
  });
  it("never falls back to mixed workspace merely because expected session isn't available", async () => {
    const auth=vi.spyOn(convayAuth,"authenticatedRequest").mockImplementation(async ()=>reply(initial));
    await expect(readLiveAttendance("M-1","U-1",undefined,alpha)).rejects.toThrow();
    expect(JSON.parse(String(auth.mock.calls[0][1]?.body))).toMatchObject({expectedTenantId:alpha});
  });
  it("wires selected scope into both Edge gateways and the one shared saved-meeting media path", () => {
    for (const path of ["convay-livekit","convay-attendance"]) {
      const s=readFileSync("supabase/functions/"+path+"/index.ts","utf8");
      expect(s).toContain("meetingLookupParams(id, expectedTenantId)");
      expect(s).toContain("jwt), id, expectedTenantId)");
      expect(s).toContain("savedMeeting(meetingId, jwt, expectedTenantId)");
    }
    const edge=readFileSync("supabase/functions/convay-livekit/index.ts","utf8");
    expect(edge.indexOf("assertExpectedLiveSession(expectedSessionId, session.id)")).toBeLessThan(edge.indexOf("new AccessToken("));
    const ws=readFileSync("src/app/pages/meetings/LiveMeetingWorkspace.tsx","utf8");
    expect(ws).toContain("uniqueLiveWorkspaceMeeting(meetings, props.meetingId, props.workspaceSelection)");
    expect(ws).toContain("key={cacheKey}");
    expect(ws).toContain("localStorage.getItem(cacheKey)");
    expect(ws).toContain("expectedTenantId={meetingWorkspace} expectedSessionId={onlineSessionId}");
    expect(ws).toContain("readLiveAttendance(meetingId, target, gate.sessionId, meetingWorkspace)");
    const media=readFileSync("src/app/pages/meetings/LiveMeetingMedia.tsx","utf8");
    expect(media.indexOf("verifyLiveScopeReceipt(access, expectedTenantId, expectedSessionId)")).toBeLessThan(media.indexOf("await nextRoom.connect("));
    expect(media).toContain("[meetingId, expectedTenantId, expectedSessionId, attempt]");
  });
});
