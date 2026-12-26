"""Real local GoTrue/Auth + PostgREST test for meeting numbering, never hosted.
The only bootstrap substitution is the first migration's existing identity binding,
using the new disposable Auth root. Exact hosted ACL parity is prepared only
in the disposable local database via the shared Widget replay helper.
All checked-in migrations run unchanged.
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
db = "supabase_db_convay-free-rehearsal"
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
    email = f"convay-local-{label}@example.com"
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
a = principal("company-a")
b = principal("company-b")
legacy = principal("legacy")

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
        # Reproduce the activation prerequisites only in this disposable database.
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
# The current source must include the exact installed Widget SQL10 stack.
# Verify actual catalog definitions, grants, tables, triggers and source hashes
# before proceeding with this owner-specific Auth/REST acceptance.
assert hosted_template["verify_runtime"](migrations, sql)
assert hosted_template["verify_batch"](migrations, sql)
assert hosted_template["verify_phase"](migrations, sql)
assert hosted_template["verify_lifecycle"](migrations, sql)



# Real local Auth sessions. No hosted credentials or production mutations.
profiles = ",\n".join(f"('{u['id']}','fixture-{i}','Fixture {i}','user','active','{u['email']}')"
                       for i,u in enumerate([a,b,legacy]))
sql(f"INSERT INTO public.user_profiles(user_id,username,display_name,account_role,account_status,email) VALUES {profiles}; NOTIFY pgrst,'reload schema';")
rt, at, bt, lt = (login(u) for u in (root,a,b,legacy))
for attempt in range(30):
    try:
        scopes = rpc("convay_meeting_numbering_scopes", rt, {})
        break
    except AssertionError:
        if attempt == 29: raise
        time.sleep(1)
assert any(s["tenant_id"] is None for s in scopes)
read = lambda token: rpc("convay_meeting_numbering_read", token, {"p_tenant":None})
assert read(rt)["configured"] is False
for token in (at,bt,lt,anon):
    rpc("convay_meeting_numbering_read", token, {"p_tenant":None}, expected=(401,403))
intent={"p_tenant":None,"p_expected_revision":0,"p_request_id":rid(),
        "p_prefix":"TEST-","p_minimum_digits":4,"p_next_value":7}
receipt=rpc("convay_meeting_numbering_configure",rt,intent)
assert receipt["revision"]==1 and receipt["request_id"]==intent["p_request_id"]
assert rpc("convay_meeting_numbering_configure",rt,intent)==receipt
rpc("convay_meeting_numbering_configure",rt,{**intent,"p_next_value":8},expected=(409,))
assert rpc("convay_meeting_numbering_configure",rt,{**intent,"p_request_id":rid()},expected=(500,))["code"]=="40001"
rpc("convay_meeting_numbering_configure",lt,{**intent,"p_request_id":rid()},expected=(403,))
registry="/rest/v1/convay_entity_records"
ids=["local-numbered-"+rid() for _ in range(12)]
def create(identity):
    return call(registry,rt,{"entity_key":"bms.meetings","record_id":identity,
      "payload":{"id":identity,"meeting_id":identity,"approval_status":"Draft"}},method="POST")
with ThreadPoolExecutor(max_workers=6) as pool:
    list(pool.map(create,ids))
rows=[call(registry+"?entity_key=eq.bms.meetings&record_id=eq."+i,rt)[0] for i in ids]
assert sorted(r["payload"]["meeting_reference"] for r in rows)==[f"TEST-{n:04d}" for n in range(7,19)]
assert read(rt)["next_value"]==19
assert sql("SELECT count(*) FROM convay_private.meeting_numbering_receipts WHERE scope_key='legacy';",tuples=True)=="12"
path=registry+"?entity_key=eq.bms.meetings&record_id=eq."+ids[0]
call(path,rt,{"payload":{**rows[0]["payload"],"meeting_reference":"FORGED"}},method="PATCH",expected=(400,409))
assert call(path,rt)[0]["payload"]==rows[0]["payload"]
rpc("convay_meeting_numbering_configure",rt,{"p_tenant":None,"p_expected_revision":1,
    "p_request_id":rid(),"p_prefix":"TEST-","p_minimum_digits":4,"p_next_value":18},expected=(400,))
assert sql("SELECT has_table_privilege('authenticated','convay_private.meeting_numbering_receipts','SELECT')",tuples=True)=="f"
assert sql("SELECT has_function_privilege('anon','public.convay_meeting_numbering_read(uuid)','EXECUTE')",tuples=True)=="f"
print("AD09_REAL_AUTH_PASS: scoped root, denied users, idempotency, concurrent allocation, no rewind, immutable reference",flush=True)
