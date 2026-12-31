# Full pre-meeting invitation and RSVP acceptance. All fixtures are local.
# The participant roster uses the current governance membership and meeting window contracts.
pt_secretary=principal("pt-secretary")
pt_alternate=principal("pt-alternate")
sql(f"""
INSERT INTO public.user_profiles(user_id,username,display_name,account_role,account_status,email)
VALUES ('{pt_secretary["id"]}','pt-secretary','Local Participant Secretary','user','active','{pt_secretary["email"]}'),
       ('{pt_alternate["id"]}','pt-alternate','Local Participant Alternate','user','active','{pt_alternate["email"]}');
INSERT INTO public.convay_user_roles(user_id,role_id,assigned_by)
VALUES ('{legacy["id"]}','{role}','{root["id"]}'),
       ('{pt_secretary["id"]}','{role}','{root["id"]}'),
       ('{pt_alternate["id"]}','{role}','{root["id"]}');
""")
pt_secretary_token=login(pt_secretary)
pt_tenant=ta
for member_id in (legacy["id"],pt_secretary["id"],pt_alternate["id"]):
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
for member_id,body_role in ((a["id"],"chair"),(pt_secretary["id"],"secretary"),(legacy["id"],"member"),(pt_alternate["id"],"member")):
    added=rpc("convay_agenda_governance",at,{
        "p_tenant":pt_tenant,"p_action":"add_member","p_body":pt_body,
        "p_name":None,"p_type":None,"p_user":member_id,"p_role":body_role
    })
    assert added["changed_body_id"]==pt_body

# Governance memberships are effective from the disposable database's current
# date. A frozen calendar date makes the real Auth lane fail on later reruns.
pt_meeting_day=sql("SELECT (current_date + 1)::text;",tuples=True)
pt_meeting="local-pt-invitation-"+rid()
pt_link_ids={a["id"]:"local-pt-link-"+rid(),pt_secretary["id"]:"local-pt-link-"+rid(),legacy["id"]:"local-pt-link-"+rid()}
pt_participant_ids={uid:"local-pt-participant-"+rid() for uid in pt_link_ids}
pt_rsvp_ids={uid:"local-pt-rsvp-"+rid() for uid in pt_link_ids}
pt_request=rid()
pt_source=json.dumps([{"type":"quorum","source_id":pt_body,"source_label":"Local Participant Acceptance Board"}],separators=(",",":"))
pt_meeting_payload={
    "id":pt_meeting,"meeting_id":pt_meeting,"meeting_title":"Participant acceptance fixture",
    "committee":pt_body,"approval_status":"Pending Approval","meeting_date":pt_meeting_day,
    "allow_proxy_attendance":True,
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
        "quorum_eligible":True,"voting_eligible":uid==legacy["id"],"allow_proxy":uid==legacy["id"],
        "selection_source_type":"quorum","selection_source_id":pt_body,
        "selection_sources_json":pt_source
    }
    participant_payload={
        "id":participant_id,"participant_id":participant_id,"meeting_id":pt_meeting,"user_id":uid,
        "role":participant_type,"attendance_requirement":"Mandatory","quorum_eligible":"Yes",
        "voting_eligible":"Yes" if uid==legacy["id"] else "No","rsvp_status":"Pending"
    }
    rsvp_payload={"id":rsvp_id,"rsvp_id":rsvp_id,"meeting_id":pt_meeting,
        "participant_id":participant_id,"response":"Pending"}
    pt_ops.extend([
        {"entity_key":"bms.meetingParticipantLinks","action":"create","payload":link_payload},
        {"entity_key":"bms.participants","action":"create","payload":participant_payload},
        {"entity_key":"bms.rsvp","action":"create","payload":rsvp_payload}
    ])
# C15 regression: the recorded Individual selection is not itself a grant.
# Exercise the real Auth schedule RPC with the same three-representation roster
# used by the approved-set schedule path. Preserve the original quorum-source
# fixture below for all existing invitation, alternate and RSVP assertions.
pt_outsider=principal("pt-individual-without-board-membership")
sql(f"""
INSERT INTO public.user_profiles(user_id,username,display_name,account_role,account_status,email)
VALUES ('{pt_outsider["id"]}','pt-individual-outsider','Local Participant Outsider','user','active','{pt_outsider["email"]}');
-- Company membership requires an active application role. This actor has the
-- same business role but deliberately no governance-board membership.
INSERT INTO public.convay_user_roles(user_id,role_id,assigned_by)
VALUES ('{pt_outsider["id"]}','{role}','{root["id"]}');
""")
tenant_action("add_member",p_tenant_id=pt_tenant,p_member_user_id=pt_outsider["id"],p_member_role="member")

def individual_governance_draft(chair_id):
    draft_id="local-c15-individual-"+rid()
    request_id=rid()
    replacements={pt_meeting:draft_id,pt_request:request_id}
    for old_id in [*pt_link_ids.values(),*pt_participant_ids.values(),*pt_rsvp_ids.values()]:
        replacements[old_id]="local-c15-child-"+rid()
    encoded=json.dumps(pt_ops)
    for old_id,new_id in replacements.items():
        encoded=encoded.replace(old_id,new_id)
    batch=json.loads(encoded)
    batch[0]["payload"]["governance_body_id"]=pt_body
    batch[0]["payload"]["chairperson_user_id"]=chair_id
    original_chair_link=None
    for operation in batch[1:]:
        payload=operation["payload"]
        if payload.get("user_id")!=a["id"]:
            continue
        payload["user_id"]=chair_id
        if operation["entity_key"]=="bms.meetingParticipantLinks":
            original_chair_link=payload["id"]
            payload["selection_source_type"]="individual"
            payload["selection_source_id"]=chair_id
            payload["selection_sources_json"]=json.dumps([{
                "type":"individual","source_id":chair_id,"source_label":"Individual"
            }],separators=(",",":"))
    assert original_chair_link
    receipt=rpc("convay_apply_scoped_meeting_submission",at,{
        "p_request_id":request_id,"p_tenant_id":pt_tenant,"p_ops":batch
    })
    assert receipt["state"]=="committed" and receipt["batch_size"]==10
    assert rpc("convay_approve_meeting",at,{"p_record_id":draft_id,"p_approval_remark":"C15 fixture"})["approval_status"]=="Approved"
    return draft_id,original_chair_link

eligible_id,eligible_link=individual_governance_draft(a["id"])
eligible_scheduled=rpc("convay_schedule_meeting",at,{"p_record_id":eligible_id},expected=(200,400,403))
assert eligible_scheduled.get("approval_status")=="Scheduled", "C15 eligible roster scheduling: "+str(eligible_scheduled.get("message","no detail"))
eligible_stored=call("/rest/v1/convay_entity_records?entity_key=eq.bms.meetingParticipantLinks&record_id=eq."+eligible_link,at)[0]["payload"]
assert eligible_stored["selection_source_type"]=="individual"
assert json.loads(eligible_stored["selection_sources_json"])==[{
    "type":"individual","source_id":a["id"],"source_label":"Individual"
}]
denied_id,denied_link=individual_governance_draft(pt_outsider["id"])
missing_membership=rpc("convay_schedule_meeting",at,{"p_record_id":denied_id},expected=(403,))
assert missing_membership["code"]=="42501"
assert "Effective governance membership unavailable" in missing_membership["message"]
assert call("/rest/v1/convay_entity_records?entity_key=eq.bms.meetings&record_id=eq."+denied_id,at)[0]["payload"]["approval_status"]=="Approved"
rpc("convay_schedule_meeting",bt,{"p_record_id":denied_id},expected=(401,403))
print("C15_INDIVIDUAL_GOVERNANCE_REAL_AUTH_PASS: verified member scheduled; outsider denied; provenance preserved",flush=True)

created=rpc("convay_apply_scoped_meeting_submission",at,{
    "p_request_id":pt_request,"p_tenant_id":pt_tenant,"p_ops":pt_ops
})
assert created["state"]=="committed" and created["batch_size"]==10
approved=rpc("convay_approve_meeting",at,{"p_record_id":pt_meeting,"p_approval_remark":"Local participant fixture"})
assert approved["approval_status"]=="Approved"

# PT-14: both the meeting policy and participant allow_proxy opt-in are
# required. Verify the policy denial while the approved meeting is still pre-schedule.
alt_request=rid()
alt_id="ALT-"+rid()
alt_link_id="MPL-"+rid()
alt_args={"p_tenant_id":pt_tenant,"p_meeting_id":pt_meeting,
    "p_original_participant_id":pt_participant_ids[legacy['id']],
    "p_alternate_record_id":alt_id,"p_alternate_link_id":alt_link_id,
    "p_request_id":alt_request,"p_alternate_identity":pt_alternate["email"]}
sql(f"BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.convay_entity_records SET payload=payload || jsonb_build_object('allow_proxy_attendance',false) WHERE entity_key='bms.meetings' AND record_id='{pt_meeting}'; COMMIT;")
policy_denial=rpc("convay_assign_meeting_alternate",at,alt_args,expected=(400,))
assert policy_denial["code"]=="23514"
sql(f"BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.convay_entity_records SET payload=payload || jsonb_build_object('allow_proxy_attendance',true) WHERE entity_key='bms.meetings' AND record_id='{pt_meeting}'; COMMIT;")

# A different active company with the same business permission cannot schedule this meeting.
rpc("convay_schedule_meeting",bt,{"p_record_id":pt_meeting},expected=(401,403))
scheduled=rpc("convay_schedule_meeting",at,{"p_record_id":pt_meeting},expected=(200,400))
assert scheduled.get("approval_status")=="Scheduled", "Scheduling fixture rejected: "+str(scheduled.get("message","no detail"))
# Ambiguous legacy roster identity must not leave a second eligible link behind.
original_link_payload=next(op["payload"] for op in pt_ops
    if op["entity_key"]=="bms.meetingParticipantLinks" and op["payload"]["user_id"]==legacy["id"])
def insert_duplicate_pt_roster_link(record_id, payload):
    encoded=json.dumps({**payload,"id":record_id},separators=(",",":")).replace("'","''")
    sql(f"""BEGIN;
SET LOCAL session_replication_role=replica;
INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,created_by,payload)
VALUES ('bms.meetingParticipantLinks','{record_id}','{pt_tenant}','{root["id"]}','{encoded}'::jsonb);
COMMIT;""")
def remove_duplicate_pt_roster_link(record_id):
    sql(f"""BEGIN;
SET LOCAL session_replication_role=replica;
DELETE FROM public.convay_entity_records
WHERE entity_key='bms.meetingParticipantLinks' AND record_id='{record_id}';
COMMIT;""")
duplicate_link_id="local-pt-duplicate-link-"+rid()
insert_duplicate_pt_roster_link(duplicate_link_id,original_link_payload)
duplicate_assignment={**alt_args,"p_alternate_record_id":"ALT-"+rid(),
    "p_alternate_link_id":"MPL-"+rid(),"p_request_id":rid()}
duplicate_link_denial=rpc("convay_assign_meeting_alternate",at,duplicate_assignment,expected=(400,))
assert duplicate_link_denial["code"]=="23514"
remove_duplicate_pt_roster_link(duplicate_link_id)
assigned=rpc("convay_assign_meeting_alternate",at,alt_args,expected=(200,400,403))
assert "code" not in assigned, "PT-14 assignment rejected: "+str(assigned)
assert assigned["state"]=="assigned" and assigned["replayed"] is False
replayed=rpc("convay_assign_meeting_alternate",at,alt_args)
assert replayed["state"]=="active" and replayed["replayed"] is True
orig_link=json.loads(sql(f"SELECT payload::text FROM public.convay_entity_records WHERE entity_key='bms.meetingParticipantLinks' AND record_id='{pt_link_ids[legacy['id']]}';",tuples=True))
alt_link=json.loads(sql(f"SELECT payload::text FROM public.convay_entity_records WHERE entity_key='bms.meetingParticipantLinks' AND record_id='{alt_link_id}';",tuples=True))
alt_participant=json.loads(sql(f"SELECT payload::text FROM public.convay_entity_records WHERE entity_key='bms.participants' AND record_id='{alt_id}';",tuples=True))
orig_participant=json.loads(sql(f"SELECT payload::text FROM public.convay_entity_records WHERE entity_key='bms.participants' AND record_id='{pt_participant_ids[legacy['id']]}';",tuples=True))
orig_rsvp=json.loads(sql(f"SELECT payload::text FROM public.convay_entity_records WHERE entity_key='bms.rsvp' AND record_id='{pt_rsvp_ids[legacy['id']]}' AND tenant_id='{pt_tenant}';",tuples=True))
alt_rsvp=json.loads(sql(f"SELECT payload::text FROM public.convay_entity_records WHERE entity_key='bms.rsvp' AND payload->>'participant_id'='{alt_id}';",tuples=True))
roster_after_assign=sql(f"SELECT convay_private.premeeting_roster(m)::text FROM public.convay_entity_records m WHERE m.entity_key='bms.meetings' AND m.record_id='{pt_meeting}';",tuples=True)
assert pt_alternate["id"] in roster_after_assign, "Canonical roster rejected alternate assignment adapters"
mismatched_actor_replay=rpc("convay_assign_meeting_alternate",lt,alt_args,expected=(401,403))
assert mismatched_actor_replay["code"]=="42501"
assert orig_link["proxy_status"]=="active" and orig_link["voting_eligible"] is False and orig_link["quorum_eligible"] is False
assert alt_link["proxy_status"]=="active" and alt_link["voting_eligible"] is True and alt_link["quorum_eligible"] is True
assert orig_participant["quorum_eligible"]=="No" and orig_participant["voting_eligible"]=="No"
assert alt_participant["user_id"]==pt_alternate["id"] and alt_participant["proxy_for_participant_id"]==pt_participant_ids[legacy['id']]
assert alt_participant["role"]=="Member" and alt_participant["designation"]=="Alternate" and alt_link["participant_type"]=="Member"
assert alt_link["selection_source_type"]==orig_link["selection_source_type"] and alt_link["selection_source_id"]==orig_link["selection_source_id"]
assert alt_participant["quorum_eligible"]=="Yes" and alt_participant["voting_eligible"]=="Yes"
assert alt_rsvp["rsvp_id"]==alt_rsvp["id"] and alt_rsvp["participant_id"]==alt_id and alt_rsvp["response"]=="Pending"
assert orig_rsvp["response"]==orig_participant["rsvp_status"]=="Pending" and orig_rsvp["proxy_nominee"]=="Local Participant Alternate"
assert orig_rsvp["proxy_assignment_request_id"]==alt_request
assert alt_participant["alternate_effective_meeting_id"]==pt_meeting and alt_participant["alternate_effective_meeting_date"]==pt_meeting_day
sql("INSERT INTO convay_private.meeting_invitation_adapters(provider_key,enabled) VALUES ('local-fixture',true);")

# A member without allow_proxy cannot create a second representation.
denied_args={**alt_args,"p_original_participant_id":pt_participant_ids[a["id"]],
    "p_alternate_record_id":"ALT-"+rid(),"p_alternate_link_id":"MPL-"+rid(),"p_request_id":rid()}
rpc("convay_assign_meeting_alternate",at,denied_args,expected=(400,403))
# A different company cannot assign or revoke on this company roster.
foreign_args={**alt_args,"p_alternate_record_id":"ALT-"+rid(),
    "p_alternate_link_id":"MPL-"+rid(),"p_request_id":rid()}
rpc("convay_assign_meeting_alternate",bt,foreign_args,expected=(400,403))
revoke_request=rid()
revoke_args={"p_tenant_id":pt_tenant,"p_meeting_id":pt_meeting,
    "p_original_participant_id":pt_participant_ids[legacy['id']],"p_request_id":revoke_request}
# Revocation also refuses an ambiguous legacy link before restoring eligibility.
duplicate_link_id="local-pt-duplicate-link-"+rid()
insert_duplicate_pt_roster_link(duplicate_link_id,orig_link)
duplicate_revoke={**revoke_args,"p_request_id":rid()}
duplicate_revoke_denial=rpc("convay_revoke_meeting_alternate",at,duplicate_revoke,expected=(400,))
assert duplicate_revoke_denial["code"]=="23514"
remove_duplicate_pt_roster_link(duplicate_link_id)
revoked=rpc("convay_revoke_meeting_alternate",at,revoke_args)
assert revoked["state"]=="revoked" and revoked["replayed"] is False
revoke_replay=rpc("convay_revoke_meeting_alternate",at,revoke_args)
assert revoke_replay["state"]=="revoked" and revoke_replay["replayed"] is True
orig_after=json.loads(sql(f"SELECT payload::text FROM public.convay_entity_records WHERE entity_key='bms.meetingParticipantLinks' AND record_id='{pt_link_ids[legacy['id']]}';",tuples=True))
alt_link_after=json.loads(sql(f"SELECT payload::text FROM public.convay_entity_records WHERE entity_key='bms.meetingParticipantLinks' AND record_id='{alt_link_id}';",tuples=True))
alt_after=json.loads(sql(f"SELECT payload::text FROM public.convay_entity_records WHERE entity_key='bms.participants' AND record_id='{alt_id}';",tuples=True))
orig_participant_after=json.loads(sql(f"SELECT payload::text FROM public.convay_entity_records WHERE entity_key='bms.participants' AND record_id='{pt_participant_ids[legacy['id']]}';",tuples=True))
orig_rsvp_after=json.loads(sql(f"SELECT payload::text FROM public.convay_entity_records WHERE entity_key='bms.rsvp' AND record_id='{pt_rsvp_ids[legacy['id']]}' AND tenant_id='{pt_tenant}';",tuples=True))
roster_after_revoke=sql(f"SELECT convay_private.premeeting_roster(m)::text FROM public.convay_entity_records m WHERE m.entity_key='bms.meetings' AND m.record_id='{pt_meeting}';",tuples=True)
assert pt_alternate["id"] in roster_after_revoke, "Canonical roster rejected revoked alternate history"
assert orig_after["proxy_status"]=="revoked" and orig_after["voting_eligible"] is True and orig_after["quorum_eligible"] is True
assert alt_link_after["proxy_status"]=="revoked" and alt_link_after["voting_eligible"] is False and alt_link_after["quorum_eligible"] is False
assert orig_participant_after["quorum_eligible"]=="Yes" and orig_participant_after["voting_eligible"]=="Yes"
assert orig_rsvp_after["response"]=="Pending" and "proxy_nominee" not in orig_rsvp_after
assert "proxy_assignment_request_id" not in orig_rsvp_after
assert alt_after["quorum_eligible"]=="No" and alt_after["voting_eligible"]=="No"
assert alt_after["alternate_status"]=="revoked"
pt_alternate_token=login(pt_alternate)
vote_id="LOCAL-REVOKED-PROXY-"+rid()
rpc("convay_apply_entity_batch",pt_alternate_token,{"p_ops":[{
    "entity_key":"bms.votes","action":"create","record_id":vote_id,
    "payload":{"id":vote_id,"meeting_id":pt_meeting,"ballot_session_id":"LOCAL-SESSION-"+rid(),
        "voter_id":pt_alternate["id"],"voter_name":"Local Participant Alternate","choice":"Yes"}
}]},expected=(400,403))
assert sql(f"SELECT count(*) FROM public.convay_entity_records WHERE entity_key='bms.votes' AND record_id='{vote_id}';",tuples=True)=="0"
print("PT14_AUTH_ALTERNATE_ASSIGN_REPLAY_REVOKE_AND_BALLOT_DENIAL_PASS",flush=True)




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
matching_invitation=[item for item in invitations["items"] if item["id"]==outbox_id]
assert invitations["provider_configured"] is True and len(matching_invitation)==1
assert matching_invitation[0]["state"]=="sent"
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

proxy_invitation_state=rpc("convay_premeeting_manage",at,{
    "p_action":"read_invitations","p_tenant_id":pt_tenant,"p_record_id":pt_meeting,
    "p_request_id":None,"p_payload":{}
})
proxy_invites=rpc("convay_premeeting_manage",at,{
    "p_action":"queue","p_tenant_id":pt_tenant,"p_record_id":pt_meeting,
    "p_request_id":rid(),"p_payload":{
        "meeting_revision":str(proxy_invitation_state["meeting_revision"]),
        "user_ids":[legacy["id"],pt_alternate["id"]]
    }
})
assert {item["user_id"] for item in proxy_invites["items"]}=={legacy["id"],pt_alternate["id"]}
assert all(item["state"]=="queued" for item in proxy_invites["items"])
original_invitation_link=sql(f"SELECT link_id FROM convay_private.meeting_invitation_outbox WHERE meeting_record_id='{pt_meeting}' AND user_id='{legacy['id']}' AND message_kind='invitation' LIMIT 1;",tuples=True)
assert original_invitation_link==pt_link_ids[legacy['id']], "Original invitation lineage changed after alternate revoke"
