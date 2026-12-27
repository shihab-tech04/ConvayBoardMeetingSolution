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
