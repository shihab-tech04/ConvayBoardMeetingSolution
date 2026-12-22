-- Disposable database only; verifies persisted state after a database process restart.
-- No production policy, credentials, or genuine ballots are used.
do $persist$
declare t uuid:='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'; m uuid; r uuid;
        tbl text; role_name text; row_count integer;
begin
 select motion_id into strict m from convay_private.vote_motions
 where tenant_id=t and create_request='bridge_motion_000001';
 select round_id into strict r from convay_private.vote_rounds
 where tenant_id=t and motion_id=m and state='Closed' and outcome='Passed'
 and for_count=2 and against_count=0 and abstain_count=0;
 select count(*) into row_count from convay_private.vote_participation where tenant_id=t and round_id=r;
 if row_count<>2 then raise exception 'Durable participation mismatch';end if;
 if exists(select 1 from convay_private.vote_named_ballots where tenant_id=t and round_id=r) then raise exception 'Persisted secret choice leak';end if;
 if not exists(select 1 from convay_private.vote_recusal_scope where tenant_id=t and meeting_id='MTG-SHARED' and session_id='SES-A' and agenda_id='AG-1' and voter_id='33333333-3333-4333-8333-333333333333')
   or not exists(select 1 from convay_private.vote_recusal_receipts where tenant_id=t and request_id='bridge_recusal_000001') then raise exception 'Durable recusal or receipt missing';end if;
 foreach tbl in array array['vote_policy_versions','vote_policy_proposals','vote_recusal_scope','vote_recusal_receipts','vote_motions','vote_rounds','vote_electorate','vote_participation','vote_named_ballots'] loop
  if not exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='convay_private' and c.relname=tbl and c.relrowsecurity) then raise exception 'Private ballot RLS absent';end if;
  foreach role_name in array array['anon','authenticated','service_role'] loop
    if has_table_privilege(role_name,'convay_private.'||tbl,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') then raise exception 'Direct private ballot privilege';end if;
  end loop;
 end loop;
 if has_function_privilege('authenticated','public.convay_vote_command_scoped(uuid,uuid,uuid,text,text,jsonb)','execute') or has_function_privilege('anon','public.convay_vote_command_scoped(uuid,uuid,uuid,text,text,jsonb)','execute') then raise exception 'Direct ballot RPC access';end if;
 raise notice 'VT_PERSISTENCE_PRIVACY_RESTART_PASS: two durable participations, aggregate only, no named ballots, private ACLs and RLS';
end $persist$;
