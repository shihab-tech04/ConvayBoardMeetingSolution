import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { bindEntityWorkspace } from "../app/hooks/entityRecordScope";
import { liveMeetingRoute, parseLiveWorkspaceSelection, savedLiveMeetingUrl, savedLiveWorkspaceSelection, selectedLiveMeetingRoute } from "../app/utils/liveMeetingLink";
import { uniqueLiveWorkspaceMeeting } from "../app/pages/meetings/savedMeetingScope";

const a="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",b="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const record=(scope:string|null,id="RID",mid="MTG-SAME")=>bindEntityWorkspace({id,meeting_id:mid},scope);
const alpha=record(a),beta=record(b),legacy=record(null),unknown={id:"RID",meeting_id:"MTG-SAME",tenant_id:a};
const all=[alpha,beta,legacy];
const select=(query:string)=>parseLiveWorkspaceSelection(new URLSearchParams(query));
describe("TEN-03 authoritative selected workspace live route",()=>{
  it("uses the same route and entry action for explicit company and legacy",()=>{
    expect(liveMeetingRoute("MTG-SAME","start_meeting",a)).toBe("/meetings/MTG-SAME/live?entry=start_meeting&workspace="+a);
    expect(liveMeetingRoute("MTG-SAME","resume_meeting",null)).toBe("/meetings/MTG-SAME/live?entry=resume_meeting&workspace=legacy");
    expect(liveMeetingRoute("MTG-SAME","join_meeting")).toBe("/meetings/MTG-SAME/live?entry=join_meeting");
    expect(liveMeetingRoute("MTG-SAME","join_meeting","tenant&entry=start_meeting")).toBeNull();
  });
  it("selects a SQL-backed company or explicit legacy despite same business and record IDs",()=>{
    expect(uniqueLiveWorkspaceMeeting(all,"MTG-SAME",select("workspace="+a))).toBe(alpha);
    expect(uniqueLiveWorkspaceMeeting(all,"MTG-SAME",select("workspace="+b.toUpperCase()))).toBe(beta);
    expect(uniqueLiveWorkspaceMeeting(all,"MTG-SAME",select("workspace=legacy"))).toBe(legacy);
    expect(uniqueLiveWorkspaceMeeting(all,"MTG-SAME",select(""))).toBeUndefined();
  });
  it.each(["workspace=","workspace=undefined","workspace=null","workspace=legacy&workspace=legacy","workspace="+a+"&workspace="+b,"workspace=%20"+a])("invalid or duplicate URL scope fails closed even for a uniquely visible row (%s)",query=>{
    expect(select(query)).toEqual({kind:"invalid"});
    expect(uniqueLiveWorkspaceMeeting([alpha],"MTG-SAME",select(query))).toBeUndefined();
  });
  it("never broadens a denied or stale selector to another visible workspace",()=>{
    expect(uniqueLiveWorkspaceMeeting([beta,legacy],"MTG-SAME",select("workspace="+a))).toBeUndefined();
    expect(uniqueLiveWorkspaceMeeting([unknown],"MTG-SAME",select("workspace="+a))).toBeUndefined();
    expect(uniqueLiveWorkspaceMeeting([alpha,record(a,"RID-OTHER")],"MTG-SAME",select("workspace="+a))).toBeUndefined();
    // Same-scope record alias must not shadow canonical route.
    expect(uniqueLiveWorkspaceMeeting([alpha,record(a,"MTG-SAME","OTHER")],"MTG-SAME",select("workspace="+a))).toBeUndefined();
  });
  it("only selected authoritative row drives dashboard and invitation links",()=>{
    expect(savedLiveWorkspaceSelection(alpha)).toEqual({kind:"explicit",tenantId:a});
    expect(savedLiveWorkspaceSelection(legacy)).toEqual({kind:"explicit",tenantId:null});
    expect(savedLiveWorkspaceSelection(unknown)).toEqual({kind:"invalid"});
    const url=savedLiveMeetingUrl(beta,"https://example.test","/Convay/");
    expect(url).toBe("https://example.test/Convay/meetings/MTG-SAME/live?entry=join_meeting&workspace="+b);
    expect(savedLiveMeetingUrl(unknown,"https://example.test")).toBeNull();
  });
  it("resolves fresh exact registry matches, preserving scope, never first-match by business ID",()=>{
    expect(selectedLiveMeetingRoute(beta,all,"join_meeting")).toContain("workspace="+b);
    expect(selectedLiveMeetingRoute(legacy,all,"resume_meeting")).toContain("workspace=legacy");
    expect(selectedLiveMeetingRoute(unknown,all,"join_meeting")).toBeNull();
    expect(selectedLiveMeetingRoute(beta,[alpha,legacy],"join_meeting")).toBeNull();
    expect(selectedLiveMeetingRoute(unknown,[alpha],"join_meeting")).toContain("workspace="+a);
    expect(selectedLiveMeetingRoute({...unknown,id:"OTHER"},[alpha],"join_meeting")).toBeNull();
    expect(selectedLiveMeetingRoute(alpha,[alpha,record(a)],"join_meeting")).toBeNull();
  });
  it("routes register, overview and dashboard to the single existing panel",()=>{
    const get=(p:string)=>readFileSync("src/app/"+p,"utf8");
    expect(get("pages/meetings/LiveMeetingPage.tsx")).toContain("const workspaceSelection = parseLiveWorkspaceSelection(searchParams)");
    expect(get("pages/meetings/LiveMeetingPage.tsx")).toContain("key={workspaceKey}");
    expect(get("pages/meetings/LiveMeetingWorkspace.tsx")).toContain("uniqueLiveWorkspaceMeeting(meetings, props.meetingId, props.workspaceSelection)");
    expect(get("pages/dashboard/DashboardPage.tsx")).toContain("workspaceSelection={liveMeeting.workspaceSelection}");
    for(const file of ["OnlineReturnRegisterPage.tsx","ReturnViewApprovalPage.tsx"]) {
      const src=get("pages/return-register/"+file);
      expect(src).toContain("selectedLiveMeetingRoute(row,registry.items,entry)");
      expect(src).not.toContain("/live?entry=");
    }
  });
});
