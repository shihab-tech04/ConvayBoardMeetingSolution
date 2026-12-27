"""Real local GoTrue/Auth + PostgREST test for tenant meeting submissions, never hosted.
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

def rpc(name, token, data, expected=(200,), service_call=False):
    return call("/rest/v1/rpc/" + name, token, data, expected=expected, service_call=service_call)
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



# Independent local Auth identities. The application role grants do not grant
# tenant membership. Only the explicitly assigned tenant may be written.
role=rid()
profiles=",\n".join(f"('{u['id']}','fixture-{i}','Fixture {i}','user','active','{u['email']}')" for i,u in enumerate([a,b,legacy]))
sql(f"""
INSERT INTO public.user_profiles(user_id,username,display_name,account_role,account_status,email) VALUES {profiles};
INSERT INTO public.convay_roles(id,name,description) VALUES ('{role}','Scoped meeting fixture','Disposable Auth test');
INSERT INTO public.convay_role_permissions(role_id,permission_id)
 VALUES ('{role}','mtg_view'),('{role}','mtg_create'),('{role}','mtg_update'),
 ('{role}','mtg_participants'),('{role}','mtg_rsvp'),('{role}','mtg_approve');
INSERT INTO public.convay_user_roles(user_id,role_id,assigned_by)
 VALUES ('{a['id']}','{role}','{root['id']}'),('{b['id']}','{role}','{root['id']}');
NOTIFY pgrst,'reload schema';
""")
rt,at,bt,lt=(login(u) for u in (root,a,b,legacy))
for attempt in range(30):
    try:
        rpc("convay_meeting_numbering_scopes",rt,{})
        break
    except AssertionError:
        if attempt==29: raise
        time.sleep(1)
def tenant_action(action,**kw):
    return rpc("convay_tenant_admin",rt,{"p_action":action,"p_request_id":rid(),**kw})
ta=tenant_action("create",p_display_name="Scoped meeting A")["tenant_id"]
tb=tenant_action("create",p_display_name="Scoped meeting B")["tenant_id"]
tenant_action("add_member",p_tenant_id=ta,p_member_user_id=a["id"],p_member_role="tenant_admin")
tenant_action("add_member",p_tenant_id=tb,p_member_user_id=b["id"],p_member_role="tenant_admin")
# Only the disposable database receives active fixture tenants. The production
# provisioning and isolation certification gates are deliberately unchanged.
sql(f"UPDATE convay_private.tenants SET lifecycle_state='active' WHERE id IN ('{ta}','{tb}');")
meeting="local-meeting-"+rid(); participant="local-participant-"+rid(); request=rid()
ops=[{"entity_key":"bms.meetings","action":"create","payload":{"id":meeting,"meeting_id":meeting,
      "approval_status":"Draft","request_id":request}},
     {"entity_key":"bms.participants","action":"create","payload":{"id":participant,"meeting_id":meeting,
      "user_id":a["id"]}}]
args={"p_request_id":request,"p_tenant_id":ta,"p_ops":ops}
for token in (bt,lt,anon):
    rpc("convay_apply_scoped_meeting_submission",token,args,expected=(401,403))
result=rpc("convay_apply_scoped_meeting_submission",at,args)
assert result["state"]=="committed" and result["tenant_id"]==ta and result["batch_size"]==2
assert rpc("convay_apply_scoped_meeting_submission",at,args)["replayed"] is True
assert rpc("convay_read_meeting_submission_batch",at,{"p_request_id":request})["state"]=="committed"
assert rpc("convay_read_meeting_submission_batch",bt,{"p_request_id":request})["state"]!="committed"
path="/rest/v1/convay_entity_records?entity_key=eq.bms.meetings&record_id=eq."+meeting
row=call(path,at)[0]
assert row["tenant_id"]==ta and row["payload"]["meeting_id"]==meeting
assert call(path,bt)==[] and call(path,lt)==[]
rpc("convay_apply_scoped_meeting_submission",at,{**args,"p_ops":[{**ops[0],"payload":{**ops[0]["payload"],"approval_status":"Pending Approval"}},ops[1]]},expected=(400,409,500))
# A resumed draft atomically replaces a child with the same identity.
update_req=rid()
updated=[{"entity_key":"bms.meetings","action":"update","record_id":meeting,
          "payload":{"approval_status":"Draft","request_id":update_req}},
         {"entity_key":"bms.participants","action":"delete","record_id":participant},
         {"entity_key":"bms.participants","action":"create",
          "payload":{"id":participant,"meeting_id":meeting,"user_id":a["id"]}}]
update_args={"p_request_id":update_req,"p_tenant_id":ta,"p_ops":updated}
assert rpc("convay_apply_scoped_meeting_submission",at,update_args)["state"]=="committed"
assert rpc("convay_apply_scoped_meeting_submission",at,update_args)["replayed"] is True
rpc("convay_apply_scoped_meeting_submission",bt,update_args,expected=(401,403))
# The privileged approval RPC must enforce the same company boundary.
approval_req=rid(); approval_id="approval-"+rid()
approval_ops=[{"entity_key":"bms.meetings","action":"create","payload":{
    "id":approval_id,"meeting_id":approval_id,"approval_status":"Pending Approval","request_id":approval_req}}]
assert rpc("convay_apply_scoped_meeting_submission",at,{"p_request_id":approval_req,"p_tenant_id":ta,"p_ops":approval_ops})["state"]=="committed"
rpc("convay_approve_meeting",bt,{"p_record_id":approval_id},expected=(403,))
rpc("convay_reject_meeting",bt,{"p_record_id":approval_id,"p_rejection_reason":"Not authorized"},expected=(403,))
rpc("convay_request_meeting_revision",bt,{"p_record_id":approval_id,"p_revision_instructions":"Not authorized"},expected=(403,))
assert rpc("convay_approve_meeting",at,{"p_record_id":approval_id,"p_approval_remark":"Reviewed"})["approval_status"]=="Approved"
rpc("convay_approve_meeting",at,{"p_record_id":approval_id},expected=(400,409,500))
# A direct insert with a valid tenant membership is still denied.
forged="direct-"+rid()
call("/rest/v1/convay_entity_records",at,{"entity_key":"bms.meetings","record_id":forged,"tenant_id":ta,
    "payload":{"id":forged,"meeting_id":forged,"approval_status":"Draft"}},method="POST",expected=(403,))
bad_req=rid(); bad_id="bad-"+rid()
bad_ops=[{"entity_key":"bms.meetings","action":"create","payload":{"id":bad_id,"meeting_id":bad_id,
          "approval_status":"Draft","request_id":bad_req}},
         {"entity_key":"bms.participants","action":"create","payload":{"id":"bad-child-"+rid(),"meeting_id":meeting}}]
denied=rpc("convay_apply_scoped_meeting_submission",at,{"p_request_id":bad_req,"p_tenant_id":ta,"p_ops":bad_ops},expected=(400,))
assert denied["code"]=="22023"
assert call("/rest/v1/convay_entity_records?record_id=eq."+bad_id,at)==[]
# The existing legacy path must remain usable by a separately authorized actor.
legacy_req=rid(); legacy_id="legacy-"+rid()
legacy_ops=[{"entity_key":"bms.meetings","action":"create","payload":{"id":legacy_id,"meeting_id":legacy_id,
            "approval_status":"Draft","request_id":legacy_req}}]
assert rpc("convay_apply_meeting_submission",rt,{"p_request_id":legacy_req,"p_tenant_id":None,"p_ops":legacy_ops})["state"]=="committed"
assert sql("SELECT count(*) FROM convay_private.scoped_meeting_insert_authority",tuples=True)=="0"
assert sql("SELECT has_table_privilege('authenticated','convay_private.scoped_meeting_insert_authority','INSERT')",tuples=True)=="f"

# Full pre-meeting invitation and RSVP acceptance. All fixtures are local.
# The participant roster uses the current governance membership and meeting window contracts.
pt_secretary=principal("pt-secretary")
sql(f"""
INSERT INTO public.user_profiles(user_id,username,display_name,account_role,account_status,email)
VALUES ('{pt_secretary["id"]}','pt-secretary','Local Participant Secretary','user','active','{pt_secretary["email"]}');
INSERT INTO public.convay_user_roles(user_id,role_id,assigned_by)
VALUES ('{legacy["id"]}','{role}','{root["id"]}'),
       ('{pt_secretary["id"]}','{role}','{root["id"]}');
""")
pt_secretary_token=login(pt_secretary)
pt_tenant=ta
for member_id in (legacy["id"],pt_secretary["id"]):
    tenant_action("add_member",p_tenant_id=pt_tenant,p_member_user_id=member_id,p_member_role="member")
sql(f"""
UPDATE convay_private.tenants SET lifecycle_state='active' WHERE id='{pt_tenant}';
UPDATE convay_private.studio_runtime_contract SET phase1_enabled=true WHERE singleton;
INSERT INTO convay_private.studio_tenant_activation(tenant_id,enabled)
VALUES ('{pt_tenant}',true) ON CONFLICT (tenant_id) DO UPDATE SET enabled=true;
INSERT INTO public.convay_role_permissions(role_id,permission_id)
VALUES ('{role}','agd_view'),('{role}','gov_body_view'),('{role}','gov_body_manage')
ON CONFLICT DO NOTHING;
""")
body=rpc("convay_agenda_governance",at,{
    "p_tenant":pt_tenant,"p_action":"create_body","p_body":None,
    "p_name":"Local Participant Acceptance Board","p_type":"Board",
    "p_user":None,"p_role":"member"
})
pt_body=body["changed_body_id"]
assert pt_body and pt_body.startswith("GB-")
for member_id,body_role in ((a["id"],"chair"),(pt_secretary["id"],"secretary"),(legacy["id"],"member")):
    added=rpc("convay_agenda_governance",at,{
        "p_tenant":pt_tenant,"p_action":"add_member","p_body":pt_body,
        "p_name":None,"p_type":None,"p_user":member_id,"p_role":body_role
    })
    assert added["changed_body_id"]==pt_body

pt_meeting="local-pt-invitation-"+rid()
pt_link_ids={a["id"]:"local-pt-link-"+rid(),pt_secretary["id"]:"local-pt-link-"+rid(),legacy["id"]:"local-pt-link-"+rid()}
pt_participant_ids={uid:"local-pt-participant-"+rid() for uid in pt_link_ids}
pt_rsvp_ids={uid:"local-pt-rsvp-"+rid() for uid in pt_link_ids}
pt_request=rid()
pt_source=json.dumps([{"type":"quorum","source_id":pt_body,"source_label":"Local Participant Acceptance Board"}],separators=(",",":"))
pt_meeting_payload={
    "id":pt_meeting,"meeting_id":pt_meeting,"meeting_title":"Participant acceptance fixture",
    "committee":pt_body,"approval_status":"Pending Approval","meeting_date":"2026-12-28",
    "start_time":"10:00","end_time":"11:00","time_zone":"Asia/Dhaka",
    "organizer_user_id":legacy["id"],"secretary_user_id":pt_secretary["id"],
    "chairperson_user_id":a["id"],"request_id":pt_request
}
pt_ops=[{"entity_key":"bms.meetings","action":"create","payload":pt_meeting_payload}]
for uid,participant_type in ((a["id"],"Chairperson"),(pt_secretary["id"],"Meeting Secretary"),(legacy["id"],"Organizer")):
    link_id=pt_link_ids[uid]
    participant_id=pt_participant_ids[uid]
    rsvp_id=pt_rsvp_ids[uid]
    link_payload={
        "id":link_id,"meeting_id":pt_meeting,"user_id":uid,"participant_type":participant_type,
        "member_category":"quorum","attendance_requirement":"Mandatory","is_required":True,
        "quorum_eligible":True,"voting_eligible":False,"allow_proxy":False,
        "selection_source_type":"quorum","selection_source_id":pt_body,
        "selection_sources_json":pt_source
    }
    participant_payload={
        "id":participant_id,"participant_id":participant_id,"meeting_id":pt_meeting,"user_id":uid,
        "role":participant_type,"attendance_requirement":"Mandatory","quorum_eligible":"Yes",
        "voting_eligible":"No","rsvp_status":"Pending"
    }
    rsvp_payload={"id":rsvp_id,"rsvp_id":rsvp_id,"meeting_id":pt_meeting,
        "participant_id":participant_id,"response":"Pending"}
    pt_ops.extend([
        {"entity_key":"bms.meetingParticipantLinks","action":"create","payload":link_payload},
        {"entity_key":"bms.participants","action":"create","payload":participant_payload},
        {"entity_key":"bms.rsvp","action":"create","payload":rsvp_payload}
    ])
created=rpc("convay_apply_scoped_meeting_submission",at,{
    "p_request_id":pt_request,"p_tenant_id":pt_tenant,"p_ops":pt_ops
})
assert created["state"]=="committed" and created["batch_size"]==10
approved=rpc("convay_approve_meeting",at,{"p_record_id":pt_meeting,"p_approval_remark":"Local participant fixture"})
assert approved["approval_status"]=="Approved"
# A different active company with the same business permission cannot schedule this meeting.
rpc("convay_schedule_meeting",bt,{"p_record_id":pt_meeting},expected=(401,403))
scheduled=rpc("convay_schedule_meeting",at,{"p_record_id":pt_meeting},expected=(200,400))
assert scheduled.get("approval_status")=="Scheduled", "Scheduling fixture rejected: "+str(scheduled.get("message","no detail"))
sql("INSERT INTO convay_private.meeting_invitation_adapters(provider_key,enabled) VALUES ('local-fixture',true);")

def premeeting(token, action, request_id=None, payload=None, expected=(200,)):
    return rpc("convay_premeeting_manage",token,{
        "p_action":action,"p_tenant_id":pt_tenant,"p_record_id":pt_meeting,
        "p_request_id":request_id,"p_payload":payload or {}
    },expected=expected)

meeting_state=premeeting(at,"read_invitations",None,{})
assert meeting_state["meeting_revision"]>=3
pt_queue_payload={"meeting_revision":str(meeting_state["meeting_revision"]),"user_ids":[a["id"]]}
pt_queue_id=rid()
queued=premeeting(at,"queue",pt_queue_id,pt_queue_payload)
assert queued["provider_configured"] is True and len(queued["items"])==1
outbox_id=queued["items"][0]["id"]
assert queued["items"][0]["state"]=="queued"
queue_replay=premeeting(at,"queue",pt_queue_id,pt_queue_payload)
assert queue_replay["replayed"] is True and queue_replay["items"][0]["id"]==outbox_id
# A new request for the same meeting revision and recipient reuses the same invitation.
queue_again=premeeting(at,"queue",rid(),pt_queue_payload)
assert queue_again["items"][0]["id"]==outbox_id
assert sql(f"SELECT count(*) FROM convay_private.meeting_invitation_outbox WHERE id='{outbox_id}';",tuples=True)=="1"

claim=rpc("convay_premeeting_delivery_worker",service,{"p_action":"claim","p_provider":"local-fixture","p_payload":{}},service_call=True)
assert claim["state"]=="dispatching" and claim["id"]==outbox_id and claim.get("lease_id")
assert claim.get("provider_idempotency_key")==outbox_id+":1"
failed=rpc("convay_premeeting_delivery_worker",service,{
    "p_action":"settle","p_provider":"local-fixture",
    "p_payload":{"id":outbox_id,"lease_id":claim["lease_id"],"state":"failed","failure_code":"fixture_transient"}
},service_call=True)
assert failed["state"]=="failed"
retried=premeeting(at,"retry",rid(),{
    "meeting_revision":str(meeting_state["meeting_revision"]),"outbox_id":outbox_id,"revision":str(failed["revision"])
})
assert retried["state"]=="queued"
claim=rpc("convay_premeeting_delivery_worker",service,{"p_action":"claim","p_provider":"local-fixture","p_payload":{}},service_call=True)
assert claim["state"]=="dispatching" and claim["id"]==outbox_id and claim.get("lease_id")
assert claim.get("provider_idempotency_key")==outbox_id+":2"
sent=rpc("convay_premeeting_delivery_worker",service,{
    "p_action":"settle","p_provider":"local-fixture",
    "p_payload":{"id":outbox_id,"lease_id":claim["lease_id"],"state":"sent","provider_message_id":"local-fixture-message-"+rid()}
},service_call=True)
assert sent["state"]=="sent"
response=premeeting(at,"respond",rid(),{
    "meeting_revision":str(meeting_state["meeting_revision"]),"rsvp_revision":"1","response":"Accepted"
})
assert response["response"]=="Accepted"
readback=premeeting(at,"read_my_rsvp",None,{})
assert readback["response"]=="Accepted" and readback["rsvp_revision"]==2
invitations=premeeting(at,"read_invitations",None,{})
assert invitations["provider_configured"] is True and len(invitations["items"])==1
assert invitations["items"][0]["id"]==outbox_id and invitations["items"][0]["state"]=="sent"
# The other tenant cannot read invitations or schedule the scoped meeting.
premeeting(bt,"read_invitations",None,{},expected=(401,403))
forged=premeeting(at,"respond",rid(),{
    "meeting_revision":str(meeting_state["meeting_revision"]),"rsvp_revision":"2",
    "response":"Tentative","user_id":b["id"]
},expected=(400,403))
assert forged.get("code") in ("42501","PGRST301","PGRST302")
stale=premeeting(at,"respond",rid(),{
    "meeting_revision":str(meeting_state["meeting_revision"]),"rsvp_revision":"1","response":"Tentative"
},expected=(400,409,500))
assert stale.get("code")=="40001"
print("PREMEETING_LOCAL_AUTH_INVITATION_RETRY_RSVP_AND_DENIAL_PASS",flush=True)

print("TENANT_MEETING_SUBMISSION_REAL_AUTH_PASS: exact tenant, scoped children, replay, denial and legacy compatibility",flush=True)

# The workflow lane reuses this isolated real-Auth tenant and submission setup.
import os
if os.environ.get("CONVAY_SCOPED_WORKFLOW_AUTH_TEST") == "1":
    exec(compile((ROOT/"supabase/tests/scoped_meeting_workflows/auth_assertions.py").read_text(),
         "scoped_meeting_workflows/auth_assertions.py", "exec"), globals())
