-- Executed only in the disposable Auth replay. All changes roll back.
BEGIN;
DO $$
DECLARE
  base public.convay_permissions%ROWTYPE;
  code text := 'fixture_' || replace(gen_random_uuid()::text, '-', '');
  role_id uuid;
  fixture_user uuid := current_setting('convay.fixture_user')::uuid;
  root_actor uuid := current_setting('convay.fixture_root')::uuid;
  audit_request uuid;
  audit_readback_request uuid;
  audit_role uuid;
  audit_details jsonb;
  audit_page jsonb;
  retry_permission text;
  retry_base public.convay_permissions%ROWTYPE;
  retry_role uuid;
  retry_result text;
  retry_count integer;
  permission_revision timestamptz;
  role_revision timestamptz;
BEGIN
  SELECT * INTO STRICT base FROM public.convay_permissions WHERE id = 'mtg_view';

  BEGIN
    UPDATE public.convay_permissions SET endpoint = '/api/v1/changed' WHERE id = base.id;
    RAISE EXCEPTION 'Base endpoint mutation accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.convay_permissions SET method = 'DELETE' WHERE id = base.id;
    RAISE EXCEPTION 'Base method mutation accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.convay_permissions SET access_label = 'PUBLIC' WHERE id = base.id;
    RAISE EXCEPTION 'Base access mutation accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.convay_permissions SET status = 'Inactive' WHERE id = base.id;
    RAISE EXCEPTION 'Base feature deactivation accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.convay_permissions SET is_custom = true WHERE id = base.id;
    RAISE EXCEPTION 'Base origin mutation accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    DELETE FROM public.convay_permissions WHERE id = base.id;
    RAISE EXCEPTION 'Base deletion accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  UPDATE public.convay_permissions
     SET label = 'Fixture display label', description = 'Fixture description',
         group_id = 'administration', service_name = 'Fixture service'
   WHERE id = base.id;
  IF NOT EXISTS (SELECT 1 FROM public.convay_permissions
                 WHERE id = base.id AND label = 'Fixture display label'
                   AND description = 'Fixture description'
                   AND group_id = 'administration'
                   AND service_name = 'Fixture service') THEN
    RAISE EXCEPTION 'Business metadata update failed';
  END IF;

  SELECT updated_at INTO permission_revision FROM public.convay_permissions WHERE id=base.id;
  audit_request:=gen_random_uuid();
  PERFORM public.convay_access_permission_mutate(root_actor,'permission_update',base.id,
    'Atomic audited base','Audited metadata','administration','Audit fixture',base.status,NULL,audit_request,permission_revision);
  SELECT details INTO STRICT audit_details FROM public.user_admin_audit
    WHERE details->>'request_id'=audit_request::text;
  IF audit_details->>'scope'<>'platform' OR audit_details->>'target_id'<>base.id
     OR audit_details->'before'->>'label'<>'Fixture display label'
     OR audit_details->'after'->>'label'<>'Atomic audited base' THEN
    RAISE EXCEPTION 'Base permission change was not atomically audited';
  END IF;

  audit_request:=gen_random_uuid();
  PERFORM public.convay_access_permission_mutate(root_actor,'permission_create',code,
    'Audited custom','Audited custom description','meetings','Audit fixture','Active',base.id,audit_request);
  SELECT details INTO STRICT audit_details FROM public.user_admin_audit
    WHERE details->>'request_id'=audit_request::text;
  IF audit_details->>'target_id'<>code OR audit_details->'before'<>'null'::jsonb
     OR audit_details->'after'->>'parent_permission_id'<>base.id THEN
    RAISE EXCEPTION 'Custom permission creation was not atomically audited';
  END IF;

  BEGIN
    INSERT INTO public.convay_permissions
      (id, label, group_id, parent_permission_id, endpoint, method, access_label, is_custom)
    VALUES (code || '_duplicate', 'Duplicate fixture', 'meetings', base.id,
            base.endpoint, base.method, base.access_label, true);
    RAISE EXCEPTION 'Duplicate secured handler binding accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.convay_permissions
      (id, label, group_id, parent_permission_id, endpoint, method, access_label, is_custom)
    VALUES (code || '_wrong', 'Wrong handler fixture', 'meetings', base.id,
            '/api/v1/not-the-handler', base.method, base.access_label, true);
    RAISE EXCEPTION 'Mismatched secured handler binding accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.convay_permissions SET is_custom = false WHERE id = code;
    RAISE EXCEPTION 'Custom origin mutation accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  role_id := public.convay_save_role(NULL, 'Fixture ' || code, 'SQL test',
                                      'Custom', 'Active', ARRAY[code]);
  PERFORM public.convay_assign_roles(fixture_user, ARRAY[role_id]);
  PERFORM set_config('request.jwt.claim.sub', fixture_user::text, true);
  IF NOT convay_private.has_permission(code) THEN
    RAISE EXCEPTION 'Assigned active permission not effective';
  END IF;
  IF NOT convay_private.has_permission(base.id) THEN
    RAISE EXCEPTION 'Custom permission did not authorize its bound Base handler';
  END IF;

  BEGIN
    PERFORM public.convay_save_role(role_id, 'Changed fixture', 'SQL test',
                                    'Custom', 'Active', ARRAY[code || '_missing']);
    RAISE EXCEPTION 'Unknown permission accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'Unknown permission accepted' THEN RAISE; END IF;
  END;
  IF NOT convay_private.has_permission(code) THEN
    RAISE EXCEPTION 'Failed role update changed existing grants';
  END IF;

  SELECT updated_at INTO permission_revision FROM public.convay_permissions WHERE id=code;
  audit_request:=gen_random_uuid();
  PERFORM public.convay_access_permission_mutate(root_actor,'permission_update',code,
    'Audited custom','Audited custom description','meetings','Audit fixture','Inactive',base.id,audit_request,permission_revision);
  IF convay_private.has_permission(code) OR convay_private.has_permission(base.id) THEN
    RAISE EXCEPTION 'Inactive permission retained access';
  END IF;
  SELECT details INTO STRICT audit_details FROM public.user_admin_audit
    WHERE details->>'request_id'=audit_request::text;
  IF audit_details->'before'->>'status'<>'Active' OR audit_details->'after'->>'status'<>'Inactive' THEN
    RAISE EXCEPTION 'Permission deactivation was not atomically audited';
  END IF;
  SELECT updated_at INTO permission_revision FROM public.convay_permissions WHERE id=code;
  audit_request:=gen_random_uuid();
  PERFORM public.convay_access_permission_mutate(root_actor,'permission_update',code,
    'Audited custom','Audited custom description','meetings','Audit fixture','Active',base.id,audit_request,permission_revision);
  IF NOT convay_private.has_permission(code) OR NOT convay_private.has_permission(base.id) THEN
    RAISE EXCEPTION 'Reactivated permission did not restore access';
  END IF;
  PERFORM public.convay_save_role(role_id, 'Fixture ' || code, 'SQL test',
                                   'Custom', 'Inactive', ARRAY[code]);
  IF convay_private.has_permission(code) THEN
    RAISE EXCEPTION 'Inactive role retained access';
  END IF;
  PERFORM public.convay_save_role(role_id, 'Fixture ' || code, 'SQL test',
                                   'Custom', 'Active', ARRAY[]::text[]);
  IF convay_private.has_permission(code) THEN
    RAISE EXCEPTION 'Revoked permission retained access';
  END IF;
  audit_request:=gen_random_uuid();
  audit_role:=public.convay_access_role_save(root_actor,NULL,'Audited role','SQL test',
    'Custom','Active',ARRAY[code],audit_request);
  SELECT details INTO STRICT audit_details FROM public.user_admin_audit
    WHERE details->>'request_id'=audit_request::text;
  IF audit_details->>'scope'<>'platform' OR audit_details->>'target_id'<>audit_role::text
     OR audit_details->'before'<>'null'::jsonb
     OR audit_details->'after'->'permission_ids'<>jsonb_build_array(code) THEN
    RAISE EXCEPTION 'Role permission grant was not atomically audited';
  END IF;
  SELECT updated_at INTO role_revision FROM public.convay_roles WHERE id=audit_role;
  audit_request:=gen_random_uuid();
  PERFORM public.convay_access_role_save(root_actor,audit_role,'Audited role','SQL test',
    'Custom','Active',ARRAY[]::text[],audit_request,role_revision);
  SELECT details INTO STRICT audit_details FROM public.user_admin_audit
    WHERE details->>'request_id'=audit_request::text;
  IF audit_details->'before'->'permission_ids'<>jsonb_build_array(code)
     OR audit_details->'after'->'permission_ids'<>'[]'::jsonb THEN
    RAISE EXCEPTION 'Role permission revocation was not atomically audited';
  END IF;
  audit_readback_request:=audit_request;

  SELECT * INTO STRICT retry_base FROM public.convay_permissions p
    WHERE NOT p.is_custom AND p.status='Active' AND p.id<>'mtg_view'
      AND NOT EXISTS(SELECT 1 FROM public.convay_permissions c WHERE c.parent_permission_id=p.id)
    ORDER BY p.id LIMIT 1;
  -- A committed mutation replay returns its original result without writing a
  -- second mutation or audit event. Reusing a key for changed input is rejected.
  retry_permission:=code||'_retry';
  audit_request:=gen_random_uuid();
  retry_result:=public.convay_access_permission_mutate(root_actor,'permission_create',retry_permission,
    'Retry permission','Retry fixture','meetings','Retry test','Active',retry_base.id,audit_request);
  IF retry_result IS DISTINCT FROM retry_permission THEN
    RAISE EXCEPTION 'Permission create returned an unexpected identifier';
  END IF;
  IF public.convay_access_permission_mutate(root_actor,'permission_create',retry_permission,
    'Retry permission','Retry fixture','meetings','Retry test','Active',retry_base.id,audit_request)
    IS DISTINCT FROM retry_result THEN
    RAISE EXCEPTION 'Permission create replay returned a different result';
  END IF;
  SELECT count(*) INTO retry_count FROM public.user_admin_audit
    WHERE details->>'request_id'=audit_request::text;
  IF retry_count<>1 THEN RAISE EXCEPTION 'Permission create replay wrote duplicate audit rows'; END IF;
  BEGIN
    PERFORM public.convay_access_permission_mutate(root_actor,'permission_create',retry_permission,
      'Changed retry payload','Retry fixture','meetings','Retry test','Active',retry_base.id,audit_request);
    RAISE EXCEPTION 'Permission request key accepted changed payload';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  SELECT updated_at INTO permission_revision FROM public.convay_permissions WHERE id=retry_permission;
  audit_request:=gen_random_uuid();
  PERFORM public.convay_access_permission_mutate(root_actor,'permission_update',retry_permission,
    'Retry permission updated','Retry fixture','meetings','Retry test','Inactive',retry_base.id,audit_request,permission_revision);
  PERFORM public.convay_access_permission_mutate(root_actor,'permission_update',retry_permission,
    'Retry permission updated','Retry fixture','meetings','Retry test','Inactive',retry_base.id,audit_request,permission_revision);
  SELECT count(*) INTO retry_count FROM public.user_admin_audit
    WHERE details->>'request_id'=audit_request::text;
  IF retry_count<>1 THEN RAISE EXCEPTION 'Permission update replay wrote duplicate audit rows'; END IF;

  SELECT updated_at INTO permission_revision FROM public.convay_permissions WHERE id=retry_permission;
  audit_request:=gen_random_uuid();
  PERFORM public.convay_access_permission_mutate(root_actor,'permission_delete',retry_permission,
    NULL,NULL,NULL,NULL,NULL,NULL,audit_request,permission_revision);
  PERFORM public.convay_access_permission_mutate(root_actor,'permission_delete',retry_permission,
    NULL,NULL,NULL,NULL,NULL,NULL,audit_request,permission_revision);
  SELECT count(*) INTO retry_count FROM public.user_admin_audit
    WHERE details->>'request_id'=audit_request::text;
  IF retry_count<>1 OR EXISTS(SELECT 1 FROM public.convay_permissions WHERE id=retry_permission) THEN
    RAISE EXCEPTION 'Permission delete replay did not preserve the first result';
  END IF;

  audit_request:=gen_random_uuid();
  retry_role:=public.convay_access_role_save(root_actor,NULL,'Retry role','Retry fixture',
    'Custom','Active',ARRAY[code],audit_request);
  IF public.convay_access_role_save(root_actor,NULL,'Retry role','Retry fixture',
    'Custom','Active',ARRAY[code],audit_request) IS DISTINCT FROM retry_role THEN
    RAISE EXCEPTION 'Role create replay returned a different identifier';
  END IF;
  SELECT count(*) INTO retry_count FROM public.user_admin_audit
    WHERE details->>'request_id'=audit_request::text;
  IF retry_count<>1 THEN RAISE EXCEPTION 'Role create replay wrote duplicate audit rows'; END IF;
  BEGIN
    PERFORM public.convay_access_role_save(root_actor,NULL,'Changed retry role','Retry fixture',
      'Custom','Active',ARRAY[code],audit_request);
    RAISE EXCEPTION 'Role request key accepted changed payload';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  SELECT updated_at INTO role_revision FROM public.convay_roles WHERE id=retry_role;
  audit_request:=gen_random_uuid();
  PERFORM public.convay_access_role_save(root_actor,retry_role,'Retry role updated','Retry fixture',
    'Custom','Active',ARRAY[code],audit_request,role_revision);
  PERFORM public.convay_access_role_save(root_actor,retry_role,'Retry role updated','Retry fixture',
    'Custom','Active',ARRAY[code],audit_request,role_revision);
  SELECT count(*) INTO retry_count FROM public.user_admin_audit
    WHERE details->>'request_id'=audit_request::text;
  IF retry_count<>1 THEN RAISE EXCEPTION 'Role update replay wrote duplicate audit rows'; END IF;

  SELECT updated_at INTO role_revision FROM public.convay_roles WHERE id=retry_role;
  audit_request:=gen_random_uuid();
  PERFORM public.convay_access_role_delete(root_actor,retry_role,audit_request,role_revision);
  PERFORM public.convay_access_role_delete(root_actor,retry_role,audit_request,role_revision);
  SELECT count(*) INTO retry_count FROM public.user_admin_audit
    WHERE details->>'request_id'=audit_request::text;
  IF retry_count<>1 OR EXISTS(SELECT 1 FROM public.convay_roles WHERE id=retry_role) THEN
    RAISE EXCEPTION 'Role delete replay did not preserve the first result';
  END IF;

  audit_request:=audit_readback_request;
  PERFORM set_config('request.jwt.claim.sub',root_actor::text,true);
  audit_page:=public.convay_audit_query_details(NULL,NULL,NULL,NULL,NULL,NULL,200,'read');
  IF NOT EXISTS(
    SELECT 1 FROM jsonb_array_elements(audit_page->'events') event
     WHERE event->'details'->>'request_id'=audit_request::text
       AND event->'details'->>'scope'='platform'
       AND event->'details'->'after'->'permission_ids'='[]'::jsonb
  ) THEN RAISE EXCEPTION 'Platform audit detail readback did not expose exact change evidence'; END IF;
END;
$$;
ROLLBACK;
