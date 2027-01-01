-- Reproduce the actual old helper with the original shipped RLS policies.
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',false);
do $$
begin
 if convay_private.legacy_unscoped_authorized() is not true
    or (select count(*) from public.convay_entity_records where record_id='legacy-meeting')<>1
    or (select count(*) from storage.objects where name='legacy-doc/v1.pdf')<>1 then
   raise exception 'Expected pre-fix TEN-03/TEN-08 revoked-to-legacy regression not reproduced';
 end if;
 raise notice 'PRE-fix: revoked actor incorrectly sees legacy registry and document object (reproduced)';
end $$;
reset role;
