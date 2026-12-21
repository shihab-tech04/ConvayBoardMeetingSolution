-- RP-01–08: read-only, workspace-scoped report projections.
-- Raw registry payloads are never returned by this interface.
CREATE OR REPLACE FUNCTION convay_private.report_permission(p_report text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path='' AS $fn$
  SELECT CASE p_report
    WHEN 'meeting_performance' THEN 'rep_meeting'
    WHEN 'participation' THEN 'rep_attendance'
    WHEN 'governance' THEN 'rep_governance'
    WHEN 'decisions_actions' THEN 'rep_decisions'
    WHEN 'financial_resource_impact' THEN 'rep_meeting'
  END
$fn$;
REVOKE ALL ON FUNCTION convay_private.report_permission(text) FROM public,anon,authenticated;

CREATE OR REPLACE FUNCTION public.convay_report_scopes(p_report text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE v_scopes jsonb; v_permission text:=convay_private.report_permission(p_report);
BEGIN
  IF auth.uid() IS NULL OR v_permission IS NULL OR convay_private.has_permission(v_permission) IS NOT TRUE THEN
    RAISE EXCEPTION 'Report access denied' USING errcode='42501';
  END IF;
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('tenant_id',s.tenant_id,'label',s.label)
    ORDER BY s.label,s.tenant_id),'[]'::jsonb) INTO v_scopes FROM (
      SELECT NULL::uuid AS tenant_id,'Legacy workspace'::text AS label
      WHERE convay_private.legacy_unscoped_authorized()
      UNION ALL
      SELECT t.id,t.display_name FROM convay_private.tenants t
      JOIN convay_private.tenant_memberships m ON m.tenant_id=t.id
      WHERE m.user_id=auth.uid() AND convay_private.tenant_member_active(t.id)
    ) s;
  RETURN v_scopes;
END $fn$;
REVOKE ALL ON FUNCTION public.convay_report_scopes(text) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_report_scopes(text) TO authenticated;

-- Malformed historical timestamps must not turn a report into an error or a claimed quorum.
CREATE OR REPLACE FUNCTION convay_private.report_time(p_value text)
RETURNS timestamptz LANGUAGE plpgsql STABLE SET search_path='' AS $fn$
BEGIN
  IF p_value IS NULL OR p_value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}' THEN RETURN NULL; END IF;
  RETURN p_value::timestamptz;
EXCEPTION WHEN others THEN RETURN NULL;
END $fn$;
REVOKE ALL ON FUNCTION convay_private.report_time(text) FROM public,anon,authenticated;

CREATE OR REPLACE FUNCTION convay_private.report_day(p_value text)
RETURNS date LANGUAGE plpgsql STABLE SET search_path='' AS $fn$
BEGIN
  IF p_value IS NULL OR p_value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RETURN NULL; END IF;
  RETURN p_value::date;
EXCEPTION WHEN others THEN RETURN NULL;
END $fn$;
REVOKE ALL ON FUNCTION convay_private.report_day(text) FROM public,anon,authenticated;

-- Resolve legacy source references without attributing conflicting records.
CREATE OR REPLACE FUNCTION convay_private.report_source_meeting(p_payload jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path='' AS $fn$
  SELECT CASE WHEN source<>'' AND meeting<>'' AND source<>meeting THEN NULL
    ELSE coalesce(nullif(source,''),nullif(meeting,'')) END
  FROM (SELECT
    CASE WHEN jsonb_typeof(p_payload->'source_meeting')='string' THEN btrim(p_payload->>'source_meeting') ELSE '' END AS source,
    CASE WHEN jsonb_typeof(p_payload->'meeting_id')='string' THEN btrim(p_payload->>'meeting_id') ELSE '' END AS meeting
  ) ids
$fn$;
REVOKE ALL ON FUNCTION convay_private.report_source_meeting(jsonb) FROM public,anon,authenticated;

CREATE OR REPLACE FUNCTION convay_private.report_filter_fields(p_report text)
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path='' AS $fn$
  SELECT CASE p_report
    WHEN 'meeting_performance' THEN ARRAY['meeting_type','committee','meeting_year','approval_status']
    WHEN 'participation' THEN ARRAY['meeting_type','committee','meeting_year','approval_status','mode']
    WHEN 'governance' THEN ARRAY['body_type','chairperson','status']
    WHEN 'decisions_actions' THEN ARRAY['source_meeting','decision_owner','implementation_status','approval_status']
    WHEN 'financial_resource_impact' THEN ARRAY['source_meeting','decision_owner','implementation_status','approval_status']
    ELSE ARRAY[]::text[] END
$fn$;
REVOKE ALL ON FUNCTION convay_private.report_filter_fields(text) FROM public,anon,authenticated;

CREATE OR REPLACE FUNCTION public.convay_report_query(
  p_report text,p_tenant_id uuid,p_purpose text DEFAULT 'read',p_search text DEFAULT NULL,
  p_from date DEFAULT NULL,p_to date DEFAULT NULL,p_body text DEFAULT NULL,p_status text DEFAULT NULL,
  p_today date DEFAULT NULL,p_offset integer DEFAULT 0,p_limit integer DEFAULT 500,p_filters jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
  v_permission text:=convay_private.report_permission(p_report);
  v_result jsonb;
BEGIN
  IF auth.uid() IS NULL OR v_permission IS NULL OR convay_private.has_permission(v_permission) IS NOT TRUE
    OR (p_tenant_id IS NULL AND convay_private.legacy_unscoped_authorized() IS NOT TRUE)
    OR (p_tenant_id IS NOT NULL AND convay_private.tenant_member_active(p_tenant_id) IS NOT TRUE) THEN
    RAISE EXCEPTION 'Report workspace access denied' USING errcode='42501';
  END IF;
  IF p_purpose IS NULL OR p_purpose NOT IN ('read','export','print')
    OR (p_purpose='export' AND convay_private.has_permission('rep_export') IS NOT TRUE)
    OR (p_purpose='print' AND convay_private.has_permission('rep_print') IS NOT TRUE) THEN
    RAISE EXCEPTION 'Report action denied' USING errcode='42501';
  END IF;
  IF coalesce(p_offset,0)<0 OR coalesce(p_limit,500) NOT BETWEEN 1 AND 500
    OR length(coalesce(p_search,''))>200 OR length(coalesce(p_body,''))>300
    OR length(coalesce(p_status,''))>100 OR (p_from IS NOT NULL AND p_to IS NOT NULL AND p_from>p_to)
    OR p_filters IS NULL OR jsonb_typeof(p_filters)<>'object' THEN
    RAISE EXCEPTION 'Invalid report filters' USING errcode='22023';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_each(p_filters) f
    WHERE NOT (f.key=ANY(convay_private.report_filter_fields(p_report)))
      OR jsonb_typeof(f.value)<>'string' OR length(f.value #>> '{}')>300) THEN
    RAISE EXCEPTION 'Invalid report dimensions' USING errcode='22023';
  END IF;

  WITH records AS (
    SELECT entity_key,record_id,payload FROM public.convay_entity_records
    WHERE tenant_id IS NOT DISTINCT FROM p_tenant_id AND entity_key IN
      ('bms.meetings','bms.quorum','bms.participants','bms.govbodies','bms.resolutions','bms.decisions','bms.actionitems')
  ), meetings AS (
    SELECT record_id,payload,coalesce(nullif(payload->>'meeting_id',''),record_id) AS mid
    FROM records WHERE entity_key='bms.meetings'
  ), quorum AS (
    SELECT payload->>'meeting_id' AS mid,
      CASE lower(btrim(payload->>'quorum_met')) WHEN 'yes' THEN 'Met' WHEN 'met' THEN 'Met'
        WHEN 'no' THEN 'Not Met' WHEN 'not met' THEN 'Not Met' ELSE 'Unverified' END AS state,
      coalesce(convay_private.report_time(payload->>'recorded_at'),convay_private.report_time(payload->>'created_at')) AS at
    FROM records WHERE entity_key='bms.quorum'
  ), quorum_summary AS (
    SELECT q.mid,CASE WHEN count(*)=1 THEN min(q.state)
      WHEN count(q.at)<>count(*) THEN 'Unverified'
      WHEN count(DISTINCT q.state) FILTER (WHERE q.at=(SELECT max(x.at) FROM quorum x WHERE x.mid=q.mid))=1
        THEN min(q.state) FILTER (WHERE q.at=(SELECT max(x.at) FROM quorum x WHERE x.mid=q.mid))
      ELSE 'Unverified' END AS state FROM quorum q GROUP BY q.mid
  ), participants AS (
    SELECT payload->>'meeting_id' AS mid,
      count(DISTINCT coalesce(nullif(payload->>'user_id',''),nullif(payload->>'participant_id',''),record_id)) AS total
    FROM records WHERE entity_key='bms.participants' GROUP BY payload->>'meeting_id'
  ), decisions AS (
    SELECT record_id,payload,coalesce(nullif(payload->>'decision_id',''),record_id) AS did
    FROM records WHERE entity_key='bms.decisions'
  ), action_rows AS (
    SELECT payload,CASE
      WHEN lower(btrim(coalesce(payload->>'implementation_status',''))) IN ('cancelled','canceled')
        OR lower(btrim(coalesce(payload->>'action_status',''))) IN ('cancelled','canceled')
        OR lower(btrim(coalesce(payload->>'approval_status',''))) IN ('cancelled','canceled')
        OR lower(btrim(coalesce(payload->>'completion_status',''))) IN ('cancelled','canceled') THEN 'cancelled'
      WHEN lower(btrim(coalesce(payload->>'implementation_status',''))) IN ('completed','closed')
        OR lower(btrim(coalesce(payload->>'action_status',''))) IN ('completed','closed')
        OR lower(btrim(coalesce(payload->>'completion_status',''))) IN ('completed','closed') THEN 'closed'
      ELSE 'open' END AS state
    FROM records WHERE entity_key='bms.actionitems'
  ), action_summary AS (
    SELECT payload->>'source_decision' AS did,count(*) AS total,
      count(*) FILTER (WHERE state='closed') AS completed,
      count(*) FILTER (WHERE state='open' AND convay_private.report_day(payload->>'due_date') < p_today) AS overdue
    FROM action_rows GROUP BY payload->>'source_decision'
  ), projected AS (
    SELECT pg_catalog.jsonb_build_object('id',m.record_id,'meeting_id',m.mid,
      'meeting_title',m.payload->>'meeting_title','committee',coalesce(nullif(m.payload->>'committee',''),m.payload->>'governance_body'),
      'meeting_type',m.payload->>'meeting_type','meeting_year',CASE WHEN convay_private.report_day(left(m.payload->>'meeting_date',10)) IS NOT NULL THEN left(m.payload->>'meeting_date',4) END,'meeting_date',m.payload->>'meeting_date',
      'mode',coalesce(m.payload->>'mode',m.payload->>'meeting_mode'),
      'chairperson',m.payload->>'chairperson','quorum_forecast',m.payload->>'quorum_forecast',
      'agenda_count',m.payload->>'agenda_count','participant_count',CASE WHEN m.payload->>'participant_count' ~ '^[0-9]{1,9}$' THEN m.payload->>'participant_count' ELSE coalesce(p.total::text,'Unverified') END,
      'quorum_observed',coalesce(q.state,'Unverified'),'approval_status',m.payload->>'approval_status') AS row
    FROM meetings m LEFT JOIN quorum_summary q ON q.mid=m.mid LEFT JOIN participants p ON p.mid=m.mid
    WHERE p_report='meeting_performance'
    UNION ALL
    SELECT pg_catalog.jsonb_build_object('id',m.record_id,'meeting_id',m.mid,
      'meeting_title',m.payload->>'meeting_title','committee',coalesce(nullif(m.payload->>'committee',''),m.payload->>'governance_body'),
      'meeting_date',m.payload->>'meeting_date','meeting_type',m.payload->>'meeting_type','meeting_year',CASE WHEN convay_private.report_day(left(m.payload->>'meeting_date',10)) IS NOT NULL THEN left(m.payload->>'meeting_date',4) END,
      'mode',coalesce(m.payload->>'mode',m.payload->>'meeting_mode'),
      'chairperson',m.payload->>'chairperson','secretary',m.payload->>'secretary','quorum_forecast',m.payload->>'quorum_forecast',
      'participant_count',CASE WHEN m.payload->>'participant_count' ~ '^[0-9]{1,9}$' THEN m.payload->>'participant_count' ELSE coalesce(p.total::text,'Unverified') END,'quorum_observed',coalesce(q.state,'Unverified'),
      'approval_status',m.payload->>'approval_status')
    FROM meetings m LEFT JOIN quorum_summary q ON q.mid=m.mid LEFT JOIN participants p ON p.mid=m.mid
    WHERE p_report='participation'
    UNION ALL
    SELECT pg_catalog.jsonb_build_object('id',g.record_id,'body_id',coalesce(nullif(g.payload->>'body_id',''),g.record_id),
      'body_name',g.payload->>'body_name','body_type',g.payload->>'body_type',
      'chairperson',g.payload->>'chairperson','secretary',g.payload->>'secretary','member_count',g.payload->>'member_count',
      'quorum_requirement',g.payload->>'quorum_requirement','voting_method',g.payload->>'voting_method',
      'mandate',g.payload->>'mandate','created_at',g.payload->>'created_at',
      'meetings_held',(SELECT count(*)::text FROM meetings m WHERE
        coalesce(nullif(m.payload->>'governance_body',''),m.payload->>'committee') IN
          (coalesce(nullif(g.payload->>'body_id',''),g.record_id),g.payload->>'body_name')),
      'resolutions_passed',(SELECT count(*)::text FROM records r WHERE r.entity_key='bms.resolutions'
        AND lower(r.payload->>'approval_status')='adopted'
        AND convay_private.report_source_meeting(r.payload) IN (
          SELECT m.mid FROM meetings m WHERE coalesce(nullif(m.payload->>'governance_body',''),m.payload->>'committee') IN
            (coalesce(nullif(g.payload->>'body_id',''),g.record_id),g.payload->>'body_name'))),
      'establishment_date',g.payload->>'establishment_date','status',g.payload->>'status')
    FROM records g WHERE g.entity_key='bms.govbodies' AND p_report='governance'
    UNION ALL
    SELECT pg_catalog.jsonb_build_object('id',d.record_id,'decision_id',d.did,'decision_title',d.payload->>'decision_title',
      'source_meeting',convay_private.report_source_meeting(d.payload),'decision_owner',d.payload->>'decision_owner',
      'decision_type',d.payload->>'decision_type','agenda_item',d.payload->>'agenda_item',
      'implementation_deadline',d.payload->>'implementation_deadline','created_at',d.payload->>'created_at',
      'effective_date',d.payload->>'effective_date','linked_actions',coalesce(a.total,0)::text,
      'completed_actions',coalesce(a.completed,0)::text,'overdue_actions',coalesce(a.overdue,0)::text,
      'implementation_status',d.payload->>'implementation_status','approval_status',d.payload->>'approval_status',
      'meeting_body',(SELECT CASE WHEN count(*)=1 THEN min(coalesce(nullif(m.payload->>'committee',''),m.payload->>'governance_body')) END FROM meetings m WHERE m.mid=convay_private.report_source_meeting(d.payload)))
    FROM decisions d LEFT JOIN action_summary a ON a.did=d.did WHERE p_report='decisions_actions'
    UNION ALL
    SELECT pg_catalog.jsonb_build_object('id',d.record_id,'decision_id',d.did,'decision_title',d.payload->>'decision_title',
      'source_meeting',convay_private.report_source_meeting(d.payload),'decision_owner',d.payload->>'decision_owner',
      'decision_type',d.payload->>'decision_type','agenda_item',d.payload->>'agenda_item',
      'implementation_deadline',d.payload->>'implementation_deadline','created_at',d.payload->>'created_at',
      'financial_impact',d.payload->>'financial_impact','effective_date',d.payload->>'effective_date',
      'implementation_status',d.payload->>'implementation_status','approval_status',d.payload->>'approval_status',
      'meeting_body',(SELECT CASE WHEN count(*)=1 THEN min(coalesce(nullif(m.payload->>'committee',''),m.payload->>'governance_body')) END FROM meetings m WHERE m.mid=convay_private.report_source_meeting(d.payload)))
    FROM decisions d WHERE p_report='financial_resource_impact'
      AND jsonb_typeof(d.payload->'financial_impact')='string'
      AND nullif(btrim(d.payload->>'financial_impact'),'') IS NOT NULL
      AND lower(btrim(d.payload->>'financial_impact'))<>'n/a'
  ), normalized AS (
    SELECT row,coalesce(row->>'committee',row->>'body_name',row->>'meeting_body','') AS body,
      coalesce(row->>'implementation_status',row->>'approval_status',row->>'status','') AS status,
      left(coalesce(row->>'meeting_date',row->>'effective_date',row->>'establishment_date',''),10) AS day
    FROM projected
  ), filtered AS (
    SELECT * FROM normalized WHERE
      (nullif(btrim(p_search),'') IS NULL OR strpos(lower(row::text),lower(btrim(p_search)))>0)
      AND (nullif(btrim(p_body),'') IS NULL OR lower(body)=lower(btrim(p_body)))
      AND (nullif(btrim(p_status),'') IS NULL OR lower(status)=lower(btrim(p_status)))
      AND (p_from IS NULL OR (convay_private.report_day(day) IS NOT NULL AND day>=p_from::text))
      AND (p_to IS NULL OR (convay_private.report_day(day) IS NOT NULL AND day<=p_to::text))
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.jsonb_each_text(p_filters) f
        WHERE lower(coalesce(row->>f.key,''))<>lower(btrim(f.value)))
  ), page AS (
    SELECT row FROM filtered ORDER BY row->>'id' OFFSET coalesce(p_offset,0) LIMIT coalesce(p_limit,500)
  )
  SELECT pg_catalog.jsonb_build_object(
    'report',p_report,'tenant_id',p_tenant_id,'rows',coalesce((SELECT pg_catalog.jsonb_agg(row ORDER BY row->>'id') FROM page),'[]'::jsonb),
    'total',(SELECT count(*) FROM filtered),
    'fingerprint',md5(coalesce((SELECT string_agg(row::text,E'\n' ORDER BY row->>'id') FROM filtered),'')),
    'options',pg_catalog.jsonb_build_object(
      'bodies',coalesce((SELECT pg_catalog.jsonb_agg(body ORDER BY body) FROM (SELECT DISTINCT body FROM normalized WHERE body<>'') x),'[]'::jsonb),
      'statuses',coalesce((SELECT pg_catalog.jsonb_agg(status ORDER BY status) FROM (SELECT DISTINCT status FROM normalized WHERE status<>'') x),'[]'::jsonb),
      'dimensions',coalesce((SELECT pg_catalog.jsonb_object_agg(k,values_list) FROM (
        SELECT k,coalesce((SELECT pg_catalog.jsonb_agg(value ORDER BY value) FROM (
          SELECT DISTINCT btrim(n.row->>k) AS value FROM normalized n WHERE nullif(btrim(n.row->>k),'') IS NOT NULL
        ) vals),'[]'::jsonb) AS values_list FROM pg_catalog.unnest(convay_private.report_filter_fields(p_report)) k
      ) dims),'{}'::jsonb)),
    'metrics',(SELECT pg_catalog.jsonb_build_object(
      'completed',count(*) FILTER (WHERE lower(status) IN ('completed','minutes approved')),
      'scheduled',count(*) FILTER (WHERE lower(status)='scheduled'),
      'cancelled',count(*) FILTER (WHERE lower(status) IN ('cancelled','canceled')),
      'quorum_met',count(*) FILTER (WHERE row->>'quorum_observed'='Met'),
      'active',count(*) FILTER (WHERE lower(status)='active'),
      'implemented',count(*) FILTER (WHERE lower(status)='completed'),
      'in_person',count(*) FILTER (WHERE lower(row->>'mode') IN ('in-person','physical')),
      'virtual',count(*) FILTER (WHERE lower(row->>'mode') IN ('virtual','online')),
      'participants',coalesce(sum(CASE WHEN row->>'participant_count' ~ '^[0-9]{1,9}$' THEN (row->>'participant_count')::bigint ELSE 0 END),0),
      'unknown_participation',count(*) FILTER (WHERE row->>'participant_count'='Unverified'),
      'meetings_held',coalesce(sum(CASE WHEN row->>'meetings_held' ~ '^[0-9]{1,9}$' THEN (row->>'meetings_held')::bigint ELSE 0 END),0),
      'resolutions_passed',coalesce(sum(CASE WHEN row->>'resolutions_passed' ~ '^[0-9]{1,9}$' THEN (row->>'resolutions_passed')::bigint ELSE 0 END),0),
      'actions',coalesce(sum(CASE WHEN row->>'linked_actions' ~ '^[0-9]{1,9}$' THEN (row->>'linked_actions')::bigint ELSE 0 END),0),
      'overdue',coalesce(sum(CASE WHEN row->>'overdue_actions' ~ '^[0-9]{1,9}$' THEN (row->>'overdue_actions')::bigint ELSE 0 END),0)
    ) FROM filtered)
  ) INTO v_result;
  RETURN v_result;
END $fn$;
REVOKE ALL ON FUNCTION public.convay_report_query(text,uuid,text,text,date,date,text,text,date,integer,integer,jsonb)
  FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_report_query(text,uuid,text,text,date,date,text,text,date,integer,integer,jsonb) TO authenticated;
