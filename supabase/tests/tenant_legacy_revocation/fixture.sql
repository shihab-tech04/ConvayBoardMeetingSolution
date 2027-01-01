-- Disposable roles and fixtures, not customer data or real Auth tokens.
create role anon nologin;
create role authenticated nologin;
create schema auth;
create schema convay_private;
create schema storage;
create function auth.uid() returns uuid language sql stable set search_path=''
as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
grant usage on schema auth,convay_private,storage to anon,authenticated;
grant execute on function auth.uid() to anon,authenticated;

create table public.user_profiles(
 user_id uuid primary key, account_role text not null, account_status text not null
);
create table convay_private.tenants(id uuid primary key, lifecycle_state text not null);
create table convay_private.tenant_memberships(
 tenant_id uuid not null references convay_private.tenants(id),
 user_id uuid not null references public.user_profiles(user_id),
 membership_state text not null, revoked_at timestamptz, revision bigint not null,
 primary key(tenant_id,user_id)
);
create index tenant_memberships_user_state_idx on convay_private.tenant_memberships(user_id,membership_state,tenant_id);
alter table convay_private.tenants enable row level security;
alter table convay_private.tenant_memberships enable row level security;
revoke all on convay_private.tenants,convay_private.tenant_memberships from public,anon,authenticated;
create table public.convay_entity_records(
 entity_key text not null,record_id text not null,payload jsonb not null,tenant_id uuid,
 primary key(entity_key,record_id)
);
create table storage.objects(bucket_id text not null,name text not null,primary key(bucket_id,name));
alter table public.convay_entity_records enable row level security;
alter table storage.objects enable row level security;
grant select,insert,update,delete on public.convay_entity_records,storage.objects to authenticated;
-- Model an existing permissive module permission deliberately present for ALL
-- fixture actors, so the real restrictive tenant policy must deny access.
create policy fixture_module_grant on public.convay_entity_records for all to authenticated using (true) with check (true);
create policy fixture_document_grant on storage.objects for all to authenticated using (true) with check (true);

insert into public.user_profiles values
 ('00000000-0000-4000-8000-000000000001','user','active'), -- never-enrolled legacy
 ('00000000-0000-4000-8000-000000000002','user','active'), -- active A
 ('00000000-0000-4000-8000-000000000003','user','active'), -- revoked A
 ('00000000-0000-4000-8000-000000000004','user','active'), -- suspended membership
 ('00000000-0000-4000-8000-000000000005','user','active'), -- revoked offboarded B
 ('00000000-0000-4000-8000-000000000006','super_admin','active'), -- platform root
 ('00000000-0000-4000-8000-000000000007','super_admin','inactive'),
 ('00000000-0000-4000-8000-000000000008','user','inactive'),
 ('00000000-0000-4000-8000-000000000009','user','active'), -- active B, revoked A
 ('00000000-0000-4000-8000-000000000010','user','active'), -- invited/provisioning
 ('00000000-0000-4000-8000-000000000011','user','active'); -- active suspended tenant
insert into convay_private.tenants values
 ('10000000-0000-4000-8000-000000000001','active'),
 ('10000000-0000-4000-8000-000000000002','offboarded'),
 ('10000000-0000-4000-8000-000000000003','active'),
 ('10000000-0000-4000-8000-000000000004','provisioning'),
 ('10000000-0000-4000-8000-000000000005','suspended');
insert into convay_private.tenant_memberships values
 ('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','active',null,1),
 ('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000003','revoked',now(),2),
 ('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000004','suspended',null,2),
 ('10000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000005','revoked',now(),2),
 ('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000006','revoked',now(),2),
 ('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000009','revoked',now(),2),
 ('10000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000009','active',null,1),
 ('10000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000010','active',null,1),
 ('10000000-0000-4000-8000-000000000005','00000000-0000-4000-8000-000000000011','active',null,1);
insert into public.convay_entity_records values
 ('bms.meetings','legacy-meeting','{"id":"legacy-meeting"}',null),
 ('bms.documents','legacy-doc','{"id":"legacy-doc","doc_id":"legacy-doc"}',null),
 ('bms.meetings','tenant-a-meeting','{"id":"tenant-a-meeting"}','10000000-0000-4000-8000-000000000001'),
 ('bms.documents','tenant-a-doc','{"id":"tenant-a-doc","doc_id":"tenant-a-doc"}','10000000-0000-4000-8000-000000000001'),
 ('bms.meetings','tenant-c-meeting','{"id":"tenant-c-meeting"}','10000000-0000-4000-8000-000000000003');
insert into storage.objects values ('convay-documents','legacy-doc/v1.pdf'),('convay-documents','tenant-a-doc/v1.pdf');
