-- Keep permission and role mutations atomic with their immutable audit records.
-- Keep request replay checks bounded as the immutable audit stream grows.
CREATE INDEX IF NOT EXISTS user_admin_audit_request_id_idx
  ON public.user_admin_audit ((details->>'request_id'))
  WHERE details ? 'request_id';

-- These RPCs are service-only; the Edge function supplies the Auth-verified actor.
DROP FUNCTION IF EXISTS public.convay_access_permission_mutate(uuid,text,text,text,text,text,text,text,text,uuid);
DROP FUNCTION IF EXISTS public.convay_access_role_save(uuid,uuid,text,text,text,text,text[],uuid);
DROP FUNCTION IF EXISTS public.convay_access_role_delete(uuid,uuid,uuid);
CREATE OR REPLACE FUNCTION public.convay_access_permission_mutate(
  p_actor uuid,
  p_action text,
  p_id text,
  p_label text DEFAULT NULL,
  p_description text DEFAULT NULL,
  p_group_id text DEFAULT NULL,
  p_service_name text DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_parent_permission_id text DEFAULT NULL,
  p_request_id uuid DEFAULT NULL,
  p_expected_updated_at timestamptz DEFAULT NULL
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
  v_before public.convay_permissions%ROWTYPE;
  v_binding public.convay_permissions%ROWTYPE;
  v_after public.convay_permissions%ROWTYPE;
  v_found boolean:=false;
  v_id text;
  v_action text:=p_action;
  v_request_fingerprint text;
  v_prior_actor uuid;
  v_prior_action text;
  v_prior_target text;
  v_prior_fingerprint text;
BEGIN
  IF p_actor IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.user_profiles
    WHERE user_id=p_actor AND account_role='super_admin' AND account_status='active'
  ) THEN RAISE EXCEPTION 'Active Super Admin required' USING errcode='42501'; END IF;
  IF p_id IS NULL OR p_id !~ '^[a-z][a-z0-9_-]{1,100}$' THEN
    RAISE EXCEPTION 'Invalid permission identifier' USING errcode='22023';
  END IF;
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'Request correlation ID is required' USING errcode='22023';
  END IF;
  IF v_action IS NULL OR v_action NOT IN ('permission_create','permission_update','permission_delete') THEN
    RAISE EXCEPTION 'Unsupported permission action' USING errcode='22023';
  END IF;
  v_request_fingerprint:=md5(jsonb_build_object(
    'action',v_action,'id',p_id,'label',p_label,'description',p_description,
    'group_id',p_group_id,'service_name',p_service_name,'status',p_status,
    'parent_permission_id',p_parent_permission_id,
    'expected_updated_at',p_expected_updated_at)::text);
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('convay-access-mutation:'||p_request_id::text,0));
  SELECT actor_id,action,details->>'target_id',details->>'request_fingerprint'
    INTO v_prior_actor,v_prior_action,v_prior_target,v_prior_fingerprint
    FROM public.user_admin_audit WHERE details->>'request_id'=p_request_id::text;
  IF FOUND THEN
    IF v_prior_actor IS DISTINCT FROM p_actor OR v_prior_action IS DISTINCT FROM v_action
       OR v_prior_fingerprint IS DISTINCT FROM v_request_fingerprint THEN
      RAISE EXCEPTION 'Request ID was already used for a different access mutation' USING errcode='23505';
    END IF;
    RETURN v_prior_target;
  END IF;
  IF v_action<>'permission_create' AND p_expected_updated_at IS NULL THEN
    RAISE EXCEPTION 'Expected permission revision is required' USING errcode='22023';
  END IF;
  IF v_action='permission_delete' THEN
    SELECT * INTO v_before FROM public.convay_permissions WHERE id=p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Permission not found' USING errcode='P0002'; END IF;
    IF v_before.updated_at IS DISTINCT FROM p_expected_updated_at THEN
      RAISE EXCEPTION 'Permission changed since it was loaded. Refresh and retry.' USING errcode='40001';
    END IF;
    IF NOT v_before.is_custom THEN
      RAISE EXCEPTION 'Base permissions cannot be deleted' USING errcode='42501';
    END IF;
    DELETE FROM public.convay_permissions WHERE id=p_id;
    INSERT INTO public.user_admin_audit(actor_id,subject_id,action,details)
    VALUES(p_actor,NULL,v_action,jsonb_build_object(
      'scope','platform','target_type','permission','target_id',p_id,
      'permission_origin','custom','request_id',p_request_id,
      'request_fingerprint',v_request_fingerprint,
      'before',to_jsonb(v_before),'after',NULL));
    RETURN p_id;
  END IF;
  IF p_label IS NULL OR length(btrim(p_label)) NOT BETWEEN 2 AND 150
     OR coalesce(length(p_description),0)>1000
     OR p_group_id IS NULL OR p_group_id NOT IN ('home','meetings','agenda-documents','decisions-followup',
       'governance-org','archive-reports','administration')
     OR coalesce(length(p_service_name),0)>150
     OR p_status IS NULL OR p_status NOT IN ('Active','Inactive') THEN
    RAISE EXCEPTION 'Invalid permission metadata' USING errcode='22023';
  END IF;
  IF v_action='permission_update' THEN
    SELECT * INTO v_before FROM public.convay_permissions WHERE id=p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Permission not found' USING errcode='P0002'; END IF;
    IF v_before.updated_at IS DISTINCT FROM p_expected_updated_at THEN
      RAISE EXCEPTION 'Permission changed since it was loaded. Refresh and retry.' USING errcode='40001';
    END IF;
    v_found:=true;
  ELSIF EXISTS(SELECT 1 FROM public.convay_permissions WHERE id=p_id) THEN
    RAISE EXCEPTION 'Permission already exists' USING errcode='23505';
  END IF;
  IF v_action='permission_create' OR v_before.is_custom THEN
    IF p_parent_permission_id IS NULL THEN
      RAISE EXCEPTION 'Select a secured Base operation' USING errcode='22023';
    END IF;
    SELECT * INTO v_binding FROM public.convay_permissions
      WHERE id=p_parent_permission_id AND NOT is_custom AND status='Active' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Active Base operation not found' USING errcode='22023'; END IF;
    IF v_action='permission_create' THEN
      INSERT INTO public.convay_permissions
        (id,label,description,group_id,parent_permission_id,endpoint,method,service_name,
         access_label,status,is_custom)
      VALUES(p_id,btrim(p_label),coalesce(p_description,''),p_group_id,v_binding.id,
        v_binding.endpoint,v_binding.method,coalesce(p_service_name,''),v_binding.access_label,
        p_status,true)
      RETURNING * INTO v_after;
    ELSE
      UPDATE public.convay_permissions SET label=btrim(p_label),description=coalesce(p_description,''),
        group_id=p_group_id,parent_permission_id=v_binding.id,endpoint=v_binding.endpoint,
        method=v_binding.method,service_name=coalesce(p_service_name,''),
        access_label=v_binding.access_label,status=p_status,updated_at=clock_timestamp()
      WHERE id=p_id RETURNING * INTO v_after;
    END IF;
  ELSE
    IF p_parent_permission_id IS NOT NULL OR p_status IS DISTINCT FROM v_before.status THEN
      RAISE EXCEPTION 'Base handler and lifecycle are read-only' USING errcode='42501';
    END IF;
    UPDATE public.convay_permissions SET label=btrim(p_label),description=coalesce(p_description,''),
      group_id=p_group_id,service_name=coalesce(p_service_name,''),updated_at=clock_timestamp()
    WHERE id=p_id RETURNING * INTO v_after;
  END IF;
  v_id:=v_after.id;
  INSERT INTO public.user_admin_audit(actor_id,subject_id,action,details)
  VALUES(p_actor,NULL,v_action,jsonb_build_object(
    'scope','platform','target_type','permission','target_id',v_id,
    'permission_origin',CASE WHEN v_action='permission_create' OR v_before.is_custom THEN 'custom' ELSE 'base' END,
    'request_id',p_request_id,'request_fingerprint',v_request_fingerprint,
    'before',CASE WHEN v_found THEN to_jsonb(v_before) ELSE NULL END,
    'after',to_jsonb(v_after)));
  RETURN v_id;
END $fn$;
REVOKE ALL ON FUNCTION public.convay_access_permission_mutate(uuid,text,text,text,text,text,text,text,text,uuid,timestamptz)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_access_permission_mutate(uuid,text,text,text,text,text,text,text,text,uuid,timestamptz)
  TO service_role;

CREATE OR REPLACE FUNCTION public.convay_access_role_save(
  p_actor uuid,p_id uuid,p_name text,p_description text,p_level text,p_status text,
  p_permissions text[],p_request_id uuid DEFAULT NULL,
  p_expected_updated_at timestamptz DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
  v_id uuid;
  v_before jsonb:=NULL;
  v_before_updated_at timestamptz;
  v_after jsonb;
  v_action text:=CASE WHEN p_id IS NULL THEN 'role_created' ELSE 'role_updated' END;
  v_request_fingerprint text;
  v_prior_actor uuid;
  v_prior_action text;
  v_prior_target text;
  v_prior_fingerprint text;
BEGIN
  IF p_actor IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.user_profiles
    WHERE user_id=p_actor AND account_role='super_admin' AND account_status='active'
  ) THEN RAISE EXCEPTION 'Active Super Admin required' USING errcode='42501'; END IF;
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'Request correlation ID is required' USING errcode='22023';
  END IF;
  v_request_fingerprint:=md5(jsonb_build_object(
    'action',v_action,'id',p_id,'name',p_name,'description',p_description,
    'level',p_level,'status',p_status,'permission_ids',p_permissions,
    'expected_updated_at',p_expected_updated_at)::text);
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('convay-access-mutation:'||p_request_id::text,0));
  SELECT actor_id,action,details->>'target_id',details->>'request_fingerprint'
    INTO v_prior_actor,v_prior_action,v_prior_target,v_prior_fingerprint
    FROM public.user_admin_audit WHERE details->>'request_id'=p_request_id::text;
  IF FOUND THEN
    IF v_prior_actor IS DISTINCT FROM p_actor OR v_prior_action IS DISTINCT FROM v_action
       OR v_prior_fingerprint IS DISTINCT FROM v_request_fingerprint THEN
      RAISE EXCEPTION 'Request ID was already used for a different access mutation' USING errcode='23505';
    END IF;
    RETURN v_prior_target::uuid;
  END IF;
  IF p_id IS NOT NULL THEN
    IF p_expected_updated_at IS NULL THEN
      RAISE EXCEPTION 'Expected role revision is required' USING errcode='22023';
    END IF;
    SELECT jsonb_build_object('role',to_jsonb(r),'permission_ids',coalesce(
      (SELECT jsonb_agg(rp.permission_id ORDER BY rp.permission_id)
       FROM public.convay_role_permissions rp WHERE rp.role_id=r.id),'[]'::jsonb)),r.updated_at
      INTO v_before,v_before_updated_at FROM public.convay_roles r WHERE r.id=p_id FOR UPDATE;
    IF v_before IS NULL THEN RAISE EXCEPTION 'Role not found' USING errcode='P0002'; END IF;
    IF v_before_updated_at IS DISTINCT FROM p_expected_updated_at THEN
      RAISE EXCEPTION 'Role changed since it was loaded. Refresh and retry.' USING errcode='40001';
    END IF;
  ELSIF p_expected_updated_at IS NOT NULL THEN
    RAISE EXCEPTION 'New roles cannot carry an expected revision' USING errcode='22023';
  END IF;
  v_id:=public.convay_save_role(p_id,p_name,p_description,p_level,p_status,p_permissions);
  SELECT jsonb_build_object('role',to_jsonb(r),'permission_ids',coalesce(
    (SELECT jsonb_agg(rp.permission_id ORDER BY rp.permission_id)
     FROM public.convay_role_permissions rp WHERE rp.role_id=r.id),'[]'::jsonb))
    INTO v_after FROM public.convay_roles r WHERE r.id=v_id;
  INSERT INTO public.user_admin_audit(actor_id,subject_id,action,details)
  VALUES(p_actor,NULL,v_action,
    jsonb_build_object('scope','platform','target_type','role','target_id',v_id,
      'request_id',p_request_id,'request_fingerprint',v_request_fingerprint,
      'before',v_before,'after',v_after));
  RETURN v_id;
END $fn$;
REVOKE ALL ON FUNCTION public.convay_access_role_save(uuid,uuid,text,text,text,text,text[],uuid,timestamptz)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_access_role_save(uuid,uuid,text,text,text,text,text[],uuid,timestamptz)
  TO service_role;

CREATE OR REPLACE FUNCTION public.convay_access_role_delete(
  p_actor uuid,p_id uuid,p_request_id uuid DEFAULT NULL,
  p_expected_updated_at timestamptz DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
  v_before jsonb;
  v_before_updated_at timestamptz;
  v_request_fingerprint text;
  v_prior_actor uuid;
  v_prior_action text;
  v_prior_target text;
  v_prior_fingerprint text;
BEGIN
  IF p_actor IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.user_profiles
    WHERE user_id=p_actor AND account_role='super_admin' AND account_status='active'
  ) THEN RAISE EXCEPTION 'Active Super Admin required' USING errcode='42501'; END IF;
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'Request correlation ID is required' USING errcode='22023';
  END IF;
  IF p_expected_updated_at IS NULL THEN
    RAISE EXCEPTION 'Expected role revision is required' USING errcode='22023';
  END IF;
  v_request_fingerprint:=md5(jsonb_build_object(
    'action','role_deleted','id',p_id,'expected_updated_at',p_expected_updated_at)::text);
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('convay-access-mutation:'||p_request_id::text,0));
  SELECT actor_id,action,details->>'target_id',details->>'request_fingerprint'
    INTO v_prior_actor,v_prior_action,v_prior_target,v_prior_fingerprint
    FROM public.user_admin_audit WHERE details->>'request_id'=p_request_id::text;
  IF FOUND THEN
    IF v_prior_actor IS DISTINCT FROM p_actor OR v_prior_action IS DISTINCT FROM 'role_deleted'
       OR v_prior_fingerprint IS DISTINCT FROM v_request_fingerprint THEN
      RAISE EXCEPTION 'Request ID was already used for a different access mutation' USING errcode='23505';
    END IF;
    RETURN;
  END IF;
  SELECT jsonb_build_object('role',to_jsonb(r),'permission_ids',coalesce(
    (SELECT jsonb_agg(rp.permission_id ORDER BY rp.permission_id)
     FROM public.convay_role_permissions rp WHERE rp.role_id=r.id),'[]'::jsonb)),r.updated_at
    INTO v_before,v_before_updated_at FROM public.convay_roles r WHERE r.id=p_id FOR UPDATE;
  IF v_before IS NULL THEN RAISE EXCEPTION 'Role not found' USING errcode='P0002'; END IF;
  IF v_before_updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Role changed since it was loaded. Refresh and retry.' USING errcode='40001';
  END IF;
  IF EXISTS(SELECT 1 FROM public.convay_roles WHERE id=p_id AND is_system_role)
     OR EXISTS(SELECT 1 FROM public.convay_user_roles WHERE role_id=p_id) THEN
    RAISE EXCEPTION 'Protected or assigned roles cannot be deleted' USING errcode='42501';
  END IF;
  DELETE FROM public.convay_roles WHERE id=p_id;
  INSERT INTO public.user_admin_audit(actor_id,subject_id,action,details)
  VALUES(p_actor,NULL,'role_deleted',jsonb_build_object(
    'scope','platform','target_type','role','target_id',p_id,
    'request_id',p_request_id,'request_fingerprint',v_request_fingerprint,
    'before',v_before,'after',NULL));
END $fn$;
REVOKE ALL ON FUNCTION public.convay_access_role_delete(uuid,uuid,uuid,timestamptz)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_access_role_delete(uuid,uuid,uuid,timestamptz) TO service_role;

-- Expose platform administration details only through the existing audited,
-- scope-checked query. Tenant and other event types remain metadata-only.
CREATE OR REPLACE FUNCTION public.convay_audit_query_details(
  p_tenant_id uuid DEFAULT NULL,p_search text DEFAULT NULL,p_from date DEFAULT NULL,p_to date DEFAULT NULL,
  p_before timestamptz DEFAULT NULL,p_before_id text DEFAULT NULL,p_limit integer DEFAULT 100,
  p_purpose text DEFAULT 'read'
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
  v_result jsonb;
  v_events jsonb;
BEGIN
  v_result:=public.convay_audit_query(p_tenant_id,p_search,p_from,p_to,p_before,p_before_id,p_limit,p_purpose);
  SELECT coalesce(jsonb_agg(
    CASE WHEN e.event->>'event_id' LIKE 'user:%'
      THEN e.event||jsonb_build_object('details',a.details)
      ELSE e.event||jsonb_build_object('details',NULL)
    END ORDER BY e.ordinality),'[]'::jsonb)
  INTO v_events
  FROM jsonb_array_elements(coalesce(v_result->'events','[]'::jsonb)) WITH ORDINALITY AS e(event,ordinality)
  LEFT JOIN public.user_admin_audit a
    ON e.event->>'event_id' LIKE 'user:%'
   AND a.event_id::text=substring(e.event->>'event_id' FROM 6);
  RETURN jsonb_set(v_result,'{events}',v_events,true);
END $fn$;
REVOKE ALL ON FUNCTION public.convay_audit_query_details(uuid,text,date,date,timestamptz,text,integer,text)
  FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.convay_audit_query_details(uuid,text,date,date,timestamptz,text,integer,text)
  TO authenticated;
