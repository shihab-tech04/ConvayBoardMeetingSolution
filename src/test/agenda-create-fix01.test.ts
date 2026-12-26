import { afterEach, expect, it, vi } from "vitest";
import { convayAuth } from "../app/services/supabase/convayAuth";
import { createAgendaStudioRpcClient } from "../app/components/agenda/studio/agendaStudioApi";

const request_id = "10684607-93dd-478b-b7c2-3d8df481bdf0";
const input = { request_id, root_id: "local", version_no: 1, expected_revision: null, args: {
  agenda: { agenda_title: "Review", agenda_studio: { recipients_to: [{user_id:"a"},{user_id:"b"}], recipients_cc: [{user_id:"c"}] } },
}};
afterEach(() => { vi.restoreAllMocks(); });
it("sends only setup fields and accepts the assigned root without changing local identity", async () => {
  const send = vi.spyOn(convayAuth,"authenticatedRequest").mockResolvedValue(Response.json({
    ok:true, operation:"setup_create", request_id, root_id:"AGD-1", version_no:1, revision:"1", status:"committed", committed:true, data:{root:{id:"AGD-1"}},
  }));
  const result = await createAgendaStudioRpcClient().invoke("setup_create",input);
  expect(JSON.parse(String(send.mock.calls[0][1]?.body)).p_request).toEqual({
    request_id,root_id:null,version_no:null,expected_revision:null,args:{title:"Review",to_user_ids:["a","b"],cc_user_ids:["c"]},
  });
  expect(input.root_id).toBe("local");
  expect(result).toMatchObject({ok:true,root_id:"AGD-1"});
});
it.each([[401,"PGRST301","session"],[403,"42501","permission"],[400,"22023","input"],[503,"503","server"]] as const)(
  "distinguishes HTTP %i",async(status,code,cause)=>{
    vi.spyOn(convayAuth,"authenticatedRequest").mockResolvedValue(Response.json({code,message:"error"},{status}));
    expect(await createAgendaStudioRpcClient().invoke("setup_create",input)).toMatchObject({ok:false,cause,authoritative_noncommit:status!==503});
  });
