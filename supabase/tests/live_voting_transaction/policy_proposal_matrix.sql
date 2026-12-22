-- Synthetic policy values only. Nothing in this transaction is approved.
begin;
update public.user_profiles set account_role='super_admin' where user_id='11111111-1111-4111-8111-111111111111';
set local role authenticated;
do $test$
declare a uuid:='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';b uuid:='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
 h uuid:='11111111-1111-4111-8111-111111111111';v uuid:='22222222-2222-4222-8222-222222222222';
 p jsonb:='{"method":"Secret Ballot","numerator":1,"denominator":2,"basis":"cast","comparison":"gt","min_cast":1,"reopen_allowed":false,"seconder_required":true,"recheck_at_close":true,"visible_live_tally":false,"visible_named_ballots":false,"applicable_to":"Fixture board","eligible_voters":"Fixture eligible members"}';
 x jsonb;n integer:=0;
begin
 perform set_config('request.jwt.claim.sub',v::text,true);
 begin perform public.convay_prepare_voting_policy(a,'POLICY-1',0,'proposal_request_00001',p);raise exception 'Non-root policy proposal accepted';exception when insufficient_privilege then n:=n+1;end;
 perform set_config('request.jwt.claim.sub',h::text,true);
 begin perform public.convay_prepare_voting_policy(a,'POLICY-1',0,'proposal_request_00001',p||'{"method":"Unsupported"}'::jsonb);raise exception 'Untested method accepted';exception when invalid_parameter_value then n:=n+1;end;
 begin perform public.convay_prepare_voting_policy(a,'POLICY-1',0,'proposal_request_00001',p||'{"visible_live_tally":true}'::jsonb);raise exception 'Secret live tally accepted';exception when invalid_parameter_value then n:=n+1;end;
 begin perform public.convay_prepare_voting_policy(a,'POLICY-1',0,'proposal_request_00001',p||'{"approval_ref":"forged"}'::jsonb);raise exception 'Caller injected approval';exception when invalid_parameter_value then n:=n+1;end;
 begin perform public.convay_prepare_voting_policy(a,'POLICY-1',0,'proposal_request_00001',p- 'eligible_voters');raise exception 'Missing eligibility accepted';exception when invalid_parameter_value then n:=n+1;end;
 x:=public.convay_prepare_voting_policy(a,'POLICY-1',0,'proposal_request_00001',p);
 if x->>'status'<>'Draft' or x->>'revision'<>'1' or x->>'replayed'<>'false' then raise exception 'Proposal not saved as draft';end if;n:=n+1;
 x:=public.convay_prepare_voting_policy(a,'POLICY-1',0,'proposal_request_00001',p);
 if x->>'revision'<>'1' or x->>'replayed'<>'true' then raise exception 'Proposal retry duplicated';end if;n:=n+1;
 begin perform public.convay_prepare_voting_policy(a,'POLICY-1',0,'proposal_request_00001',p||'{"min_cast":2}'::jsonb);raise exception 'Changed retry accepted';exception when unique_violation then n:=n+1;end;
 begin perform public.convay_prepare_voting_policy(a,'POLICY-1',0,'proposal_request_00002',p);raise exception 'Stale revision accepted';exception when serialization_failure then n:=n+1;end;
 x:=public.convay_prepare_voting_policy(a,'POLICY-1',1,'proposal_request_00002',p||'{"min_cast":2}'::jsonb);
 if x->>'revision'<>'2' or x->>'status'<>'Draft' then raise exception 'Next proposal revision missing';end if;n:=n+1;
 raise notice '% policy proposal checks PASS',n;
end $test$;
reset role;
do $$begin
 if has_table_privilege('authenticated','convay_private.vote_policy_proposals','select') or has_function_privilege('anon','public.convay_prepare_voting_policy(uuid,text,integer,text,jsonb)','execute') then raise exception 'Policy proposal authority exposed';end if;
 if exists(select 1 from convay_private.vote_policy_versions where policy_id='POLICY-1') then raise exception 'Unsigned proposal became an approved policy';end if;
 if (select count(*) from convay_private.vote_policy_proposals where policy_id='POLICY-1')<>2 then raise exception 'Proposal history missing';end if;
 begin update convay_private.vote_policy_proposals set parameters='{}'::jsonb where policy_id='POLICY-1';raise exception 'Proposal mutation accepted';exception when insufficient_privilege then null;end;
end$$;
rollback;
