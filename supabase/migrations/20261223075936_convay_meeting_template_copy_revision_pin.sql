-- Isolated candidate only. Do not apply to hosted DB without recovery and rollout gates.
BEGIN;
-- Fail closed if another owner changed the deployed contract or its grants.
DO $guard$
BEGIN
 IF pg_catalog.md5(pg_catalog.pg_get_functiondef('public.convay_meeting_template_manage(text,jsonb)'::regprocedure))
      IS DISTINCT FROM '5db2e3d4dfe538629cdbf0f687133e59'
   OR (SELECT proacl::text FROM pg_catalog.pg_proc WHERE oid='public.convay_meeting_template_manage(text,jsonb)'::regprocedure)
      IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres}'
   OR (SELECT pg_catalog.pg_get_userbyid(proowner) FROM pg_catalog.pg_proc WHERE oid='public.convay_meeting_template_manage(text,jsonb)'::regprocedure)
      IS DISTINCT FROM 'postgres' THEN
  RAISE EXCEPTION 'Template copy contract or privileges changed; reconcile before proceeding';
 END IF;
END $guard$;
ALTER TABLE convay_private.meeting_template_catalog
 ADD COLUMN source_template_revision integer CHECK (source_template_revision > 0),
 ADD CONSTRAINT meeting_template_source_version_fk FOREIGN KEY (source_template_id,source_template_revision)
  REFERENCES convay_private.meeting_template_versions(template_id,revision),
 ADD CONSTRAINT meeting_template_source_version_identity CHECK
  (source_template_revision IS NULL OR source_template_id IS NOT NULL);

create or replace function public.convay_meeting_template_manage(
 p_action text,p_payload jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
 v_actor uuid:=auth.uid();v_root boolean:=false;v_tenant uuid;
 v_catalog convay_private.meeting_template_catalog%rowtype;
 v_source convay_private.meeting_template_catalog%rowtype;
 v_revision int;v_expected int;v_id uuid;v_source_id uuid;v_source_revision int;
 v_name text;v_key text;v_description text;v_definition jsonb;
 v_request uuid;v_previous convay_private.meeting_template_receipts%rowtype;
 v_intent jsonb;v_output jsonb;v_read jsonb;v_allowed boolean:=false;
begin
 select u.account_role='super_admin' into v_root from public.user_profiles u
  where u.user_id=v_actor and u.account_status='active';
 if v_actor is null or not exists (
   select 1 from public.user_profiles u
   where u.user_id=v_actor and u.account_status='active'
 ) then raise exception 'Active authenticated account required' using errcode='42501';end if;
 if pg_catalog.jsonb_typeof(p_payload) is distinct from 'object' then
  raise exception 'Invalid template request' using errcode='22023';
 end if;
 if coalesce(p_action,'') not in ('list','read','create','revise','publish','copy') then
  raise exception 'Unsupported meeting template action' using errcode='22023';
 end if;
 if p_action in ('list','create','copy') then
  v_tenant:=nullif(p_payload->>'tenant_id','')::uuid;
 else
  v_id:=(p_payload->>'template_id')::uuid;
  select * into v_catalog from convay_private.meeting_template_catalog
   where id=v_id;
  if not found then
   raise exception 'Template not found' using errcode='P0002';
  end if;
  v_tenant:=v_catalog.tenant_id;
 end if;
 if v_tenant is null then
  -- Global templates are Convay-owned; only an active platform root modifies.
  if p_action='list' then
   v_allowed:=coalesce(v_root,false) or exists(
     select 1 from convay_private.tenant_memberships m
     join convay_private.tenants t on t.id=m.tenant_id
      where m.user_id=v_actor and m.membership_role='tenant_admin'
       and m.membership_state='active' and m.revoked_at is null
       and t.lifecycle_state in ('provisioning','active')
   );
  elsif p_action='read' then
   v_allowed:=coalesce(v_root,false) or (v_catalog.published_revision is not null
     and exists(select 1 from convay_private.tenant_memberships m
      join convay_private.tenants t on t.id=m.tenant_id
      where m.user_id=v_actor and m.membership_role='tenant_admin'
       and m.membership_state='active' and m.revoked_at is null
       and t.lifecycle_state in ('provisioning','active')));
  else v_allowed:=coalesce(v_root,false);
  end if;
 else
  v_allowed:=convay_private.tenant_admin_authorized(v_tenant) and exists(
   select 1 from convay_private.tenants t where t.id=v_tenant
    and t.lifecycle_state in ('provisioning','active')
  );
 end if;
 if not v_allowed then
  raise exception 'Meeting template administration denied' using errcode='42501';
 end if;

 if p_action='list' then
  return pg_catalog.jsonb_build_object('templates',coalesce((
   select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'id',c.id,'tenant_id',c.tenant_id,'template_key',c.template_key,
    'title',case when v_tenant is null and not coalesce(v_root,false) then pv.version_title else c.title end,
    'description',case when v_tenant is null and not coalesce(v_root,false) then pv.version_description else c.description end,
    'source_template_id',c.source_template_id,'source_template_revision',c.source_template_revision,'revision',case when v_tenant is null and not coalesce(v_root,false) then c.published_revision else c.current_revision end,
    'published_revision',c.published_revision,'updated_at',case when v_tenant is null and not coalesce(v_root,false) then pv.published_at else c.updated_at end
   ) order by case when v_tenant is null and not coalesce(v_root,false) then pv.published_at else c.updated_at end desc, c.id)
   from (select cc.* from convay_private.meeting_template_catalog cc
      left join convay_private.meeting_template_versions pp on pp.template_id=cc.id and pp.revision=cc.published_revision
      where cc.tenant_id is not distinct from v_tenant
        and (v_tenant is not null or coalesce(v_root,false) or cc.published_revision is not null)
      order by case when v_tenant is null and not coalesce(v_root,false) then pp.published_at else cc.updated_at end desc, cc.id limit 100) c
   left join convay_private.meeting_template_versions pv on pv.template_id=c.id and pv.revision=c.published_revision),'[]'::jsonb));
 elsif p_action='read' then
  v_revision:=coalesce((p_payload->>'revision')::integer,v_catalog.published_revision,
    v_catalog.current_revision);
  if not coalesce(v_root,false) and v_catalog.tenant_id is null
     and not exists(select 1 from convay_private.meeting_template_versions v
      where v.template_id=v_catalog.id and v.revision=v_revision and v.state='published') then
    raise exception 'Only published Convay starters are visible' using errcode='42501';
  end if;
  select pg_catalog.jsonb_build_object(
   'id',v_catalog.id,'tenant_id',v_catalog.tenant_id,
   'template_key',v_catalog.template_key,'title',v.version_title,
   'description',v.version_description,'source_template_id',v_catalog.source_template_id,
   'source_template_revision',v_catalog.source_template_revision,
   'revision',v.revision,'state',v.state,'definition',v.definition,
   'published_at',v.published_at,'current_revision',case when v_catalog.tenant_id is null and not coalesce(v_root,false) then v_catalog.published_revision else v_catalog.current_revision end,
   'published_revision',v_catalog.published_revision)
   into v_read from convay_private.meeting_template_versions v
   where v.template_id=v_catalog.id and v.revision=v_revision;
  if v_read is null then raise exception 'Template revision not found' using errcode='P0002';end if;
  return pg_catalog.jsonb_build_object('template',v_read);
 end if;

 if coalesce(p_payload->>'request_id','') !~
    '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
  raise exception 'An idempotency request ID is required' using errcode='22023';
 end if;
 v_request:=(p_payload->>'request_id')::uuid;
 v_intent:=p_payload-'request_id';
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('convay-template:'||v_actor::text));
 select * into v_previous from convay_private.meeting_template_receipts
  where actor_id=v_actor and request_id=v_request;
 if found then
  if v_previous.intent is distinct from pg_catalog.jsonb_build_object(
    'action',p_action,'payload',v_intent) then
    raise exception 'Template request ID reused with changed input' using errcode='23505';
  end if;
  return v_previous.response;
 end if;
 v_description:=coalesce(p_payload->>'description','');
 if length(v_description)>2000 then
  raise exception 'Description is too long' using errcode='22023';
 end if;
 if p_action in ('create','copy') then
  v_name:=pg_catalog.btrim(p_payload->>'title');
  v_key:=p_payload->>'template_key';
  if coalesce(length(v_name),0) not between 3 and 160
    or coalesce(v_key,'') !~ '^[a-z][a-z0-9_-]{2,63}$' then
    raise exception 'Valid template title and key are required' using errcode='22023';
  end if;
  if p_action='copy' then
   if v_tenant is null then
    raise exception 'Copying a starter requires a tenant' using errcode='22023';
   end if;
   v_source_id:=(p_payload->>'source_template_id')::uuid;
   -- Lock the catalog row across the check and insert so publishing a new
   -- starter cannot race a request pinned to the previously selected version.
   select * into v_source from convay_private.meeting_template_catalog s
    where s.id=v_source_id and s.tenant_id is null
      and s.published_revision is not null for share;
   if not found then
    raise exception 'Published Convay starter template not found' using errcode='P0002';
   end if;
   if p_payload ? 'source_template_revision' then
    if coalesce(p_payload->>'source_template_revision','') !~ '^[1-9][0-9]{0,6}$' then
     raise exception 'Valid starter revision required' using errcode='22023';end if;
    v_source_revision:=(p_payload->>'source_template_revision')::integer;
    if v_source_revision<>v_source.published_revision then
     raise exception 'Starter changed; reload before copying' using errcode='40001';end if;
   elsif p_payload ? 'definition' then
    -- Existing clients send edited content but do not identify its source
    -- version. Reject it rather than silently discarding edits or choosing a
    -- different source. A caller with no definition retains legacy behavior.
    raise exception 'Starter revision required; reload before copying' using errcode='22023';
   else
    v_source_revision:=v_source.published_revision;
   end if;
   select definition into v_definition from convay_private.meeting_template_versions v
    where v.template_id=v_source.id and v.revision=v_source_revision
      and v.state='published';
   if not found then raise exception 'Published starter revision not found' using errcode='P0002';end if;
   if p_payload ? 'definition' then v_definition:=p_payload->'definition';end if;
  else
   v_definition:=p_payload->'definition';
  end if;
  perform convay_private.validate_meeting_template_definition(v_definition);
  insert into convay_private.meeting_template_catalog(
    tenant_id,template_key,title,description,created_by,source_template_id,source_template_revision)
   values(v_tenant,v_key,v_name,v_description,v_actor,v_source_id,v_source_revision)
   returning * into v_catalog;
  insert into convay_private.meeting_template_versions(
    template_id,revision,definition,created_by)
   values(v_catalog.id,1,v_definition,v_actor);
  v_revision:=1;
 elsif p_action='revise' then
  if coalesce(p_payload->>'expected_revision','') !~ '^[1-9][0-9]{0,6}$' then
   raise exception 'Expected template revision required' using errcode='22023';end if;
  v_expected:=(p_payload->>'expected_revision')::integer;
  select * into v_catalog from convay_private.meeting_template_catalog
   where id=v_id for update;
  if v_catalog.current_revision<>v_expected then
   raise exception 'Template changed; reload before editing' using errcode='40001';end if;
  v_definition:=p_payload->'definition';
  perform convay_private.validate_meeting_template_definition(v_definition);
  update convay_private.meeting_template_catalog
   set current_revision=current_revision+1,
       title=coalesce(nullif(pg_catalog.btrim(p_payload->>'title'),''),title),
       description=case when p_payload ? 'description' then v_description else description end,
       updated_at=now()
   where id=v_id returning * into v_catalog;
  v_revision:=v_catalog.current_revision;
  insert into convay_private.meeting_template_versions(
   template_id,revision,definition,created_by)
   values(v_id,v_revision,v_definition,v_actor);
 else
  if coalesce(p_payload->>'expected_revision','') !~ '^[1-9][0-9]{0,6}$' then
   raise exception 'Expected template revision required' using errcode='22023';end if;
  v_expected:=(p_payload->>'expected_revision')::integer;
  select * into v_catalog from convay_private.meeting_template_catalog
   where id=v_id for update;
  if v_catalog.current_revision<>v_expected then
   raise exception 'Template changed; reload before publishing' using errcode='40001';end if;
  update convay_private.meeting_template_versions v set
    state='published',published_at=now()
   where v.template_id=v_id and v.revision=v_expected and v.state='draft';
  if not found then
   raise exception 'Only the latest draft revision can be published' using errcode='23514';end if;
  update convay_private.meeting_template_catalog
   set published_revision=v_expected,updated_at=now()
   where id=v_id returning * into v_catalog;
  v_revision:=v_expected;
 end if;
 insert into convay_private.meeting_template_events(
   template_id,actor_id,request_id,operation,revision,details)
 values(v_catalog.id,v_actor,v_request,p_action,v_revision,
   pg_catalog.jsonb_build_object('tenant_id',v_catalog.tenant_id,
     'source_template_id',v_catalog.source_template_id,
     'source_template_revision',v_catalog.source_template_revision));
 v_output:=pg_catalog.jsonb_build_object('template_id',v_catalog.id,
  'tenant_id',v_catalog.tenant_id,'revision',v_revision,
  'published_revision',v_catalog.published_revision,
  'action',p_action,'request_id',v_request,'meeting_activation_enabled',false);
 insert into convay_private.meeting_template_receipts(actor_id,request_id,intent,response)
  values(v_actor,v_request,pg_catalog.jsonb_build_object(
    'action',p_action,'payload',v_intent),v_output);
 return v_output;
end $fn$;
revoke all on function public.convay_meeting_template_manage(text,jsonb) from public,anon,authenticated;
grant execute on function public.convay_meeting_template_manage(text,jsonb) to authenticated;
comment on function public.convay_meeting_template_manage(text,jsonb) is
'Admin-only company meeting template drafts, revisions, publish and Convay marketplace copy. Not a meeting creation or tenant-isolation grant.';

NOTIFY pgrst,'reload schema';
COMMIT;
