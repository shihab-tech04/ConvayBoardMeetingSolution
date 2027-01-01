"""TEN-03/TEN-08: actual signed local Auth tokens and REST/RPC revocation.
Executed only after the existing disposable participant/tenant source replay.
The root, actor, tenant and role are local fixtures; never run against hosted.
"""
revocation_actor = principal("tenant-revocation")
revocation_role = rid()
sql(f"""
INSERT INTO public.user_profiles(user_id,username,display_name,account_role,account_status,email)
VALUES ('{revocation_actor['id']}','local-revocation','Local revocation','user','active','{revocation_actor['email']}');
INSERT INTO public.convay_roles(id,name,description)
VALUES ('{revocation_role}','Tenant revocation fixture','Disposable Auth test');
INSERT INTO public.convay_role_permissions(role_id,permission_id)
VALUES ('{revocation_role}','mtg_view'),('{revocation_role}','mtg_create'),('{revocation_role}','mtg_update'),('{revocation_role}','mtg_approve');
INSERT INTO public.convay_user_roles(user_id,role_id,assigned_by)
VALUES ('{revocation_actor['id']}','{revocation_role}','{root['id']}');
""")
revocation_token = login(revocation_actor)

def revocation_draft(prefix, tenant, expected=(200,)):
    request_id = rid()
    record_id = prefix + "-" + rid()
    ops = [{"entity_key":"bms.meetings","action":"create",
            "payload":{"id":record_id,"meeting_id":record_id,"approval_status":"Draft","request_id":request_id}}]
    rpc_name = "convay_apply_meeting_submission" if tenant is None else "convay_apply_scoped_meeting_submission"
    receipt = rpc(rpc_name,revocation_token,{"p_request_id":request_id,"p_tenant_id":tenant,"p_ops":ops},expected=expected)
    if expected == (200,):
        assert receipt["state"] == "committed"
    else:
        assert receipt.get("code") == "42501"
        assert sql(f"SELECT count(*) FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND record_id='{record_id}';",tuples=True) == "0"
    return record_id

legacy_record = revocation_draft("revocation-legacy",None)
def revocation_path(record):
    return "/rest/v1/convay_entity_records?entity_key=eq.bms.meetings&record_id=eq."+record
assert len(call(revocation_path(legacy_record),revocation_token)) == 1
def quick_scope():
    return rpc("convay_quick_host_scope",service,{"p_owner_id":revocation_actor["id"]},service_call=True)
assert quick_scope() == {"allowed":True,"tenant_id":None}
# A root-created legacy pending request exercises the existing privileged
# rejection path; ordinary scope denial must run even with approval permission.
pending_req=rid()
pending_legacy="revocation-pending-"+rid()
pending_ops=[{"entity_key":"bms.meetings","action":"create","payload":{
    "id":pending_legacy,"meeting_id":pending_legacy,"approval_status":"Pending Approval","request_id":pending_req}}]
assert rpc("convay_apply_meeting_submission",rt,{"p_request_id":pending_req,"p_tenant_id":None,"p_ops":pending_ops})["state"]=="committed"
tenant_action("add_member",p_tenant_id=ta,p_member_user_id=revocation_actor["id"],p_member_role="member")
# Do not refresh or replace the signed JWT between membership transitions.
assert quick_scope() == {"allowed":True,"tenant_id":ta}
assert call(revocation_path(legacy_record),revocation_token) == []
revocation_draft("revocation-joined-denied",None,expected=(403,))
company_record = revocation_draft("revocation-company",ta)
assert len(call(revocation_path(company_record),revocation_token)) == 1
tenant_action("revoke_member",p_tenant_id=ta,p_member_user_id=revocation_actor["id"])
assert quick_scope() == {"allowed":False,"tenant_id":None}
assert rpc("convay_reject_meeting",revocation_token,{"p_record_id":pending_legacy,"p_rejection_reason":"Forbidden legacy approval"},expected=(403,)).get("code")=="42501"
assert sql(f"SELECT payload->>'approval_status' FROM public.convay_entity_records WHERE record_id='{pending_legacy}';",tuples=True)=="Pending Approval"
assert call(revocation_path(company_record),revocation_token) == []
assert call(revocation_path(legacy_record),revocation_token) == []
revocation_draft("revocation-legacy-denied",None,expected=(403,))
revocation_draft("revocation-company-denied",ta,expected=(403,))
assert sql(f"SELECT count(*) FROM public.convay_entity_records WHERE record_id IN ('{legacy_record}','{company_record}');",tuples=True) == "2"
tenant_action("add_member",p_tenant_id=ta,p_member_user_id=revocation_actor["id"],p_member_role="member")
assert len(call(revocation_path(company_record),revocation_token)) == 1
assert call(revocation_path(legacy_record),revocation_token) == []
assert quick_scope() == {"allowed":True,"tenant_id":ta}
print("TEN_03_TEN_08_REAL_AUTH_REVOCATION_LEGACY_FALLBACK_DENIED_PASS",flush=True)
print("QM01_REAL_AUTH_SERVICE_SCOPE_AND_LEGACY_LIFECYCLE_DENIAL_PASS",flush=True)
