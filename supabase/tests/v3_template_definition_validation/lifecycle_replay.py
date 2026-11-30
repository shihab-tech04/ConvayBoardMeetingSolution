# Continue the disposable Auth/REST harness; no hosted mutations.
sql((ROOT/"supabase/sql/convay_lifecycle_transactions.sql").read_text())
sql("NOTIFY pgrst,'reload schema';")
for attempt in range(30):
    if "/rpc/convay_commit_lifecycle_action" in call("/rest/v1/",rt).get("paths",{}): break
    if attempt==29: raise AssertionError("Lifecycle RPC schema cache not ready")
    time.sleep(1)
def lifecycle(action,record,req,rev,payload,token=rt,tenant=None,expected=(200,)):
    return rpc("convay_commit_lifecycle_action",token,{"p_action":action,"p_tenant_id":tenant,"p_record_id":record,
      "p_request_id":req,"p_expected_revision":rev,"p_payload":payload},expected)
def record_revision(record):
    return int(sql("select revision from public.convay_entity_records where record_id='"+record+"';",tuples=True))
action_id="sql09-action-"+rid()
fixture_insert([("bms.actionitems",action_id,{"id":action_id,"action_id":action_id,"meeting_id":mid,
 "action_status":"Open","implementation_status":"Open","completion_status":"Open","progress":"0%"})],"NULL")
mr=record_revision(mid)
intent={"action_record_id":action_id,"action_revision":1,"status":"In Progress","progress_pct":50,"note":"Verified progress"}
req=rid()
with ThreadPoolExecutor(max_workers=2) as pool:
    rs=list(pool.map(lambda _: lifecycle("progress",mid,req,mr,intent),range(2)))
assert sorted(x["replayed"] for x in rs)==[False,True]
assert rs[0]["progress_id"]==rs[1]["progress_id"] and rs[0]["action_revision"]==2
assert lifecycle("progress",mid,req,mr,{**intent,"progress_pct":60},expected=(400,))["code"]=="22023"
assert lifecycle("progress",mid,rid(),mr,intent,expected=(400,409,500))["code"]=="40001"
assert lifecycle("progress",mid,rid(),mr,intent,token=lt,expected=(401,403))["code"]=="42501"
assert lifecycle("progress",mid,rid(),mr,intent,tenant=file_tenant,expected=(401,403))["code"]=="42501"
assert sql("select count(*) from public.convay_entity_records where entity_key='bms.progressupdates' and payload->>'action_id'='"+action_id+"';",tuples=True)=="1"
collision=rid()
cid="PRG-"+root["id"]+"-"+collision
fixture_insert([("bms.progressupdates",cid,{"id":cid,"update_id":cid})],"NULL")
assert lifecycle("progress",mid,collision,mr,{**intent,"action_revision":2},expected=(409,))["code"]=="23505"
assert record_revision(action_id)==2
assert sql("select count(*) from convay_private.lifecycle_commands where request_id='"+collision+"';",tuples=True)=="0"
print("SQL09_PROGRESS_ATOMIC_REPLAY_CONFLICT_ROLLBACK_PASS",flush=True)

physical="sql09-physical-"+rid()
session=physical+"-session"
attendance=physical+"-attendance"
fixture_insert([
 ("bms.meetings",physical,{"id":physical,"meeting_id":physical,"meeting_title":"Physical closure fixture",
  "approval_status":"In Progress","mode":"Physical","organizer_user_id":root["id"]}),
 ("bms.liveSessions",session,{"id":session,"meeting_id":physical,"session_status":"active"}),
 ("bms.attendance",attendance,{"id":attendance,"meeting_id":physical,"check_out_time":"","signed":"No"})],"NULL")
req=rid()
end_intent={"seal_attendance":True,"note":"Meeting closed"}
closed=lifecycle("adjourn",physical,req,1,end_intent)
assert closed["attendance_sealed"]==1 and closed["sessions_ended"]==1 and closed["approval_status"]=="Awaiting Minutes"
assert lifecycle("adjourn",physical,req,1,end_intent)["replayed"] is True
assert sql("select payload->>'session_status' from public.convay_entity_records where record_id='"+session+"';",tuples=True)=="ended"
assert sql("select payload->>'signed' from public.convay_entity_records where record_id='"+attendance+"';",tuples=True)=="Yes"
assert lifecycle("adjourn",physical,rid(),1,end_intent,expected=(400,409,500))["code"]=="40001"
print("SQL09_PHYSICAL_ADJOURNMENT_SESSION_ATTENDANCE_REPLAY_PASS",flush=True)

# Reuse signed minutes from the prior genuine review sequence; derive the
# publication roster from canonical rows, not a client-supplied count.
link=mid+"-LNK001"; person=mid+"-P001"; rsvp=mid+"-RSV001"
fixture_insert([
 ("bms.meetingParticipantLinks",link,{"id":link,"meeting_id":mid,"user_id":root["id"],"participant_type":"Organizer",
  "member_category":"quorum","selection_source_type":"individual","selection_source_id":root["id"],
  "selection_sources_json":source_json,"is_required":True,"attendance_requirement":"Mandatory","quorum_eligible":True,"voting_eligible":True}),
 ("bms.participants",person,{"id":person,"participant_id":person,"meeting_id":mid,"user_id":root["id"],"role":"Organizer",
  "attendance_requirement":"Mandatory","quorum_eligible":"Yes","voting_eligible":"Yes","rsvp_status":"Accepted"}),
 ("bms.rsvp",rsvp,{"id":rsvp,"rsvp_id":rsvp,"meeting_id":mid,"participant_id":person,"response":"Accepted","response_date":future_day})],"NULL")
mr=record_revision(mid); nr=record_revision(mn)
pub={"minutes_record_id":mn,"minutes_revision":nr,"audience":"All Meeting Participants","note":"Distribution fixture"}
req=rid()
published=lifecycle("publish_minutes",mid,req,mr,pub)
assert published["delivery_status"]=="Queued" and published["recipient_count"]==1
assert lifecycle("publish_minutes",mid,req,mr,pub)["replayed"] is True
assert sql("select payload->>'delivery_status' from public.convay_entity_records where record_id='"+published["delivery_id"]+"';",tuples=True)=="Queued"
mr=record_revision(mid); nr=record_revision(mn)
assert lifecycle("archive",mid,rid(),mr,{"minutes_revisions":{mn:nr+1},"note":""},expected=(400,409,500))["code"]=="40001"
req=rid()
archive_intent={"minutes_revisions":{mn:nr},"note":"Preserve retention"}
archived=lifecycle("archive",mid,req,mr,archive_intent)
assert archived["approval_status"]=="Archived" and archived["retention_years"]==7
assert archived["archived_minutes"]==[{"minutes_id":mn,"revision":nr+1}]
assert lifecycle("archive",mid,req,mr,archive_intent)["replayed"] is True
assert sql("select count(*) from convay_private.entity_changes where entity_key='bms.meetings' and record_id='"+mid+"' and new_payload->>'approval_status'='Archived' and actor_id='"+root["id"]+"';",tuples=True)=="1"
print("SQL09_MINUTES_QUEUE_ARCHIVE_AUDIT_REPLAY_PASS",flush=True)
