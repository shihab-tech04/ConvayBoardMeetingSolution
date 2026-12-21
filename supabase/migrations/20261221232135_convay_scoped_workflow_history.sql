-- AD-04. Read only recorded workflow configuration and authorized Agenda review
-- events. Unattributed historical rows are excluded. No workflow is changed.
CREATE FUNCTION public.convay_workflow_history_scopes()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
 IF auth.uid() IS NULL OR convay_private.has_permission('admin_workflows') IS NOT TRUE THEN
  RAISE EXCEPTION 'Workflow history access denied' USING errcode='42501';
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('tenant_id',s.tenant_id,'label',s.label)
   ORDER BY s.label,s.tenant_id),'[]'::jsonb) INTO result FROM (
  SELECT NULL::uuid tenant_id,'Legacy workspace'::text label
   WHERE convay_private.legacy_unscoped_authorized()
  UNION ALL
  SELECT t.id,t.display_name FROM convay_private.tenants t
   JOIN convay_private.tenant_memberships m ON m.tenant_id=t.id
   WHERE m.user_id=auth.uid() AND convay_private.tenant_member_active(t.id)
 ) s;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.convay_workflow_history_scopes() FROM public,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_workflow_history_scopes() TO authenticated;

CREATE FUNCTION public.convay_workflow_history_query(
 p_tenant_id uuid,p_search text DEFAULT NULL,p_from date DEFAULT NULL,p_to date DEFAULT NULL,
 p_before timestamptz DEFAULT NULL,p_before_id text DEFAULT NULL,p_limit integer DEFAULT 100
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_limit integer:=least(greatest(coalesce(p_limit,100),1),200);
 events_json jsonb; next_json jsonb;
BEGIN
 IF auth.uid() IS NULL OR convay_private.has_permission('admin_workflows') IS NOT TRUE
   OR (p_tenant_id IS NULL AND convay_private.legacy_unscoped_authorized() IS NOT TRUE)
   OR (p_tenant_id IS NOT NULL AND convay_private.tenant_member_active(p_tenant_id) IS NOT TRUE)
 THEN RAISE EXCEPTION 'Workflow history workspace access denied' USING errcode='42501'; END IF;
 IF length(coalesce(p_search,''))>200 OR (p_from IS NOT NULL AND p_to IS NOT NULL AND p_from>p_to)
   OR (p_before IS NULL)<>(p_before_id IS NULL)
   OR (p_before_id IS NOT NULL AND length(p_before_id) NOT BETWEEN 1 AND 200)
 THEN RAISE EXCEPTION 'Invalid workflow history filters or cursor' USING errcode='22023'; END IF;

 WITH events AS (
  SELECT 'registry:'||c.change_id::text event_id,c.happened_at occurred_at,c.actor_id,
    CASE c.entity_key WHEN 'bms.workflows' THEN 'Workflow definition' ELSE 'Approval rule' END entity_type,
    c.record_id entity_id,c.revision::text revision,
    coalesce(nullif(c.new_payload->>'workflow_name',''),nullif(c.new_payload->>'rule_name',''),
      nullif(c.previous_payload->>'workflow_name',''),nullif(c.previous_payload->>'rule_name',''),c.record_id) workflow_name,
    c.operation action,'Configuration' step,
    left(coalesce(c.new_payload->>'reason',c.previous_payload->>'reason'),4000) reason,
    coalesce(c.new_payload->>'status',c.previous_payload->>'status') status
  FROM convay_private.entity_changes c
  WHERE c.scope_recorded AND c.tenant_id IS NOT DISTINCT FROM p_tenant_id
    AND c.entity_key IN ('bms.workflows','bms.approvalrules')
    AND convay_private.registry_authorized(c.entity_key,'read')
  UNION ALL
  SELECT 'studio:'||e.event_id::text,e.occurred_at,e.actor_id,'Agenda',e.root_id,e.version_no::text,
    'Agenda review',
    CASE e.action WHEN 'review_decision' THEN
      CASE e.data->>'decision' WHEN 'approved' THEN 'Approved' WHEN 'rejected' THEN 'Rejected'
        WHEN 'revision_requested' THEN 'Revision requested' ELSE 'Review decision' END
      WHEN 'send_submit' THEN 'Submitted' WHEN 'version_create' THEN 'Revision created'
      WHEN 'version_restore' THEN 'Version restored' ELSE 'Version reopened' END,
    CASE WHEN e.action='review_decision' THEN coalesce(d.capacity,'Review')
      WHEN e.action='send_submit' THEN 'Submission' ELSE 'Version' END,
    CASE WHEN e.action='review_decision' THEN d.reason ELSE left(e.data->>'reason',4000) END,
    CASE WHEN e.action='review_decision' THEN d.decision ELSE e.data->>'status_to' END
  FROM convay_private.studio_events e
  LEFT JOIN convay_private.studio_decisions d ON e.action='review_decision'
    AND (d.tenant_id,d.root_id,d.version_no,d.user_id)=(e.tenant_id,e.root_id,e.version_no,e.actor_id)
    AND d.decision=e.data->>'decision'
  WHERE p_tenant_id IS NOT NULL AND e.tenant_id=p_tenant_id
    AND e.action IN ('review_decision','send_submit','version_create','version_restore','version_reopen')
    AND convay_private.studio_frozen_capacity(e.tenant_id,e.root_id,e.version_no,auth.uid()) IS NOT NULL
 ), visible AS (
  SELECT e.*,CASE WHEN e.actor_id IS NULL THEN 'System' ELSE coalesce(nullif(u.display_name,''),'Unknown actor') END actor_name
  FROM events e LEFT JOIN public.user_profiles u ON u.user_id=e.actor_id
  WHERE (p_from IS NULL OR e.occurred_at>=pg_catalog.timezone('UTC',p_from::timestamp))
    AND (p_to IS NULL OR e.occurred_at<pg_catalog.timezone('UTC',(p_to+1)::timestamp))
 ), limited AS (
  SELECT * FROM visible e
  WHERE (p_before IS NULL OR (e.occurred_at,e.event_id)<(p_before,p_before_id))
   AND (nullif(btrim(p_search),'') IS NULL OR strpos(lower(concat_ws(' ',e.event_id,
     e.workflow_name,e.entity_type,e.entity_id,e.actor_name,e.action,e.step,e.status,e.reason)),
     lower(btrim(p_search)))>0)
  ORDER BY occurred_at DESC,event_id DESC LIMIT v_limit+1
 ), ranked AS (
  SELECT *,row_number() OVER(ORDER BY occurred_at DESC,event_id DESC) rn FROM limited
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('event_id',r.event_id,'occurred_at',r.occurred_at,
   'actor_name',r.actor_name,'workflow_name',r.workflow_name,'entity_type',r.entity_type,
   'entity_id',r.entity_id,'revision',r.revision,'action',r.action,'step',r.step,
   'reason',r.reason,'status',r.status) ORDER BY r.occurred_at DESC,r.event_id DESC)
    FILTER(WHERE r.rn<=v_limit),'[]'::jsonb),
   CASE WHEN count(*)>v_limit THEN (SELECT jsonb_build_object('occurred_at',x.occurred_at,'event_id',x.event_id)
      FROM ranked x WHERE x.rn=v_limit) ELSE NULL END
 INTO events_json,next_json FROM ranked r;
 RETURN jsonb_build_object('tenant_id',p_tenant_id,'events',events_json,'next_cursor',next_json);
END $$;
REVOKE ALL ON FUNCTION public.convay_workflow_history_query(uuid,text,date,date,timestamptz,text,integer)
 FROM public,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_workflow_history_query(uuid,text,date,date,timestamptz,text,integer)
 TO authenticated;
