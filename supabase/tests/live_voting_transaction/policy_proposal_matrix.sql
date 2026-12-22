-- Synthetic policy values only. Nothing in this transaction is approved.
begin;
grant usage on schema convay_private to authenticated;
create table auth.sessions(id uuid primary key,user_id uuid not null,not_after timestamptz);
insert into auth.sessions values
 ('44444444-4444-4444-8444-444444444444','11111111-1111-4111-8111-111111111111',null),
 ('55555555-5555-4555-8555-555555555555','22222222-2222-4222-8222-222222222222',null),
 ('66666666-6666-4666-8666-666666666666','11111111-1111-4111-8111-111111111111',clock_timestamp()-interval '1 minute');
update public.user_profiles set account_role='super_admin' where user_id='11111111-1111-4111-8111-111111111111';
set local role authenticated;
do $test$
declare a uuid:='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';b uuid:='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
 h uuid:='11111111-1111-4111-8111-111111111111';v uuid:='22222222-2222-4222-8222-222222222222';
 p jsonb:='{"method":"Secret Ballot","numerator":1,"denominator":2,"basis":"cast","comparison":"gt","min_cast":1,"reopen_allowed":false,"seconder_required":true,"recheck_at_close":true,"visible_live_tally":false,"visible_named_ballots":false,"applicable_to":"Fixture board","eligible_voters":"Fixture eligible members"}';
 x jsonb;n integer:=0;
begin
 perform set_config('request.jwt.claim.sub',v::text,true);
 perform set_config('request.jwt.claims','{"session_id":"55555555-5555-4555-8555-555555555555"}',true);
 begin perform public.convay_prepare_voting_policy(a,'POLICY-1',0,'proposal_request_00001',p);raise exception 'Non-root policy proposal accepted';exception when insufficient_privilege then n:=n+1;end;
 perform set_config('request.jwt.claim.sub',h::text,true);
 begin perform public.convay_prepare_voting_policy(a,'POLICY-1',0,'proposal_request_00001',p);raise exception 'Other user session accepted';exception when insufficient_privilege then n:=n+1;end;
 perform set_config('request.jwt.claims','{}',true);
 begin perform public.convay_prepare_voting_policy(a,'POLICY-1',0,'proposal_request_00001',p);raise exception 'Missing session accepted';exception when insufficient_privilege then n:=n+1;end;
 perform set_config('request.jwt.claims','{"session_id":"not-a-uuid"}',true);
 begin perform public.convay_prepare_voting_policy(a,'POLICY-1',0,'proposal_request_00001',p);raise exception 'Malformed session accepted';exception when insufficient_privilege then n:=n+1;end;
 perform set_config('request.jwt.claims','{"session_id":"66666666-6666-4666-8666-666666666666"}',true);
 begin perform public.convay_prepare_voting_policy(a,'POLICY-1',0,'proposal_request_00001',p);raise exception 'Expired session accepted';exception when insufficient_privilege then n:=n+1;end;
 perform set_config('request.jwt.claims','{"session_id":"44444444-4444-4444-8444-444444444444"}',true);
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
 x:=public.convay_read_voting_policy_proposal(a,'POLICY-1',null);
 if x->>'status'<>'Draft' or x->>'revision'<>'2' or (x->'parameters'->>'min_cast')::integer<>2 then raise exception 'Latest proposal readback failed';end if;n:=n+1;
 x:=public.convay_read_voting_policy_proposal(a,'POLICY-1',1);
 if x->>'revision'<>'1' or (x->'parameters'->>'min_cast')::integer<>1 then raise exception 'Historical proposal readback failed';end if;n:=n+1;
 if public.convay_read_voting_policy_proposal(b,'POLICY-1',null) is not null then raise exception 'Wrong company proposal returned';end if;n:=n+1;
 perform set_config('request.jwt.claim.sub',v::text,true);
 perform set_config('request.jwt.claims','{"session_id":"55555555-5555-4555-8555-555555555555"}',true);
 begin perform public.convay_read_voting_policy_proposal(a,'POLICY-1',null);raise exception 'Non-root proposal read accepted';exception when insufficient_privilege then n:=n+1;end;
 raise notice '% policy proposal checks PASS',n;
end $test$;
reset role;
do $$begin
 if exists(select 1 from pg_proc where oid in ('public.convay_prepare_voting_policy(uuid,text,integer,text,jsonb)'::regprocedure,'public.convay_read_voting_policy_proposal(uuid,text,integer)'::regprocedure) and prosecdef) then raise exception 'Public proposal wrapper has definer privileges';end if;
 if has_table_privilege('authenticated','convay_private.vote_policy_proposals','select') or has_function_privilege('anon','public.convay_prepare_voting_policy(uuid,text,integer,text,jsonb)','execute') or has_function_privilege('anon','public.convay_read_voting_policy_proposal(uuid,text,integer)','execute') then raise exception 'Policy proposal authority exposed';end if;
 if exists(select 1 from convay_private.vote_policy_versions where policy_id='POLICY-1') then raise exception 'Unsigned proposal became an approved policy';end if;
 if (select count(*) from convay_private.vote_policy_proposals where policy_id='POLICY-1')<>2 then raise exception 'Proposal history missing';end if;
 begin update convay_private.vote_policy_proposals set parameters='{}'::jsonb where policy_id='POLICY-1';raise exception 'Proposal mutation accepted';exception when insufficient_privilege then null;end;
end$$;
rollback;
