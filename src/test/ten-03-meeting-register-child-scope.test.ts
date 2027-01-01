import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { bindEntityWorkspace } from "../app/hooks/entityRecordScope";
import { meetingRegisterWorkspaceRows } from "../app/pages/return-register/meetingRegisterWorkspaceRows";

const alpha = "10000000-0000-0000-0000-000000000001";
const beta = "20000000-0000-0000-0000-000000000002";
const id = "MEETING-SAME";
const make = (label: string, scope: string | null | undefined) =>
  bindEntityWorkspace({id, meeting_id:id, label, tenant_id: alpha},scope);

describe("TEN-03 meeting register related rows", () => {
  const a = make("Alpha", alpha), b = make("Beta", beta);
  const legacy = make("Legacy", null), unknown = make("Unknown", undefined);
  const children = [a,b,legacy,unknown];
  it("matches the selected SQL workspace even when all business IDs and payload hints collide", () => {
    expect(meetingRegisterWorkspaceRows(a,children)).toEqual([a]);
    expect(meetingRegisterWorkspaceRows(b,children)).toEqual([b]);
    expect(meetingRegisterWorkspaceRows(legacy,children)).toEqual([legacy]);
  });
  it("denies every relationship if scope is omitted, not an inferred legacy workspace", () => {
    expect(meetingRegisterWorkspaceRows(unknown,children)).toEqual([]);
    expect(meetingRegisterWorkspaceRows(a,[unknown,b,legacy])).toEqual([]);
  });
  it("scopes every register enrichment collection, including restored draft children and quorum inputs", () => {
    const page=readFileSync("src/app/pages/return-register/OnlineReturnRegisterPage.tsx","utf8");
    const region=page.slice(page.indexOf("const rows = registry.items.map(m => {"),page.indexOf("const kpis = buildPageKpis"));
    for(const collection of ["participantRegistry","rsvpRegistry","boardPackRegistry","participantLinkRegistry","agendaLinkRegistry","meetingDocLinkRegistry","agendaRegistry","agendaDocLinkRegistry","documentRegistry","govRegistry","quorumRuleRegistry"]){
      expect(region).toContain("scoped("+collection+".items)");
      expect(region.match(new RegExp(collection+"\\.items","g"))?.length).toBe(1);
    }
    expect(region).toContain("tenant={entityWorkspace(row)}");
    expect(region).not.toContain("workspaces.get(");
    expect(region).toContain("}, entityWorkspace(m));");
    expect(region).toContain("governanceBodies: scopedBodies");
    expect(region).toContain("quorumRules: scopedRules");
    expect(region).toContain("const restoredAdditionalDocs = scopedDocumentLinks");
  });
});
