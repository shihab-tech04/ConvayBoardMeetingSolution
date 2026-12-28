-- Disposable SQL fixture only; never run in hosted production.
begin;
create or replace function convay_private.has_permission(permission_code text)
returns boolean language sql stable as $$
  select exists(select 1 from public.user_profiles
    where user_id=auth.uid() and account_status='active' and account_role='super_admin')
    and permission_code='admin_config'
$$;
insert into public.user_profiles values
('10000000-0000-4000-8000-000000000001','fixture admin','active','super_admin'),
('10000000-0000-4000-8000-000000000002','fixture other','active','super_admin'),
('10000000-0000-4000-8000-000000000003','fixture participant','active','member');
insert into convay_private.tenants values
('20000000-0000-4000-8000-000000000001','active'),
('20000000-0000-4000-8000-000000000002','active');
insert into convay_private.tenant_memberships values
('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','active',null),
('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002','active',null),
('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000003','active',null);
insert into public.convay_entity_records(entity_key,record_id,tenant_id,payload) values
('bms.govbodies','board-a','20000000-0000-4000-8000-000000000001','{"id":"board-a","body_id":"A","body_name":"Board A","status":"Active"}'),
('bms.govbodies','board-b','20000000-0000-4000-8000-000000000002','{"id":"board-b","body_id":"B","body_name":"Board B","status":"Active"}'),
('bms.govbodies','legacy-board',null,'{"id":"legacy-board","body_name":"Legacy Board","status":"Active"}');

-- Create the exact legacy defect under the previous guard before replacing it.
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',true);
create function convay_private.fixture_rule(p_id text,p_body text,p_name text,p_version int) returns jsonb language sql immutable as $$
 select jsonb_build_object('id',p_id,'rule_id',p_id,'rule_name','Fixture rule','status','Active',
 'governance_body_id',p_body,'body_name',p_name,'rule_type','percentage',
 'minimum_members_count',0,'minimum_percentage',50,'policy_version',p_version)
$$;
insert into public.convay_entity_records(entity_key,record_id,payload) values
('bms.quorumrules','old-mis-scoped',convay_private.fixture_rule('old-mis-scoped','board-a','Board A',1));
\ir ../../migrations/20261228072000_convay_scoped_quorum_policy.sql
insert into public.convay_entity_records(entity_key,record_id,payload) values
('bms.quorumrules','scoped-a',convay_private.fixture_rule('scoped-a','board-a','Board A',1)),
('bms.quorumrules','legacy-rule',convay_private.fixture_rule('legacy-rule','legacy-board','Legacy Board',1));
do $$
begin
 if not exists(select 1 from public.convay_entity_records where record_id='scoped-a' and tenant_id='20000000-0000-4000-8000-000000000001') then raise exception 'Missing authoritative company workspace';end if;
 if (select count(*) from public.convay_entity_records where record_id in ('legacy-rule','old-mis-scoped') and tenant_id is null)<>2 then raise exception 'Existing legacy behavior changed';end if;
 begin
   insert into public.convay_entity_records(entity_key,record_id,payload) values
   ('bms.quorumrules','duplicate-a',convay_private.fixture_rule('duplicate-a','board-a','Board A',2));
   raise exception 'Duplicate accepted';
 exception when unique_violation then null;end;
 begin
   insert into public.convay_entity_records(entity_key,record_id,payload) values
   ('bms.quorumrules','foreign-body',convay_private.fixture_rule('foreign-body','board-b','Board B',1));
   raise exception 'Cross-company policy accepted';
 exception when insufficient_privilege then null;end;
 begin
   insert into public.convay_entity_records(entity_key,record_id,tenant_id,payload) values
   ('bms.quorumrules','wrong-scope','20000000-0000-4000-8000-000000000002',convay_private.fixture_rule('wrong-scope','board-a','Board A',2));
   raise exception 'Mismatched scope accepted';
 exception when insufficient_privilege then null;end;
 begin
   update public.convay_entity_records set tenant_id=null,payload=payload||'{"status":"Inactive"}' where record_id='scoped-a';
   raise exception 'Scope mutation accepted';
 exception when insufficient_privilege then null;end;
end$$;
insert into public.convay_entity_records(entity_key,record_id,tenant_id,payload) values
('bms.meetings','meeting-a','20000000-0000-4000-8000-000000000001','{"id":"meeting-a","committee":"A","approval_status":"Scheduled"}');
do $$
begin
 begin
   update public.convay_entity_records set payload=payload||'{"status":"Inactive"}' where record_id='scoped-a';
   raise exception 'Meeting dependency not protected';
 exception when insufficient_privilege then null;end;
end$$;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000003',true);
do $$
begin
 begin
   update public.convay_entity_records set payload=payload||'{"status":"Inactive"}' where record_id='legacy-rule';
   raise exception 'Non-admin mutation accepted';
 exception when insufficient_privilege then null;end;
end$$;
select 'PASS: same-tenant create, unchanged legacy, cross-tenant and duplicate denial, immutable scope, protected scheduled meeting, non-admin denial';
rollback;
