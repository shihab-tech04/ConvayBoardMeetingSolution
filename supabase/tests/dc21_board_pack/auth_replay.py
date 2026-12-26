"""Real local GoTrue/Auth + PostgREST test, never a hosted database.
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


# Real disposable GoTrue identities and database grants. No production credentials.
role = rid()
profiles = ",\n".join(f"('{u['id']}','fixture-{i}','Fixture {i}','user','active','{u['email']}')" for i,u in enumerate([a,b,legacy]))
sql(f"""
INSERT INTO public.user_profiles(user_id,username,display_name,account_role,account_status,email) VALUES {profiles};
INSERT INTO public.convay_roles(id,name,description) VALUES ('{role}','Local board pack fixture','Disposable Auth REST test');
INSERT INTO public.convay_role_permissions(role_id,permission_id) VALUES ('{role}','doc_view'),('{role}','doc_share'),('{role}','pack_view'),('{role}','pack_create');
INSERT INTO public.convay_user_roles(user_id,role_id,assigned_by) SELECT user_id,'{role}','{root['id']}' FROM public.user_profiles WHERE account_role='user';
NOTIFY pgrst,'reload schema';
""")
rt, at, bt, lt = (login(u) for u in (root,a,b,legacy))
for attempt in range(30):
    try:
        rpc("convay_company_directory",rt,{"p_action":"list"})
        break
    except AssertionError:
        if attempt == 29: raise
        time.sleep(1)
def tenant_action(action, **kw):
    return rpc("convay_tenant_admin",rt,{"p_action":action,"p_request_id":rid(),**kw})
ta = tenant_action("create",p_display_name="Local company A")["tenant_id"]
tb = tenant_action("create",p_display_name="Local company B")["tenant_id"]
tenant_action("add_member",p_tenant_id=ta,p_member_user_id=a["id"],p_member_role="tenant_admin")
tenant_action("add_member",p_tenant_id=tb,p_member_user_id=b["id"],p_member_role="tenant_admin")
pack_registry="/rest/v1/convay_entity_records"
doc_id="local-document-"+rid()
doc={"id":doc_id,"doc_id":doc_id,"title":"Local fixture","confidentiality":"Public"}
# Trusted prerequisite fixture only: current document creation contract has a
# separate release candidate. Do not relax document RLS or claim document-create
# acceptance from this setup. All link writes below use actual GoTrue REST tokens.
fixture_payload = json.dumps(doc).replace("'", "''")
sql(f"""
BEGIN;
SELECT set_config('request.jwt.claim.sub','{root['id']}',true);
INSERT INTO public.convay_entity_records(entity_key,record_id,payload)
VALUES ('bms.documents','{doc_id}','{fixture_payload}'::jsonb);
COMMIT;
""")
assert len(call(pack_registry+"?entity_key=eq.bms.documents&record_id=eq."+doc_id,rt))==1
# The versioned migration was applied in the full-source replay above. Verify
# the reviewed candidate is exactly the SQL appended to that migration.
candidate=(ROOT/"supabase/release-candidates/dc21_board_pack_link_integrity.sql").read_text()
installed=(ROOT/"supabase/migrations/20261227010000_convay_board_pack_link_integrity.sql").read_text()
assert installed.endswith(candidate), "Candidate and migration differ"
pack_registry="/rest/v1/convay_entity_records"
pack_id="local-pack-"+rid(); version_id="local-version-"+rid(); link_id="local-link-"+rid()
pack_ref="BPK-local-"+rid()
pack_payload={"id":pack_id,"pack_id":pack_ref,"pack_title":"Local draft","approval_status":"Draft","version":"V1"}
call(pack_registry,rt,{"entity_key":"bms.boardpacks","record_id":pack_id,"payload":pack_payload},method="POST")
version_payload={"id":version_id,"version_id":version_id,"document_id":doc_id,"version_number":"1.0","approval_status":"Draft"}
call(pack_registry,rt,{"entity_key":"bms.docversions","record_id":version_id,"payload":version_payload},method="POST")
link_payload={"id":link_id,"link_id":link_id,"board_pack_id":pack_id,"document_id":doc_id,"linked_version_id":version_id,"link_status":"active"}
link_body={"entity_key":"bms.doc.pack_links","record_id":link_id,"payload":link_payload}
link_path=pack_registry+"?entity_key=eq.bms.doc.pack_links&record_id=eq."+link_id
for bad_pin in ("1.0","latest","missing"):
    call(pack_registry,rt,{**link_body,"payload":{**link_payload,"linked_version_id":bad_pin}},method="POST",expected=(400,409))
    assert call(link_path,rt)==[]
call(pack_registry,rt,{**link_body,"payload":{**link_payload,"board_pack_id":"unknown-pack"}},method="POST",expected=(403,))
for token in (at,bt,lt,anon):
    call(pack_registry,token,link_body,method="POST",expected=(401,403))
call(pack_registry,rt,link_body,method="POST")
assert call(link_path,rt)[0]["payload"]==link_payload
# Reclassifying or renaming the row must not bypass the link guard.
for change in ({"entity_key":"bms.documents"}, {"record_id":"forged-link"},
               {"payload":{**link_payload,"link_id":"forged-link"}}):
    call(link_path,rt,change,method="PATCH",expected=(400,403,409))
    assert call(link_path,rt)[0]["payload"]==link_payload
# Both record and display aliases identify the same pack. A second current
# link must fail even when its ID and board-pack reference differ.
for alias in (pack_id,pack_ref):
    duplicate_id="local-duplicate-"+rid()
    duplicate={**link_payload,"id":duplicate_id,"link_id":duplicate_id,"board_pack_id":alias}
    call(pack_registry,rt,{**link_body,"record_id":duplicate_id,"payload":duplicate},method="POST",expected=(400,409))
    assert call(pack_registry+"?record_id=eq."+duplicate_id,rt)==[]
# Remove/re-add is allowed, but reactivating the previous row would duplicate
# the current membership. Keep the original fixture active for later tests.
call(link_path,rt,{"payload":{**link_payload,"link_status":"removed"}},method="PATCH")
replacement_id="local-replacement-"+rid()
replacement={**link_payload,"id":replacement_id,"link_id":replacement_id,"board_pack_id":pack_ref}
replacement_path=pack_registry+"?record_id=eq."+replacement_id
call(pack_registry,rt,{**link_body,"record_id":replacement_id,"payload":replacement},method="POST")
call(link_path,rt,{"payload":link_payload},method="PATCH",expected=(400,409))
call(replacement_path,rt,method="DELETE")
call(link_path,rt,{"payload":link_payload},method="PATCH")
# Two authenticated requests race for the same new pack/document pair.
# Only one current membership may commit, including mixed aliases.
race_pack="local-race-pack-"+rid(); race_ref="BPK-race-"+rid()
call(pack_registry,rt,{"entity_key":"bms.boardpacks","record_id":race_pack,"payload":{**pack_payload,"id":race_pack,"pack_id":race_ref}},method="POST")
race_ids=["local-race-link-"+rid(),"local-race-link-"+rid()]
def race_link(pair):
    identity,alias=pair
    return call(pack_registry,rt,{**link_body,"record_id":identity,"payload":{**link_payload,"id":identity,"link_id":identity,"board_pack_id":alias}},method="POST",expected=(201,400,409))
with ThreadPoolExecutor(max_workers=2) as pool:
    list(pool.map(race_link,zip(race_ids,(race_pack,race_ref))))
assert sum(len(call(pack_registry+"?record_id=eq."+i,rt)) for i in race_ids)==1
print("LOCAL_BOARD_PACK_MEMBERSHIP_UNIQUENESS_PASS: alias duplicate, removal/re-add, reactivation denial and concurrent insertion",flush=True)
call(link_path,rt,{"payload":{**link_payload,"board_pack_id":"other-pack"}},method="PATCH",expected=(400,409))
assert call(link_path,rt)[0]["payload"]==link_payload
pack_path=pack_registry+"?entity_key=eq.bms.boardpacks&record_id=eq."+pack_id
# Reproduce an existing non-draft pack without claiming the publish journey works.
call(pack_path,rt,{"payload":{**pack_payload,"approval_status":"Approved"}},method="PATCH")
call(link_path,rt,{"payload":{**link_payload,"link_status":"removed"}},method="PATCH",expected=(400,409))
call(link_path,rt,method="DELETE",expected=(400,409))
assert call(link_path,rt)[0]["payload"]==link_payload
print("LOCAL_BOARD_PACK_LINK_INTEGRITY_PASS: exact version, valid draft, invalid alias, unauthorized actor, reparent and non-draft mutation denial",flush=True)


# Scope checks: a user with pack_create and doc_share but no doc_edit is denied.
extra_pack="local-scope-pack-"+rid()
call(pack_registry,rt,{"entity_key":"bms.boardpacks","record_id":extra_pack,"payload":{**pack_payload,"id":extra_pack,"pack_id":extra_pack}},method="POST")
extra_id="local-scope-link-"+rid()
extra={**link_payload,"id":extra_id,"link_id":extra_id,"board_pack_id":extra_pack}
extra_body={**link_body,"record_id":extra_id,"payload":extra}
extra_path=pack_registry+"?record_id=eq."+extra_id
call(pack_registry,lt,extra_body,method="POST",expected=(403,))
assert call(extra_path,rt)==[]
sql(f"INSERT INTO public.convay_role_permissions(role_id,permission_id) VALUES ('{role}','doc_edit');")
# Existing genuine session gains the approved role permission. A/B still cannot
# access the unscoped legacy document or pack; the legacy delegate can.
for token in (at,bt):
    call(pack_registry,token,extra_body,method="POST",expected=(403,))
assert call(extra_path,rt)==[]
call(pack_registry,lt,extra_body,method="POST")
assert call(extra_path,rt)[0]["payload"]==extra
assert sql(f"SELECT count(*) FROM convay_private.entity_changes WHERE entity_key='bms.doc.pack_links' AND record_id='{extra_id}' AND operation='INSERT' AND actor_id='{legacy['id']}'",tuples=True)=="1"
sql(f"DELETE FROM public.convay_role_permissions WHERE role_id='{role}' AND permission_id='doc_edit';")
call(extra_path,lt,{"payload":{**extra,"link_status":"removed"}},method="PATCH",expected=(403,))
assert call(extra_path,rt)[0]["payload"]==extra
assert sql(f"SELECT count(*) FROM convay_private.entity_changes WHERE entity_key='bms.doc.pack_links' AND record_id='{extra_id}'",tuples=True)=="1"
print("DC21_SCOPED_MUTATION_AUDIT_PASS: real Auth sessions, denied missing edit permission, A/B legacy isolation, valid delegate, revocation and unchanged audit on denial",flush=True)
