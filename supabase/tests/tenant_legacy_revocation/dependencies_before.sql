-- Reproduce the remaining real dependent gates before the follow-up migration.
do $$
declare revoked uuid:='00000000-0000-4000-8000-000000000003';
begin
 perform convay_private.premeeting_member(null,revoked);
 if not convay_private.notification_rule_recipient_allowed(null,revoked) then
   raise exception 'Original notification recipient fallback not reproduced'; end if;
 if (public.convay_quick_host_scope(revoked)->>'allowed')::boolean is not true
   or public.convay_quick_host_scope(revoked)->>'tenant_id' is not null then
   raise exception 'Original Quick Meeting legacy fallback not reproduced'; end if;
 raise notice 'PRE-fix: revoked actor was a legacy participant, recipient and Quick Meeting host';
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',false);
select public.fixture_legacy_mutate_meeting();
reset role;
select set_config('request.jwt.claim.sub','',false);
do $$ begin
 if (select payload->>'fixture_mutation' from public.convay_entity_records where record_id='legacy-meeting') is distinct from 'true'
 then raise exception 'Original privileged legacy mutation bypass not reproduced'; end if;
 raise notice 'PRE-fix: privileged lifecycle-style update bypasses legacy RLS';
end $$;
update public.convay_entity_records set payload=payload-'fixture_mutation' where record_id='legacy-meeting';
