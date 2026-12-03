import { describe, it, expect } from "vitest";
import type { AgendaSubmission } from "../app/data/boardMeetingData";
import { meetingAgendaOutline, meetingAgendaDuration, meetingAgendaRelatedIds } from "../app/pages/return-register/meetingAgendaProjection";
const row = (id: string, parent: string | null, duration: string, extra = {}) =>
  ({ id, agenda_id: id, parent_agenda_id: parent, estimated_duration: duration, ...extra }) as unknown as AgendaSubmission;
describe("AG-15/16/17 recursive agenda meeting projection", () => {
  const root = row("root", null, "1h 15m", {agenda_id:"AGD-ROOT"});
  const first = row("child", "AGD-ROOT", "20 min", {display_order:1,agenda_id:"AGD-CHILD"});
  const grand = row("grand", "child", "10 min", {agenda_id:"AGD-GRAND"});
  const second = row("second", "root", "5 min", {display_order:2});
  const rows = [second, grand, first, root, row("unrelated", null, "90 min")];
  it("includes L3 in duration and depth-first preview with stable ordering", () => {
    expect(meetingAgendaDuration(root, rows)).toBe(110);
    expect(meetingAgendaOutline(root, rows).map(r => [r.item.id,r.outline,r.level])).toEqual([
      ["child","1.1",2],["grand","1.1.1",3],["second","1.2",2],
    ]);
  });
  it("collects both record and agenda IDs for linked and related documents", () => {
    expect([...meetingAgendaRelatedIds(["AGD-ROOT"],rows)].sort()).toEqual(
      ["root","AGD-ROOT","child","AGD-CHILD","grand","AGD-GRAND","second"].sort());
  });
  it("excludes archived records, but traverses their active descendants", () => {
    const archive = {...first, archived_at:"2026-12-03T00:00:00Z"};
    const data = [root, archive, grand, second];
    expect(meetingAgendaDuration(root,data)).toBe(90);
    expect(meetingAgendaRelatedIds(["root"],data).has("child")).toBe(false);
    expect(meetingAgendaRelatedIds(["root"],data).has("grand")).toBe(true);
  });
  it("ignores duplicate/cyclic source records and unavailable selections", () => {
    expect(meetingAgendaOutline(root,[...rows,{...root,parent_agenda_id:"grand"},first])).toHaveLength(3);
    expect(meetingAgendaRelatedIds(["missing"],rows).size).toBe(0);
  });
});
