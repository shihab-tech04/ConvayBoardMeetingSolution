import {describe,it,expect,vi} from "vitest";
vi.mock("../app/services/supabase/convayAuth",()=>({convayAuth:{authenticatedRequest:vi.fn()}}));
import {parsePhaseSnapshot,equalPhaseAnswers,type PhaseScope} from "../app/services/meetings/phaseAnswerService";
import {cloneStepFromCatalog} from "../app/pages/meetings/templateEngine/meetingStepCatalog";
import {
  assessPhaseStepSqlSupport,
  buildPhaseLinkedOptions,
  isEditableLifecyclePhaseStep,
  normalizePhaseAnswers,
  normalizePhaseAnswersWithContext,
  phaseEditorFields,
  resolvePhaseEditorFields,
} from "../app/pages/meetings/templateEngine/phaseAnswerFields";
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
  it("matches numeric zero symmetrically whether condition value is '0' or 0",()=>{
    const step=cloneStepFromCatalog("MT-41",[],{title:"Zero equals custom live",phase:"during_meeting"});
    step.sections[0].fields.push(
      {id:"count_id",key:"count",label:"Count",uiType:"number",sqlType:"number",width:"half",required:true},
      {id:"zero_note_id",key:"zero_note",label:"Zero Reason",uiType:"text",sqlType:"text",width:"full",required:true,condition:{fieldKey:"count",operator:"equals",value:"0"}},
    );
    const fields=phaseEditorFields(step)!;
    expect(fields[1].visibleWhen?.({count:"0"})).toBe(true);
    expect(fields[1].visibleWhen?.({count:"1"})).toBe(false);
    expect(normalizePhaseAnswers(step,{count:"0",zero_note:"No items"})).toEqual({count:0,zero_note:"No items"});
    expect(()=>normalizePhaseAnswers(step,{count:"0",zero_note:""})).toThrow("Zero Reason is required");
    expect(normalizePhaseAnswers(step,{count:"1",zero_note:"Ignored"})).toEqual({count:1});
  });
});

describe("Batch C: Extended phase editor fields (linked, staged files, regex, cross-step & non-MT-41)",()=>{
  it("maps linked options, staged files, regex patterns, cross-step dependencies, and non-MT-41 steps",()=>{
    const planStep=cloneStepFromCatalog("MT-02",[],{title:"Planning Gate",phase:"planning"});
    planStep.sections[0].fields=[
      {id:"requires_signoff",key:"requires_signoff",label:"Requires Signoff",uiType:"toggle",sqlType:"boolean",width:"half"},
    ];
    const postStep=cloneStepFromCatalog("MT-34",[planStep],{title:"Finalize Minutes",phase:"post_meeting"});
    postStep.sections[0].fields.push(
      {
        id:"reviewer_id",
        key:"reviewer",
        label:"Minutes Reviewer",
        uiType:"searchable-select",
        sqlType:"string",
        width:"half",
        required:true,
        optionsSource:"bms_users",
        condition:{fieldKey:"requires_signoff",operator:"equals",value:true},
      },
      {
        id:"ref_code",
        key:"ref_code",
        label:"Minutes Code",
        uiType:"text",
        sqlType:"string",
        width:"half",
        required:true,
        validation:{pattern:"^MIN-[0-9]{4}$"},
      },
      {
        id:"signed_pack",
        key:"signed_pack",
        label:"Signed Packet",
        uiType:"file",
        sqlType:"file",
        width:"full",
        required:false,
      },
    );

    expect(phaseEditorFields(postStep)).toBeNull();
    expect(isEditableLifecyclePhaseStep(postStep)).toBe(true);

    const support=assessPhaseStepSqlSupport(postStep,[planStep,postStep]);
    expect(support.supportedInSqlV1).toBe(false);
    expect(support.reasons).toEqual(
      expect.arrayContaining(["non_mt41_step","linked_options","regex_pattern","file_field","cross_step_condition"]),
    );

    const linkedOptions=buildPhaseLinkedOptions({
      bmsUsers:[
        {id:"user-1",name:"Ayesha",designation:"Company Secretary",status:"Active"},
        {id:"user-inactive",name:"Former Member",status:"Inactive"},
      ],
    });
    const resolved=resolvePhaseEditorFields(postStep,{
      allSteps:[planStep,postStep],
      baseAnswers:{requires_signoff:true},
      linkedOptions,
    });
    expect(resolved).not.toBeNull();
    const reviewerField=resolved!.find((f)=>f.key==="reviewer");
    expect(reviewerField?.options).toEqual([{value:"user-1",label:"Ayesha — Company Secretary"}]);
    expect(reviewerField?.visibleWhen?.({})).toBe(true);

    // Cross-step parent false hides conditional linked field cleanly
    expect(
      normalizePhaseAnswersWithContext(
        postStep,
        {ref_code:"MIN-2026",reviewer:"user-inactive"},
        {allSteps:[planStep,postStep],baseAnswers:{requires_signoff:false},linkedOptions},
      ),
    ).toEqual({ref_code:"MIN-2026"});

    // Rejects invalid regex & inactive linked option when visible
    expect(()=>
      normalizePhaseAnswersWithContext(
        postStep,
        {ref_code:"BAD",reviewer:"user-1"},
        {allSteps:[planStep,postStep],baseAnswers:{requires_signoff:true},linkedOptions},
      ),
    ).toThrow(/required format/i);

    expect(()=>
      normalizePhaseAnswersWithContext(
        postStep,
        {ref_code:"MIN-2026",reviewer:"user-inactive"},
        {allSteps:[planStep,postStep],baseAnswers:{requires_signoff:true},linkedOptions},
      ),
    ).toThrow(/unavailable or inactive/i);

    // Strips extra keys from StagedFileReference and rejects un-staged File instances
    const stagedRef={
      document_id:"DOC-101",
      version_id:"DV-101",
      content_id:"file:DOC-101:DV-101",
      storage_path:"DOC-101/DV-101/original/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      storage_version:"v1",
      extra_field:"must_strip",
    };
    const normalized=normalizePhaseAnswersWithContext(
      postStep,
      {ref_code:"MIN-2026",reviewer:"user-1",signed_pack:[stagedRef as never]},
      {allSteps:[planStep,postStep],baseAnswers:{requires_signoff:true},linkedOptions},
    );
    expect(normalized.signed_pack).toEqual([
      {
        document_id:"DOC-101",
        version_id:"DV-101",
        content_id:"file:DOC-101:DV-101",
        storage_path:"DOC-101/DV-101/original/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        storage_version:"v1",
      },
    ]);
    const rawFile=new File(["%PDF-1.4\n"],"draft.pdf",{type:"application/pdf"});
    expect(()=>
      normalizePhaseAnswersWithContext(
        postStep,
        {ref_code:"MIN-2026",reviewer:"user-1",signed_pack:[rawFile]},
        {allSteps:[planStep,postStep],baseAnswers:{requires_signoff:true},linkedOptions},
      ),
    ).toThrow(/Stage attachments before saving/i);
  });

  it("never coerces leading-zero text values like '007' against numeric condition values",()=>{
    const step=cloneStepFromCatalog("MT-41",[],{title:"Text Equals Purity",phase:"during_meeting"});
    step.sections[0].fields=[
      {id:"code_id",key:"code",label:"Reference Code",uiType:"text",sqlType:"text",width:"half",required:true},
      {id:"note_id",key:"code_note",label:"Code Note",uiType:"text",sqlType:"text",width:"full",required:true,condition:{fieldKey:"code",operator:"equals",value:7 as unknown as string}},
    ];
    const editorFields=resolvePhaseEditorFields(step)!;
    expect(editorFields[1].visibleWhen?.({code:"007"})).toBe(false);
    expect(normalizePhaseAnswersWithContext(step,{code:"007",code_note:""})).toEqual({code:"007"});
  });

  it("handles decimal numbers, truthy 0 vs non-zero, hidden ancestor A->B->C, and rejects Infinity cleanly",()=>{
    const step=cloneStepFromCatalog("MT-41",[],{title:"Numeric Parity",phase:"during_meeting"});
    step.sections[0].fields=[
      {id:"score",key:"score",label:"Score",uiType:"number",sqlType:"number",width:"half",required:false},
      {id:"score_dec",key:"score_dec",label:"Decimal Match",uiType:"text",sqlType:"text",width:"half",required:false,condition:{fieldKey:"score",operator:"equals",value:1.5}},
      {id:"score_nz",key:"score_nz",label:"Non-zero Child",uiType:"text",sqlType:"text",width:"half",required:false,condition:{fieldKey:"score",operator:"truthy"}},
      {id:"grandchild",key:"grandchild",label:"Grandchild",uiType:"text",sqlType:"text",width:"full",required:false,condition:{fieldKey:"score_nz",operator:"in",value:["","yes"]}},
    ];
    const fields=resolvePhaseEditorFields(step)!;
    expect(fields[1].visibleWhen?.({score:"1.50"})).toBe(true);
    expect(fields[2].visibleWhen?.({score:"0.0"})).toBe(false);
    expect(fields[3].visibleWhen?.({score:"0",score_nz:""})).toBe(false);

    expect(
      normalizePhaseAnswersWithContext(step,{score:"1.50",score_dec:"matched",score_nz:"yes",grandchild:"kept"}),
    ).toEqual({score:1.5,score_dec:"matched",score_nz:"yes",grandchild:"kept"});

    expect(
      normalizePhaseAnswersWithContext(step,{score:"0.0",score_dec:"stale",score_nz:"",grandchild:"stale-grandchild"}),
    ).toEqual({score:0});

    expect(()=>normalizePhaseAnswersWithContext(step,{score:"Infinity"})).toThrow(/valid number/i);
  });

  it("enforces explicit integer and min/max rules while preserving decimal numbers on unconstrained fields",()=>{
    const step=cloneStepFromCatalog("MT-41",[],{title:"Numeric Constraints",phase:"during_meeting"});
    step.sections[0].fields=[
      {id:"lead_days",key:"lead_days",label:"Lead Days",uiType:"number",sqlType:"number",width:"half",required:true,validation:{integer:true,min:1,max:30}},
      {id:"weight",key:"weight",label:"Weight",uiType:"number",sqlType:"number",width:"half",required:false,validation:{min:0.5,max:5}},
    ];
    const mapped=resolvePhaseEditorFields(step)!;
    expect(mapped[0]).toEqual(expect.objectContaining({integer:true,min:1,max:30}));
    expect(mapped[1]).toEqual(expect.objectContaining({min:0.5,max:5}));
    expect(normalizePhaseAnswersWithContext(step,{lead_days:"5",weight:"1.75"})).toEqual({lead_days:5,weight:1.75});
    expect(()=>normalizePhaseAnswersWithContext(step,{lead_days:"2.5"})).toThrow(/whole number/i);
    expect(()=>normalizePhaseAnswersWithContext(step,{lead_days:"0"})).toThrow(/at least 1/i);
    expect(()=>normalizePhaseAnswersWithContext(step,{lead_days:"31"})).toThrow(/30 or less/i);
  });
});

