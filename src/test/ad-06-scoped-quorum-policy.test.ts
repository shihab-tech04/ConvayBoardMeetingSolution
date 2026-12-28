import { describe, expect, it, vi } from "vitest";
import { bindEntityWorkspace, entityWorkspace } from "../app/hooks/entityRecordScope";
import { createVersionedQuorumRule, prepareVersionedQuorumRule, type VersionedQuorumRule } from "../app/pages/administration/quorumRulePersistence";
import { selectMeetingQuorumPolicy } from "../app/utils/quorumCalculation";
import type { GovernanceBody } from "../app/data/boardMeetingData";

const tenant = "20000000-0000-4000-8000-000000000001";
const body = bindEntityWorkspace({id:"board-a", body_id:"A",body_name:"Board A",status:"Active"} as GovernanceBody, tenant);
const values = { governance_body_id:"board-a", rule_name:"Approved rule", rule_type:"percentage", minimum_percentage:50, minimum_members_count:0 };
const identity = {id:"new-rule",created_at:"2026-12-28T07:20:00Z"};
const old = bindEntityWorkspace({...prepareVersionedQuorumRule(values,{...identity,id:"old-rule"},[body],[])},null);
describe("AD-06 company quorum persistence",()=>{
  it("does not count a historical mis-scoped policy toward scoped versioning or quorum",()=>{
    const current = prepareVersionedQuorumRule(values,identity,[body],[old]);
    expect(current.policy_version).toBe(1);
    expect(entityWorkspace(current)).toBe(tenant);
    expect(selectMeetingQuorumPolicy({boardCommitteeId:body.id,governanceBodies:[body],quorumRules:[old]}).rule).toBeNull();
    expect(selectMeetingQuorumPolicy({boardCommitteeId:body.id,governanceBodies:[body],quorumRules:[old,current]}).rule).toBe(current);
    expect(()=>prepareVersionedQuorumRule(values,{...identity,id:"duplicate"},[body],[current])).toThrow("already has an active rule");
  });
  it("requires authoritative workspace readback even when payload matches exactly",async()=>{
    let saved:VersionedQuorumRule|undefined;
    const gateway={list:async()=>saved?[saved]:[old],create:vi.fn(async(rule:VersionedQuorumRule)=>{saved=bindEntityWorkspace({...rule},null);return true}),update:async()=>false};
    await expect(createVersionedQuorumRule(values,identity,[body],gateway)).rejects.toThrow("readback");
    expect(gateway.create).toHaveBeenCalledTimes(1);
  });
  it("accepts exact same-tenant readback and recovers it without another write",async()=>{
    let saved:VersionedQuorumRule|undefined;
    const gateway={list:async()=>saved?[old,saved]:[old],create:vi.fn(async(rule:VersionedQuorumRule)=>{saved=bindEntityWorkspace({...rule},tenant);return true}),update:async()=>false};
    await expect(createVersionedQuorumRule(values,identity,[body],gateway)).resolves.toMatchObject({id:identity.id});
    await createVersionedQuorumRule(values,identity,[body],gateway);
    expect(gateway.create).toHaveBeenCalledTimes(1);
  });
});
