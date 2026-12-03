import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { ParticipantRolesPanel } from "../app/components/forms/ParticipantRolesPanel";
import type { DraftParticipantLink } from "../app/components/forms/ParticipantSelectorStep";
import type { BmsUser } from "../app/data/bmsUsers";
import type { EntryFormValue } from "../app/components/forms/EntryForm";

const users: BmsUser[] = [
  { id: "chair", name: "Chair", employee_id: "C", email: "chair@example.com", designation: "Chair", status: "Active" },
  { id: "sec", name: "Secretary", employee_id: "S", email: "sec@example.com", designation: "Secretary", status: "Active" },
  { id: "org", name: "Organizer", employee_id: "O", email: "org@example.com", designation: "Organizer", status: "Active" },
  { id: "member", name: "Member", employee_id: "M", email: "member@example.com", designation: "Member", status: "Active" },
];
function row(id: string, name: string, role: DraftParticipantLink["participant_type"], required: boolean): DraftParticipantLink {
  return { id: "row-"+id, user_id:id, user_name:name, user_designation:"", org_path:"", member_category:"general", participant_type:role, is_required:required, attendance_requirement:required?"Mandatory":"Optional", voting_eligible:false, quorum_eligible:false, selection_sources:[] };
}
const roster = [row("chair","Chair","Chairperson",true),row("sec","Secretary","Meeting Secretary",true),row("org","Organizer","Organizer",true),row("member","Member","Member",false)];
function setup(extra: Record<string,EntryFormValue> = {}, disabled = false) {
  const change = vi.fn();
  render(<ParticipantRolesPanel values={{chairperson:"chair",secretary:"sec",organizer:"org",participant_links_json:JSON.stringify(roster),...extra}} onValuesChange={change} bmsUsers={users} disabled={disabled}/>);
  return change;
}
describe("MT-07 role and proxy planning integrity", () => {
  it("locks assigned organizer role and required attendance without automatically granting privileges", () => {
    const change = setup();
    fireEvent.click(screen.getByLabelText("Configure roles for Organizer"));
    expect(screen.getByLabelText("Meeting Role for Organizer")).toBeDisabled();
    expect(screen.getByLabelText("Attendance Requirement for Organizer")).toBeDisabled();
    expect(screen.getByRole("checkbox",{name:"Mandatory Attendance"})).toBeDisabled();
    expect(screen.getByRole("checkbox",{name:"Quorum Eligible"})).not.toBeChecked();
    expect(screen.getByRole("checkbox",{name:"Voting Eligible"})).not.toBeChecked();
    fireEvent.click(screen.getByRole("button",{name:"Protect Leaders"}));
    const updated: DraftParticipantLink[] = JSON.parse(change.mock.calls.at(-1)![0].participant_links_json);
    expect(updated.find(p=>p.user_id==="org")).toMatchObject({is_required:true,attendance_requirement:"Mandatory",quorum_eligible:false,voting_eligible:false});
    expect(updated.find(p=>p.user_id==="member")).toEqual(roster[3]);
  });
  it("permits only ordinary roles for an unassigned participant", () => {
    const change = setup();
    fireEvent.click(screen.getByLabelText("Configure roles for Member"));
    const select = screen.getByLabelText("Meeting Role for Member");
    expect(within(select).queryByRole("option",{name:"Organizer"})).toBeNull();
    expect(within(select).queryByRole("option",{name:"Chairperson"})).toBeNull();
    expect(within(select).queryByRole("option",{name:"Meeting Secretary"})).toBeNull();
    fireEvent.change(select,{target:{value:"Presenter"}});
    const updated: DraftParticipantLink[] = JSON.parse(change.mock.calls.at(-1)![0].participant_links_json);
    expect(updated.find(p=>p.user_id==="member")?.participant_type).toBe("Presenter");
  });
  it("permits a leader to retain either of their assigned canonical roles", () => {
    const change = setup({organizer:"chair"});
    fireEvent.click(screen.getByLabelText("Configure roles for Chair"));
    const select = screen.getByLabelText("Meeting Role for Chair");
    expect(select).toBeEnabled();
    expect(within(select).getAllByRole("option").map(o=>o.textContent)).toEqual(["Chairperson","Organizer"]);
    fireEvent.change(select,{target:{value:"Organizer"}});
    expect(JSON.parse(change.mock.calls.at(-1)![0].participant_links_json)[0].participant_type).toBe("Organizer");
  });
  it("does not enable proxy nominations for a serialized false setting", () => {
    setup({allow_proxy_attendance:"false"});
    expect(screen.getByLabelText("Allow Proxy Nominations")).not.toBeChecked();
    expect(screen.queryByLabelText("Proxy Notice Lead (Hours)")).not.toBeInTheDocument();
  });
  it.each(["-1","169","1.5","1e2"])("rejects invalid notice hours %s without changing the draft", value => {
    const change = setup({allow_proxy_attendance:true,proxy_cutoff_hours:24});
    fireEvent.change(screen.getByLabelText("Proxy Notice Lead (Hours)"),{target:{value}});
    expect(change).not.toHaveBeenCalled();
  });
  it.each(["0","168"])("accepts boundary notice hours %s", value => {
    const change = setup({allow_proxy_attendance:true,proxy_cutoff_hours:24});
    fireEvent.change(screen.getByLabelText("Proxy Notice Lead (Hours)"),{target:{value}});
    expect(change).toHaveBeenCalledWith({proxy_cutoff_hours:Number(value)});
  });
  it("does not emit planning updates in read-only preview", () => {
    const change = setup({allow_proxy_attendance:true},true);
    fireEvent.click(screen.getByRole("button",{name:"Protect Leaders"}));
    fireEvent.click(screen.getByLabelText("Configure roles for Member"));
    expect(screen.getByLabelText("Meeting Role for Member")).toBeDisabled();
    expect(screen.getByLabelText("Allow Proxy Nominations")).toBeDisabled();
    expect(screen.getByLabelText("Proxy Notice Lead (Hours)")).toBeDisabled();
    expect(change).not.toHaveBeenCalled();
  });
});
