# Executed by the composed disposable Auth/REST harness after SQL01–09.
sql((ROOT/"supabase/sql/convay_minutes_review_transaction.sql").read_text())
sql("NOTIFY pgrst,'reload schema';")
for attempt in range(30):
    if "/rpc/convay_commit_minutes_review" in call("/rest/v1/",rt).get("paths",{}): break
    if attempt==29: raise AssertionError("Minutes review RPC schema cache not ready")
    time.sleep(1)
mid="sql09-minutes-meeting-"+rid()
mn="sql09-minutes-"+rid()
fixture_insert([("bms.meetings",mid,{"id":mid,"meeting_id":mid,"meeting_title":"SQL09 closed fixture",
 "meeting_date":future_day,"approval_status":"Awaiting Minutes","secretary_user_id":root["id"],
 "chairperson_user_id":root["id"],"organizer_user_id":root["id"]})],"NULL")
draft={"id":mn,"minutes_id":mn,"meeting_id":mid,"meeting_title":"SQL09 closed fixture","meeting_date":future_day,
 "approval_status":"Draft","version":"1.0"}
assert rpc("convay_apply_entity_batch",rt,{"p_ops":[{"entity_key":"bms.minutes","action":"create","record_id":mn,"payload":draft}]})==1
def review(req,rev,decision="advance",comment="",token=rt,tenant=None,expected=(200,)):
    return rpc("convay_commit_minutes_review",token,{"p_tenant_id":tenant,"p_record_id":mid,"p_minutes_id":mn,
      "p_request_id":req,"p_expected_revision":rev,"p_decision":decision,"p_comment":comment},expected)
req=rid()
with ThreadPoolExecutor(max_workers=2) as pool:
    receipts=list(pool.map(lambda _: review(req,1),range(2)))
assert sorted(x["replayed"] for x in receipts)==[False,True]
assert receipts[0]["review_id"]==receipts[1]["review_id"]
assert receipts[0]["minutes_revision"]==2
assert review(req,1)["replayed"] is True
assert review(req,2,expected=(400,))["code"]=="22023"
assert review(req,1,comment="changed",expected=(400,))["code"]=="22023"
assert review(rid(),1,expected=(400,409,500))["code"]=="40001"
assert review(rid(),2,token=lt,expected=(401,403))["code"]=="42501"
assert review(rid(),2,tenant=file_tenant,expected=(401,403))["code"]=="42501"
assert sql("select count(*) from public.convay_entity_records where entity_key='bms.reviews' and payload->>'minutes_id'='"+mn+"';",tuples=True)=="1"
assert sql("select payload->>'reviewer_user_id' from public.convay_entity_records where record_id='"+receipts[0]["review_id"]+"';",tuples=True)==root["id"]
# Force a review insert collision after the minutes update; entire transaction must roll back.
collision=rid()
cid="REV-"+root["id"]+"-"+collision
fixture_insert([("bms.reviews",cid,{"id":cid,"review_id":cid})],"NULL")
assert review(collision,2,expected=(409,))["code"]=="23505"
assert sql("select revision::text||':'||(payload->>'approval_status') from public.convay_entity_records where record_id='"+mn+"';",tuples=True)=="2:Under Secretary Review"
assert sql("select count(*) from convay_private.minutes_review_commands where request_id='"+collision+"';",tuples=True)=="0"
returned=review(rid(),2,"revision","Correct the attendance evidence")
assert returned["approval_status"]=="Revision Requested"
assert review(rid(),3)["version"]=="1.1"
assert review(rid(),4)["approval_status"]=="Under Chairperson Review"
assert review(rid(),5)["approval_status"]=="Member Review"
assert review(rid(),6)["approval_status"]=="Approved"
assert review(rid(),7)["approval_status"]=="Signed"
assert review(rid(),8,expected=(400,))["code"]=="23514"
print("SQL09_MINUTES_REVIEW_ATOMIC_REPLAY_CONFLICT_ROLLBACK_LIFECYCLE_PASS",flush=True)

# Independent real Auth identities, same explicit permission role, different
# assigned meeting positions. Root success is not role acceptance.
secretary=principal("sql09-secretary")
chair=principal("sql09-chair")
review_role=rid()
sql(f"""
INSERT INTO public.user_profiles(user_id,username,display_name,account_role,account_status,email)
VALUES ('{secretary["id"]}','fixture-sql09-secretary','Fixture Secretary','user','active','{secretary["email"]}'),
       ('{chair["id"]}','fixture-sql09-chair','Fixture Chairperson','user','active','{chair["email"]}');
INSERT INTO public.convay_roles(id,name) VALUES ('{review_role}','SQL09 fixture reviewer');
INSERT INTO public.convay_role_permissions(role_id,permission_id)
SELECT '{review_role}',id FROM public.convay_permissions
WHERE id IN ('mtg_view','mtg_update','arc_view','min_create','min_approve','rep_meeting');
INSERT INTO public.convay_user_roles(user_id,role_id,assigned_by)
VALUES ('{secretary["id"]}','{review_role}','{root["id"]}'),('{chair["id"]}','{review_role}','{root["id"]}');
""")
st=login(secretary); ct=login(chair)
rm="sql09-role-"+rid(); rn=rm+"-minutes"
fixture_insert([("bms.meetings",rm,{"id":rm,"meeting_id":rm,"meeting_title":"SQL09 role acceptance",
 "meeting_date":future_day,"approval_status":"Awaiting Minutes","organizer_user_id":root["id"],
 "secretary_user_id":secretary["id"],"chairperson_user_id":chair["id"]})],"NULL")
rd={"id":rn,"minutes_id":rn,"meeting_id":rm,"meeting_title":"SQL09 role acceptance","meeting_date":future_day,
 "approval_status":"Draft","version":"1.0"}
assert rpc("convay_apply_entity_batch",st,{"p_ops":[{"entity_key":"bms.minutes","action":"create","record_id":rn,"payload":rd}]})==1
def role_review(token,rev,expected=(200,)):
    return rpc("convay_commit_minutes_review",token,{"p_tenant_id":None,"p_record_id":rm,"p_minutes_id":rn,
      "p_request_id":rid(),"p_expected_revision":rev,"p_decision":"advance","p_comment":""},expected)
assert role_review(ct,1,(401,403))["code"]=="42501"
assert role_review(st,1)["approval_status"]=="Under Secretary Review"
assert role_review(ct,2,(401,403))["code"]=="42501"
assert role_review(st,2)["approval_status"]=="Under Chairperson Review"
assert role_review(st,3,(401,403))["code"]=="42501"
assert role_review(ct,3)["approval_status"]=="Member Review"
sql(f"delete from public.convay_user_roles where user_id='{chair['id']}' and role_id='{review_role}';")
assert role_review(ct,4,(401,403))["code"]=="42501"
assert sql("select revision::text||':'||(payload->>'approval_status') from public.convay_entity_records where record_id='"+rn+"';",tuples=True)=="4:Member Review"
print("SQL09_SEPARATE_AUTH_SECRETARY_CHAIR_PERMISSION_REVOCATION_PASS",flush=True)
