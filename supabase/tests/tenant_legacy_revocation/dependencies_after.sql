do $$
declare actor uuid; denied boolean;
begin
 for actor in select user_id from public.user_profiles where user_id::text like '00000000-0000-4000-8000-000000000%'
 and user_id::text not in ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000006') loop
  denied:=false;
  begin perform convay_private.premeeting_member(null,actor); exception when insufficient_privilege then denied:=true; end;
  if not denied or convay_private.notification_rule_recipient_allowed(null,actor) then
    raise exception 'Ineligible legacy roster/notification target %',actor; end if;
 end loop;
 perform convay_private.premeeting_member(null,'00000000-0000-4000-8000-000000000001');
 if not convay_private.notification_rule_recipient_allowed(null,'00000000-0000-4000-8000-000000000001') then raise exception 'Legitimate legacy recipient lost'; end if;
 perform convay_private.premeeting_member('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002');
 denied:=false;
 begin
  perform convay_private.premeeting_member('10000000-0000-4000-8000-000000000005','00000000-0000-4000-8000-000000000011');
 exception when insufficient_privilege then denied:=true; end;
 if not denied then raise exception 'Suspended company recipient accepted'; end if;
 raise notice 'PASS: legacy roster/notification denial; genuine legacy and company participants retained';
end $$;
set role service_role;
do $$
declare s jsonb; actor uuid;
begin
 foreach actor in array array[
  '00000000-0000-4000-8000-000000000003'::uuid,'00000000-0000-4000-8000-000000000004'::uuid,
  '00000000-0000-4000-8000-000000000005'::uuid,'00000000-0000-4000-8000-000000000010'::uuid,
  '00000000-0000-4000-8000-000000000011'::uuid] loop
   if (public.convay_quick_host_scope(actor)->>'allowed')::boolean is distinct from false
   then raise exception 'Ineligible Quick Meeting host %',actor; end if;
 end loop;
 s:=public.convay_quick_host_scope('00000000-0000-4000-8000-000000000001');
 if (s->>'allowed')::boolean is not true or s->>'tenant_id' is not null then raise exception 'Legacy Quick Meeting denied'; end if;
 s:=public.convay_quick_host_scope('00000000-0000-4000-8000-000000000002');
 if (s->>'allowed')::boolean is not true or s->>'tenant_id' is distinct from '10000000-0000-4000-8000-000000000001' then raise exception 'Company Quick Meeting denied'; end if;
 raise notice 'PASS: Quick Meeting host scope, including revoked/offboarded and genuine legacy/company users';
end $$;
reset role;
do $$ begin
 if has_function_privilege('anon','public.convay_quick_host_scope(uuid)','EXECUTE') or
    has_function_privilege('authenticated','public.convay_quick_host_scope(uuid)','EXECUTE') or
    not has_function_privilege('service_role','public.convay_quick_host_scope(uuid)','EXECUTE') then raise exception 'Quick host service-only ACL changed'; end if;
end $$;
set role authenticated;
do $$
declare actor text; denied boolean;
begin
 foreach actor in array array['002','003','004','005','009','010','011'] loop
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000'||actor,false);
  denied:=false;
  begin perform public.fixture_legacy_mutate_meeting(); exception when insufficient_privilege then denied:=true; end;
  if not denied then raise exception 'Privileged legacy lifecycle mutation allowed for %',actor; end if;
 end loop;
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
 perform public.fixture_legacy_mutate_meeting();
 raise notice 'PASS: privileged legacy lifecycle mutation protected while legitimate legacy actor retains access';
end $$;
reset role;
select set_config('request.jwt.claim.sub','',false);
update public.convay_entity_records set payload=payload-'fixture_mutation' where record_id='legacy-meeting';
