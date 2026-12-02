// Test harness only. Mount the actual production saved-template panel, editor,
// auth and SQL service. No new application routes, hosted fixtures or mock API.
import React,{useState} from "react";
import {createRoot} from "react-dom/client";
import {convayAuth,resolveConvaySupabaseUrl} from "../../../src/app/services/supabase/convayAuth";
import {SavedMeetingTemplatePanel} from "../../../src/app/pages/meetings/templateEngine/SavedMeetingTemplatePanel";
import type {SavedMeetingTemplateRecord} from "../../../src/app/pages/meetings/templateEngine/savedMeetingTemplate";
import type {StepPhaseId} from "../../../src/app/pages/meetings/templateEngine/templateSchema";
import "../../../src/styles/index.css";
type Fixture={email:string;password:string;actorId:string;meeting:SavedMeetingTemplateRecord;phase:StepPhaseId};
const fixture=(window as unknown as {__convayPhaseFixture?:Fixture}).__convayPhaseFixture;
const root=createRoot(document.getElementById("root")!);
function View({data}:{data:Fixture}){
 const [history,setHistory]=useState(false);
 return <main className="p-4">
   <button type="button" onClick={()=>setHistory(true)}>Open historical record</button>
   <SavedMeetingTemplatePanel meeting={data.meeting} phases={history?["during_meeting","post_meeting"]:[data.phase]} actorId={data.actorId} readOnly={history}/>
 </main>;
}
async function run(){
 if(location.hostname!=="127.0.0.1"||location.port!=="4178"||resolveConvaySupabaseUrl()!=="http://127.0.0.1:54321"||!fixture) throw new Error("Non-disposable browser environment refused.");
 const current=await convayAuth.restore()??await convayAuth.signIn(fixture.email,fixture.password,false);
 if(current.user_id!==fixture.actorId)throw new Error("Unexpected fixture actor.");
 root.render(<View data={fixture}/>);
}
void run().catch(()=>root.render(<p role="alert">Isolated browser authentication failed.</p>));
