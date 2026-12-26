-- Disposable fixtures from race_setup.sql. All changes roll back.
begin;
do $test$
declare a uuid:='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
 h uuid:='11111111-1111-4111-8111-111111111111';
 v uuid:='22222222-2222-4222-8222-222222222222';
 f uuid:='44444444-4444-4444-8444-444444444444';
 rid uuid; x jsonb; n integer:=0;
begin
 select round_id into strict rid from convay_private.vote_rounds where tenant_id=a and state='Open';
 perform set_config('request.jwt.claim.sub',h::text,true);
 x:=convay_private.vote_recuse(a,'MTG-SHARED','SES-A','AG-1',v,'recusal_request_00001');
 if x->>'recorded'<>'true' or x->>'replayed'<>'false' then raise exception 'Recusal did not record';end if;n:=n+1;
 x:=convay_private.vote_recuse(a,'MTG-SHARED','SES-A','AG-1',v,'recusal_request_00001');
 if x->>'replayed'<>'true' or (select count(*) from convay_private.vote_recusal_receipts where tenant_id=a)<>1 then raise exception 'Recusal retry duplicated';end if;n:=n+1;
 begin update convay_private.vote_recusal_receipts set agenda_id='AG-OTHER' where tenant_id=a and request_id='recusal_request_00001';raise exception 'Recusal receipt mutation accepted';exception when insufficient_privilege then n:=n+1;end;
 begin perform convay_private.vote_recuse(a,'MTG-SHARED','SES-A','AG-1',h,'recusal_request_00001');raise exception 'Changed request accepted';exception when unique_violation then n:=n+1;end;
 begin perform convay_private.vote_recuse(a,'MTG-SHARED','SES-A','AG-2',v,'recusal_request_00002');raise exception 'Foreign agenda accepted';exception when insufficient_privilege then n:=n+1;end;
 perform set_config('request.jwt.claim.sub',v::text,true);
 begin perform convay_private.vote_recuse(a,'MTG-SHARED','SES-A','AG-1',h,'recusal_request_00003');raise exception 'Unprivileged actor recused another';exception when insufficient_privilege then n:=n+1;end;
 perform set_config('request.jwt.claim.sub',f::text,true);
 begin perform convay_private.vote_recuse(a,'MTG-SHARED','SES-A','AG-1',v,'recusal_request_00004');raise exception 'Cross-tenant recusal accepted';exception when insufficient_privilege then n:=n+1;end;
 perform set_config('request.jwt.claim.sub',h::text,true);
 if not convay_private.vote_agenda_quorum(a,'MTG-SHARED','SES-A','AG-1') then raise exception 'Valid remaining quorum rejected';end if;n:=n+1;
 update convay_private.live_quorum_snapshots set required=2 where tenant_id=a and meeting_id='MTG-SHARED';
 if convay_private.vote_agenda_quorum(a,'MTG-SHARED','SES-A','AG-1') then raise exception 'Recused attendee counted in agenda quorum';end if;
 if not convay_private.vote_agenda_quorum(a,'MTG-SHARED','SES-A','AG-UNRELATED') then raise exception 'Recusal affected another agenda';end if;n:=n+1;
 begin perform convay_private.vote_cast(a,'MTG-SHARED','SES-A',rid,'For','recusal_cast_request_01');raise exception 'Ballot accepted without agenda quorum';exception when insufficient_privilege then n:=n+1;end;
 begin perform convay_private.vote_close(a,'MTG-SHARED','SES-A',rid,'recusal_close_request_1');raise exception 'Closure accepted without agenda quorum';exception when insufficient_privilege then n:=n+1;end;
 update convay_private.live_quorum_snapshots set required=1 where tenant_id=a and meeting_id='MTG-SHARED';
 update public.convay_entity_records set payload=payload||'{"required_roles":["Member"]}'::jsonb where tenant_id=a and entity_key='bms.quorumrules' and record_id='rule-A';
 -- The real registry trigger invalidates quorum on rule edits. Restore the
 -- synthetic snapshot only to test the required-role calculation in isolation.
 update convay_private.live_quorum_snapshots set met=true,required=1,present=2 where tenant_id=a and meeting_id='MTG-SHARED';
 if convay_private.vote_agenda_quorum(a,'MTG-SHARED','SES-A','AG-1') then raise exception 'Recused required role counted';end if;n:=n+1;
 update public.convay_entity_records set payload=payload- 'required_roles' where tenant_id=a and entity_key='bms.quorumrules' and record_id='rule-A';
 update convay_private.live_quorum_snapshots set met=true,required=1,present=2 where tenant_id=a and meeting_id='MTG-SHARED';
 -- Exercise a ballot recorded before a later recusal with recheck disabled.
 insert into convay_private.vote_policy_versions values(a,'fixture-no-recheck',1,'Secret Ballot',1,1,'cast','gte',1,false,false,false,false,false,'SYNTHETIC-TEST-ONLY');
 update convay_private.vote_rounds set policy_id='fixture-no-recheck' where tenant_id=a and round_id=rid;
 perform convay_private.vote_cast(a,'MTG-SHARED','SES-A',rid,'For','before_recusal_ballot_1');
 perform convay_private.vote_recuse(a,'MTG-SHARED','SES-A','AG-1',h,'recusal_request_00005');
 -- Keep synthetic quorum above the threshold to isolate the ballot check.
 update convay_private.live_quorum_snapshots set required=1,present=3 where tenant_id=a and meeting_id='MTG-SHARED';
 begin perform convay_private.vote_close(a,'MTG-SHARED','SES-A',rid,'recusal_close_request_2');raise exception 'Recused ballot counted at close';exception when insufficient_privilege then n:=n+1;end;
 if has_table_privilege('authenticated','convay_private.vote_recusal_receipts','select') or has_function_privilege('authenticated','convay_private.vote_recuse(uuid,text,text,text,uuid,text)','execute') then raise exception 'Recusal authority exposed';end if;n:=n+1;
 raise notice '% scoped recusal checks PASS',n;
end $test$;
rollback;
