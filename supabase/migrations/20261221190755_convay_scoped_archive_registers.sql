-- AR-12–15. Read and output the same permission-checked workspace projection.
CREATE OR REPLACE FUNCTION convay_private.archive_register_key(p_kind text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT CASE p_kind WHEN 'resolutions' THEN 'bms.resolutions' WHEN 'decisions' THEN 'bms.decisions'
    WHEN 'actions' THEN 'bms.actionitems' WHEN 'attendance' THEN 'bms.attendance' END
$$;
CREATE OR REPLACE FUNCTION convay_private.archive_register_dimensions(p_kind text)
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT CASE p_kind WHEN 'resolutions' THEN ARRAY['source_meeting','resolution_type','approval_status','vote_result']
    WHEN 'decisions' THEN ARRAY['source_meeting','decision_owner','implementation_status','approval_status']
    WHEN 'actions' THEN ARRAY['source_meeting','assigned_to','priority','implementation_status']
    WHEN 'attendance' THEN ARRAY['meeting_id','attendance_mode','quorum_eligible','signed'] ELSE ARRAY[]::text[] END
$$;
CREATE OR REPLACE FUNCTION convay_private.archive_register_fields(p_kind text)
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT CASE p_kind
    WHEN 'resolutions' THEN ARRAY['resolution_id','resolution_title','resolution_type','approval_status','source_decision',
      'source_motion','source_vote','resolution_text','proposed_by','seconded_by','vote_result','votes_for','votes_against',
      'abstentions','effective_date','created_at']
    WHEN 'decisions' THEN ARRAY['decision_id','decision_title','decision_type','approval_status','implementation_status',
      'agenda_item','decision_owner','effective_date','implementation_deadline','financial_impact','created_at']
    WHEN 'actions' THEN ARRAY['action_id','action_title','priority','approval_status','implementation_status','action_status',
      'completion_status','source_decision','assigned_to','action_owner','due_date','completion_date','progress','created_at']
    WHEN 'attendance' THEN ARRAY['attendance_id','meeting_id','meeting_title','participant_id','participant_name','designation',
      'role','attendance_mode','signed','quorum_eligible','check_in_time','check_out_time','notes','created_at']
    ELSE ARRAY[]::text[] END
$$;
REVOKE ALL ON FUNCTION convay_private.archive_register_key(text),convay_private.archive_register_dimensions(text),
  convay_private.archive_register_fields(text) FROM public,anon,authenticated;

CREATE OR REPLACE FUNCTION public.convay_archive_register_scopes(p_kind text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE k text:=convay_private.archive_register_key(p_kind); result jsonb;
BEGIN
  IF auth.uid() IS NULL OR k IS NULL OR convay_private.has_permission('arc_view') IS NOT TRUE
    OR convay_private.registry_authorized(k,'read') IS NOT TRUE THEN
    RAISE EXCEPTION 'Archive register access denied' USING errcode='42501';
  END IF;
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('tenant_id',s.tenant_id,'label',s.label)
    ORDER BY s.label,s.tenant_id),'[]'::jsonb) INTO result FROM (
      SELECT NULL::uuid AS tenant_id,'Legacy workspace'::text AS label WHERE convay_private.legacy_unscoped_authorized()
      UNION ALL SELECT t.id,t.display_name FROM convay_private.tenants t JOIN convay_private.tenant_memberships m ON m.tenant_id=t.id
      WHERE m.user_id=auth.uid() AND convay_private.tenant_member_active(t.id)
    ) s;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.convay_archive_register_scopes(text) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_archive_register_scopes(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.convay_archive_register_query(p_kind text,p_tenant_id uuid,p_purpose text DEFAULT 'read',
  p_search text DEFAULT NULL,p_from date DEFAULT NULL,p_to date DEFAULT NULL,p_filters jsonb DEFAULT '{}'::jsonb,
  p_offset integer DEFAULT 0,p_limit integer DEFAULT 500)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE k text:=convay_private.archive_register_key(p_kind); dims text[]:=convay_private.archive_register_dimensions(p_kind);
  result jsonb;
BEGIN
  IF auth.uid() IS NULL OR k IS NULL OR convay_private.has_permission('arc_view') IS NOT TRUE
    OR convay_private.registry_authorized(k,'read') IS NOT TRUE
    OR (p_tenant_id IS NULL AND convay_private.legacy_unscoped_authorized() IS NOT TRUE)
    OR (p_tenant_id IS NOT NULL AND convay_private.tenant_member_active(p_tenant_id) IS NOT TRUE) THEN
    RAISE EXCEPTION 'Archive register workspace access denied' USING errcode='42501';
  END IF;
  IF p_purpose IS NULL OR p_purpose NOT IN ('read','export','print')
    OR (p_purpose='export' AND convay_private.has_permission('rep_export') IS NOT TRUE)
    OR (p_purpose='print' AND convay_private.has_permission('rep_print') IS NOT TRUE) THEN
    RAISE EXCEPTION 'Archive register output denied' USING errcode='42501';
  END IF;
  IF coalesce(p_offset,0)<0 OR coalesce(p_limit,500) NOT BETWEEN 1 AND 500 OR length(coalesce(p_search,''))>200
    OR (p_from IS NOT NULL AND p_to IS NOT NULL AND p_from>p_to)
    OR (p_kind='attendance' AND (p_from IS NOT NULL OR p_to IS NOT NULL))
    OR p_filters IS NULL OR jsonb_typeof(p_filters)<>'object' THEN
    RAISE EXCEPTION 'Invalid archive register filters' USING errcode='22023';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_each(p_filters) f WHERE NOT (f.key=ANY(dims))
    OR jsonb_typeof(f.value)<>'string' OR length(f.value #>> '{}')>300) THEN
    RAISE EXCEPTION 'Invalid archive register dimensions' USING errcode='22023';
  END IF;
  WITH projected AS (
    SELECT r.record_id,pg_catalog.jsonb_build_object('id',r.record_id)
      || convay_private.archive_export_project(r.payload,convay_private.archive_register_fields(p_kind))
      || CASE WHEN p_kind<>'attendance' THEN pg_catalog.jsonb_build_object('source_meeting',
        coalesce(convay_private.report_source_meeting(r.payload),'')) ELSE '{}'::jsonb END AS row
    FROM public.convay_entity_records r WHERE r.entity_key=k AND r.tenant_id IS NOT DISTINCT FROM p_tenant_id
  ), filtered AS (
    SELECT * FROM projected WHERE
      (nullif(btrim(p_search),'') IS NULL OR strpos(lower(row::text),lower(btrim(p_search)))>0)
      AND (p_from IS NULL OR convay_private.report_day(left(row->>CASE WHEN p_kind='actions' THEN 'due_date' ELSE 'effective_date' END,10))>=p_from)
      AND (p_to IS NULL OR convay_private.report_day(left(row->>CASE WHEN p_kind='actions' THEN 'due_date' ELSE 'effective_date' END,10))<=p_to)
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.jsonb_each_text(p_filters) f
        WHERE lower(coalesce(row->>f.key,''))<>lower(btrim(f.value)))
  ), page AS (
    SELECT * FROM filtered ORDER BY record_id OFFSET coalesce(p_offset,0) LIMIT coalesce(p_limit,500)
  )
  SELECT pg_catalog.jsonb_build_object('kind',p_kind,'tenant_id',p_tenant_id,
    'rows',coalesce((SELECT pg_catalog.jsonb_agg(row ORDER BY record_id) FROM page),'[]'::jsonb),
    'total',(SELECT count(*) FROM filtered),
    'fingerprint',md5(coalesce((SELECT string_agg(row::text,E'\n' ORDER BY record_id) FROM filtered),'')),
    'options',coalesce((SELECT pg_catalog.jsonb_object_agg(d,opts) FROM (
      SELECT d,coalesce((SELECT pg_catalog.jsonb_agg(value ORDER BY value) FROM (
        SELECT min(btrim(p.row->>d)) AS value FROM projected p WHERE nullif(btrim(p.row->>d),'') IS NOT NULL
        GROUP BY lower(btrim(p.row->>d))
      ) valueset),'[]'::jsonb) AS opts FROM pg_catalog.unnest(dims) d
    ) dimensions),'{}'::jsonb)) INTO result;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.convay_archive_register_query(text,uuid,text,text,date,date,jsonb,integer,integer) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_archive_register_query(text,uuid,text,text,date,date,jsonb,integer,integer) TO authenticated;
