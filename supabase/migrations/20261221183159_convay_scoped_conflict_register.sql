-- AR-16: retain the existing archive and meeting-read permissions for conflict declarations.
-- This read-only interface never returns raw registry payloads.
CREATE OR REPLACE FUNCTION public.convay_conflict_scopes()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE result jsonb;
BEGIN
  IF auth.uid() IS NULL OR convay_private.has_permission('arc_view') IS NOT TRUE
    OR convay_private.registry_authorized('bms.conflicts','read') IS NOT TRUE THEN
    RAISE EXCEPTION 'Conflict register access denied' USING errcode='42501';
  END IF;
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('tenant_id',s.tenant_id,'label',s.label)
    ORDER BY s.label,s.tenant_id),'[]'::jsonb) INTO result FROM (
      SELECT NULL::uuid AS tenant_id,'Legacy workspace'::text AS label
      WHERE convay_private.legacy_unscoped_authorized()
      UNION ALL
      SELECT t.id,t.display_name FROM convay_private.tenants t
      JOIN convay_private.tenant_memberships m ON m.tenant_id=t.id
      WHERE m.user_id=auth.uid() AND convay_private.tenant_member_active(t.id)
  ) s;
  RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.convay_conflict_scopes() FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_conflict_scopes() TO authenticated;

CREATE OR REPLACE FUNCTION public.convay_conflict_query(
  p_tenant_id uuid,p_purpose text DEFAULT 'read',p_search text DEFAULT NULL,
  p_from date DEFAULT NULL,p_to date DEFAULT NULL,p_filters jsonb DEFAULT '{}'::jsonb,
  p_offset integer DEFAULT 0,p_limit integer DEFAULT 500
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE result jsonb;
BEGIN
  IF auth.uid() IS NULL OR convay_private.has_permission('arc_view') IS NOT TRUE
    OR convay_private.registry_authorized('bms.conflicts','read') IS NOT TRUE
    OR (p_tenant_id IS NULL AND convay_private.legacy_unscoped_authorized() IS NOT TRUE)
    OR (p_tenant_id IS NOT NULL AND convay_private.tenant_member_active(p_tenant_id) IS NOT TRUE) THEN
    RAISE EXCEPTION 'Conflict workspace access denied' USING errcode='42501';
  END IF;
  IF p_purpose IS NULL OR p_purpose NOT IN ('read','export','print')
    OR (p_purpose='export' AND convay_private.has_permission('rep_export') IS NOT TRUE)
    OR (p_purpose='print' AND convay_private.has_permission('rep_print') IS NOT TRUE) THEN
    RAISE EXCEPTION 'Conflict action denied' USING errcode='42501';
  END IF;
  IF coalesce(p_offset,0)<0 OR coalesce(p_limit,500) NOT BETWEEN 1 AND 500
    OR length(coalesce(p_search,''))>200 OR (p_from IS NOT NULL AND p_to IS NOT NULL AND p_from>p_to)
    OR p_filters IS NULL OR jsonb_typeof(p_filters)<>'object' THEN
    RAISE EXCEPTION 'Invalid conflict filters' USING errcode='22023';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_each(p_filters) f
    WHERE f.key NOT IN ('meeting_id','conflict_type','action_taken','review_status')
      OR jsonb_typeof(f.value)<>'string' OR length(f.value #>> '{}')>300) THEN
    RAISE EXCEPTION 'Invalid conflict dimensions' USING errcode='22023';
  END IF;
  WITH projected AS (
    SELECT pg_catalog.jsonb_build_object('id',r.record_id,'conflict_id',r.payload->>'conflict_id',
      'meeting_id',r.payload->>'meeting_id','meeting_title',r.payload->>'meeting_title',
      'agenda_item',r.payload->>'agenda_item','declared_by',r.payload->>'declared_by',
      'conflict_type',r.payload->>'conflict_type','description',r.payload->>'description',
      'action_taken',r.payload->>'action_taken','reviewed_by',r.payload->>'reviewed_by',
      'review_status',r.payload->>'review_status','created_at',coalesce(nullif(r.payload->>'created_at',''),r.created_at::text)) AS row
    FROM public.convay_entity_records r WHERE r.entity_key='bms.conflicts' AND r.tenant_id IS NOT DISTINCT FROM p_tenant_id
  ), filtered AS (
    SELECT row FROM projected WHERE
      (nullif(btrim(p_search),'') IS NULL OR strpos(lower(row::text),lower(btrim(p_search)))>0)
      AND (p_from IS NULL OR convay_private.report_day(left(row->>'created_at',10))>=p_from)
      AND (p_to IS NULL OR convay_private.report_day(left(row->>'created_at',10))<=p_to)
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.jsonb_each_text(p_filters) f
        WHERE lower(coalesce(row->>f.key,''))<>lower(btrim(f.value)))
  ), page AS (
    SELECT row FROM filtered ORDER BY row->>'id' OFFSET coalesce(p_offset,0) LIMIT coalesce(p_limit,500)
  )
  SELECT pg_catalog.jsonb_build_object('tenant_id',p_tenant_id,
    'rows',coalesce((SELECT pg_catalog.jsonb_agg(row ORDER BY row->>'id') FROM page),'[]'::jsonb),
    'total',(SELECT count(*) FROM filtered),
    'fingerprint',md5(coalesce((SELECT string_agg(row::text,E'\n' ORDER BY row->>'id') FROM filtered),'')),
    'options',coalesce((SELECT pg_catalog.jsonb_object_agg(k,values_list) FROM (
      SELECT k,coalesce((SELECT pg_catalog.jsonb_agg(value ORDER BY value) FROM (
        SELECT min(btrim(p.row->>k)) AS value FROM projected p WHERE nullif(btrim(p.row->>k),'') IS NOT NULL
        GROUP BY lower(btrim(p.row->>k))
      ) vals),'[]'::jsonb) AS values_list FROM pg_catalog.unnest(ARRAY['meeting_id','conflict_type','action_taken','review_status']) k
    ) dims),'{}'::jsonb),
    'metrics',(SELECT pg_catalog.jsonb_build_object('pending',count(*) FILTER (WHERE lower(row->>'review_status')='under review'),
      'confirmed',count(*) FILTER (WHERE lower(row->>'review_status')='confirmed'),
      'dismissed',count(*) FILTER (WHERE lower(row->>'review_status')='dismissed')) FROM filtered)
  ) INTO result;
  RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.convay_conflict_query(uuid,text,text,date,date,jsonb,integer,integer) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_conflict_query(uuid,text,text,date,date,jsonb,integer,integer) TO authenticated;
