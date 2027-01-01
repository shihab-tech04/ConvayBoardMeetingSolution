"""Real local GoTrue/Auth + PostgREST test, never a hosted database.
The only bootstrap substitution is the first migration's existing identity binding,
using the new disposable Auth root. The deployed template migration also uses
an explicitly verified disposable-only ACL parity fixture. Source SQL remains unchanged.
This is a source replay, not a native backup of production data or a release.
"""
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import json
import runpy
import io
import zipfile
import re
import secrets
import shlex
import subprocess
import sys
import time
import uuid
from urllib.parse import urlparse
from urllib.request import Request, urlopen
from urllib.error import HTTPError

ROOT = Path(__file__).resolve().parents[3]
env = {}
for line in Path(sys.argv[1]).read_text().splitlines():
    if re.fullmatch(r'[A-Z_][A-Z0-9_]*=.*', line):
        k, v = line.split("=", 1)
        values = shlex.split(v)
        if len(values) == 1:
            env[k] = values[0]
base = env.get("API_URL", "").rstrip("/")
parsed = urlparse(base)
assert parsed.scheme == "http" and parsed.hostname in ("127.0.0.1", "localhost") and parsed.port == 54321 and not parsed.username and not parsed.path, "Nonlocal API refused"
anon = env.get("ANON_KEY") or env.get("PUBLISHABLE_KEY")
service = env.get("SERVICE_ROLE_KEY") or env.get("SECRET_KEY")
assert anon and service, "Missing disposable local credentials"
db = "supabase_db_convay-sql03-auth"
subprocess.run(["docker", "inspect", db], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
def sql(source, dbname="postgres", tuples=False, local_restore_admin=False):
    assert dbname in ("postgres", "convay_native_fixture")
    # Use the existing administrator only in the disposable local container.
    # Do not grant memberships, alter roles or use this for hosted databases.
    role = "supabase_admin" if local_restore_admin else "postgres"
    args = ["docker", "exec", "-i", db, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", role, "-d", dbname]
    if tuples:
        args += ["-A", "-t"]
    p = subprocess.run(args, input=source, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if p.returncode:
        raise RuntimeError("Local SQL failed: " + p.stderr[-1600:])
    return p.stdout.strip()

def call(path, token, data=None, method=None, expected=(200, 201, 204), service_call=False):
    assert path.startswith("/") and not path.startswith("//")
    headers = {"apikey": service if service_call else anon, "Authorization": "Bearer " + token, "Content-Type": "application/json"}
    if method in ("POST","PATCH","DELETE") and path.startswith("/rest/v1/") and "/rpc/" not in path:
        headers["Prefer"] = "return=representation"
    req = Request(base + path, json.dumps(data).encode() if data is not None else None, headers, method=method)
    try:
        with urlopen(req, timeout=30) as response:
            status, raw = response.status, response.read()
    except HTTPError as e:
        status, raw = e.code, e.read()
    if status not in expected:
        # Never emit passwords, credentials, session tokens or Auth responses.
        code = ""
        message = ""
        try:
            error = json.loads(raw)
            code = str(error.get("code", ""))
            message = str(error.get("message", "")).replace("\\n", " ")[:240]
        except Exception:
            pass
        raise AssertionError(f"{method or 'GET'} {path.split('?')[0]}: unexpected HTTP {status} / {code}: {message}")
    return json.loads(raw) if raw else None

def principal(label):
    email = f"convay-sql03-local-{label}@example.com"
    password = secrets.token_urlsafe(24) + "aA1!"
    user = call("/auth/v1/admin/users", service, {"email":email,"password":password,"email_confirm":True}, service_call=True)
    uid = str(uuid.UUID(user["id"]))
    return {"id":uid, "email":email, "password":password}

def login(user):
    r = call("/auth/v1/token?grant_type=password", anon, {"email":user["email"],"password":user["password"]})
    assert r["user"]["id"] == user["id"]
    token = r["access_token"]
    assert call("/auth/v1/user", token)["id"] == user["id"]
    return token

def rpc(name, token, data, expected=(200,)):
    return call("/rest/v1/rpc/" + name, token, data, expected=expected)
def rid():
    return str(uuid.uuid4())
root = principal("root")
legacy = principal("legacy-readonly")

# Supabase dashboard-created projects may have a platform RLS event trigger
# before application migrations. If missing, reproduce the same local-only
# behavior (public table creation enables RLS), not a no-op bypass.
if sql("SELECT to_regprocedure('public.rls_auto_enable()') IS NOT NULL;", tuples=True) == "f":
    sql("""
CREATE FUNCTION public.rls_auto_enable() RETURNS event_trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='pg_catalog' AS $$
DECLARE cmd record; tbl name;
BEGIN
 FOR cmd IN SELECT * FROM pg_event_trigger_ddl_commands()
  WHERE command_tag IN ('CREATE TABLE','CREATE TABLE AS','SELECT INTO')
    AND object_type IN ('table','partitioned table')
 LOOP
  IF cmd.schema_name='public' THEN
   SELECT relname INTO tbl FROM pg_class WHERE oid=cmd.objid;
   EXECUTE format('ALTER TABLE IF EXISTS %I.%I ENABLE ROW LEVEL SECURITY',cmd.schema_name,tbl);
  END IF;
 END LOOP;
END $$;
CREATE EVENT TRIGGER ensure_rls ON ddl_command_end
 WHEN TAG IN ('CREATE TABLE','CREATE TABLE AS','SELECT INTO')
 EXECUTE FUNCTION public.rls_auto_enable();
""")
hosted_template = runpy.run_path(str(ROOT / "supabase/tests/v3_template_hosted_replay.py"))
migrations = sorted((ROOT / "supabase/migrations").glob("*.sql"))
# This dedicated historical lane explicitly installs the reviewed prior scope
# replacement and its pinned candidate later, after original legacy closure.
# The current production migration has its own full and before/after real-Auth
# replay in live_voting_transaction; prevent double-install in this lane only.
if len(sys.argv)==3 and Path(sys.argv[2]).name=="scoped-attendance.sql":
    migrations = [file for file in migrations if file.name!=hosted_template["SCOPED_ATTENDANCE_MIGRATION"]]
assert migrations and migrations[0].name == "20261103170409_bootstrap_single_super_admin_profile.sql"
for index, file in enumerate(migrations):
    source = file.read_text()
    if file.name == "20261219153932_convay_agenda_c05_browser_activation.sql":
        # Match the established local voting replay prerequisites; this is a
        # disposable tenant and does not change the migration or production.
        agenda_fixture_tenant = str(uuid.uuid4())
        sql(f"""
INSERT INTO convay_private.tenants(id,display_name,lifecycle_state)
VALUES ('{agenda_fixture_tenant}','Local Agenda replay fixture','active');
INSERT INTO convay_private.studio_tenant_activation(tenant_id,enabled)
VALUES ('{agenda_fixture_tenant}',true);
UPDATE convay_private.studio_runtime_contract
SET phase1_enabled=true,private_transfer_origin='https://fixture.supabase.co'
WHERE singleton;
""")
    if index == 0:
        pattern = r"where id = '[0-9a-f-]{36}'::uuid\s+and lower\(email\) = '[^']+'"
        source, n = re.subn(pattern, "where id = '" + root["id"] + "'::uuid\n    and lower(email) = '" + root["email"] + "'", source)
        assert n == 1, "Bootstrap binding changed; do not weaken original identity verification"
    hosted_template["prepare"](file, sql)
    print("Applying local source migration", file.name, flush=True)
    sql(source)
print("SOURCE_MIGRATION_REPLAY_PASS", len(migrations), flush=True)
hosted_runtime_present = hosted_template["verify_runtime"](migrations, sql)
hosted_batch_present = hosted_template["verify_batch"](migrations, sql)
hosted_phase_present = hosted_template["verify_phase"](migrations, sql)
hosted_lifecycle_present = hosted_template["verify_lifecycle"](migrations, sql)
pending_live_scope_upgraded = hosted_template["verify_pending_live_scope_installation"](migrations, sql, ROOT) if hosted_lifecycle_present else None



definition_validation_sql=(ROOT/"supabase/sql/convay_template_definition_validation.sql").read_text()
# SQL-02 depends on this validator; apply the validator twice, then metadata
# before any acceptance case creates template catalog/version rows.
sql(definition_validation_sql)
# Candidate scripts are intended to be rerunnable on the isolated database.
sql(definition_validation_sql)
hosted_template["apply_or_verify"](migrations, sql, ROOT)
sql("NOTIFY pgrst,'reload schema';")
rt=login(root)
def create(definition,expected=(200,)):
    return rpc("convay_meeting_template_manage",rt,{"p_action":"create","p_payload":{"request_id":rid(),"template_key":"sql03-"+rid(),"title":"SQL03 validation","definition":definition}},expected)
def step(sid,fields):
    return {"id":sid,"title":"Details","fields":fields}
def field(fid):
    return {"id":fid,"type":"text","label":"Field label","required":False}
f=field("field_one"); g=field("field_two")
assert create({"steps":[step("step_one",[f]),step("step_two",[g])]})["revision"]==1
assert create({"steps":[step("step_one",[f]),step("step_two",[f])]},(400,))["code"]=="22023"
assert create({"steps":[step("step_one",[{**f,"type":"select","options":["A","A"]}])]},(400,))["code"]=="22023"
assert create({"steps":[step("step_one",[{**f,"type":"select","options":[{"label":"A"}]}])]},(400,))["code"]=="22023"
def layout_field(fid,key,condition=None):
    out={"id":fid,"key":key,"label":"Field label","uiType":"text","sqlType":"text","required":False,"width":"full","optionsSource":"static"}
    if condition is not None: out["condition"]=condition
    return out
def v3(a,b):
    return {"steps":[step("step_one",[f,g])],"approvals":{"v3_layout":{"version":3,"steps":[{"id":"step_one","title":"Details","sections":[{"id":"main","title":"Details","fields":[a,b]}]}]}}}
a=layout_field("field_one","key_one"); b=layout_field("field_two","key_two",{"fieldKey":"key_one","operator":"equals","value":"A"})
assert create(v3(a,b))["revision"]==1
assert create(v3(a,{**b,"required":True}),(400,))["code"]=="22023"
assert create(v3(a,{**b,"condition":{"fieldKey":"missing","operator":"truthy"}}),(400,))["code"]=="22023"
assert create(v3({**a,"condition":{"fieldKey":"key_two","operator":"truthy"}},b),(400,))["code"]=="22023"
assert create(v3(a,{**b,"key":"key_one"}),(400,))["code"]=="22023"
assert sql("select count(*) from convay_private.meeting_template_catalog;",tuples=True)=="2"
print("SQL03_DEFINITION_PROJECTION_AND_DEPENDENCY_PASS",flush=True)

# Runtime: real provisioning-only tenant, exact immutable published snapshot.
# Reproduce a partial additive deployment: the nullable column exists but its
# format constraint was never installed. IF NOT EXISTS must not skip the guard.
if hosted_runtime_present:
    # The exact hosted constraint was verified above. Reproduce the original
    # partial-install regression only in this disposable local database.
    assert sql("select count(*) from convay_private.company_meeting_draft_staging;",tuples=True)=="0"
    sql("ALTER TABLE convay_private.company_meeting_draft_staging DROP CONSTRAINT company_meeting_draft_staging_wizard_step_id_format_ck;")
sql("ALTER TABLE convay_private.company_meeting_draft_staging ADD COLUMN IF NOT EXISTS wizard_step_id text;")
runtime_validation_sql=(ROOT/"supabase/sql/convay_template_runtime_validation.sql").read_text()
sql(runtime_validation_sql)
constraint_valid=sql("""
SELECT convalidated::text FROM pg_catalog.pg_constraint
WHERE conrelid='convay_private.company_meeting_draft_staging'::regclass
  AND conname='company_meeting_draft_staging_wizard_step_id_format_ck';
""",tuples=True)
assert constraint_valid=="true", "Partial runtime schema did not receive its validated format constraint"
sql(runtime_validation_sql)
tenant=rpc("convay_tenant_admin",rt,{"p_action":"create","p_request_id":rid(),"p_display_name":"SQL03 local tenant"})
assert tenant["tenant_active"] is False
tenant_id=str(uuid.UUID(tenant["tenant_id"]))
sql(f"""
INSERT INTO public.user_profiles(user_id,username,display_name,account_role,account_status,email)
VALUES ('{legacy['id']}','fixture-sql03-admin','SQL03 Admin','user','active','{legacy['email']}');
INSERT INTO convay_private.tenant_memberships(tenant_id,user_id,membership_role,membership_state)
VALUES ('{tenant_id}','{legacy['id']}','tenant_admin','active');
""")
lt=login(legacy)
def manage(action,payload):
    return rpc("convay_meeting_template_manage",lt,{"p_action":action,"p_payload":{"request_id":rid(),**payload}})
fields=[{"id":"mode_id","type":"select","label":"Mode","required":True,"options":["Physical","Virtual"]},{"id":"venue_id","type":"text","label":"Venue","required":True},{"id":"date_id","type":"date","label":"Date","required":True}]
layout=[{**layout_field("mode_id","mode"),"uiType":"select","sqlType":"select","required":True,"options":["Physical","Virtual"]},
        {**layout_field("venue_id","venue",{"fieldKey":"mode","operator":"equals","value":"Physical"}),"required":True,"label":"Venue","validation":{"minLength":3}},
        {**layout_field("date_id","meeting_date"),"uiType":"date","sqlType":"date","label":"Date","required":True}]
layout[0]["label"]="Mode"
definition={"steps":[step("step_one",fields)],"approvals":{"v3_layout":{"version":3,"steps":[{"id":"step_one","title":"Details","sections":[{"id":"main","title":"Details","fields":layout}]}]}}}
t=manage("create",{"tenant_id":tenant_id,"template_key":"sql03-runtime","title":"Runtime template","definition":definition})
tid=t["template_id"]
manage("publish",{"template_id":tid,"expected_revision":1})
initial={"mode_id":"Physical","venue_id":"Room 1","date_id":"2026-12-01"}
draft=rpc("convay_company_meeting_drafts",lt,{"p_action":"create","p_tenant_id":tenant_id,"p_payload":{"request_id":rid(),"template_id":tid,"template_revision":1,"meeting_title":"Runtime meeting","values":initial}})
did=draft["draft_id"]
def update(values,expected=(200,),request=None,revision=1):
    return rpc("convay_company_draft_lifecycle",lt,{"p_action":"update","p_tenant_id":tenant_id,"p_payload":{"request_id":request or rid(),"draft_id":did,"expected_revision":revision,"meeting_title":"Runtime meeting","values":values}},expected)
def read_draft():
    return rpc("convay_company_draft_lifecycle",lt,{"p_action":"read","p_tenant_id":tenant_id,"p_payload":{"draft_id":did}})["draft"]
for bad in [{"mode_id":"Physical","date_id":"2026-12-01"},{"mode_id":"Physical","date_id":"2026-12-01","venue_id":"X"},{"mode_id":"Virtual","date_id":"2026-02-30"},{"mode_id":"Virtual","date_id":"2026-12-01","unknown":"x"}]:
    update(bad,(400,))
    assert read_draft()["edit_revision"]==1 and read_draft()["values"]==initial
req=rid(); valid={"mode_id":"Virtual","date_id":"2026-12-01"}
ack=update(valid,request=req)
assert ack["edit_revision"]==2 and ack["meeting_activation_enabled"] is False
assert update(valid,request=req)==ack
assert read_draft()["values"]==valid and read_draft()["definition"]==definition
assert sql("select count(*) from public.convay_entity_records where entity_key='bms.meetings';",tuples=True)=="0"
print("SQL03_RUNTIME_STAGED_UPDATE_PASS",flush=True)

# Required legacy checkbox retains explicit presence; false is a valid value.
legacy_definition={"steps":[step("step_one",[{"id":"checkbox_id","type":"checkbox","label":"Confirm","required":True}])]}
legacy_template=manage("create",{"tenant_id":tenant_id,"template_key":"sql03-checkbox","title":"Checkbox template","definition":legacy_definition})
legacy_tid=legacy_template["template_id"]
manage("publish",{"template_id":legacy_tid,"expected_revision":1})
legacy_draft=rpc("convay_company_meeting_drafts",lt,{"p_action":"create","p_tenant_id":tenant_id,"p_payload":{"request_id":rid(),"template_id":legacy_tid,"template_revision":1,"meeting_title":"Checkbox meeting","values":{"checkbox_id":False}}})
legacy_did=legacy_draft["draft_id"]
def legacy_update(values,expected=(200,)):
    return rpc("convay_company_draft_lifecycle",lt,{"p_action":"update","p_tenant_id":tenant_id,"p_payload":{"request_id":rid(),"draft_id":legacy_did,"expected_revision":1,"meeting_title":"Checkbox meeting","values":values}},expected)
assert legacy_update({},(400,))["code"]=="23514"
assert legacy_update({"checkbox_id":False})["edit_revision"]==2
print("SQL03_LEGACY_REQUIRED_CHECKBOX_PASS",flush=True)

# PR312 compatibility: create, partial save, exact step resume, complete update.
def stage(values, expected=(200,), progress=None, request=None):
    payload={"request_id":request or rid(),"template_id":tid,"template_revision":1,"meeting_title":"Composed draft","values":values}
    if progress is not None: payload.update(progress)
    return rpc("convay_company_meeting_drafts",lt,{"p_action":"create","p_tenant_id":tenant_id,"p_payload":payload},expected)
assert stage({"mode_id":"Virtual","date_id":"2026-02-30"},(400,))["code"]=="22023"
assert stage({"mode_id":"Physical","date_id":"2026-12-01"},(400,))["code"]=="23514"
assert stage({"mode_id":"Virtual","date_id":"2026-12-01"})["meeting_activation_enabled"] is False
progress={"wizard_step_id":"step_one","partial_save":True}
request=rid()
partial=stage({"mode_id":"Physical"},progress=progress,request=request)
assert partial["wizard_step_id"]=="step_one" and stage({"mode_id":"Physical"},progress=progress,request=request)==partial
pdid=partial["draft_id"]
def resume():
    return rpc("convay_company_draft_lifecycle",lt,{"p_action":"read","p_tenant_id":tenant_id,"p_payload":{"draft_id":pdid}})["draft"]
assert resume()["wizard_step_id"]=="step_one" and resume()["values"]=={"mode_id":"Physical"}
def partial_update(values,revision,partial_save,expected=(200,)):
    return rpc("convay_company_draft_lifecycle",lt,{"p_action":"update","p_tenant_id":tenant_id,"p_payload":{"request_id":rid(),"draft_id":pdid,"expected_revision":revision,"meeting_title":"Composed draft","values":values,"wizard_step_id":"step_one","partial_save":partial_save}},expected)
assert partial_update({"mode_id":"Physical","date_id":"2026-02-30"},1,True,(400,))["code"]=="22023"
assert resume()["edit_revision"]==1
assert partial_update({"mode_id":"Physical","date_id":"2026-12-01"},1,False,(400,))["code"]=="23514"
assert partial_update({"mode_id":"Virtual"},1,True)["edit_revision"]==2
assert partial_update({"mode_id":"Virtual","date_id":"2026-12-01"},2,False)["edit_revision"]==3
assert resume()["values"]=={"mode_id":"Virtual","date_id":"2026-12-01"}
assert rpc("convay_company_draft_lifecycle",lt,{"p_action":"list","p_tenant_id":tenant_id,"p_payload":{}})["draft_progress_supported"] is True
assert sql("select count(*) from public.convay_entity_records where entity_key='bms.meetings';",tuples=True)=="0"
print("SQL03_PR312_CREATE_PARTIAL_RESUME_COMPOSED_PASS",flush=True)

# Scoped dynamic user choice is an actual active membership, not a display label.
linked_fields=[{"id":"member_id","type":"text","label":"Company member","required":True}]
linked_meta={**layout_field("member_id","selected_member"),"label":"Company member","required":True,"uiType":"searchable-select","sqlType":"select","optionsSource":"bms_users"}
linked_definition={"steps":[step("step_one",linked_fields)],"approvals":{"v3_layout":{"version":3,"steps":[{"id":"step_one","title":"Details","sections":[{"id":"main","title":"Details","fields":[linked_meta]}]}]}}}
linked=manage("create",{"tenant_id":tenant_id,"template_key":"sql03-member","title":"Scoped member template","definition":linked_definition})
linked_tid=linked["template_id"]
manage("publish",{"template_id":linked_tid,"expected_revision":1})
def stage_member(member,expected=(200,)):
    return rpc("convay_company_meeting_drafts",lt,{"p_action":"create","p_tenant_id":tenant_id,"p_payload":{"request_id":rid(),"template_id":linked_tid,"template_revision":1,"meeting_title":"Scoped member draft","values":{"member_id":member}}},expected)
assert stage_member(legacy["id"])["meeting_activation_enabled"] is False
# Tenant create legitimately installs root as an active tenant admin.
assert stage_member(root["id"])["meeting_activation_enabled"] is False
outsider=principal("other-company-member")
second=rpc("convay_tenant_admin",rt,{"p_action":"create","p_request_id":rid(),"p_display_name":"SQL03 other company"})
second_id=str(uuid.UUID(second["tenant_id"]))
assert second["tenant_active"] is False
sql(f"""
INSERT INTO public.user_profiles(user_id,username,display_name,account_role,account_status,email)
VALUES ('{outsider['id']}','fixture-sql03-other-member','Other Member','user','active','{outsider['email']}');
INSERT INTO convay_private.tenant_memberships(tenant_id,user_id,membership_role,membership_state)
VALUES ('{second_id}','{outsider['id']}','member','active');
""")
assert stage_member(outsider["id"],(401,403))["code"]=="42501"
# Establish a same-company fixture then revoke via the actual hosted-contract RPC.
sql(f"""INSERT INTO convay_private.tenant_memberships(tenant_id,user_id,membership_role,membership_state)
VALUES ('{tenant_id}','{outsider['id']}','member','active');""")
assert stage_member(outsider["id"])["meeting_activation_enabled"] is False
rpc("convay_tenant_admin",rt,{"p_action":"revoke_member","p_request_id":rid(),"p_tenant_id":tenant_id,"p_member_user_id":outsider["id"]})
assert stage_member(outsider["id"],(401,403))["code"]=="42501"
assert stage_member("Display name",(400,))["code"]=="22023"
assert stage_member(rid(),(401,403))["code"]=="42501"
print("SQL03_LINKED_COMPANY_MEMBER_SCOPE_PASS",flush=True)
# The actual canonical registry must be writable by an authorized legacy actor,
# not merely inserted with fixture trigger bypass. No tenant activation here.
canonical_body="sql04-canonical-body-"+rid()
canonical_member="sql04-canonical-member-"+rid()
assert rpc("convay_apply_entity_batch",rt,{"p_ops":[{"entity_key":"bms.govbodies","action":"create","record_id":canonical_body,
 "payload":{"id":canonical_body,"body_id":canonical_body,"body_name":"SQL04 canonical legacy board","status":"Active"}},
 {"entity_key":"bms.governance_memberships","action":"create","record_id":canonical_member,
 "payload":{"id":canonical_member,"user_id":root["id"],"gov_body_id":canonical_body,"gov_body_name":"SQL04 canonical legacy board",
  "membership_role":"member","status":"active","start_date":"2026-01-01","is_voting_member":True,"counts_for_quorum":True}}]})==2
canonical_rows=call("/rest/v1/convay_entity_records?entity_key=eq.bms.governance_memberships&record_id=eq."+canonical_member,rt)
assert len(canonical_rows)==1 and canonical_rows[0]["payload"]["user_id"]==root["id"]
denied_rows=call("/rest/v1/convay_entity_records?entity_key=eq.bms.governance_memberships&record_id=eq."+canonical_member,lt)
assert denied_rows==[]
print("SQL04_CANONICAL_GOVERNANCE_REGISTRY_REAL_AUTH_WRITE_READ_SCOPE_PASS",flush=True)


# Tenant-scoped linked options: isolate validator reads from the unrelated
# agenda-creation workflow by seeding only this disposable local replay database.
# The trigger bypass is transaction-local test setup; production RPCs retain all
# agenda and governance authorization triggers and policies unchanged.
sql(f"""
BEGIN;
SET LOCAL session_replication_role=replica;
INSERT INTO public.convay_entity_records(entity_key,record_id,payload,tenant_id,created_by,updated_by)
VALUES
 ('bms.govbodies','sql03-gov-active',
  '{{"id":"sql03-gov-active","body_name":"SQL03 Active Board","status":"Active"}}',
  '{tenant_id}','{legacy['id']}','{legacy['id']}'),
 ('bms.govbodies','sql03-gov-inactive',
  '{{"id":"sql03-gov-inactive","body_name":"SQL03 Inactive Board","status":"Inactive"}}',
  '{tenant_id}','{legacy['id']}','{legacy['id']}'),
 ('bms.govbodies','sql03-gov-legacy',
  '{{"id":"sql03-gov-legacy","body_name":"Legacy Unscoped Board","status":"Active"}}',
  NULL,'{legacy['id']}','{legacy['id']}'),
 ('bms.govbodies','sql03-gov-other',
  '{{"id":"sql03-gov-other","body_name":"Other Company Board","status":"Active"}}',
  '{second_id}','{outsider['id']}','{outsider['id']}'),
 ('bms.agenda','sql03-agenda-approved',
  '{{"id":"sql03-agenda-approved","agenda_id":"agenda-101","agenda_title":"Approved Local Agenda","approval_status":"Approved"}}',
  '{tenant_id}','{legacy['id']}','{legacy['id']}'),
 ('bms.agenda','sql03-agenda-draft',
  '{{"id":"sql03-agenda-draft","agenda_id":"agenda-102","agenda_title":"Draft Local Agenda","approval_status":"Draft"}}',
  '{tenant_id}','{legacy['id']}','{legacy['id']}'),
 ('bms.agenda','sql03-agenda-other',
  '{{"id":"sql03-agenda-other","agenda_id":"agenda-201","agenda_title":"Other Company Agenda","approval_status":"Approved"}}',
  '{second_id}','{outsider['id']}','{outsider['id']}'),
 ('bms.governance_memberships','sql04-effective-member',
  '{{"id":"sql04-effective-member","user_id":"{legacy['id']}","gov_body_id":"sql03-gov-active","membership_role":"member","is_voting_member":true,"counts_for_quorum":true,"start_date":"2026-01-01","end_date":"2026-12-31","status":"active"}}',
  '{tenant_id}','{legacy['id']}','{legacy['id']}'),
 ('bms.governance_memberships','sql04-general-member',
  '{{"id":"sql04-general-member","user_id":"{root['id']}","gov_body_id":"sql03-gov-active","membership_role":"member","is_voting_member":true,"counts_for_quorum":false,"start_date":"2026-01-01","end_date":"2026-12-31","status":"active"}}',
  '{tenant_id}','{legacy['id']}','{legacy['id']}');
COMMIT;
""")

def linked_option_template(source,field_id,key,label,ui_type,template_key,required=True,validation=None):
    base={"id":field_id,"type":"text","label":label,"required":required}
    meta={**layout_field(field_id,key),"label":label,"required":required,
          "uiType":ui_type,"sqlType":"text","optionsSource":source}
    if validation is not None: meta["validation"]=validation
    definition={"steps":[step("step_one",[base])],"approvals":{"v3_layout":{"version":3,"steps":[{"id":"step_one","title":"Details","sections":[{"id":"main","title":"Details","fields":[meta]}]}]}}}
    record=manage("create",{"tenant_id":tenant_id,"template_key":template_key,"title":label,"definition":definition})
    manage("publish",{"template_id":record["template_id"],"expected_revision":1})
    return record["template_id"]

gov_tid=linked_option_template("governance_bodies","governance_id","governance","Board / Committee","select","sql03-governance-options")
def stage_governance(value,expected=(200,)):
    return rpc("convay_company_meeting_drafts",lt,{"p_action":"create","p_tenant_id":tenant_id,"p_payload":{"request_id":rid(),"template_id":gov_tid,"template_revision":1,"meeting_title":"Governance option draft","values":{"governance_id":value}}},expected)
assert stage_governance("sql03-gov-active")["meeting_activation_enabled"] is False
for unavailable in ["sql03-gov-inactive","sql03-gov-legacy","sql03-gov-other","SQL03 Active Board"]:
    assert stage_governance(unavailable,(401,403))["code"]=="42501"

agenda_tid=linked_option_template("approved_agendas","agenda_options","agendas","Approved Agendas","multiselect","sql03-approved-agenda-options")
def stage_agendas(values,expected=(200,)):
    return rpc("convay_company_meeting_drafts",lt,{"p_action":"create","p_tenant_id":tenant_id,"p_payload":{"request_id":rid(),"template_id":agenda_tid,"template_revision":1,"meeting_title":"Agenda option draft","values":{"agenda_options":values}}},expected)
approved_option="agenda-101 — Approved Local Agenda"
assert stage_agendas([approved_option])["meeting_activation_enabled"] is False
for unavailable in [["agenda-102 — Draft Local Agenda"],
                    ["agenda-201 — Other Company Agenda"],
                    ["agenda-101 — Tampered Agenda Title"]]:
    assert stage_agendas(unavailable,(401,403))["code"]=="42501"
assert stage_agendas([approved_option,approved_option],(400,))["code"]=="22023"
assert sql("select count(*) from public.convay_entity_records where entity_key='bms.meetings';",tuples=True)=="0"
print("SQL03_TENANT_SCOPED_GOVERNANCE_AND_APPROVED_AGENDA_OPTIONS_PASS",flush=True)

# Cleared selection parity with EntryForm; check authoritative draft readback,
# complete required validation and malformed inputs, not only HTTP success.
def stage_choice(template_id,field_id,value,expected=(200,),partial=False):
    payload={"request_id":rid(),"template_id":template_id,"template_revision":1,
             "meeting_title":"Optional selection draft","values":{field_id:value}}
    if partial: payload.update({"wizard_step_id":"step_one","partial_save":True})
    return rpc("convay_company_meeting_drafts",lt,{"p_action":"create","p_tenant_id":tenant_id,"p_payload":payload},expected)
def assert_choice_readback(receipt,field_id,value,expected_values=None):
    stored=rpc("convay_company_draft_lifecycle",lt,{"p_action":"read","p_tenant_id":tenant_id,"p_payload":{"draft_id":receipt["draft_id"]}})["draft"]
    expected_values = {field_id:value} if expected_values is None else expected_values
    assert stored["values"]==expected_values, (stored["values"], expected_values)
    assert receipt["meeting_activation_enabled"] is False

optional_member=linked_option_template("bms_users","optional_id","optional_member","Optional member","searchable-select","sql03-optional-member",required=False)
for value in ["",legacy["id"]]:
    assert_choice_readback(stage_choice(optional_member,"optional_id",value),"optional_id",value)
for malformed in [[],False,123,{}]:
    assert stage_choice(optional_member,"optional_id",malformed,(400,))["code"]=="22023"
assert stage_choice(optional_member,"optional_id",outsider["id"],(401,403))["code"]=="42501"
assert stage_choice(linked_tid,"member_id","",(400,))["code"]=="23514"
assert_choice_readback(stage_choice(linked_tid,"member_id","",partial=True),"member_id","")

optional_governance=linked_option_template("governance_bodies","optional_id","optional_governance","Optional board","select","sql03-optional-governance",required=False)
assert_choice_readback(stage_choice(optional_governance,"optional_id",""),"optional_id","")
assert stage_choice(optional_governance,"optional_id",[],(400,))["code"]=="22023"
assert stage_choice(optional_governance,"optional_id","sql03-gov-other",(401,403))["code"]=="42501"
optional_agendas=linked_option_template("approved_agendas","optional_id","optional_agendas","Optional agendas","multiselect","sql03-optional-agendas",required=False)
assert_choice_readback(stage_choice(optional_agendas,"optional_id",[]),"optional_id",[])
assert stage_choice(optional_agendas,"optional_id","",(400,))["code"]=="22023"
assert stage_choice(agenda_tid,"agenda_options",[],(400,))["code"]=="23514"

static_definition={"steps":[step("step_one",[{"id":"choice_id","type":"select","label":"Optional choice","required":False,"options":["A","B"]}])]}
static_template=manage("create",{"tenant_id":tenant_id,"template_key":"sql03-optional-static","title":"Optional static choice","definition":static_definition})
static_id=static_template["template_id"]
manage("publish",{"template_id":static_id,"expected_revision":1})
assert_choice_readback(stage_choice(static_id,"choice_id",""),"choice_id","")
assert stage_choice(static_id,"choice_id","C",(400,))["code"]=="22023"
assert stage_choice(static_id,"choice_id",[],(400,))["code"]=="22023"

# A linked choice must not skip the existing uncertified-regex safety gate.
pattern_member=linked_option_template("bms_users","pattern_id","pattern_member","Pattern member","searchable-select","sql03-pattern-member",validation={"pattern":"^impossible$"})
assert stage_choice(pattern_member,"pattern_id",legacy["id"],(400,))["code"]=="23514"
pattern_board=linked_option_template("governance_bodies","pattern_id","pattern_board","Pattern board","select","sql03-pattern-board",validation={"pattern":"^impossible$"})
assert stage_choice(pattern_board,"pattern_id","sql03-gov-active",(400,))["code"]=="23514"
assert sql("select count(*) from public.convay_entity_records where entity_key='bms.meetings';",tuples=True)=="0"
print("SQL03_OPTIONAL_CHOICE_CLEAR_AND_SHAPE_PASS",flush=True)

# Unsupported template field types stay fail-closed until real upload/roster
# contracts are integrated. Browser File[] JSON-serializes as [{}]; that is not a
# storage object ID/version. Participants use the separate canonical child path.
file_field={"id":"file_id","type":"file","label":"Evidence file","required":False}
file_layout={**layout_field("file_id","evidence_file"),"label":"Evidence file","uiType":"file","sqlType":"file"}
file_definition={"steps":[step("step_one",[file_field])],"approvals":{"v3_layout":{"version":3,"steps":[{"id":"step_one","title":"Details","sections":[{"id":"main","title":"Details","fields":[file_layout]}]}]}}}
file_template=manage("create",{"tenant_id":tenant_id,"template_key":"sql03-file-fail-closed","title":"File field fail-closed","definition":file_definition})
manage("publish",{"template_id":file_template["template_id"],"expected_revision":1})
assert stage_choice(file_template["template_id"],"file_id",[{}],(400,))["code"]=="23514"

participant_field={"id":"participant_id","type":"participants","label":"Participants","required":False}
participant_context_fields=[participant_field,
    {"id":"meeting_date","type":"date","label":"Meeting date","required":False},
    {"id":"committee","type":"text","label":"Committee","required":False},
    {"id":"allow_proxy_attendance","type":"checkbox","label":"Allow proxy","required":False},
    {"id":"proxy_cutoff_hours","type":"number","label":"Proxy cutoff","required":False}]
participant_definition={"steps":[step("step_one",participant_context_fields)]}
participant_template=manage("create",{"tenant_id":tenant_id,"template_key":"sql03-participant-fail-closed","title":"Participant field fail-closed","definition":participant_definition})
manage("publish",{"template_id":participant_template["template_id"],"expected_revision":1})
assert stage_choice(participant_template["template_id"],"participant_id",'[{"user_id":"00000000-0000-4000-8000-000000000001","user_name":"Unverified label"}]',(400,))["code"]=="23514"
assert sql("select count(*) from public.convay_entity_records where entity_key='bms.meetings';",tuples=True)=="0"
print("SQL03_UNSUPPORTED_FILE_AND_PARTICIPANT_VALUES_FAIL_CLOSED_PASS",flush=True)
# SQL04: exercise the real staged RPC with an authenticated company actor.
def roster_link(uid, **patch):
    return {"id":"draft-"+uid,"user_id":uid,"user_name":"Display only",
            "user_designation":"","org_path":"","member_category":"quorum",
            "participant_type":"Member","is_required":True,"attendance_requirement":"Mandatory",
            "voting_eligible":True,"quorum_eligible":True,"allow_proxy":False,
            "selection_sources":[{"type":"individual","source_id":uid,"source_label":"Individual"}],**patch}
def roster_value(rows):
    return json.dumps(rows,separators=(",",":"))
def roster_values(rows,overrides=None):
    values={"participant_id":roster_value(rows),"meeting_date":"2026-12-01",
            "committee":"sql03-gov-active","allow_proxy_attendance":False}
    values.update(overrides or {})
    return values
def stage_roster(rows,expected=(200,),partial=False,context=None):
    payload={"request_id":rid(),"template_id":participant_template["template_id"],
             "template_revision":1,"meeting_title":"Participant roster",
             "values":roster_values(rows,context)}
    if partial: payload.update({"wizard_step_id":"step_one","partial_save":True})
    return rpc("convay_company_meeting_drafts",lt,{"p_action":"create","p_tenant_id":tenant_id,"p_payload":payload},expected)
member=roster_link(legacy["id"],selection_sources=[{"type":"quorum","source_id":"sql03-gov-active","source_label":"Board"}])
assert_choice_readback(stage_roster([member]),"participant_id",roster_value([member]),roster_values([member]))
assert_choice_readback(stage_roster([],partial=True),"participant_id","[]",roster_values([]))
observer=roster_link(root["id"],member_category="general",participant_type="Observer",
    is_required=False,attendance_requirement="Optional",voting_eligible=False,quorum_eligible=False)
assert_choice_readback(stage_roster([member,observer]),"participant_id",roster_value([member,observer]),roster_values([member,observer]))
proxy=roster_link(legacy["id"],allow_proxy=True,selection_sources=[{"type":"quorum","source_id":"sql03-gov-active","source_label":"Board"}])
assert stage_roster([proxy],(400,))["code"]=="23514"
assert stage_roster([proxy],context={"allow_proxy_attendance":True,"proxy_cutoff_hours":24})["meeting_activation_enabled"] is False
assert stage_roster([member],(400,),context={"allow_proxy_attendance":"true"})["code"]=="23514"
for rows in [[member,member],
             [{**member,"is_required":False,"attendance_requirement":"Optional"}],
             [member,{**observer,"voting_eligible":True}],
             [{**member,"member_category":"general"}],
             [{**member,"allow_proxy":"true"}],[{**member,"quorum_eligible":"true"}],
             [{**member,"selection_sources":[{"type":"individual","source_id":root["id"],"source_label":"Forged identity"}]}],
             [{**member,"selection_sources":[{"type":"invented","source_id":legacy["id"],"source_label":"Unknown source"}]}],
             [{**member,"selection_sources":[*member["selection_sources"],*member["selection_sources"]]}],
             [{**member,"participant_type":"Unknown"}]]:
    assert stage_roster(rows,(400,))["code"]=="23514"
assert stage_roster([roster_link(outsider["id"])],(401,403))["code"]=="42501"
assert stage_roster([{**member,"selection_sources":[{"type":"individual","source_id":legacy["id"],"source_label":"Individual"}]}],(401,403))["code"]=="42501"
assert stage_roster([roster_link(rid())],(401,403))["code"]=="42501"
# This exact actor was revoked by the real RPC in the earlier linked-member test.
# Preserve the denial and verify the durable state rather than revoking twice.
assert sql(f"select membership_state from convay_private.tenant_memberships where tenant_id='{tenant_id}' and user_id='{outsider['id']}';",tuples=True)=="revoked"
assert stage_roster([roster_link(outsider["id"])],(401,403))["code"]=="42501"
assert sql("select count(*) from public.convay_entity_records where entity_key='bms.meetings';",tuples=True)=="0"
print("SQL04_STAGED_ROSTER_IDENTITY_ATTENDANCE_PROXY_REVOCATION_PASS",flush=True)

# Concurrent staged roster edits use the existing per-draft revision boundary:
# exactly one writer may advance revision 1, and readback must equal its payload.
concurrent_create=rpc("convay_company_meeting_drafts",lt,{"p_action":"create","p_tenant_id":tenant_id,
    "p_payload":{"request_id":rid(),"template_id":participant_template["template_id"],
      "template_revision":1,"meeting_title":"Concurrent roster fixture",
      "values":roster_values([member])}})
concurrent_id=concurrent_create["draft_id"]
winner_a=[member]
winner_b=[member,observer]
# PostgREST reports the intentional SQLSTATE 40001 stale-revision conflict as HTTP 500.
# Accept that transport status, then assert one SQLSTATE 40001 and one exact revision-2 winner.
def update_roster_concurrently(rows):
    return rpc("convay_company_draft_lifecycle",lt,{"p_action":"update","p_tenant_id":tenant_id,
        "p_payload":{"request_id":rid(),"draft_id":concurrent_id,"expected_revision":1,
          "meeting_title":"Concurrent roster fixture","values":roster_values(rows)}},
        expected=(200,400,409,500))
with ThreadPoolExecutor(max_workers=2) as pool:
    concurrent_results=list(pool.map(update_roster_concurrently,[winner_a,winner_b]))
successes=[r for r in concurrent_results if r.get("action")=="update" and r.get("edit_revision")==2]
conflicts=[r for r in concurrent_results if r.get("code")=="40001"]
assert len(successes)==1 and len(conflicts)==1, concurrent_results
stored=rpc("convay_company_draft_lifecycle",lt,{"p_action":"read","p_tenant_id":tenant_id,
    "p_payload":{"draft_id":concurrent_id}})["draft"]
assert stored["edit_revision"]==2
assert stored["values"] in [roster_values(winner_a),
                             roster_values(winner_b)], (stored["values"], roster_values(winner_a), roster_values(winner_b))
assert sql("select count(*) from public.convay_entity_records where entity_key='bms.meetings';",tuples=True)=="0"
print("SQL04_CONCURRENT_ROSTER_REVISION_AND_EXACT_READBACK_PASS",flush=True)

# SQL03 file integration: a pre-existing ACTIVE synthetic tenant snapshot in
# the isolated replay database only; never activate the provisioning fixture.
# Seed document/version metadata using the same restore-fixture convention as
# the governance fixtures. Every Storage byte upload/read uses genuine HTTP
# with an authenticated user and all production RLS policies/triggers enabled.
file_tenant=rid()
doc_id="sql03-doc-"+rid()
doc_version="sql03-version-"+rid()
other_doc="sql03-other-"+rid()
object_path=f"{doc_id}/{doc_version}/original/{rid()}"
content_id=f"file:{doc_id}:{doc_version}"
sql(f"""
BEGIN;
INSERT INTO convay_private.tenants(id,display_name,lifecycle_state)
VALUES ('{file_tenant}','SQL03 active snapshot fixture','active');
INSERT INTO convay_private.tenant_memberships(tenant_id,user_id,membership_role,membership_state)
VALUES ('{file_tenant}','{root['id']}','tenant_admin','active');
SET LOCAL session_replication_role=replica;
INSERT INTO public.convay_entity_records(entity_key,record_id,payload,tenant_id,created_by,updated_by)
VALUES
 ('bms.documents','{doc_id}', '{{"id":"{doc_id}","doc_id":"{doc_id}","confidentiality":"Private","approval_status":"Draft"}}','{file_tenant}','{root['id']}','{root['id']}'),
 ('bms.docversions','{doc_version}', '{{"id":"{doc_version}","version_id":"{doc_version}","document_id":"{doc_id}"}}','{file_tenant}','{root['id']}','{root['id']}'),
 ('bms.documents','{other_doc}', '{{"id":"{other_doc}","doc_id":"{other_doc}","confidentiality":"Private"}}','{second_id}','{outsider['id']}','{outsider['id']}');
-- The fixture bypasses unrelated tenant-claim triggers; seed the exact Draft
-- origin that the normal post-insert retention trigger would record.
INSERT INTO convay_private.retention_record_origins(tenant_id,entity_key,record_id,draft_deletable,draft_parent_id)
VALUES ('{file_tenant}','bms.documents','{doc_id}',true,NULL);
COMMIT;
""")
file_bytes=b"Convay isolated document bytes"
def storage_http(path,token,data=None,method=None,expected=(200,201),service_call=False):
    headers={"apikey":service if service_call else anon,"Authorization":"Bearer "+token}
    if data is not None: headers["Content-Type"]="application/json" if method=="DELETE" else "text/plain"
    req=Request(base+"/storage/v1/"+path,data,headers,method=method)
    try:
        with urlopen(req,timeout=30) as response:
            status,raw=response.status,response.read()
    except HTTPError as exc:
        status,raw=exc.code,exc.read()
    if status not in expected:
        detail=raw.decode("utf-8","replace").replace("\\n"," ")[:240]
        raise AssertionError(f"Unexpected Storage HTTP status {status}: {detail}")
    return raw
storage_http("object/convay-documents/"+object_path,rt,file_bytes,"POST")
assert storage_http("object/authenticated/convay-documents/"+object_path,rt)==file_bytes
storage_http("object/authenticated/convay-documents/"+object_path,lt,expected=(400,401,403,404))
call("/rest/v1/convay_document_content",rt,{"id":content_id,"document_id":doc_id,
    "version_id":doc_version,"content_type":"original_file","storage_path":object_path,
    "mime_type":"text/plain","file_name":"fixture.txt","size":len(file_bytes)},method="POST")
def file_ref(token,tenant,document,version,expected=(200,)):
    return rpc("convay_read_staged_file_reference",token,{"p_tenant_id":tenant,
       "p_document_id":document,"p_version_id":version},expected)
for attempt in range(30):
    if "/rpc/convay_read_staged_file_reference" in call("/rest/v1/",rt).get("paths",{}):
        break
    if attempt==29: raise AssertionError("File reference RPC schema cache not ready")
    time.sleep(1)
ref=file_ref(rt,file_tenant,doc_id,doc_version)
assert ref["content_id"]==content_id and ref["storage_path"]==object_path and ref["storage_version"]
assert file_ref(rt,tenant_id,doc_id,doc_version,(401,403))["code"]=="42501"
assert file_ref(lt,file_tenant,doc_id,doc_version,(401,403))["code"]=="42501"
assert file_ref(rt,file_tenant,other_doc,doc_version,(401,403))["code"]=="42501"
assert file_ref(rt,file_tenant,doc_id,"latest",(400,))["code"]=="23514"
def file_manage(action,payload):
    return rpc("convay_meeting_template_manage",rt,{"p_action":action,"p_payload":{"request_id":rid(),**payload}})
ft=file_manage("create",{"tenant_id":file_tenant,"template_key":"sql03-file-verified","title":"Verified file","definition":file_definition})
file_manage("publish",{"template_id":ft["template_id"],"expected_revision":1})
def file_stage(values,expected=(200,),request=None):
    return rpc("convay_company_meeting_drafts",rt,{"p_action":"create","p_tenant_id":file_tenant,
       "p_payload":{"request_id":request or rid(),"template_id":ft["template_id"],"template_revision":1,
                    "meeting_title":"Verified file draft","values":{"file_id":values}}},expected)
frid=rid()
fr=file_stage([ref],request=frid)
assert file_stage([ref],request=frid)==fr
read=rpc("convay_company_draft_lifecycle",rt,{"p_action":"read","p_tenant_id":file_tenant,
   "p_payload":{"draft_id":fr["draft_id"]}})["draft"]
assert read["values"]=={"file_id":[ref]}
assert file_stage([])["meeting_activation_enabled"] is False
for bad in [[{}],[ref,ref],[{**ref,"storage_version":"stale"}],[{**ref,"storage_path":"other"}],
            [{**ref,"size":1}],[ref]*6]:
    assert file_stage(bad,(400,))["code"]=="23514"
# Replacing content metadata cannot certify different bytes/size.
call("/rest/v1/convay_document_content?id=eq."+content_id,rt,{"size":1},method="PATCH")
assert file_stage([ref],(400,))["code"]=="23514"
call("/rest/v1/convay_document_content?id=eq."+content_id,rt,{"size":len(file_bytes)},method="PATCH")
# Delete the actual private Storage object using the same authenticated actor.
storage_http("object/convay-documents",service,json.dumps({"prefixes":[object_path]}).encode(),"DELETE",expected=(200,),service_call=True)
assert file_stage([ref],(401,403))["code"]=="42501"
assert sql("select lifecycle_state from convay_private.tenants where id='"+tenant_id+"';",tuples=True)=="provisioning"
assert sql("select count(*) from public.convay_entity_records where entity_key='bms.meetings';",tuples=True)=="0"
print("SQL03_FILE_VERSION_STORAGE_AUTH_REST_PASS",flush=True)

# SQL04 source authority, leadership and availability. Existing concurrent
# roster and file tests retained; no provisioning tenant activation.
assert stage_roster([{**member,"selection_sources":[]}],(400,))["code"]=="23514"
role_fields=[{"id":"participant_id","type":"participants","label":"Participants","required":True},
 {"id":"meeting_date","type":"date","label":"Meeting date","required":True},
 {"id":"committee","type":"text","label":"Committee","required":True},
 {"id":"chairperson","type":"text","label":"Chairperson","required":True},
 {"id":"secretary","type":"text","label":"Secretary","required":True},
 {"id":"organizer","type":"text","label":"Organizer","required":True},
 {"id":"allow_proxy_attendance","type":"checkbox","label":"Allow proxy","required":True},
 {"id":"proxy_cutoff_hours","type":"number","label":"Proxy cutoff","required":False}]
role_template=manage("create",{"tenant_id":tenant_id,"template_key":"sql04-leadership","title":"Leadership roster","definition":{"steps":[step("step_one",role_fields)]}})
manage("publish",{"template_id":role_template["template_id"],"expected_revision":1})
def role_stage(rows,expected=(200,),partial=False,**patch):
    payload={"request_id":rid(),"template_id":role_template["template_id"],"template_revision":1,
      "meeting_title":"Leadership roster draft","values":{"participant_id":roster_value(rows),
      "meeting_date":"2026-12-01","committee":"sql03-gov-active",
      "chairperson":legacy["id"],"secretary":legacy["id"],"organizer":legacy["id"],
      "allow_proxy_attendance":True,"proxy_cutoff_hours":24,**patch}}
    if partial: payload.update({"wizard_step_id":"step_one","partial_save":True})
    return rpc("convay_company_meeting_drafts",lt,{"p_action":"create","p_tenant_id":tenant_id,"p_payload":payload},expected)
leader={**member,"participant_type":"Chairperson"}
assert role_stage([leader])["meeting_activation_enabled"] is False
assert role_stage([member],(400,))["code"]=="23514"
assert role_stage([leader],(400,),proxy_cutoff_hours=169)["code"]=="23514"
assert role_stage([],partial=True)["meeting_activation_enabled"] is False
gov_fields=[{"id":"participant_id","type":"participants","label":"Participants","required":True},
 {"id":"meeting_date","type":"date","label":"Meeting date","required":True},
 {"id":"committee","type":"text","label":"Committee","required":True}]
gov_template=manage("create",{"tenant_id":tenant_id,"template_key":"sql04-roster-governance","title":"Governance roster","definition":{"steps":[step("step_one",gov_fields)]}})
manage("publish",{"template_id":gov_template["template_id"],"expected_revision":1})

gov_member={**member,"selection_sources":[{"type":"quorum","source_id":"sql03-gov-active","source_label":"Board"}]}
def gov_roster(row,day="2026-12-01",expected=(200,)):
    rows=row if isinstance(row,list) else [row]
    return rpc("convay_company_meeting_drafts",lt,{"p_action":"create","p_tenant_id":tenant_id,"p_payload":{
       "request_id":rid(),"template_id":gov_template["template_id"],"template_revision":1,"meeting_title":"Governance roster",
       "values":{"participant_id":roster_value(rows),"meeting_date":day,"committee":"sql03-gov-active"}}},expected)
assert gov_roster(gov_member)["meeting_activation_enabled"] is False
general_member=roster_link(root["id"],member_category="general",is_required=False,
    attendance_requirement="Optional",voting_eligible=True,quorum_eligible=False,
    selection_sources=[{"type":"general","source_id":"sql03-gov-active","source_label":"Board"}])
assert gov_roster([gov_member,general_member])["meeting_activation_enabled"] is False
sql("BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.convay_entity_records SET payload=jsonb_set(payload,'{is_voting_member}','false'::jsonb) WHERE entity_key='bms.governance_memberships' AND record_id='sql04-effective-member'; COMMIT;")
assert gov_roster(gov_member,expected=(401,403))["code"]=="42501"
sql("BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.convay_entity_records SET payload=jsonb_set(payload,'{is_voting_member}','true'::jsonb) WHERE entity_key='bms.governance_memberships' AND record_id='sql04-effective-member'; COMMIT;")
sql("BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.convay_entity_records SET payload=jsonb_set(payload,'{counts_for_quorum}','false'::jsonb) WHERE entity_key='bms.governance_memberships' AND record_id='sql04-effective-member'; COMMIT;")
assert gov_roster(gov_member,expected=(401,403))["code"]=="42501"
sql("BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.convay_entity_records SET payload=jsonb_set(payload,'{counts_for_quorum}','true'::jsonb) WHERE entity_key='bms.governance_memberships' AND record_id='sql04-effective-member'; COMMIT;")
sql("BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.convay_entity_records SET payload=jsonb_set(payload,'{status}','\"inactive\"'::jsonb) WHERE entity_key='bms.governance_memberships' AND record_id='sql04-effective-member'; COMMIT;")
assert gov_roster(gov_member,expected=(401,403))["code"]=="42501"
sql("BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.convay_entity_records SET payload=jsonb_set(payload,'{status}','\"active\"'::jsonb) WHERE entity_key='bms.governance_memberships' AND record_id='sql04-effective-member'; COMMIT;")
assert gov_roster(gov_member,"2027-01-01",(401,403))["code"]=="42501"
assert gov_roster({**gov_member,"selection_sources":[{"type":"general","source_id":"sql03-gov-active","source_label":"Wrong category"}]},expected=(401,403))["code"]=="42501"
def availability(token,tenant,users,day="2026-12-01",start="10:30",end="11:30",expected=(200,),exclude=None):
    return rpc("convay_read_participant_availability",token,{"p_tenant_id":tenant,
        "p_user_ids":users,"p_meeting_date":day,"p_start_time":start,"p_end_time":end,
        "p_time_zone":"Asia/Dhaka (GMT+6)","p_exclude_meeting_id":exclude},expected)
assert availability(lt,tenant_id,[legacy["id"]])["participants"][0]["state"]=="no_known_conflict"
assert availability(lt,tenant_id,[outsider["id"]],expected=(401,403))["code"]=="42501"
assert availability(lt,tenant_id,[legacy["id"]],start="12:00",end="11:00",expected=(400,))["code"]=="22023"
sql(f"""
BEGIN;
SET LOCAL session_replication_role=replica;
INSERT INTO public.convay_entity_records(entity_key,record_id,payload,tenant_id,created_by,updated_by)
VALUES ('bms.meetings','sql04-scheduled-snapshot',
 '{{"id":"sql04-scheduled-snapshot","meeting_id":"sql04-scheduled-snapshot","approval_status":"Scheduled","meeting_date":"2026-12-01","start_time":"10:00","end_time":"11:00","time_zone":"Asia/Dhaka (GMT+6)"}}',
 '{file_tenant}','{root['id']}','{root['id']}'),
 ('bms.meetingParticipantLinks','sql04-scheduled-link',
 '{{"id":"sql04-scheduled-link","meeting_id":"sql04-scheduled-snapshot","user_id":"{root['id']}"}}',
 '{file_tenant}','{root['id']}','{root['id']}');
COMMIT;
""")
assert availability(rt,file_tenant,[root["id"]])["participants"][0]["state"]=="conflict"
assert availability(rt,file_tenant,[root["id"]],start="11:00",end="12:00")["participants"][0]["state"]=="no_known_conflict"
assert availability(rt,file_tenant,[root["id"]],exclude="sql04-scheduled-snapshot")["participants"][0]["state"]=="no_known_conflict"
assert availability(rt,file_tenant,[root["id"]])["external_calendar_verified"] is False
sql("BEGIN; SET LOCAL session_replication_role=replica; DELETE FROM public.convay_entity_records WHERE record_id IN ('sql04-scheduled-link','sql04-scheduled-snapshot'); COMMIT;")
print("SQL04_ROSTER_PROVENANCE_LEADERSHIP_PROXY_AVAILABILITY_PASS",flush=True)





# SQL-01 is independent of template metadata; install it only after SQL-03
# staged-draft checks finish, then verify the RPC against the same local database.
hosted_template["submission_apply_or_verify"](migrations, sql, ROOT)
sql("NOTIFY pgrst,'reload schema';")
for attempt in range(30):
    if "/rpc/convay_apply_meeting_submission" in call("/rest/v1/",rt).get("paths",{}):
        break
    if attempt==29:
        raise AssertionError("Composed SQL-01 RPC schema cache not ready")
    time.sleep(1)

# Combined SQL-01/02/03 boundary: published revision metadata and exact staged
# values survive newer template revisions. A provisioning-only tenant must not
# be activated through the submission RPC; denied write leaves no receipt/root.
old_draft = resume()
original = rpc("convay_meeting_template_manage",lt,{"p_action":"read","p_payload":{"template_id":tid,"revision":1}})["template"]
assert original["title"] == "Runtime template" and original["state"] == "published"
revised = manage("revise",{"template_id":tid,"expected_revision":1,"title":"Runtime template v2","definition":original["definition"]})
assert revised["revision"] == 2
manage("publish",{"template_id":tid,"expected_revision":2})
assert rpc("convay_meeting_template_manage",lt,{"p_action":"read","p_payload":{"template_id":tid,"revision":1}})["template"]["title"] == "Runtime template"
assert resume() == old_draft
# Ensure exact failure atomicity for the earlier malformed file input.
staging_before=sql("select count(*) from convay_private.company_meeting_draft_staging;",tuples=True)
receipts_before=sql("select count(*) from convay_private.tenant_meeting_draft_receipts;",tuples=True)
rejected=stage_choice(file_template["template_id"],"file_id",[{}],(400,))
assert rejected["code"]=="23514", rejected.get("code")
assert sql("select count(*) from convay_private.company_meeting_draft_staging;",tuples=True)==staging_before
assert sql("select count(*) from convay_private.tenant_meeting_draft_receipts;",tuples=True)==receipts_before
valid_request_id=rid()
valid_meeting_id="sql01-combined-"+rid()
valid_child_id=valid_meeting_id+"-LNK001"
valid_ops=[
    {"entity_key":"bms.meetings","action":"create","payload":{"id":valid_meeting_id,"meeting_id":valid_meeting_id,"meeting_title":"Combined SQL01 meeting","approval_status":"Draft","request_id":valid_request_id}},
    {"entity_key":"bms.meetingParticipantLinks","action":"create","payload":{"id":valid_child_id,"meeting_id":valid_meeting_id,"user_id":root["id"],"participant_type":"Organizer"}}
]
assert rpc("convay_read_meeting_submission_batch",rt,{"p_request_id":valid_request_id})["state"]=="not_found"
accepted=rpc("convay_apply_meeting_submission",rt,{"p_request_id":valid_request_id,"p_tenant_id":None,"p_ops":valid_ops})
assert accepted["state"]=="committed" and accepted["replayed"] is False
assert accepted["record_id"]==valid_meeting_id and accepted["batch_size"]==2
assert accepted["meeting_id"]==valid_meeting_id
replayed=rpc("convay_apply_meeting_submission",rt,{"p_request_id":valid_request_id,"p_tenant_id":None,"p_ops":valid_ops})
assert replayed["state"]=="committed" and replayed["replayed"] is True
recovered=rpc("convay_read_meeting_submission_batch",rt,{"p_request_id":valid_request_id})
assert recovered["state"]=="committed" and recovered["child_refs"]==accepted["child_refs"]
assert sql("select count(*) from public.convay_entity_records where entity_key='bms.meetings' and record_id='"+valid_meeting_id+"';",tuples=True)=="1"
assert sql("select count(*) from public.convay_entity_records where entity_key='bms.meetingParticipantLinks' and record_id='"+valid_child_id+"';",tuples=True)=="1"

request_id=rid()
meeting_id="sql-combined-"+rid()
ops=[{"entity_key":"bms.meetings","action":"create","payload":{"id":meeting_id,"meeting_id":meeting_id,"meeting_title":"Combined provisioned tenant","approval_status":"Draft","request_id":request_id}}]
assert rpc("convay_read_meeting_submission_batch",rt,{"p_request_id":request_id})["state"]=="not_found"
denied=rpc("convay_apply_meeting_submission",rt,{"p_request_id":request_id,"p_tenant_id":tenant_id,"p_ops":ops},(401,403))
assert denied["code"]=="42501", denied.get("code")
assert rpc("convay_read_meeting_submission_batch",rt,{"p_request_id":request_id})["state"]=="not_found"
assert sql("select count(*) from public.convay_entity_records where entity_key='bms.meetings' and record_id='"+meeting_id+"';",tuples=True)=="0"
assert sql("select count(*) from public.convay_entity_records where entity_key='bms.meetings';",tuples=True)=="1"
assert resume()==old_draft
print("SQL01_SQL02_SQL03_COMPOSED_AUTH_REST_PASS",flush=True)


# Batch A/B: canonical meeting/links/participant/RSVP created using real Auth/REST
# and the preserved SQL01 exact-batch path. Tenant activation remains OFF.
hosted_template["batch_apply_or_verify"](migrations, sql, ROOT, "convay_premeeting_batch")
sql("NOTIFY pgrst,'reload schema';")
for attempt in range(30):
    if "/rpc/convay_premeeting_manage" in call("/rest/v1/",rt).get("paths",{}): break
    if attempt==29: raise AssertionError("Pre-meeting RPC schema cache not ready")
    time.sleep(1)
bulk_id="sql-bulk-"+rid()
bulk_request=rid()
bulk_user=root["id"]
bulk_link=bulk_id+"-LNK001"
bulk_person=bulk_id+"-P001"
bulk_rsvp=bulk_id+"-RSV001"
future_day=sql("select (current_date+30)::text;",tuples=True)
source_json=json.dumps([{"type":"individual","source_id":bulk_user,"source_label":"Individual"}],separators=(",",":"))
bulk_ops=[
 {"entity_key":"bms.meetings","action":"create","payload":{"id":bulk_id,"meeting_id":bulk_id,
   "meeting_title":"Bulk canonical scheduled fixture","approval_status":"Scheduled","request_id":bulk_request,
   "meeting_date":future_day,"start_time":"10:00","end_time":"11:00","time_zone":"Asia/Dhaka (GMT+6)",
   "rsvp_deadline":future_day,"organizer_user_id":bulk_user}},
 {"entity_key":"bms.meetingParticipantLinks","action":"create","payload":{"id":bulk_link,"meeting_id":bulk_id,"user_id":bulk_user,
   "participant_type":"Organizer","member_category":"quorum","selection_source_type":"individual",
   "selection_source_id":bulk_user,"selection_sources_json":source_json,"is_required":True,
   "attendance_requirement":"Mandatory","quorum_eligible":True,"voting_eligible":True,"invitation_status":"pending"}},
 {"entity_key":"bms.participants","action":"create","payload":{"id":bulk_person,"participant_id":bulk_person,"meeting_id":bulk_id,
   "user_id":bulk_user,"role":"Organizer","attendance_requirement":"Mandatory","quorum_eligible":"Yes","voting_eligible":"Yes",
   "rsvp_status":"Pending","attendance_status":"Not Yet"}},
 {"entity_key":"bms.rsvp","action":"create","payload":{"id":bulk_rsvp,"rsvp_id":bulk_rsvp,"meeting_id":bulk_id,
   "participant_id":bulk_person,"response":"Pending","response_date":"","decline_reason":""}}
]
def bulk_apply(request,ops,expected=(200,)):
    return rpc("convay_apply_meeting_submission",rt,{"p_request_id":request,"p_tenant_id":None,"p_ops":ops},expected)
bulk_ack=bulk_apply(bulk_request,bulk_ops)
assert bulk_ack["state"]=="committed" and bulk_ack["batch_size"]==4
assert bulk_apply(bulk_request,bulk_ops)["replayed"] is True
def bulk_roster(token=rt,tenant=None,expected=(200,)):
    return rpc("convay_read_premeeting_roster",token,{"p_tenant_id":tenant,"p_record_id":bulk_id},expected)
bulk_snapshot=bulk_roster()
assert bulk_snapshot["status"]=="Scheduled" and len(bulk_snapshot["participants"])==1
bulk_revision=bulk_snapshot["revision"]
assert bulk_snapshot["participants"][0]["rsvp_id"]==bulk_rsvp
assert bulk_roster()==bulk_snapshot
assert bulk_roster(lt,None,(401,403))["code"]=="42501"
assert bulk_roster(rt,file_tenant,(401,403))["code"]=="42501"
print("BATCH_A_CANONICAL_SCHEDULED_ROSTER_AND_EXACT_REPLAY_PASS",flush=True)
def pre(action,payload=None,request=None,token=rt,tenant=None,expected=(200,)):
    return rpc("convay_premeeting_manage",token,{"p_action":action,"p_tenant_id":tenant,"p_record_id":bulk_id,
       "p_request_id":request,"p_payload":payload or {}},expected)
inv_intent={"meeting_revision":bulk_revision,"user_ids":[bulk_user]}
inv_req=rid()
queued=pre("queue",inv_intent,inv_req)
assert queued["provider_configured"] is False and queued["items"][0]["state"]=="queued"
outbox_id=queued["items"][0]["id"]
assert pre("queue",inv_intent,inv_req)["replayed"] is True
assert pre("queue",inv_intent,rid())["items"][0]["id"]==outbox_id
assert pre("queue",{"meeting_revision":bulk_revision,"user_ids":[bulk_user,bulk_user]},rid(),expected=(400,))["code"]=="22023"
assert pre("queue",{"meeting_revision":bulk_revision,"user_ids":[bulk_user,rid()]},rid(),expected=(401,403))["code"]=="42501"
assert pre("queue",{"meeting_revision":bulk_revision+1,"user_ids":[bulk_user]},rid(),expected=(409,400,500))["code"]=="40001"
assert pre("queue",inv_intent,rid(),tenant=file_tenant,expected=(401,403))["code"]=="42501"
assert pre("read_invitations")["items"][0]["state"]=="queued"
assert sql("select count(*) from convay_private.meeting_invitation_outbox;",tuples=True)=="1"
def worker(action,payload,provider="isolated-adapter",token=service,expected=(200,)):
    return call("/rest/v1/rpc/convay_premeeting_delivery_worker",token,{"p_action":action,"p_provider":provider,"p_payload":payload},expected=expected,service_call=token==service)
assert worker("claim",{},expected=(401,403))["code"]=="42501"
assert pre("respond",{"meeting_revision":bulk_revision,"rsvp_revision":1,"response":"Accepted"},rid(),expected=(401,403))["code"]=="42501"
assert sql("select count(*) from convay_private.meeting_invitation_adapters;",tuples=True)=="0"
# Test-only adapter contract fixture, no network, real provider, or claimed delivery.
# This exercise proves service-role boundary, lease, explicit failure/retry and
# provider event idempotency. Production remains unconfigured.
sql("insert into convay_private.meeting_invitation_adapters(provider_key,enabled) values ('isolated-adapter',true);")
assert worker("claim",{},token=rt,expected=(401,403))["code"]=="42501"
claim=worker("claim",{})
assert claim["state"]=="dispatching" and claim["id"]==outbox_id and claim["recipient_email"]==root["email"]
assert worker("claim",{})["state"]=="empty"
failure=worker("settle",{"id":outbox_id,"lease_id":claim["lease_id"],"state":"failed","failure_code":"test_definite_failure"})
assert failure["state"]=="failed"
retry_req=rid()
retried=pre("retry",{"meeting_revision":bulk_revision,"outbox_id":outbox_id,"revision":failure["revision"]},retry_req)
assert retried["state"]=="queued"
assert pre("retry",{"meeting_revision":bulk_revision,"outbox_id":outbox_id,"revision":failure["revision"]},retry_req)["replayed"] is True
claim2=worker("claim",{})
assert claim2["provider_idempotency_key"]!=claim["provider_idempotency_key"]
assert worker("settle",{"id":outbox_id,"lease_id":claim["lease_id"],"state":"sent","provider_message_id":"wrong"},expected=(401,403))["code"]=="42501"
settle_intent={"id":outbox_id,"lease_id":claim2["lease_id"],"state":"sent","provider_message_id":"isolated-message-1"}
assert worker("settle",settle_intent)["state"]=="sent"
assert worker("settle",settle_intent)["replayed"] is True
callback={"id":outbox_id,"state":"delivered","provider_message_id":"isolated-message-1","provider_event_id":"isolated-event-1"}
assert worker("callback",callback)["state"]=="delivered"
assert worker("callback",callback)["replayed"] is True
sql("delete from convay_private.meeting_invitation_adapters where provider_key='isolated-adapter';")
assert pre("read_invitations")["provider_configured"] is False
print("BATCH_B_SQL05_DURABLE_OUTBOX_RETRY_ADAPTER_FIXTURE_PASS",flush=True)
response_intent={"meeting_revision":bulk_revision,"rsvp_revision":1,"response":"Accepted"}
rsvp_req=rid()
assert pre("respond",{**response_intent,"user_id":rid()},rid(),expected=(401,403))["code"]=="42501"
response=pre("respond",response_intent,rsvp_req)
assert response["response"]=="Accepted" and response["rsvp_revision"]==2
assert pre("respond",response_intent,rsvp_req)["replayed"] is True
assert pre("read_my_rsvp")["response"]=="Accepted"
assert bulk_roster()["participants"][0]["response"]=="Accepted"
assert pre("respond",response_intent,rid(),expected=(400,409,500))["code"]=="40001"
assert pre("respond",{"meeting_revision":bulk_revision,"rsvp_revision":2,"response":"Declined","decline_reason":"Unavailable"},rid())["response"]=="Declined"
assert pre("read_my_rsvp")["rsvp_revision"]==3
assert pre("respond",{"meeting_revision":bulk_revision,"rsvp_revision":3,"response":"Pending"},rid(),expected=(400,))["code"]=="23514"
assert pre("read_my_rsvp",token=lt,expected=(401,403))["code"]=="42501"
print("BATCH_B_SQL06_AUTH_RSVP_REVISIONS_EXACT_READBACK_PASS",flush=True)

# Batch A: active restored tenant fixture. Test real authenticated scheduling
# updates under the existing tenant-insert activation guard; do not enable it.
tenant_meeting="sql-bulk-tenant-"+rid()
tenant_board="sql-bulk-gov-"+rid()
tenant_membership="sql-bulk-member-"+rid()
tenant_source=json.dumps([{"type":"quorum","source_id":tenant_board,"source_label":"Board"}],separators=(",",":"))
tenant_payloads=[
 ("bms.govbodies",tenant_board,{"id":tenant_board,"body_id":tenant_board,"body_name":"Bulk Tenant Board","status":"Active"}),
 ("bms.governance_memberships",tenant_membership,{"id":tenant_membership,"gov_body_id":tenant_board,"user_id":bulk_user,"membership_role":"member",
  "status":"active","counts_for_quorum":True,"is_voting_member":True,"start_date":"2020-01-01","end_date":"2099-12-31"}),
 ("bms.meetings",tenant_meeting,{"id":tenant_meeting,"meeting_id":tenant_meeting,"meeting_title":"Existing tenant approved fixture",
  "approval_status":"Approved","require_pre_schedule_signoff":True,"meeting_date":future_day,"start_time":"12:00","end_time":"13:00",
  "time_zone":"Asia/Dhaka (GMT+6)","committee":tenant_board,"chairperson_user_id":bulk_user,"secretary_user_id":bulk_user,
  "organizer_user_id":bulk_user,"allow_proxy_attendance":False}),
 ("bms.meetingParticipantLinks",tenant_meeting+"-LNK001",{"id":tenant_meeting+"-LNK001","meeting_id":tenant_meeting,"user_id":bulk_user,
  "participant_type":"Chairperson","member_category":"quorum","is_required":True,"attendance_requirement":"Mandatory","quorum_eligible":True,
  "voting_eligible":True,"allow_proxy":False,"selection_source_type":"quorum","selection_source_id":tenant_board,"selection_sources_json":tenant_source}),
 ("bms.participants",tenant_meeting+"-P001",{"id":tenant_meeting+"-P001","participant_id":tenant_meeting+"-P001","meeting_id":tenant_meeting,
  "user_id":bulk_user,"role":"Chairperson","attendance_requirement":"Mandatory","quorum_eligible":"Yes","voting_eligible":"Yes","rsvp_status":"Pending"}),
 ("bms.rsvp",tenant_meeting+"-RSV001",{"id":tenant_meeting+"-RSV001","rsvp_id":tenant_meeting+"-RSV001","meeting_id":tenant_meeting,
  "participant_id":tenant_meeting+"-P001","response":"Pending","response_date":""})]
def fixture_insert(rows,scope):
    values=[]
    for entity,record,payload in rows:
        encoded=json.dumps(payload,separators=(",",":")).replace("'","''")
        values.append(f"('{entity}','{record}','{encoded}'::jsonb,{scope},'{bulk_user}','{bulk_user}')")
    sql("BEGIN; SET LOCAL session_replication_role=replica; INSERT INTO public.convay_entity_records(entity_key,record_id,payload,tenant_id,created_by,updated_by) VALUES "+",".join(values)+"; COMMIT;")
fixture_insert(tenant_payloads,"'"+file_tenant+"'")
assert rpc("convay_schedule_meeting",rt,{"p_record_id":tenant_meeting})["approval_status"]=="Scheduled"
tenant_snapshot=rpc("convay_read_premeeting_roster",rt,{"p_tenant_id":file_tenant,"p_record_id":tenant_meeting})
assert tenant_snapshot["participants"][0]["participant_type"]=="Chairperson"
assert tenant_snapshot["status"]=="Scheduled"
assert rpc("convay_read_premeeting_roster",lt,{"p_tenant_id":file_tenant,"p_record_id":tenant_meeting},(401,403))["code"]=="42501"
# Direct RSVP modification of existing tenant rows is denied even to a
# broadly privileged root user; only the scoped revisioned RPC may write.
bad=call("/rest/v1/convay_entity_records?entity_key=eq.bms.rsvp&record_id=eq."+tenant_meeting+"-RSV001",rt,
    {"payload":{**tenant_payloads[-1][2],"response":"Accepted"}},method="PATCH",expected=(401,403))
assert bad["code"]=="42501"
assert rpc("convay_read_premeeting_roster",rt,{"p_tenant_id":file_tenant,"p_record_id":tenant_meeting})==tenant_snapshot
# A persisted required sign-off cannot be removed by a Draft -> Scheduled patch.
# Recreate a separate restored draft with incomplete roster to test rollback.
denied_id="sql-bulk-signoff-"+rid()
bad_root={"id":denied_id,"meeting_id":denied_id,"meeting_title":"Required approval draft",
  "approval_status":"Draft","require_pre_schedule_signoff":True,"meeting_date":future_day,
  "start_time":"12:00","end_time":"13:00","time_zone":"Asia/Dhaka (GMT+6)","organizer_user_id":bulk_user}
fixture_insert([("bms.meetings",denied_id,bad_root)],"'"+file_tenant+"'")
assert call("/rest/v1/convay_entity_records?entity_key=eq.bms.meetings&record_id=eq."+denied_id,rt,
    {"payload":{**bad_root,"approval_status":"Scheduled","require_pre_schedule_signoff":False}},method="PATCH",expected=(400,))["code"]=="23514"
assert sql("select payload->>'approval_status' from public.convay_entity_records where record_id='"+denied_id+"';",tuples=True)=="Draft"
print("BATCH_A_EXISTING_TENANT_APPROVED_SCHEDULE_SCOPE_AND_RSVP_BYPASS_DENIAL_PASS",flush=True)

# SQL07: canonical quorum threshold, actual accepted RSVP, durable confirmation
# plus stale/denied cases. No live attendance or quorum success is claimed.
quorum_id="sql-bulk-quorum-"+rid()
fixture_insert([("bms.quorumrules",quorum_id,{"id":quorum_id,"rule_id":quorum_id,"meeting_id":bulk_id,"status":"Active",
  "rule_type":"fixed_number","minimum_members_count":1,"minimum_percentage":0,"required_roles":["Organizer"]})],"NULL")
def confirm(write=False,request=None,revision=None,roster_hash=None,token=rt,expected=(200,)):
    return rpc("convay_confirm_premeeting_roster",token,{"p_tenant_id":None,"p_record_id":bulk_id,"p_request_id":request,
      "p_expected_revision":revision,"p_expected_roster_hash":roster_hash,"p_write":write},expected)
view=confirm()
assert view["quorum"]["state"]=="not_expected" and view["quorum"]["live_quorum_verified"] is False
assert confirm(True,rid(),view["meeting_revision"],view["roster_hash"],expected=(400,))["code"]=="23514"
assert pre("respond",{"meeting_revision":bulk_revision,"rsvp_revision":3,"response":"Accepted"},rid())["response"]=="Accepted"
view=confirm()
assert view["quorum"]["state"]=="expected"
conf_req=rid()
confirmed=confirm(True,conf_req,view["meeting_revision"],view["roster_hash"])
assert confirmed["state"]=="confirmed" and confirmed["confirmation_id"]
assert confirm(True,conf_req,view["meeting_revision"],view["roster_hash"])==confirmed
assert confirm()["confirmation_id"]==confirmed["confirmation_id"]
assert confirm(True,rid(),view["meeting_revision"],"wrong",expected=(400,409,500))["code"]=="40001"
assert confirm(token=lt,expected=(401,403))["code"]=="42501"
assert pre("respond",{"meeting_revision":bulk_revision,"rsvp_revision":4,"response":"Tentative"},rid())["response"]=="Tentative"
assert confirm()["state"]=="stale"
print("BATCH_B_SQL07_QUORUM_FORECAST_CONFIRMATION_AND_STALE_EVIDENCE_PASS",flush=True)


# SQL07 distinct audited finalization, explicit reopen and direct bypass denial.
def finalize(action,tenant,record,revision=None,confirmation=None,request=None,reason=None,token=rt,expected=(200,)):
    return rpc("convay_finalize_premeeting_roster",token,{"p_action":action,"p_tenant_id":tenant,"p_record_id":record,
      "p_request_id":request,"p_expected_revision":revision,"p_confirmation_id":confirmation,"p_reason":reason},expected)
assert pre("respond",{"meeting_revision":bulk_revision,"rsvp_revision":5,"response":"Accepted"},rid())["response"]=="Accepted"
view=confirm()
final_conf=confirm(True,rid(),view["meeting_revision"],view["roster_hash"])
lock_req=rid()
locked=finalize("finalize",None,bulk_id,bulk_revision,final_conf["confirmation_id"],lock_req)
assert locked["state"]=="finalized"
assert finalize("finalize",None,bulk_id,bulk_revision,final_conf["confirmation_id"],lock_req)["replayed"] is True
assert pre("respond",{"meeting_revision":bulk_revision,"rsvp_revision":6,"response":"Tentative"},rid(),expected=(400,))["code"]=="23514"
assert finalize("reopen",None,bulk_id,bulk_revision,final_conf["confirmation_id"],rid(),expected=(400,))["code"]=="22023"
assert finalize("reopen",None,bulk_id,bulk_revision,final_conf["confirmation_id"],rid(),"Correct roster",token=lt,expected=(401,403))["code"]=="42501"
assert finalize("reopen",None,bulk_id,bulk_revision,final_conf["confirmation_id"],rid(),"Authorized correction")["state"]=="open"
assert pre("respond",{"meeting_revision":bulk_revision,"rsvp_revision":6,"response":"Tentative"},rid())["response"]=="Tentative"
assert confirm()["state"]=="stale"
print("BATCH_B_SQL07_EXPLICIT_FINALIZE_LOCK_REOPEN_AUDIT_PASS",flush=True)
# Finalize the existing restored tenant fixture through real Auth/REST,
# including adapter-only test delivery evidence and self RSVP.
def tenant_pre(action,payload=None,request=None,expected=(200,)):
    return rpc("convay_premeeting_manage",rt,{"p_action":action,"p_tenant_id":file_tenant,"p_record_id":tenant_meeting,
      "p_request_id":request,"p_payload":payload or {}},expected)
trev=tenant_snapshot["revision"]
tqueue=tenant_pre("queue",{"meeting_revision":trev,"user_ids":[bulk_user]},rid())
tid=tqueue["items"][0]["id"]
sql("insert into convay_private.meeting_invitation_adapters(provider_key,enabled) values ('isolated-adapter',true);")
tc=worker("claim",{})
assert tc["id"]==tid
assert worker("settle",{"id":tid,"lease_id":tc["lease_id"],"state":"sent","provider_message_id":"isolated-tenant-message"})["state"]=="sent"
sql("delete from convay_private.meeting_invitation_adapters where provider_key='isolated-adapter';")
assert tenant_pre("respond",{"meeting_revision":trev,"rsvp_revision":1,"response":"Accepted"},rid())["response"]=="Accepted"
tenant_quorum="sql-bulk-tenant-rule-"+rid()
fixture_insert([("bms.quorumrules",tenant_quorum,{"id":tenant_quorum,"rule_id":tenant_quorum,"meeting_id":tenant_meeting,
 "status":"Active","rule_type":"fixed_number","minimum_members_count":1,"minimum_percentage":0,"required_roles":["Chairperson"]})],"'"+file_tenant+"'")
def tenant_confirm(write=False,request=None,revision=None,roster_hash=None):
    return rpc("convay_confirm_premeeting_roster",rt,{"p_tenant_id":file_tenant,"p_record_id":tenant_meeting,
      "p_request_id":request,"p_expected_revision":revision,"p_expected_roster_hash":roster_hash,"p_write":write})
tv=tenant_confirm()
assert tv["quorum"]["state"]=="expected"
tc=tenant_confirm(True,rid(),tv["meeting_revision"],tv["roster_hash"])
assert finalize("finalize",file_tenant,tenant_meeting,trev,tc["confirmation_id"],rid())["state"]=="finalized"
print("BATCH_B_SQL07_EXISTING_TENANT_FINALIZATION_AUTH_REST_PASS",flush=True)

# SQL08: existing active-tenant approved material and pack snapshot only;
# actual authenticated HTTP Storage reupload, not a claimed provider delivery.
hosted_template["batch_apply_or_verify"](migrations, sql, ROOT, "convay_board_pack_batch")

sql("NOTIFY pgrst,'reload schema';")
for attempt in range(30):
    if "/rpc/convay_manage_meeting_pack" in call("/rest/v1/",rt).get("paths",{}): break
    if attempt==29: raise AssertionError("Board pack RPC schema cache not ready")
    time.sleep(1)
sql("BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.convay_entity_records SET payload=jsonb_set(payload,'{approval_status}','\"Approved\"'::jsonb) WHERE entity_key='bms.documents' AND record_id='"+doc_id+"'; UPDATE convay_private.retention_record_origins SET draft_deletable=false WHERE tenant_id='"+file_tenant+"' AND entity_key='bms.documents' AND record_id='"+doc_id+"'; COMMIT;")
storage_http("object/convay-documents/"+object_path,rt,file_bytes,"POST")
assert storage_http("object/authenticated/convay-documents/"+object_path,rt)==file_bytes
pack_id="sql-bulk-pack-"+rid()
pack_link="sql-bulk-pack-link-"+rid()
fixture_insert([
 ("bms.boardpacks",pack_id,{"id":pack_id,"pack_id":pack_id,"meeting_id":tenant_meeting,"related_meeting":tenant_meeting,
    "pack_title":"Isolated approved pack","approval_status":"Approved","version":"V1","ack_required":True,"review_deadline":future_day}),
 ("bms.doc.pack_links",pack_link,{"id":pack_link,"link_id":pack_link,"board_pack_id":pack_id,"document_id":doc_id,
    "linked_version_id":doc_version,"link_status":"active","sort_order":1})],"'"+file_tenant+"'")
def pack_action(action,payload=None,request=None,token=rt,tenant=file_tenant,expected=(200,)):
    return rpc("convay_manage_meeting_pack",token,{"p_action":action,"p_tenant_id":tenant,"p_pack_id":pack_id,
       "p_request_id":request,"p_payload":payload or {}},expected)
bad_pack_payload={"id":pack_id,"pack_id":pack_id,"meeting_id":tenant_meeting,"related_meeting":tenant_meeting,
    "pack_title":"Isolated approved pack","approval_status":"Published","version":"V1","ack_required":True,"review_deadline":future_day}
assert call("/rest/v1/convay_entity_records?entity_key=eq.bms.boardpacks&record_id=eq."+pack_id,rt,
    {"payload":bad_pack_payload},method="PATCH",expected=(400,))["code"]=="23514"
freeze_req=rid()
frozen=pack_action("freeze",{"expected_revision":1},freeze_req)
assert frozen["approvalStatus"]=="Published" and frozen["frozenRevision"]==2
assert pack_action("freeze",{"expected_revision":1},freeze_req)==frozen
assert pack_action("manifest",{},rid(),token=lt,expected=(401,403))["code"]=="42501"
assert pack_action("manifest",{},rid(),tenant=tenant_id,expected=(401,403))["code"]=="42501"
manifest_req=rid()
manifest=pack_action("manifest",{},manifest_req)
assert manifest["frozenRevision"]==2 and manifest["files"]==[{"documentId":doc_id,"versionId":doc_version,"fileName":"fixture.txt","sizeBytes":len(file_bytes)}]
assert pack_action("manifest",{},manifest_req)==manifest
assert pack_action("ack",{"manifest_id":manifest["manifestId"]},expected=(400,))["code"]=="23514"
assert pack_action("receipt",{"manifest_id":rid()},expected=(401,403))["code"]=="42501"
receipt=pack_action("receipt",{"manifest_id":manifest["manifestId"]})
assert receipt["authorizationOnly"] is True and pack_action("receipt",{"manifest_id":manifest["manifestId"]})==receipt
# New manager-wide preview uses the exact frozen pack and saved meeting window.
# Apply the existing readiness script before destroying any frozen Storage object.
sql((ROOT/"supabase/sql/convay_readiness_batch.sql").read_text())
sql("NOTIFY pgrst,'reload schema';")
for attempt in range(30):
    if "/rpc/convay_manage_meeting_reminders" in call("/rest/v1/",rt).get("paths",{}): break
    if attempt==29: raise AssertionError("Reminder RPC schema cache not ready")
    time.sleep(1)
def doc_remind(action,payload,request=None,token=rt,tenant=file_tenant,expected=(200,)):
    return rpc("convay_manage_meeting_reminders",token,{"p_action":action,"p_tenant_id":tenant,"p_record_id":tenant_meeting,
       "p_request_id":request,"p_payload":payload},expected)
doc_scope={"target_scope":"Unacknowledged Documents","hours_before":24}
doc_preview=doc_remind("read",doc_scope)
doc_due=sql("select to_char(((('"+future_day+"'::date-1)+time '12:00') at time zone 'Asia/Dhaka') at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"');",tuples=True)
assert doc_preview["user_ids"]==[bulk_user] and doc_preview["scheduled_for"]==doc_due
assert doc_preview["meeting_revision"]==trev and doc_preview["tenant_id"]==file_tenant
assert doc_remind("read",doc_scope,token=lt,expected=(401,403))["code"]=="42501"
assert doc_remind("read",doc_scope,tenant=tenant_id,expected=(401,403))["code"]=="42501"
doc_queue={**doc_scope,"meeting_revision":trev,"user_ids":[bulk_user],"scheduled_for":doc_due}
doc_receipt=doc_remind("queue",doc_queue,rid())
assert [x["user_id"] for x in doc_receipt["items"]]==[bulk_user] and doc_receipt["provider_configured"] is False
assert doc_remind("queue",{**doc_queue,"scheduled_for":future_day+"T00:00:00Z"},rid(),expected=(400,409,500))["code"]=="40001"
ack=pack_action("ack",{"manifest_id":manifest["manifestId"]})
assert ack["acknowledged"] is True and pack_action("ack",{"manifest_id":manifest["manifestId"]})==ack
assert pack_action("read_ack")["acknowledgementId"]==ack["acknowledgementId"]
assert doc_remind("read",doc_scope)["user_ids"]==[]
doc_stale_req=rid()
assert doc_remind("queue",doc_queue,doc_stale_req,expected=(400,409,500))["code"]=="40001"
assert sql("select count(*) from convay_private.meeting_premeeting_requests where request_id='"+doc_stale_req+"';",tuples=True)=="0"
print("SQL09_MANAGER_DOCUMENT_ACK_AUDIENCE_EXACT_TIMEZONE_STALE_QUEUE_PASS",flush=True)
# Simulate the reminder's due instant in the disposable outbox only. No real
# provider is configured or called. A now-acknowledged actor must not get a lease.
doc_outbox_id=doc_receipt["items"][0]["id"]
sql("update convay_private.meeting_invitation_outbox set not_before=clock_timestamp()-interval '1 second' where id='"+doc_outbox_id+"';")
sql("insert into convay_private.meeting_invitation_adapters(provider_key,enabled) values ('isolated-adapter',true);")
try:
    assert worker("claim",{})=={"state":"cancelled","id":doc_outbox_id}
    assert sql("select state||':'||attempt::text from convay_private.meeting_invitation_outbox where id='"+doc_outbox_id+"';",tuples=True)=="cancelled:0"
finally:
    sql("delete from convay_private.meeting_invitation_adapters where provider_key='isolated-adapter';")
print("SQL09_DOCUMENT_ACK_AFTER_QUEUE_NO_DISPATCH_LEASE_PASS",flush=True)
# An approved, frozen document is retained: even privileged Storage cleanup
# must be denied, and the exact frozen manifest and acknowledgement receipt stay readable.
blocked_delete=storage_http("object/convay-documents",service,json.dumps({"prefixes":[object_path]}).encode(),
    "DELETE",expected=(400,),service_call=True)
assert b"AccessDenied" in blocked_delete and b"retention" in blocked_delete.lower()
assert pack_action("manifest",{},manifest_req)==manifest
assert pack_action("receipt",{"manifest_id":manifest["manifestId"]})==receipt
print("BATCH_B_SQL08_RETENTION_PRESERVES_FROZEN_MATERIALS_ACK_AUTH_PASS",flush=True)

# Batch C: durable, future-due reminders on the same controlled worker.
# No approved hosted scheduler, transport or real delivery is claimed.
sql((ROOT/"supabase/sql/convay_readiness_batch.sql").read_text())
sql("NOTIFY pgrst,'reload schema';")
for attempt in range(30):
    if "/rpc/convay_manage_meeting_reminders" in call("/rest/v1/",rt).get("paths",{}): break
    if attempt==29: raise AssertionError("Reminder RPC schema cache not ready")
    time.sleep(1)
remind_day=sql("select (current_date+1)::text;",tuples=True)+"T10:00:00Z"
def remind(action,payload=None,request=None,token=rt,expected=(200,)):
    return rpc("convay_manage_meeting_reminders",token,{"p_action":action,"p_tenant_id":None,"p_record_id":bulk_id,
       "p_request_id":request,"p_payload":payload or {}},expected)
intent={"meeting_revision":bulk_revision,"user_ids":[bulk_user],"scheduled_for":remind_day}
reminder_req=rid()
reminder=remind("queue",intent,reminder_req)
assert reminder["provider_configured"] is False and reminder["items"][0]["state"]=="queued"
assert remind("queue",intent,reminder_req)["replayed"] is True
assert remind("queue",intent,rid())["items"][0]["id"]==reminder["items"][0]["id"]
assert remind("read")["items"][0]["state"]=="queued"
assert len(pre("read_invitations")["items"])==1
assert remind("queue",{**intent,"scheduled_for":future_day+"T23:00:00Z"},rid(),expected=(400,))["code"]=="23514"
assert remind("queue",intent,rid(),token=lt,expected=(401,403))["code"]=="42501"
sql("insert into convay_private.meeting_invitation_adapters(provider_key,enabled) values ('isolated-adapter',true);")
assert worker("claim",{})["state"]=="empty"
sql("delete from convay_private.meeting_invitation_adapters where provider_key='isolated-adapter';")
ready=rpc("convay_read_meeting_readiness",rt,{"p_tenant_id":None,"p_record_id":bulk_id})
assert ready["state"]=="unverified" and ready["host_unlock_verified"] is False and ready["live_quorum_verified"] is False
assert "roster_not_confirmed" in ready["blockers"] and ready["verified_invitation_count"]==1
assert rpc("convay_read_meeting_readiness",lt,{"p_tenant_id":None,"p_record_id":bulk_id},(401,403))["code"]=="42501"
print("BATCH_C_SQL09_REMINDER_DUE_IDEMPOTENCY_AND_READINESS_EVIDENCE_PASS",flush=True)


# SQL09 minutes transaction; reuse the already provisioned real local actors.
exec(compile((ROOT/"supabase/tests/v3_template_definition_validation/minutes_review_replay.py").read_text(),"minutes_review_replay.py","exec"),globals())

# SQL09 remaining lifecycle candidates.
exec(compile((ROOT/"supabase/tests/v3_template_definition_validation/lifecycle_replay.py").read_text(),"lifecycle_replay.py","exec"),globals())

# Canonical roster acceptance with a separate real, non-manager member.
# Existing tenant snapshot only; no ownership activation or trigger changes.
roster_actor=principal("sql04-recipient")
roster_role=rid()
sql(f"""
INSERT INTO public.user_profiles(user_id,username,display_name,account_role,account_status,email)
VALUES ('{roster_actor["id"]}','fixture-sql04-recipient','Fixture Recipient','user','active','{roster_actor["email"]}');
INSERT INTO convay_private.tenant_memberships(tenant_id,user_id,membership_role,membership_state)
VALUES ('{file_tenant}','{roster_actor["id"]}','member','active');
INSERT INTO public.convay_roles(id,name) VALUES ('{roster_role}','SQL04 participant permission fixture');
INSERT INTO public.convay_role_permissions(role_id,permission_id)
SELECT '{roster_role}',id FROM public.convay_permissions WHERE id IN ('mtg_view','mtg_rsvp');
INSERT INTO public.convay_user_roles(user_id,role_id,assigned_by)
VALUES ('{roster_actor["id"]}','{roster_role}','{root["id"]}');
""")
roster_token=login(roster_actor)
scoped_mid="sql04-canonical-two-"+rid()
scoped_rows=[]
for entity,record,payload in tenant_payloads:
    if entity in ("bms.meetings","bms.meetingParticipantLinks","bms.participants","bms.rsvp"):
        fresh=record.replace(tenant_meeting,scoped_mid)
        value=json.loads(json.dumps(payload).replace(tenant_meeting,scoped_mid))
        if entity=="bms.meetings":
            value["approval_status"]="Approved"
        scoped_rows.append((entity,fresh,value))
extra_id=roster_actor["id"]
extra_source=json.dumps([{"type":"individual","source_id":extra_id,"source_label":"Individual"}],separators=(",",":"))
extra_link=scoped_mid+"-link-extra"; extra_person=scoped_mid+"-person-extra"; extra_rsvp=scoped_mid+"-rsvp-extra"
scoped_rows.extend([
 ("bms.meetingParticipantLinks",extra_link,{"id":extra_link,"meeting_id":scoped_mid,"user_id":extra_id,
   "participant_type":"Invitee","member_category":"general","is_required":False,"attendance_requirement":"Optional",
   "quorum_eligible":False,"voting_eligible":False,"allow_proxy":False,"selection_source_type":"individual",
   "selection_source_id":extra_id,"selection_sources_json":extra_source}),
 ("bms.participants",extra_person,{"id":extra_person,"participant_id":extra_person,"meeting_id":scoped_mid,
   "user_id":extra_id,"role":"Invitee","attendance_requirement":"Optional","quorum_eligible":"No","voting_eligible":"No","rsvp_status":"Pending"}),
 ("bms.rsvp",extra_rsvp,{"id":extra_rsvp,"rsvp_id":extra_rsvp,"meeting_id":scoped_mid,"participant_id":extra_person,
    "response":"Pending","response_date":""})])
fixture_insert(scoped_rows,"'"+file_tenant+"'")
assert rpc("convay_schedule_meeting",rt,{"p_record_id":scoped_mid})["approval_status"]=="Scheduled"
def scoped_roster(token=rt,tenant=file_tenant,expected=(200,)):
    return rpc("convay_read_premeeting_roster",token,{"p_tenant_id":tenant,"p_record_id":scoped_mid},expected)
def scoped_pre(action,payload=None,request=None,token=rt,tenant=file_tenant,expected=(200,)):
    return rpc("convay_premeeting_manage",token,{"p_action":action,"p_tenant_id":tenant,"p_record_id":scoped_mid,
        "p_request_id":request,"p_payload":payload or {}},expected)
snap=scoped_roster()
assert {p["user_id"] for p in snap["participants"]}=={root["id"],extra_id}
assert scoped_roster(roster_token,expected=(401,403))["code"]=="42501"
assert scoped_pre("read_my_rsvp",token=roster_token)["rsvp_id"]==extra_rsvp
assert scoped_pre("read_my_rsvp",token=roster_token,tenant=second_id,expected=(401,403))["code"]=="42501"
selection={"meeting_revision":snap["revision"],"user_ids":[extra_id]}
assert scoped_pre("queue",selection,rid(),token=roster_token,expected=(401,403))["code"]=="42501"
bad_request=rid()
assert scoped_pre("queue",{**selection,"user_ids":[extra_id,rid()]},bad_request,expected=(401,403))["code"]=="42501"
assert sql("select count(*) from convay_private.meeting_premeeting_requests where request_id='"+bad_request+"';",tuples=True)=="0"
queued_member=scoped_pre("queue",selection,rid())["items"][0]
assert queued_member["user_id"]==extra_id
sql("insert into convay_private.meeting_invitation_adapters(provider_key,enabled) values ('isolated-adapter',true);")
try:
    c=worker("claim",{})
    assert c["id"]==queued_member["id"] and c["recipient_email"]==roster_actor["email"]
    assert worker("settle",{"id":c["id"],"lease_id":c["lease_id"],"state":"sent","provider_message_id":"isolated-member-"+rid()})["state"]=="sent"
finally:
    sql("delete from convay_private.meeting_invitation_adapters where provider_key='isolated-adapter';")
member_intent={"meeting_revision":snap["revision"],"rsvp_revision":1,"response":"Accepted"}
member_req=rid()
assert scoped_pre("respond",{**member_intent,"user_id":root["id"]},rid(),token=roster_token,expected=(401,403))["code"]=="42501"
assert scoped_pre("respond",member_intent,member_req,token=roster_token)["response"]=="Accepted"
assert scoped_pre("respond",member_intent,member_req,token=roster_token)["replayed"] is True
assert scoped_pre("read_my_rsvp",token=roster_token)["rsvp_revision"]==2
assert {p["user_id"]:p["response"] for p in scoped_roster()["participants"]}=={root["id"]:"Pending",extra_id:"Accepted"}
# A second queued recipient is cancelled if a previously consistent roster
# becomes ambiguous. Inject restored-invalid data only in the local fixture.
queued_root=scoped_pre("queue",{"meeting_revision":snap["revision"],"user_ids":[root["id"]]},rid())["items"][0]
duplicate_id=scoped_mid+"-duplicate"
duplicate_root=dict(scoped_rows[0][2],id=duplicate_id)
fixture_insert([("bms.meetings",duplicate_id,duplicate_root)],"'"+file_tenant+"'")
assert scoped_roster(expected=(400,))["code"]=="23514"
sql("insert into convay_private.meeting_invitation_adapters(provider_key,enabled) values ('isolated-adapter',true);")
try:
    rejected=worker("claim",{})
    assert rejected=={"state":"cancelled","id":queued_root["id"]}
    assert sql("select state||':'||failure_code from convay_private.meeting_invitation_outbox where id='"+queued_root["id"]+"';",tuples=True)=="cancelled:recipient_roster_unavailable"
finally:
    sql("delete from convay_private.meeting_invitation_adapters where provider_key='isolated-adapter';")
    sql("BEGIN; SET LOCAL session_replication_role=replica; DELETE FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND record_id='"+duplicate_id+"'; COMMIT;")
# Revoke only the isolated participant's permission; an existing JWT is not
# authority to write after permission removal. Preserve original receipt.
sql(f"delete from public.convay_user_roles where user_id='{extra_id}' and role_id='{roster_role}';")
assert scoped_pre("respond",{**member_intent,"rsvp_revision":2,"response":"Declined"},rid(),token=roster_token,expected=(401,403))["code"]=="42501"
assert {p["user_id"]:p["response"] for p in scoped_roster()["participants"]}=={root["id"]:"Pending",extra_id:"Accepted"}
print("SQL04_MULTI_ACTOR_TENANT_ROSTER_SELF_RSVP_AND_DISPATCH_REVALIDATION_PASS",flush=True)

# SQL10: actual unmocked frontend request serialization; no credentials on command line.
# Independent restored test fixtures: a failure in one service cannot mask another.
import os
requests={k:rid() for k in ("invitation","rsvp","reminder","pack","progress","review","publish","archive")}
requests.update({k:rid() for k in ('invitation_unknown','reminder_no_pending')})
fx={"requests":requests,"rsvp":bulk_rsvp,"pack_tenant":file_tenant,"pack_meeting":tenant_meeting}
def sql10_meeting(label,status):
    k="sql10-"+label+"-"+rid()
    payload={"id":k,"meeting_id":k,"meeting_title":"SQL10 "+label,"meeting_date":future_day,
      "approval_status":status,"mode":"Physical","secretary_user_id":root["id"],
      "chairperson_user_id":root["id"],"organizer_user_id":root["id"]}
    fixture_insert([("bms.meetings",k,payload)],"NULL")
    return k
def sql10_minutes(label,meeting,status):
    k="sql10-minutes-"+rid()
    payload={"id":k,"minutes_id":k,"meeting_id":meeting,"meeting_title":"SQL10 "+label,
      "meeting_date":future_day,"approval_status":status,"version":"1.0",
      "meeting_context":{"committee":"","meeting_type":"","mode":"Physical","venue":"","time_zone":"","confidentiality":""}}
    if status=="Draft":
        # Real create exercises the existing source-integrity trigger.
        payload.pop("meeting_context")
        assert rpc("convay_apply_entity_batch",rt,{"p_ops":[{"entity_key":"bms.minutes","action":"create","record_id":k,"payload":payload}]})==1
    else:
        # Restored historical signed fixture, not evidence of signing.
        payload.update({"signed_by":root["id"],"signed_at":future_day+"T00:00:00Z"})
        fixture_insert([("bms.minutes",k,payload)],"NULL")
    return k
def sql10_roster(meeting):
    l=meeting+"-LNK001"; p=meeting+"-P001"; v=meeting+"-RSV001"
    fixture_insert([
     ("bms.meetingParticipantLinks",l,{"id":l,"meeting_id":meeting,"user_id":root["id"],"participant_type":"Organizer",
      "member_category":"quorum","selection_source_type":"individual","selection_source_id":root["id"],
      "selection_sources_json":source_json,"is_required":True,"attendance_requirement":"Mandatory","quorum_eligible":True,"voting_eligible":True}),
     ("bms.participants",p,{"id":p,"participant_id":p,"meeting_id":meeting,"user_id":root["id"],"role":"Organizer",
      "attendance_requirement":"Mandatory","quorum_eligible":"Yes","voting_eligible":"Yes","rsvp_status":"Accepted"}),
     ("bms.rsvp",v,{"id":v,"rsvp_id":v,"meeting_id":meeting,"participant_id":p,"response":"Accepted","response_date":future_day})],"NULL")
# The exact file bytes were restored after the eligible Draft cleanup test.
# Keep the private object stable for the native database restore/readback checks.
assert storage_http("object/authenticated/convay-documents/"+object_path,rt)==file_bytes
# Native fixture recovery exercise, independent of the SQL10 frontend results.
# Full native DB dump, fresh database in the disposable local cluster, exact
# Auth/registry/receipt/Storage metadata and authenticated byte restoration.
# Does NOT restore a hosted database or attach GoTrue/Storage to the new DB.
import hashlib
import tempfile
fingerprint_queries=[
    "select encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(t) order by t.id)::text,'[]'),'UTF8')),'hex') from auth.users t;",
    "select encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(t) order by t.id)::text,'[]'),'UTF8')),'hex') from auth.identities t;",
    "select encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(t) order by t.entity_key,t.record_id)::text,'[]'),'UTF8')),'hex') from public.convay_entity_records t;",
    "select encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(t) order by t.actor_id,t.request_id)::text,'[]'),'UTF8')),'hex') from convay_private.lifecycle_commands t;",
    "select encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(t) order by t.actor_id,t.request_id)::text,'[]'),'UTF8')),'hex') from convay_private.minutes_review_commands t;",
    "select encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(t) order by t.id)::text,'[]'),'UTF8')),'hex') from convay_private.minutes_distribution_jobs t;",
    "select encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(t) order by t.id)::text,'[]'),'UTF8')),'hex') from storage.objects t;",
]
# Native restore must validate every registry FK; do not hide invalid fixture keys.
missing_registry=sql("select coalesce(string_agg(distinct r.entity_key,', '),'') from public.convay_entity_records r left join convay_private.registry_types k on k.entity_key=r.entity_key where k.entity_key is null;",tuples=True)
assert missing_registry=="", "Unregistered entity keys: "+missing_registry
assert sql("select read_permission||':'||create_permission||':'||update_permission||':'||delete_permission from convay_private.registry_types where entity_key='bms.governance_memberships';",tuples=True)=="gov_body_view:gov_body_manage:gov_body_manage:gov_body_manage"
print("SQL04_CANONICAL_GOVERNANCE_REGISTRY_FOREIGN_KEY_PASS",flush=True)
# Preserve native event-trigger definitions, enabled state, comments and both
# owners. Supabase's patched Postgres requires the event-trigger creator and
# function owner to be in the same superuser class at CREATE time. Use the
# archive's original ownership context, never change a platform role.
event_trigger_catalog = """
SELECT coalesce(jsonb_agg(jsonb_build_object(
 'name',e.evtname,'event',e.evtevent,'tags',e.evttags,'enabled',e.evtenabled,
 'owner',er.rolname,'owner_super',er.rolsuper,'function_owner',fr.rolname,
 'function_owner_super',fr.rolsuper,'function',format('%I.%I(%s)',n.nspname,p.proname,pg_get_function_identity_arguments(p.oid)),
 'definition',pg_get_functiondef(p.oid),'acl',p.proacl,'security_definer',p.prosecdef,
 'config',p.proconfig,'comment',obj_description(e.oid,'pg_event_trigger')
) ORDER BY e.evtname),'[]'::jsonb)::text
FROM pg_event_trigger e
JOIN pg_roles er ON er.oid=e.evtowner
JOIN pg_proc p ON p.oid=e.evtfoid
JOIN pg_roles fr ON fr.oid=p.proowner
JOIN pg_namespace n ON n.oid=p.pronamespace;
"""
native_event_source=json.loads(sql(event_trigger_catalog,tuples=True,local_restore_admin=True))
assert native_event_source, "No platform event triggers in source recovery fixture"
assert all(e["owner_super"]==e["function_owner_super"] for e in native_event_source), "Source has incompatible platform event-trigger ownership"
native_source=[sql(q,tuples=True,local_restore_admin=True) for q in fingerprint_queries]
assert all(re.fullmatch(r"[0-9a-f]{64}",h) for h in native_source)
native_bytes=storage_http("object/authenticated/convay-documents/"+object_path,rt)
assert native_bytes==file_bytes
with tempfile.TemporaryDirectory(prefix="convay-native-fixture-") as recovery:
    archive=Path(recovery)/"fixture.dump"
    byte_archive=Path(recovery)/"fixture.object"
    byte_archive.write_bytes(native_bytes)
    native_recovery_ok=True
    try:
        with archive.open("wb") as out:
            subprocess.run(["docker","exec",db,"pg_dump","-U","supabase_admin","-d","postgres","-Fc"],
              stdout=out,stderr=subprocess.PIPE,check=True)
        assert archive.stat().st_size>0
        digest=hashlib.sha256(archive.read_bytes()).hexdigest()
        sql("CREATE DATABASE convay_native_fixture TEMPLATE template0 OWNER supabase_admin;",local_restore_admin=True)
        # pg_cron permits CREATE EXTENSION only in cron.database_name. These
        # operations run only in the disposable CLI container identified above.
        # Temporarily point its worker at the restore target and restore the
        # original setting afterwards; no extension or archive entry is omitted.
        has_cron = sql("select exists(select 1 from pg_extension where extname='pg_cron');",tuples=True,local_restore_admin=True) == "t"
        cron_reconfigured = False
        def restart_disposable_database():
            assert db == "supabase_db_convay-sql03-auth"
            subprocess.run(["docker","restart",db],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
            for _ in range(45):
                ready = subprocess.run(["docker","exec",db,"pg_isready","-q","-U","supabase_admin","-d","postgres"],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
                if ready.returncode == 0:
                    return
                time.sleep(1)
            raise AssertionError("Disposable PostgreSQL did not restart")
        try:
            if has_cron:
                original_cron_db = sql("select current_setting('cron.database_name');",tuples=True,local_restore_admin=True)
                assert original_cron_db == "postgres", "Unexpected disposable pg_cron configuration"
                sql("ALTER SYSTEM SET cron.database_name = 'convay_native_fixture';",local_restore_admin=True)
                cron_reconfigured = True
                restart_disposable_database()
                assert sql("select current_setting('cron.database_name');",tuples=True,local_restore_admin=True) == "convay_native_fixture"
            # Use a native TOC split so all non-event objects are restored
            # normally, with owner/ACL and FK validation intact. Restore only
            # event triggers and their comments in their original order using
            # the archive's session authorization, not the admin creator.
            remote_archive="/tmp/convay-native-"+rid()+".dump"
            remote_main=remote_archive+".main.list"
            remote_events=remote_archive+".events.list"
            subprocess.run(["docker","cp",str(archive),db+":"+remote_archive],check=True,stdout=subprocess.DEVNULL)
            def run_restore(args,stage):
                result=subprocess.run(["docker","exec",db,"pg_restore","-U","supabase_admin",*args],
                  stdout=subprocess.PIPE,stderr=subprocess.PIPE)
                if result.returncode:
                    diagnostic=next((x for x in result.stderr.decode("utf-8","replace").splitlines() if "error:" in x.lower()),"no server error captured")
                    diagnostic=re.sub(r"[A-Za-z0-9_./+-]{48,}","[redacted]",diagnostic)[:240]
                    raise AssertionError("Native local pg_restore "+stage+" failed (exit "+str(result.returncode)+"): "+diagnostic)
                return result.stdout
            try:
                toc=run_restore(["--list",remote_archive],"inventory").decode("utf-8").splitlines()
                # PostgreSQL TOC uses a dash as the namespace for event triggers.
                event_pattern=re.compile(r"^\d+;\s+\d+\s+\d+\s+(?:EVENT TRIGGER\s+-\s+|(?:COMMENT|SECURITY LABEL)\s+-\s+EVENT TRIGGER\s+)")
                event_rows=[row for row in toc if event_pattern.match(row)]
                trigger_rows=[row for row in event_rows if re.search(r"^\d+;\s+\d+\s+\d+\s+EVENT TRIGGER\s+-\s+",row)]
                assert trigger_rows, "Archive event trigger entries missing"
                assert len(trigger_rows)<=len(native_event_source), "Archive event trigger inventory unexpected"
                for label,rows,remote in (("main",[row for row in toc if row not in event_rows],remote_main),("events",event_rows,remote_events)):
                    local=Path(recovery)/(label+".list")
                    local.write_text("\n".join(rows)+"\n")
                    subprocess.run(["docker","cp",str(local),db+":"+remote],check=True,stdout=subprocess.DEVNULL)
                run_restore(["--exit-on-error","--use-list="+remote_main,"-d","convay_native_fixture",remote_archive],"objects")
                run_restore(["--exit-on-error","--use-list="+remote_events,"--use-set-session-authorization","-d","convay_native_fixture",remote_archive],"event triggers")
                native_event_target=json.loads(sql(event_trigger_catalog,dbname="convay_native_fixture",tuples=True,local_restore_admin=True))
                assert native_event_target==native_event_source, "Event trigger/function owner, definition, grants or enabled state mismatch"
                print("NATIVE_LOCAL_EVENT_TRIGGER_SECURITY_PARITY_PASS",flush=True)
            finally:
                subprocess.run(["docker","exec",db,"rm","-f",remote_archive,remote_main,remote_events],check=True,stdout=subprocess.DEVNULL)

            assert hashlib.sha256(archive.read_bytes()).hexdigest()==digest
            native_target=[sql(q,dbname="convay_native_fixture",tuples=True,local_restore_admin=True) for q in fingerprint_queries]
            assert native_target==native_source, "Native restored data fingerprint mismatch"
            print("NATIVE_LOCAL_POSTGRES_AUTH_RECEIPTS_STORAGE_METADATA_RESTORE_PASS",flush=True)
        finally:
            if cron_reconfigured:
                sql("ALTER SYSTEM SET cron.database_name = 'postgres';",local_restore_admin=True)
                restart_disposable_database()
                assert sql("select current_setting('cron.database_name');",tuples=True,local_restore_admin=True) == "postgres"
            sql("DROP DATABASE convay_native_fixture WITH (FORCE);",local_restore_admin=True)
            if cron_reconfigured:
                # The two database restarts invalidate long-lived connections in
                # the disposable Auth and REST services. Restart both and wait
                # for Auth health before the remaining authenticated journeys.
                assert db == "supabase_db_convay-sql03-auth"
                subprocess.run(["docker","restart","supabase_auth_convay-sql03-auth","supabase_rest_convay-sql03-auth"],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
                for _ in range(45):
                    try:
                        with urlopen(Request(base+"/auth/v1/health",headers={"apikey":anon}),timeout=2) as health:
                            if health.status == 200:
                                break
                    except (HTTPError, OSError):
                        time.sleep(1)
                else:
                    raise AssertionError("Disposable Auth did not recover after PostgreSQL restart")
    except (AssertionError,RuntimeError,subprocess.CalledProcessError) as exc:
        native_recovery_ok=False
        print('NATIVE_LOCAL_POSTGRES_AUTH_RECEIPTS_STORAGE_METADATA_RESTORE_FAIL',str(exc)[:300],flush=True)
    # The native restore is an isolated database exercise. The attached object is
    # retained by the approved-document policy, so verify its exact bytes and access
    # boundary without attempting to delete or replace the retained Storage object.
    recovered=storage_http("object/authenticated/convay-documents/"+object_path,rt)
    assert hashlib.sha256(recovered).digest()==hashlib.sha256(native_bytes).digest()
    assert hashlib.sha256(recovered).digest()==hashlib.sha256(byte_archive.read_bytes()).digest()
    storage_http("object/authenticated/convay-documents/"+object_path,lt,expected=(400,401,403,404))
    print("NATIVE_LOCAL_STORAGE_BYTE_EXPORT_RETAINED_READBACK_AUTHORIZATION_PASS",flush=True)
# Keep the retained file version stable before freezing the additional multi-actor packs.
# Additional real two-actor document reminder fixture and authorization probes.
exec(compile((ROOT/"supabase/tests/v3_template_definition_validation/document_reminder_replay.py").read_text(),"document_reminder_replay.py","exec"),globals())
fx["pack"]="sql10-pack-"+rid()
pk_link=fx["pack"]+"-link"
fixture_insert([
 ("bms.boardpacks",fx["pack"],{"id":fx["pack"],"pack_id":fx["pack"],"meeting_id":tenant_meeting,"related_meeting":tenant_meeting,
  "pack_title":"SQL10 approved pack","approval_status":"Approved","version":"V1","ack_required":True,"review_deadline":future_day}),
 ("bms.doc.pack_links",pk_link,{"id":pk_link,"link_id":pk_link,"board_pack_id":fx["pack"],"document_id":doc_id,
  "linked_version_id":doc_version,"link_status":"active","sort_order":1})],"'"+file_tenant+"'")
fx["progress_meeting"]=sql10_meeting("progress","Completed")
fx["action"]="sql10-action-"+rid()
fixture_insert([("bms.actionitems",fx["action"],{"id":fx["action"],"action_id":fx["action"],"meeting_id":fx["progress_meeting"],
 "action_status":"Open","implementation_status":"Open","completion_status":"Open","progress":"0%"})],"NULL")
fx["review_meeting"]=sql10_meeting("review","Awaiting Minutes")
fx["review_minutes"]=sql10_minutes("review",fx["review_meeting"],"Draft")
fx["adjourn_meeting"]=sql10_meeting("adjourn","In Progress")
fx["adjourn_session"]=fx["adjourn_meeting"]+"-session"
fx["adjourn_attendance"]=fx["adjourn_meeting"]+"-attendance"
fixture_insert([
 ("bms.liveSessions",fx["adjourn_session"],{"id":fx["adjourn_session"],"meeting_id":fx["adjourn_meeting"],"session_status":"active"}),
 ("bms.attendance",fx["adjourn_attendance"],{"id":fx["adjourn_attendance"],"meeting_id":fx["adjourn_meeting"],"check_out_time":"","signed":"No"})],"NULL")
fx["publish_meeting"]=sql10_meeting("publication","Awaiting Minutes")
fx["publish_minutes"]=sql10_minutes("publication",fx["publish_meeting"],"Signed")
sql10_roster(fx["publish_meeting"])
fx["archive_meeting"]=sql10_meeting("archive","Minutes Approved")
fx["archive_minutes"]=sql10_minutes("archive",fx["archive_meeting"],"Signed")
lane_env={**os.environ,"CONVAY_DISPOSABLE_SUPABASE_URL":"http://127.0.0.1:54321",
 "CONVAY_DISPOSABLE_SUPABASE_ANON_KEY":anon,"CONVAY_SQL10_EMAIL":root["email"],
 "CONVAY_SQL10_PASSWORD":root["password"],"CONVAY_SQL10_RECORD":bulk_id,
 "CONVAY_SQL10_USER":bulk_user,"CONVAY_SQL10_PARTICIPANT":bulk_roster()["participants"][0]["participant_id"],
 "CONVAY_SQL10_FIXTURES":json.dumps(fx)}
lane_result=subprocess.run(["pnpm","exec","tsx","supabase/tests/v3_template_definition_validation/real_frontend_lane.ts"],cwd=ROOT,env=lane_env,check=False)
# Even if frontend returned success, require committed receipt/record readback.
checks={}
for k in ("invitation","rsvp","reminder"):
    checks[k]=sql("select count(*) from convay_private.meeting_premeeting_requests where actor_id='"+root["id"]+"' and request_id='"+requests[k]+"';",tuples=True)=="1"
checks["pack"]=sql("select count(*) from public.convay_entity_records where entity_key='bms.boardpacks' and record_id='"+fx["pack"]+"' and payload->>'approval_status'='Published' and revision=2;",tuples=True)=="1"
for k in ("progress","publish","archive"):
    checks[k]=sql("select count(*) from convay_private.lifecycle_commands where actor_id='"+root["id"]+"' and request_id='"+requests[k]+"';",tuples=True)=="1"
checks["review"]=sql("select count(*) from convay_private.minutes_review_commands where actor_id='"+root["id"]+"' and request_id='"+requests["review"]+"';",tuples=True)=="1"
checks["adjourn"]=sql("select count(*) from convay_private.lifecycle_commands where actor_id='"+root["id"]+"' and intent->>'record_id'='"+fx["adjourn_meeting"]+"' and intent->>'action'='adjourn';",tuples=True)=="1"
# Negative request IDs must not commit a receipt, even if a caller throws
# after a widened queue operation. The fixture roster RSVP is Accepted.
assert bulk_roster()["participants"][0]["response"]=="Accepted"
for k in ("invitation_unknown","reminder_no_pending"):
    checks[k+"_no_receipt"]=sql("select count(*) from convay_private.meeting_premeeting_requests where actor_id='"+root["id"]+"' and request_id='"+requests[k]+"';",tuples=True)=="0"
for key, ok in checks.items():
    print("SQL10_PERSISTED_RECEIPT_"+("PASS" if ok else "FAIL"),key,flush=True)
# Separate additive acceptance: do not replace or re-count any original SQL10 check.
doc_fx=fx["document_reminder"]
doc_result=sql("select result::text from convay_private.meeting_premeeting_requests where actor_id='"+root["id"]+"' and request_id='"+doc_fx["request_id"]+"' and action='reminder_queue';",tuples=True)
assert doc_result, "Missing genuine frontend document reminder receipt"
doc_items=json.loads(doc_result)["items"]
assert [x["user_id"] for x in doc_items]==[extra_id] and len(doc_items)==1
doc_lease_id=doc_items[0]["id"]
assert sql("select count(*) from convay_private.meeting_invitation_outbox where id='"+doc_lease_id+"' and tenant_id='"+file_tenant+"' and meeting_record_id='"+doc_multi_mid+"' and user_id='"+extra_id+"' and reminder_target_scope='Unacknowledged Documents' and cardinality(reminder_freeze_ids)=2;",tuples=True)=="1"
assert doc_multi_ack(doc_multi_packs[1],roster_token)["acknowledged"] is True
assert doc_multi_reminder("read",doc_multi_scope)["user_ids"]==[]
# Claim occurs in the isolated worker fixture only. No provider I/O.
sql("update convay_private.meeting_invitation_outbox set not_before=clock_timestamp()-interval '1 second' where id='"+doc_lease_id+"';")
sql("insert into convay_private.meeting_invitation_adapters(provider_key,enabled) values ('isolated-adapter',true);")
try:
    assert worker("claim",{})=={"state":"cancelled","id":doc_lease_id}
    assert sql("select state||':'||attempt::text from convay_private.meeting_invitation_outbox where id='"+doc_lease_id+"';",tuples=True)=="cancelled:0"
finally:
    sql("delete from convay_private.meeting_invitation_adapters where provider_key='isolated-adapter';")
print("SQL10_MULTI_ACTOR_DOCUMENT_REMINDER_EXACT_RECEIPT_AND_CANCEL_PASS",flush=True)
# Compose the existing exact PR311 staged schema after the accepted base
# native recovery and genuine frontend lane. No tenant activation trigger is
# removed. Existing tenant-owned attendance records are restored fixtures;
# actual trusted scoped worker updates and actual authenticated closure follow.
assert len(sys.argv)==3, "Exact scoped dependency path required"
scoped_dependency=Path(sys.argv[2])
assert scoped_dependency.name=="scoped-attendance.sql"
sql(scoped_dependency.read_text())
sql("NOTIFY pgrst,'reload schema';")
for attempt in range(30):
    if "/rpc/convay_commit_live_attendance_scoped" in call("/rest/v1/",service,service_call=True).get("paths",{}): break
    if attempt==29: raise AssertionError("Scoped attendance RPC schema cache not ready")
    time.sleep(1)
assert sql("select enabled::text from convay_private.live_attendance_company_gate where singleton=true;",tuples=True)=="false"

other_leader=principal("sql09-company-closure")
other_role=rid(); other_tenant=rid()
sql(f"""
INSERT INTO public.user_profiles(user_id,username,display_name,account_role,account_status,email)
VALUES ('{other_leader["id"]}','fixture-sql09-company-closure','Fixture Company Leader','user','active','{other_leader["email"]}');
INSERT INTO convay_private.tenants(id,display_name,lifecycle_state)
VALUES ('{other_tenant}','Existing second active company snapshot','active');
INSERT INTO convay_private.tenant_memberships(tenant_id,user_id,membership_role,membership_state)
VALUES ('{other_tenant}','{other_leader["id"]}','tenant_admin','active');
INSERT INTO public.convay_roles(id,name) VALUES ('{other_role}','SQL09 company leader permissions');
INSERT INTO public.convay_role_permissions(role_id,permission_id)
SELECT '{other_role}',id FROM public.convay_permissions WHERE id IN ('mtg_view','mtg_start','mtg_update','mtg_join','mtg_attendance');
INSERT INTO public.convay_user_roles(user_id,role_id,assigned_by)
VALUES ('{other_leader["id"]}','{other_role}','{root["id"]}');
""")
other_token=login(other_leader)
shared_mid="sql09-shared-business-"+rid()
def existing_online_scope(tenant,uid,suffix,mode):
    rec=shared_mid+"-"+suffix
    sid=rec+"-session"; att=rec+"-attendance"; board=rec+"-board"; gm=rec+"-member"
    link=rec+"-link"; participant=rec+"-participant"; rsvp=rec+"-rsvp"
    src=json.dumps([{"type":"quorum","source_id":board,"source_label":"Board"}],separators=(",",":"))
    fixture_insert([
      ("bms.govbodies",board,{"id":board,"body_id":board,"body_name":"Scoped Board "+suffix,"status":"Active"}),
      ("bms.governance_memberships",gm,{"id":gm,"gov_body_id":board,"user_id":uid,"membership_role":"member",
         "status":"active","counts_for_quorum":True,"is_voting_member":True,"start_date":"2020-01-01","end_date":"2099-12-31"}),
      ("bms.meetings",rec,{"id":rec,"meeting_id":shared_mid,"meeting_title":"Existing company live "+suffix,
         "approval_status":"In Progress","mode":mode,"meeting_date":future_day,"start_time":"12:00","end_time":"13:00",
         "time_zone":"Asia/Dhaka (GMT+6)","committee":board,"chairperson_user_id":uid,"secretary_user_id":uid,
         "organizer_user_id":uid,"allow_proxy_attendance":False}),
      ("bms.liveSessions",sid,{"id":sid,"meeting_id":shared_mid,"session_status":"active"}),
      ("bms.meetingParticipantLinks",link,{"id":link,"meeting_id":shared_mid,"user_id":uid,"participant_type":"Chairperson",
         "member_category":"quorum","is_required":True,"attendance_requirement":"Mandatory","quorum_eligible":True,
         "voting_eligible":True,"allow_proxy":False,"selection_source_type":"quorum","selection_source_id":board,"selection_sources_json":src}),
      ("bms.participants",participant,{"id":participant,"participant_id":participant,"meeting_id":shared_mid,"user_id":uid,
         "role":"Chairperson","attendance_requirement":"Mandatory","quorum_eligible":"Yes","voting_eligible":"Yes","rsvp_status":"Accepted"}),
      ("bms.rsvp",rsvp,{"id":rsvp,"rsvp_id":rsvp,"meeting_id":shared_mid,"participant_id":participant,"response":"Accepted"}),
      ("bms.attendance",att,{"id":att,"attendance_id":att,"meeting_id":shared_mid,"live_session_id":sid,"participant_id":uid,
         "attendance_status":"Not Joined","attendance_mode":"Online","check_in_time":"","check_out_time":"","signed":"No"})
    ],"'"+tenant+"'")
    return rec,sid,att
ar,asession,aa=existing_online_scope(file_tenant,root["id"],"a","Virtual")
br,bsession,ba=existing_online_scope(other_tenant,other_leader["id"],"b","Hybrid")
close_intent={"seal_attendance":True,"note":"Scoped online adjournment"}
sql("update convay_private.live_attendance_release_gate set enabled=true where singleton=true;")
assert lifecycle("adjourn",ar,rid(),1,close_intent,tenant=file_tenant,expected=(401,403))["code"]=="42501"
sql("update convay_private.live_attendance_company_gate set enabled=true where singleton=true;")
try:
    def scoped_attend(tenant,rec,session,uid,request):
        return call("/rest/v1/rpc/convay_commit_live_attendance_scoped",service,{
          "p_actor_id":uid,"p_meeting_id":rec,"p_participant_id":uid,"p_next_status":"Present",
          "p_expected_revision":1,"p_request_id":request,"p_provider_confirmed":True,
          "p_attendance_mode":"Online","p_tenant_id":tenant,"p_session_id":session},expected=(200,),service_call=True)
    # No quorum rule in these restored fixtures, so the worker updates existing
    # attendance and private snapshots without introducing tenant registry rows.
    shared_request=rid()
    av=scoped_attend(file_tenant,ar,asession,root["id"],shared_request)
    bv=scoped_attend(other_tenant,br,bsession,other_leader["id"],shared_request)
    assert av["tenantId"]==file_tenant and av["sessionId"]==asession and av["attendanceId"]==aa
    assert bv["tenantId"]==other_tenant and bv["sessionId"]==bsession and bv["attendanceId"]==ba
    assert sql("select count(*) from convay_private.live_attendance_commands where request_id='"+shared_request+"';",tuples=True)=="2"
    assert lifecycle("adjourn",br,rid(),1,close_intent,tenant=other_tenant,expected=(401,403))["code"]=="42501"
    assert lifecycle("adjourn",ar,rid(),1,close_intent,token=other_token,tenant=file_tenant,expected=(401,403))["code"]=="42501"
    assert lifecycle("adjourn",ar,rid(),1,{"seal_attendance":False,"note":""},tenant=file_tenant,expected=(400,))["code"]=="23514"
    b_before=sql("select revision::text||':'||(payload->>'attendance_status') from public.convay_entity_records where record_id='"+ba+"';",tuples=True)
    bq_before=sql("select revision::text||':'||met::text from convay_private.live_quorum_snapshots where tenant_id='"+other_tenant+"' and meeting_id='"+shared_mid+"';",tuples=True)
    close_req=rid()
    closed=lifecycle("adjourn",ar,close_req,1,close_intent,tenant=file_tenant)
    assert closed["session_id"]==asession and closed["attendance_sealed"]==1 and closed["sessions_ended"]==1
    assert lifecycle("adjourn",ar,close_req,1,close_intent,tenant=file_tenant)["replayed"] is True
    assert sql("select payload->>'attendance_status' from public.convay_entity_records where record_id='"+aa+"';",tuples=True)=="Left"
    assert sql("select payload->>'session_status' from public.convay_entity_records where record_id='"+asession+"';",tuples=True)=="ended"
    assert sql("select revision::text||':'||(payload->>'attendance_status') from public.convay_entity_records where record_id='"+ba+"';",tuples=True)==b_before
    assert sql("select revision::text||':'||met::text from convay_private.live_quorum_snapshots where tenant_id='"+other_tenant+"' and meeting_id='"+shared_mid+"';",tuples=True)==bq_before
    assert sql("select payload->>'session_status' from public.convay_entity_records where record_id='"+bsession+"';",tuples=True)=="active"
    bclosed=lifecycle("adjourn",br,rid(),1,close_intent,token=other_token,tenant=other_tenant)
    assert bclosed["session_id"]==bsession and bclosed["attendance_sealed"]==1
    assert sql("select payload->>'attendance_status' from public.convay_entity_records where record_id='"+ba+"';",tuples=True)=="Left"
    # Ownership trigger remains enabled throughout (never activate new tenant rows).
    assert sql("select tgenabled from pg_trigger where tgname='convay_a0_ten_staging_guard';",tuples=True)=="O"
finally:
    sql("update convay_private.live_attendance_company_gate set enabled=false where singleton=true;")
    sql("update convay_private.live_attendance_release_gate set enabled=false where singleton=true;")
print("SQL09_SCOPED_COMPANY_ONLINE_ADJOURN_TWO_ACTORS_TWO_TENANTS_REPLAY_PASS",flush=True)

assert native_recovery_ok and lane_result.returncode==0 and all(checks.values()), "Native recovery or SQL10 frontend contract/durable readback failed; see individual markers"

# Run this additive lifecycle lane last. Its published packs intentionally
# change the document-reminder audience for the disposable meeting.
if os.environ.get("CONVAY_PACK_LIFECYCLE_AUTH_TEST") == "1":
    exec(compile((ROOT/"supabase/tests/board_pack_lifecycle/auth_assertions.py").read_text(),
        "board_pack_lifecycle/auth_assertions.py", "exec"), globals())
