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
db = "supabase_db_convay-sql02-auth"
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
        try:
            code = str(json.loads(raw).get("code", ""))
        except Exception:
            pass
        raise AssertionError(f"{method or 'GET'} {path.split('?')[0]}: unexpected HTTP {status} / {code}")
    return json.loads(raw) if raw else None

def principal(label):
    email = f"convay-sql02-local-{label}@example.com"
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
assert migrations and migrations[0].name == "20261103170409_bootstrap_single_super_admin_profile.sql"
for index, file in enumerate(migrations):
    source = file.read_text()
    if file.name == "20261219153932_convay_agenda_c05_browser_activation.sql":
        # Reproduce the established local-only C05 prerequisites without
        # changing the hosted migration or any production data.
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


# Use the exact source migration stack; no hosted or seeded success data.
# The candidate owns its transaction so the lock spans the guard and every DDL change.
hosted_template["submission_apply_or_verify"](migrations, sql, ROOT)
hosted_template["apply_or_verify"](migrations, sql, ROOT)
sql((ROOT / "supabase/sql/convay_template_definition_validation.sql").read_text())
sql((ROOT / "supabase/sql/convay_template_runtime_validation.sql").read_text())
print("SQL01_03_COMPOSED_SCHEMA_INSTALLED",flush=True)
role=rid()
sql(f"""
INSERT INTO public.user_profiles(user_id,username,display_name,account_role,account_status,email)
VALUES ('{legacy['id']}','fixture-sql02-reader','SQL02 Reader','user','active','{legacy['email']}');
NOTIFY pgrst,'reload schema';
""")
rt,lt=login(root),login(legacy)
def manage(token,action,payload,expected=(200,)):
    return rpc("convay_meeting_template_manage",token,{"p_action":action,"p_payload":payload},expected)
def write(action,payload,token=rt,expected=(200,)):
    return manage(token,action,{"request_id":rid(),**payload},expected)
def read(tid,revision,token=rt):
    return manage(token,"read",{"template_id":tid,"revision":revision})["template"]
definition={"steps":[{"id":"details","title":"Details","fields":[{"id":"title","type":"text","label":"Meeting title"}]}]}
created=write("create",{"template_key":"sql02-global","title":"Published title","description":"Published description","definition":definition})
tid=created["template_id"]
assert created["revision"]==1
write("publish",{"template_id":tid,"expected_revision":1})
revised=write("revise",{"template_id":tid,"expected_revision":1,"title":"Draft private title","description":"Draft private description","definition":definition})
assert revised["revision"]==2
old=read(tid,1); new=read(tid,2)
assert old["title"]=="Published title" and old["description"]=="Published description" and old["state"]=="published"
assert new["title"]=="Draft private title" and new["state"]=="draft"
# Disposable, provisioning-only company membership. No tenant activation.
tenant=rpc("convay_tenant_admin",rt,{"p_action":"create","p_request_id":rid(),"p_display_name":"SQL02 local tenant"})
assert tenant["tenant_active"] is False
tenant_id=str(uuid.UUID(tenant["tenant_id"]))
sql(f"""
INSERT INTO convay_private.tenant_memberships(tenant_id,user_id,membership_role,membership_state)
VALUES ('{tenant_id}','{legacy['id']}','tenant_admin','active');
""")
listed=manage(lt,"list",{})["templates"]
entry=next(x for x in listed if x["id"]==tid)
assert entry["title"]=="Published title" and entry["description"]=="Published description" and entry["revision"]==1
assert read(tid,1,lt)["current_revision"]==1
manage(lt,"read",{"template_id":tid,"revision":2},(401,403))
write("publish",{"template_id":tid,"expected_revision":2},token=lt,expected=(401,403))
write("publish",{"template_id":tid,"expected_revision":2})
assert read(tid,1,lt)["title"]=="Published title"
assert read(tid,2,lt)["title"]=="Draft private title"
# Two concurrent expected-revision changes: exactly one succeeds.
def revise_once(i):
    return manage(rt,"revise",{"request_id":rid(),"template_id":tid,"expected_revision":2,"title":"Race title "+str(i),"definition":definition},(200,409,400,500))
with ThreadPoolExecutor(max_workers=2) as pool:
    results=list(pool.map(revise_once,range(2)))
assert sum(isinstance(x,dict) and x.get("revision")==3 for x in results)==1
assert sum(isinstance(x,dict) and x.get('code')=='40001' for x in results)==1
assert read(tid,2)["title"]=="Draft private title"
# Copy the published starter while a newer global draft exists; same-company only.
copy_req=rid()
copy_payload={"request_id":copy_req,"tenant_id":tenant_id,"source_template_id":tid,"template_key":"sql02-company","title":"Company copy","description":"Company-only"}
copied=manage(lt,"copy",copy_payload)
assert manage(lt,"copy",copy_payload)==copied
assert read(copied["template_id"],1,lt)["definition"]==definition
assert read(copied["template_id"],1,lt)["title"]=="Company copy"
manage(lt,"copy",{**copy_payload,"title":"Changed intent"},(409,400))
other=principal("other-tenant")
other_id=other["id"]
tenant2=rpc("convay_tenant_admin",rt,{"p_action":"create","p_request_id":rid(),"p_display_name":"SQL02 second local tenant"})
assert tenant2["tenant_active"] is False
tenant2_id=str(uuid.UUID(tenant2["tenant_id"]))
sql(f"""
INSERT INTO public.user_profiles(user_id,username,display_name,account_role,account_status,email)
VALUES ('{other_id}','fixture-sql02-other','SQL02 Other','user','active','{other['email']}');
INSERT INTO convay_private.tenant_memberships(tenant_id,user_id,membership_role,membership_state)
VALUES ('{tenant2_id}','{other_id}','tenant_admin','active');
""")
ot=login(other)
manage(ot,"read",{"template_id":copied["template_id"],"revision":1},(401,403))
manage(ot,"list",{"tenant_id":tenant_id},(401,403))
write("publish",{"template_id":copied["template_id"],"expected_revision":1},token=ot,expected=(401,403))
write("publish",{"template_id":copied["template_id"],"expected_revision":1},token=lt)
assert read(copied["template_id"],1,lt)["state"]=="published"
assert sql(f"select count(*) from convay_private.meeting_template_events where template_id='{copied['template_id']}';",tuples=True)=="2"
# Privileged mutation of a version must also fail via the existing trigger.
assert sql(f"""DO $$ BEGIN
 BEGIN UPDATE convay_private.meeting_template_versions SET version_title='Forbidden' WHERE template_id='{tid}' AND revision=1;
 RAISE EXCEPTION 'mutation unexpectedly succeeded';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 END $$;""")=="DO"
assert read(tid,1)["title"]=="Published title"
manage(anon,"list",{},(401,403))
print("SQL02_IMMUTABLE_METADATA_AND_PUBLICATION_SCOPE_PASS",flush=True)
