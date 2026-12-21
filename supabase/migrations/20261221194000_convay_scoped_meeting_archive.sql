-- AR-01. The archive list and its outputs use one authorized workspace projection.
CREATE OR REPLACE FUNCTION public.convay_meeting_archive_scopes()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
 IF auth.uid() IS NULL OR convay_private.has_permission('arc_view') IS NOT TRUE
    OR convay_private.registry_authorized('bms.meetings','read') IS NOT TRUE THEN
   RAISE EXCEPTION 'Meeting archive access denied' USING errcode='42501';
 END IF;
 SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('tenant_id',s.tenant_id,'label',s.label)
   ORDER BY s.label,s.tenant_id),'[]'::jsonb) INTO result FROM (
     SELECT NULL::uuid AS tenant_id,'Legacy workspace'::text AS label WHERE convay_private.legacy_unscoped_authorized()
     UNION ALL SELECT t.id,t.display_name FROM convay_private.tenants t JOIN convay_private.tenant_memberships m ON m.tenant_id=t.id
     WHERE m.user_id=auth.uid() AND convay_private.tenant_member_active(t.id)
   ) s;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.convay_meeting_archive_scopes() FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_meeting_archive_scopes() TO authenticated;

CREATE OR REPLACE FUNCTION public.convay_meeting_archive_query(
 p_tenant_id uuid,p_purpose text DEFAULT 'read',p_search text DEFAULT NULL,p_from date DEFAULT NULL,
 p_to date DEFAULT NULL,p_filters jsonb DEFAULT '{}'::jsonb,p_offset integer DEFAULT 0,p_limit integer DEFAULT 500)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb; dims text[]:=ARRAY['meeting_type','committee','meeting_year'];
BEGIN
 IF auth.uid() IS NULL OR convay_private.has_permission('arc_view') IS NOT TRUE
   OR convay_private.registry_authorized('bms.meetings','read') IS NOT TRUE
   OR (p_tenant_id IS NULL AND convay_private.legacy_unscoped_authorized() IS NOT TRUE)
   OR (p_tenant_id IS NOT NULL AND convay_private.tenant_member_active(p_tenant_id) IS NOT TRUE) THEN
   RAISE EXCEPTION 'Meeting archive workspace access denied' USING errcode='42501';
 END IF;
 IF p_purpose IS NULL OR p_purpose NOT IN ('read','export','print')
   OR (p_purpose='export' AND convay_private.has_permission('rep_export') IS NOT TRUE)
   OR (p_purpose='print' AND convay_private.has_permission('rep_print') IS NOT TRUE) THEN
   RAISE EXCEPTION 'Meeting archive output denied' USING errcode='42501';
 END IF;
 IF coalesce(p_offset,0)<0 OR coalesce(p_limit,500) NOT BETWEEN 1 AND 500 OR length(coalesce(p_search,''))>200
   OR (p_from IS NOT NULL AND p_to IS NOT NULL AND p_from>p_to)
   OR p_filters IS NULL OR jsonb_typeof(p_filters)<>'object' THEN
   RAISE EXCEPTION 'Invalid meeting archive filters' USING errcode='22023';
 END IF;
 IF EXISTS(SELECT 1 FROM pg_catalog.jsonb_each(p_filters) f WHERE NOT (f.key=ANY(dims))
    OR jsonb_typeof(f.value)<>'string' OR length(f.value #>> '{}')>300) THEN
   RAISE EXCEPTION 'Invalid meeting archive dimensions' USING errcode='22023';
 END IF;
 WITH meetings AS (
   SELECT r.record_id,r.payload,coalesce(nullif(r.payload->>'meeting_id',''),r.record_id) AS mid
   FROM public.convay_entity_records r WHERE r.entity_key='bms.meetings'
    AND r.tenant_id IS NOT DISTINCT FROM p_tenant_id
    AND r.payload->>'approval_status' IN ('Completed','Archived','Minutes Approved','Awaiting Minutes','Closed')
 ), projected AS (
   SELECT m.record_id,pg_catalog.jsonb_build_object('id',m.record_id,'meeting_id',m.mid)
     ||convay_private.archive_export_project(m.payload,ARRAY['meeting_title','committee','governance_body','meeting_date','chairperson','meeting_type','approval_status','start_time','end_time','time_zone','mode','meeting_mode','venue','secretary','company_secretary','organizer','purpose','description','confidentiality'])
     ||pg_catalog.jsonb_build_object('committee',coalesce(nullif(m.payload->>'committee',''),m.payload->>'governance_body',''),
       'meeting_year',coalesce(to_char(convay_private.report_day(left(m.payload->>'meeting_date',10)),'YYYY'),''),
       'participant_count',CASE WHEN convay_private.registry_authorized('bms.participants','read') IS TRUE THEN
         (SELECT count(DISTINCT coalesce(nullif(p.payload->>'user_id',''),nullif(p.payload->>'participant_id',''),p.record_id))
          FROM public.convay_entity_records p WHERE p.entity_key='bms.participants' AND p.tenant_id IS NOT DISTINCT FROM p_tenant_id
           AND p.payload->>'meeting_id' IN (m.mid,m.record_id)) ELSE NULL END) AS row
   FROM meetings m
 ), filtered AS (
   SELECT * FROM projected WHERE
    (nullif(btrim(p_search),'') IS NULL OR strpos(lower(row::text),lower(btrim(p_search)))>0)
    AND (p_from IS NULL OR convay_private.report_day(left(row->>'meeting_date',10))>=p_from)
    AND (p_to IS NULL OR convay_private.report_day(left(row->>'meeting_date',10))<=p_to)
    AND NOT EXISTS(SELECT 1 FROM pg_catalog.jsonb_each_text(p_filters) f WHERE lower(coalesce(row->>f.key,''))<>lower(btrim(f.value)))
 ), page AS (SELECT * FROM filtered ORDER BY record_id OFFSET coalesce(p_offset,0) LIMIT coalesce(p_limit,500))
 SELECT pg_catalog.jsonb_build_object('tenant_id',p_tenant_id,
   'rows',coalesce((SELECT pg_catalog.jsonb_agg(row ORDER BY record_id) FROM page),'[]'::jsonb),
   'total',(SELECT count(*) FROM filtered),
   'fingerprint',md5(coalesce((SELECT string_agg(row::text,E'\n' ORDER BY record_id) FROM filtered),'')),
   'metrics',pg_catalog.jsonb_build_object(
     'awaiting',(SELECT count(*) FROM filtered WHERE row->>'approval_status'='Awaiting Minutes'),
     'completed',(SELECT count(*) FROM filtered WHERE row->>'approval_status'='Completed'),
     'minutes_approved',(SELECT count(*) FROM filtered WHERE row->>'approval_status'='Minutes Approved')),
   'options',coalesce((SELECT pg_catalog.jsonb_object_agg(d,opts) FROM (
     SELECT d,coalesce((SELECT pg_catalog.jsonb_agg(value ORDER BY value) FROM (
       SELECT min(btrim(p.row->>d)) AS value FROM projected p WHERE nullif(btrim(p.row->>d),'') IS NOT NULL
       GROUP BY lower(btrim(p.row->>d))
     ) vals),'[]'::jsonb) AS opts FROM pg_catalog.unnest(dims) d
   ) dimensions),'{}'::jsonb)) INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.convay_meeting_archive_query(uuid,text,text,date,date,jsonb,integer,integer) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_meeting_archive_query(uuid,text,text,date,date,jsonb,integer,integer) TO authenticated;
