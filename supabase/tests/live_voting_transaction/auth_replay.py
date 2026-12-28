"""Real local GoTrue/Auth + PostgREST voting authority test, never a hosted database.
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
db = "supabase_db_convay-voting-auth"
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
scoped_version = ROOT / "supabase/migrations" / hosted_template["SCOPED_ATTENDANCE_MIGRATION"]
if "--staged-attendance" in sys.argv[2:] and scoped_version.exists():
    # Preserve the real prior-state receipt rehearsal; install the exact hosted
    # migration once, after the original SQL has produced an active receipt.
    migrations = [file for file in migrations if file != scoped_version]
assert migrations and migrations[0].name == "20261103170409_bootstrap_single_super_admin_profile.sql"
for index, file in enumerate(migrations):
    source = file.read_text()
    if file.name == "20261219153932_convay_agenda_c05_browser_activation.sql":
        # Reproduce the pre-existing activation prerequisites in this isolated
        # database; keep the migration and its safety checks unchanged.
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
# Verify both the versioned communication worker and its private base when installed.
# Verify actual catalog definitions, grants, tables, triggers and source hashes
# before proceeding with this owner-specific Auth/REST acceptance.
assert hosted_template["verify_runtime"](migrations, sql)
assert hosted_template["verify_batch"](migrations, sql)
assert hosted_template["verify_phase"](migrations, sql)
assert hosted_template["verify_lifecycle"](migrations, sql)



# Prefer the committed production migration when it is present in the replay.
# Older branches retain the isolated disposable SQL fixture.
production_backend = sql(
    "select to_regclass('convay_private.vote_motions') is not null "
    "and to_regprocedure('public.convay_vote_command_scoped(uuid,uuid,uuid,text,text,jsonb)') is not null;",
    tuples=True,
) == "t"
if production_backend:
    print("PRODUCTION_VOTING_MIGRATION_REPLAY_PASS", flush=True)
    if "--staged-attendance" in sys.argv[2:]:
        # Isolated fixture records model existing null-tenant attendance data.
        # The SQL candidate is applied only to this unlinked disposable database.
        sql(f"""
        insert into convay_private.live_attendance_commands
          (request_id,actor_id,meeting_id,participant_id,next_status,expected_revision,receipt)
          values ('local_legacy_preservation_01','{root["id"]}','LOCAL-LEGACY','LOCAL-ACTOR',
                  'Present',0,'{{"fixture":true}}'::jsonb);
        insert into convay_private.live_quorum_snapshots(meeting_id,revision,required,present,met)
          values ('LOCAL-LEGACY',1,1,1,true);
        """)
        command_sql = "select (to_jsonb(t)-'tenant_id'-'session_id'-'tenant_scope')::text from convay_private.live_attendance_commands t where request_id='local_legacy_preservation_01';"
        quorum_sql = "select (to_jsonb(t)-'tenant_id'-'session_id'-'tenant_scope')::text from convay_private.live_quorum_snapshots t where meeting_id='LOCAL-LEGACY';"
        before_command = sql(command_sql, tuples=True)
        before_quorum = sql(quorum_sql, tuples=True)
        # Exercise the deployed legacy function first on an isolated active session.
        sql(f"""
        begin;
        select set_config('request.jwt.claim.sub','{root["id"]}',true);
        insert into public.convay_entity_records(entity_key,record_id,tenant_id,payload,created_by) values
          ('bms.meetings','LOCAL-LIVE-LEGACY',null,jsonb_build_object(
            'id','LOCAL-LIVE-LEGACY','meeting_id','LOCAL-LIVE-LEGACY','mode','Virtual','committee','BODY-LOCAL-LEGACY',
            'approval_status','Draft','time_zone','Asia/Dhaka',
            'meeting_date',(clock_timestamp() at time zone 'Asia/Dhaka')::date::text,
            'start_time',to_char(clock_timestamp() at time zone 'Asia/Dhaka','HH24:MI')),'{root["id"]}'),
          ('bms.meetingParticipantLinks','LINK-LOCAL-LEGACY',null,jsonb_build_object('id','LINK-LOCAL-LEGACY','meeting_id','LOCAL-LIVE-LEGACY','user_id','{root["id"]}','participant_type','Member','quorum_eligible',true),'{root["id"]}'),
          ('bms.govbodies','BODY-LOCAL-LEGACY',null,'{{"id":"BODY-LOCAL-LEGACY","status":"Active"}}','{root["id"]}'),
          ('bms.quorumrules','RULE-LOCAL-LEGACY',null,'{{"id":"RULE-LOCAL-LEGACY","rule_id":"RULE-LOCAL-LEGACY","governance_body_id":"BODY-LOCAL-LEGACY","meeting_id":"LOCAL-LIVE-LEGACY","rule_name":"Local test quorum","status":"Active","rule_type":"fixed_number","minimum_members_count":"1","minimum_percentage":"0","policy_version":"1"}}','{root["id"]}');
        update public.convay_entity_records set payload=jsonb_set(payload,'{{approval_status}}','"Scheduled"'::jsonb)
          where entity_key='bms.meetings' and record_id='LOCAL-LIVE-LEGACY';
        update public.convay_entity_records set payload=jsonb_set(payload,'{{approval_status}}','"Published"'::jsonb)
          where entity_key='bms.meetings' and record_id='LOCAL-LIVE-LEGACY';
        update public.convay_entity_records set payload=jsonb_set(payload,'{{approval_status}}','"In Progress"'::jsonb)
          where entity_key='bms.meetings' and record_id='LOCAL-LIVE-LEGACY';
        insert into public.convay_entity_records(entity_key,record_id,tenant_id,payload,created_by)
          values ('bms.liveSessions','SES-LOCAL-LEGACY',null,jsonb_build_object('id','SES-LOCAL-LEGACY','meeting_id','LOCAL-LIVE-LEGACY','session_status','active','started_at',clock_timestamp()),'{root["id"]}');
        update convay_private.live_attendance_release_gate set enabled=true where singleton=true;
        commit;
        """)
        legacy_call = f"select public.convay_commit_live_attendance('{root['id']}','LOCAL-LIVE-LEGACY','{root['id']}','Present',0,'local_legacy_before_001',true,'Online')::text;"
        old_receipt = sql(legacy_call, tuples=True)
        old_revision = json.loads(old_receipt)["attendanceRevision"]
        legacy_read = f"select public.convay_read_live_attendance('{root['id']}','LOCAL-LIVE-LEGACY','{root['id']}')::text;"
        old_read = json.loads(sql(legacy_read, tuples=True))
        # Exercise the exact coordinated release transaction, not just the
        # disposable test body. Assert the production wrapper retains every
        # reviewed statement in the staged candidate.
        candidate = (ROOT / "supabase/tests/live_attendance_scoped/activation_candidate.sql").read_text()
        release = (ROOT / "supabase/sql/convay_scoped_attendance_release.sql").read_text()
        assert release.split("-- BEGIN EXACT REVIEWED SCOPED ATTENDANCE BODY\n", 1)[1].split("-- END EXACT REVIEWED SCOPED ATTENDANCE BODY\n", 1)[0] == candidate[candidate.index("alter table convay_private.live_attendance_commands"):]
        if scoped_version.exists():
            assert scoped_version.read_text() == release
            hosted_template["prepare"](scoped_version,sql)
        sql(release)
        if scoped_version.exists():
            hosted_template["verify_scoped_attendance"](scoped_version,sql)
        assert sql(legacy_call, tuples=True) == old_receipt, "Existing legacy retry changed"
        current_read = json.loads(sql(legacy_read, tuples=True))
        assert {k: current_read[k] for k in old_read} == old_read, "Legacy readback or quorum changed"
        assert current_read["sessionId"] == "SES-LOCAL-LEGACY", "Scoped session proof missing"
        continued = json.loads(sql(f"select public.convay_commit_live_attendance('{root['id']}','LOCAL-LIVE-LEGACY','{root['id']}','Left',{old_revision},'local_legacy_after_0001',true,'Online')::text;", tuples=True))
        assert continued["status"] == "Left" and continued["attendanceRevision"] > old_revision, "Legacy session did not continue"
        sql("update convay_private.live_attendance_release_gate set enabled=false where singleton=true;")
        print("EXACT_SCHEMA_LEGACY_BEFORE_AFTER_RPC_PASS", flush=True)
        assert sql(command_sql, tuples=True) == before_command, "Legacy command changed"
        assert sql(quorum_sql, tuples=True) == before_quorum, "Legacy quorum changed"
        assert sql("select enabled from convay_private.live_attendance_company_gate where singleton=true;", tuples=True) == "f", "Company gate unexpectedly enabled"
        assert sql("select to_regprocedure('convay_private.resolve_live_attendance_scope(uuid,text,text)') is not null;", tuples=True) == "t", "Scoped resolver missing"
        assert sql("select has_function_privilege('authenticated','public.convay_commit_live_attendance_scoped(uuid,text,text,text,bigint,text,boolean,text,uuid,text)','EXECUTE');", tuples=True) == "f", "Scoped command exposed to browser"
        print("STAGED_ATTENDANCE_EXACT_SCHEMA_LEGACY_PRESERVATION_PASS", flush=True)
else:
    for name in ("attendance_dependency_fixture.sql","candidate.sql","release_guard.sql","projections.sql","gateway.sql"):
        sql((ROOT/"supabase/tests/live_voting_transaction"/name).read_text())
sql("NOTIFY pgrst,'reload schema';")
rt=login(root)
at=login(a)
def session_id(token):
    import base64
    claims=token.split(".")[1]
    return str(uuid.UUID(json.loads(base64.urlsafe_b64decode(claims+"="*(-len(claims)%4)))["session_id"]))
hs,vs=session_id(rt),session_id(at)
assert sql(f"select count(*) from auth.sessions where (id='{hs}' and user_id='{root['id']}') or (id='{vs}' and user_id='{a['id']}');",tuples=True)=="2"
path="/rest/v1/rpc/convay_vote_command_scoped"
tenant=rid();round_id=rid()
args={"p_actor_id":root["id"],"p_auth_session_id":hs,"p_tenant_id":tenant,"p_meeting_id":"LOCAL-MEETING","p_session_id":"LOCAL-SESSION","p_command":{"action":"cast","roundId":round_id,"choice":"For","requestId":"local_real_auth_000001"}}
def svc(body,expected=(200,)):
    return call(path,service,body,expected=expected,service_call=True)
def deny(body,message):
    e=svc(body,(403,))
    assert e.get("code")=="42501" and message in e.get("message",""), "Expected specific authorization gate"
for attempt in range(30):
    try:
        schema=call("/rest/v1/",service,service_call=True)
        if path.removeprefix("/rest/v1") in schema.get("paths",{}): break
    except AssertionError: pass
    if attempt==29: raise AssertionError("Disposable RPC schema cache unavailable")
    time.sleep(1)
# Real signed JWTs cannot invoke the service-only command or read private tables.
for token in (rt,at,anon):
    e=call(path,token,args,expected=(401,403,404))
    assert e.get("code") in ("42501","PGRST202"), "Direct browser command unexpectedly exposed"
for table in ("vote_participation","vote_named_ballots","vote_rounds"):
    assert sql(f"select has_table_privilege('authenticated','convay_private.{table}','SELECT,INSERT,UPDATE,DELETE') or has_table_privilege('service_role','convay_private.{table}','SELECT,INSERT,UPDATE,DELETE');",tuples=True)=="f"
# Real local Auth, not a synthetic JWT: only the active platform root can
# save a proposal. A proposal never creates an approved voting version.
policy_tenant=rid()
sql(f"insert into convay_private.tenants(id,display_name,lifecycle_state) values ('{policy_tenant}','Local policy fixture','active');")
proposal={"p_tenant":policy_tenant,"p_policy":"LOCAL-POLICY","p_expected_revision":0,"p_request":"local_policy_request_01","p_parameters":{"method":"Open","numerator":1,"denominator":2,"basis":"cast","comparison":"gt","min_cast":1,"reopen_allowed":False,"seconder_required":False,"recheck_at_close":True,"visible_live_tally":False,"visible_named_ballots":False,"applicable_to":"Local fixture board","eligible_voters":"Local fixture members"}}
denied=rpc("convay_prepare_voting_policy",at,proposal,expected=(403,))
assert denied.get("code")=="42501"
saved=rpc("convay_prepare_voting_policy",rt,proposal)
assert saved["status"]=="Draft" and saved["revision"]==1 and saved["replayed"] is False
retry=rpc("convay_prepare_voting_policy",rt,proposal)
assert retry["revision"]==1 and retry["replayed"] is True
read_proposal={"p_tenant":policy_tenant,"p_policy":"LOCAL-POLICY","p_revision":1}
readback=rpc("convay_read_voting_policy_proposal",rt,read_proposal)
assert readback["status"]=="Draft" and readback["parameters"]==proposal["p_parameters"]
denied_read=rpc("convay_read_voting_policy_proposal",at,read_proposal,expected=(403,))
assert denied_read.get("code")=="42501"
assert sql(f"select count(*) from convay_private.approved_vote_policy_versions where tenant_id='{policy_tenant}' and policy_id='LOCAL-POLICY';",tuples=True)=="0"
assert sql("select has_table_privilege('authenticated','convay_private.vote_policy_proposals','SELECT,INSERT,UPDATE,DELETE');",tuples=True)=="f"
print("VT_POLICY_DRAFT_REAL_AUTH_PASS: root-only draft, idempotent retry, no approved policy",flush=True)
deny({**args,"p_auth_session_id":vs},"Authenticated session unavailable")
deny(args,"Transactional voting not activated")
# A read uses the real persisted Auth identity and the actual tenant membership
# function, not the simplified bootstrap's replacement. Missing tenant denies.
read={**args,"p_command":{"action":"archive"}}
deny(read,"Archive access denied")
# Local-only test switch, not a production authorization. The SQL guard must
# fail independently of the Edge-side privacy preflight.
sql("update convay_private.transactional_voting_gate set enabled=true where singleton;")
# Use actual service role plus unsafe transaction-local
# logging config to test the SQL execution boundary deterministically.
# No user-controlled custom GUC can activate a vote: the caller must first pass
# the service-only RPC, verified Auth session and default-off gate.
probe=sql(f"""
BEGIN;
SET LOCAL log_parameter_max_length_on_error=-1;
SET LOCAL ROLE service_role;
DO $probe$ BEGIN
 PERFORM public.convay_vote_command_scoped('{root["id"]}','{hs}','{tenant}','LOCAL-MEETING','LOCAL-SESSION','{{"action":"cast","roundId":"{round_id}","choice":"For","requestId":"local_real_auth_000001"}}'::jsonb);
 RAISE EXCEPTION 'Unsafe logging accepted';
EXCEPTION WHEN insufficient_privilege THEN
 IF SQLERRM <> 'Voting privacy verification is unavailable' THEN RAISE; END IF;
END $probe$;
ROLLBACK;
""")
# Revocation is checked against the actual Auth session row, even if a previously
# verified actor/session receipt is replayed. No hosted users are touched.
sql(f"delete from auth.sessions where id='{hs}' and user_id='{root['id']}';",local_restore_admin=True)
revoked=rpc("convay_prepare_voting_policy",rt,proposal,expected=(403,))
assert revoked.get("code")=="42501" and "Authenticated session unavailable" in revoked.get("message","")
revoked_read=rpc("convay_read_voting_policy_proposal",rt,read_proposal,expected=(403,))
assert revoked_read.get("code")=="42501" and "Authenticated session unavailable" in revoked_read.get("message","")
deny(args,"Authenticated session unavailable")
assert sql("select (select count(*) from convay_private.vote_participation)+(select count(*) from convay_private.vote_named_ballots)+(select count(*) from convay_private.vote_rounds);",tuples=True)=="0"
sql("update convay_private.transactional_voting_gate set enabled=false where singleton=true;")
assert sql("select enabled from convay_private.transactional_voting_gate where singleton=true;",tuples=True)=="f"
print("VT_EXACT_SCHEMA_REAL_AUTH_BOUNDARY_PASS: source migration replay, genuine sessions, browser denial, default-off, tenant denial, direct SQL logging guard, session revocation, zero writes",flush=True)
