import React from "react";
import { beforeEach,describe,expect,it,vi } from "vitest";
import { act,fireEvent,render,screen,waitFor,within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const tenantId="11111111-1111-4111-8111-111111111111";
const memberId="22222222-2222-4222-8222-222222222222";
const hooks=vi.hoisted(()=>({
  access:{loaded:true,is_super_admin:false,company_admin_tenant_ids:["11111111-1111-4111-8111-111111111111"]},
  auth:{isAuthenticated:true,userId:"actor-one"},
  directory:vi.fn(),profile:vi.fn(),enroll:vi.fn(),revoke:vi.fn(),toast:vi.fn(),
}));
vi.mock("../app/hooks/useAuth",()=>({useAuth:()=>hooks.auth}));
vi.mock("../app/services/supabase/convayAccess",()=>({
  useAccessSnapshot:()=>hooks.access,
}));
vi.mock("../app/services/saas/companyDirectory",()=>({
  listCompanies:()=>hooks.directory(),
  readCompany:(id:string)=>hooks.profile(id),
  enrollVerifiedCompanyMember:(...args:unknown[])=>hooks.enroll(...args),
  revokeCompanyMember:(...args:unknown[])=>hooks.revoke(...args),
}));
vi.mock("sonner",()=>({toast:{success:hooks.toast}}));
vi.mock("../app/pages/subscribers/MeetingTemplateMarketplace",()=>({
  MeetingTemplateMarketplace:({companyOnly,initialCompanyId}:{companyOnly:boolean;initialCompanyId:string})=>
    <div data-testid="company-template-editor" data-scope={initialCompanyId}>
      {companyOnly?"Company-only template editor":"Global template editor"}
    </div>,
}));
vi.mock("../app/components/buttons/Button",()=>({
  Button:({children,loading:_loading,variant:_variant,size:_size,...props}:React.ButtonHTMLAttributes<HTMLButtonElement>
    &{loading?:boolean;variant?:string;size?:string})=>
    <button type="button" {...props}>{children}</button>,
}));
vi.mock("../app/components/forms/AppTextField",()=>({
  AppTextField:({id,label,value,onChange,disabled,required}:{
    id:string;label:string;value:string;onChange:(v:string)=>void;disabled?:boolean;required?:boolean;
  })=><label htmlFor={id}>{label}<input id={id} value={value} disabled={disabled}
    required={required} onChange={e=>onChange(e.target.value)}/></label>,
}));
vi.mock("../app/components/modals/SConfirmModal",()=>({
  SConfirmModal:({title,message,onClose,onConfirm,confirmLabel}:{
    title:string;message:string;onClose:()=>void;onConfirm:()=>void;confirmLabel:string;
  })=><section role="dialog" aria-label={title}>{message}
    <button onClick={onClose}>Cancel</button><button onClick={onConfirm}>{confirmLabel}</button>
  </section>,
}));
import { CompanyAdminWorkspacePage } from "../app/pages/company/CompanyAdminWorkspacePage";
const company={
  id:tenantId,display_name:"Alpha Company",lifecycle_state:"provisioning" as const,
  created_at:"2026-11-23T00:00:00Z",updated_at:"2026-11-23T00:00:00Z",
  active_member_count:2,published_template_count:0,
};
const member={user_id:memberId,membership_role:"member",membership_state:"active",
  revision:1,changed_at:"2026-11-23T00:00:00Z",revoked_at:null,
  display_name:"Member Alpha",email:"alpha@example.com",account_status:"active"};
const profile=()=>({
 company,members:[member],templates:[],events:[],
 tenant_isolation_certified:false,workspace_activation_enabled:false,
 subscription_activated:false,subscription_note:"Not active",
});
beforeEach(()=>{
 hooks.auth={isAuthenticated:true,userId:"actor-one"};
 hooks.access={loaded:true,is_super_admin:false,company_admin_tenant_ids:[tenantId]};
 hooks.directory.mockReset();hooks.profile.mockReset();
 hooks.enroll.mockReset();hooks.revoke.mockReset();hooks.toast.mockReset();
 hooks.directory.mockResolvedValue({companies:[company],
   tenant_isolation_certified:false,workspace_activation_enabled:false});
 hooks.profile.mockResolvedValue(profile());
 hooks.enroll.mockResolvedValue({member,profile:profile()});
 hooks.revoke.mockResolvedValue({member,profile:profile()});
});
describe("Company Super Admin self-service, production SQL only",()=>{
 it("shows only the actor's authorized company and does not invent paid activation",async()=>{
   render(<CompanyAdminWorkspacePage/>);
   expect(await screen.findByText("Alpha Company",{selector:"h2"})).toBeInTheDocument();
   expect(screen.getByText("Subscription: Not activated")).toBeInTheDocument();
   expect(screen.getByText(/SQL\/Storage\/LiveKit tenant isolation: Not certified/)).toBeInTheDocument();
   expect(screen.getByText("Member Alpha")).toBeInTheDocument();
   expect(hooks.directory).toHaveBeenCalled();
   expect(hooks.profile).toHaveBeenCalledWith(tenantId);
 });
 it("does not show the company workspace if no verified tenant-admin membership exists",()=>{
   hooks.access={loaded:true,is_super_admin:false,company_admin_tenant_ids:[]};
   render(<CompanyAdminWorkspacePage/>);
   expect(screen.getByText(/No authorized Company Super Admin membership/)).toBeInTheDocument();
   expect(hooks.directory).not.toHaveBeenCalled();
 });
 it("refuses a directory whose company was not in the current server-authorized access snapshot",async()=>{
   hooks.directory.mockResolvedValueOnce({companies:[{...company,id:memberId}],
     tenant_isolation_certified:false,workspace_activation_enabled:false});
   render(<CompanyAdminWorkspacePage/>);
   expect(await screen.findByRole("alert")).toHaveTextContent(/Company scope changed/);
   expect(hooks.profile).not.toHaveBeenCalled();
 });
 it("confirms existing verified user enrollment as member only, not privileged tenant admin",async()=>{
   render(<CompanyAdminWorkspacePage/>);
   await screen.findByText("Member Alpha");
   fireEvent.change(screen.getByLabelText("Verified user email"),{target:{value:"user@example.com"}});
   fireEvent.click(screen.getByRole("button",{name:"Add company member"}));
   const dialog=screen.getByRole("dialog",{name:"Add company member?"});
   expect(dialog).toHaveTextContent(/no paid workspace or meeting access/i);
   fireEvent.click(within(dialog).getByRole("button",{name:"Assign member"}));
   await waitFor(()=>expect(hooks.enroll).toHaveBeenCalledOnce());
   const [tenant,email,role,request]=hooks.enroll.mock.calls[0];
   expect([tenant,email,role]).toEqual([tenantId,"user@example.com","member"]);
   expect(request).toMatch(/^[a-f0-9-]{36}$/i);
 });
 it("requires explicit confirmation to revoke an ordinary member",async()=>{
   render(<CompanyAdminWorkspacePage/>);
   await screen.findByText("Member Alpha");
   fireEvent.click(screen.getByRole("button",{name:"Revoke membership"}));
   expect(hooks.revoke).not.toHaveBeenCalled();
   const dialog=screen.getByRole("dialog",{name:"Revoke company membership?"});
   fireEvent.click(within(dialog).getByRole("button",{name:"Revoke membership"}));
   await waitFor(()=>expect(hooks.revoke).toHaveBeenCalledWith(
     tenantId,memberId,expect.stringMatching(/^[a-f0-9-]{36}$/i)));
 });
 it("reuses the SQL template wizard only with the currently verified company scope",async()=>{
   render(<CompanyAdminWorkspacePage/>);
   await screen.findByText("Member Alpha");
   expect(screen.queryByTestId("company-template-editor")).not.toBeInTheDocument();
   fireEvent.click(screen.getByRole("button",{name:"Manage meeting templates"}));
   const editor=screen.getByTestId("company-template-editor");
   expect(editor).toHaveAttribute("data-scope",tenantId);
   expect(editor).toHaveTextContent("Company-only template editor");
 });
 it("discards pending profile for the previous actor sharing the same tenant",async()=>{
   let finish!:(v:ReturnType<typeof profile>)=>void;
   hooks.profile.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
   const view=render(<CompanyAdminWorkspacePage/>);
   await waitFor(()=>expect(hooks.profile).toHaveBeenCalledOnce());
   hooks.auth={isAuthenticated:true,userId:"actor-two"};
   hooks.profile.mockResolvedValue({...profile(),members:[{...member,display_name:"New roster"}]});
   view.rerender(<CompanyAdminWorkspacePage/>);
   await screen.findByText("New roster");
   await act(async()=>finish(profile()));
   expect(screen.queryByText("Member Alpha")).not.toBeInTheDocument();
 });
 it("discards pending confirmation and late mutation result after scope or actor change",async()=>{
   let finish!:(v:unknown)=>void;
   hooks.enroll.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
   const view=render(<CompanyAdminWorkspacePage/>);
   await screen.findByText("Member Alpha");
   fireEvent.change(screen.getByLabelText("Verified user email"),{target:{value:"user@example.com"}});
   fireEvent.click(screen.getByRole("button",{name:"Add company member"}));
   fireEvent.click(screen.getByRole("button",{name:"Assign member"}));
   await waitFor(()=>expect(hooks.enroll).toHaveBeenCalledOnce());
   hooks.access={loaded:true,is_super_admin:false,company_admin_tenant_ids:[]};
   view.rerender(<CompanyAdminWorkspacePage/>);
   expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
   expect(screen.queryByText("Member Alpha")).not.toBeInTheDocument();
   hooks.auth={isAuthenticated:true,userId:"actor-two"};
   hooks.access={loaded:true,is_super_admin:false,company_admin_tenant_ids:[tenantId]};
   view.rerender(<CompanyAdminWorkspacePage/>);
   await screen.findByText("Member Alpha");
   const count=hooks.directory.mock.calls.length;
   await act(async()=>finish({member,profile:profile()}));
   expect(hooks.directory).toHaveBeenCalledTimes(count);
   expect(hooks.toast).not.toHaveBeenCalled();
   expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
   expect(screen.getByLabelText("Verified user email")).toHaveValue("");
 });
 it("recovers from initial directory failure and rejects a foreign tenant on refresh",async()=>{
   hooks.directory.mockRejectedValueOnce(new Error("Directory unavailable"));
   render(<CompanyAdminWorkspacePage/>);
   expect(await screen.findByRole("alert")).toHaveTextContent("Directory unavailable");
   await waitFor(()=>expect(screen.getByRole("button",{name:"Refresh SQL"})).toBeEnabled());
   fireEvent.click(screen.getByRole("button",{name:"Refresh SQL"}));
   await screen.findByText("Member Alpha");
   hooks.directory.mockResolvedValueOnce({companies:[company,{...company,id:memberId,display_name:"Foreign company"}],
     tenant_isolation_certified:false,workspace_activation_enabled:false});
   fireEvent.click(screen.getByRole("button",{name:"Refresh SQL"}));
   expect(await screen.findByRole("alert")).toHaveTextContent(/permission no longer exists/);
   expect(screen.queryByText("Member Alpha")).not.toBeInTheDocument();
   expect(screen.queryByText("Foreign company")).not.toBeInTheDocument();
 });
 it("keeps Platform Super Admin separation and SQL authorization on route and navigation",()=>{
   const nav=readFileSync(resolve(process.cwd(),"src/app/data/navigation.ts"),"utf8");
   const routes=readFileSync(resolve(process.cwd(),"src/app/routes.tsx"),"utf8");
   const access=readFileSync(resolve(process.cwd(),"src/app/services/supabase/convayAccess.ts"),"utf8");
   expect(nav).toContain('id: "company-management"');
   expect(nav).toContain('!access.is_super_admin');
   expect(nav).toContain('access.company_admin_tenant_ids?.length');
   expect(access).toContain('await listCompanies()');
   expect(access).toContain('if (epoch !== sessionEpoch)');
   expect(routes).toContain('function CompanyAdminRoute()');
   expect(routes).toContain('company_admin_tenant_ids?.length');
   expect(routes).toContain('<CompanyAdminWorkspacePage/>');
 });
});
