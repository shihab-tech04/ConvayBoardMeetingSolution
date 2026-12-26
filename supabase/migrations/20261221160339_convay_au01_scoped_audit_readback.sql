-- AU-01: record the actual workspace on new registry changes and expose a
-- permission-gated, metadata-only audit feed. Existing unattributed history
-- remains untouched and is never inferred from a current record.
ALTER TABLE convay_private.entity_changes
  ADD COLUMN scope_recorded boolean NOT NULL DEFAULT false,
  ADD COLUMN tenant_id uuid;

CREATE INDEX convay_entity_changes_scope_time_idx
  ON convay_private.entity_changes(tenant_id,happened_at DESC,change_id DESC)
  WHERE scope_recorded;

CREATE OR REPLACE FUNCTION convay_private.track_entity_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
  v_actor uuid := auth.uid();
  v_tenant uuid;
BEGIN
  IF tg_op='UPDATE' THEN
    IF new.entity_key<>old.entity_key OR new.record_id<>old.record_id
       OR new.created_by IS DISTINCT FROM old.created_by
       OR new.created_at IS DISTINCT FROM old.created_at THEN
      RAISE EXCEPTION 'Entity identity and creator are immutable';
    END IF;
    new.revision:=coalesce(convay_private.studio_revision_intent_target(old,new),old.revision+1);
    new.updated_at:=now();
    new.updated_by:=v_actor;
  END IF;
  IF tg_op='INSERT' THEN
    new.created_by:=v_actor;
    new.updated_by:=v_actor;
  END IF;
  IF tg_op='DELETE' THEN
    v_tenant:=old.tenant_id;
  ELSE
    v_tenant:=new.tenant_id;
  END IF;
  INSERT INTO convay_private.entity_changes
    (entity_key,record_id,revision,operation,actor_id,previous_payload,new_payload,scope_recorded,tenant_id)
  VALUES
    (coalesce(new.entity_key,old.entity_key),coalesce(new.record_id,old.record_id),
     CASE WHEN tg_op='DELETE' THEN old.revision ELSE new.revision END,
     tg_op,v_actor,
     CASE WHEN tg_op='INSERT' THEN NULL ELSE old.payload END,
     CASE WHEN tg_op='DELETE' THEN NULL ELSE new.payload END,true,v_tenant);
  RETURN CASE WHEN tg_op='DELETE' THEN old ELSE new END;
END $fn$;
REVOKE ALL ON FUNCTION convay_private.track_entity_change() FROM public,anon,authenticated;

CREATE OR REPLACE FUNCTION public.convay_audit_scopes()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE v_scopes jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT convay_private.has_permission('admin_audit_log') THEN
    RAISE EXCEPTION 'Audit trail permission denied' USING errcode='42501';
  END IF;
  SELECT coalesce(pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object('tenant_id',s.tenant_id,'label',s.label)
    ORDER BY s.label,s.tenant_id), '[]'::jsonb)
  INTO v_scopes
  FROM (
    SELECT NULL::uuid AS tenant_id,'Legacy workspace'::text AS label
    WHERE convay_private.legacy_unscoped_authorized()
    UNION ALL
    SELECT t.id,t.display_name
    FROM convay_private.tenants t
    JOIN convay_private.tenant_memberships m ON m.tenant_id=t.id
    WHERE m.user_id=auth.uid() AND convay_private.tenant_member_active(t.id)
  ) s;
  RETURN v_scopes;
END $fn$;
REVOKE ALL ON FUNCTION public.convay_audit_scopes() FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_audit_scopes() TO authenticated;

CREATE OR REPLACE FUNCTION public.convay_audit_read(
  p_tenant_id uuid DEFAULT NULL,p_before timestamptz DEFAULT NULL,
  p_before_id text DEFAULT NULL,p_limit integer DEFAULT 100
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
  ), limited AS (
    SELECT * FROM events
    WHERE p_before IS NULL OR (occurred_at,event_id)<(p_before,p_before_id)
    ORDER BY occurred_at DESC,event_id DESC LIMIT v_limit+1
  ), ranked AS (
    SELECT *,row_number() OVER (ORDER BY occurred_at DESC,event_id DESC) AS rn
    FROM limited
  )
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'event_id',r.event_id,'occurred_at',r.occurred_at,'actor_id',r.actor_id,
      'actor_name',CASE WHEN r.entity_id='Restricted' THEN 'Restricted' ELSE u.display_name END,'action',r.action,'entity_type',r.entity_type,
      'entity_id',r.entity_id,'revision',r.revision)
      ORDER BY r.occurred_at DESC,r.event_id DESC) FILTER (WHERE r.rn<=v_limit),'[]'::jsonb),
    CASE WHEN count(*)>v_limit THEN (
      SELECT pg_catalog.jsonb_build_object('occurred_at',x.occurred_at,'event_id',x.event_id)
      FROM ranked x WHERE x.rn=v_limit
    ) ELSE NULL END
  INTO v_events,v_cursor
  FROM ranked r LEFT JOIN public.user_profiles u ON u.user_id=r.actor_id;
  RETURN pg_catalog.jsonb_build_object('tenant_id',p_tenant_id,'events',v_events,'next_cursor',v_cursor);
END $fn$;
REVOKE ALL ON FUNCTION public.convay_audit_read(uuid,timestamptz,text,integer)
  FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_audit_read(uuid,timestamptz,text,integer)
  TO authenticated;
COMMENT ON FUNCTION public.convay_audit_read(uuid,timestamptz,text,integer) IS
  'Workspace-scoped audit metadata only. Unattributed historical registry changes are excluded.';
