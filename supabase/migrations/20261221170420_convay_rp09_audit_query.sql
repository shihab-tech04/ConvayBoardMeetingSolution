-- RP-09: search the complete authorized audit history before pagination.
-- Report export and print require their existing independent permissions.
CREATE OR REPLACE FUNCTION public.convay_audit_query(
  p_tenant_id uuid DEFAULT NULL,p_search text DEFAULT NULL,p_from date DEFAULT NULL,p_to date DEFAULT NULL,
  p_before timestamptz DEFAULT NULL,p_before_id text DEFAULT NULL,p_limit integer DEFAULT 100,
  p_purpose text DEFAULT 'read'
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
  v_limit integer:=least(greatest(coalesce(p_limit,100),1),200);
  v_events jsonb;
  v_cursor jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT convay_private.has_permission('admin_audit_log')
     OR (p_tenant_id IS NULL AND NOT convay_private.legacy_unscoped_authorized())
     OR (p_tenant_id IS NOT NULL AND NOT convay_private.tenant_member_active(p_tenant_id)) THEN
    RAISE EXCEPTION 'Audit workspace access denied' USING errcode='42501';
  END IF;
  IF p_purpose IS NULL OR p_purpose NOT IN ('read','export','print')
     OR (p_purpose='export' AND NOT convay_private.has_permission('rep_export'))
     OR (p_purpose='print' AND NOT convay_private.has_permission('rep_print')) THEN
    RAISE EXCEPTION 'Audit report action denied' USING errcode='42501';
  END IF;
  IF length(coalesce(p_search,''))>200 OR (p_from IS NOT NULL AND p_to IS NOT NULL AND p_from>p_to) THEN
    RAISE EXCEPTION 'Invalid audit filters' USING errcode='22023';
  END IF;
  IF (p_before IS NULL)<>(p_before_id IS NULL)
     OR (p_before_id IS NOT NULL AND length(p_before_id)>200) THEN
    RAISE EXCEPTION 'Invalid audit cursor' USING errcode='22023';
  END IF;
  WITH events AS (
    SELECT 'registry:'||c.change_id::text AS event_id,c.happened_at AS occurred_at,
      CASE WHEN c.entity_key IN ('bms.votes','bms.notes','bms.qresponses','bms.conflicts')
        THEN NULL::uuid ELSE c.actor_id END AS actor_id,
      c.operation AS action,c.entity_key AS entity_type,
      CASE WHEN c.entity_key IN ('bms.votes','bms.notes','bms.qresponses','bms.conflicts')
        THEN 'Restricted' ELSE c.record_id END AS entity_id,
      CASE WHEN c.entity_key IN ('bms.votes','bms.notes','bms.qresponses','bms.conflicts')
        THEN NULL::text ELSE c.revision::text END AS revision
    FROM convay_private.entity_changes c
    WHERE c.scope_recorded AND c.tenant_id IS NOT DISTINCT FROM p_tenant_id
    UNION ALL
    SELECT 'studio:'||e.event_id::text,e.occurred_at,e.actor_id,e.action,
      'bms.agenda',e.root_id,e.version_no::text
    FROM convay_private.studio_events e
    WHERE p_tenant_id IS NOT NULL AND e.tenant_id=p_tenant_id
    UNION ALL
    SELECT 'tenant:'||e.id::text,e.occurred_at,e.actor_id,e.action,
      'tenant administration',e.tenant_id::text,NULL::text
    FROM convay_private.tenant_control_events e
    WHERE p_tenant_id IS NOT NULL AND e.tenant_id=p_tenant_id
      AND convay_private.tenant_admin_authorized(p_tenant_id)
    UNION ALL
    SELECT 'roster:'||e.id::text,e.occurred_at,e.actor_id,e.action,
      'bms.attendance',e.meeting_record_id,e.meeting_revision::text
    FROM convay_private.meeting_roster_finalization_events e
    WHERE p_tenant_id IS NOT NULL AND e.tenant_id=p_tenant_id
    UNION ALL
    SELECT 'user:'||a.event_id::text,a.created_at,a.actor_id,a.action,
      'user administration',coalesce(a.subject_id::text,'Platform'),NULL::text
    FROM public.user_admin_audit a
    WHERE p_tenant_id IS NULL AND EXISTS (
      SELECT 1 FROM public.user_profiles p WHERE p.user_id=auth.uid()
        AND p.account_role='super_admin' AND p.account_status='active'
    )
  ), visible AS (
    SELECT e.*,CASE WHEN e.entity_id='Restricted' THEN 'Restricted' ELSE u.display_name END AS actor_name
    FROM events e LEFT JOIN public.user_profiles u ON u.user_id=e.actor_id
    WHERE (p_from IS NULL OR e.occurred_at >= pg_catalog.timezone('UTC',p_from::timestamp))
      AND (p_to IS NULL OR e.occurred_at < pg_catalog.timezone('UTC',(p_to+1)::timestamp))
  ), limited AS (
    SELECT * FROM visible e
    WHERE (p_before IS NULL OR (e.occurred_at,e.event_id)<(p_before,p_before_id))
      AND (nullif(btrim(p_search),'') IS NULL OR strpos(lower(concat_ws(' ',e.event_id,e.actor_name,
        e.actor_id::text,e.action,CASE e.action WHEN 'INSERT' THEN 'Created' WHEN 'UPDATE' THEN 'Updated'
          WHEN 'DELETE' THEN 'Deleted' ELSE replace(e.action,'_',' ') END,
        e.entity_type,e.entity_id,e.revision,e.occurred_at::text)),lower(btrim(p_search)))>0)
    ORDER BY occurred_at DESC,event_id DESC LIMIT v_limit+1
  ), ranked AS (
    SELECT *,row_number() OVER (ORDER BY occurred_at DESC,event_id DESC) AS rn
    FROM limited
  )
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'event_id',r.event_id,'occurred_at',r.occurred_at,'actor_id',r.actor_id,
      'actor_name',r.actor_name,'action',r.action,'entity_type',r.entity_type,
      'entity_id',r.entity_id,'revision',r.revision)
      ORDER BY r.occurred_at DESC,r.event_id DESC) FILTER (WHERE r.rn<=v_limit),'[]'::jsonb),
    CASE WHEN count(*)>v_limit THEN (
      SELECT pg_catalog.jsonb_build_object('occurred_at',x.occurred_at,'event_id',x.event_id)
      FROM ranked x WHERE x.rn=v_limit
    ) ELSE NULL END
  INTO v_events,v_cursor
  FROM ranked r;
  RETURN pg_catalog.jsonb_build_object('tenant_id',p_tenant_id,'events',v_events,'next_cursor',v_cursor);
END $fn$;
REVOKE ALL ON FUNCTION public.convay_audit_query(uuid,text,date,date,timestamptz,text,integer,text)
  FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_audit_query(uuid,text,date,date,timestamptz,text,integer,text)
  TO authenticated;

-- Preserve the existing read interface for already deployed clients.
CREATE OR REPLACE FUNCTION public.convay_audit_read(
  p_tenant_id uuid DEFAULT NULL,p_before timestamptz DEFAULT NULL,
  p_before_id text DEFAULT NULL,p_limit integer DEFAULT 100
) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT public.convay_audit_query(p_tenant_id,NULL,NULL,NULL,p_before,p_before_id,p_limit,'read')
$fn$;
REVOKE ALL ON FUNCTION public.convay_audit_read(uuid,timestamptz,text,integer)
  FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_audit_read(uuid,timestamptz,text,integer) TO authenticated;
