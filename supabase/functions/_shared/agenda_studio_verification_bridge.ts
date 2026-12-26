/** Server-only bridge: derive Office verification evidence from freshly fetched provider bytes.
 * The final SQL transaction must receive the evidence out of band and recheck object version,
 * exact expected revision, bytes and ACL. Never accept this object as client JSON.
 * No public RPC/Edge route, grant or capability is enabled by this module.
 */
import {createStudioStorageTransport,StudioStorageFailure,type StudioStorageClaim} from "./agenda_studio_storage_transport.ts";
import {verifyAgendaOfficePackage} from "./agenda_studio_office_verification.ts";
const OFFICE=new Set(["application/vnd.openxmlformats-officedocument.wordprocessingml.document","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet","application/vnd.openxmlformats-officedocument.presentationml.presentation"]);
export async function prepareStudioStoredEvidence(
 transport:ReturnType<typeof createStudioStorageTransport>,resolve:()=>Promise<StudioStorageClaim>,
){
 const {claim,bytes}=await transport.readForVerification(resolve);
 let officeProof:Awaited<ReturnType<typeof verifyAgendaOfficePackage>>|null=null;
 if(OFFICE.has(claim.mime_type)){
  try{officeProof=await verifyAgendaOfficePackage(bytes,claim.file_name!,claim.mime_type)}
  catch{throw new StudioStorageFailure("INVALID_STATE")}
  if(officeProof.sha256!==claim.sha256||officeProof.bytes!==claim.bytes)throw new StudioStorageFailure("INVALID_STATE");
 }
 return {storageVersion:claim.storage_version!,storedBytes:bytes,officeProof};
}
