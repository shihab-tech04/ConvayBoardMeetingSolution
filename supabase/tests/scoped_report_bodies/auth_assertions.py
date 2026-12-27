"""Synthetic fixture setup is confined to the guarded disposable Auth replay."""
body1, body2, meeting1, meeting2 = ("body-"+rid(), "body-"+rid(), "meeting-"+rid(), "meeting-"+rid())
tenant_action("add_member",p_tenant_id=ta,p_member_user_id=b["id"],p_member_role="tenant_admin")
sql(f"""
INSERT INTO public.convay_role_permissions(role_id,permission_id)
VALUES ('{role}','rep_meeting'),('{role}','rep_attendance'),('{role}','rep_governance'),
 ('{role}','rep_decisions'),('{role}','rep_export'),('{role}','rep_print');
BEGIN;
SET LOCAL session_replication_role=replica;
INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload) VALUES
 ('bms.govbodies','{body1}','{ta}',jsonb_build_object('body_id','{body1}','body_name','Board One','status','Active')),
 ('bms.govbodies','{body2}','{ta}',jsonb_build_object('body_id','{body2}','body_name','Board Two','status','Active')),
 ('bms.governance_memberships','membership-{body1}','{ta}',jsonb_build_object(
   'gov_body_id','{body1}','user_id','{a['id']}','status','active','start_date','2020-01-01')),
 ('bms.governance_memberships','membership-{body2}','{ta}',jsonb_build_object(
   'gov_body_id','{body2}','user_id','{b['id']}','status','active','start_date','2020-01-01')),
 ('bms.meetings','{meeting1}','{ta}',jsonb_build_object('id','{meeting1}','meeting_id','{meeting1}',
   'meeting_title','Scoped One','committee','{body1}','approval_status','Completed')),
 ('bms.meetings','{meeting2}','{ta}',jsonb_build_object('id','{meeting2}','meeting_id','{meeting2}',
   'meeting_title','Scoped Two','committee','{body2}','approval_status','Completed'));
COMMIT;
""")
args={"p_report":"meeting_performance","p_tenant_id":ta}
one=rpc("convay_report_query",at,args)
two=rpc("convay_report_query",bt,args)
assert one["total"]==1 and one["rows"][0]["meeting_id"]==meeting1, f"actor A body scope mismatch: {one}"
assert two["total"]==1 and two["rows"][0]["meeting_id"]==meeting2, f"actor B body scope mismatch: {two}"
assert meeting2 not in json.dumps(one) and meeting1 not in json.dumps(two)
assert rpc("convay_report_query",at,{**args,"p_purpose":"export"})["total"]==1
assert rpc("convay_report_query",bt,{**args,"p_body":body1})["total"]==0
rpc("convay_report_query",lt,args,expected=(401,403))
rpc("convay_report_query",anon,args,expected=(401,403,404))
sql(f"""BEGIN; SET LOCAL session_replication_role=replica;
UPDATE public.convay_entity_records SET payload=payload||'{{"status":"inactive"}}'
WHERE entity_key='bms.governance_memberships' AND record_id='membership-{body2}'; COMMIT;""")
assert rpc("convay_report_query",bt,args)["total"]==0
print("SCOPED_REPORT_BODIES_REAL_AUTH_PASS: same-tenant body isolation, export, filter and revocation",flush=True)
