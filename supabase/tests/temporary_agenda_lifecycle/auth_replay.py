"""Real local GoTrue/Auth + PostgREST test, never a hosted database.
The only bootstrap substitution is the first migration's existing identity binding,
using the new disposable Auth root. All other checked-in migrations run unchanged.
This is a source replay, not a native backup of production data or a release.
"""
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import json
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
db = "supabase_db_convay-agenda-auth"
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
migrations = sorted((ROOT / "supabase/migrations").glob("*.sql"))
assert migrations and migrations[0].name == "20261103170409_bootstrap_single_super_admin_profile.sql"
for index, file in enumerate(migrations):
    source = file.read_text()
    if index == 0:
        pattern = r"where id = '[0-9a-f-]{36}'::uuid\s+and lower\(email\) = '[^']+'"
        source, n = re.subn(pattern, "where id = '" + root["id"] + "'::uuid\n    and lower(email) = '" + root["email"] + "'", source)
        assert n == 1, "Bootstrap binding changed; do not weaken original identity verification"
    print("Applying local source migration", file.name, flush=True)
    sql(source)
print("SOURCE_MIGRATION_REPLAY_PASS", len(migrations), flush=True)


# Isolated SQL candidate only. Never contact or alter a hosted project.
sql((ROOT/"supabase/sql/convay_temporary_agenda_lifecycle_candidate.sql").read_text())
sql(f"""
INSERT INTO public.user_profiles(user_id,username,display_name,account_role,account_status,email)
VALUES ('{legacy["id"]}','fixture-agenda-reader','Agenda Reader','user','active','{legacy["email"]}');
NOTIFY pgrst,'reload schema';
""")
rt,lt=login(root),login(legacy)
for attempt in range(30):
    if "/rpc/convay_promote_temporary_agenda" in call("/rest/v1/",rt).get("paths",{}): break
    if attempt==29: raise AssertionError("Promotion RPC schema cache unavailable")
    time.sleep(1)

DENIED=(400,401,403,409)
def row(key,record_id,token=rt):
    return call("/rest/v1/convay_entity_records?entity_key=eq."+key+"&record_id=eq."+record_id+"&select=record_id,payload,revision,tenant_id",token)
def batch(ops,token=rt,expected=(200,)):
    return rpc("convay_apply_entity_batch",token,{"p_ops":ops},expected=expected)
def create(key,payload): return {"entity_key":key,"action":"create","record_id":payload["id"],"payload":payload}
def update(key,record_id,payload): return {"entity_key":key,"action":"update","record_id":record_id,"payload":payload}
def mkmeeting(mid,chair):
    return {"id":mid,"meeting_id":mid,"meeting_title":"Local agenda fixture","approval_status":"Draft",
      "meeting_date":"2026-12-03","start_time":"10:00","time_zone":"Asia/Dhaka","mode":"Physical",
      "committee":"Board","chairperson_user_id":chair,"chairperson":chair}
def mktemp(mid,sid,aid,actor):
    at="2026-12-03T06:00:00Z";eid=aid+"-event"
    a={"id":aid,"agenda_id":aid,"agenda_title":"Temporary agenda","meeting_id":mid,"meeting_title":"Local agenda fixture",
       "committee":"Board","meeting_type":"Regular","owner_user_id":actor,"is_temporary":True,"agenda_level":1,
       "approval_status":"Draft","approval_history":[],"meeting_readiness":"In Review","source_session_id":sid,
       "source_interaction_id":eid,"description":"Exact local context","purpose":"For Discussion","estimated_duration":"15 min"}
    h={"status":"Pending Approval","prev_status":"Draft","action":"submit","by":"Untrusted supplied name","at":at,"note":"Local fixture"}
    e={"id":eid,"meeting_id":mid,"agenda_id":aid,"user_id":actor,"interaction_type":"agenda_change",
       "content":"Temporary agenda created","metadata":{"is_temporary":True,"session_id":sid},"created_at":at}
    return [create("bms.agenda",a),update("bms.agenda",aid,{"approval_status":"Pending Approval","approval_history":[h]}),create("bms.meetingInteractions",e)]
def decision(aid,status,action,token=rt,expected=(200,)):
    r=row("bms.agenda",aid)[0];p=r["payload"]
    h=p.get("approval_history",[])+[{"status":status,"prev_status":p["approval_status"],"action":action,"by":"Untrusted name","note":"Explicit test decision","reason":"Test reason"}]
    op=update("bms.agenda",aid,{"approval_status":status,"meeting_readiness":"Meeting Ready" if status=="Approved" else "In Review","approval_history":h})
    op["expected_revision"]=r["revision"]
    return rpc("convay_apply_agenda_batch",token,{"p_ops":[op]},expected=expected)
def promote(aid,revision,token=rt,expected=(200,)):
    return rpc("convay_promote_temporary_agenda",token,{"p_agenda_id":aid,"p_expected_revision":revision},expected=expected)
mid="AGTEST-"+rid();wrong="AGTEST-"+rid()
assert batch([create("bms.meetings",mkmeeting(mid,root["id"])),create("bms.meetings",mkmeeting(wrong,legacy["id"]))])==2
before="AGTEST-"+rid()
batch(mktemp(mid,"missing-session",before,root["id"]),expected=DENIED)
assert row("bms.agenda",before)==[]
ack=rpc("convay_force_start_meeting",rt,{"p_meeting_id":mid})
sid=ack["sessionId"]
other=rpc("convay_force_start_meeting",rt,{"p_meeting_id":wrong})
notleader="AGTEST-"+rid()
batch(mktemp(wrong,other["sessionId"],notleader,root["id"]),expected=DENIED)
assert row("bms.agenda",notleader)==[]
orphan="AGTEST-"+rid()
batch(mktemp(mid,sid,orphan,root["id"])[:2],expected=DENIED)
assert row("bms.agenda",orphan)==[]
badpair="AGTEST-"+rid()
badops=mktemp(mid,sid,badpair,root["id"])
badops[-1]["payload"]["metadata"]["session_id"]="foreign-session"
batch(badops,expected=DENIED)
assert row("bms.agenda",badpair)==[] and row("bms.meetingInteractions",badpair+"-event")==[]
aid="AGTEST-"+rid();rejected="AGTEST-"+rid()
ops=mktemp(mid,sid,aid,root["id"])
assert batch(ops)==3 and batch(mktemp(mid,sid,rejected,root["id"]))==3
saved=row("bms.agenda",aid)[0]
event=row("bms.meetingInteractions",aid+"-event")[0]
assert saved["payload"]["approval_status"]=="Pending Approval"
assert saved["payload"]["approval_history"][-1]["actor_id"]==root["id"]
assert saved["payload"]["approval_history"][-1]["by"]!="Untrusted supplied name"
assert event["payload"]["agenda_id"]==aid
batch(ops,expected=DENIED)
assert row("bms.agenda",aid)==[saved]
decision(aid,"Approved","approve",expected=DENIED)
assert row("bms.agenda",aid)==[saved]
promote(aid,saved["revision"],expected=DENIED)
promote(aid,saved["revision"],lt,expected=DENIED)
assert batch([update("bms.meetings",mid,{"approval_status":"Awaiting Minutes"}),
    update("bms.liveSessions",sid,{"session_status":"ended","ended_at":"2026-12-03T08:00:00Z","ended_by":root["id"]})])==2
late="AGTEST-"+rid()
batch(mktemp(mid,sid,late,root["id"]),expected=DENIED)
assert row("bms.agenda",late)==[]
decision(aid,"Approved","approve")
decision(rejected,"Rejected","reject")
approved=row("bms.agenda",aid)[0]
assert approved["payload"]["approval_status"]=="Approved"
# AG-15: direct authenticated registry writes cannot schedule an approved
# temporary source. Check the specific SQL invariant, not just any denial.
future="AGTEST-"+rid()
assert batch([create("bms.meetings",mkmeeting(future,root["id"]))])==1
link_id="AGLINK-"+rid()
link_payload={"id":link_id,"agenda_id":aid,"meeting_id":future,"display_order":1,
              "added_at":"2026-12-03T08:30:00Z","added_by":"Local fixture"}
denied=batch([create("bms.meetingAgendaLinks",link_payload)],expected=(400,))
assert denied.get("code")=="23514" and "Promote the approved temporary agenda" in denied.get("message","")
assert row("bms.meetingAgendaLinks",link_id)==[]
assert row("bms.agenda",aid)==[approved]
promote(rejected,row("bms.agenda",rejected)[0]["revision"],expected=DENIED)
promote(aid,approved["revision"]-1,expected=DENIED)
# Genuine concurrent Auth requests converge on exactly one permanent identity.
with ThreadPoolExecutor(max_workers=2) as pool:
    receipts=list(pool.map(lambda _:promote(aid,approved["revision"]),range(2)))
assert sorted(x["replayed"] for x in receipts)==[False,True]
assert receipts[0]["agenda_id"]==receipts[1]["agenda_id"]
pid=receipts[0]["agenda_id"]
permanent=row("bms.agenda",pid)[0]
assert permanent["payload"]["source_temporary_agenda_id"]==aid and permanent["payload"]["source_meeting_id"]==mid
assert permanent["payload"]["approval_status"]=="Draft" and permanent["payload"]["is_temporary"] is False
assert permanent["payload"]["meeting_id"]==""
assert row("bms.agenda",aid)==[approved] and row("bms.meetingInteractions",aid+"-event")==[event]
# Prevent direct conversion or provenance rewrite.
batch([update("bms.agenda",aid,{"is_temporary":False})],expected=DENIED)
batch([update("bms.agenda",pid,{"source_temporary_agenda_id":rejected})],expected=DENIED)
assert row("bms.agenda",pid)==[permanent]
# Positive control: a promoted permanent item is independently reviewed and
# can enter a future schedule; the same link cannot then be redirected.
decision(pid,"Pending Approval","submit")
decision(pid,"Approved","approve")
formal={**link_payload,"agenda_id":pid}
assert batch([create("bms.meetingAgendaLinks",formal)])==1
saved_link=row("bms.meetingAgendaLinks",link_id)
assert len(saved_link)==1 and saved_link[0]["payload"]["agenda_id"]==pid
denied=batch([update("bms.meetingAgendaLinks",link_id,{"agenda_id":aid})],expected=(400,))
assert denied.get("code")=="23514" and "Promote the approved temporary agenda" in denied.get("message","")
assert row("bms.meetingAgendaLinks",link_id)==saved_link
print("AG15_DIRECT_SQL_SCHEDULING_GUARD_PASS",flush=True)
print("AG18_19_REAL_LOCAL_AUTH_PASS: atomic pair, scoped chair, closure, history, rejected/stale/unauthorized promotion, concurrency, provenance",flush=True)
