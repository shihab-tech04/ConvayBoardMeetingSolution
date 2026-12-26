-- Disposable test schema. Never run this file against a hosted project.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create schema convay_private;
grant usage on schema auth, convay_private to authenticated;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant execute on function auth.uid() to authenticated;

create table convay_private.test_members(
  actor_id uuid primary key, tenant_id uuid, active boolean not null,
  can_view boolean not null, can_create boolean not null
);
insert into convay_private.test_members values
 ('11111111-1111-4111-8111-111111111111','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',true,true,true),
 ('22222222-2222-4222-8222-222222222222','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',true,true,true),
 ('33333333-3333-4333-8333-333333333333','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',true,true,false),
 ('44444444-4444-4444-8444-444444444444',null,true,true,true);

create function convay_private.premeeting_actor(p_tenant uuid, p_permission text)
returns uuid language plpgsql set search_path = '' as $$
declare a uuid := auth.uid();
begin
  perform 1 from convay_private.test_members m
    where m.actor_id = a and m.active
      and m.tenant_id is not distinct from p_tenant
      and case p_permission when 'mtg_view' then m.can_view
                            when 'mtg_create' then m.can_create else false end
    for share;
  if not found then raise exception 'Meeting scope denied' using errcode='42501'; end if;
  return a;
end $$;
grant execute on function convay_private.premeeting_actor(uuid,text) to authenticated;

create table public.convay_entity_records(
  entity_key text not null, record_id text not null, tenant_id uuid,
  payload jsonb not null, created_by uuid default auth.uid(), updated_by uuid default auth.uid(),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  revision bigint not null default 1, primary key(entity_key,record_id),
  check (payload->>'id'=record_id)
);
alter table public.convay_entity_records enable row level security;
grant select,insert,update on public.convay_entity_records to authenticated;
create policy test_read on public.convay_entity_records for select to authenticated
  using (exists (select 1 from convay_private.test_members m
    where m.actor_id=auth.uid() and m.active and m.can_view
      and m.tenant_id is not distinct from convay_entity_records.tenant_id));
create policy test_insert on public.convay_entity_records for insert to authenticated
  with check (exists (select 1 from convay_private.test_members m
    where m.actor_id=auth.uid() and m.active and m.can_create
      and m.tenant_id is not distinct from convay_entity_records.tenant_id));
create policy test_update on public.convay_entity_records for update to authenticated
  using (exists (select 1 from convay_private.test_members m
    where m.actor_id=auth.uid() and m.active and m.can_create
      and m.tenant_id is not distinct from convay_entity_records.tenant_id));
grant select on convay_private.test_members to authenticated;

insert into public.convay_entity_records(entity_key,record_id,tenant_id,payload,revision) values
 ('bms.meetings','MTG-DONE','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  '{"id":"MTG-DONE","meeting_id":"MTG-DONE","approval_status":"Completed","secret_note":"do not copy","participants":["private"]}'::jsonb,7),
 ('bms.meetings','MTG-DRAFT','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  '{"id":"MTG-DRAFT","meeting_id":"MTG-DRAFT","approval_status":"Draft"}'::jsonb,3),
 ('bms.meetings','MTG-OTHER','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  '{"id":"MTG-OTHER","meeting_id":"MTG-OTHER","approval_status":"Completed"}'::jsonb,1),
 ('bms.meetings','MTG-LEGACY',null,
  '{"id":"MTG-LEGACY","meeting_id":"MTG-LEGACY","approval_status":"Completed","secret_note":"do not copy","participants":["private"]}'::jsonb,1),
 ('bms.meetings','MTG-LEGACY-DRAFT',null,
  '{"id":"MTG-LEGACY-DRAFT","meeting_id":"MTG-LEGACY-DRAFT","approval_status":"Draft"}'::jsonb,3);

-- The installed tenant-claim guard currently rejects direct company-owned
-- bms.meetings inserts. Model that exact relevant behavior in this fixture.
create function convay_private.test_existing_tenant_claim_guard()
returns trigger language plpgsql as $$
begin
  if new.entity_key='bms.meetings' and new.tenant_id is not null then
    raise exception 'Tenant ownership is not yet activated' using errcode='42501';
  end if;
  return new;
end $$;
create trigger test_existing_tenant_claim_guard before insert on public.convay_entity_records
for each row execute function convay_private.test_existing_tenant_claim_guard();
