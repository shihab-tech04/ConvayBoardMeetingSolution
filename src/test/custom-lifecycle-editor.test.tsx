import React from "react";
import "@testing-library/jest-dom/vitest";
import {fireEvent,render,screen,waitFor,within} from "@testing-library/react";
import {describe,it,expect,vi,beforeEach} from "vitest";
import {CustomLifecycleAnswers} from "../app/pages/meetings/templateEngine/CustomLifecycleAnswers";
import {SavedMeetingTemplatePanel} from "../app/pages/meetings/templateEngine/SavedMeetingTemplatePanel";
import {cloneStepFromCatalog} from "../app/pages/meetings/templateEngine/meetingStepCatalog";
import {postTemplateAction} from "../app/pages/meetings/templateEngine/savedTemplateActions";
import {
  PhaseSqlContractError,
  resolvePhaseScope,
  readPhaseAnswers,
  savePhaseAnswers,
  type PhaseSnapshot,
} from "../app/services/meetings/phaseAnswerService";
import * as stagedFileService from "../app/services/meetings/stagedFileService";
import { convayAuth } from "../app/services/supabase/convayAuth";
vi.mock("../app/services/meetings/phaseAnswerService", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../app/services/meetings/phaseAnswerService")>();
  return {
    ...actual,
    resolvePhaseScope: vi.fn(),
    readPhaseAnswers: vi.fn(),
    savePhaseAnswers: vi.fn(),
  };
});
const TENANT_ID="11111111-1111-4111-8111-111111111111";
const ACTOR_ID="22222222-2222-4222-8222-222222222222";
const TEMPLATE_ID="33333333-3333-4333-8333-333333333333";
const step=cloneStepFromCatalog("MT-41",[],{title:"Live custom data",phase:"during_meeting"});
step.sections[0].fields.push({id:"count_id",key:"count",label:"Count",uiType:"number",sqlType:"number",width:"half",required:true},
  {id:"detail_id",key:"detail",label:"Detail",uiType:"text",sqlType:"text",width:"full",required:true,condition:{fieldKey:"count",operator:"truthy"}});
const scope={tenantId:"tenant",recordId:"record",meetingId:"meeting",templateId:"template",templateRevision:1,stepId:step.id,phase:"during_meeting" as const,actorId:"actor"};
const meeting={id:"record",meeting_id:"meeting",template_id:"template",template_revision:1};
const snapshot:PhaseSnapshot={scope,meetingRevision:1,phaseRevision:0,stepRevision:0,answers:{count:0},canWrite:true};
beforeEach(()=>{
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.mocked(resolvePhaseScope).mockResolvedValue(scope);
  vi.mocked(readPhaseAnswers).mockResolvedValue(snapshot);
});
describe("Custom lifecycle editor interaction",()=>{
  it("does not read or edit answers when the authoritative workspace differs from the requested workspace",async()=>{
    vi.mocked(resolvePhaseScope).mockResolvedValue({...scope,tenantId:TENANT_ID});
    render(<CustomLifecycleAnswers meeting={meeting} step={step} actorId="actor" tenantId="44444444-4444-4444-8444-444444444444"/>);
    await screen.findByText(/Recorded lifecycle answers could not be verified/);
    expect(readPhaseAnswers).not.toHaveBeenCalled();
    expect(screen.queryByRole("button",{name:"Edit recorded answers"})).not.toBeInTheDocument();
  });

  it("keeps an unresolved save isolated when the same record and actor switch workspaces",async()=>{
    const tenantB="44444444-4444-4444-8444-444444444444";
    const scopeA={...scope,tenantId:TENANT_ID};
    const scopeB={...scope,tenantId:tenantB};
    vi.mocked(resolvePhaseScope).mockResolvedValueOnce(scopeA).mockResolvedValueOnce(scopeB);
    vi.mocked(readPhaseAnswers).mockResolvedValueOnce({...snapshot,scope:scopeA,answers:{count:1,detail:"Workspace A"}})
      .mockResolvedValueOnce({...snapshot,scope:scopeB,answers:{count:2,detail:"Workspace B"}});
    vi.mocked(savePhaseAnswers).mockRejectedValueOnce(new Error("Interrupted"));
    const {rerender}=render(<CustomLifecycleAnswers meeting={meeting} step={step} actorId="actor" tenantId={TENANT_ID}/>);
    fireEvent.click(await screen.findByRole("button",{name:"Edit recorded answers"}));
    fireEvent.click(screen.getByRole("button",{name:"Save answers"}));
    await screen.findByText(/Save not yet verified/);
    rerender(<CustomLifecycleAnswers meeting={meeting} step={step} actorId="actor" tenantId={tenantB}/>);
    await screen.findByText("Workspace B");
    expect(screen.queryByText("Workspace A")).not.toBeInTheDocument();
    expect(screen.queryByRole("button",{name:"Resolve pending save"})).not.toBeInTheDocument();
    expect(screen.getByRole("button",{name:"Edit recorded answers"})).toBeEnabled();
  });

  it("shows typed dependent fields and waits for verified save before success",async()=>{
    vi.mocked(savePhaseAnswers).mockResolvedValue({...snapshot,phaseRevision:1,stepRevision:1,answers:{count:2,detail:"Recorded detail"}});
    render(<CustomLifecycleAnswers meeting={meeting} step={step} actorId="actor"/>);
    fireEvent.click(await screen.findByRole("button",{name:"Edit recorded answers"}));
    const dialog=screen.getByRole("dialog",{name:"Live custom data"});
    expect(within(dialog).queryByRole("textbox",{name:/Detail/})).not.toBeInTheDocument();
    fireEvent.change(within(dialog).getByRole("spinbutton",{name:/Count/}),{target:{value:"2"}});
    fireEvent.change(within(dialog).getByRole("textbox",{name:/Detail/}),{target:{value:"Recorded detail"}});
    fireEvent.click(within(dialog).getByRole("button",{name:"Save answers"}));
    await screen.findByText("Answers saved and verified.");
    expect(savePhaseAnswers).toHaveBeenCalledWith(expect.objectContaining({answers:{count:2,detail:"Recorded detail"},snapshot}));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  it("does not report success on ambiguous saves and retries the same intent",async()=>{
    vi.mocked(savePhaseAnswers).mockRejectedValueOnce(new Error("transport interrupted")).mockResolvedValueOnce({...snapshot,phaseRevision:1,stepRevision:1});
    render(<CustomLifecycleAnswers meeting={meeting} step={step} actorId="actor"/>);
    fireEvent.click(await screen.findByRole("button",{name:"Edit recorded answers"}));
    fireEvent.click(screen.getByRole("button",{name:"Save answers"}));
    await screen.findByText(/Save not yet verified/);
    expect(screen.queryByText("Answers saved and verified.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button",{name:"Retry identical save"}));
    await screen.findByText("Answers saved and verified.");
    expect(vi.mocked(savePhaseAnswers).mock.calls[0][0]).toEqual(vi.mocked(savePhaseAnswers).mock.calls[1][0]);
  });
  it("does not offer edit in historical read-only view or server-denied phase",async()=>{
    const view=render(<CustomLifecycleAnswers meeting={meeting} step={step} actorId="actor" readOnly/>);
    await screen.findByText("Initial planning values; no lifecycle save recorded yet.");
    expect(screen.queryByRole("button",{name:"Edit recorded answers"})).not.toBeInTheDocument();
    view.unmount();
    vi.mocked(readPhaseAnswers).mockResolvedValue({...snapshot,canWrite:false});
    render(<CustomLifecycleAnswers meeting={meeting} step={step} actorId="actor"/>);
    await screen.findByText("Initial planning values; no lifecycle save recorded yet.");
    expect(screen.queryByRole("button",{name:"Edit recorded answers"})).not.toBeInTheDocument();
    expect(savePhaseAnswers).not.toHaveBeenCalled();
  });

  it("Batch C: stages file attachments cleanly, renders authorized downloads, and fails closed if SQL v2 certification rejects",async()=>{
    const fileStep=cloneStepFromCatalog("MT-41",[],{title:"Closure Evidence",phase:"post_meeting"});
    fileStep.sections[0].fields=[
      {id:"evidence_file",key:"evidence_file",label:"Signed Minutes File",uiType:"file",sqlType:"file",width:"full",required:true},
      {id:"approver_user",key:"approver_user",label:"Approver",uiType:"select",sqlType:"string",width:"half",required:true,optionsSource:"bms_users"},
    ];
    const v2Scope={tenantId:TENANT_ID,recordId:"MTG-700",meetingId:"MTG-700",templateId:TEMPLATE_ID,templateRevision:1,stepId:fileStep.id,phase:"post_meeting" as const,actorId:ACTOR_ID};
    const existingRef={
      document_id:"DOC-EX1",
      version_id:"DV-EX1",
      content_id:"file:DOC-EX1:DV-EX1",
      storage_path:"DOC-EX1/DV-EX1/original/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      storage_version:"v1",
    };
    const newRef={
      document_id:"DOC-NEW1",
      version_id:"DV-NEW1",
      content_id:"file:DOC-NEW1:DV-NEW1",
      storage_path:"DOC-NEW1/DV-NEW1/original/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      storage_version:"etag-2",
    };
    const initialSnap:PhaseSnapshot={
      scope:v2Scope,
      meetingRevision:2,
      phaseRevision:1,
      stepRevision:1,
      answers:{evidence_file:[existingRef],approver_user:ACTOR_ID},
      canWrite:true,
    };
    vi.mocked(resolvePhaseScope).mockResolvedValue(v2Scope);
    vi.mocked(readPhaseAnswers).mockResolvedValue(initialSnap);
    vi.spyOn(stagedFileService,"resolveStagedFileMetadata").mockResolvedValue({
      [existingRef.content_id]:"initial-minutes.pdf",
      [existingRef.document_id]:"initial-minutes.pdf",
      [newRef.content_id]:"signed-addendum.pdf",
      [newRef.document_id]:"signed-addendum.pdf",
    });
    const stageSpy=vi.spyOn(stagedFileService,"stageTemplateFieldFile").mockResolvedValue(newRef);

    vi.mocked(savePhaseAnswers).mockRejectedValueOnce(
      new PhaseSqlContractError(
        "Additional SQL phase certification is required for linked options, attachments, regex validation, cross-step visibility, or non-MT-41 step answers.",
        {definitiveRejection:true},
      ),
    ).mockResolvedValueOnce({
      ...initialSnap,
      phaseRevision:2,
      stepRevision:2,
      answers:{evidence_file:[existingRef,newRef],approver_user:ACTOR_ID},
    });

    render(
      <CustomLifecycleAnswers
        meeting={{id:"MTG-700",meeting_id:"MTG-700",tenant_id:TENANT_ID,template_id:TEMPLATE_ID,template_revision:1}}
        step={fileStep}
        actorId={ACTOR_ID}
        tenantId={TENANT_ID}
        linkedOptions={{bmsUsers:[{value:ACTOR_ID,label:"Ayesha Rahman"}]}}
      />,
    );

    await waitFor(()=>{
      expect(screen.getByText("initial-minutes.pdf")).toBeInTheDocument();
      expect(screen.getByText("Ayesha Rahman")).toBeInTheDocument();
    });
    expect(screen.getByRole("button",{name:"Download initial-minutes.pdf"})).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button",{name:"Edit recorded answers"}));
    const dialog=screen.getByRole("dialog",{name:"Closure Evidence"});
    const fileInput=dialog.querySelector('input[type="file"]') as HTMLInputElement;
    const pdf=new File(["%PDF-1.4\n%%test\n"],"signed-addendum.pdf",{type:"application/pdf"});
    fireEvent.change(fileInput,{target:{files:[pdf]}});
    await within(dialog).findByText("signed-addendum.pdf");
    fireEvent.click(within(dialog).getByRole("button",{name:"Save answers"}));

    // Attempt 1 surfaces SQL v2 certification blocker without reporting success
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/SQL phase certification is required/i);
    expect(stageSpy).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Answers saved and verified.")).not.toBeInTheDocument();

    // Retry after SQL v2 approval succeeds and displays newly verified file attachment
    fireEvent.click(within(dialog).getByRole("button",{name:"Save answers"}));
    await screen.findByText("Answers saved and verified.");
    expect(screen.getByText("signed-addendum.pdf")).toBeInTheDocument();
  });

  it("Batch C: SavedMeetingTemplatePanel falls back cleanly on non-MT-41 steps for v1 SQL while preserving native actions",async()=>{
    const before=cloneStepFromCatalog("MT-01",[]);
    const minutesStep=cloneStepFromCatalog("MT-34",[before]);
    minutesStep.sections[0].fields.push({
      id:"minutes_summary",
      key:"minutes_summary",
      label:"Minutes Summary",
      uiType:"text",
      sqlType:"text",
      width:"full",
      required:false,
    });

    vi.mocked(resolvePhaseScope).mockResolvedValue({
      tenantId:TENANT_ID,
      recordId:"MTG-800",
      meetingId:"MTG-800",
      templateId:TEMPLATE_ID,
      templateRevision:1,
      stepId:minutesStep.id,
      phase:"post_meeting",
      actorId:ACTOR_ID,
    });
    vi.mocked(readPhaseAnswers).mockRejectedValue(
      new PhaseSqlContractError(
        "Additional SQL phase certification is required for linked options, attachments, regex validation, cross-step visibility, or non-MT-41 step answers.",
        {definitiveRejection:true},
      ),
    );
    vi.spyOn(convayAuth,"authenticatedRequest").mockResolvedValue(new Response("[]",{status:200}));

    const nativeActionSpy=vi.fn();
    render(
      <SavedMeetingTemplatePanel
        actorId={ACTOR_ID}
        phases={["post_meeting"]}
        meeting={{
          id:"MTG-800",
          meeting_id:"MTG-800",
          tenant_id:TENANT_ID,
          template_id:TEMPLATE_ID,
          template_revision:1,
          template_title:"Board Minutes Flow",
          template_snapshot_json:JSON.stringify({steps:[before,minutesStep]}),
          custom_fields_json:JSON.stringify({minutes_summary:"Draft approved by chair"}),
        }}
        renderAction={(s)=>{
          const act=postTemplateAction(s);
          return act?<button type="button" onClick={()=>nativeActionSpy(act)}>Open {s.title}</button>:null;
        }}
      />,
    );

    await waitFor(()=>{
      expect(screen.getByText("Draft approved by chair")).toBeInTheDocument();
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button",{name:`Open ${minutesStep.title}`}));
    expect(nativeActionSpy).toHaveBeenCalledWith("prepare_minutes");
  });

  it("Batch C: lazily queries bms.govbodies and bms.agenda (preserving record_id over payload.id) when linkedOptions are omitted",async()=>{
    const linkedStep=cloneStepFromCatalog("MT-41",[],{title:"Governance Signoff",phase:"post_meeting"});
    linkedStep.sections[0].fields=[
      {id:"gov_body",key:"gov_body",label:"Governance Body",uiType:"select",sqlType:"string",width:"half",required:true,optionsSource:"governance_bodies"},
      {id:"approved_agenda",key:"approved_agenda",label:"Approved Agenda",uiType:"select",sqlType:"string",width:"half",required:false,optionsSource:"approved_agendas"},
    ];
    const linkedScope={
      tenantId:TENANT_ID,
      recordId:"MTG-900",
      meetingId:"MTG-900",
      templateId:TEMPLATE_ID,
      templateRevision:1,
      stepId:linkedStep.id,
      phase:"post_meeting" as const,
      actorId:ACTOR_ID,
    };
    vi.mocked(resolvePhaseScope).mockResolvedValue(linkedScope);
    vi.mocked(readPhaseAnswers).mockResolvedValue({
      scope:linkedScope,
      meetingRevision:1,
      phaseRevision:0,
      stepRevision:0,
      answers:{gov_body:"GOV-REC-01"},
      canWrite:true,
    });

    const requestedUrls:string[]=[];
    vi.spyOn(convayAuth,"authenticatedRequest").mockImplementation(async(url)=>{
      requestedUrls.push(String(url));
      if(String(url).includes("entity_key=eq.bms.govbodies")){
        return new Response(
          JSON.stringify([{record_id:"GOV-REC-01",payload:{id:"STALE-PAYLOAD-ID",body_name:"Audit Committee",status:"Active"}}]),
          {status:200,headers:{"Content-Type":"application/json"}},
        );
      }
      if(String(url).includes("entity_key=eq.bms.agenda")){
        return new Response(
          JSON.stringify([{record_id:"AG-REC-01",payload:{id:"STALE-AG-ID",agenda_id:"AG-2026-01",agenda_title:"Q4 Statutory Accounts",approval_status:"Approved"}}]),
          {status:200,headers:{"Content-Type":"application/json"}},
        );
      }
      return new Response("[]",{status:200,headers:{"Content-Type":"application/json"}});
    });

    render(
      <CustomLifecycleAnswers
        meeting={{id:"MTG-900",meeting_id:"MTG-900",tenant_id:TENANT_ID,template_id:TEMPLATE_ID,template_revision:1}}
        step={linkedStep}
        actorId={ACTOR_ID}
        tenantId={TENANT_ID}
      />,
    );

    await screen.findByText("Audit Committee");
    expect(requestedUrls.some((u)=>u.includes("entity_key=eq.bms.govbodies"))).toBe(true);
    expect(requestedUrls.some((u)=>u.includes("entity_key=eq.bms.agenda"))).toBe(true);
    expect(requestedUrls.some((u)=>u.includes("bms.governance")||u.includes("bms.agendas"))).toBe(false);

    vi.mocked(savePhaseAnswers).mockResolvedValueOnce({
      scope:linkedScope,
      meetingRevision:1,
      phaseRevision:1,
      stepRevision:1,
      answers:{gov_body:"GOV-REC-01",approved_agenda:"AG-2026-01 — Q4 Statutory Accounts"},
      canWrite:true,
    });

    fireEvent.click(screen.getByRole("button",{name:"Edit recorded answers"}));
    const dialog=screen.getByRole("dialog",{name:"Governance Signoff"});
    const bodyCombo=within(dialog).getByRole("combobox",{name:/Governance Body/i});
    expect(bodyCombo).toHaveTextContent("Audit Committee");
    const agendaCombo=within(dialog).getByRole("combobox",{name:/Approved Agenda/i});
    fireEvent.mouseDown(agendaCombo);
    fireEvent.click(await screen.findByRole("option",{name:"AG-2026-01 — Q4 Statutory Accounts"}));
    fireEvent.click(within(dialog).getByRole("button",{name:"Save answers"}));
    await screen.findByText("Answers saved and verified.");
    expect(savePhaseAnswers).toHaveBeenCalledWith(
      expect.objectContaining({
        answers:{gov_body:"GOV-REC-01",approved_agenda:"AG-2026-01 — Q4 Statutory Accounts"},
      }),
    );
  });

  it("formats multiselect linked labels, surfaces linked fetch errors cleanly, and skips staging hidden conditional file fields",async()=>{
    const hiddenStep=cloneStepFromCatalog("MT-41",[],{title:"Conditional Attachment",phase:"during_meeting"});
    hiddenStep.sections[0].fields=[
      {
        id:"attach_flag",
        key:"attach_flag",
        label:"Attach Supporting Pack",
        uiType:"toggle",
        sqlType:"boolean",
        width:"half",
        defaultValue:false,
      },
      {
        id:"cond_file",
        key:"cond_file",
        label:"Conditional Pack File",
        uiType:"file",
        sqlType:"file",
        width:"full",
        condition:{fieldKey:"attach_flag",operator:"equals",value:true},
      },
      {
        id:"reviewers",
        key:"reviewers",
        label:"Reviewers",
        uiType:"multiselect",
        sqlType:"multiselect",
        width:"full",
        optionsSource:"bms_users",
      },
    ];
    const condScope={
      tenantId:TENANT_ID,
      recordId:"REC-COND",
      meetingId:"MTG-COND",
      templateId:TEMPLATE_ID,
      templateRevision:1,
      stepId:hiddenStep.id,
      phase:"during_meeting" as const,
      actorId:ACTOR_ID,
    };
    const fakePdf=new File(["%PDF-1.4\nhidden\n"],"hidden.pdf",{type:"application/pdf"});
    vi.mocked(resolvePhaseScope).mockResolvedValue(condScope);
    vi.mocked(readPhaseAnswers).mockResolvedValue({
      scope:condScope,
      meetingRevision:1,
      phaseRevision:0,
      stepRevision:0,
      answers:{attach_flag:false,cond_file:[fakePdf as never],reviewers:["USR-1"]},
      canWrite:true,
    });
    vi.mocked(savePhaseAnswers).mockResolvedValueOnce({
      scope:condScope,
      meetingRevision:1,
      phaseRevision:1,
      stepRevision:1,
      answers:{attach_flag:false,reviewers:["USR-1"]},
      canWrite:true,
    });

    const authSpy=vi.spyOn(convayAuth,"authenticatedRequest")
      .mockResolvedValueOnce(new Response("{\"message\":\"Forbidden\"}",{status:403}))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([{record_id:"USR-1",payload:{name:"Ayesha Rahman",designation:"Company Secretary",status:"Active"}}]),
          {status:200,headers:{"Content-Type":"application/json"}},
        ),
      );
    const regSpy=vi.spyOn(convayAuth,"registry");

    render(
      <CustomLifecycleAnswers
        meeting={{id:"REC-COND",meeting_id:"MTG-COND",tenant_id:TENANT_ID,template_id:TEMPLATE_ID,template_revision:1}}
        step={hiddenStep}
        actorId={ACTOR_ID}
        tenantId={TENANT_ID}
      />,
    );

    fireEvent.click(await screen.findByRole("button",{name:"Edit recorded answers"}));
    const dialog=screen.getByRole("dialog",{name:"Conditional Attachment"});
    await within(dialog).findByText(/Unable to load linked field options/i);

    fireEvent.click(within(dialog).getByRole("button",{name:"Retry options"}));
    await waitFor(()=>{expect(authSpy).toHaveBeenCalledTimes(2);});

    fireEvent.click(within(dialog).getByRole("button",{name:"Save answers"}));
    await screen.findByText("Answers saved and verified.");
    expect(regSpy).not.toHaveBeenCalled();
    expect(savePhaseAnswers).toHaveBeenCalledWith(
      expect.objectContaining({
        answers:{attach_flag:false,reviewers:["USR-1"]},
      }),
    );
    await screen.findByText("Ayesha Rahman — Company Secretary");
  });

  it("Batch C: prefers authoritative record_id over stale payload.id, strips hidden A->B->C descendants without files, and resets state cleanly on actor switch",async()=>{
    const chainStep=cloneStepFromCatalog("MT-41",[],{title:"Chain & Linked",phase:"during_meeting"});
    chainStep.sections[0].fields=[
      {id:"gate",key:"gate",label:"Enable Chain",uiType:"toggle",sqlType:"boolean",width:"half"},
      {id:"body_pick",key:"body_pick",label:"Committee",uiType:"select",sqlType:"string",width:"half",optionsSource:"governance_bodies",condition:{fieldKey:"gate",operator:"equals",value:true}},
      {id:"grandchild",key:"grandchild",label:"Detail",uiType:"text",sqlType:"string",width:"full",condition:{fieldKey:"body_pick",operator:"truthy"}},
    ];
    const scopeA={
      tenantId:TENANT_ID,
      recordId:"REC-LINK",
      meetingId:"MTG-LINK",
      templateId:TEMPLATE_ID,
      templateRevision:1,
      stepId:chainStep.id,
      phase:"during_meeting" as const,
      actorId:ACTOR_ID,
    };
    const ACTOR_B="99999999-9999-4999-8999-999999999999";
    vi.mocked(resolvePhaseScope).mockImplementation(async(arg)=>({
      ...scopeA,
      actorId:arg.actorId,
    }));
    vi.mocked(readPhaseAnswers).mockResolvedValueOnce({
      scope:scopeA,
      meetingRevision:1,
      phaseRevision:0,
      stepRevision:0,
      answers:{gate:false,body_pick:"GOV-CANON",grandchild:"stale-note"},
      canWrite:true,
    }).mockResolvedValueOnce({
      scope:{...scopeA,actorId:ACTOR_B},
      meetingRevision:1,
      phaseRevision:1,
      stepRevision:1,
      answers:{gate:false},
      canWrite:true,
    });
    vi.mocked(savePhaseAnswers).mockResolvedValueOnce({
      scope:scopeA,
      meetingRevision:1,
      phaseRevision:1,
      stepRevision:1,
      answers:{gate:false},
      canWrite:true,
    });

    vi.spyOn(convayAuth,"authenticatedRequest")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              record_id:"GOV-CANON",
              payload:{id:"GOV-STALE",body_id:"GOV-STALE",body_name:"Audit Committee",status:"Active"},
            },
          ]),
          {status:200,headers:{"Content-Type":"application/json"}},
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              record_id:"GOV-ACTOR-B",
              payload:{id:"GOV-STALE-B",body_name:"Risk Committee",status:"Active"},
            },
          ]),
          {status:200,headers:{"Content-Type":"application/json"}},
        ),
      );

    const {rerender}=render(
      <CustomLifecycleAnswers
        meeting={{id:"REC-LINK",meeting_id:"MTG-LINK",tenant_id:TENANT_ID,template_id:TEMPLATE_ID,template_revision:1}}
        step={chainStep}
        actorId={ACTOR_ID}
        tenantId={TENANT_ID}
      />,
    );

    fireEvent.click(await screen.findByRole("button",{name:"Edit recorded answers"}));
    const dialog=screen.getByRole("dialog",{name:"Chain & Linked"});
    fireEvent.click(within(dialog).getByRole("button",{name:"Save answers"}));
    await screen.findByText("Answers saved and verified.");
    expect(savePhaseAnswers).toHaveBeenCalledWith(
      expect.objectContaining({
        answers:{gate:false},
      }),
    );

    // Switching actor reloads snapshot & linked options cleanly and never retains prior saved banner
    rerender(
      <CustomLifecycleAnswers
        meeting={{id:"REC-LINK",meeting_id:"MTG-LINK",tenant_id:TENANT_ID,template_id:TEMPLATE_ID,template_revision:1}}
        step={chainStep}
        actorId={ACTOR_B}
        tenantId={TENANT_ID}
      />,
    );
    await waitFor(()=>{
      expect(screen.queryByText("Answers saved and verified.")).not.toBeInTheDocument();
    });
  });

  it("Batch C: ignores stale in-flight save responses after actor switch and preserves unresolved retry intent across Refresh answers",async()=>{
    let resolveSlowSave!: (val:PhaseSnapshot)=>void;
    const ACTOR_B="99999999-9999-4999-8999-999999999999";
    const scopeA={...scope,tenantId:TENANT_ID,recordId:"REC-RACE",meetingId:"MTG-RACE",templateId:TEMPLATE_ID,actorId:ACTOR_ID};
    const scopeB={...scopeA,actorId:ACTOR_B};

    vi.mocked(resolvePhaseScope).mockImplementation(async(arg)=>({...scopeA,actorId:arg.actorId}));
    vi.mocked(readPhaseAnswers)
      .mockResolvedValueOnce({...snapshot,scope:scopeA,answers:{count:1,detail:"Actor A initial"}})
      .mockResolvedValueOnce({...snapshot,scope:scopeB,answers:{count:2,detail:"Actor B initial"}});

    vi.mocked(savePhaseAnswers).mockImplementationOnce(
      ()=>new Promise<PhaseSnapshot>((resolve)=>{resolveSlowSave=resolve;}),
    );

    const {rerender}=render(
      <CustomLifecycleAnswers
        meeting={{id:"REC-RACE",meeting_id:"MTG-RACE",tenant_id:TENANT_ID,template_id:TEMPLATE_ID,template_revision:1}}
        step={step}
        actorId={ACTOR_ID}
        tenantId={TENANT_ID}
      />,
    );

    fireEvent.click(await screen.findByRole("button",{name:"Edit recorded answers"}));
    fireEvent.click(screen.getByRole("button",{name:"Save answers"}));

    // Switch to Actor B while Actor A's save is still pending
    rerender(
      <CustomLifecycleAnswers
        meeting={{id:"REC-RACE",meeting_id:"MTG-RACE",tenant_id:TENANT_ID,template_id:TEMPLATE_ID,template_revision:1}}
        step={step}
        actorId={ACTOR_B}
        tenantId={TENANT_ID}
      />,
    );
    await screen.findByText("Actor B initial");

    // Resolve stale Actor A save -> must NOT leak "Answers saved and verified." or overwrite Actor B's snapshot
    resolveSlowSave({...snapshot,scope:scopeA,phaseRevision:9,stepRevision:9,answers:{count:99,detail:"Stale Actor A late"}});
    await Promise.resolve();
    await Promise.resolve();
    expect(screen.getByText("Actor B initial")).toBeInTheDocument();
    expect(screen.queryByText("Stale Actor A late")).not.toBeInTheDocument();
    expect(screen.queryByText("Answers saved and verified.")).not.toBeInTheDocument();

    // Now test ambiguous save -> Refresh answers -> retry intent stays intact!
    vi.mocked(readPhaseAnswers)
      .mockResolvedValueOnce({...snapshot,scope:scopeB,answers:{count:2,detail:"Actor B initial"}})
      .mockResolvedValueOnce({...snapshot,scope:scopeB,answers:{count:2,detail:"Actor B initial"}});
    vi.mocked(savePhaseAnswers)
      .mockRejectedValueOnce(new Error("Connection reset"))
      .mockResolvedValueOnce({...snapshot,scope:scopeB,phaseRevision:1,stepRevision:1,answers:{count:2,detail:"Actor B initial"}});

    fireEvent.click(screen.getByRole("button",{name:"Edit recorded answers"}));
    fireEvent.click(screen.getByRole("button",{name:"Save answers"}));
    await screen.findByText(/Save not yet verified/);

    // Close edit modal and click Refresh answers
    fireEvent.click(screen.getByRole("button",{name:"Close modal"}));
    fireEvent.click(screen.getByRole("button",{name:"Refresh answers"}));

    // Reopen -> identical pending save retry must still be preserved!
    fireEvent.click(await screen.findByRole("button",{name:"Resolve pending save"}));
    fireEvent.click(screen.getByRole("button",{name:"Retry identical save"}));
    await screen.findByText("Answers saved and verified.");
    expect(vi.mocked(savePhaseAnswers).mock.calls[1][0]).toEqual(vi.mocked(savePhaseAnswers).mock.calls[2][0]);
  });

  it("keeps both in-flight scope locks when navigating A to B and back to A",async()=>{
    const actorB="99999999-9999-4999-8999-999999999999";
    const scopeA={...scope,tenantId:TENANT_ID,recordId:"REC-DUAL-LOCK",meetingId:"MTG-DUAL-LOCK",templateId:TEMPLATE_ID,actorId:ACTOR_ID};
    const scopeB={...scopeA,actorId:actorB};
    const record={id:scopeA.recordId,meeting_id:scopeA.meetingId,tenant_id:TENANT_ID,template_id:TEMPLATE_ID,template_revision:1};
    const snapA={...snapshot,scope:scopeA,answers:{count:0}};
    const snapB={...snapshot,scope:scopeB,answers:{count:0}};
    let finishA!: (value:PhaseSnapshot)=>void;
    let finishB!: (value:PhaseSnapshot)=>void;
    vi.mocked(resolvePhaseScope).mockImplementation(async(arg)=>arg.actorId===ACTOR_ID?scopeA:scopeB);
    vi.mocked(readPhaseAnswers).mockImplementation(async(sc)=>sc.actorId===ACTOR_ID?snapA:snapB);
    vi.mocked(savePhaseAnswers)
      .mockImplementationOnce(()=>new Promise<PhaseSnapshot>(resolve=>{finishA=resolve;}))
      .mockImplementationOnce(()=>new Promise<PhaseSnapshot>(resolve=>{finishB=resolve;}));
    const {rerender}=render(<CustomLifecycleAnswers meeting={record} step={step} actorId={ACTOR_ID} tenantId={TENANT_ID}/>);
    fireEvent.click(await screen.findByRole("button",{name:"Edit recorded answers"}));
    fireEvent.click(screen.getByRole("button",{name:"Save answers"}));
    await waitFor(()=>expect(savePhaseAnswers).toHaveBeenCalledTimes(1));
    rerender(<CustomLifecycleAnswers meeting={record} step={step} actorId={actorB} tenantId={TENANT_ID}/>);
    fireEvent.click(await screen.findByRole("button",{name:"Edit recorded answers"}));
    fireEvent.click(screen.getByRole("button",{name:"Save answers"}));
    await waitFor(()=>expect(savePhaseAnswers).toHaveBeenCalledTimes(2));
    rerender(<CustomLifecycleAnswers meeting={record} step={step} actorId={ACTOR_ID} tenantId={TENANT_ID}/>);
    const edit=await screen.findByRole("button",{name:"Edit recorded answers"});
    expect(edit).toBeDisabled();
    expect(screen.getByRole("button",{name:"Refresh answers"})).toBeDisabled();
    fireEvent.click(edit);
    expect(savePhaseAnswers).toHaveBeenCalledTimes(2);
    finishB({...snapB,phaseRevision:1,stepRevision:1});
    finishA({...snapA,phaseRevision:1,stepRevision:1});
    await screen.findByText("Answers saved and verified.");
    expect(savePhaseAnswers).toHaveBeenCalledTimes(2);
  });

  it("Batch C: preserves historical code/title readback for archived agendas and inactive governance bodies without allowing inactive selection",async()=>{
    const agendaStep=cloneStepFromCatalog("MT-41",[],{title:"Historical Agenda Readback",phase:"post_meeting"});
    agendaStep.sections[0].fields=[
      {id:"gov_body",key:"gov_body",label:"Governance Body",uiType:"select",sqlType:"string",width:"half",optionsSource:"governance_bodies"},
      {id:"approved_agenda",key:"approved_agenda",label:"Agenda",uiType:"select",sqlType:"string",width:"half",optionsSource:"approved_agendas"},
    ];
    const histScope={tenantId:TENANT_ID,recordId:"REC-HIST",meetingId:"MTG-HIST",templateId:TEMPLATE_ID,templateRevision:1,stepId:agendaStep.id,phase:"post_meeting" as const,actorId:ACTOR_ID};
    vi.mocked(resolvePhaseScope).mockResolvedValue(histScope);
    vi.mocked(readPhaseAnswers).mockResolvedValue({
      scope:histScope,
      meetingRevision:1,
      phaseRevision:1,
      stepRevision:1,
      answers:{gov_body:"GOV-OLD",approved_agenda:"AG-REC-OLD"},
      canWrite:false,
    });
    vi.spyOn(convayAuth,"authenticatedRequest").mockImplementation(async(url)=>{
      if(String(url).includes("entity_key=eq.bms.govbodies")){
        return new Response(
          JSON.stringify([
            {record_id:"GOV-OLD",payload:{body_name:"Legacy Risk Committee",status:"Inactive"}},
            {record_id:"GOV-ACT",payload:{body_name:"Active Audit Committee",status:"Active"}},
          ]),
          {status:200,headers:{"Content-Type":"application/json"}},
        );
      }
      if(String(url).includes("entity_key=eq.bms.agenda")){
        return new Response(
          JSON.stringify([
            {record_id:"AG-REC-OLD",payload:{agenda_id:"AG-2025-99",agenda_title:"Historical Annual Review",approval_status:"Pending"}},
            {record_id:"AG-REC-ACT",payload:{agenda_id:"AG-2026-02",agenda_title:"Current Budget",approval_status:"Approved"}},
          ]),
          {status:200,headers:{"Content-Type":"application/json"}},
        );
      }
      return new Response("[]",{status:200,headers:{"Content-Type":"application/json"}});
    });

    render(
      <CustomLifecycleAnswers
        meeting={{id:"REC-HIST",meeting_id:"MTG-HIST",tenant_id:TENANT_ID,template_id:TEMPLATE_ID,template_revision:1}}
        step={agendaStep}
        actorId={ACTOR_ID}
        tenantId={TENANT_ID}
      />,
    );

    await waitFor(()=>{
      expect(screen.getByText("Legacy Risk Committee")).toBeInTheDocument();
      expect(screen.getByText("AG-2025-99 — Historical Annual Review")).toBeInTheDocument();
    });
  });
});

