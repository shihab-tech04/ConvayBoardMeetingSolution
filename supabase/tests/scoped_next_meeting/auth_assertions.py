"""Runs only within the guarded disposable local Auth replay."""
source = "scoped-next-source-" + rid()
# Synthetic completed source only. The transaction-local bypass is confined
# to the disposable test database, before exercising the real public RPC.
sql(f"""
BEGIN;
SET LOCAL session_replication_role=replica;
INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload,created_by,updated_by,revision)
VALUES ('bms.meetings','{source}','{ta}',
 jsonb_build_object('id','{source}','meeting_id','{source}','approval_status','Completed',
                    'private_note','not copied'),'{a["id"]}','{a["id"]}',7);
COMMIT;
""")
values = {"meeting_title":"Next board meeting","committee":"Board","meeting_type":"Regular",
          "meeting_date":"2027-01-20","start_time":"10:00","end_time":"12:00",
          "time_zone":"UTC","mode":"Physical"}
args = {"p_source_meeting_id":source,"p_expected_source_revision":7,
        "p_request_id":"scoped-next-"+rid(),"p_next_values":values}
# Use a fresh Auth identity with the same application permissions but no
# tenant membership. The shared participant replay legitimately assigns the
# legacy account to its fixture tenant before this test runs.
outsider=principal("scoped-next-outsider")
sql(f"""
INSERT INTO public.user_profiles(user_id,username,display_name,account_role,account_status,email)
VALUES ('{outsider["id"]}','scoped-next-outsider','Scoped next outsider','user','active','{outsider["email"]}');
INSERT INTO public.convay_user_roles(user_id,role_id,assigned_by)
VALUES ('{outsider["id"]}','{role}','{root["id"]}');
""")
outsider_token=login(outsider)
for label, token in (("foreign-tenant", bt), ("no-tenant-membership", outsider_token), ("anonymous", anon)):
    try:
        rpc("convay_create_next_meeting",token,args,expected=(401,403))
    except AssertionError as denial:
        if "unexpected HTTP 200" not in str(denial):
            raise
        observed=rpc("convay_create_next_meeting",token,args,expected=(200,))
        source_scope=sql(f"select coalesce(tenant_id::text,'<null>') from public.convay_entity_records where entity_key='bms.meetings' and record_id='{source}';",tuples=True)
        actor_id=outsider["id"] if label=="no-tenant-membership" else b["id"] if label=="foreign-tenant" else "00000000-0000-0000-0000-000000000000"
        actor_memberships=sql(f"select coalesce(string_agg(m.tenant_id::text||':'||m.membership_state,',' order by m.tenant_id::text),'<none>') from convay_private.tenant_memberships m where m.user_id='{actor_id}';",tuples=True)
        raise AssertionError(f"Unexpected authorization success for {label}: source_tenant={source_scope}; actor_memberships={actor_memberships}; response={observed}") from denial
created = rpc("convay_create_next_meeting",at,args)
assert created["outcome"]=="created" and created["source_meeting_id"]==source
new_id = created["new_meeting_id"]
path = "/rest/v1/convay_entity_records?entity_key=eq.bms.meetings&record_id=eq."+new_id
row = call(path,at)[0]
assert row["tenant_id"]==ta and row["payload"]["source_meeting_id"]==source
assert row["payload"]["approval_status"]=="Draft" and "private_note" not in row["payload"]
assert call(path,bt)==[] and call(path,lt)==[]
retry = rpc("convay_create_next_meeting",at,args)
assert retry["outcome"]=="already_created" and retry["new_meeting_id"]==new_id
conflict = rpc("convay_create_next_meeting",at,
    {**args,"p_next_values":{**values,"meeting_title":"Different"}},expected=(400,409))
assert conflict["code"]=="23505"
stale = rpc("convay_create_next_meeting",at,
    {**args,"p_request_id":"scoped-stale-"+rid(),"p_expected_source_revision":6},expected=(400,409,500))
assert stale["code"]=="40001"
assert sql(f"select revision from public.convay_entity_records where entity_key='bms.meetings' and record_id='{source}';",tuples=True)=="7"
assert sql("select count(*) from convay_private.scoped_meeting_insert_authority;",tuples=True)=="0"
print("SCOPED_NEXT_MEETING_REAL_AUTH_PASS: company draft, readback, replay, stale and foreign denial",flush=True)
