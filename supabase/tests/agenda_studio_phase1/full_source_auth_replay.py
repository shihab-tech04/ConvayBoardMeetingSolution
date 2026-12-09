"""Replay authoritative source migrations, install candidate in disposable Auth/REST,
exercise actual access controls, and prove transaction rollback. Never run against hosted.
The local test-only RPC is not a production API, migration, grant or capability.
"""
from pathlib import Path
import sys
import re
import json

candidate = Path(__file__).resolve().parents[3]
base_root = Path(sys.argv[2]).resolve()
bootstrap = base_root / "supabase/tests/v3_template_definition_validation/auth_replay.py"
source = bootstrap.read_text()
marker = "definition_validation_sql=(ROOT/"
assert source.count(marker) == 1
ns = {"__file__": str(bootstrap), "__name__": "__main__"}
exec(compile(source[:source.index(marker)], str(bootstrap), "exec"), ns)
sql = ns["sql"]
principal = ns["principal"]
login = ns["login"]
rpc = ns["rpc"]
call = ns["call"]
rid = ns["rid"]
root = ns["root"]
anon = ns["anon"]

# Reuse exactly the tested unit-suite order, but no synthetic schema or trigger.
unit = candidate / "supabase/tests/agenda_studio_phase1/core_unit.psql"
paths = re.findall(r"(?m)^\\ir (\.\./\.\./sql/agenda_studio_phase1_[a-z_]+\.sql)$", unit.read_text())
assert len(paths) == 16 and len(set(paths)) == len(paths)
install = "\n".join((unit.parent / path).read_text() for path in paths)
assert sql("select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='convay_private' and p.proname like 'studio_%';",tuples=True) == "0"
assert sql("select to_regprocedure('public.convay_agenda_studio(text,jsonb)') is null;",tuples=True) == "t"

# Definition/ACL/trigger/policy inventory for all pre-existing application objects.
inventory = """
select jsonb_build_array('function',n.nspname,p.proname,pg_get_function_identity_arguments(p.oid),
 md5(pg_get_functiondef(p.oid)),p.proacl::text)::text
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname in ('public','convay_private') and p.prokind='f'
union all select jsonb_build_array('relation',n.nspname,c.relname,c.relkind,c.relrowsecurity,c.relacl::text)::text
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname in ('public','convay_private') and c.relkind in ('r','p','v','m','i')
union all select jsonb_build_array('constraint',n.nspname,c.relname,k.conname,pg_get_constraintdef(k.oid))::text
from pg_constraint k join pg_class c on c.oid=k.conrelid join pg_namespace n on n.oid=c.relnamespace
where n.nspname in ('public','convay_private')
union all select jsonb_build_array('trigger',n.nspname,c.relname,t.tgname,pg_get_triggerdef(t.oid),t.tgenabled)::text
from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
where n.nspname in ('public','convay_private') and not t.tgisinternal
union all select jsonb_build_array('policy',schemaname,tablename,policyname,permissive,roles,cmd,qual,with_check)::text
from pg_policies where schemaname in ('public','convay_private') order by 1;
"""
before = sql(inventory, tuples=True)
sql("BEGIN;\n" + install + "\nROLLBACK;")
assert sql(inventory, tuples=True) == before, "Install transaction did not restore original catalog"
print("STUDIO_FULL_SCHEMA_INSTALL_ROLLBACK_PASS", flush=True)
sql("BEGIN;\n" + install + "\nCOMMIT;")
after = sql(inventory, tuples=True)
assert set(before.splitlines()).issubset(set(after.splitlines())), "Existing application object changed by candidate installation"
assert sql("select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='convay_private' and p.proname like 'studio_%' and (has_function_privilege('anon',p.oid,'EXECUTE') or (p.proname<>'studio_authenticated_entry' and has_function_privilege('authenticated',p.oid,'EXECUTE')));",tuples=True)=="0"
assert sql("select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='convay_private' and c.relkind='r' and c.relname like 'studio_%' and (not c.relrowsecurity or has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE') or has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE'));",tuples=True)=="0"
print("STUDIO_EXISTING_DEFINITIONS_AND_PRIVATE_ACL_PASS", flush=True)

# Only disposable local fixtures. No production tenant activation and no disabled trigger.
maker, checker, outsider = [principal("studio-"+x) for x in ("maker","checker","outsider")]
tenant, foreign = rid(), rid()
maker_role, checker_role = rid(), rid()
users = [maker, checker, outsider]
for u in users:
    sql(f"""insert into public.user_profiles(user_id,username,display_name,account_role,account_status,email)
values ('{u['id']}','studio-{u['id']}','Studio fixture','user','active','{u['email']}')
on conflict (user_id) do update set account_status='active';""")
sql(f"""
INSERT INTO convay_private.tenants(id,display_name,lifecycle_state) VALUES
('{tenant}','Studio local company A','active'),('{foreign}','Studio local company B','active');
INSERT INTO convay_private.tenant_memberships(tenant_id,user_id,membership_role,membership_state)
VALUES ('{tenant}','{maker['id']}','member','active'),('{tenant}','{checker['id']}','member','active'),
('{foreign}','{outsider['id']}','member','active');
INSERT INTO public.convay_roles(id,name,description,level,status,is_system_role) VALUES
('{maker_role}','Studio fixture maker','Local fixture only','Custom','Active',false),
('{checker_role}','Studio fixture checker','Local fixture only','Custom','Active',false);
INSERT INTO public.convay_role_permissions(role_id,permission_id)
VALUES ('{maker_role}','agd_view'),('{maker_role}','agd_submit'),('{checker_role}','agd_view'),('{checker_role}','agd_approve');
INSERT INTO public.convay_user_roles(user_id,role_id) VALUES
('{maker['id']}','{maker_role}'),('{checker['id']}','{checker_role}'),('{outsider['id']}','{maker_role}');
""")

# Narrow test-only transport for real Auth/REST invocation of the still-private candidate.
# The private dispatcher checks current membership and maker permissions itself.
sql("""
CREATE FUNCTION public.convay_studio_phase1_local_test(p_tenant uuid,p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 SELECT convay_private.studio_dispatch_phase1(p_tenant,p_operation,p_request)
$$;
REVOKE ALL ON FUNCTION public.convay_studio_phase1_local_test(uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_studio_phase1_local_test(uuid,text,jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
""")
ns["time"].sleep(2)
mt, ct, ot, rt = [login(u) for u in [maker,checker,outsider,root]]
def envelope(args):
    return {"request_id":rid(),"root_id":None,"version_no":None,"expected_revision":None,"args":args}
def invoke(token,t,op,request,expected=(200,)):
    return rpc("convay_studio_phase1_local_test",token,{"p_tenant":t,"p_operation":op,"p_request":request},expected)

req=envelope({})
assert invoke(mt,tenant,"capabilities",req)["data"]["enabled"] is False
assert invoke(mt,tenant,"capabilities",req)["data"]["operations"] == []
# Real PostgREST candidate endpoint is installed only in the disposable schema.
# It exposes a disabled registry until explicit release certification, not writes.
def public_studio(token,op,request,expected=(200,)):
    return rpc("convay_agenda_studio",token,{"p_operation":op,"p_request":request},expected)
cap=public_studio(mt,"capabilities",req)["data"]
assert cap["contract_revision"]=="v2.0" and cap["enabled"] is False and cap["operations"]==[]
assert cap["private_upload_staging"] is False and cap["trusted_storage_origins"]==[]
for token in (ct,rt,anon):
    public_studio(token,"capabilities",req,(401,403))
public_studio(mt,"capabilities",{**req,"tenant_id":foreign},(401,403))
assert public_studio(mt,"setup_create",envelope({"title":"Disabled","to_user_ids":[checker["id"]],"cc_user_ids":[]}),(409,))["code"]=="23503"
assert sql("select phase1_enabled from convay_private.studio_runtime_contract;",tuples=True)=="f"
assert sql("select has_function_privilege('authenticated','public.convay_agenda_studio(text,jsonb)','EXECUTE') and not has_function_privilege('anon','public.convay_agenda_studio(text,jsonb)','EXECUTE') and not has_function_privilege('service_role','public.convay_agenda_studio(text,jsonb)','EXECUTE');",tuples=True)=="t"
print("STUDIO_REAL_PUBLIC_A09_DISABLED_AND_AUTHORIZED_SCOPE_PASS",flush=True)
for token, scope in [(ct,tenant),(ot,tenant),(mt,foreign),(rt,tenant),(anon,tenant)]:
    invoke(token,scope,"capabilities",req,(401,403))
search=envelope({"query":"","confidentiality":"Internal","kind":"to"})
res=invoke(mt,tenant,"recipients_search",search)["data"]
assert [r["user_id"] for r in res["recipients"]] == [checker["id"]]
assert res["provisional"] is True
print("STUDIO_REAL_AUTH_TENANT_ROLE_DIRECTORY_PASS", flush=True)

# Actual source guard deliberately prevents tenant-owned registry creation.
# Prove fail-closed receipt/replay, zero partial writes and zero premature activation.
create=envelope({"title":"Local studio guard test","to_user_ids":[checker["id"]],"cc_user_ids":[]})
n_before=sql("select count(*) from public.convay_entity_records where entity_key='bms.agenda';",tuples=True)
out=invoke(mt,tenant,"setup_create",create)
assert out["ok"] is False and out["code"]=="FORBIDDEN" and out["outcome"]=="definitive_noncommit", out
assert out["root_id"] is None and out["version_no"] is None
assert invoke(mt,tenant,"setup_create",create)==out
lookup={"request_id":create["request_id"],"args":{"lookup_request_id":create["request_id"],"expected_operation":"setup_create"}}
assert invoke(mt,tenant,"result",lookup)=={**out,"status":"rejected","draft_status":out["status"]}
assert public_studio(mt,"result",lookup)=={**out,"status":"rejected","draft_status":out["status"]}
assert sql("select count(*) from public.convay_entity_records where entity_key='bms.agenda';",tuples=True)==n_before
for table in ["studio_versions","studio_events","studio_uploads","studio_attachment_link","studio_transfer_tickets","studio_registry_write_authority"]:
    assert sql("select count(*) from convay_private."+table+";",tuples=True)=="0"
assert sql("select count(*) from convay_private.studio_requests;",tuples=True)=="1"
# Neither pre-root result lookup nor capability should leak after membership revocation.
sql(f"update convay_private.tenant_memberships set membership_state='revoked',revoked_at=now(),revision=revision+1 where tenant_id='{tenant}' and user_id='{maker['id']}';")
invoke(mt,tenant,"result",lookup,(401,403))
invoke(mt,tenant,"capabilities",req,(401,403))
public_studio(mt,"capabilities",req,(401,403))
public_studio(mt,"result",lookup,(401,403))
print("STUDIO_ACTUAL_TENANT_GUARD_AND_RECEIPT_REVOCATION_PASS",flush=True)

# Existing legacy API must remain usable by its authorized original actor.
body="studio-local-legacy-"+rid()
assert rpc("convay_apply_entity_batch",rt,{"p_ops":[{"entity_key":"bms.govbodies","action":"create","record_id":body,"payload":{"id":body,"body_id":body,"body_name":"Legacy isolated board","status":"Active"}}]})==1
assert len(call("/rest/v1/convay_entity_records?entity_key=eq.bms.govbodies&record_id=eq."+body,rt))==1
# Direct generic marker forgery must not be able to create a Studio draft in
# the legacy namespace. The existing tenant trigger is still present and
# no synthetic tenant ownership is activated by this test.
forged="studio-forged-"+rid()
forged_payload={"id":forged,"agenda_id":forged,"agenda_title":"Forbidden fixture","agenda_reference":forged,"agenda_level":1,"display_order":1,"approval_status":"Draft","studio_root_id":forged,"studio_version_no":1}
error=rpc("convay_apply_entity_batch",rt,{"p_ops":[{"entity_key":"bms.agenda","action":"create","record_id":forged,"payload":forged_payload}]},(400,403,409))
assert isinstance(error,dict) and error.get("code"), "Generic registry did not deny marker forgery"
assert sql("select count(*) from public.convay_entity_records where record_id='"+forged+"';",tuples=True)=="0"
assert sql("select count(*) from convay_private.studio_registry_write_authority;",tuples=True)=="0"
print("STUDIO_REAL_GENERIC_MARKER_FORGERY_DENIED_PASS",flush=True)
assert sql("select to_regprocedure('public.convay_agenda_studio(text,jsonb)') is not null and not (select phase1_enabled from convay_private.studio_runtime_contract);",tuples=True)=="t"
sql("DROP FUNCTION public.convay_studio_phase1_local_test(uuid,text,jsonb); NOTIFY pgrst,'reload schema';")
print("STUDIO_LEGACY_REGISTRY_AND_NO_PUBLIC_ACTIVATION_PASS",flush=True)
