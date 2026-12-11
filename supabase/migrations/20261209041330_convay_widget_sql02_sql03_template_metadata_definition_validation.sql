-- Exact hosted migration 20261209041330; source replay transaction wrapper only.
-- Scoped recovery PASS: 48226279518 (empty schema rollback, preserved-history fallback and forward).
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
LOCK TABLE convay_private.meeting_template_catalog,convay_private.meeting_template_versions,convay_private.meeting_template_receipts,convay_private.meeting_template_events,convay_private.company_meeting_draft_staging IN ACCESS EXCLUSIVE MODE;
DO $scope_guard$
BEGIN
 IF EXISTS(SELECT 1 FROM convay_private.meeting_template_catalog)
 OR EXISTS(SELECT 1 FROM convay_private.meeting_template_versions)
 OR EXISTS(SELECT 1 FROM convay_private.meeting_template_receipts)
 OR EXISTS(SELECT 1 FROM convay_private.meeting_template_events)
 OR EXISTS(SELECT 1 FROM convay_private.company_meeting_draft_staging) THEN
  RAISE EXCEPTION 'Scoped empty-table recovery is not applicable; native recovery required' USING ERRCODE='55000';
 END IF;
 IF pg_catalog.md5(pg_catalog.pg_get_functiondef('convay_private.validate_meeting_template_definition(jsonb)'::regprocedure)) IS DISTINCT FROM 'e4f9c0a6faa5c0acb594997295fac3b9' OR
    (SELECT proacl::text FROM pg_catalog.pg_proc WHERE oid='convay_private.validate_meeting_template_definition(jsonb)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}'
    OR (SELECT pg_catalog.pg_get_userbyid(proowner) FROM pg_catalog.pg_proc WHERE oid='convay_private.validate_meeting_template_definition(jsonb)'::regprocedure) IS DISTINCT FROM 'postgres'
 THEN RAISE EXCEPTION 'Exact pre-release function or grants changed' USING ERRCODE='55000'; END IF;
 IF pg_catalog.md5(pg_catalog.pg_get_functiondef('convay_private.prevent_template_version_mutation()'::regprocedure)) IS DISTINCT FROM '54187613e6393235d29a4e56b212a4d4' OR
    (SELECT proacl::text FROM pg_catalog.pg_proc WHERE oid='convay_private.prevent_template_version_mutation()'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}'
    OR (SELECT pg_catalog.pg_get_userbyid(proowner) FROM pg_catalog.pg_proc WHERE oid='convay_private.prevent_template_version_mutation()'::regprocedure) IS DISTINCT FROM 'postgres'
 THEN RAISE EXCEPTION 'Exact pre-release function or grants changed' USING ERRCODE='55000'; END IF;
 IF pg_catalog.md5(pg_catalog.pg_get_functiondef('public.convay_meeting_template_manage(text,jsonb)'::regprocedure)) IS DISTINCT FROM '64f3a7194f8faa8187197729f68c0f7f' OR
    (SELECT proacl::text FROM pg_catalog.pg_proc WHERE oid='public.convay_meeting_template_manage(text,jsonb)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres}'
    OR (SELECT pg_catalog.pg_get_userbyid(proowner) FROM pg_catalog.pg_proc WHERE oid='public.convay_meeting_template_manage(text,jsonb)'::regprocedure) IS DISTINCT FROM 'postgres'
 THEN RAISE EXCEPTION 'Exact pre-release function or grants changed' USING ERRCODE='55000'; END IF;
END $scope_guard$;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('convay-sql03-template-definition-validation'));

create or replace function convay_private.validate_meeting_template_definition(p_definition jsonb)
returns void language plpgsql immutable security invoker set search_path='' as $fn$
declare
 v_steps jsonb;v_step jsonb;v_fields jsonb;v_field jsonb;
 v_step_ids text[]:=array[]::text[];v_field_ids text[]:=array[]::text[];
 v_layout jsonb; v_layout_step jsonb; v_layout_field jsonb; v_flat jsonb; v_sql_step jsonb;
 v_field_map jsonb:='{}'; v_condition jsonb; v_key text; v_next text; v_seen text[];
 v_ui text; v_sql_type text; v_source text; v_i integer; v_j integer;
 v_step_id text;v_field_id text;v_type text;v_title text;
begin
 if pg_catalog.jsonb_typeof(p_definition) is distinct from 'object' then
  raise exception 'A template definition object is required' using errcode='22023';
 end if;
 v_steps:=p_definition->'steps';
 if pg_catalog.jsonb_typeof(v_steps) is distinct from 'array'
  or pg_catalog.jsonb_array_length(v_steps) not between 1 and 20 then
  raise exception 'Define 1 to 20 ordered meeting steps' using errcode='22023';
 end if;
 for v_step in select value from pg_catalog.jsonb_array_elements(v_steps) loop
  v_step_id:=v_step->>'id';v_title:=v_step->>'title';
  if pg_catalog.jsonb_typeof(v_step)<>'object'
    or coalesce(v_step_id,'') !~ '^[a-z][a-z0-9_-]{1,63}$'
    or coalesce(length(btrim(v_title)),0) not between 2 and 100
    or v_step_id=any(v_step_ids) then
    raise exception 'Invalid or repeated meeting step ID/title' using errcode='22023';
  end if;
  v_step_ids:=pg_catalog.array_append(v_step_ids,v_step_id);
  v_fields:=v_step->'fields';
  if pg_catalog.jsonb_typeof(v_fields) is distinct from 'array'
   or pg_catalog.jsonb_array_length(v_fields)>30 then
   raise exception 'Each step needs an ordered fields array (up to 30)' using errcode='22023';
  end if;
  for v_field in select value from pg_catalog.jsonb_array_elements(v_fields) loop
   v_field_id:=v_field->>'id';v_type:=v_field->>'type';v_title:=v_field->>'label';
   if pg_catalog.jsonb_typeof(v_field)<>'object'
    or coalesce(v_field_id,'') !~ '^[a-z][a-z0-9_-]{1,63}$'
    or v_field_id=any(v_field_ids)
    or coalesce(length(btrim(v_title)),0) not between 2 and 100
    or coalesce(v_type,'') not in ('text','textarea','date','datetime','number','select',
      'multiselect','checkbox','file','participants','agenda','resolution','quorum',
      'meeting_room','duration') then
     raise exception 'Invalid or repeated meeting field ID/type/label' using errcode='22023';
   end if;
   if v_field ? 'required' and pg_catalog.jsonb_typeof(v_field->'required')<>'boolean' then
    raise exception 'Field required must be boolean' using errcode='22023';
   end if;
   if v_type in ('select','multiselect') and (
      pg_catalog.jsonb_typeof(v_field->'options') is distinct from 'array'
      or pg_catalog.jsonb_array_length(v_field->'options') not between 1 and 30
   ) then
    raise exception 'Selection fields require 1 to 30 options' using errcode='22023';
   end if;
   if v_type in ('select','multiselect') and (
     exists(select 1 from pg_catalog.jsonb_array_elements(v_field->'options') o where pg_catalog.jsonb_typeof(o.value) is distinct from 'string' or length(btrim(o.value#>>'{}'))=0)
     or (select count(distinct o.value) from pg_catalog.jsonb_array_elements(v_field->'options') o)<>pg_catalog.jsonb_array_length(v_field->'options')
   ) then raise exception 'Invalid or repeated selection option' using errcode='22023'; end if;
   v_field_ids:=pg_catalog.array_append(v_field_ids,v_field_id);
  end loop;
 end loop;
 if p_definition ? 'approvals' and
    pg_catalog.jsonb_typeof(p_definition->'approvals')<>'object' then
  raise exception 'Approvals metadata must be an object' using errcode='22023';
 end if;
 -- Validate the exact existing V3 serialization, rather than trusting two
 -- independent definitions of the same fields. Legacy definitions remain valid.
 if not coalesce(p_definition->'approvals' ? 'v3_layout',false) then return; end if;
 v_layout:=p_definition->'approvals'->'v3_layout';
 if pg_catalog.jsonb_typeof(v_layout) is distinct from 'object'
 or v_layout->'version' is distinct from '3'::jsonb
 or pg_catalog.jsonb_typeof(v_layout->'steps') is distinct from 'array'
 or pg_catalog.jsonb_array_length(v_layout->'steps')<>pg_catalog.jsonb_array_length(v_steps) then
   raise exception 'Invalid V3 layout' using errcode='22023';
 end if;
 for v_i in 0..pg_catalog.jsonb_array_length(v_steps)-1 loop
   v_layout_step:=v_layout->'steps'->v_i; v_sql_step:=v_steps->v_i;
   if v_layout_step->>'id' is distinct from v_sql_step->>'id'
   or btrim(v_layout_step->>'title') is distinct from v_sql_step->>'title'
   or pg_catalog.jsonb_typeof(v_layout_step->'sections') is distinct from 'array'
   or exists(select 1 from pg_catalog.jsonb_array_elements(v_layout_step->'sections') s where pg_catalog.jsonb_typeof(s.value->'fields') is distinct from 'array') then
     raise exception 'V3 step projection mismatch' using errcode='22023';
   end if;
   select coalesce(pg_catalog.jsonb_agg(f.value order by s.n,f.n),'[]'::jsonb) into v_flat
   from pg_catalog.jsonb_array_elements(v_layout_step->'sections') with ordinality s(value,n)
   cross join lateral pg_catalog.jsonb_array_elements(s.value->'fields') with ordinality f(value,n);
   if pg_catalog.jsonb_array_length(v_flat)<>pg_catalog.jsonb_array_length(v_sql_step->'fields') then
     raise exception 'V3 field count mismatch' using errcode='22023';
   end if;
   for v_j in 0..pg_catalog.jsonb_array_length(v_flat)-1 loop
     v_layout_field:=v_flat->v_j; v_field:=v_sql_step->'fields'->v_j;
     v_key:=v_layout_field->>'key'; v_ui:=v_layout_field->>'uiType';
     v_source:=coalesce(v_layout_field->>'optionsSource','static');
     v_sql_type:=case v_ui when 'radio' then 'select' when 'searchable-select' then 'select' when 'toggle' then 'checkbox' when 'time' then 'text' when 'email' then 'text' when 'phone' then 'text' else v_ui end;
     if coalesce(v_key,'') !~ '^[a-z][a-z0-9_-]{1,63}$' or v_key in ('constructor','prototype','__proto__') or v_field_map ? v_key
     or coalesce(v_ui,'') not in ('text','textarea','number','date','time','datetime','email','phone','select','multiselect','searchable-select','radio','checkbox','toggle','file')
     or v_source not in ('static','governance_bodies','bms_users','approved_agendas')
     or v_layout_field->>'id' is distinct from v_field->>'id'
     or btrim(v_layout_field->>'label') is distinct from v_field->>'label'
     or v_layout_field->'required' is distinct from v_field->'required'
     or pg_catalog.jsonb_typeof(v_layout_field->'required') is distinct from 'boolean'
     or (case when v_source<>'static' and v_sql_type in ('select','multiselect') then 'text' else v_sql_type end) is distinct from v_field->>'type'
     then raise exception 'V3 field projection mismatch' using errcode='22023'; end if;
     if v_source='static' and v_sql_type in ('select','multiselect') and v_layout_field->'options' is distinct from v_field->'options' then
       raise exception 'V3 option projection mismatch' using errcode='22023';
     end if;
     v_field_map:=v_field_map||pg_catalog.jsonb_build_object(v_key,v_layout_field);
   end loop;
 end loop;
 -- A field depends on at most one other field in the current UI contract.
 -- Reject dangling, self-referencing and cyclic conditions before persistence.
 for v_key in select key from pg_catalog.jsonb_each(v_field_map) loop
   v_next:=v_key; v_seen:=array[]::text[];
   loop
     if v_next=any(v_seen) then raise exception 'Cyclic V3 field condition' using errcode='22023'; end if;
     v_seen:=pg_catalog.array_append(v_seen,v_next);
     v_condition:=v_field_map->v_next->'condition';
     exit when v_condition is null;
     if pg_catalog.jsonb_typeof(v_condition) is distinct from 'object'
     or coalesce(v_condition->>'operator','') not in ('equals','in','truthy')
     or coalesce(v_condition->>'fieldKey','')=''
     or not (v_field_map ? (v_condition->>'fieldKey'))
     or (v_condition->>'operator'='equals' and coalesce(pg_catalog.jsonb_typeof(v_condition->'value'),'') not in ('string','boolean'))
     or (v_condition->>'operator'='in' and pg_catalog.jsonb_typeof(v_condition->'value') is distinct from 'array') then
       raise exception 'Invalid V3 field condition' using errcode='22023';
     end if;
     v_next:=v_condition->>'fieldKey';
   end loop;
 end loop;
end $fn$;
revoke all on function convay_private.validate_meeting_template_definition(jsonb) from public,anon,authenticated;
set local lock_timeout='5s';
set local statement_timeout='60s';
select pg_catalog.pg_advisory_xact_lock(
 pg_catalog.hashtextextended('convay:sql-02:template-version-metadata:v1',0));
do $prerequisite$
begin
 if pg_catalog.to_regclass('convay_private.meeting_template_catalog') is null
   or pg_catalog.to_regclass('convay_private.meeting_template_versions') is null
   or pg_catalog.to_regprocedure('public.convay_meeting_template_manage(text,jsonb)') is null
   or pg_catalog.to_regprocedure('convay_private.validate_meeting_template_definition(jsonb)') is null then
  raise exception 'SQL-02 prerequisite schema or exact RPC signature is unavailable' using errcode='55000';
 end if;
 if exists(select 1 from information_schema.columns
   where table_schema='convay_private' and table_name='meeting_template_versions'
    and column_name in ('version_title','version_description'))
   or exists(select 1 from pg_catalog.pg_trigger
    where tgrelid=pg_catalog.to_regclass('convay_private.meeting_template_versions')
      and not tgisinternal and tgname='convay_template_version_metadata')
   or pg_catalog.to_regprocedure('convay_private.snapshot_template_version_metadata()') is not null then
  raise exception 'SQL-02 metadata objects are partially installed; inspect before proceeding' using errcode='55000';
 end if;
end $prerequisite$;
lock table convay_private.meeting_template_catalog, convay_private.meeting_template_versions in access exclusive mode;
do $guard$ begin
 if exists(select 1 from convay_private.meeting_template_versions)
   or exists(select 1 from convay_private.meeting_template_catalog
     where current_revision>0 or published_revision is not null) then
  raise exception 'Existing template revision data requires verified metadata migration' using errcode='55000';
 end if;
end $guard$;
alter table convay_private.meeting_template_versions
 add column version_title text not null check(length(btrim(version_title)) between 3 and 160),
 add column version_description text not null check(length(version_description)<=2000);
create function convay_private.snapshot_template_version_metadata()
returns trigger language plpgsql security invoker set search_path='' as $fn$
begin
 select c.title,c.description into strict new.version_title,new.version_description
 from convay_private.meeting_template_catalog c where c.id=new.template_id;
 return new;
end $fn$;
revoke all on function convay_private.snapshot_template_version_metadata() from public,anon,authenticated;
create trigger convay_template_version_metadata before insert on convay_private.meeting_template_versions
 for each row execute function convay_private.snapshot_template_version_metadata();
create or replace function convay_private.prevent_template_version_mutation()
returns trigger language plpgsql security invoker set search_path='' as $fn$
begin
 if tg_op='DELETE' then
  raise exception 'Template version deletion is forbidden' using errcode='42501';
 end if;
 if old.state<>'draft' or new.state<>'published'
   or new.definition is distinct from old.definition
   or new.version_title is distinct from old.version_title
   or new.version_description is distinct from old.version_description
   or new.template_id is distinct from old.template_id
   or new.revision is distinct from old.revision
   or new.created_by is distinct from old.created_by
   or new.created_at is distinct from old.created_at
   or new.published_at is null then
   raise exception 'A template version can only transition draft to published' using errcode='42501';
 end if;
 return new;
end $fn$;
revoke all on function convay_private.prevent_template_version_mutation() from public,anon,authenticated;

create or replace function public.convay_meeting_template_manage(
 p_action text,p_payload jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
 v_actor uuid:=auth.uid();v_root boolean:=false;v_tenant uuid;
 v_catalog convay_private.meeting_template_catalog%rowtype;
 v_source convay_private.meeting_template_catalog%rowtype;
 v_revision int;v_expected int;v_id uuid;v_source_id uuid;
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
    'source_template_id',c.source_template_id,'revision',case when v_tenant is null and not coalesce(v_root,false) then c.published_revision else c.current_revision end,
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
   select * into v_source from convay_private.meeting_template_catalog s
    where s.id=v_source_id and s.tenant_id is null
      and s.published_revision is not null;
   if not found then
    raise exception 'Published Convay starter template not found' using errcode='P0002';
   end if;
   select definition into v_definition from convay_private.meeting_template_versions v
    where v.template_id=v_source.id and v.revision=v_source.published_revision
      and v.state='published';
  else
   v_definition:=p_payload->'definition';
  end if;
  perform convay_private.validate_meeting_template_definition(v_definition);
  insert into convay_private.meeting_template_catalog(
    tenant_id,template_key,title,description,created_by,source_template_id)
   values(v_tenant,v_key,v_name,v_description,v_actor,v_source_id)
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
     'source_template_id',v_catalog.source_template_id));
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
