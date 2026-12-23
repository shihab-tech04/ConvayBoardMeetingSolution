"""Replay authoritative source migrations, install candidate in disposable Auth/REST,
exercise actual access controls, and prove transaction rollback. Never run against hosted.
The local test-only RPC is not a production API, migration, grant or capability.
"""
from pathlib import Path
import sys
import re
import json
import hashlib
import subprocess

candidate = Path(__file__).resolve().parents[3]
base_root = Path(sys.argv[2]).resolve()
bootstrap = base_root / "supabase/tests/v3_template_definition_validation/auth_replay.py"
source = bootstrap.read_text()
marker = "definition_validation_sql=(ROOT/"
assert source.count(marker) == 1
# Main already contains the versioned Studio migrations. Replay the unchanged
# pre-Studio baseline first, then verify and install these exact migrations in
# the transactional checks below. The same files are checked by SHA-256.
studio_migration_names = {
    "20261211125103_convay_agenda_studio_phase1_disabled_foundation.sql",
    "20261211125336_convay_agenda_studio_phase2_3_disabled_foundation.sql",
    "20261211125623_convay_agenda_studio_private_buckets.sql",
    "20261219151821_convay_agenda_draft_list_child_count.sql",
    "20261219153932_convay_agenda_c05_browser_activation.sql",
}
policy_migrations = list((candidate / "supabase/migrations").glob("*_convay_agenda_supporting_document_policy.sql"))
assert len(policy_migrations) == 1
studio_migration_names.add(policy_migrations[0].name)
gemini_migrations = list((candidate / "supabase/migrations").glob("*_convay_agenda_gemini_policy.sql"))
assert len(gemini_migrations) == 1
studio_migration_names.add(gemini_migrations[0].name)
governance_migrations = list((candidate / "supabase/migrations").glob("*_convay_agenda_governance_setup.sql"))
assert len(governance_migrations) == 1
studio_migration_names.add(governance_migrations[0].name)
setup_migrations = list((candidate / "supabase/migrations").glob("*_convay_agenda_setup_details.sql"))
assert len(setup_migrations) == 1
studio_migration_names.add(setup_migrations[0].name)
# The delivery scheduler depends on the Studio foundation. Phase 2 replays and
# verifies this exact migration after installing that foundation.
scheduler_migrations = list((candidate / "supabase/migrations").glob("*_convay_agenda_delivery_schedule.sql"))
assert len(scheduler_migrations) == 1
studio_migration_names.add(scheduler_migrations[0].name)
lite_migrations = list((candidate / "supabase/migrations").glob("*_convay_agenda_gemini_lite_policy.sql"))
assert len(lite_migrations) == 1
studio_migration_names.add(lite_migrations[0].name)
for pattern in ("*_convay_agenda_scoped_runtime.sql", "*_convay_agenda_owner_presenter.sql",
                "*_convay_agenda_ai_item_context.sql", "*_convay_agenda_hierarchy_owner_stamp.sql",
                "*_convay_agenda_draft_save_readiness.sql", "*_convay_agenda_classification_scoped_recipients.sql",
                "*_convay_agenda_render_print_v2.sql", "*_convay_agenda_render_staged_pin_v3.sql",
                "*_convay_agenda_scoped_register.sql", "*_convay_agenda_direct_template.sql",
                "*_convay_agenda_frozen_history.sql", "*_convay_agenda_ai_stream_check.sql",
                "*_convay_agenda_library_version_projection.sql", "*_convay_agenda_frozen_library_version_label.sql",
                "*_convay_agenda_render_current_v4.sql"):
    studio_migration_names.update(p.name for p in (candidate / "supabase/migrations").glob(pattern))
    studio_migration_names.update(p.name for p in (base_root / "supabase/migrations").glob(pattern))
# A PR may align the filename with the hosted migration version. Exclude the
# base checkout's prior name as well, since that is the source being replayed.
studio_migration_names.update(p.name for p in (base_root / "supabase/migrations").glob("*_convay_agenda_gemini_lite_policy.sql"))
migration_selector = 'migrations = sorted((ROOT / "supabase/migrations").glob("*.sql"))'
assert source.count(migration_selector) == 1, "Bootstrap migration selection changed"
source = source.replace(
    migration_selector,
    'migrations = [file for file in sorted((ROOT / "supabase/migrations").glob("*.sql")) if file.name not in studio_migration_names]',
)
ns = {"__file__": str(bootstrap), "__name__": "__main__", "studio_migration_names": studio_migration_names}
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

# Exercise the complete release SQL against the unmodified baseline as one unit.
# Activation remains off and no production identities are part of this SQL.
activation = (candidate / "supabase/sql/agenda_studio_phase1_tenant_activation.sql").read_text()
release_sql = install + "\n" + activation + "\nNOTIFY pgrst, 'reload schema';\n"
sql("BEGIN;\n" + release_sql + "\nROLLBACK;")
assert sql(inventory, tuples=True) == before, "Complete release SQL did not roll back"
print("STUDIO_PHASE1_RELEASE_SQL_ROLLBACK_PASS", flush=True)

# Replay the exact versioned disabled production migrations before local tenant
# fixtures exist. Do not replace the original per-contract tests below.
production_migrations = [
 ("20261211125103_convay_agenda_studio_phase1_disabled_foundation.sql","7f54d978ebd64ccecaa89d8591d1cda21d6451c802df9f46c597ae2346a17b1c"),
 ("20261211125336_convay_agenda_studio_phase2_3_disabled_foundation.sql","6335721afb71ecbe904b1eea3d0bcb9e88626b3a413edb3a812821bb26a505ce"),
 ("20261211125623_convay_agenda_studio_private_buckets.sql","45462e8243775e70de0e33ecc9afbc28a645aec9e0bc830c53b62a3fd73876bd"),
 ("20261219151821_convay_agenda_draft_list_child_count.sql","aaf25db496c51ec058e108047244b351260b5f64d454a3775609c42eec67314b"),
]
production_sql = []
for filename, expected in production_migrations:
    raw=(candidate/"supabase/migrations"/filename).read_bytes()
    assert hashlib.sha256(raw).hexdigest()==expected, filename
    production_sql.append(raw.decode("utf-8"))
production_gate = """
DO $installed$ BEGIN
 IF EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract c,LATERAL jsonb_each(to_jsonb(c)-'singleton') j WHERE j.value='true'::jsonb)
 OR EXISTS(SELECT 1 FROM convay_private.studio_tenant_activation)
 OR (SELECT count(*) FROM storage.buckets WHERE id IN ('agenda-staging','agenda-artifacts') AND NOT public AND file_size_limit=15728640)<>2
 THEN RAISE EXCEPTION 'Production disabled install mismatch';END IF;
END $installed$;
"""
# The bootstrap replays later non-Studio migrations, including the audited
# tracker replacement. The historical Studio installer patches the original
# tracker, so reconstruct that original only inside this rollback transaction.
# Reapply and check the exact newer tracker before the transaction ends; this
# keeps the audit-aware function and its ACL in the tested final state.
tracker_oid = "convay_private.track_entity_change()"
current_tracker = sql(f"select pg_get_functiondef('{tracker_oid}'::regprocedure);", tuples=True)
current_tracker_hash = sql(f"select md5(pg_get_functiondef('{tracker_oid}'::regprocedure));", tuples=True)
current_tracker_acl = sql(f"select coalesce(proacl::text,'<default>') from pg_proc where oid='{tracker_oid}'::regprocedure;", tuples=True)
assert 'studio_revision_intent_target' in current_tracker and 'scope_recorded' in current_tracker
original_source = (base_root / 'supabase/migrations/20261103184748_convay_shared_entity_records_rls.sql').read_text()
tracker_matches = re.findall(r'(?is)create\s+function\s+convay_private\.track_entity_change\(\).*?\$\$;', original_source)
assert len(tracker_matches) == 1
historical_tracker = re.sub(r'(?i)^create\s+function', 'CREATE OR REPLACE FUNCTION', tracker_matches[0], count=1)
assert 'new.revision:=old.revision+1;' in historical_tracker
tracker_gate = f"""
DO $tracker$ BEGIN
 IF md5(pg_get_functiondef('{tracker_oid}'::regprocedure)) <> '{current_tracker_hash}'
 OR coalesce((SELECT proacl::text FROM pg_proc WHERE oid='{tracker_oid}'::regprocedure),'<default>') <> '{current_tracker_acl}'
 THEN RAISE EXCEPTION 'Audit tracker was not restored exactly'; END IF;
END $tracker$;
"""
sql("BEGIN;\n"+historical_tracker+"\n"+"\n".join(production_sql)+"\n"+current_tracker+"\n;\n"+tracker_gate+"\n"+production_gate+"\nROLLBACK;")
assert sql(inventory, tuples=True)==before,"Versioned production migrations changed baseline on rollback"
assert sql("select count(*) from storage.buckets where id in ('agenda-staging','agenda-artifacts');",tuples=True)=="0"
print("STUDIO_EXACT_VERSIONED_PRODUCTION_INSTALL_ROLLBACK_PASS",flush=True)
# Phase 1 predates the audit tracker and cannot yet resolve its Phase 2 helper.
# Continue the disposable Phase 1 journey using the exact historical tracker;
# Phase 2 restores and checks the saved audited tracker after installing the
# helper. Production and the exported release SQL are never changed here.
sql(historical_tracker)
before = sql(inventory, tuples=True)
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
assert invoke(mt,tenant,"result",lookup)==out
assert public_studio(mt,"result",lookup)==out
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


# Proposed narrowly scoped activation on the exact source replay, disposable only.
# The original disabled and fail-closed cases above are intentionally retained.
old_guard=sql("select pg_get_functiondef('convay_private.deny_unactivated_tenant_claim()'::regprocedure);",tuples=True)
before_activation=sql(inventory,tuples=True)
sql("BEGIN;\n"+activation+"\nROLLBACK;")
assert sql(inventory,tuples=True)==before_activation
sql("BEGIN;\n"+activation+"\nCOMMIT;")
after_activation=sql(inventory,tuples=True)
# Exactly two preexisting candidate/source definitions change; original trigger and
# all legacy policies remain present. New restrictive policy is Studio-only.
allowed_replaced={"deny_unactivated_tenant_claim","studio_authenticated_entry"}
missing=[json.loads(x) for x in set(before_activation.splitlines())-set(after_activation.splitlines())]
assert all(x[0]=="function" and x[2] in allowed_replaced for x in missing), missing
assert {x[2] for x in missing}==allowed_replaced
assert sql("select count(*) from convay_private.studio_tenant_activation;",tuples=True)=="0"
sql(f"update convay_private.tenant_memberships set membership_state='active',revoked_at=null,revision=revision+1 where tenant_id='{tenant}' and user_id='{maker['id']}';")
assert public_studio(mt,"capabilities",req)["data"]["enabled"] is False
# Global candidate toggle alone must not activate any company.
sql("update convay_private.studio_runtime_contract set phase1_enabled=true where singleton;")
assert public_studio(mt,"capabilities",req)["data"]["enabled"] is False
public_studio(mt,"setup_create",envelope({"title":"Disabled company","to_user_ids":[checker["id"]],"cc_user_ids":[]}),(409,))
# Only local test fixture company is explicitly opted in. This is not a hosted write.
sql(f"insert into convay_private.studio_tenant_activation(tenant_id,enabled) values('{tenant}',true);")
assert public_studio(mt,"capabilities",req)["data"]["enabled"] is True
assert public_studio(ot,"capabilities",req)["data"]["enabled"] is False
new_create=envelope({"title":"Authorized Studio draft","to_user_ids":[checker["id"]],"cc_user_ids":[]})
created=public_studio(mt,"setup_create",new_create)
assert created["ok"] is True and created["committed"] is True and created["status"]=="committed" and created["draft_status"]=="Draft" and created["data"]["root"]["approval_status"]=="Draft", created
rootid=created["root_id"]
assert created["version_no"]==1 and created["data"]["root"]["tenant_id"]==tenant
assert public_studio(mt,"setup_create",new_create)==created
create_lookup={"request_id":new_create["request_id"],"args":{"lookup_request_id":new_create["request_id"],"expected_operation":"setup_create"}}
assert public_studio(mt,"result",create_lookup)==created
# A fresh maker session can find the persisted draft without granting generic
# registry access, leaking it to recipients, or using an unscoped list.
same_query = {"query":"Authorized Studio draft","limit":1,"offset":0}
listed = public_studio(login(maker),"draft_list",envelope(same_query))["data"]
assert listed["total"] == 1 and len(listed["rows"]) == 1
assert listed["rows"][0]["root_id"] == rootid and listed["rows"][0]["revision"] == created["revision"]
next_page = public_studio(mt,"draft_list",envelope({**same_query,"offset":1}))["data"]
assert next_page["total"] == 1 and next_page["rows"] == []
for token in (ct,ot,rt,anon):
    public_studio(token,"draft_list",envelope(same_query),(401,403,409))
public_studio(mt,"draft_list",envelope({"limit":101}),(400,))
assert sql("select not has_function_privilege('authenticated','convay_private.studio_list_active_drafts(uuid,jsonb)','EXECUTE');",tuples=True)=="t"
print("STUDIO_SCOPED_DRAFT_REGISTER_AUTH_PASS",flush=True)
def scoped(args,rev=None):
    return {"request_id":rid(),"root_id":rootid,"version_no":1,"expected_revision":rev,"tenant_id":tenant,"args":args}
read=public_studio(mt,"draft_read",scoped({}))
assert read["data"]["root"]["id"]==rootid and read["revision"]==created["revision"]
# The live React readback sometimes omits version_no for a current draft.
# Only the unique active owned draft can resolve; writes still require exact version.
current_read=scoped({}); current_read["version_no"]=None
current_result=public_studio(mt,"draft_read",current_read)
assert current_result["version_no"]==1 and current_result["revision"]==read["revision"] and current_result["data"]==read["data"]
for token in (ct,ot,rt,anon):
    public_studio(token,"draft_read",current_read,(401,403))
missing_version=scoped({"title":"Must not mutate","to_user_ids":[checker["id"]],"cc_user_ids":[]},read["revision"]); missing_version["version_no"]=None
public_studio(mt,"setup_update",missing_version,(400,403))
assert public_studio(mt,"draft_read",scoped({}))["data"]==read["data"]
# No generic raw draft read, even for maker, checker or same-tenant legacy grants.
for token in (mt,ct,ot,rt):
    assert call("/rest/v1/convay_entity_records?entity_key=eq.bms.agenda&record_id=eq."+rootid,token)==[]
for token in (ct,ot,rt,anon):
    public_studio(token,"draft_read",scoped({}),(401,403))
add=scoped({"action":"add","target_parent_id":rootid,"target_order":1,"title":"Authorized child","revisions":read["data"]["revisions"]},read["revision"])
added=public_studio(mt,"item_mutate",add)
assert added["ok"] is True and added["committed"] is True and added["status"]=="committed" and added["draft_status"]=="Draft" and len(added["data"]["items"])==1,added
itemid=added["data"]["items"][0]["id"]
assert added["data"]["items"][0]["parent_agenda_id"]==rootid
save=scoped({"items":[{"item_id":itemid,"expected_revision":added["data"]["revisions"][itemid],"field_patch":{"description":"<p>Verified local content</p>","estimated_duration":"25"}}],"cover":{"subject":"Verified local cover","message":"Review"}},added["revision"])
saved=public_studio(mt,"draft_save_batch",save)
assert saved["ok"] is True and saved["committed"] is True and saved["status"]=="committed" and saved["draft_status"]=="Draft" and saved["data"]["items"][0]["estimated_duration"]=="25 min", saved
assert public_studio(mt,"draft_save_batch",save)==saved
# Recover the identical original mutation, not a fresh save or mutable draft status.
save_lookup={"request_id":save["request_id"],"root_id":rootid,"version_no":1,"expected_revision":None,"tenant_id":tenant,"args":{"lookup_request_id":save["request_id"],"expected_operation":"draft_save_batch","expected_version_no":1}}
assert public_studio(mt,"result",save_lookup)==saved
for token in (ct,ot,rt,anon):
    public_studio(token,"result",save_lookup,(401,403))
assert public_studio(mt,"draft_read",scoped({}))["data"]==saved["data"]
# Verify the persisted description through a new Auth session, with the same
# lookup path the builder uses when opening an existing draft from its register.
reopened = public_studio(login(maker), "draft_read", current_read)
assert reopened["revision"] == saved["revision"]
assert reopened["data"]["root"]["id"] == rootid
persisted_item = next(item for item in reopened["data"]["items"] if item["id"] == itemid)
assert persisted_item["description"] == "<p>Verified local content</p>", persisted_item
print("STUDIO_CREATE_SAVE_REOPEN_NEW_AUTH_SESSION_PASS", flush=True)
stale=scoped({"title":"Stale title","to_user_ids":[checker["id"]],"cc_user_ids":[]},created["revision"])
conflict=public_studio(mt,"setup_update",stale)
assert conflict["ok"] is False and conflict["code"]=="CONFLICT" and conflict["committed"] is False
conflict_lookup={"request_id":stale["request_id"],"root_id":rootid,"version_no":1,"expected_revision":None,"tenant_id":tenant,"args":{"lookup_request_id":stale["request_id"],"expected_operation":"setup_update","expected_version_no":1}}
assert public_studio(mt,"result",conflict_lookup)==conflict
# A forged marker has no private write intent; tenant reassignment remains forbidden.
forged2="studio-forged-"+rid()
payload={"id":forged2,"agenda_id":forged2,"agenda_title":"Forbidden","agenda_reference":forged2,"agenda_level":1,"display_order":1,"approval_status":"Draft","studio_root_id":forged2,"studio_version_no":1}
rpc("convay_apply_entity_batch",mt,{"p_ops":[{"entity_key":"bms.agenda","action":"create","record_id":forged2,"payload":payload}]},(400,403,409))
assert sql("select count(*) from public.convay_entity_records where record_id='"+forged2+"';",tuples=True)=="0"
assert sql("select count(*) from convay_private.studio_registry_write_authority;",tuples=True)=="0"
# No unrelated company-wide activation or mutation. Existing ownership guard
# rejects all other tenant-owned rows, even in this opt-in company.
try:
    sql(f"insert into public.convay_entity_records(entity_key,record_id,payload,tenant_id,created_by) values ('bms.govbodies','studio-unrelated-tenant-fixture','{{}}','{tenant}','{maker['id']}');")
except RuntimeError as error:
    assert "Tenant ownership is not yet activated" in str(error), str(error)
else:
    raise AssertionError("Unrelated tenant ownership activated")
# Replay the setup migration before its owner/presenter replacement. The
# replacement preserves the setup function's private ACL when it already
# exists, while creating it from scratch would use PostgreSQL's default ACL.
setup_sql = setup_migrations[0].read_text()
owner_sql = (candidate / "supabase/migrations/20261220150000_convay_agenda_owner_presenter.sql").read_text()
draft_sql = list((candidate / "supabase/migrations").glob("*_convay_agenda_draft_save_readiness.sql"))
assert len(draft_sql) == 1
sql("BEGIN;\n" + setup_sql + "\n" + owner_sql + "\n" + draft_sql[0].read_text() + "\nCOMMIT;")
draft_created = public_studio(mt, "setup_create", envelope({
    "title": "Draft recipient recheck fixture", "to_user_ids": [checker["id"]], "cc_user_ids": []}))
assert draft_created["committed"] is True, draft_created
draft_id = draft_created["root_id"]
def draft_scope(args, revision=None):
    return {"request_id": rid(), "root_id": draft_id, "version_no": 1,
            "expected_revision": revision, "tenant_id": tenant, "args": args}
recipient_snapshot = draft_created["data"]["root"]["agenda_studio"]["recipients_to"]
directory_request = {"body_id": None, "confidentiality": "Internal", "kind": "to", "query": "", "cursor": None}
directory = public_studio(mt, "recipients_search", envelope(directory_request))["data"]
assert checker["id"] in [r["user_id"] for r in directory["recipients"]], directory

sql(f"update convay_private.tenant_memberships set membership_state='revoked',revoked_at=now(),revision=revision+1 where tenant_id='{tenant}' and user_id='{checker['id']}';")
try:
    revoked_directory = public_studio(mt, "recipients_search", envelope(directory_request))["data"]
    assert checker["id"] not in [r["user_id"] for r in revoked_directory["recipients"]], revoked_directory
    draft_saved = public_studio(mt, "draft_save_batch", draft_scope({
        "items": [{"item_id": draft_id, "expected_revision": draft_created["data"]["revisions"][draft_id],
                   "field_patch": {"description": "<p>Draft saved after recipient revocation</p>"}}]
    }, draft_created["revision"]))
    assert draft_saved["committed"] is True, draft_saved
    assert draft_saved["data"]["root"]["agenda_studio"]["recipients_to"] == recipient_snapshot
    assert draft_saved["data"]["root"]["description"] == "<p>Draft saved after recipient revocation</p>"
    rejected = public_studio(mt, "setup_update", draft_scope({
        "title": "Must recheck", "to_user_ids": [checker["id"]], "cc_user_ids": []
    }, draft_saved["revision"]))
    assert rejected["committed"] is False and rejected["code"] == "FORBIDDEN", rejected
    public_studio(ct, "draft_save_batch", draft_scope({"items": []}, draft_saved["revision"]), (401, 403))
finally:
    sql(f"update convay_private.tenant_memberships set membership_state='active',revoked_at=null,revision=revision+1 where tenant_id='{tenant}' and user_id='{checker['id']}';")
print("STUDIO_DRAFT_SAVE_REVOKED_RECIPIENT_AND_RECHECK_PASS", flush=True)

sql(f"update convay_private.studio_tenant_activation set enabled=false where tenant_id='{tenant}';")
assert public_studio(mt,"capabilities",req)["data"]["enabled"] is False
public_studio(mt,"draft_read",scoped({}),(409,))
assert public_studio(mt,"result",create_lookup)["status"]=="committed"
sql("update convay_private.studio_runtime_contract set phase1_enabled=false where singleton;")
print("STUDIO_SCOPED_TENANT_ACTIVATION_REAL_AUTH_CRUD_AND_LEGACY_GUARDS_PASS",flush=True)

# Write only checked SQL and source fingerprints, never local Auth configuration.
if len(sys.argv) > 3:
    artifact_dir = Path(sys.argv[3])
    artifact_dir.mkdir(parents=True, exist_ok=False)
    migration = artifact_dir / "agenda_studio_phase1_disabled.sql"
    migration.write_bytes(release_sql.encode("utf-8"))
    digest = hashlib.sha256(migration.read_bytes()).hexdigest()
    (artifact_dir / "SHA256SUMS").write_text(f"{digest}  {migration.name}\n", encoding="utf-8")
    provenance = {}
    for label, checkout in (("baseline", base_root), ("candidate", candidate)):
        provenance[label] = subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=checkout, text=True
        ).strip()
    (artifact_dir / "source.json").write_text(
        json.dumps(provenance, indent=2) + "\n", encoding="utf-8"
    )
