import type { AgendaSubmission } from "../../data/boardMeetingData";
import { bindEntityWorkspace } from "../../hooks/entityRecordScope";
import { fetchScopedAgendaRegister } from "../../components/agenda/studio/agendaScopedRegister";
import { createAgendaStudioRpcClient } from "../../components/agenda/studio/agendaStudioApi";
import { fetchExactHistoricalVersionSnapshot, selectBindableApprovedAgendaVersion } from "../../components/agenda/studio/agendaLifecycleIntegration";
import { createDefaultStudioMetadata, type AgendaExtendedSubmission, type AgendaVersionSnapshot } from "../../components/agenda/studio/agendaStudioTypes";
import type { DraftAgendaEntry } from "./draftRelationshipPayload";

/** Project only verified frozen content; never mutate the approved snapshot. */
export function projectScopedMeetingAgenda(tenantId: string, rootId: string, snapshots: AgendaVersionSnapshot[]): AgendaSubmission {
  const newest = [...snapshots].sort((a,b)=>b.version_number-a.version_number)[0];
  if (!newest || newest.root.id !== rootId || newest.approval_status !== "Approved")
    throw new Error("Approved agenda snapshot is unavailable.");
  const projected = {
    ...newest.root, id: rootId, agenda_id: rootId, tenant_id: tenantId,
    approval_status: "Approved",
    agenda_studio: createDefaultStudioMetadata({
      business_version: newest.version_number,
      approved_version: newest.version_number,
      template_key: newest.template_key,
      template_revision: newest.template_revision,
      snapshots,
    }),
  } as unknown as AgendaExtendedSubmission;
  if (!snapshots.every(snapshot => {
    const check = selectBindableApprovedAgendaVersion(projected, undefined, {
      pinnedVersionNo: snapshot.version_number,
      pinnedContentSha256: String((snapshot as unknown as {content_sha256?: string}).content_sha256 ?? ""),
    });
    return check.eligible;
  })) throw new Error("Approved agenda snapshot could not be verified.");
  return bindEntityWorkspace(projected, tenantId);
}

/** Existing actor-scoped register and exact C11 read; the generic entity
 * registry intentionally excludes private Studio content. Persisted pins may
 * refer to a historical approved version, so read those exact versions too. */
export async function loadScopedMeetingAgendaCatalog(actorId: string, tenantId: string, pins: readonly DraftAgendaEntry[], signal: AbortSignal): Promise<AgendaSubmission[]> {
  const rpcClient = createAgendaStudioRpcClient();
  const capabilities = await rpcClient.probeCapabilities(tenantId+"::"+actorId,{tenantId});
  if (!capabilities.rpcAvailable || !capabilities.c11HistoryAvailable)
    throw new Error("The approved agenda catalog is unavailable.");
  if(signal.aborted) throw new Error("Agenda catalog request was cancelled.");
  const register = await fetchScopedAgendaRegister(actorId,tenantId,signal);
  const versions = new Map<string, Set<number>>();
  const add=(id:string,version:number)=>{
    const existing=versions.get(id)??new Set<number>();
    existing.add(version);versions.set(id,existing);
  };
  register.filter(r=>r.status==="Approved").forEach(r=>add(r.root_id,r.version_no));
  pins.forEach(pin=>{if(pin.approved_version_no!==undefined) add(pin.agenda_id,pin.approved_version_no);});
  const result: AgendaSubmission[]=[];
  for(const [rootId,versionNumbers] of versions){
    const snapshots: AgendaVersionSnapshot[]=[];
    for(const versionNo of versionNumbers){
      if(signal.aborted) throw new Error("Agenda catalog request was cancelled.");
      const read=await fetchExactHistoricalVersionSnapshot({rpcClient,capabilities,rootId,versionNo,tenantId,expectedTenantId:tenantId,signal});
      if(!read.ok) throw new Error(read.error);
      if(read.snapshot.approval_status!=="Approved") throw new Error("A selected approved agenda is no longer eligible.");
      snapshots.push(read.snapshot);
    }
    result.push(projectScopedMeetingAgenda(tenantId,rootId,snapshots));
  }
  return result;
}

export function mergeScopedMeetingAgendas(legacy: AgendaSubmission[], scoped: AgendaSubmission[]): AgendaSubmission[] {
  const ids=new Set(scoped.flatMap(row=>[row.id,row.agenda_id]));
  return [...legacy.filter(row=>!ids.has(row.id)&&!ids.has(row.agenda_id)),...scoped];
}
