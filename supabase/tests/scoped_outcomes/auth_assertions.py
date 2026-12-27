"""No hosted data is changed. Auth sessions and PostgREST are real in this fixture."""
reviewer=principal("outcome-reviewer")
permissions=("dec_view","dec_record","dec_approve","res_view","res_create","res_approve",
             "act_view","act_create","act_update","act_close")
values=",".join(f"('{role}','{p}')" for p in permissions)
sql(f"""
INSERT INTO public.user_profiles(user_id,username,display_name,account_role,account_status,email)
 VALUES ('{reviewer['id']}','outcome-reviewer','Outcome reviewer','user','active','{reviewer['email']}');
""")
sql(f"""
INSERT INTO public.convay_role_permissions(role_id,permission_id) VALUES {values} ON CONFLICT DO NOTHING;
INSERT INTO public.convay_user_roles(user_id,role_id,assigned_by) VALUES ('{reviewer['id']}','{role}','{root['id']}');
""")
tenant_action("add_member",p_tenant_id=ta,p_member_user_id=reviewer["id"],p_member_role="member")
ct=login(reviewer)
meeting_id="outcome-"+rid()
agenda_id="agenda-"+rid()
link_id="link-"+rid()
sql(f"""
BEGIN;
SET LOCAL session_replication_role=replica;
INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload,created_by) VALUES
 ('bms.meetings','{meeting_id}','{ta}',jsonb_build_object('id','{meeting_id}','meeting_id','{meeting_id}','approval_status','In Progress'),'{a['id']}'),
 ('bms.agenda','{agenda_id}','{ta}',jsonb_build_object('id','{agenda_id}','agenda_id','{agenda_id}'),'{a['id']}'),
 ('bms.meetingAgendaLinks','{link_id}','{ta}',jsonb_build_object('meeting_id','{meeting_id}','agenda_id','{agenda_id}'),'{a['id']}');
COMMIT;
""")
# Seed one synthetic closed, passed round to verify the resolution source join.
# If the production voting migration is present, use its real schema. The fixture
# bypasses only the policy foreign key in this isolated database; no public vote
# command or policy-issuance path is exercised here.
motion,round_id,foreign_round=rid(),rid(),rid()
production_voting=sql(
    "select to_regclass('convay_private.approved_vote_policy_versions') is not null "
    "and to_regclass('convay_private.vote_rounds') is not null;",
    tuples=True,
)=="t"
if production_voting:
    sql(f"""
BEGIN;
SET LOCAL session_replication_role=replica;
INSERT INTO convay_private.vote_motions(tenant_id,meeting_id,session_id,motion_id,agenda_id,title,wording,proposer,create_request)
 VALUES ('{ta}','{meeting_id}','fixture-session','{motion}','{agenda_id}','Motion','Fixture wording','{a['id']}','fixture_motion_001');
INSERT INTO convay_private.vote_rounds(tenant_id,motion_id,round_id,round_number,meeting_id,session_id,policy_id,policy_version,
 state,opened_by,open_request,closed_by,close_request,closed_at,electorate_count,for_count,outcome)
 VALUES ('{ta}','{motion}','{round_id}',1,'{meeting_id}','fixture-session','fixture-outcome',1,
 'Closed','{a['id']}','fixture_open_001','{reviewer['id']}','fixture_close_001',clock_timestamp(),1,1,'Passed');
COMMIT;
""")
else:
    sql((root_path/"supabase/tests/live_voting_transaction/candidate.sql").read_text())
    sql(f"""
BEGIN;
INSERT INTO convay_private.vote_policy_versions VALUES
 ('{ta}','fixture-outcome',1,'Open',1,2,'decisive','gt',1,false,false,true,false,true,'SYNTHETIC-ONLY');
INSERT INTO convay_private.vote_motions(tenant_id,meeting_id,session_id,motion_id,agenda_id,title,wording,proposer,create_request)
 VALUES ('{ta}','{meeting_id}','fixture-session','{motion}','{agenda_id}','Motion','Fixture wording','{a['id']}','fixture_motion_001');
INSERT INTO convay_private.vote_rounds(tenant_id,motion_id,round_id,round_number,meeting_id,session_id,policy_id,policy_version,
 state,opened_by,open_request,closed_by,close_request,closed_at,electorate_count,for_count,outcome)
 VALUES ('{ta}','{motion}','{round_id}',1,'{meeting_id}','fixture-session','fixture-outcome',1,
 'Closed','{a['id']}','fixture_open_001','{reviewer['id']}','fixture_close_001',clock_timestamp(),1,1,'Passed');
COMMIT;
""")
def outcome(kind,action,record=None,version=0,payload=None,token=at,tenant=ta,request=None,expected=(200,)):
    return rpc("convay_outcome_command",token,{"p_tenant":tenant,"p_meeting":meeting_id,"p_kind":kind,
      "p_action":action,"p_record":record,"p_expected_revision":version,"p_request":request or rid(),
      "p_payload":payload if payload is not None else {}},expected)
def register(kind,record=None,token=at,tenant=ta,expected=(200,)):
    return rpc("convay_outcome_register",token,{"p_tenant":tenant,"p_kind":kind,"p_record":record},expected)
decision={"title":"Decision","type":"Operational","agenda_id":agenda_id,"owner_id":a["id"],
          "reviewer_id":reviewer["id"],"effective_date":"2030-01-02","deadline":"2030-02-01"}
request=rid()
d=outcome("decision","create",payload=decision,request=request)
did=d["recordId"];version=d["revision"]
assert outcome("decision","create",payload=decision,request=request)["replayed"] is True
assert outcome("decision","create",payload={**decision,"title":"Changed"},request=request,expected=(409,))["code"]=="23505"
assert outcome("decision","approve",did,version,token=at,expected=(403,))["code"]=="42501"
assert register("decision",did,token=bt,tenant=ta,expected=(403,))["code"]=="42501"
d=outcome("decision","edit",did,version,{"title":"Revised"});version=d["revision"]
assert outcome("decision","edit",did,version-1,{"title":"Stale"},expected=(400,409,500))["code"]=="40001"
d=outcome("decision","approve",did,version,token=ct);assert d["status"]=="Approved"
assert outcome("resolution","create",payload={"title":"Invalid","type":"Ordinary","text":"Invalid",
       "round_id":rid(),"effective_date":"2030-01-02"},expected=(403,))["code"]=="42501"
res=outcome("resolution","create",payload={"title":"Resolution","type":"Ordinary","text":"Fixture resolution",
    "round_id":round_id,"decision_id":did,"effective_date":"2030-01-02"})
res=outcome("resolution","adopt",res["recordId"],res["revision"],token=ct)
assert res["status"]=="Adopted" and register("resolution",res["recordId"])["rows"][0]["source_vote"]==round_id
act=outcome("action","create",payload={"title":"Follow up","decision_id":did,"resolution_id":res["recordId"],
    "owner_id":a["id"],"priority":"Critical","due_date":"2030-03-01"})
aid=act["recordId"];version=act["revision"]
assert outcome("action","progress",aid,version,{"percent":20,"note":"Unauthorized"},token=ct,expected=(403,))["code"]=="42501"
act=outcome("action","progress",aid,version,{"percent":20,"note":"Started"});version=act["revision"]
act=outcome("action","request_extension",aid,version,{"due_date":"2030-04-01","reason":"More time"});version=act["revision"]
assert register("action",aid)["rows"][0]["due_date"]=="2030-03-01"
assert outcome("action","review_extension",aid,version,{"accept":True,"reason":"Self"},expected=(403,))["code"]=="42501"
act=outcome("action","progress",aid,version,{"percent":100,"note":"Complete"});version=act["revision"]
act=outcome("action","review_extension",aid,version,{"accept":True,"reason":"Approved"},token=ct);version=act["revision"]
act=outcome("action","review_completion",aid,version,{"accept":True,"reason":"Evidence checked"},token=ct);version=act["revision"]
assert outcome("action","close",aid,version,expected=(403,))["code"]=="42501"
act=outcome("action","close",aid,version,token=ct);assert act["status"]=="Completed"
result=register("action",aid)
assert result["rows"][0]["due_date"]=="2030-04-01" and result["rows"][0]["completion_date"]
assert len(result["history"])==7 and len(result["updates"])==4
call("/rest/v1/convay_entity_records?entity_key=eq.bms.actionitems&record_id=eq."+aid,at,
     {"payload":{"action_title":"Forged"}},method="PATCH",expected=(403,))
assert register("action",aid,token=bt,tenant=ta,expected=(403,))["code"]=="42501"
print("SCOPED_OUTCOME_REAL_AUTH_PASS: decision review, passed-vote resolution, linked actions, progress, extension, closure, history and tenant denial",flush=True)
