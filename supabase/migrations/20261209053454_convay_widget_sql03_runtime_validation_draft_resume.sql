-- Exact hosted migration 20261209053454; source replay transaction wrapper only.
-- Scoped recovery PASS: 48236722519 (empty rollback, real Auth runtime, populated forward preservation).
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
LOCK TABLE convay_private.tenants,convay_private.tenant_memberships,convay_private.company_meeting_draft_staging,convay_private.tenant_meeting_draft_receipts,convay_private.tenant_control_events,convay_private.registry_types IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.convay_entity_records IN SHARE ROW EXCLUSIVE MODE;
DO $empty_scope$
BEGIN
 IF EXISTS(SELECT 1 FROM convay_private.tenants)
 OR EXISTS(SELECT 1 FROM convay_private.tenant_memberships)
 OR EXISTS(SELECT 1 FROM convay_private.company_meeting_draft_staging)
 OR EXISTS(SELECT 1 FROM convay_private.tenant_meeting_draft_receipts)
 OR EXISTS(SELECT 1 FROM convay_private.tenant_control_events)
 OR EXISTS(SELECT 1 FROM public.convay_entity_records WHERE entity_key='bms.governance_memberships')
 THEN RAISE EXCEPTION 'Nonempty runtime scope; refuse scoped destructive recovery' USING ERRCODE='55000'; END IF;
END $empty_scope$;
DO $runtime_guard$
BEGIN
 IF EXISTS(SELECT 1 FROM convay_private.registry_types WHERE entity_key='bms.governance_memberships')
 OR EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='convay_private' AND table_name='company_meeting_draft_staging' AND column_name='wizard_step_id')
 OR to_regprocedure('convay_private.validate_meeting_template_linked_option(text,text,uuid)') IS NOT NULL
 OR to_regprocedure('convay_private.validate_staged_file_references(jsonb,uuid)') IS NOT NULL
 OR to_regprocedure('convay_private.validate_meeting_template_values(jsonb,jsonb,boolean,uuid)') IS NOT NULL
 THEN RAISE EXCEPTION 'Partial runtime schema; refuse install' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('public.convay_company_draft_lifecycle(text,uuid,jsonb)'::regprocedure)) IS DISTINCT FROM '45f57491a5635ea1bb1bce66b441828a' OR (SELECT proacl::text FROM pg_proc WHERE oid='public.convay_company_draft_lifecycle(text,uuid,jsonb)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='public.convay_company_draft_lifecycle(text,uuid,jsonb)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Runtime function fingerprint or ACL changed: public.convay_company_draft_lifecycle(text,uuid,jsonb)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('public.convay_company_meeting_drafts(text,uuid,jsonb)'::regprocedure)) IS DISTINCT FROM '0f0fb1f16dd3bb3bdb72c829976be316' OR (SELECT proacl::text FROM pg_proc WHERE oid='public.convay_company_meeting_drafts(text,uuid,jsonb)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='public.convay_company_meeting_drafts(text,uuid,jsonb)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Runtime function fingerprint or ACL changed: public.convay_company_meeting_drafts(text,uuid,jsonb)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.meeting_window(text,text,text,text)'::regprocedure)) IS DISTINCT FROM '5e766abb2347bfd541ec926fc2ae289c' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.meeting_window(text,text,text,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.meeting_window(text,text,text,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Runtime function fingerprint or ACL changed: convay_private.meeting_window(text,text,text,text)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.resolve_staged_file_reference(uuid,text,text)'::regprocedure)) IS DISTINCT FROM '4aaa91653b9788743d2bb380bd1d30a6' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.resolve_staged_file_reference(uuid,text,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.resolve_staged_file_reference(uuid,text,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Runtime function fingerprint or ACL changed: convay_private.resolve_staged_file_reference(uuid,text,text)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.validate_staged_participant_roster(jsonb,uuid,boolean)'::regprocedure)) IS DISTINCT FROM 'c49793047cd6a91c779f2fbf7cfdcf8d' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.validate_staged_participant_roster(jsonb,uuid,boolean)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.validate_staged_participant_roster(jsonb,uuid,boolean)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Runtime function fingerprint or ACL changed: convay_private.validate_staged_participant_roster(jsonb,uuid,boolean)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.validate_staged_roster_context(jsonb,uuid,jsonb,boolean)'::regprocedure)) IS DISTINCT FROM '2d161c1e55af453e6c20782dda9b242f' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.validate_staged_roster_context(jsonb,uuid,jsonb,boolean)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.validate_staged_roster_context(jsonb,uuid,jsonb,boolean)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Runtime function fingerprint or ACL changed: convay_private.validate_staged_roster_context(jsonb,uuid,jsonb,boolean)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('public.convay_read_participant_availability(uuid,uuid[],text,text,text,text,text)'::regprocedure)) IS DISTINCT FROM 'f0fd38ae267d82aa2b8e94d74904ed72' OR (SELECT proacl::text FROM pg_proc WHERE oid='public.convay_read_participant_availability(uuid,uuid[],text,text,text,text,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='public.convay_read_participant_availability(uuid,uuid[],text,text,text,text,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Runtime function fingerprint or ACL changed: public.convay_read_participant_availability(uuid,uuid[],text,text,text,text,text)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('public.convay_read_staged_file_reference(uuid,text,text)'::regprocedure)) IS DISTINCT FROM '69a8742ff1bb3b1d39b80a93ee68804c' OR (SELECT proacl::text FROM pg_proc WHERE oid='public.convay_read_staged_file_reference(uuid,text,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='public.convay_read_staged_file_reference(uuid,text,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Runtime function fingerprint or ACL changed: public.convay_read_staged_file_reference(uuid,text,text)' USING ERRCODE='55000'; END IF;
END $runtime_guard$;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('convay-sql03-template-runtime-validation'));

-- The approved frontend canonical governance registry is
-- bms.governance_memberships (UUID identity/role/quorum fields). The old
-- bms.memberships row shape remains separate; never infer identity or migrate
-- name-based records in this installation. Bind the canonical registry to the
-- existing governance permissions. Existing tenant write/activation and RLS
-- guards continue to govern all rows.
INSERT INTO convay_private.registry_types(entity_key,read_permission,create_permission,update_permission,delete_permission)
SELECT 'bms.governance_memberships',read_permission,create_permission,update_permission,delete_permission
FROM convay_private.registry_types
WHERE entity_key='bms.memberships' AND read_permission='gov_body_view'
 AND create_permission='gov_body_manage' AND update_permission='gov_body_manage'
 AND delete_permission='gov_body_manage'
ON CONFLICT(entity_key) DO NOTHING;
DO $registry$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM convay_private.registry_types WHERE entity_key='bms.governance_memberships'
  AND read_permission='gov_body_view' AND create_permission='gov_body_manage'
  AND update_permission='gov_body_manage' AND delete_permission='gov_body_manage')
 THEN RAISE EXCEPTION 'Canonical governance membership registry permission mismatch' USING ERRCODE='55000'; END IF;
END $registry$;


CREATE OR REPLACE FUNCTION convay_private.validate_meeting_template_linked_option(
 p_source text,p_option text,p_tenant_id uuid
) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $fn$
DECLARE
 v_record_id text;
 v_matches integer := 0;
BEGIN
 IF p_tenant_id IS NULL OR p_option IS NULL OR pg_catalog.btrim(p_option)='' THEN
   RAISE EXCEPTION 'Linked option unavailable' USING ERRCODE='42501';
 END IF;

 IF p_source='governance_bodies' THEN
   -- Match the UI contract: canonical id, exact Active status, and a real label.
   -- Legacy rows with NULL tenant_id are intentionally never company options.
   PERFORM 1
     FROM public.convay_entity_records r
    WHERE r.entity_key='bms.govbodies'
      AND r.tenant_id=p_tenant_id
      AND r.record_id=p_option
      AND r.payload->>'status'='Active'
      AND pg_catalog.btrim(coalesce(r.payload->>'body_name',''))<>''
    FOR SHARE OF r NOWAIT;
   IF NOT FOUND THEN
     RAISE EXCEPTION 'Active governance option unavailable' USING ERRCODE='42501';
   END IF;
   RETURN;
 ELSIF p_source='approved_agendas' THEN
   -- EntryForm currently stores the exact rendered option string, including its
   -- identifier and title. Recompute that same string from an Approved row.
   -- Lock in stable record order and reject ambiguous duplicate options.
   FOR v_record_id IN
     SELECT r.record_id
       FROM public.convay_entity_records r
      WHERE r.entity_key='bms.agenda'
        AND r.tenant_id=p_tenant_id
        AND r.payload->>'approval_status'='Approved'
        AND (coalesce(r.payload->>'agenda_id',r.payload->>'id') || ' — ' ||
             coalesce(r.payload->>'agenda_title','Untitled')) = p_option
      ORDER BY r.record_id
      FOR SHARE OF r NOWAIT
   LOOP
     v_matches := v_matches+1;
   END LOOP;
   IF v_matches<>1 THEN
     RAISE EXCEPTION 'Approved agenda option unavailable' USING ERRCODE='42501';
   END IF;
   RETURN;
 END IF;

 RAISE EXCEPTION 'Unsupported linked option source' USING ERRCODE='23514';
END $fn$;
REVOKE ALL ON FUNCTION convay_private.validate_meeting_template_linked_option(text,text,uuid)
  FROM PUBLIC,anon,authenticated;

-- SQL-04 candidate: validate the existing participant_links_json shape for a
-- staged participant field. This does not authorize canonical meeting creation.
CREATE OR REPLACE FUNCTION convay_private.validate_staged_file_references(p_value jsonb,p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $fn$
DECLARE item jsonb; canonical jsonb;
BEGIN
 IF pg_catalog.jsonb_typeof(p_value) IS DISTINCT FROM 'array' THEN
   RAISE EXCEPTION 'Canonical stored file references required' USING ERRCODE='23514';
 END IF;
 IF pg_catalog.jsonb_array_length(p_value)>5 THEN
   RAISE EXCEPTION 'Too many stored files' USING ERRCODE='23514';
 END IF;
 FOR item IN SELECT a.value FROM pg_catalog.jsonb_array_elements(p_value) a
             ORDER BY a.value->>'document_id',a.value->>'version_id' LOOP
   IF pg_catalog.jsonb_typeof(item) IS DISTINCT FROM 'object'
      OR EXISTS(SELECT 1 FROM unnest(ARRAY['document_id','version_id','content_id','storage_path','storage_version']) k
                WHERE pg_catalog.jsonb_typeof(item->k) IS DISTINCT FROM 'string')
      OR (SELECT count(*) FROM pg_catalog.jsonb_object_keys(item))<>5 THEN
     RAISE EXCEPTION 'Invalid stored file reference' USING ERRCODE='23514';
   END IF;
   canonical:=convay_private.resolve_staged_file_reference(p_tenant_id,item->>'document_id',item->>'version_id');
   IF canonical IS DISTINCT FROM item THEN
     RAISE EXCEPTION 'Stored file reference has changed' USING ERRCODE='23514';
   END IF;
 END LOOP;
 IF (SELECT count(DISTINCT a.value->>'content_id') FROM pg_catalog.jsonb_array_elements(p_value) a)
    <>pg_catalog.jsonb_array_length(p_value) THEN
   RAISE EXCEPTION 'Duplicate stored file reference' USING ERRCODE='23514';
 END IF;
END $fn$;
REVOKE ALL ON FUNCTION convay_private.validate_staged_file_references(jsonb,uuid) FROM PUBLIC,anon,authenticated;

create or replace function convay_private.validate_meeting_template_values(
 p_definition jsonb,p_values jsonb,p_partial boolean,p_tenant_id uuid
) returns void language plpgsql volatile security invoker set search_path='' as $fn$
declare
 f jsonb; s jsonb; o jsonb; x jsonb; meta jsonb; cond jsonb; other jsonb;
 map jsonb:='{}'; ids jsonb:='{}'; rules jsonb; value_text text; field_id text;
 typ text; ui text; source text; active boolean; missing boolean; k text; dep text;
 n numeric; lim numeric; member_id uuid; member_value jsonb; member_values jsonb;
 option_value jsonb; option_values jsonb;
 roster_context jsonb:='{}'; context_key text; context_id text;
begin
 if p_tenant_id is null then raise exception 'Company context required' using errcode='42501'; end if;
 perform convay_private.validate_meeting_template_definition(p_definition);
 if p_partial is null or pg_catalog.jsonb_typeof(p_values) is distinct from 'object'
 or pg_catalog.octet_length(p_values::text)>65536
 or (select count(*) from pg_catalog.jsonb_object_keys(p_values))>600 then
   raise exception 'Invalid template values' using errcode='22023';
 end if;
 if p_definition->'approvals' ? 'v3_layout' then
   for meta in select f0.value from pg_catalog.jsonb_array_elements(p_definition->'approvals'->'v3_layout'->'steps') s0
     cross join lateral pg_catalog.jsonb_array_elements(s0.value->'sections') z
     cross join lateral pg_catalog.jsonb_array_elements(z.value->'fields') f0 loop
     map:=map||pg_catalog.jsonb_build_object(meta->>'key',meta->>'id');
     ids:=ids||pg_catalog.jsonb_build_object(meta->>'id',meta);
   end loop;
 end if;
 FOREACH context_key IN ARRAY ARRAY['meeting_date','committee','chairperson','secretary','organizer','allow_proxy_attendance','proxy_cutoff_hours'] LOOP
   context_id:=coalesce(map->>context_key,context_key);
   IF EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements(p_definition->'steps') a
      CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(a.value->'fields') b WHERE b.value->>'id'=context_id) THEN
     roster_context:=roster_context||pg_catalog.jsonb_build_object(context_key,p_values->context_id);
   END IF;
 END LOOP;
 for s in select value from pg_catalog.jsonb_array_elements(p_definition->'steps') loop
  for f in select value from pg_catalog.jsonb_array_elements(s->'fields') loop
   field_id:=f->>'id'; typ:=f->>'type'; x:=p_values->field_id;
   meta:=ids->field_id; cond:=meta->'condition'; rules:=meta->'validation';
   ui:=coalesce(meta->>'uiType',typ); source:=coalesce(meta->>'optionsSource','static');
   active:=true;
   if cond is not null then
     dep:=map->>(cond->>'fieldKey'); other:=p_values->dep;
     case cond->>'operator'
      when 'equals' then active:=coalesce(other=cond->'value',false);
      when 'in' then
       if pg_catalog.jsonb_typeof(other)='array' then
        active:=exists(select 1 from pg_catalog.jsonb_array_elements(other) a
           where (cond->'value') ? (a.value#>>'{}'));
       else active:=coalesce((cond->'value') ? coalesce(other#>>'{}',''),false);
       end if;
      when 'truthy' then
       active:=case pg_catalog.jsonb_typeof(other)
        when 'array' then pg_catalog.jsonb_array_length(other)>0
        when 'boolean' then other='true'::jsonb
        when 'number' then other<>'0'::jsonb
        when 'string' then btrim(other#>>'{}')<>'' and other#>>'{}'<>'false'
        else false end;
      else raise exception 'Invalid field condition' using errcode='22023';
     end case;
   end if;
   missing:=x is null or x='null'::jsonb or x='[]'::jsonb
       or (pg_catalog.jsonb_typeof(x)='string' and btrim(x#>>'{}')='');
   if active and not p_partial and coalesce((f->>'required')::boolean,false) and missing
     then
     raise exception 'Required template field not supplied: %',field_id using errcode='23514';
   end if;
   if x is null or x='null'::jsonb then continue; end if;
   -- Resolve dynamic company users by exact authoritative membership, never display label.
   -- This private function is called only after the RPC locks the actor's current
   -- tenant-admin authorization. Lock target membership/profile against revocation.
   if source='bms_users' then
     -- EntryForm clears single selections to an empty string. A partial or
     -- optional draft may retain that value, but malformed scalar/array shapes
     -- must still fail and the full required check above remains authoritative.
     if ui='multiselect' then
       if pg_catalog.jsonb_typeof(x) is distinct from 'array' or pg_catalog.jsonb_array_length(x)>30 then
         raise exception 'Invalid company user selection' using errcode='22023';
       end if;
       member_values:=x;
     elsif ui in ('select','searchable-select','radio')
       and pg_catalog.jsonb_typeof(x)='string' then
       if missing then continue; end if;
       member_values:=pg_catalog.jsonb_build_array(x);
     else raise exception 'Invalid dynamic user widget' using errcode='22023';
     end if;
     if active and not missing and coalesce(rules->>'pattern','')<>'' then
       raise exception 'Custom regex requires certified cross-runtime validation' using errcode='23514';
     end if;
     if (select count(distinct a.value) from pg_catalog.jsonb_array_elements(member_values) a)<>pg_catalog.jsonb_array_length(member_values) then
       raise exception 'Duplicate company user selection' using errcode='22023';
     end if;
     -- Deterministic row locking prevents reversed multi-selection lock order.
     for member_value in select value from pg_catalog.jsonb_array_elements(member_values) order by value loop
       if pg_catalog.jsonb_typeof(member_value) is distinct from 'string' or
         (member_value#>>'{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
         raise exception 'Canonical company user ID required' using errcode='22023';
       end if;
       member_id:=(member_value#>>'{}')::uuid;
       perform 1 from convay_private.tenant_memberships m
         join public.user_profiles p on p.user_id=m.user_id
         where m.tenant_id=p_tenant_id and m.user_id=member_id
           and m.membership_state='active' and m.revoked_at is null and p.account_status='active'
         for share of m,p nowait;
       if not found then raise exception 'Company user selection unavailable' using errcode='42501'; end if;
     end loop;
     continue;
   end if;
   -- Validate every selected dynamic option against the exact tenant-owned
   -- registry row. The frontend's choice list is not an authorization boundary.
   if source in ('governance_bodies','approved_agendas') then
     if ui='multiselect' then
       if pg_catalog.jsonb_typeof(x) is distinct from 'array'
          or pg_catalog.jsonb_array_length(x)>30 then
         raise exception 'Invalid linked option selection' using errcode='22023';
       end if;
       option_values:=x;
     elsif ui in ('select','searchable-select','radio')
       and pg_catalog.jsonb_typeof(x)='string' then
       if missing then continue; end if;
       option_values:=pg_catalog.jsonb_build_array(x);
     else
       raise exception 'Invalid linked option widget' using errcode='22023';
     end if;
     if active and not missing and coalesce(rules->>'pattern','')<>'' then
       raise exception 'Custom regex requires certified cross-runtime validation' using errcode='23514';
     end if;
     if exists(
       select 1 from pg_catalog.jsonb_array_elements(option_values) a
        where pg_catalog.jsonb_typeof(a.value) is distinct from 'string'
           or pg_catalog.btrim(a.value#>>'{}')=''
     ) or (select count(distinct a.value)
             from pg_catalog.jsonb_array_elements(option_values) a)
           <> pg_catalog.jsonb_array_length(option_values) then
       raise exception 'Invalid or duplicate linked option' using errcode='22023';
     end if;
     -- Stable option order plus row locks make revocation/state changes serialize
     -- with the staged write and prevent reversed multi-select lock ordering.
     for option_value in
       select a.value from pg_catalog.jsonb_array_elements(option_values) a
        order by a.value#>>'{}'
     loop
       perform convay_private.validate_meeting_template_linked_option(
         source,option_value#>>'{}',p_tenant_id);
     end loop;
     continue;
   end if;
   -- The staged roster retains the existing serialized selector shape. Labels
   -- and source metadata do not grant authority; membership is checked above.
   if source='static' and typ='participants' then
     perform convay_private.validate_staged_participant_roster(x,p_tenant_id,
       active and not p_partial and (coalesce((f->>'required')::boolean,false) or not missing));
     perform convay_private.validate_staged_roster_context(x,p_tenant_id,roster_context,
       active and not p_partial and (coalesce((f->>'required')::boolean,false) or not missing));
     continue;
   end if;
   if source='static' and typ='file' then
     if active and not missing and coalesce(rules->>'pattern','')<>'' then
       raise exception 'Custom regex requires certified cross-runtime validation' using errcode='23514';
     end if;
     perform convay_private.validate_staged_file_references(x,p_tenant_id);
     continue;
   end if;
   -- Never accept a fake linked record for an uncertified source.
   if source<>'static' or typ in ('file','participants','agenda') then
     raise exception 'Linked field type requires certified integration: %',field_id using errcode='23514';
   end if;
   if typ in ('text','textarea','date','datetime','meeting_room','resolution','select') then
     if pg_catalog.jsonb_typeof(x) is distinct from 'string' or length(x#>>'{}')>5000 then
       raise exception 'Invalid text field: %',field_id using errcode='22023';
     end if;
     value_text:=x#>>'{}';
     if typ='select' and not missing and not coalesce((f->'options') ? value_text,false) then
       raise exception 'Invalid selected option: %',field_id using errcode='22023';
     end if;
     if not missing then
       if typ='date' then
        if value_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid date' using errcode='22023'; end if;
        begin perform value_text::date; exception when datetime_field_overflow or invalid_datetime_format then raise exception 'Invalid date' using errcode='22023'; end;
       elsif typ='datetime' then
        if value_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$' then raise exception 'Invalid local datetime' using errcode='22023'; end if;
        begin perform value_text::timestamp; exception when datetime_field_overflow or invalid_datetime_format then raise exception 'Invalid datetime' using errcode='22023'; end;
       elsif ui='time' and value_text !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then raise exception 'Invalid clock time' using errcode='22023';
       elsif ui='email' and btrim(value_text) !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then raise exception 'Invalid email' using errcode='22023';
       end if;
     end if;
     if active and not missing then
       if rules ? 'minLength' and length(btrim(value_text))<(rules->>'minLength')::numeric
       or rules ? 'maxLength' and length(btrim(value_text))>(rules->>'maxLength')::numeric then
         raise exception 'Invalid text length: %',field_id using errcode='22023';
       end if;
     end if;
   elsif typ in ('number','duration','quorum') then
     if pg_catalog.jsonb_typeof(x) is distinct from 'number' then raise exception 'Invalid numeric field: %',field_id using errcode='22023'; end if;
     n:=(x#>>'{}')::numeric;
     if abs(n)>1000000000000 or (active and ((rules ? 'min' and n<(rules->>'min')::numeric) or (rules ? 'max' and n>(rules->>'max')::numeric))) then
       raise exception 'Numeric field out of range: %',field_id using errcode='22023';
     end if;
   elsif typ='multiselect' then
     if pg_catalog.jsonb_typeof(x) is distinct from 'array' or pg_catalog.jsonb_array_length(x)>30 then raise exception 'Invalid multiselect' using errcode='22023'; end if;
     if exists(select 1 from pg_catalog.jsonb_array_elements(x) a where pg_catalog.jsonb_typeof(a.value) is distinct from 'string' or not coalesce((f->'options') ? (a.value#>>'{}'),false))
       or (select count(distinct a.value) from pg_catalog.jsonb_array_elements(x) a)<>pg_catalog.jsonb_array_length(x) then raise exception 'Invalid multiselect option' using errcode='22023'; end if;
   elsif typ='checkbox' then
     if pg_catalog.jsonb_typeof(x) is distinct from 'boolean' then raise exception 'Invalid checkbox' using errcode='22023'; end if;
   else raise exception 'Uncertified field type' using errcode='23514';
   end if;
   if active and not missing and coalesce(rules->>'pattern','')<>'' then
      raise exception 'Custom regex requires certified cross-runtime validation' using errcode='23514';
   end if;
  end loop;
 end loop;
 for k in select key from pg_catalog.jsonb_each(p_values) loop
   if not exists(select 1 from pg_catalog.jsonb_array_elements(p_definition->'steps') a
     cross join lateral pg_catalog.jsonb_array_elements(a.value->'fields') b where b.value->>'id'=k) then
      raise exception 'Unknown template field: %',k using errcode='22023';
   end if;
 end loop;
end $fn$;
revoke all on function convay_private.validate_meeting_template_values(jsonb,jsonb,boolean,uuid) from public,anon,authenticated;


-- Composed SQL-only reconciliation of PR #312 at 77616b52aad1ab931659a1b733d2d617c6af9d4f.
-- Keep its authorization locks, request receipts and partial-step semantics. Do not independently promote its old RPC bodies after this candidate.
-- PHASE 2 MT-03/04/11/12/13/14/27 + AD-10. DISPOSABLE CANDIDATE ONLY.
-- Derived from exact hosted migration bodies 09befc9dd2c49871286aa483f005e4b714071095, 952a5f31e628978cd8d6dacbeba35765ef7c4d99.
-- Not in migrations. Do not activate until WS0 verifies native recovery and approves
-- promotion to a new migration. No meeting creation/scheduling/media/linked data.
-- Existing calls without progress metadata retain full validation and receipt intent.
ALTER TABLE convay_private.company_meeting_draft_staging
  ADD COLUMN IF NOT EXISTS wizard_step_id text;
-- IF NOT EXISTS skips every column clause when a partial prior attempt already
-- created the column. Reconcile its type and our named, validated constraint
-- explicitly so a partial schema cannot silently omit the invariant.
DO $schema$
DECLARE
  v_type oid;
  v_constraint oid;
  v_validated boolean;
  v_definition text;
BEGIN
  SELECT a.atttypid INTO v_type
  FROM pg_catalog.pg_attribute a
  WHERE a.attrelid='convay_private.company_meeting_draft_staging'::regclass
    AND a.attname='wizard_step_id' AND NOT a.attisdropped;
  IF v_type IS DISTINCT FROM 'text'::regtype THEN
    RAISE EXCEPTION 'Existing wizard_step_id column has an unexpected type';
  END IF;

  SELECT c.oid,c.convalidated,
    pg_catalog.regexp_replace(pg_catalog.pg_get_constraintdef(c.oid), '[[:space:]()]', '', 'g')
    INTO v_constraint,v_validated,v_definition
  FROM pg_catalog.pg_constraint c
  WHERE c.conrelid='convay_private.company_meeting_draft_staging'::regclass
    AND c.conname='company_meeting_draft_staging_wizard_step_id_format_ck';

  IF v_constraint IS NULL THEN
    ALTER TABLE convay_private.company_meeting_draft_staging
      ADD CONSTRAINT company_meeting_draft_staging_wizard_step_id_format_ck
      CHECK (wizard_step_id IS NULL OR wizard_step_id ~ '^[a-z][a-z0-9_-]{1,63}$');
    SELECT c.oid,c.convalidated,
      pg_catalog.regexp_replace(pg_catalog.pg_get_constraintdef(c.oid), '[[:space:]()]', '', 'g')
      INTO v_constraint,v_validated,v_definition
    FROM pg_catalog.pg_constraint c
    WHERE c.conrelid='convay_private.company_meeting_draft_staging'::regclass
      AND c.conname='company_meeting_draft_staging_wizard_step_id_format_ck';
  END IF;

  IF v_definition NOT IN (
    'CHECKwizard_step_idISNULLORwizard_step_id~''^[a-z][a-z0-9_-]{1,63}$''::text',
    'CHECKwizard_step_idISNULLORwizard_step_id~''^[a-z][a-z0-9_-]{1,63}$'''
  ) THEN
    RAISE EXCEPTION 'Existing wizard_step_id constraint does not match the required invariant';
  END IF;
  IF NOT v_validated THEN
    ALTER TABLE convay_private.company_meeting_draft_staging
      VALIDATE CONSTRAINT company_meeting_draft_staging_wizard_step_id_format_ck;
  END IF;
END
$schema$;
CREATE OR REPLACE FUNCTION public.convay_company_meeting_drafts(
  p_action text, p_tenant_id uuid, p_payload jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_actor uuid := auth.uid();
  v_tenant_role text;
  v_catalog convay_private.meeting_template_catalog%ROWTYPE;
  v_definition jsonb;
  v_values jsonb;
  v_field jsonb;
  v_step jsonb;
  v_field_id text;
  v_field_type text;
  v_value jsonb;
  v_option jsonb;
  v_key text;
  v_title text;
  v_revision integer;
  v_request_id uuid;
  v_template_id uuid;
  v_record_id text;
  v_intent jsonb;
  v_receipt jsonb;
  v_existing convay_private.tenant_meeting_draft_receipts%ROWTYPE;
  v_draft convay_private.company_meeting_draft_staging%ROWTYPE;
  v_has_field boolean;
  v_field_count integer := 0;
  v_step_id text;
  v_partial boolean := false;
  v_progress boolean := false;
BEGIN
  IF v_actor IS NULL OR p_tenant_id IS NULL
     OR coalesce(p_action,'') NOT IN ('list','read','create') THEN
    RAISE EXCEPTION 'Verified company administration required' USING ERRCODE='42501';
  END IF;
  -- No implicit platform root bypass: every actor needs their own active,
  -- currently verified administrator membership in the exact company.
  SELECT m.membership_role INTO v_tenant_role
  FROM convay_private.tenant_memberships m
  JOIN convay_private.tenants t ON t.id=m.tenant_id
  JOIN public.user_profiles p ON p.user_id=m.user_id
  WHERE m.tenant_id=p_tenant_id AND m.user_id=v_actor
    AND m.membership_role='tenant_admin'
    AND m.membership_state='active' AND m.revoked_at IS NULL
    AND t.lifecycle_state IN ('provisioning','active')
    AND p.account_status='active'
  FOR SHARE OF m,t,p NOWAIT;
  IF v_tenant_role IS DISTINCT FROM 'tenant_admin' THEN
    RAISE EXCEPTION 'Active company Super Admin membership required'
      USING ERRCODE='42501';
  END IF;
  IF p_action='list' THEN
    RETURN pg_catalog.jsonb_build_object('tenant_id',p_tenant_id,'drafts',COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'draft_id',m.draft_id,
        'title',m.title,
        'template_id',m.template_id,
        'template_revision',m.template_revision,
        'status','Staged Draft',
        'created_at',m.created_at,'wizard_step_id',m.wizard_step_id
      ) ORDER BY m.created_at DESC)
      FROM (
        SELECT * FROM convay_private.company_meeting_draft_staging x
        WHERE x.tenant_id=p_tenant_id
        ORDER BY x.created_at DESC LIMIT 100
      ) m
    ),'[]'::jsonb),'meeting_activation_enabled',false);
  END IF;
  IF p_action='read' THEN
    v_record_id:=NULLIF(pg_catalog.btrim(p_payload->>'draft_id'),'');
    SELECT * INTO v_draft FROM convay_private.company_meeting_draft_staging m
    WHERE m.draft_id=v_record_id AND m.tenant_id=p_tenant_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Company meeting staging draft not found' USING ERRCODE='P0002'; END IF;
    RETURN pg_catalog.jsonb_build_object('tenant_id',p_tenant_id,
      'draft',pg_catalog.jsonb_build_object(
        'draft_id',v_draft.draft_id,'title',v_draft.title,
        'template_id',v_draft.template_id,'template_revision',v_draft.template_revision,
        'definition',v_draft.definition,'values',v_draft.values_json,
        'created_at',v_draft.created_at,'status','Staged Draft','wizard_step_id',v_draft.wizard_step_id),
      'meeting_activation_enabled',false);
  END IF;
  IF p_payload IS NULL OR pg_catalog.jsonb_typeof(p_payload)<>'object' THEN
    RAISE EXCEPTION 'Meeting draft payload must be an object' USING ERRCODE='22023';
  END IF;
  v_request_id:=(p_payload->>'request_id')::uuid;
  v_template_id:=(p_payload->>'template_id')::uuid;
  v_revision:=(p_payload->>'template_revision')::integer;
  v_title:=pg_catalog.btrim(COALESCE(p_payload->>'meeting_title',''));
  v_values:=p_payload->'values';
  v_progress := p_payload ? 'wizard_step_id' OR p_payload ? 'partial_save';
  IF v_progress THEN
    IF pg_catalog.jsonb_typeof(p_payload->'wizard_step_id') IS DISTINCT FROM 'string'
       OR pg_catalog.jsonb_typeof(p_payload->'partial_save') IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION 'Wizard step and partial save flag are required together' USING ERRCODE='22023';
    END IF;
    v_step_id := p_payload->>'wizard_step_id';
    v_partial := (p_payload->>'partial_save')::boolean;
  END IF;
  IF v_request_id IS NULL OR v_template_id IS NULL OR v_revision IS NULL
    OR v_revision<1 OR pg_catalog.length(v_title) NOT BETWEEN 3 AND 160
    OR pg_catalog.jsonb_typeof(v_values) IS DISTINCT FROM 'object'
    OR pg_catalog.octet_length(v_values::text)>65536
    OR (SELECT COUNT(*) FROM pg_catalog.jsonb_object_keys(v_values))>600 THEN
    RAISE EXCEPTION 'Invalid company meeting draft request' USING ERRCODE='22023';
  END IF;

  -- Serialized idempotency, not a client-supplied meeting identity.
  v_intent:=pg_catalog.jsonb_build_object(
    'template_id',v_template_id,'revision',v_revision,'title',v_title,'values',v_values);
  IF v_progress THEN
    v_intent:=v_intent||pg_catalog.jsonb_build_object('wizard_step_id',v_step_id,'partial_save',v_partial);
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('convay-company-meeting-draft:'||v_actor||':'||v_request_id));
  SELECT * INTO v_existing FROM convay_private.tenant_meeting_draft_receipts r
    WHERE r.tenant_id=p_tenant_id AND r.actor_id=v_actor
      AND r.request_id=v_request_id;
  IF FOUND THEN
    IF v_existing.intent IS DISTINCT FROM v_intent THEN
      RAISE EXCEPTION 'Draft request ID reused with changed input' USING ERRCODE='23505';
    END IF;
    RETURN v_existing.receipt;
  END IF;

  SELECT * INTO v_catalog FROM convay_private.meeting_template_catalog c
  WHERE c.id=v_template_id AND c.tenant_id=p_tenant_id
    AND c.published_revision=v_revision;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A published template in the same company is required'
      USING ERRCODE='42501';
  END IF;
  SELECT v.definition INTO v_definition
    FROM convay_private.meeting_template_versions v
    WHERE v.template_id=v_template_id AND v.revision=v_revision
      AND v.state='published';
  IF NOT FOUND OR pg_catalog.jsonb_typeof(v_definition->'steps')<>'array' THEN
    RAISE EXCEPTION 'Published template version is unavailable' USING ERRCODE='P0002';
  END IF;

  IF v_progress AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_array_elements(v_definition->'steps') s
    WHERE s.value->>'id'=v_step_id
  ) THEN
    RAISE EXCEPTION 'Wizard step is not in the immutable template' USING ERRCODE='22023';
  END IF;

  PERFORM convay_private.validate_meeting_template_values(v_definition,v_values,v_partial,p_tenant_id);

  v_record_id:='DRAFT-'||pg_catalog.upper(pg_catalog.left(
    pg_catalog.replace(pg_catalog.gen_random_uuid()::text,'-',''),20));
  INSERT INTO convay_private.company_meeting_draft_staging(
    draft_id,tenant_id,template_id,template_revision,title,definition,values_json,created_by,wizard_step_id)
  VALUES (v_record_id,p_tenant_id,v_template_id,v_revision,v_title,v_definition,v_values,v_actor,v_step_id);
  SELECT * INTO v_draft FROM convay_private.company_meeting_draft_staging m
  WHERE m.draft_id=v_record_id AND m.tenant_id=p_tenant_id;
  IF NOT FOUND OR v_draft.template_id IS DISTINCT FROM v_template_id
    OR v_draft.template_revision IS DISTINCT FROM v_revision
    OR v_draft.definition IS DISTINCT FROM v_definition
    OR v_draft.values_json IS DISTINCT FROM v_values
    OR v_draft.wizard_step_id IS DISTINCT FROM v_step_id THEN
    RAISE EXCEPTION 'SQL staged meeting draft readback mismatch' USING ERRCODE='P0002';
  END IF;
  v_receipt:=pg_catalog.jsonb_build_object(
    'tenant_id',p_tenant_id,'draft_id',v_record_id,
    'template_id',v_template_id,'template_revision',v_revision,
    'request_id',v_request_id,'status','Staged Draft','meeting_activation_enabled',false);
  IF v_progress THEN
    v_receipt:=v_receipt||pg_catalog.jsonb_build_object('wizard_step_id',v_step_id);
    INSERT INTO convay_private.tenant_control_events(tenant_id,actor_id,request_id,action,details)
    VALUES(p_tenant_id,v_actor,v_request_id,'company_meeting_draft_created',
      pg_catalog.jsonb_build_object('draft_id',v_record_id,'template_id',v_template_id,'template_revision',v_revision,'wizard_step_id',v_step_id,'partial_save',v_partial));
  END IF;
  INSERT INTO convay_private.tenant_meeting_draft_receipts(
    tenant_id,actor_id,request_id,intent,receipt
  ) VALUES (p_tenant_id,v_actor,v_request_id,v_intent,v_receipt);
  RETURN v_receipt;
END $fn$;
REVOKE ALL ON FUNCTION public.convay_company_meeting_drafts(text,uuid,jsonb)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_company_meeting_drafts(text,uuid,jsonb)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.convay_company_draft_lifecycle(
 p_action text, p_tenant_id uuid, p_payload jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
 v_actor uuid := auth.uid();
 v_draft convay_private.company_meeting_draft_staging%ROWTYPE;
 v_prior convay_private.tenant_meeting_draft_receipts%ROWTYPE;
 v_id text;
 v_expected integer;
 v_request uuid;
 v_title text;
 v_values jsonb;
 v_intent jsonb;
 v_receipt jsonb;
 v_field jsonb;
 v_step jsonb;
 v_value jsonb;
 v_option jsonb;
 v_field_id text;
 v_type text;
 v_key text;
 v_fields integer := 0;
 v_audit_id bigint;
 v_found boolean;
  v_step_id text;
  v_partial boolean := false;
  v_progress boolean := false;
BEGIN
 IF v_actor IS NULL OR p_tenant_id IS NULL OR
    coalesce(p_action,'') NOT IN ('list','read','update','discard') THEN
   RAISE EXCEPTION 'A verified company draft action is required' USING ERRCODE='42501';
 END IF;
 -- Never accept a client-declared company role. A platform root user must
 -- also have explicit current membership in the exact company.
 -- Serialize authority with membership revocation, company suspension and
 -- profile status writers. NOWAIT is a retryable fail-closed boundary.
 PERFORM 1 FROM convay_private.tenant_memberships m
   JOIN convay_private.tenants t ON t.id=m.tenant_id
   JOIN public.user_profiles p ON p.user_id=m.user_id
   WHERE m.user_id=v_actor AND m.tenant_id=p_tenant_id
     AND m.membership_role='tenant_admin'
     AND m.membership_state='active' AND m.revoked_at IS NULL
     AND p.account_status='active'
     AND t.lifecycle_state IN ('provisioning','active')
 FOR SHARE OF m,t,p NOWAIT;
 IF NOT FOUND THEN
   RAISE EXCEPTION 'Active company Super Admin membership required' USING ERRCODE='42501';
 END IF;
 IF p_action='list' THEN
   RETURN pg_catalog.jsonb_build_object(
     'tenant_id',p_tenant_id,'meeting_activation_enabled',false,'draft_progress_supported',true,
     'drafts',COALESCE((
       SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
         'draft_id',q.draft_id,'title',q.title,'template_id',q.template_id,
         'template_revision',q.template_revision,'status','Staged Draft',
         'created_at',q.created_at,'updated_at',q.updated_at,
         'edit_revision',q.edit_revision,'wizard_step_id',q.wizard_step_id
       ) ORDER BY q.updated_at DESC) FROM (
         SELECT * FROM convay_private.company_meeting_draft_staging d
         WHERE d.tenant_id=p_tenant_id ORDER BY d.updated_at DESC LIMIT 100
       ) q
     ),'[]'::jsonb)
   );
 END IF;
 IF p_payload IS NULL OR pg_catalog.jsonb_typeof(p_payload)<>'object' THEN
   RAISE EXCEPTION 'A valid staged draft request is required' USING ERRCODE='22023';
 END IF;
 v_id:=p_payload->>'draft_id';
 IF v_id IS NULL OR v_id !~ '^DRAFT-[A-F0-9]{20}$' THEN
   RAISE EXCEPTION 'A valid SQL staged draft ID is required' USING ERRCODE='22023';
 END IF;
 IF p_action='read' THEN
   SELECT * INTO v_draft FROM convay_private.company_meeting_draft_staging d
     WHERE d.tenant_id=p_tenant_id AND d.draft_id=v_id;
   IF NOT FOUND THEN RAISE EXCEPTION 'Staged company draft not found' USING ERRCODE='P0002'; END IF;
   RETURN pg_catalog.jsonb_build_object('tenant_id',p_tenant_id,
     'meeting_activation_enabled',false,'draft',pg_catalog.jsonb_build_object(
       'draft_id',v_draft.draft_id,'title',v_draft.title,
       'template_id',v_draft.template_id,'template_revision',v_draft.template_revision,
       'definition',v_draft.definition,'values',v_draft.values_json,
       'created_at',v_draft.created_at,'updated_at',v_draft.updated_at,
       'edit_revision',v_draft.edit_revision,'status','Staged Draft','wizard_step_id',v_draft.wizard_step_id));
 END IF;
 v_request:=(p_payload->>'request_id')::uuid;
 v_expected:=(p_payload->>'expected_revision')::integer;
 IF v_request IS NULL OR v_expected IS NULL OR v_expected < 1 THEN
   RAISE EXCEPTION 'Draft request ID and revision are required' USING ERRCODE='22023';
 END IF;
 v_title:=pg_catalog.btrim(COALESCE(p_payload->>'meeting_title',''));
 v_values:=p_payload->'values';
 IF p_action='update' THEN
  v_progress := p_payload ? 'wizard_step_id' OR p_payload ? 'partial_save';
  IF v_progress THEN
    IF pg_catalog.jsonb_typeof(p_payload->'wizard_step_id') IS DISTINCT FROM 'string'
       OR pg_catalog.jsonb_typeof(p_payload->'partial_save') IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION 'Wizard step and partial save flag are required together' USING ERRCODE='22023';
    END IF;
    v_step_id := p_payload->>'wizard_step_id';
    v_partial := (p_payload->>'partial_save')::boolean;
  END IF;
 END IF;
 IF p_action='update' AND (
   pg_catalog.length(v_title) NOT BETWEEN 3 AND 160
   OR pg_catalog.jsonb_typeof(v_values) IS DISTINCT FROM 'object'
   OR pg_catalog.octet_length(v_values::text)>65536
   OR (SELECT count(*) FROM pg_catalog.jsonb_object_keys(v_values))>600
 ) THEN
   RAISE EXCEPTION 'Invalid revised company draft data' USING ERRCODE='22023';
 END IF;
 v_intent:=pg_catalog.jsonb_build_object(
   'action',p_action,'draft_id',v_id,'expected_revision',v_expected,
   'title',CASE WHEN p_action='update' THEN v_title ELSE NULL END,
   'values',CASE WHEN p_action='update' THEN v_values ELSE NULL END
 );
  IF v_progress THEN
    v_intent:=v_intent||pg_catalog.jsonb_build_object('wizard_step_id',v_step_id,'partial_save',v_partial);
  END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(
   pg_catalog.hashtext('convay-company-draft-transition:'||v_actor||':'||v_request));
 SELECT * INTO v_prior FROM convay_private.tenant_meeting_draft_receipts r
   WHERE r.tenant_id=p_tenant_id AND r.actor_id=v_actor
      AND r.request_id=v_request FOR UPDATE;
 IF FOUND THEN
   IF v_prior.intent IS DISTINCT FROM v_intent THEN
     RAISE EXCEPTION 'Draft request ID reused with different intent'
       USING ERRCODE='23505';
   END IF;
   RETURN v_prior.receipt;
 END IF;
 SELECT * INTO v_draft FROM convay_private.company_meeting_draft_staging d
   WHERE d.tenant_id=p_tenant_id AND d.draft_id=v_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Staged company draft not found' USING ERRCODE='P0002'; END IF;
 IF v_draft.edit_revision<>v_expected THEN
   RAISE EXCEPTION 'Draft changed since you opened it. Reload the SQL snapshot.'
     USING ERRCODE='40001';
 END IF;
 IF p_action='update' THEN
   -- Validate only against the original immutable SQL-published snapshot.
   -- New template versions never silently change a saved draft.
   IF pg_catalog.jsonb_typeof(v_draft.definition->'steps') IS DISTINCT FROM 'array' THEN
     RAISE EXCEPTION 'Published template snapshot is invalid' USING ERRCODE='23514';
   END IF;
  IF v_progress AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_array_elements(v_draft.definition->'steps') s
    WHERE s.value->>'id'=v_step_id
  ) THEN
    RAISE EXCEPTION 'Wizard step is not in the immutable template' USING ERRCODE='22023';
  END IF;
   PERFORM convay_private.validate_meeting_template_values(v_draft.definition,v_values,v_partial,p_tenant_id);
   UPDATE convay_private.company_meeting_draft_staging d
      SET title=v_title,values_json=v_values,edit_revision=d.edit_revision+1,
          updated_at=pg_catalog.clock_timestamp(),
          wizard_step_id=CASE WHEN v_progress THEN v_step_id ELSE d.wizard_step_id END
     WHERE d.tenant_id=p_tenant_id AND d.draft_id=v_id
     RETURNING * INTO v_draft;
 ELSE
   DELETE FROM convay_private.company_meeting_draft_staging d
     WHERE d.tenant_id=p_tenant_id AND d.draft_id=v_id;
 END IF;
 INSERT INTO convay_private.tenant_control_events(
   tenant_id,actor_id,request_id,action,target_user_id,details
 ) VALUES(p_tenant_id,v_actor,v_request,
   CASE WHEN p_action='update' THEN 'company_meeting_draft_updated'
        ELSE 'company_meeting_draft_discarded' END,NULL,
   pg_catalog.jsonb_build_object('draft_id',v_id,'template_id',v_draft.template_id,
     'template_revision',v_draft.template_revision,'revision',v_expected,
     'wizard_step_id',v_draft.wizard_step_id,'partial_save',v_partial))
 RETURNING id INTO v_audit_id;
 v_receipt:=pg_catalog.jsonb_build_object('tenant_id',p_tenant_id,
   'draft_id',v_id,'template_id',v_draft.template_id,
   'template_revision',v_draft.template_revision,'request_id',v_request,
   'action',p_action,'audit_event_id',v_audit_id,
   'edit_revision',CASE WHEN p_action='update' THEN v_expected+1 ELSE v_expected END,
   'status',CASE WHEN p_action='update' THEN 'Staged Draft' ELSE 'Discarded' END,
   'meeting_activation_enabled',false);
 IF v_progress THEN
   v_receipt:=v_receipt||pg_catalog.jsonb_build_object('wizard_step_id',v_draft.wizard_step_id);
 END IF;
 INSERT INTO convay_private.tenant_meeting_draft_receipts(
   tenant_id,actor_id,request_id,intent,receipt
 ) VALUES(p_tenant_id,v_actor,v_request,v_intent,v_receipt);
 RETURN v_receipt;
END $fn$;
REVOKE ALL ON FUNCTION public.convay_company_draft_lifecycle(text,uuid,jsonb)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_company_draft_lifecycle(text,uuid,jsonb)
  TO authenticated;
REVOKE ALL ON FUNCTION convay_private.validate_meeting_template_linked_option(text,text,uuid), convay_private.validate_staged_file_references(jsonb,uuid), convay_private.validate_meeting_template_values(jsonb,jsonb,boolean,uuid) FROM PUBLIC,anon,authenticated,service_role;
DO $acl$
DECLARE f regprocedure;
BEGIN
 FOREACH f IN ARRAY ARRAY['convay_private.validate_meeting_template_linked_option(text,text,uuid)'::regprocedure,'convay_private.validate_staged_file_references(jsonb,uuid)'::regprocedure,'convay_private.validate_meeting_template_values(jsonb,jsonb,boolean,uuid)'::regprocedure] LOOP
 IF has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('authenticated',f,'EXECUTE') OR has_function_privilege('service_role',f,'EXECUTE') THEN RAISE EXCEPTION 'New private helper ACL mismatch'; END IF;
 END LOOP;
 FOREACH f IN ARRAY ARRAY['public.convay_company_draft_lifecycle(text,uuid,jsonb)'::regprocedure,'public.convay_company_meeting_drafts(text,uuid,jsonb)'::regprocedure] LOOP
 IF has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('service_role',f,'EXECUTE') OR NOT has_function_privilege('authenticated',f,'EXECUTE') THEN RAISE EXCEPTION 'Draft RPC ACL mismatch'; END IF;
 END LOOP;
END $acl$;

NOTIFY pgrst,'reload schema';
COMMIT;
