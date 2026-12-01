import {describe,it,expect,vi} from "vitest";
vi.mock("../app/services/supabase/convayAuth",()=>({convayAuth:{authenticatedRequest:vi.fn()}}));
import {parsePhaseSnapshot,equalPhaseAnswers,type PhaseScope} from "../app/services/meetings/phaseAnswerService";
import {cloneStepFromCatalog} from "../app/pages/meetings/templateEngine/meetingStepCatalog";
import {normalizePhaseAnswers,phaseEditorFields} from "../app/pages/meetings/templateEngine/phaseAnswerFields";
const scope:PhaseScope={tenantId:"tenant",recordId:"record",meetingId:"meeting",templateId:"template",templateRevision:2,stepId:"custom",phase:"during_meeting",actorId:"actor"};
const raw={state:"read",tenant_id:"tenant",record_id:"record",meeting_id:"meeting",template_id:"template",template_revision:2,step_id:"custom",phase:"during_meeting",actor_id:"actor",meeting_revision:3,phase_revision:0,step_revision:0,answers:{note:"Initial"},can_write:true};
describe("Verified custom lifecycle answer client",()=>{
 it("checks strict scope and typed readback",()=>{expect(parsePhaseSnapshot(raw,scope).answers).toEqual(raw.answers);expect(equalPhaseAnswers({a:0,b:false},{b:false,a:0})).toBe(true);expect(equalPhaseAnswers({a:0},{a:"0"})).toBe(false);});
 it.each([{actor_id:"other"},{tenant_id:"other"},{record_id:"other"},{template_revision:3},{step_id:"other"},{phase:"post_meeting"},{phase_revision:"0"},{step_revision:1},{answers:[]},{can_write:"true"}])("rejects invalid scope or receipt %j",change=>expect(()=>parsePhaseSnapshot({...raw,...change},scope)).toThrow());
 it("rejects receipt with changed values or revisions",()=>{const snapshot=parsePhaseSnapshot(raw,scope);const intent={snapshot,requestId:"request",answers:{note:"Saved"}};const receipt={...raw,state:"committed",request_id:"request",phase_revision:1,step_revision:1,answers:intent.answers};expect(parsePhaseSnapshot(receipt,scope,intent).answers).toEqual(intent.answers);expect(()=>parsePhaseSnapshot({...receipt,answers:{note:"Wrong"}},scope,intent)).toThrow();expect(()=>parsePhaseSnapshot({...receipt,phase_revision:2},scope,intent)).toThrow();});
 it("maps typed inputs and excludes hidden and foreign fields",()=>{const step=cloneStepFromCatalog("MT-41",[],{title:"Custom live",phase:"during_meeting"});step.sections[0].fields.push({id:"number_id",key:"count",label:"Count",uiType:"number",sqlType:"number",width:"half",required:true},{id:"flag_id",key:"flag",label:"Flag",uiType:"checkbox",sqlType:"checkbox",width:"half",required:true},{id:"detail_id",key:"detail",label:"Detail",uiType:"text",sqlType:"text",width:"full",required:false,condition:{fieldKey:"flag",operator:"equals",value:true}});expect(phaseEditorFields(step)).not.toBeNull();expect(normalizePhaseAnswers(step,{count:"0",flag:false,detail:"hidden",foreign:"bad"})).toEqual({count:0,flag:false});expect(normalizePhaseAnswers(step,{count:"5",flag:true,detail:"visible"})).toEqual({count:5,flag:true,detail:"visible"});expect(()=>normalizePhaseAnswers(step,{count:"bad",flag:false})).toThrow();});
});

describe("Phase editor typed visibility parity",()=>{
  function numericStep(){
    const step=cloneStepFromCatalog("MT-41",[],{title:"Conditional custom live",phase:"during_meeting"});
    step.sections[0].fields.push(
      {id:"count_id",key:"count",label:"Count",uiType:"number",sqlType:"number",width:"half",required:true},
      {id:"detail_id",key:"detail",label:"Detail",uiType:"text",sqlType:"text",width:"full",required:true,condition:{fieldKey:"count",operator:"truthy"}},
      {id:"extra_id",key:"extra",label:"Extra",uiType:"number",sqlType:"number",width:"half",required:true,condition:{fieldKey:"detail",operator:"equals",value:"yes"}});
    return step;
  }
  it("treats displayed zero as SQL false and ignores hidden invalid descendants",()=>{
    const step=numericStep(), fields=phaseEditorFields(step)!;
    const input={count:"0",detail:"yes",extra:"invalid"};
    expect(fields[1].visibleWhen?.(input)).toBe(false);
    expect(fields[2].visibleWhen?.(input)).toBe(false);
    expect(normalizePhaseAnswers(step,input)).toEqual({count:0});
  });
  it("enforces visible typed required fields and preserves nonzero numeric values",()=>{
    const step=numericStep(), fields=phaseEditorFields(step)!;
    expect(fields[1].visibleWhen?.({count:"2"})).toBe(true);
    expect(()=>normalizePhaseAnswers(step,{count:"2",detail:""})).toThrow("Detail is required");
    expect(()=>normalizePhaseAnswers(step,{count:"2",detail:"yes",extra:"invalid"})).toThrow();
    expect(normalizePhaseAnswers(step,{count:"2",detail:"yes",extra:"0"})).toEqual({count:2,detail:"yes",extra:0});
  });
  it("fails closed for cross-step or circular dependencies",()=>{
    const step=numericStep();
    step.sections[0].fields[0].condition={fieldKey:"extra",operator:"truthy"};
    expect(phaseEditorFields(step)).toBeNull();
    step.sections[0].fields[0].condition={fieldKey:"foreign",operator:"truthy"};
    expect(phaseEditorFields(step)).toBeNull();
  });
});
