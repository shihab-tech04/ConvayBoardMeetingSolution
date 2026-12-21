import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { validateBuilderStage } from "../app/components/agenda/studio/agendaValidationAndReadiness";
import type { AgendaSubmission } from "../app/data/boardMeetingData";
import type { BmsUser } from "../app/data/bmsUsers";
import { AgendaSetupView, type AgendaSetupGovernanceValues } from "../app/components/agenda/studio/AgendaSetupView";
import type { AccessSnapshot } from "../app/services/supabase/convayAccess";

const id1="11111111-1111-4111-8111-111111111111";
const id2="22222222-2222-4222-8222-222222222222";
const users=[{id:id1,name:"Alex",status:"Active"},{id:id2,name:"Alex",status:"Active"}] as unknown as BmsUser[];
describe("Agenda live readiness",()=>{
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
 it("does not require a root governance body or item duration",()=>{
  const root={id:"root-1",agenda_id:"AGD-1",agenda_title:"Board review",parent_agenda_id:null,
   description:"",committee:"",meeting_type:"",submitting_division:"",owner_user_id:"",
   purpose:"For Discussion",priority:"Normal",confidentiality:"Internal",voting_required:"No",approval_status:"Draft"} as unknown as AgendaSubmission;
  const child={...root,id:"child-1",agenda_title:"Item",parent_agenda_id:root.id,description:"<p>Item text</p>",estimated_duration:""};
  const result=validateBuilderStage({root,activeChildren:[child],businessVersion:1,docLinks:[],documents:[]});
  expect(result.valid).toBe(true);
 });
});
