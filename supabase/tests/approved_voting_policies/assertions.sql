-- Exercise real policy functions against disposable identities and source drafts.
DO $test$
DECLARE t uuid:='00000000-0000-0000-0000-000000000101';
 root_id uuid:='00000000-0000-0000-0000-000000000006';
 sid uuid:='00000000-0000-0000-0000-000000000301'; req uuid:=gen_random_uuid(); cfg jsonb; r jsonb;
BEGIN
 cfg:='{"method":"Open","numerator":1,"denominator":2,"basis":"decisive","comparison":"gt","min_cast":1,
 "reopen_allowed":true,"seconder_required":false,"recheck_at_close":true,"visible_live_tally":false,
 "visible_named_ballots":true,"applicable_to":"Board A","eligible_voters":"Present eligible members"}';
 PERFORM set_config('request.jwt.claim.sub',root_id::text,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('session_id',sid)::text,true);
 IF has_function_privilege('anon','public.convay_issue_voting_policy(uuid,text,integer,integer,uuid,text,text)','execute')
  OR has_table_privilege('authenticated','convay_private.approved_vote_policy_versions','select')
 THEN RAISE EXCEPTION 'Policy storage exposed'; END IF;
 PERFORM public.convay_prepare_voting_policy(t,'policy-a',0,'proposal_request_0001',cfg);
 BEGIN PERFORM public.convay_issue_voting_policy(t,'policy-a',1,0,req,'body-b','present_eligible_nonrecused');
  RAISE EXCEPTION 'Foreign body accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.convay_issue_voting_policy(t,'policy-a',1,0,req,'body-a','all_members');
  RAISE EXCEPTION 'Unapproved eligibility accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 r:=public.convay_issue_voting_policy(t,'policy-a',1,0,req,'body-a','present_eligible_nonrecused');
 IF r->>'status'<>'Approved' OR (r->>'version')::integer<>1 THEN RAISE EXCEPTION 'Issue failed'; END IF;
 IF (public.convay_issue_voting_policy(t,'policy-a',1,0,req,'body-a','present_eligible_nonrecused')->>'replayed')::boolean IS NOT TRUE
 THEN RAISE EXCEPTION 'Replay failed'; END IF;
 BEGIN PERFORM public.convay_issue_voting_policy(t,'policy-a',1,1,req,'body-a','present_eligible_nonrecused');
  RAISE EXCEPTION 'Conflicting request accepted'; EXCEPTION WHEN unique_violation THEN NULL; END;
 r:=public.convay_read_approved_voting_policy(t,'policy-a',1);
 IF r->'parameters'<>cfg OR r->>'bodyRecordId'<>'body-a' OR r->>'approvedBy'<>root_id::text THEN RAISE EXCEPTION 'Readback mismatch'; END IF;
 PERFORM public.convay_prepare_voting_policy(t,'policy-a',1,'proposal_request_0002',cfg||'{"numerator":2}');
 BEGIN PERFORM public.convay_issue_voting_policy(t,'policy-a',1,1,gen_random_uuid(),'body-a','present_eligible_nonrecused');
  RAISE EXCEPTION 'Stale proposal accepted'; EXCEPTION WHEN serialization_failure THEN NULL; END;
 r:=public.convay_issue_voting_policy(t,'policy-a',2,1,gen_random_uuid(),'body-a','present_eligible_nonrecused');
 IF (r->>'version')::integer<>2 OR public.convay_read_approved_voting_policy(t,'policy-a',1)->'parameters'<>cfg
 THEN RAISE EXCEPTION 'Version history changed'; END IF;
 BEGIN UPDATE convay_private.approved_vote_policy_versions SET numerator=1 WHERE tenant_id=t;
  RAISE EXCEPTION 'Issued policy changed'; EXCEPTION WHEN check_violation THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
 BEGIN PERFORM public.convay_read_approved_voting_policy(t,'policy-a',1);
  RAISE EXCEPTION 'Non-owner access allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub',root_id::text,true);
 DELETE FROM auth.sessions WHERE id=sid;
 BEGIN PERFORM public.convay_read_approved_voting_policy(t,'policy-a',1);
  RAISE EXCEPTION 'Revoked session accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $test$;
