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
db = "supabase_db_convay-sql01-auth"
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

# SQL-01 uses the existing checked-in migration stack and actual GoTrue sessions.
# No external connections, seeded success receipts, disabled guards or real data.
hosted_template["submission_apply_or_verify"](migrations, sql, ROOT)
hosted_template["apply_or_verify"](migrations, sql, ROOT)
sql((ROOT / "supabase/sql/convay_template_definition_validation.sql").read_text())
sql((ROOT / "supabase/sql/convay_template_runtime_validation.sql").read_text())
print("SQL01_03_COMPOSED_SCHEMA_INSTALLED",flush=True)
role = rid()
sql(f"""
INSERT INTO public.user_profiles(user_id,username,display_name,account_role,account_status,email)
VALUES ('{legacy['id']}','fixture-sql01-reader','SQL01 Reader','user','active','{legacy['email']}');
INSERT INTO public.convay_roles(id,name,description) VALUES ('{role}','SQL01 reader','Disposable Auth REST test');
INSERT INTO public.convay_role_permissions(role_id,permission_id) VALUES ('{role}','mtg_view');
INSERT INTO public.convay_user_roles(user_id,role_id,assigned_by) VALUES ('{legacy['id']}','{role}','{root['id']}');
NOTIFY pgrst,'reload schema';
""")
rt, lt = login(root), login(legacy)
for attempt in range(30):
    if "/rpc/convay_apply_meeting_submission" in call("/rest/v1/", rt).get("paths", {}):
        break
    if attempt == 29:
        raise AssertionError("SQL01 RPC schema cache not ready")
    time.sleep(1)

def recover(token, request_id, expected=(200,)):
    return rpc("convay_read_meeting_submission_batch",token,{"p_request_id":request_id},expected=expected)
def submit(token,request_id,ops,tenant=None,expected=(200,)):
    return rpc("convay_apply_meeting_submission",token,{"p_request_id":request_id,"p_tenant_id":tenant,"p_ops":ops},expected=expected)
def row(token,key,record_id):
    result=call("/rest/v1/convay_entity_records?entity_key=eq."+key+"&record_id=eq."+record_id+"&select=record_id,payload,created_at,revision,tenant_id",token)
    assert len(result)==1, "Canonical row readback missing or duplicated"
    return result[0]
meeting_id="sql01-local-"+rid()
child_id=meeting_id+"-LNK001"
req=rid()
root_payload={"id":meeting_id,"meeting_id":meeting_id,"meeting_title":"Local SQL01 meeting","approval_status":"Draft","request_id":req}
child_payload={"id":child_id,"meeting_id":meeting_id,"user_id":root["id"],"participant_type":"Organizer"}
ops=[{"entity_key":"bms.meetings","action":"create","payload":root_payload},
     {"entity_key":"bms.meetingParticipantLinks","action":"create","payload":child_payload}]
assert recover(rt,req)["state"]=="not_found"
# Genuine concurrent HTTP transactions: exactly one write and one exact replay.
with ThreadPoolExecutor(max_workers=2) as pool:
    acks=list(pool.map(lambda _: submit(rt,req,ops),range(2)))
assert sorted(a["replayed"] for a in acks)==[False,True]
assert all(a["record_id"]==meeting_id and a["request_id"]==req and a["batch_size"]==2 and a["state"]=="committed" for a in acks)
first=row(rt,"bms.meetings",meeting_id)
first_child=row(rt,"bms.meetingParticipantLinks",child_id)
assert first["payload"]["request_id"]==req and first["tenant_id"] is None
assert first_child["payload"]["user_id"]==root["id"]
assert recover(rt,req)["state"]=="committed"
# Refresh: obtain a different valid session for the same actor; replay frozen batch.
rt=login(root)
assert recover(rt,req)["record_id"]==meeting_id
assert submit(rt,req,ops)["replayed"] is True
assert row(rt,"bms.meetings",meeting_id)["revision"]==first["revision"]
changed=json.loads(json.dumps(ops)); changed[0]["payload"]["meeting_title"]="Changed intent"
submit(rt,req,changed,expected=(400,))
assert recover(lt,req)["state"]=="not_found"
recover(anon,req,expected=(401,403))
# Real read-only actor cannot submit an independent draft.
denied_id="sql01-denied-"+rid(); denied_req=rid()
denied_ops=[{"entity_key":"bms.meetings","action":"create","payload":{"id":denied_id,"meeting_id":denied_id,"meeting_title":"Denied","approval_status":"Draft","request_id":denied_req}}]
submit(lt,denied_req,denied_ops,expected=(401,403))
assert recover(rt,denied_req)["state"]=="not_found"
# Existing tenant gate remains authoritative. Provisioning only, no activation.
tenant=rpc("convay_tenant_admin",rt,{"p_action":"create","p_request_id":rid(),"p_display_name":"SQL01 local tenant"})
assert tenant["tenant_active"] is False
submit(rt,denied_req,denied_ops,tenant=tenant["tenant_id"],expected=(401,403))
assert recover(rt,denied_req)["state"]=="not_found"
# Replace a canonical child under a new frozen draft request; old receipt is historical.
req2=rid()
update_ops=[{"entity_key":"bms.meetings","action":"update","record_id":meeting_id,"payload":{"request_id":req2,"meeting_id":meeting_id,"meeting_title":"Updated local draft"}},
            {"entity_key":"bms.meetingParticipantLinks","action":"delete","record_id":child_id},
            {"entity_key":"bms.meetingParticipantLinks","action":"create","payload":{**child_payload,"user_id":legacy["id"]}}]
ack=submit(rt,req2,update_ops)
assert ack["state"]=="committed" and ack["batch_size"]==3 and ack["replayed"] is False
assert submit(rt,req2,update_ops)["replayed"] is True
assert recover(rt,req)["state"]=="unavailable"
assert row(rt,"bms.meetingParticipantLinks",child_id)["payload"]["user_id"]==legacy["id"]
# Cross-meeting child denial rolls back the root and receipt as one transaction.
bad_req=rid(); bad_id="sql01-bad-"+rid()
bad_ops=[{"entity_key":"bms.meetings","action":"create","payload":{"id":bad_id,"meeting_id":bad_id,"meeting_title":"Bad link","approval_status":"Draft","request_id":bad_req}},
         {"entity_key":"bms.meetingParticipantLinks","action":"create","payload":{"id":bad_id+"-L","meeting_id":meeting_id,"user_id":root["id"],"participant_type":"Organizer"}}]
submit(rt,bad_req,bad_ops,expected=(401,403))
assert recover(rt,bad_req)["state"]=="not_found"
assert call("/rest/v1/convay_entity_records?entity_key=eq.bms.meetings&record_id=eq."+bad_id,rt)==[]
# An existing child from another meeting cannot be reassigned by a submission.
move_req=rid(); move_id="sql01-move-"+rid()
move_ops=[{"entity_key":"bms.meetings","action":"create","payload":{"id":move_id,"meeting_id":move_id,"meeting_title":"Forbidden child move","approval_status":"Draft","request_id":move_req}},
          {"entity_key":"bms.meetingParticipantLinks","action":"update","record_id":child_id,"payload":{"meeting_id":move_id}}]
original_child=row(rt,"bms.meetingParticipantLinks",child_id)
submit(rt,move_req,move_ops,expected=(401,403))
assert recover(rt,move_req)["state"]=="not_found"
assert call("/rest/v1/convay_entity_records?entity_key=eq.bms.meetings&record_id=eq."+move_id,rt)==[]
assert row(rt,"bms.meetingParticipantLinks",child_id)==original_child
print("SQL01_ORIGINAL_CHILD_SCOPE_PASS",flush=True)
# Revoke actual permission then verify server denial with a still-valid token.
sql(f"DELETE FROM public.convay_role_permissions WHERE role_id='{role}' AND permission_id='mtg_view';")
recover(lt,req2,expected=(401,403))
# Unmodified generic API remains compatible (no request ID).
legacy_id="sql01-legacy-"+rid()
legacy_ops=[{"entity_key":"bms.meetings","action":"create","payload":{"id":legacy_id,"meeting_id":legacy_id,"meeting_title":"Legacy draft","approval_status":"Draft"}}]
assert rpc("convay_apply_entity_batch",rt,{"p_ops":legacy_ops})==1
assert row(rt,"bms.meetings",legacy_id)["payload"]["id"]==legacy_id
print("SQL01_LOCAL_AUTH_REST_PASS: migration replay, real JWT refresh, concurrent exact replay, changed intent, child readback, rollback, read-only denial, tenant gate, revocation and legacy compatibility",flush=True)
