import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { AgendaGovernanceStageView } from "../app/components/agenda/studio/AgendaGovernanceStageView";
import { ScopedComposerStateManager } from "../app/components/agenda/studio/agendaComposerStore";
import { createDefaultStudioMetadata } from "../app/components/agenda/studio/agendaStudioTypes";
import { validateBuilderStage } from "../app/components/agenda/studio/agendaValidationAndReadiness";
import type { AgendaSubmission } from "../app/data/boardMeetingData";
import type { BmsUser } from "../app/data/bmsUsers";
import { AgendaSetupView, type AgendaSetupGovernanceValues } from "../app/components/agenda/studio/AgendaSetupView";
import type { AccessSnapshot } from "../app/services/supabase/convayAccess";
import type { LoadAgendaGovernanceCandidates } from "../app/components/agenda/studio/agendaStudioTypes";

const id1="11111111-1111-4111-8111-111111111111";
const id2="22222222-2222-4222-8222-222222222222";
const root={id:"root-1",agenda_id:"AGD-1",agenda_title:"Board review",agenda_reference:"AGD-1",parent_agenda_id:null,sort_order:1,description:"<p>Overview</p>",committee:"Board",meeting_type:"Regular",agenda_category:"Governance",submitting_division:"Finance",submitted_by:"Maker",owner_user_id:id1,presenter_user_id:id2,governance_body_id:"",purpose:"For Discussion",priority:"Normal",confidentiality:"Internal",voting_required:"No",estimated_duration:"",approval_status:"Draft"} as unknown as AgendaSubmission;
const child={id:"child-1",agenda_id:"AGD-1-1",agenda_title:"Item",parent_agenda_id:"root-1",sort_order:1,description:"<p>Item text</p>",purpose:"For Discussion",priority:"Normal",confidentiality:"Internal",voting_required:"No",estimated_duration:"15 min",approval_status:"Draft"} as unknown as AgendaSubmission;
const users=[{id:id1,name:"Alex",status:"Active"},{id:id2,name:"Alex",status:"Active"}] as unknown as BmsUser[];
function show(loadGovernanceCandidates?: LoadAgendaGovernanceCandidates){
 const onMetaDirtyChange=vi.fn();
 render(<AgendaGovernanceStageView root={{...root,owner_user_id:"",committee:"",governance_body_id:""} as unknown as AgendaSubmission}
 loadGovernanceCandidates={loadGovernanceCandidates} childItems={[child]} studioMeta={createDefaultStudioMetadata()} activeUsers={users}
 governanceBodyOptions={["Board","Board"]} governanceBodies={[{id:"body-1",name:"Board"},{id:"body-2",name:"Board"}]}
 locale="en" selectedItemId="root-1" saving={false} saveStatusText="Saved" composerManager={new ScopedComposerStateManager()}
 onSelectItem={vi.fn()} onBackToBuilder={vi.fn()} onBackToRegister={vi.fn()} onSaveDraft={vi.fn()}
 onSaveAndProceedToTemplates={vi.fn()} onSaveItemFields={vi.fn().mockResolvedValue(true)} onMetaDirtyChange={onMetaDirtyChange}/>);
 return onMetaDirtyChange;
}
describe("Agenda live readiness",()=>{
 it("distinguishes people with identical display names by stable IDs",()=>{
  const changed=show();
  const select=screen.getByLabelText("Owner *") as HTMLSelectElement;
  expect([...select.options].slice(1).map(o=>o.value)).toEqual([id1,id2]);
  fireEvent.change(select,{target:{value:id2}});
  expect(changed).toHaveBeenLastCalledWith("root-1",expect.objectContaining({owner_user_id:id2}));
 });
 it("distinguishes governance bodies with identical display names by stable IDs",()=>{
  const changed=show();
  const select=screen.getByLabelText("Governance Body *") as HTMLSelectElement;
  expect([...select.options].slice(1).map(o=>o.value)).toEqual(["body-1","body-2"]);
  fireEvent.change(select,{target:{value:"body-2"}});
  expect(changed).toHaveBeenLastCalledWith("root-1",expect.objectContaining({governance_body_id:"body-2"}));
 });
 it("uses the scoped directory and reloads it when the body changes", async () => {
  const load = vi.fn(async (body: string | null) => body === "body-2"
    ? [{ id: id2, name: "Scoped person", role: "Reviewer" }]
    : [{ id: id1, name: "Initial person", role: "Maker" }]);
  show(load);
  await waitFor(() => expect(within(screen.getByLabelText("Owner *")).getByRole("option", { name: "Initial person" })).toBeTruthy());
  fireEvent.change(screen.getByLabelText("Governance Body *"), { target: { value: "body-2" } });
  await waitFor(() => expect(within(screen.getByLabelText("Owner *")).getByRole("option", { name: "Scoped person" })).toBeTruthy());
  expect(load).toHaveBeenLastCalledWith("body-2", "Internal", expect.any(AbortSignal));
  expect(screen.queryByRole("option", { name: "Initial person" })).toBeNull();
  expect(screen.queryByRole("option", { name: "Alex" })).toBeNull();
 });
 it("does not fall back to global users when the scoped directory fails", async () => {
  show(vi.fn().mockRejectedValue(new Error("Unavailable")));
  await waitFor(() => expect(screen.getByText(/Eligible users are unavailable/)).toBeTruthy());
  expect(within(screen.getByLabelText("Owner *")).queryByRole("option", { name: /Alex/ })).toBeNull();
 });
 it("uses separate server-scoped approver and CC lists during setup", async () => {
  const load = vi.fn(async (_body: string | null, _conf: string, kind: "to" | "cc") =>
    kind === "to" ? [{ id: id1, name: "Authorized checker", role: "Checker" }]
      : [{ id: id2, name: "Authorized reader", role: "Reader" }]);
  const values: AgendaSetupGovernanceValues = {
    title: "Board review", reference: "", committee: "", meeting_type: "", agenda_category: "",
    submitting_division: "", submitted_by: "Maker", presenter_user_id: "", owner_user_id: "",
    purpose: "For Discussion", priority: "Normal", confidentiality: "Internal", voting_required: "No",
    duration_mins: "", preferred_meeting_date: "", proposed_decision: "", financial_impact: "", summary: "",
  };
  render(<AgendaSetupView mode="create" locale="en" values={values} recipientsTo={[]} recipientsCc={[]}
    activeUsers={users} loadRecipientCandidates={load} governanceBodyOptions={[]}
    access={{ loaded: false } as AccessSnapshot} currentUserId={id1} errors={{}} saving={false} inModal
    onChangeValues={vi.fn()} onChangeRecipientsTo={vi.fn()} onChangeRecipientsCc={vi.fn()}
    onBack={vi.fn()} onSaveDraft={vi.fn()} onContinue={vi.fn()}/>);
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  await waitFor(() => expect((document.getElementById("studio-setup-to-search") as HTMLInputElement).disabled).toBe(false));
  fireEvent.focus(document.getElementById("studio-setup-to-search")!);
  expect(screen.getByRole("option", { name: /Authorized checker/ })).toBeTruthy();
  expect(screen.queryByRole("option", { name: /Authorized reader|Alex/ })).toBeNull();
  fireEvent.focus(document.getElementById("studio-setup-cc-search")!);
  expect(screen.getByRole("option", { name: /Authorized reader/ })).toBeTruthy();
 });
 it("rejects legacy governance label without a stable ID before templates",()=>{
  const result=validateBuilderStage({root,activeChildren:[child],businessVersion:1,docLinks:[],documents:[],governanceBodies:[{id:"body-1",name:"Board"}]});
  expect(result.issues.some(i=>i.fieldKey==="committee"||i.fieldKey==="governance_body_id")).toBe(true);
 });
 it("keeps invalid duration text without serializing NaN",()=>{
  const changed=show();
  fireEvent.change(screen.getByLabelText("Duration (1–480 min)"),{target:{value:"abc"}});
  expect(changed).toHaveBeenLastCalledWith("root-1",expect.objectContaining({estimated_duration:"abc"}));
  expect(changed).not.toHaveBeenCalledWith("root-1",expect.objectContaining({estimated_duration:"NaN min"}));
 });
});
