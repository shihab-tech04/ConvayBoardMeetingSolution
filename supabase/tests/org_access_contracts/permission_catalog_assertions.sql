-- Executed only in the disposable Auth replay. All changes roll back.
BEGIN;
DO $$
DECLARE
  base public.convay_permissions%ROWTYPE;
  code text := 'fixture_' || replace(gen_random_uuid()::text, '-', '');
  role_id uuid;
  fixture_user uuid := current_setting('convay.fixture_user')::uuid;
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
    UPDATE public.convay_permissions SET is_custom = true WHERE id = base.id;
    RAISE EXCEPTION 'Base origin mutation accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    DELETE FROM public.convay_permissions WHERE id = base.id;
    RAISE EXCEPTION 'Base deletion accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  UPDATE public.convay_permissions SET label = 'Fixture display label' WHERE id = base.id;
  IF NOT EXISTS (SELECT 1 FROM public.convay_permissions
                 WHERE id = base.id AND label = 'Fixture display label') THEN
    RAISE EXCEPTION 'Business metadata update failed';
  END IF;

  INSERT INTO public.convay_permissions
    (id, label, group_id, endpoint, method, access_label, status, is_custom)
  VALUES (code, 'Fixture permission', 'meetings', '/api/v1/' || code,
          'GET', 'AUTHORIZE', 'Active', true);
  BEGIN
    INSERT INTO public.convay_permissions
      (id, label, group_id, endpoint, method, access_label, is_custom)
    VALUES (code || '_duplicate', 'Duplicate fixture', 'meetings',
            '/api/v1/' || code, 'GET', 'AUTHORIZE', true);
    RAISE EXCEPTION 'Duplicate endpoint/method accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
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

  UPDATE public.convay_permissions SET status = 'Inactive' WHERE id = code;
  IF convay_private.has_permission(code) THEN
    RAISE EXCEPTION 'Inactive permission retained access';
  END IF;
  UPDATE public.convay_permissions SET status = 'Active' WHERE id = code;
  IF NOT convay_private.has_permission(code) THEN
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
END;
$$;
ROLLBACK;
