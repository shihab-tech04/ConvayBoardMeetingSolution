"""Real Auth acceptance for explicit voting policy issuance, on disposable data."""
body="policy-body-"+rid(); foreign="policy-body-"+rid()
sql(f"""
BEGIN;
SET LOCAL session_replication_role=replica;
INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload,created_by)
 VALUES ('bms.govbodies','{body}','{ta}',jsonb_build_object('id','{body}','status','Active'),'{root['id']}'),
        ('bms.govbodies','{foreign}','{tb}',jsonb_build_object('id','{foreign}','status','Active'),'{root['id']}');
COMMIT;
""")
params={"method":"Open","numerator":1,"denominator":2,"basis":"decisive","comparison":"gt","min_cast":1,
 "reopen_allowed":True,"seconder_required":False,"recheck_at_close":True,"visible_live_tally":False,
 "visible_named_ballots":True,"applicable_to":"Fixture body","eligible_voters":"Present eligible members"}
proposal={"p_tenant":ta,"p_policy":"fixture-policy","p_expected_revision":0,"p_request":rid(),"p_parameters":params}
assert rpc("convay_prepare_voting_policy",rt,proposal)["status"]=="Draft"
args={"p_tenant":ta,"p_policy":"fixture-policy","p_proposal_revision":1,"p_expected_version":0,
      "p_request":rid(),"p_body_record":body,"p_eligibility_rule":"present_eligible_nonrecused"}
assert rpc("convay_issue_voting_policy",at,args,expected=(403,))["code"]=="42501"
assert rpc("convay_issue_voting_policy",rt,{**args,"p_body_record":foreign},expected=(403,))["code"]=="42501"
issued=rpc("convay_issue_voting_policy",rt,args)
assert issued["version"]==1 and issued["status"]=="Approved"
assert rpc("convay_issue_voting_policy",rt,args)["replayed"] is True
assert rpc("convay_issue_voting_policy",rt,{**args,"p_expected_version":1},expected=(409,))["code"]=="23505"
read=rpc("convay_read_approved_voting_policy",rt,{"p_tenant":ta,"p_policy":"fixture-policy","p_version":1})
assert read["parameters"]==params and read["approvedBy"]==root["id"] and read["bodyRecordId"]==body
assert rpc("convay_read_approved_voting_policy",at,{"p_tenant":ta,"p_policy":"fixture-policy"},expected=(403,))["code"]=="42501"
assert sql("select has_table_privilege('authenticated','convay_private.approved_vote_policy_versions','SELECT,INSERT,UPDATE,DELETE');",tuples=True)=="f"
# A still-valid JWT with a revoked server-side session cannot read or issue.
import base64
other_session=login(root)
claims=json.loads(base64.urlsafe_b64decode(other_session.split('.')[1]+'==='))
session_id=str(uuid.UUID(claims["session_id"]))
sql(f"delete from auth.sessions where id='{session_id}' and user_id='{root['id']}';")
assert rpc("convay_read_approved_voting_policy",other_session,{"p_tenant":ta,"p_policy":"fixture-policy"},expected=(403,))["code"]=="42501"
print("APPROVED_VOTING_POLICY_REAL_AUTH_PASS: explicit approval, scope, retry, readback and session revocation",flush=True)
