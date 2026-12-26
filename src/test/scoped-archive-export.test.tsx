import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { store } from "../app/store/store";

const state = vi.hoisted(() => ({ permissions: new Set<string>(), epoch: 1, request: vi.fn() }));
vi.mock("../app/services/supabase/convayAccess", async original => ({
  ...await original<typeof import("../app/services/supabase/convayAccess")>(),
  useAccessSnapshot: () => ({ loaded: true }), readAccessSnapshot: () => ({ loaded: true }),
  hasAccess: (p: string) => state.permissions.has(p),
}));
vi.mock("../app/services/supabase/convayAuth", async original => ({
  ...await original<typeof import("../app/services/supabase/convayAuth")>(),
  getAuthSessionEpoch: () => state.epoch, convayAuth: { authenticatedRequest: state.request },
}));
import { ArchiveRecordActions } from "../app/pages/archive-reports/ArchiveRecordActions";
import { buildArchiveRecordHtml, fetchArchiveSnapshot, type ArchiveSnapshot } from "../app/pages/archive-reports/scopedArchiveExport";

const snapshot: ArchiveSnapshot = {
  id: "m1", tenant_id: "11111111-1111-4111-8111-111111111111", revision: 3, updated_at: "2026-12-20T10:00:00Z",
  meeting: { meeting_id: "M1", meeting_title: "<script>alert('x')</script>" },
  sections: [{ key: "bms.minutes", label: "Minutes", records: [{ id: "min1", revision: 2, fields: { discussion_summary: "বাংলা & <tag>" } }] }],
  audit_events: [{ event_id: "registry:1", entity: "bms.meetings", id: "m1", revision: "3", action: "UPDATE", at: "2026-12-20T10:00:00Z" }],
  audit_available: true, restricted_sections: ["Documents"], unresolved_agenda_links: 1, fingerprint: "a".repeat(32),
};
const response = (value: unknown, ok = true) => ({ ok, json: async () => value });
const mount = () => render(<Provider store={store}><ArchiveRecordActions recordId="m1" /></Provider>);
const grant = (...perms: string[]) => perms.forEach(p => state.permissions.add(p));
beforeEach(() => { state.permissions.clear(); state.epoch = 1; state.request.mockReset(); });

describe("scoped archive output", () => {
  it("requires archive, meeting and separate output permissions", () => {
    grant("arc_view", "rep_export"); mount();
    expect(screen.queryByRole("button", { name: "Export record" })).toBeNull();
    expect(state.request).not.toHaveBeenCalled();
  });
  it("requests print authorization and renders only the returned snapshot", async () => {
    grant("arc_view", "mtg_view", "rep_print");
    state.request.mockResolvedValue(response(snapshot));
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    mount(); fireEvent.click(screen.getByRole("button", { name: "Print record" }));
    await waitFor(() => expect(print).toHaveBeenCalled());
    expect(JSON.parse(state.request.mock.calls[0][1].body)).toEqual({ p_record_id: "m1", p_purpose: "print" });
    expect(document.querySelector("#convay-archive-print")).toHaveTextContent("বাংলা & <tag>");
    expect(document.querySelector("#convay-archive-print")).toHaveTextContent("Some linked agendas");
    fireEvent(window, new Event("afterprint"));
    await waitFor(() => expect(document.querySelector("#convay-archive-print")).toBeNull());
    print.mockRestore();
  });
  it("rejects wrong records, malformed data and denied requests", async () => {
    state.request.mockResolvedValueOnce(response({ ...snapshot, id: "m2" }))
      .mockResolvedValueOnce(response({ ...snapshot, sections: [{ key: "x", label: "x", records: [{ id: "x", revision: 1, fields: { secret: {} } }] }] }))
      .mockResolvedValueOnce(response({ message: "Access denied" }, false));
    await expect(fetchArchiveSnapshot("m1", "export")).rejects.toThrow("Invalid archive output");
    await expect(fetchArchiveSnapshot("m1", "export")).rejects.toThrow("Invalid archive output");
    await expect(fetchArchiveSnapshot("m1", "export")).rejects.toThrow("Access denied");
  });
  it("does not print after the session or permissions change", async () => {
    grant("arc_view", "mtg_view", "rep_print");
    let resolve!: (v: unknown) => void;
    state.request.mockReturnValue(new Promise(r => { resolve = r; }));
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    mount(); fireEvent.click(screen.getByRole("button", { name: "Print record" }));
    state.epoch++; resolve(response(snapshot));
    await waitFor(() => expect(screen.queryByText("Preparing authorized record…")).toBeNull());
    expect(print).not.toHaveBeenCalled();
    expect(document.querySelector("#convay-archive-print")).toBeNull();
    print.mockRestore();
  });
  it("escapes content and preserves Bengali and disclosure notices in the download", () => {
    const en = buildArchiveRecordHtml(snapshot, "en"), bn = buildArchiveRecordHtml(snapshot, "bn");
    expect(en).not.toContain("<script>"); expect(en).toContain("&lt;script&gt;");
    expect(en).toContain("বাংলা &amp; &lt;tag&gt;"); expect(en).toContain("Some sections are unavailable");
    expect(bn).toContain('lang="bn"'); expect(bn).toContain("সভা রেকর্ড");
  });
  it("downloads only after an export-specific server check", async () => {
    grant("arc_view", "mtg_view", "rep_export");
    state.request.mockResolvedValue(response(snapshot));
    const create = vi.fn(() => "blob:archive"), revoke = vi.fn();
    const oldCreate = URL.createObjectURL, oldRevoke = URL.revokeObjectURL;
    URL.createObjectURL = create; URL.revokeObjectURL = revoke;
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    mount(); fireEvent.click(screen.getByRole("button", { name: "Export record" }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(JSON.parse(state.request.mock.calls[0][1].body).p_purpose).toBe("export");
    expect(create).toHaveBeenCalled();
    click.mockRestore(); URL.createObjectURL = oldCreate; URL.revokeObjectURL = oldRevoke;
  });
});
