"""Additive disposable authenticated SQL phase-answer lane; no hosted access."""
from pathlib import Path
import runpy
import json
import time
from concurrent.futures import ThreadPoolExecutor

# Reuse the exact accepted SQL01–10 and native recovery setup, without editing it.
ctx = runpy.run_path(str(Path(__file__).with_name("auth_replay.py")), run_name="__main__")
sql, rpc, call, rid = (ctx[k] for k in ("sql", "rpc", "call", "rid"))
ROOT, rt, lt, root, file_tenant, other_tenant = (ctx[k] for k in ("ROOT","rt","lt","root","file_tenant","other_tenant"))
fixture_insert, file_manage, lifecycle = (ctx[k] for k in ("fixture_insert","file_manage","lifecycle"))
if not ctx["hosted_template"]["verify_phase"](ctx["migrations"],sql):
    sql((ROOT/"supabase/sql/convay_custom_lifecycle_answers_candidate.sql").read_text())
sql("NOTIFY pgrst,'reload schema';")
for attempt in range(30):
    if "/rpc/convay_meeting_phase_answers" in call("/rest/v1/",rt).get("paths",{}):
        break
    if attempt==29: raise AssertionError("Phase answer RPC schema cache not ready")
    time.sleep(1)

def field(fid, key, label, kind="text", required=False, condition=None):
    out={"id":fid,"key":key,"label":label,"uiType":kind,"sqlType":kind,
         "required":required,"width":"full","optionsSource":"static"}
    if condition: out["condition"]=condition
    return out

def step(sid,phase,fields):
    return {"id":sid,"catalogId":"MT-41","phase":phase,"title":"Custom "+phase,"shortTitle":"Custom",
       "description":"","iconKey":"layers","handler":"custom_sections_step","stepKind":"input",
       "componentId":"standard_sections","capabilityStatus":"supported","allowedRoles":["Organizer","Administrator"],
       "sections":[{"id":sid+"_section","title":"Custom answers","fields":fields}]}

live=step("custom_live","during_meeting",[
 field("live_note_id","live_note","Live note",required=True),
 field("live_count_id","live_count","Live count","number",True),
 field("live_flag_id","live_flag","Live flag","checkbox",True),
 field("live_detail_id","live_detail","Live detail",condition={"fieldKey":"live_flag","operator":"equals","value":True})])
post=step("custom_post","post_meeting",[field("post_note_id","post_note","Post note",required=True)])
layout={"version":3,"steps":[live,post]}
definition={"steps":[{"id":s["id"],"title":s["title"],"fields":[
 {"id":f["id"],"label":f["label"],"type":f["sqlType"],"required":f["required"]}
 for section in s["sections"] for f in section["fields"]]} for s in layout["steps"]],
 "approvals":{"v3_layout":layout}}
template=file_manage("create",{"tenant_id":file_tenant,"template_key":"custom-phase-"+rid()[:8],
 "title":"Custom phase acceptance","definition":definition})
tid=template["template_id"]
key=rpc("convay_meeting_template_manage",rt,{"p_action":"read","p_payload":{"template_id":tid,"revision":1}})["template"]["template_key"]
file_manage("publish",{"template_id":tid,"expected_revision":1})
mid="phase-answers-"+rid()
session=mid+"-session"
attendance=mid+"-attendance"
baseline={"live_note":"Initial planning note","live_count":1,"live_flag":False,"post_note":"Initial post plan"}
fixture_insert([
 ("bms.meetings",mid,{"id":mid,"meeting_id":mid,"meeting_title":"Phase answer meeting","approval_status":"In Progress",
  "mode":"Physical","organizer_user_id":root["id"],"template_id":tid,"template_key":key,"template_title":"Custom phase acceptance",
  "template_revision":1,"template_snapshot_json":json.dumps({"steps":layout["steps"]}),"custom_fields_json":json.dumps(baseline)}),
 ("bms.liveSessions",session,{"id":session,"meeting_id":mid,"session_status":"active"}),
 ("bms.attendance",attendance,{"id":attendance,"meeting_id":mid,"check_out_time":"","signed":"No"})],"'"+file_tenant+"'")

def phase(action,step_id="custom_live",answers=None,meeting_rev=None,phase_rev=None,request=None,
          token=rt,tenant=file_tenant,revision=1,expected=(200,)):
    return rpc("convay_meeting_phase_answers",token,{"p_action":action,"p_tenant_id":tenant,"p_record_id":mid,
      "p_template_id":tid,"p_template_revision":revision,"p_step_id":step_id,"p_request_id":request,
      "p_expected_meeting_revision":meeting_rev,"p_expected_phase_revision":phase_rev,"p_answers":answers},expected)

before=phase("read")
assert before["answers"]=={k:baseline[k] for k in ("live_note","live_count","live_flag")}
assert before["phase_revision"]==0 and before["step_revision"]==0 and before["can_write"] is True
assert phase("read","custom_post")["can_write"] is False
assert phase("read",token=lt,expected=(401,403))["code"]=="42501"
assert phase("read",tenant=other_tenant,expected=(401,403))["code"]=="42501"
assert phase("read",revision=2,expected=(400,409,500))["code"]=="40001"
answers={"live_note":"Actual meeting note","live_count":0,"live_flag":False}
def write(values,req=None,expected=(200,),step_id="custom_live",phase_rev=0,meeting_rev=1):
    return phase("commit",step_id,values,meeting_rev,phase_rev,req or rid(),expected=expected)
assert write({**answers,"post_note":"cross phase"},expected=(400,))["code"]=="22023"
assert write({**answers,"live_detail":"hidden"},expected=(400,))["code"]=="23514"
assert write({**answers,"live_count":"0"},expected=(400,))["code"]=="22023"
assert write({"live_count":0,"live_flag":False},expected=(400,))["code"]=="23514"
assert write({"post_note":"premature"},step_id="custom_post",expected=(401,403))["code"]=="42501"
assert phase("read")==before
request=rid()
with ThreadPoolExecutor(max_workers=2) as pool:
    receipts=list(pool.map(lambda _:write(answers,request),range(2)))
assert sorted(r["replayed"] for r in receipts)==[False,True]
assert all(r["answers"]==answers and r["phase_revision"]==1 for r in receipts)
assert write({**answers,"live_note":"different"},request,expected=(400,))["code"]=="22023"
assert write(answers,expected=(400,409,500))["code"]=="40001"
read=phase("read")
assert read["answers"]==answers and read["phase_revision"]==1 and read["meeting_revision"]==1
assert sql("select count(*) from convay_private.meeting_phase_answer_receipts where meeting_record_id='"+mid+"';",tuples=True)=="1"
assert json.loads(sql("select payload->>'custom_fields_json' from public.convay_entity_records where record_id='"+mid+"';",tuples=True))==baseline
print("PHASE_ANSWERS_LIVE_TYPED_READBACK_REPLAY_AUTH_SCOPE_PASS",flush=True)

# Native closure, not a fabricated phase transition. No writes to unrelated
# planning metadata; the prior phase answer remains independently durable.
closed=lifecycle("adjourn",mid,rid(),1,{"seal_attendance":True,"note":"End physical phase test"},tenant=file_tenant)
assert closed["approval_status"]=="Awaiting Minutes"
after=phase("read","custom_post")
assert after["can_write"] is True and after["phase_revision"]==1
assert phase("read")["can_write"] is False
assert write(answers,phase_rev=1,meeting_rev=after["meeting_revision"],expected=(401,403))["code"]=="42501"
post_values={"post_note":"Actual post-meeting note"}
post_receipt=write(post_values,step_id="custom_post",phase_rev=1,meeting_rev=after["meeting_revision"])
assert post_receipt["phase_revision"]==2
assert phase("read","custom_post")["answers"]==post_values
assert phase("read")["answers"]==answers
assert json.loads(sql("select payload->>'custom_fields_json' from public.convay_entity_records where record_id='"+mid+"';",tuples=True))==baseline
assert sql("select count(*) from convay_private.meeting_phase_answer_receipts where meeting_record_id='"+mid+"';",tuples=True)=="2"
assert sql("select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='convay_private' and c.relname in ('meeting_phase_answers','meeting_phase_answer_receipts') and c.relrowsecurity;",tuples=True)=="2"
assert sql("select has_table_privilege('authenticated','convay_private.meeting_phase_answers','insert') or has_table_privilege('authenticated','convay_private.meeting_phase_answers','select');",tuples=True)=="f"
print("PHASE_ANSWERS_NATIVE_CLOSURE_POST_READBACK_PRESERVED_PLANNING_PASS",flush=True)

# Exercise the actual production TypeScript service (not just equivalent Python
# REST payloads). Independently verify the database after client return.
import os
import subprocess
client_request=rid()
client_env={**os.environ,"CONVAY_DISPOSABLE_SUPABASE_URL":"http://127.0.0.1:54321",
 "CONVAY_DISPOSABLE_SUPABASE_ANON_KEY":ctx["anon"],"CONVAY_SQL10_EMAIL":root["email"],
 "CONVAY_SQL10_PASSWORD":root["password"],
 "CONVAY_PHASE_FIXTURE":json.dumps({"recordId":mid,"templateId":tid,"tenantId":file_tenant,
 "actorId":root["id"],"requestId":client_request})}
client=subprocess.run(["pnpm","exec","tsx","supabase/tests/v3_template_definition_validation/phase_answer_client_lane.ts"],cwd=ROOT,env=client_env,check=False)
assert client.returncode==0, "Actual phase-answer frontend client failed"
assert phase("read","custom_post")["answers"]=={"post_note":"Real client saved post-meeting answer"}
assert phase("read","custom_post")["phase_revision"]==3
assert phase("read")["answers"]==answers
assert sql("select count(*) from convay_private.meeting_phase_answer_receipts where meeting_record_id='"+mid+"';",tuples=True)=="3"
assert sql("select count(*) from convay_private.meeting_phase_answer_receipts where request_id='"+client_request+"';",tuples=True)=="1"
assert json.loads(sql("select payload->>'custom_fields_json' from public.convay_entity_records where record_id='"+mid+"';",tuples=True))==baseline
print("PHASE_ANSWERS_REAL_CLIENT_INDEPENDENT_PERSISTED_RECEIPT_PASS",flush=True)

# Genuine same-tenant non-leadership denial, with a real previously created actor.
assert phase("read",token=ctx["roster_token"],expected=(401,403))["code"]=="42501"
assert phase("commit","custom_post",{"post_note":"unauthorized"},after["meeting_revision"],3,rid(),
 token=ctx["roster_token"],expected=(401,403))["code"]=="42501"
print("PHASE_ANSWERS_SAME_TENANT_NON_LEADER_DENIED_PASS",flush=True)

# New isolated meeting for real browser saves before and after native closure.
# Fixture insertion is only the starting record; UI writes use actual Auth/REST.
from urllib.request import urlopen
browser_mid="phase-browser-"+rid()
browser_meeting={"id":browser_mid,"meeting_id":browser_mid,"meeting_title":"Browser phase acceptance",
 "approval_status":"In Progress","mode":"Physical","organizer_user_id":root["id"],
 "template_id":tid,"template_key":key,"template_title":"Custom phase acceptance",
 "template_revision":1,"template_snapshot_json":json.dumps({"steps":layout["steps"]}),
 "custom_fields_json":json.dumps(baseline)}
fixture_insert([
 ("bms.meetings",browser_mid,browser_meeting),
 ("bms.liveSessions",browser_mid+"-session",{"id":browser_mid+"-session","meeting_id":browser_mid,"session_status":"active"}),
 ("bms.attendance",browser_mid+"-attendance",{"id":browser_mid+"-attendance","meeting_id":browser_mid,"check_out_time":"","signed":"No"})],"'"+file_tenant+"'")
browser_env={**os.environ,"VITE_SUPABASE_URL":"http://127.0.0.1:54321","VITE_SUPABASE_PUBLISHABLE_KEY":ctx["anon"]}
vite=subprocess.Popen(["pnpm","exec","vite","--config","vite.figma.config.ts","--host","127.0.0.1","--port","4178","--strictPort"],
 cwd=ROOT,env=browser_env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True)
def browser_run(which):
    env={**browser_env,"CONVAY_PHASE_BROWSER_FIXTURE":json.dumps({"email":root["email"],"password":root["password"],
      "actorId":root["id"],"meeting":browser_meeting,"phase":which})}
    result=subprocess.run(["node","supabase/tests/v3_template_definition_validation/phase_answer_browser_lane.cjs"],cwd=ROOT,env=env,timeout=150,check=False)
    assert result.returncode==0, "Actual phase editor browser lane failed"
def browser_read(step_id):
    return rpc("convay_meeting_phase_answers",rt,{"p_action":"read","p_tenant_id":file_tenant,
      "p_record_id":browser_mid,"p_template_id":tid,"p_template_revision":1,"p_step_id":step_id,
      "p_request_id":None,"p_expected_meeting_revision":None,"p_expected_phase_revision":None,"p_answers":None})
try:
    for attempt in range(45):
        assert vite.poll() is None, "Disposable Vite process stopped"
        try:
            with urlopen("http://127.0.0.1:4178/supabase/tests/v3_template_definition_validation/phase_answer_browser.html",timeout=2) as response:
                assert response.status==200
            break
        except OSError:
            if attempt==44: raise AssertionError("Disposable browser server unavailable")
            time.sleep(1)
    browser_run("during_meeting")
    live_read=browser_read("custom_live")
    assert live_read["answers"]=={"live_note":"Browser verified live note","live_count":0,"live_flag":False}
    assert live_read["step_revision"]==1 and live_read["phase_revision"]==1
    closure=lifecycle("adjourn",browser_mid,rid(),live_read["meeting_revision"],{"seal_attendance":True,"note":"Browser phase native closure"},tenant=file_tenant)
    assert closure["approval_status"]=="Awaiting Minutes"
    browser_run("post_meeting")
    assert browser_read("custom_post")["answers"]=={"post_note":"Browser verified post note"}
    assert browser_read("custom_live")["answers"]==live_read["answers"]
    assert sql("select count(*) from convay_private.meeting_phase_answer_receipts where meeting_record_id='"+browser_mid+"';",tuples=True)=="2"
    assert json.loads(sql("select payload->>'custom_fields_json' from public.convay_entity_records where record_id='"+browser_mid+"';",tuples=True))==baseline
    print("PHASE_ANSWERS_ACTUAL_BROWSER_NATIVE_CLOSURE_AND_DB_RECEIPTS_PASS",flush=True)
finally:
    import signal
    try: os.killpg(vite.pid,signal.SIGTERM)
    except ProcessLookupError: pass
    try: vite.wait(timeout=10)
    except subprocess.TimeoutExpired:
        os.killpg(vite.pid,signal.SIGKILL)
        vite.wait()
