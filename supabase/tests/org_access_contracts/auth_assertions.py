# SQL role and organization contracts, using only the disposable replay instance.
assert sql("SELECT has_function_privilege('authenticated','public.convay_save_role(uuid,text,text,text,text,text[])','EXECUTE');",tuples=True)=="f"
assert sql("SELECT has_function_privilege('authenticated','public.convay_assign_roles(uuid,uuid[])','EXECUTE');",tuples=True)=="f"
assert sql("SELECT has_function_privilege('service_role','public.convay_save_role(uuid,text,text,text,text,text[])','EXECUTE');",tuples=True)=="t"
role_id=sql(f"SELECT public.convay_save_role(NULL,'Fixture {rid()}','Test','Custom','Active',ARRAY['mtg_view']);",tuples=True)
role_id=str(__import__("uuid").UUID(role_id))
sql(f"SELECT public.convay_assign_roles('{legacy['id']}',ARRAY['{role_id}'::uuid]);")
sql(f"""
DO $$ BEGIN
 PERFORM set_config('request.jwt.claim.sub','{legacy['id']}',true);
 IF NOT convay_private.has_permission('mtg_view') THEN RAISE EXCEPTION 'Role grant not effective'; END IF;
END $$;
""")
sql(f"SELECT public.convay_save_role('{role_id}','Fixture {rid()}','Test','Custom','Inactive',ARRAY['mtg_view']);")
sql(f"""
DO $$ BEGIN
 PERFORM set_config('request.jwt.claim.sub','{legacy['id']}',true);
 IF convay_private.has_permission('mtg_view') THEN RAISE EXCEPTION 'Inactive role retained permission'; END IF;
 BEGIN
  PERFORM public.convay_assign_roles('{root['id']}',ARRAY['{role_id}'::uuid]);
  RAISE EXCEPTION 'Protected root assignment accepted';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM='Protected root assignment accepted' THEN RAISE; END IF;
 END;
 BEGIN
  PERFORM public.convay_save_role((SELECT id FROM public.convay_roles WHERE is_system_role),
    'Changed','Test','Custom','Inactive',ARRAY[]::text[]);
  RAISE EXCEPTION 'Protected root role changed';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM='Protected root role changed' THEN RAISE; END IF;
 END;
END $$;
""")
sql(f"SELECT public.convay_save_role('{role_id}','Fixture {rid()}','Test','Custom','Active',ARRAY['mtg_view']);")
org="org-"+rid()
ha="head-a-"+rid()
hb="head-b-"+rid()
div="division-"+rid()
dep="department-"+rid()
sql(f"""
BEGIN;
SET LOCAL session_replication_role=replica;
INSERT INTO public.convay_entity_records(entity_key,record_id,payload,created_by) VALUES
 ('bms.orgunits','{org}',jsonb_build_object('id','{org}','unit_name','Organization','unit_type','Organization','status','Active'),'{root['id']}'),
 ('bms.orgunits','{ha}',jsonb_build_object('id','{ha}','unit_name','Head A','unit_type','Head Office','status','Active','parent_unit_id','{org}'),'{root['id']}'),
 ('bms.orgunits','{hb}',jsonb_build_object('id','{hb}','unit_name','Head B','unit_type','Head Office','status','Active','parent_unit_id','{org}'),'{root['id']}'),
 ('bms.orgunits','{div}',jsonb_build_object('id','{div}','unit_name','Division','unit_type','Division','status','Active','parent_unit_id','{ha}'),'{root['id']}'),
 ('bms.orgunits','{dep}',jsonb_build_object('id','{dep}','unit_name','Department','unit_type','Department','status','Active','parent_unit_id','{div}'),'{root['id']}');
COMMIT;
""")
def move(unit,old,new,request,token=rt,expected=(200,)):
    return rpc("convay_move_org_unit",token,{"p_unit_id":unit,"p_expected_parent_id":old,
       "p_new_parent_id":new,"p_effective_date":"2020-01-01","p_reason":"Approved move","p_request_id":request},expected)
request=rid()
assert move(div,ha,hb,request)["new_parent_id"]==hb
assert move(div,ha,hb,request)["new_parent_id"]==hb
assert move(div,ha,hb,rid(),expected=(400,409,500))["code"]=="40001"
assert move(div,hb,ha,rid(),token=at,expected=(403,))["code"]=="42501"
assert sql(f"SELECT payload->'path_ids' ? '{hb}' FROM public.convay_entity_records WHERE entity_key='bms.orgunits' AND record_id='{dep}';",tuples=True)=="t"
def assign(unit,old,operation,request,expected=(200,)):
    return rpc("convay_assign_org_member",rt,{"p_member_id":legacy["id"],"p_expected_unit_id":old,
      "p_new_unit_id":unit,"p_operation":operation,"p_request_id":request,"p_reason":"Approved assignment",
      "p_effective_date":"2020-01-01"},expected)
request=rid()
assert assign(div,None,"assign",request)["new_unit_id"]==div
assert assign(div,None,"assign",request)["new_unit_id"]==div
assert assign(dep,div,"transfer",rid())["new_unit_id"]==dep
assert assign(div,None,"assign",rid(),expected=(400,409,500))["code"]=="40001"
def head(action,request,record=None,token=rt,expected=(200,)):
    return rpc("convay_manage_unit_head",token,{"p_action":action,"p_unit_id":dep,"p_request_id":request,
      "p_user_id":legacy["id"] if action=="assign" else None,
      "p_assignment_type":"Permanent Head" if action=="assign" else None,
      "p_start_date":"2020-01-01" if action=="assign" else None,
      "p_reason":"Approved leadership","p_record_id":record},expected)
request=rid()
lead=head("assign",request)
assert lead["head_user_id"]==legacy["id"]
assert head("assign",request)["record_id"]==lead["record_id"]
assert head("assign",rid(),token=at,expected=(403,))["code"]=="42501"
assert head("end",rid(),lead["record_id"])["status"]=="ended"
history=rpc("convay_org_unit_history",rt,{"p_unit_id":dep,"p_limit":100})
assert len(history)>0
assert rpc("convay_org_unit_history",at,{"p_unit_id":dep,"p_limit":100},expected=(403,))["code"]=="42501"
print("ORG_ACCESS_SQL_REAL_AUTH_PASS: protected roles, grants, unit move, assignment, transfer, leadership, audit and denial",flush=True)

# Audit events remain append-only even for the trusted Edge service and for
# direct privileged SQL. The fixture is confined to the disposable database.
sql(f"""
BEGIN;
SET LOCAL ROLE service_role;
INSERT INTO public.user_admin_audit(actor_id,subject_id,action,details)
 VALUES ('{root["id"]}','{legacy["id"]}','audit_immutability_fixture','{{}}');
DO $$ BEGIN
 BEGIN
  UPDATE public.user_admin_audit SET action='changed'
   WHERE action='audit_immutability_fixture';
  RAISE EXCEPTION 'Service role changed an audit event';
 EXCEPTION WHEN insufficient_privilege THEN NULL;
 END;
 BEGIN
  DELETE FROM public.user_admin_audit WHERE action='audit_immutability_fixture';
  RAISE EXCEPTION 'Service role deleted an audit event';
 EXCEPTION WHEN insufficient_privilege THEN NULL;
 END;
END $$;
RESET ROLE;
DO $$ BEGIN
 BEGIN
  UPDATE public.user_admin_audit SET action='changed'
   WHERE action='audit_immutability_fixture';
  RAISE EXCEPTION 'Privileged SQL changed an audit event';
 EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
 END;
 BEGIN
  DELETE FROM public.user_admin_audit WHERE action='audit_immutability_fixture';
  RAISE EXCEPTION 'Privileged SQL deleted an audit event';
 EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
 END;
 BEGIN
  TRUNCATE public.user_admin_audit;
  RAISE EXCEPTION 'Privileged SQL truncated the audit trail';
 EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
 END;
END $$;
ROLLBACK;
""")
print("USER_ADMIN_AUDIT_IMMUTABILITY_PASS",flush=True)

# Validate the protected built-in mappings and permission propagation only
# against this disposable Auth database. The SQL fixture rolls back all writes.
sql(f"SET convay.fixture_user = '{legacy['id']}';\nSET convay.fixture_root = '{root['id']}';\n" +
    (ROOT / "supabase/tests/org_access_contracts/permission_catalog_assertions.sql").read_text())
print("PERMISSION_CATALOG_SQL_AUTH_PASS", flush=True)

# The local organization replay starts PostgreSQL/Auth but does not serve Edge
# functions. Verify the adapter validates and forwards both caller IDs and the
# row revision used for optimistic concurrency.
edge_source=(ROOT/"supabase/functions/convay-access/index.ts").read_text()
for action,next_marker in (
    ("role_save",'if(input.action==="role_delete"){'),
    ("role_delete",'if(input.action==="permission_create"||input.action==="permission_update"){'),
):
    start=edge_source.index(f'if(input.action==="{action}"){{')
    end=edge_source.index(next_marker,start)
    section=edge_source[start:end]
    assert "input.request_id!==undefined" in section, f"{action} does not validate caller request IDs"
    assert "const correlationId=input.request_id??crypto.randomUUID();" in section, f"{action} does not retain caller request IDs"
    assert "p_request_id:correlationId" in section, f"{action} does not forward request IDs to SQL"
for action,next_marker in (
    ("permission_update",'if(input.action==="permission_delete"){'),
    ("permission_delete",'if(input.action==="assign_roles"){'),
):
    start=edge_source.index('if(input.action==="permission_create"||input.action==="permission_update"){') if action=="permission_update" else edge_source.index(f'if(input.action==="{action}"){{')
    end=edge_source.index(next_marker,start)
    section=edge_source[start:end]
    assert "validRevision(input.expected_updated_at)" in section, f"{action} does not validate the expected revision"
    assert "p_expected_updated_at:input.expected_updated_at" in section, f"{action} does not forward the expected revision"
for action,next_marker in (
    ("role_save",'if(input.action==="role_delete"){'),
    ("role_delete",'if(input.action==="permission_create"||input.action==="permission_update"){'),
):
    start=edge_source.index(f'if(input.action==="{action}"){{')
    end=edge_source.index(next_marker,start)
    section=edge_source[start:end]
    assert "validRevision(input.expected_updated_at)" in section, f"{action} does not validate the expected revision"
    assert "p_expected_updated_at:input.expected_updated_at" in section, f"{action} does not forward the expected revision"
print("PAM_EDGE_RETRY_ID_AND_VERSION_PROPAGATION_SOURCE_PASS",flush=True)

# Separate psql processes commit each mutation before the retry, reproducing a
# response lost after commit rather than two calls inside one open transaction.
committed_request=rid()
committed_name="PAM committed retry "+rid()[:8]
create_sql=f"SELECT public.convay_access_role_save('{root['id']}',NULL,'{committed_name}','Retry fixture','Custom','Active',ARRAY['mtg_view'],'{committed_request}');"
committed_role=sql(create_sql,tuples=True)
replayed_role=sql(create_sql,tuples=True)
assert committed_role==replayed_role, "Committed role-create retry changed its result"
assert sql(f"SELECT count(*) FROM public.user_admin_audit WHERE details->>'request_id'='{committed_request}';",tuples=True)=="1"

committed_update_request=rid()
committed_role_revision=sql(f"SELECT updated_at::text FROM public.convay_roles WHERE id='{committed_role}'::uuid;",tuples=True)
update_sql=f"SELECT public.convay_access_role_save('{root['id']}','{committed_role}'::uuid,'{committed_name} updated','Retry fixture','Custom','Active',ARRAY['mtg_view'],'{committed_update_request}','{committed_role_revision}'::timestamptz);"
updated_role=sql(update_sql,tuples=True)
replayed_update_role=sql(update_sql,tuples=True)
assert updated_role==replayed_update_role==committed_role, "Committed role-update retry changed its result"
assert sql(f"SELECT count(*) FROM public.user_admin_audit WHERE details->>'request_id'='{committed_update_request}';",tuples=True)=="1"

committed_delete_request=rid()
committed_role_revision=sql(f"SELECT updated_at::text FROM public.convay_roles WHERE id='{committed_role}'::uuid;",tuples=True)
delete_sql=f"SELECT public.convay_access_role_delete('{root['id']}','{committed_role}'::uuid,'{committed_delete_request}','{committed_role_revision}'::timestamptz);"
sql(delete_sql)
sql(delete_sql)
assert sql(f"SELECT count(*) FROM public.user_admin_audit WHERE details->>'request_id'='{committed_delete_request}';",tuples=True)=="1"
assert sql(f"SELECT count(*) FROM public.convay_roles WHERE id='{committed_role}'::uuid;",tuples=True)=="0"
# A second editor submits the revision it first loaded after editor A has
# committed a change. Every stale edit/delete must fail without a second audit.
def expect_stale_mutation(statement, message):
    try:
        sql(statement)
    except RuntimeError as error:
        assert message in str(error), f"Expected stale revision rejection; got {error}"
        return
    raise AssertionError("Stale access mutation was accepted")

stale_permission="pam_stale_"+rid().replace("-","")
stale_permission_request=rid()
sql(f"SELECT public.convay_access_permission_mutate('{root['id']}','permission_create','{stale_permission}',"
    f"'Stale fixture','Fixture','meetings','Stale test','Active','mtg_view','{stale_permission_request}');")
stale_permission_revision=sql(f"SELECT updated_at::text FROM public.convay_permissions WHERE id='{stale_permission}';",tuples=True)
editor_a_request=rid()
sql(f"SELECT public.convay_access_permission_mutate('{root['id']}','permission_update','{stale_permission}',"
    f"'Editor A permission','Fixture','meetings','Stale test','Active','mtg_view','{editor_a_request}',"
    f"'{stale_permission_revision}'::timestamptz);")
stale_update_request=rid()
expect_stale_mutation(
    f"SELECT public.convay_access_permission_mutate('{root['id']}','permission_update','{stale_permission}',"
    f"'Stale editor permission','Fixture','meetings','Stale test','Active','mtg_view','{stale_update_request}',"
    f"'{stale_permission_revision}'::timestamptz);",
    "Permission changed since it was loaded")
stale_delete_request=rid()
expect_stale_mutation(
    f"SELECT public.convay_access_permission_mutate('{root['id']}','permission_delete','{stale_permission}',"
    f"NULL,NULL,NULL,NULL,NULL,NULL,'{stale_delete_request}','{stale_permission_revision}'::timestamptz);",
    "Permission changed since it was loaded")
assert sql(f"SELECT label FROM public.convay_permissions WHERE id='{stale_permission}';",tuples=True)=="Editor A permission"
assert sql(f"SELECT count(*) FROM public.user_admin_audit WHERE details->>'request_id' IN ('{stale_update_request}','{stale_delete_request}');",tuples=True)=="0"

stale_role_request=rid()
stale_role_name="PAM stale role "+rid()[:8]
stale_role=sql(f"SELECT public.convay_access_role_save('{root['id']}',NULL,'{stale_role_name}','Fixture','Custom','Active',ARRAY['mtg_view'],'{stale_role_request}');",tuples=True)
stale_role_revision=sql(f"SELECT updated_at::text FROM public.convay_roles WHERE id='{stale_role}'::uuid;",tuples=True)
editor_a_role_request=rid()
sql(f"SELECT public.convay_access_role_save('{root['id']}','{stale_role}'::uuid,'Editor A role','Fixture','Custom','Active',ARRAY['mtg_view'],'{editor_a_role_request}','{stale_role_revision}'::timestamptz);")
stale_role_update_request=rid()
expect_stale_mutation(
    f"SELECT public.convay_access_role_save('{root['id']}','{stale_role}'::uuid,'Stale editor role','Fixture','Custom','Active',ARRAY['mtg_view'],'{stale_role_update_request}','{stale_role_revision}'::timestamptz);",
    "Role changed since it was loaded")
stale_role_delete_request=rid()
expect_stale_mutation(
    f"SELECT public.convay_access_role_delete('{root['id']}','{stale_role}'::uuid,'{stale_role_delete_request}','{stale_role_revision}'::timestamptz);",
    "Role changed since it was loaded")
assert sql(f"SELECT name FROM public.convay_roles WHERE id='{stale_role}'::uuid;",tuples=True)=="Editor A role"
assert sql(f"SELECT count(*) FROM public.user_admin_audit WHERE details->>'request_id' IN ('{stale_role_update_request}','{stale_role_delete_request}');",tuples=True)=="0"
print("PAM_STALE_EDIT_AND_DELETE_SQL_PASS",flush=True)

print("PAM_COMMITTED_REPLAY_SQL_PASS",flush=True)
