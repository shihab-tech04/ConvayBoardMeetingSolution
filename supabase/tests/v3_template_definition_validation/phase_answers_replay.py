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
