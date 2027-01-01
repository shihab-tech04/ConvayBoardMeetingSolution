-- Assert function ACL, seeded records retained, and actual RLS behavior.
do $$
begin
 if has_function_privilege('anon','convay_private.legacy_unscoped_authorized()','EXECUTE')
    or not has_function_privilege('authenticated','convay_private.legacy_unscoped_authorized()','EXECUTE') then
   raise exception 'Unexpected helper grants';
 end if;
 if (select count(*) from public.convay_entity_records)<>5
    or (select count(*) from storage.objects)<>2 then raise exception 'Migration altered existing records'; end if;
end $$;
set role authenticated;
do $$
declare actor text; n integer; denied boolean;
begin
 -- Verify every tenant-history case, including suspended/revoked/offboarded,
 -- has no legacy read, insert, mutation or Storage access despite feature grants.
 foreach actor in array ARRAY['002','003','004','005','009','010','011'] loop
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000'||actor,false);
  if convay_private.legacy_unscoped_authorized() is not false
     or (select count(*) from public.convay_entity_records where tenant_id is null)<>0
     or (select count(*) from storage.objects where name='legacy-doc/v1.pdf')<>0 then
    raise exception 'Legacy read allowed for company-history actor %',actor;
  end if;
  update public.convay_entity_records set payload=payload||'{"tampered":true}' where record_id='legacy-meeting';
  get diagnostics n=row_count; if n<>0 then raise exception 'Legacy update permitted %',actor; end if;
  delete from public.convay_entity_records where record_id='legacy-meeting';
  get diagnostics n=row_count; if n<>0 then raise exception 'Legacy delete permitted %',actor; end if;
  denied:=false;
  begin
   insert into public.convay_entity_records values ('bms.meetings','attempt','{"id":"attempt"}',null);
  exception when insufficient_privilege then denied:=true; end;
  if not denied then raise exception 'Legacy insert permitted %',actor; end if;
  denied:=false;
  begin
   insert into storage.objects values ('convay-documents','legacy-doc/forged.pdf');
  exception when insufficient_privilege then denied:=true; end;
  if not denied then raise exception 'Legacy storage insert permitted %',actor; end if;
  update storage.objects set name='legacy-doc/tampered.pdf' where name='legacy-doc/v1.pdf';
  get diagnostics n=row_count; if n<>0 then raise exception 'Legacy storage update permitted %',actor; end if;
  delete from storage.objects where name='legacy-doc/v1.pdf';
  get diagnostics n=row_count; if n<>0 then raise exception 'Legacy storage delete permitted %',actor; end if;
 end loop;
 raise notice 'PASS: seven company history/role states deny legacy registry CRUD and Storage';
 -- Never-enrolled legacy retains original feature-scoped data access.
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
 if convay_private.legacy_unscoped_authorized() is not true
    or (select count(*) from public.convay_entity_records)<>2
    or (select count(*) from storage.objects)<>1 then raise exception 'Legacy account regression'; end if;
 -- Legacy CRUD still works with the existing feature permission; remove the temporary record.
 insert into public.convay_entity_records values ('bms.meetings','legacy-positive','{"id":"legacy-positive"}',null);
 update public.convay_entity_records set payload=payload||'{"edited":true}' where record_id='legacy-positive';
 get diagnostics n=row_count; if n<>1 then raise exception 'Authorized legacy update failed'; end if;
 delete from public.convay_entity_records where record_id='legacy-positive';
 get diagnostics n=row_count; if n<>1 then raise exception 'Authorized legacy delete failed'; end if;
 -- Active tenant A sees only own records and Storage.
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',false);
 if (select count(*) from public.convay_entity_records)<>2
    or (select count(*) from storage.objects where name='tenant-a-doc/v1.pdf')<>1
    or exists(select 1 from public.convay_entity_records where record_id='tenant-c-meeting') then
   raise exception 'Active company member isolation regression';
 end if;
 insert into public.convay_entity_records values ('bms.meetings','tenant-a-positive','{"id":"tenant-a-positive"}','10000000-0000-4000-8000-000000000001');
 update public.convay_entity_records set payload=payload||'{"edited":true}' where record_id='tenant-a-positive';
 get diagnostics n=row_count; if n<>1 then raise exception 'Authorized tenant update failed'; end if;
 delete from public.convay_entity_records where record_id='tenant-a-positive';
 get diagnostics n=row_count; if n<>1 then raise exception 'Authorized tenant delete failed'; end if;
 -- Revoked in A but active in C: only C access.
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000009',false);
 if (select count(*) from public.convay_entity_records)<>1
    or not exists(select 1 from public.convay_entity_records where record_id='tenant-c-meeting') then
   raise exception 'Multi-tenant membership isolation regression'; end if;
 -- Root's existing legacy access is preserved, not widened to other tenants.
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000006',false);
 if convay_private.legacy_unscoped_authorized() is not true
    or (select count(*) from public.convay_entity_records)<>2 then raise exception 'Root access changed'; end if;
 raise notice 'PASS: existing legitimate legacy, active company, multi-company and root paths';
 -- Inactive profiles, unknown user and missing identity fail closed.
 foreach actor in array ARRAY['007','008','999'] loop
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000'||actor,false);
  if convay_private.legacy_unscoped_authorized() is not false then raise exception 'Inactive/unknown actor accepted'; end if;
 end loop;
 perform set_config('request.jwt.claim.sub','',false);
 if convay_private.legacy_unscoped_authorized() is not false then raise exception 'Missing identity accepted'; end if;
 raise notice 'PASS: inactive, unknown and absent identity denied';
end $$;
reset role;
-- Exercise the same actor through a live lifecycle transition in one session.
update convay_private.tenant_memberships set membership_state='revoked',revoked_at=now(),revision=revision+1
where user_id='00000000-0000-4000-8000-000000000002';
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',false);
do $$
begin
 if convay_private.legacy_unscoped_authorized() is not false
    or (select count(*) from public.convay_entity_records)<>0
    or (select count(*) from storage.objects)<>0 then raise exception 'Revocation created fallback access'; end if;
 raise notice 'PASS: same-session revocation immediately denies both scopes';
end $$;
reset role;
-- Retained memberships are not deleted. Re-enrollment restores only company access.
update convay_private.tenant_memberships set membership_state='active',revoked_at=null,revision=revision+1
where user_id='00000000-0000-4000-8000-000000000002';
set role authenticated;
do $$ begin
 if convay_private.legacy_unscoped_authorized() is not false or
    (select count(*) from public.convay_entity_records)<>2 then raise exception 'Company re-enrollment regression'; end if;
 raise notice 'PASS: re-enrollment restores company access only';
end $$;
reset role;
do $$
begin
 if (select count(*) from public.convay_entity_records)<>5 or (select count(*) from storage.objects)<>2
    or exists(select 1 from public.convay_entity_records where payload ? 'tampered') then
   raise exception 'Denied changes mutated source records';
 end if;
 raise notice 'PASS: source fixtures unchanged after denied writes';
end $$;
