-- SQL-03 independent definition validation candidate. No staged-draft RPC or frontend edits.
BEGIN;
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
COMMIT;

