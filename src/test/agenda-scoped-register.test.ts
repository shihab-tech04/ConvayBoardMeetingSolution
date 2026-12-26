import { describe, expect, it, vi } from "vitest";
import { fetchScopedAgendaRegister, type ScopedAgendaRegisterRow } from "../app/components/agenda/studio/agendaScopedRegister";

const row = (i: number): ScopedAgendaRegisterRow => ({
  root_id: `AGD-${i}`, version_no: 1, status: "Pending Approval",
  title: `Agenda ${i}`, reference: `AGD-${i}`, confidentiality: "Internal",
  purpose: "For Discussion", item_purposes: [], owner_name: "Maker",
  updated_at: "2026-12-21T00:00:00Z", historical: false, is_maker: false,
  is_cc: false, pending_mine: true, child_count: 1, required_count: 1, approved_count: 0,
});
const page = (rows: ScopedAgendaRegisterRow[], total: number, offset: number, actor = "actor", tenant = "tenant") =>
  new Response(JSON.stringify({ actor_id: actor, tenant_id: tenant, limit: 100, offset, total, rows }));

describe("scoped agenda register", () => {
  it("loads all pages for the exact actor and company", async () => {
    const first = Array.from({ length: 100 }, (_, i) => row(i));
    const request = vi.fn()
      .mockResolvedValueOnce(page(first, 101, 0))
      .mockResolvedValueOnce(page([row(100)], 101, 100));
    const signal = new AbortController().signal;
    const result = await fetchScopedAgendaRegister("actor", "tenant", signal, request);
    expect(result).toHaveLength(101);
    expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ p_tenant: "tenant", p_limit: 100, p_offset: 100 });
    expect(request.mock.calls[0][1].signal).toBe(signal);
  });

  it("accepts an empty authorized register", async () => {
    expect(await fetchScopedAgendaRegister("actor", null, new AbortController().signal,
      vi.fn().mockResolvedValue(page([], 0, 0)))).toEqual([]);
  });

  it("rejects cross-account, cross-company and malformed responses", async () => {
    for (const response of [
      page([row(1)], 1, 0, "other"), page([row(1)], 1, 0, "actor", "other"),
      page([], 1, 0), page([{ ...row(1), version_no: 0 }], 1, 0),
    ]) {
      await expect(fetchScopedAgendaRegister("actor", "tenant", new AbortController().signal,
        vi.fn().mockResolvedValue(response))).rejects.toThrow();
    }
  });

  it("rejects changed or duplicated pages", async () => {
    const first = Array.from({ length: 100 }, (_, i) => row(i));
    for (const second of [page([row(100)], 102, 100), page([row(0)], 101, 100)]) {
      const request = vi.fn().mockResolvedValueOnce(page(first, 101, 0)).mockResolvedValueOnce(second);
      await expect(fetchScopedAgendaRegister("actor", "tenant", new AbortController().signal, request)).rejects.toThrow();
    }
  });
});
