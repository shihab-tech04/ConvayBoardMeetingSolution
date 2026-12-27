"""Real disposable Auth, RLS, registry and RPC acceptance for AD-01–04."""
reviewer = principal("workflow-second-reviewer")
sql(f"""
INSERT INTO public.user_profiles(user_id,username,display_name,account_role,account_status,email)
 VALUES ('{reviewer['id']}','fixture-workflow-reviewer','Workflow reviewer','user','active','{reviewer['email']}');
INSERT INTO convay_private.tenant_memberships(tenant_id,user_id,membership_role,membership_state)
 VALUES ('{ta}','{reviewer['id']}','member','active') ON CONFLICT DO NOTHING;
INSERT INTO convay_private.tenant_memberships(tenant_id,user_id,membership_role,membership_state)
 VALUES ('{ta}','{root['id']}','tenant_admin','active') ON CONFLICT DO NOTHING;
INSERT INTO public.convay_user_roles(user_id,role_id,assigned_by)
 VALUES ('{reviewer['id']}','{role}','{root['id']}');
""")
ct = login(reviewer)
cfg = {"name":"Two-stage meeting approval","allow_self_approval":False,"allow_revision":True,
       "steps":[{"name":"First review","approver_ids":[a["id"]]},
                {"name":"Final review","approver_ids":[reviewer["id"]]}]}
def workflow(action, definition=None, revision=None, request=None, config=None, token=rt, tenant=ta, expected=(200,)):
    return rpc("convay_meeting_workflow_admin",token,{"p_tenant":tenant,"p_action":action,
      "p_definition":definition,"p_expected":revision,"p_request":request,"p_config":config},expected)
def workflow_status(meeting,token=rt,tenant=ta,expected=(200,)):
    return rpc("convay_meeting_workflow_status",token,{"p_tenant":tenant,"p_record":meeting},expected)
assert workflow("list")["definitions"]==[]
assert workflow("list",token=bt,tenant=ta,expected=(403,))["code"]=="42501"
request=rid()
created=workflow("save",revision=0,request=request,config=cfg)
definition=created["id"]
assert created["revision"]==1 and created["active_version"] is None
assert workflow("save",revision=0,request=request,config=cfg)["replayed"] is True
assert workflow("save",revision=0,request=request,config={**cfg,"name":"Changed"},expected=(400,))["code"]=="22023"
assert workflow("read",definition=definition,token=bt,tenant=tb,expected=(403,))["code"]=="42501"
assert workflow("save",definition,0,rid(),cfg,expected=(400,409,500))["code"]=="40001"
assert workflow("save",definition,1,rid(),{**cfg,"steps":[{"name":"Foreign","approver_ids":[b["id"]]}]},
                expected=(400,))["code"]=="23514"
activated=workflow("activate",definition,1,rid(),{})
assert activated["active_version"]==1 and activated["revision"]==2
def submit_workflow_meeting(status="Pending Approval"):
    mid="workflow-"+rid(); request=rid()
    ops=[{"entity_key":"bms.meetings","action":"create","payload":{"id":mid,"meeting_id":mid,
          "meeting_title":"Scoped workflow fixture","approval_status":status,"request_id":request}}]
    rpc("convay_apply_scoped_meeting_submission",rt,{"p_request_id":request,"p_tenant_id":ta,"p_ops":ops})
    return mid
mid=submit_workflow_meeting()
assert workflow_status(mid)["version"]==1
assert workflow_status(mid,bt,ta,(403,))["code"]=="42501"
rpc("convay_approve_meeting",rt,{"p_record_id":mid},expected=(403,))
rpc("convay_approve_meeting",ct,{"p_record_id":mid},expected=(403,))
updated=workflow("save",definition,2,rid(),{**cfg,"name":"Second version"})
assert updated["current_version"]==2 and updated["active_version"]==1
activated=workflow("activate",definition,updated["revision"],rid(),{})
assert activated["active_version"]==2 and workflow_status(mid)["version"]==1
first=rpc("convay_approve_meeting",at,{"p_record_id":mid,"p_approval_remark":"First review"})
assert first["approval_status"]=="Pending Approval" and workflow_status(mid)["next_step"]==2
rpc("convay_approve_meeting",at,{"p_record_id":mid},expected=(403,))
final=rpc("convay_approve_meeting",ct,{"p_record_id":mid,"p_approval_remark":"Final review"})
assert final["approval_status"]=="Approved" and workflow_status(mid)["state"]=="Approved"
second=submit_workflow_meeting()
assert workflow_status(second)["version"]==2
returned=rpc("convay_request_meeting_revision",at,{"p_record_id":second,"p_revision_instructions":"Please revise the title"})
assert returned["approval_status"]=="Revision Requested"
request=rid()
ops=[{"entity_key":"bms.meetings","action":"update","record_id":second,
      "payload":{"approval_status":"Pending Approval","meeting_title":"Corrected title","request_id":request}}]
rpc("convay_apply_scoped_meeting_submission",rt,{"p_request_id":request,"p_tenant_id":ta,"p_ops":ops})
assert workflow_status(second)["attempt"]==2
rejected=rpc("convay_reject_meeting",at,{"p_record_id":second,"p_rejection_reason":"Insufficient evidence"})
assert rejected["approval_status"]=="Rejected" and workflow_status(second)["state"]=="Rejected"
assert len(workflow("history",definition=definition)["versions"])==2
assert sql("select count(*) from convay_private.meeting_workflow_events where meeting_record_id='"+mid+"';",tuples=True)=="3"
assert sql("select has_table_privilege('authenticated','convay_private.meeting_workflow_versions','update');",tuples=True)=="f"
workflow("deactivate",definition,activated["revision"],rid(),{})
legacy_mid=submit_workflow_meeting()
assert workflow_status(legacy_mid)["configured"] is False
print("SCOPED_MEETING_WORKFLOW_REAL_AUTH_PASS: version pin, ordered review, revision, rejection, retry and isolation",flush=True)
