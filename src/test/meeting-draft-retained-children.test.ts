import { describe,expect,it } from "vitest";
import { reconcileSavedDraftChildren } from "../app/pages/return-register/meetingDraftRetainedChildren";
import type { BatchOperation } from "../app/services/meetings/submissionIntentRecovery";

describe("retained resumed meeting child reconciliation",()=>{
  const meeting:BatchOperation={entity_key:"bms.meetings",action:"update",record_id:"M",payload:{approval_status:"Scheduled",status:"Scheduled"}};
  const participant={id:"P",meeting_id:"M",user_id:"U",role:"Member",created_at:"old",attendance_status:"Present",rsvp_status:"Accepted"};
  const rsvp={id:"R",meeting_id:"M",participant_id:"P",response:"Accepted",response_date:"old",notes:"Existing notes",created_at:"old"};
  it("preserves the parent-first exact receipt and updates retained children without deleting or resetting their lifecycle",()=>{
    const ops:BatchOperation[]=[
      meeting,
      {entity_key:"bms.participants",action:"delete",record_id:"P"},
      {entity_key:"bms.rsvp",action:"delete",record_id:"R"},
      {entity_key:"bms.participants",action:"create",payload:{...participant,role:"Chairperson",created_at:"new",attendance_status:"Not Yet",rsvp_status:"Pending"}},
      {entity_key:"bms.rsvp",action:"create",payload:{...rsvp,response:"Pending",response_date:"",notes:"",created_at:"new"}},
    ];
    const result=reconcileSavedDraftChildren(ops,[
      {entity_key:"bms.participants",record_id:"P",payload:participant},
      {entity_key:"bms.rsvp",record_id:"R",payload:rsvp},
    ]);
    expect(result).toEqual([
      meeting,
      {entity_key:"bms.participants",action:"update",record_id:"P",payload:{meeting_id:"M",user_id:"U",role:"Chairperson"}},
      {entity_key:"bms.rsvp",action:"update",record_id:"R",payload:{meeting_id:"M",participant_id:"P"}},
    ]);
  });
  it("does not repurpose a retained identity or bypass authorization for actual removals",()=>{
    const ops:BatchOperation[]=[meeting,{entity_key:"bms.participants",action:"delete",record_id:"P"},{entity_key:"bms.participants",action:"create",payload:{...participant,user_id:"OTHER"}}];
    expect(reconcileSavedDraftChildren(ops,[{entity_key:"bms.participants",record_id:"P",payload:participant}])).toEqual(ops);
    expect(reconcileSavedDraftChildren(ops.slice(0,2),[{entity_key:"bms.participants",record_id:"P",payload:participant}])).toEqual(ops.slice(0,2));
  });
});
