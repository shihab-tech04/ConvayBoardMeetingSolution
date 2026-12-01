import React from "react";
import {fireEvent,render,screen,waitFor,within} from "@testing-library/react";
import {describe,it,expect,vi,beforeEach} from "vitest";
import {CustomLifecycleAnswers} from "../app/pages/meetings/templateEngine/CustomLifecycleAnswers";
import {cloneStepFromCatalog} from "../app/pages/meetings/templateEngine/meetingStepCatalog";
import {resolvePhaseScope,readPhaseAnswers,savePhaseAnswers,type PhaseSnapshot} from "../app/services/meetings/phaseAnswerService";
vi.mock("../app/services/meetings/phaseAnswerService",()=>({resolvePhaseScope:vi.fn(),readPhaseAnswers:vi.fn(),savePhaseAnswers:vi.fn()}));
const step=cloneStepFromCatalog("MT-41",[],{title:"Live custom data",phase:"during_meeting"});
step.sections[0].fields.push({id:"count_id",key:"count",label:"Count",uiType:"number",sqlType:"number",width:"half",required:true},
  {id:"detail_id",key:"detail",label:"Detail",uiType:"text",sqlType:"text",width:"full",required:true,condition:{fieldKey:"count",operator:"truthy"}});
const scope={tenantId:"tenant",recordId:"record",meetingId:"meeting",templateId:"template",templateRevision:1,stepId:step.id,phase:"during_meeting" as const,actorId:"actor"};
const meeting={id:"record",meeting_id:"meeting",template_id:"template",template_revision:1};
const snapshot:PhaseSnapshot={scope,meetingRevision:1,phaseRevision:0,stepRevision:0,answers:{count:0},canWrite:true};
beforeEach(()=>{
  vi.resetAllMocks();
  vi.mocked(resolvePhaseScope).mockResolvedValue(scope);
  vi.mocked(readPhaseAnswers).mockResolvedValue(snapshot);
});
describe("Custom lifecycle editor interaction",()=>{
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
});
