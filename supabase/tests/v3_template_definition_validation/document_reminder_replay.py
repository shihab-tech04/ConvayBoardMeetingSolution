"""Additional real multi-recipient frozen-pack acceptance.
Run only inside the existing disposable Auth/REST integration suite.
No hosted SQL, provider calls, tenant gate changes, or production fixture writes.
"""
# Independent meeting with two participants and two frozen required packs.
# Restore the isolated test member's prior role after the revocation proof,
# and give that role only the existing material-read permissions.
sql(f"""
INSERT INTO public.convay_role_permissions(role_id,permission_id)
SELECT '{roster_role}',id FROM public.convay_permissions
WHERE id IN ('pack_view','doc_view','doc_download') ON CONFLICT DO NOTHING;
INSERT INTO public.convay_user_roles(user_id,role_id,assigned_by)
VALUES ('{extra_id}','{roster_role}','{root["id"]}');
""")
# An explicit restored document grant, not an inferred name or new policy.
grant_record="sql10-doc-access-"+rid()
fixture_insert([("bms.doc.access_grants",grant_record,{
 "id":grant_record,"document_id":doc_id,"subject_type":"user","subject_id":extra_id,
 "permission":"view"})],"'"+file_tenant+"'")
roster_token=login(roster_actor)
doc_multi_mid="sql09-multi-pack-"+rid()
doc_multi_rows=[]
for entity,record,payload in scoped_rows:
    fresh=record.replace(scoped_mid,doc_multi_mid)
    value=json.loads(json.dumps(payload).replace(scoped_mid,doc_multi_mid))
    doc_multi_rows.append((entity,fresh,value))
fixture_insert(doc_multi_rows,"'"+file_tenant+"'")
assert rpc("convay_schedule_meeting",rt,{"p_record_id":doc_multi_mid})["approval_status"]=="Scheduled"
doc_multi_roster=rpc("convay_read_premeeting_roster",rt,{"p_tenant_id":file_tenant,"p_record_id":doc_multi_mid})
doc_multi_revision=doc_multi_roster["revision"]
doc_multi_users=sorted([root["id"],extra_id])
assert sorted(p["user_id"] for p in doc_multi_roster["participants"])==doc_multi_users
def doc_multi_pre(action,payload=None,request=None,token=rt,expected=(200,)):
    return rpc("convay_premeeting_manage",token,{"p_action":action,"p_tenant_id":file_tenant,
        "p_record_id":doc_multi_mid,"p_request_id":request,"p_payload":payload or {}},expected)
inv=doc_multi_pre("queue",{"meeting_revision":doc_multi_revision,"user_ids":doc_multi_users},rid())
assert sorted(x["user_id"] for x in inv["items"])==doc_multi_users
pending={x["id"]:x["user_id"] for x in inv["items"]}
sql("insert into convay_private.meeting_invitation_adapters(provider_key,enabled) values ('isolated-adapter',true);")
try:
    for _ in range(2):
        claim=worker("claim",{})
        assert claim["state"]=="dispatching" and claim["id"] in pending
        uid=pending.pop(claim["id"])
        assert claim["recipient_email"]==(root["email"] if uid==root["id"] else roster_actor["email"])
        assert worker("settle",{"id":claim["id"],"lease_id":claim["lease_id"],"state":"sent",
            "provider_message_id":"isolated-doc-multi-"+rid()})["state"]=="sent"
    assert not pending
finally:
    sql("delete from convay_private.meeting_invitation_adapters where provider_key='isolated-adapter';")
for token in (rt,roster_token):
    assert doc_multi_pre("respond",{"meeting_revision":doc_multi_revision,"rsvp_revision":1,
        "response":"Accepted"},rid(),token)["response"]=="Accepted"
doc_multi_quorum="sql09-multi-quorum-"+rid()
fixture_insert([("bms.quorumrules",doc_multi_quorum,{"id":doc_multi_quorum,"rule_id":doc_multi_quorum,
    "meeting_id":doc_multi_mid,"status":"Active","rule_type":"fixed_number","minimum_members_count":1,
    "minimum_percentage":0,"required_roles":["Chairperson"]})],"'"+file_tenant+"'")
def doc_multi_confirm(write=False,revision=None,roster_hash=None):
    return rpc("convay_confirm_premeeting_roster",rt,{"p_tenant_id":file_tenant,"p_record_id":doc_multi_mid,
        "p_request_id":rid() if write else None,"p_expected_revision":revision,
        "p_expected_roster_hash":roster_hash,"p_write":write})
doc_multi_view=doc_multi_confirm()
assert doc_multi_view["quorum"]["state"]=="expected"
doc_multi_confirmation=doc_multi_confirm(True,doc_multi_revision,doc_multi_view["roster_hash"])
assert finalize("finalize",file_tenant,doc_multi_mid,doc_multi_revision,
    doc_multi_confirmation["confirmation_id"],rid())["state"]=="finalized"

def doc_multi_pack(pack,action,payload=None,request=None,token=rt,expected=(200,)):
    return rpc("convay_manage_meeting_pack",token,{"p_action":action,"p_tenant_id":file_tenant,
        "p_pack_id":pack,"p_request_id":request,"p_payload":payload or {}},expected)
doc_multi_packs=["sql09-multi-pack-a-"+rid(),"sql09-multi-pack-b-"+rid()]
for pack in doc_multi_packs:
    link=pack+"-link"
    fixture_insert([("bms.boardpacks",pack,{"id":pack,"pack_id":pack,"meeting_id":doc_multi_mid,
        "related_meeting":doc_multi_mid,"pack_title":"Isolated multi-recipient pack","approval_status":"Approved",
        "version":"V1","ack_required":True,"review_deadline":future_day}),
      ("bms.doc.pack_links",link,{"id":link,"link_id":link,"board_pack_id":pack,"document_id":doc_id,
        "linked_version_id":doc_version,"link_status":"active","sort_order":1})],"'"+file_tenant+"'")
    assert doc_multi_pack(pack,"freeze",{"expected_revision":1},rid())["frozenRevision"]==2
def doc_multi_ack(pack,token):
    manifest=doc_multi_pack(pack,"manifest",{},rid(),token)
    assert manifest["frozenRevision"]==2
    assert storage_http("object/authenticated/convay-documents/"+object_path,token)==file_bytes
    assert doc_multi_pack(pack,"receipt",{"manifest_id":manifest["manifestId"]},token=token)["authorizationOnly"] is True
    return doc_multi_pack(pack,"ack",{"manifest_id":manifest["manifestId"]},token=token)
doc_multi_scope={"target_scope":"Unacknowledged Documents","hours_before":24}
def doc_multi_reminder(action,payload,request=None,token=rt,tenant=file_tenant,expected=(200,)):
    return rpc("convay_manage_meeting_reminders",token,{"p_action":action,"p_tenant_id":tenant,
        "p_record_id":doc_multi_mid,"p_request_id":request,"p_payload":payload},expected)
initial_doc_preview=doc_multi_reminder("read",doc_multi_scope)
assert initial_doc_preview["user_ids"]==doc_multi_users and len(initial_doc_preview["freeze_ids"])==2
assert doc_multi_reminder("read",doc_multi_scope,token=roster_token,expected=(401,403))["code"]=="42501"
assert doc_multi_reminder("read",doc_multi_scope,tenant=second_id,expected=(401,403))["code"]=="42501"
for pack in doc_multi_packs:
    assert doc_multi_ack(pack,rt)["acknowledged"] is True
assert doc_multi_ack(doc_multi_packs[0],roster_token)["acknowledged"] is True
assert doc_multi_pack(doc_multi_packs[1],"read_ack",token=roster_token)["acknowledged"] is False
doc_multi_preview=doc_multi_reminder("read",doc_multi_scope)
assert doc_multi_preview["user_ids"]==[extra_id] and len(doc_multi_preview["freeze_ids"])==2
assert doc_multi_preview["scheduled_for"]==doc_due
wrong_request=rid()
assert doc_multi_reminder("queue",{**doc_multi_scope,"meeting_revision":doc_multi_revision,
    "scheduled_for":doc_due,"user_ids":doc_multi_users},wrong_request,expected=(400,409,500))["code"]=="40001"
assert sql("select count(*) from convay_private.meeting_premeeting_requests where request_id='"+wrong_request+"';",tuples=True)=="0"
# Send exact fixture identifiers to the unmocked frontend service lane.
fx["document_reminder"]={"record_id":doc_multi_mid,"tenant_id":file_tenant,
    "request_id":rid(),"user_id":extra_id,"scheduled_for":doc_due}
print("SQL09_MULTI_ACTOR_TWO_FROZEN_PACKS_ACK_SCOPE_AUTH_REST_PASS",flush=True)

# Run only in the dedicated disposable lifecycle lane after its migration.
if __import__("os").environ.get("CONVAY_FROZEN_PACK_AUTH_TEST") == "1":
    exec(compile((ROOT/"supabase/tests/frozen_pack_authority/auth_assertions.py").read_text(),
        "frozen_pack_authority/auth_assertions.py", "exec"), globals())

if __import__("os").environ.get("CONVAY_PACK_LIFECYCLE_AUTH_TEST") == "1":
    exec(compile((ROOT/"supabase/tests/board_pack_lifecycle/auth_assertions.py").read_text(),
        "board_pack_lifecycle/auth_assertions.py", "exec"), globals())
