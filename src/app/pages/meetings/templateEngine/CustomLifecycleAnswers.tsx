import React, {useEffect,useRef,useState} from "react";
import { AppModal } from "../../../components/modals/AppModal";
import { Button } from "../../../components/buttons/Button";
import { EntryForm, type EntryFormValue } from "../../../components/forms/EntryForm";
import { SafeText } from "../../../components/shared/SafeText";
import { resolvePhaseScope,readPhaseAnswers,savePhaseAnswers,type PhaseSnapshot,type PhaseIntent } from "../../../services/meetings/phaseAnswerService";
import { collectStepFields,type TemplateBuilderStep } from "./templateSchema";
import { phaseEditorFields,normalizePhaseAnswers } from "./phaseAnswerFields";
import { savedTemplateValue,type SavedMeetingTemplateRecord } from "./savedMeetingTemplate";

export function CustomLifecycleAnswers({meeting,step,actorId,readOnly=false}:{meeting:SavedMeetingTemplateRecord;step:TemplateBuilderStep;actorId:string;readOnly?:boolean}) {
  const [snapshot,setSnapshot]=useState<PhaseSnapshot|null>(null);
  const [error,setError]=useState("");
  const [loading,setLoading]=useState(true);
  const [editing,setEditing]=useState(false);
  const [saving,setSaving]=useState(false);
  const [reload,setReload]=useState(0);
  const [saved,setSaved]=useState(false);
  const pending=useRef<PhaseIntent|null>(null);
  const busy=useRef(false);
  const alive=useRef(true);
  const fields=phaseEditorFields(step);
  const recordId=String(meeting.id??""), meetingId=String(meeting.meeting_id??"");
  const templateId=String(meeting.template_id??""),templateRevision=Number(meeting.template_revision);
  useEffect(()=>{
    alive.current=true;return()=>{alive.current=false;};
  },[]);
  useEffect(()=>{
    let current=true;
    setLoading(true);setError("");setSnapshot(null);setSaved(false);
    if(step.phase!=="during_meeting"&&step.phase!=="post_meeting") return;
    void resolvePhaseScope({recordId,meetingId,templateId,templateRevision,stepId:step.id,phase:step.phase,actorId})
      .then(readPhaseAnswers).then(result=>{if(current)setSnapshot(result);})
      .catch(()=>{if(current)setError("Recorded lifecycle answers could not be verified. The approved SQL contract must be available.");})
      .finally(()=>{if(current)setLoading(false);});
    return()=>{current=false;};
  },[recordId,meetingId,templateId,templateRevision,step.id,step.phase,actorId,reload]);
  async function submit(values?:Record<string,EntryFormValue>) {
    if(busy.current||!snapshot||readOnly) return;
    if(!pending.current) {
      if(!snapshot.canWrite||!values||!fields) return;
      try { pending.current={snapshot,requestId:crypto.randomUUID(),answers:normalizePhaseAnswers(step,values)}; }
      catch(e) {setError(e instanceof Error?e.message:"Invalid answers.");return;}
    }
    busy.current=true;setSaving(true);setError("");
    try {
      const next=await savePhaseAnswers(pending.current);
      if(!alive.current)return;
      pending.current=null;setSnapshot(next);setEditing(false);setSaved(true);
    } catch {
      if(alive.current)setError("Save not yet verified. Retry the identical request, or reload and review the stored answers before editing again.");
    } finally {busy.current=false;if(alive.current)setSaving(false);}
  }
  return <div className="mb-3">
    <p className="text-sm font-medium">Recorded lifecycle answers</p>
    {loading&&<p role="status">Loading recorded answers…</p>}
    {!editing&&error&&<div role="alert">{error}</div>}
    {snapshot&&<div className="drawer-field-grid">
      {collectStepFields(step).filter(f=>Object.prototype.hasOwnProperty.call(snapshot.answers,f.key)).map(f=>
        <div key={f.id} className="drawer-field"><span className="drawer-field__label"><SafeText value={f.label} mode="break"/></span><div className="drawer-field__value"><SafeText value={savedTemplateValue(snapshot.answers[f.key])} mode="break"/></div></div>)}
    </div>}
    {snapshot&&snapshot.stepRevision===0&&<p className="text-xs">Initial planning values; no lifecycle save recorded yet.</p>}
    {saved&&<p role="status">Answers saved and verified.</p>}
    {snapshot&&snapshot.canWrite&&!readOnly&&fields&&<Button variant="secondary" size="sm" onClick={()=>{setError("");setEditing(true);}}>Edit recorded answers</Button>}
    {snapshot&&!fields&&<p className="text-xs">This custom step requires additional editor integration.</p>}
    {!loading&&!editing&&<Button variant="secondary" size="sm" onClick={()=>setReload(n=>n+1)}>Refresh answers</Button>}
    {editing&&snapshot&&fields&&<AppModal open title={step.title} layer="top" size="lg" onClose={()=>{if(!busy.current&&!pending.current){setEditing(false);setError("");}}}>
      {error&&<p role="alert" className="mb-3">{error}</p>}
      {pending.current?<div>
        <Button variant="primary" disabled={saving} onClick={()=>void submit()}>Retry identical save</Button>
        <Button variant="secondary" disabled={saving} onClick={()=>{pending.current=null;setEditing(false);setReload(n=>n+1);}}>Reload stored answers</Button>
      </div>:<EntryForm fields={fields} initialValues={snapshot.answers as Record<string,EntryFormValue>} submitLabel="Save answers" closeOnSubmit={false} isLoading={saving} onClose={()=>{if(!busy.current){setEditing(false);setError("");}}} onSubmit={submit}/>}
    </AppModal>}
  </div>;
}
