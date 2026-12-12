# Continue the disposable Auth/REST harness; no hosted mutations.
if not hosted_template["verify_lifecycle"](migrations,sql):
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
hosted_template["assert_pending_live_scope_refuses_active"](migrations,sql,ROOT)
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

# Exercise trusted live attendance through actual service-role REST in the
# disposable instance only. This verifies SQL closure, not actual LiveKit.
for mode in ("Virtual","Hybrid"):
    online="sql09-online-"+rid()
    ol=online+"-link"; op=online+"-person"; ors=online+"-rsvp"; osess=online+"-session"
    fixture_insert([
     ("bms.meetings",online,{"id":online,"meeting_id":online,"meeting_title":"Online closure fixture","approval_status":"In Progress","mode":mode,
       "organizer_user_id":root["id"],"chairperson_user_id":root["id"],"secretary_user_id":root["id"]}),
     ("bms.liveSessions",osess,{"id":osess,"meeting_id":online,"session_status":"active"}),
     ("bms.meetingParticipantLinks",ol,{"id":ol,"meeting_id":online,"user_id":root["id"],"participant_type":"Organizer",
      "member_category":"quorum","selection_source_type":"individual","selection_source_id":root["id"],"selection_sources_json":source_json,
      "is_required":True,"attendance_requirement":"Mandatory","quorum_eligible":True,"voting_eligible":True}),
     ("bms.participants",op,{"id":op,"participant_id":op,"meeting_id":online,"user_id":root["id"],"role":"Organizer",
      "attendance_requirement":"Mandatory","quorum_eligible":"Yes","voting_eligible":"Yes","rsvp_status":"Accepted"}),
     ("bms.rsvp",ors,{"id":ors,"rsvp_id":ors,"meeting_id":online,"participant_id":op,"response":"Accepted","response_date":future_day})],"NULL")
    online_intent={"seal_attendance":True,"note":"Verified online closure"}
    assert lifecycle("adjourn",online,rid(),1,online_intent,expected=(401,403))["code"]=="42501"
    sql("update convay_private.live_attendance_release_gate set enabled=true where singleton=true;")
    try:
        worker_params={"p_actor_id":root["id"],"p_meeting_id":online,"p_participant_id":root["id"],
            "p_next_status":"Present","p_expected_revision":0,"p_request_id":rid(),"p_provider_confirmed":True,"p_attendance_mode":"Online"}
        evidence=call("/rest/v1/rpc/convay_commit_live_attendance",service,worker_params,expected=(200,),service_call=True)
        assert evidence["status"]=="Present"
        assert lifecycle("adjourn",online,rid(),1,online_intent,token=lt,expected=(401,403))["code"]=="42501"
        assert lifecycle("adjourn",online,rid(),1,{"seal_attendance":False,"note":""},expected=(400,))["code"]=="23514"
        req=rid()
        close=lifecycle("adjourn",online,req,1,online_intent)
        assert close["attendance_sealed"]==1 and close["sessions_ended"]==1
        assert lifecycle("adjourn",online,req,1,online_intent)["replayed"] is True
        assert sql("select payload->>'attendance_status' from public.convay_entity_records where record_id='"+evidence["attendanceId"]+"';",tuples=True)=="Left"
        assert sql("select met::text from convay_private.live_quorum_snapshots where meeting_id='"+online+"';",tuples=True)=="false"
        rejected=call("/rest/v1/rpc/convay_commit_live_attendance",service,{**worker_params,"p_request_id":rid(),"p_expected_revision":2},expected=(400,),service_call=True)
        assert rejected["code"]=="23514"
    finally:
        sql("update convay_private.live_attendance_release_gate set enabled=false where singleton=true;")
    print("SQL09_"+mode.upper()+"_TRUSTED_ATTENDANCE_SQL_CLOSURE_PASS",flush=True)

# Existing tenant scope and effective governance membership; fixture minutes
# are not evidence of signing. Publication is the actual authenticated operation.
am="sql09-audience-"+rid(); an=am+"-minutes"
audience_rows=[]
for entity,record,payload in tenant_payloads:
    if entity in ("bms.meetings","bms.meetingParticipantLinks","bms.participants","bms.rsvp"):
        fresh=record.replace(tenant_meeting,am)
        value=json.loads(json.dumps(payload).replace(tenant_meeting,am))
        if entity=="bms.meetings": value["approval_status"]="Completed"
        audience_rows.append((entity,fresh,value))
audience_rows.append(("bms.minutes",an,{"id":an,"minutes_id":an,"meeting_id":am,"meeting_title":"Audience fixture",
 "meeting_date":future_day,"approval_status":"Signed","version":"1.0","signed_by":root["id"],"signed_at":future_day+"T00:00:00Z"}))
fixture_insert(audience_rows,"'"+file_tenant+"'")
for audience in ("Board & Committee Members Only","Governance Leadership Only"):
    aud_intent={"minutes_record_id":an,"minutes_revision":1,"audience":audience,"note":"Scoped audience"}
    req=rid()
    accepted=lifecycle("publish_minutes",am,req,1,aud_intent,tenant=file_tenant)
    assert accepted["delivery_status"]=="Queued" and accepted["recipient_count"]==1
    assert lifecycle("publish_minutes",am,req,1,aud_intent,tenant=file_tenant)["replayed"] is True
    read=rpc("convay_read_minutes_distribution",rt,{"p_tenant_id":file_tenant,"p_record_id":am,"p_delivery_id":accepted["delivery_id"]})
    assert len(read["items"])==1 and read["items"][0]["user_id"]==root["id"] and read["items"][0]["state"]=="queued"
    assert rpc("convay_read_minutes_distribution",lt,{"p_tenant_id":file_tenant,"p_record_id":am,"p_delivery_id":accepted["delivery_id"]},(401,403))["code"]=="42501"
    assert sql("select count(*) from public.convay_entity_records where record_id='"+accepted["delivery_id"]+"';",tuples=True)=="0"
    assert lifecycle("publish_minutes",am,rid(),1,aud_intent,token=lt,tenant=file_tenant,expected=(401,403))["code"]=="42501"
print("SQL09_TENANT_SPECIALIZED_AUDIENCE_QUEUE_REPLAY_SCOPE_PASS",flush=True)

# Real service-only SQL adapter contract; external delivery is a fixture.
def minutes_worker(action,payload,expected=(200,),token=service,service_call=True):
    return call("/rest/v1/rpc/convay_minutes_delivery_worker",token,{"p_action":action,"p_provider":"isolated-minutes","p_payload":payload},expected=expected,service_call=service_call)
assert minutes_worker("claim",{},(401,403))["code"]=="42501"
assert minutes_worker("claim",{},(401,403,404),token=rt,service_call=False)["code"] in ("42501","PGRST202")
sql("insert into convay_private.minutes_distribution_adapters(provider_key,enabled) values ('isolated-minutes',true);")
try:
    for _ in range(5):
        claimed=minutes_worker("claim",{})
        if claimed["state"]=="dispatching": break
    assert claimed["state"]=="dispatching"
    assert claimed["tenant_id"]==file_tenant and claimed["minutes_record_id"]==an
    settle={"id":claimed["id"],"lease_id":claimed["lease_id"],"state":"sent","provider_message_id":"isolated-message-"+rid()}
    assert minutes_worker("settle",{**settle,"lease_id":rid()},(401,403))["code"]=="42501"
    assert minutes_worker("settle",settle)["state"]=="sent"
    assert minutes_worker("settle",settle)["replayed"] is True
    callback={"id":claimed["id"],"state":"delivered","provider_message_id":settle["provider_message_id"],"provider_event_id":"isolated-event-"+rid()}
    assert minutes_worker("callback",{**callback,"provider_message_id":"wrong"},(400,))["code"]=="23514"
    assert minutes_worker("callback",callback)["state"]=="delivered"
    assert minutes_worker("callback",callback)["replayed"] is True
finally:
    sql("delete from convay_private.minutes_distribution_adapters where provider_key='isolated-minutes';")
print("SQL09_MINUTES_PROVIDER_SERVICE_CONTRACT_FIXTURE_PASS",flush=True)

if hosted_lifecycle_present:
    print("HOSTED_ADDITIVE_ORIGINAL_LEGACY_LIFECYCLE_AND_WORKER_PASS",flush=True)
    hosted_template["apply_pending_live_scope_fixture"](migrations,sql,ROOT,pending_live_scope_upgraded)
# Trusted worker cannot cross the existing company/legacy boundary, even when
# the local gate is enabled. Company insertion/activation remains prohibited.
scope_mid="sql09-tenant-online-"+rid()
scope_rows=[]
for entity,record,payload in tenant_payloads:
    if entity in ("bms.meetings","bms.meetingParticipantLinks","bms.participants","bms.rsvp"):
        record_new=record.replace(tenant_meeting,scope_mid)
        value=json.loads(json.dumps(payload).replace(tenant_meeting,scope_mid))
        if entity=="bms.meetings":
            value.update({"approval_status":"In Progress","mode":"Virtual"})
            value.pop("meeting_mode",None)
        scope_rows.append((entity,record_new,value))
scope_rows.append(("bms.liveSessions",scope_mid+"-session",{"id":scope_mid+"-session","meeting_id":scope_mid,"session_status":"active"}))
fixture_insert(scope_rows,"'"+file_tenant+"'")
scope_req=rid()
scope_worker={"p_actor_id":root["id"],"p_meeting_id":scope_mid,"p_participant_id":root["id"],
 "p_next_status":"Present","p_expected_revision":0,"p_request_id":scope_req,"p_provider_confirmed":True,"p_attendance_mode":"Online"}
sql("update convay_private.live_attendance_release_gate set enabled=true where singleton=true;")
try:
    assert call("/rest/v1/rpc/convay_commit_live_attendance",service,scope_worker,expected=(401,403),service_call=True)["code"]=="42501"
    assert call("/rest/v1/rpc/convay_read_live_attendance",service,{k:scope_worker[k] for k in ("p_actor_id","p_meeting_id","p_participant_id")},expected=(401,403),service_call=True)["code"]=="42501"
    assert sql("select count(*) from convay_private.live_attendance_commands where request_id='"+scope_req+"';",tuples=True)=="0"
    assert sql("select count(*) from public.convay_entity_records where entity_key='bms.attendance' and payload->>'meeting_id'='"+scope_mid+"';",tuples=True)=="0"
    # A legacy row with a colliding business ID must not allow a tenant root
    # or tenant participant/session into a privileged read/write.
    fixture_insert([("bms.meetings",scope_mid+"-legacy",{"id":scope_mid+"-legacy","meeting_id":scope_mid,
      "approval_status":"In Progress","mode":"Virtual","organizer_user_id":root["id"]})],"NULL")
    assert call("/rest/v1/rpc/convay_commit_live_attendance",service,{**scope_worker,"p_request_id":rid()},expected=(401,403),service_call=True)["code"]=="42501"
    assert call("/rest/v1/rpc/convay_read_live_attendance",service,{k:scope_worker[k] for k in ("p_actor_id","p_meeting_id","p_participant_id")},expected=(401,403),service_call=True)["code"]=="42501"
    assert sql("select count(*) from convay_private.live_quorum_snapshots where meeting_id='"+scope_mid+"';",tuples=True)=="0"
finally:
    sql("update convay_private.live_attendance_release_gate set enabled=false where singleton=true;")
print("SQL09_LEGACY_LIVE_WORKER_TENANT_AND_COLLISION_DENIAL_PASS",flush=True)
