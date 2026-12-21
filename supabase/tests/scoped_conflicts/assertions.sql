-- Synthetic data in disposable PostgreSQL only.
INSERT INTO public.user_profiles(user_id,display_name,account_role,account_status) VALUES
 ('10000000-0000-0000-0000-000000000001','Viewer','user','active'),
 ('10000000-0000-0000-0000-000000000002','Other','user','active'),
 ('10000000-0000-0000-0000-000000000003','Legacy','super_admin','active');
INSERT INTO convay_private.tenants VALUES
 ('20000000-0000-0000-0000-000000000001','A','active'),('20000000-0000-0000-0000-000000000002','B','active');
INSERT INTO convay_private.tenant_memberships VALUES
 ('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','active',NULL,'member',1),
 ('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002','active',NULL,'member',1);
INSERT INTO convay_private.fixture_permissions VALUES ('10000000-0000-0000-0000-000000000001','arc_view');
INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload) VALUES
 ('bms.conflicts','c1','20000000-0000-0000-0000-000000000001','{"conflict_id":"C1","meeting_id":"M1","declared_by":"A","conflict_type":"Financial","action_taken":"Recused","review_status":"Confirmed","created_at":"2026-12-20T10:00:00Z","description":"Scoped","secret":"private"}'),
 ('bms.conflicts','c2','20000000-0000-0000-0000-000000000001','{"conflict_id":"C2","meeting_id":"M2","conflict_type":"Other","review_status":"Under Review","created_at":"2026-12-21T10:00:00Z"}'),
 ('bms.conflicts','c3','20000000-0000-0000-0000-000000000002','{"conflict_id":"C3","declared_by":"Foreign"}'),
 ('bms.conflicts','legacy',NULL,'{"conflict_id":"L"}');
DO $test$
DECLARE t uuid:='20000000-0000-0000-0000-000000000001'; r jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',true);
  BEGIN PERFORM public.convay_conflict_query(t); RAISE EXCEPTION 'Missing meeting permission allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  INSERT INTO convay_private.fixture_permissions VALUES ('10000000-0000-0000-0000-000000000001','mtg_view');
  r:=public.convay_conflict_query(t,'read',NULL,NULL,NULL,'{}',0,1);
  IF (r->>'total')::int<>2 OR jsonb_array_length(r->'rows')<>1 OR r::text LIKE '%private%' OR r::text LIKE '%Foreign%'
    OR r->'metrics'->>'confirmed'<>'1' THEN RAISE EXCEPTION 'Scoped projection failed: %',r; END IF;
  IF r->>'fingerprint' IS DISTINCT FROM public.convay_conflict_query(t,'read',NULL,NULL,NULL,'{}',1,1)->>'fingerprint' THEN
    RAISE EXCEPTION 'Unstable pagination'; END IF;
  r:=public.convay_conflict_query(t,'read',NULL,'2026-12-20','2026-12-20','{"review_status":"Confirmed"}');
  IF (r->>'total')::int<>1 OR r->'rows'->0->>'description'<>'Scoped' THEN RAISE EXCEPTION 'Filters failed'; END IF;
  BEGIN PERFORM public.convay_conflict_query(t,'read',NULL,NULL,NULL,'{"secret":"private"}'); RAISE EXCEPTION 'Invalid dimension allowed'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  BEGIN PERFORM public.convay_conflict_query(t,'export'); RAISE EXCEPTION 'Export allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.convay_conflict_query(t,'print'); RAISE EXCEPTION 'Print allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.convay_conflict_query('20000000-0000-0000-0000-000000000002'); RAISE EXCEPTION 'Foreign workspace allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.convay_conflict_query(NULL); RAISE EXCEPTION 'Legacy allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  INSERT INTO convay_private.fixture_permissions VALUES ('10000000-0000-0000-0000-000000000001','rep_export'),('10000000-0000-0000-0000-000000000001','rep_print');
  PERFORM public.convay_conflict_query(t,'export'); PERFORM public.convay_conflict_query(t,'print');
  DELETE FROM convay_private.fixture_permissions WHERE permission='arc_view';
  BEGIN PERFORM public.convay_conflict_query(t); RAISE EXCEPTION 'Revoked access allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  IF has_function_privilege('anon','public.convay_conflict_query(uuid,text,text,date,date,jsonb,integer,integer)','execute')
    OR NOT has_function_privilege('authenticated','public.convay_conflict_query(uuid,text,text,date,date,jsonb,integer,integer)','execute') THEN
    RAISE EXCEPTION 'Conflict ACL failed'; END IF;
END $test$;
