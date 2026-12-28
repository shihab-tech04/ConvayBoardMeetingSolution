import { describe, expect, it } from "vitest";
import { attendanceScope, verifyScopedReceipt } from "../../supabase/functions/convay-attendance/scopedReceipt";

const tenant = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const other = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const scope = { tenantId: tenant, sessionId: "SES-1" };
const receipt = { ...scope, meetingId: "MTG-1", participantId: "member-1", attendanceMode: "Online" };

describe("attendance gateway scope", () => {
  it("preserves unscoped legacy reads and writes without a session parameter", () => {
    expect(attendanceScope(null, undefined, undefined, undefined, "readback")).toBeNull();
    expect(attendanceScope(null, "SES-1", undefined, undefined, "commit")).toBeNull();
    expect(attendanceScope(null, "SES-1", "SES-1", null, "commit")).toBeNull();
  });
  it("rejects a stale legacy session when the client supplies a precondition", () => {
    expect(() => attendanceScope(null, "SES-2", "SES-1", null, "commit")).toThrow(/session changed/);
  });
  it("requires a matching persisted company session and commit tenant", () => {
    expect(attendanceScope(tenant, "SES-1", "SES-1", undefined, "readback")).toEqual(scope);
    expect(attendanceScope(tenant, "SES-1", "SES-1", tenant, "commit")).toEqual(scope);
    expect(() => attendanceScope(tenant, "SES-1", undefined, undefined, "readback")).toThrow(/session changed/);
    expect(() => attendanceScope(tenant, "SES-1", "SES-1", undefined, "commit")).toThrow(/authorization denied/);
    expect(() => attendanceScope(tenant, "SES-1", "SES-1", other, "commit")).toThrow(/authorization denied/);
    expect(() => attendanceScope(undefined, "SES-1", "SES-1", undefined, "readback")).toThrow(/authorization denied/);
  });
  it.each([{ tenantId: other }, { sessionId: "SES-2" }, { meetingId: "MTG-2" }, { participantId: "other" }])(
    "rejects contradictory scoped receipt %j", patch => {
      expect(() => verifyScopedReceipt({ ...receipt, ...patch }, scope, "MTG-1", "member-1")).toThrow(/scope changed/);
    });
  it("requires exact company mode proof on command acknowledgement", () => {
    expect(verifyScopedReceipt(receipt, scope, "MTG-1", "member-1", "Online")).toEqual(receipt);
    expect(() => verifyScopedReceipt({ ...receipt, attendanceMode: "In-Person" }, scope, "MTG-1", "member-1", "Online")).toThrow(/mode/);
  });
});
