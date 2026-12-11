import {describe,it,expect,vi} from "vitest";
import {promoteTemporaryAgendaToStudio,type TemporaryAgendaWithProvenance} from "../app/components/agenda/studio/agendaLifecycleIntegration";
import type {AgendaStudioRpcTransport,AgendaStudioBackendCapabilities} from "../app/components/agenda/studio/agendaStudioApi";

describe("C16 immutable promotion wire contract",()=>{
 const tenant="11111111-1111-4111-8111-111111111111",hash="a".repeat(64);
 const id="22222222-2222-4222-8222-222222222222",source="TEMP-1",promoted="AGD-1",meeting="MTG-1";
 const item={id:source,agenda_title:"Temporary item",meeting_id:meeting,source_meeting_id:meeting,is_temporary:true,approval_status:"Approved"} as TemporaryAgendaWithProvenance;
 const data={promoted_agenda_id:promoted,source_temp_agenda_id:source,source_meeting_id:meeting,source_revision:"7",source_unchanged:true,source_sha256:hash,promoted_revision:"1",approval_status:"Draft"};
 const response={ok:true,request_id:id,operation:"temp_agenda_promote",root_id:source,version_no:1,tenant_id:tenant,revision:"7",status:"committed",data};
 const root={id:promoted,tenant_id:tenant,studio_root_id:promoted,studio_version_no:1,is_temporary:false,approval_status:"Draft",source_temporary_agenda_id:source,source_meeting_id:meeting,source_temporary_revision:"7",source_temporary_sha256:hash};
 function setup(overrides:{receipt?:Record<string,unknown>;readRoot?:Record<string,unknown>;data?:Record<string,unknown>}={}){
  const ack={...response,data:{...data,...overrides.data}};
  const lookup=vi.fn(async()=>({...ack,...overrides.receipt}));
  const invoke=vi.fn(async(op:string,req:{request_id:string})=>op==="draft_read"?
   {ok:true,request_id:req.request_id,root_id:promoted,version_no:1,tenant_id:tenant,data:{root:{...root,...overrides.readRoot},revisions:{[promoted]:"1"}}}:ack);
  const rpcClient={invoke,lookupOperationResult:lookup,probeCapabilities:vi.fn(),resetCapabilityCache:vi.fn()} as unknown as AgendaStudioRpcTransport;
  const params={rpcClient,capabilities:{rpcAvailable:true,c16TempPromoteAvailable:true} as AgendaStudioBackendCapabilities,tempAgenda:item,allAgendas:[item],expectedRevision:"7",tenantId:tenant,requestId:id};
  return {params,invoke,lookup};
 }
 it("accepts same source revision only with durable receipt and exact private draft",async()=>{
  const {params,invoke,lookup}=setup();
  expect(await promoteTemporaryAgendaToStudio(params)).toEqual({ok:true,promotedAgendaId:promoted,sourceTempAgendaId:source,sourceMeetingId:meeting,revision:"7",immutableSourceVerified:true});
  expect(lookup).toHaveBeenCalledWith(id,source,undefined,"temp_agenda_promote",1,tenant);
  expect(invoke).toHaveBeenLastCalledWith("draft_read",expect.objectContaining({root_id:promoted,version_no:1,tenant_id:tenant}),undefined);
 });
 it("rejects mismatched receipt and private provenance",async()=>{
  expect((await promoteTemporaryAgendaToStudio(setup({receipt:{tenant_id:"foreign"}}).params)).ok).toBe(false);
  expect((await promoteTemporaryAgendaToStudio(setup({readRoot:{source_temporary_sha256:"b".repeat(64)}}).params)).ok).toBe(false);
  expect((await promoteTemporaryAgendaToStudio(setup({readRoot:{approval_status:"Approved"}}).params)).ok).toBe(false);
  expect((await promoteTemporaryAgendaToStudio(setup({data:{source_sha256:"missing"}}).params)).ok).toBe(false);
 });
});
