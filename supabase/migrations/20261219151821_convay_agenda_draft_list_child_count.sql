-- Include the maker-scoped child count in the draft register.
-- Phase 1 register for the authenticated maker's own active Studio drafts.
-- The response is a list projection; draft_read still authorizes the full tree.
CREATE OR REPLACE FUNCTION convay_private.studio_list_active_drafts(p_tenant uuid,p_args jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE
 actor uuid:=convay_private.studio_require_maker(p_tenant);
 query text; page_size int; page_offset int; result jsonb;
BEGIN
 IF (p_args->>'query' IS NOT NULL AND jsonb_typeof(p_args->'query') IS DISTINCT FROM 'string')
 OR (p_args->>'limit' IS NOT NULL AND (jsonb_typeof(p_args->'limit') IS DISTINCT FROM 'number' OR p_args->>'limit' !~ '^[1-9][0-9]{0,2}$'))
 OR (p_args->>'offset' IS NOT NULL AND (jsonb_typeof(p_args->'offset') IS DISTINCT FROM 'number' OR p_args->>'offset' !~ '^(0|[1-9][0-9]{0,8})$'))
 THEN RAISE EXCEPTION 'Invalid draft register query' USING ERRCODE='22023'; END IF;
 query:=lower(convay_private.studio_js_trim(p_args->>'query'));
 page_size:=COALESCE((p_args->>'limit')::int,20);
 page_offset:=COALESCE((p_args->>'offset')::int,0);
 IF length(query)>180 OR page_size>100
 THEN RAISE EXCEPTION 'Invalid draft register page' USING ERRCODE='22023'; END IF;
 WITH scoped AS (
  SELECT v.root_id,v.version_no,v.revision::text AS revision,e.payload->>'agenda_title' AS title,
   e.payload->>'agenda_reference' AS reference,COALESCE(last_event.occurred_at,v.created_at) AS updated_at
  FROM convay_private.studio_versions v
  JOIN public.convay_entity_records e ON e.entity_key='bms.agenda' AND e.record_id=v.root_id AND e.tenant_id=v.tenant_id
  LEFT JOIN LATERAL (
   SELECT ev.occurred_at FROM convay_private.studio_events ev
   WHERE ev.tenant_id=v.tenant_id AND ev.root_id=v.root_id AND ev.version_no=v.version_no
   ORDER BY ev.occurred_at DESC LIMIT 1
  ) last_event ON true
  WHERE v.tenant_id=p_tenant AND v.created_by=actor AND v.state='Draft' AND v.archived_at IS NULL
   AND e.created_by=actor AND e.payload->>'studio_root_id'=v.root_id AND e.payload->>'id'=v.root_id
   AND e.payload->>'studio_version_no'=v.version_no::text AND e.payload->>'approval_status'='Draft'
   AND NULLIF(e.payload->>'parent_agenda_id','') IS NULL AND NULLIF(e.payload->>'archived_at','') IS NULL
   AND (query='' OR strpos(lower(e.payload->>'agenda_title'),query)>0 OR strpos(lower(e.payload->>'agenda_reference'),query)>0)
 ), page AS (
  SELECT * FROM scoped ORDER BY updated_at DESC,root_id COLLATE "C" LIMIT page_size OFFSET page_offset
 )
 SELECT jsonb_build_object(
  'total',(SELECT count(*) FROM scoped),'limit',page_size,'offset',page_offset,
  'rows',COALESCE((SELECT jsonb_agg(to_jsonb(p)||jsonb_build_object('status','Draft',
   'child_count',(SELECT count(*) FROM public.convay_entity_records child
    WHERE child.entity_key='bms.agenda' AND child.tenant_id=p_tenant
     AND child.created_by=actor AND child.record_id<>p.root_id
     AND child.payload->>'studio_root_id'=p.root_id
     AND child.payload->>'studio_version_no'=p.version_no::text
     AND child.payload->>'approval_status'='Draft'
     AND NULLIF(child.payload->>'archived_at','') IS NULL)) ORDER BY updated_at DESC,root_id COLLATE "C") FROM page p),'[]'::jsonb))
 INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_list_active_drafts(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
