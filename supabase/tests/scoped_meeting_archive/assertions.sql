-- Disposable synthetic fixtures only.
INSERT INTO public.user_profiles VALUES
 ('10000000-0000-0000-0000-000000000001','Viewer','user','active'),
 ('10000000-0000-0000-0000-000000000002','Other','user','active');
INSERT INTO convay_private.tenants VALUES
 ('20000000-0000-0000-0000-000000000001','A','active'),('20000000-0000-0000-0000-000000000002','B','active');
INSERT INTO convay_private.tenant_memberships VALUES
 ('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','active',NULL,'member',1),
 ('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002','active',NULL,'member',1);
INSERT INTO convay_private.fixture_permissions VALUES
 ('10000000-0000-0000-0000-000000000001','arc_view'),('10000000-0000-0000-0000-000000000001','mtg_view');
INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload) VALUES
 ('bms.meetings','m1','20000000-0000-0000-0000-000000000001','{"meeting_id":"M1","meeting_title":"First","committee":"Board","meeting_type":"Regular","meeting_date":"2026-12-20","approval_status":"Archived","secret":"hidden"}'),
 ('bms.meetings','m2','20000000-0000-0000-0000-000000000001','{"meeting_title":"Second","meeting_date":"bad","approval_status":"Awaiting Minutes"}'),
 ('bms.meetings','m3','20000000-0000-0000-0000-000000000001','{"meeting_title":"Draft","approval_status":"Draft"}'),
 ('bms.meetings','m4','20000000-0000-0000-0000-000000000002','{"meeting_title":"Foreign","approval_status":"Completed"}'),
 ('bms.participants','p1','20000000-0000-0000-0000-000000000001','{"meeting_id":"M1","user_id":"person","secret":"hidden"}'),
 ('bms.participants','p2','20000000-0000-0000-0000-000000000001','{"meeting_id":"m1","user_id":"person"}'),
 ('bms.participants','p3','20000000-0000-0000-0000-000000000002','{"meeting_id":"M1","user_id":"other"}');
DO $test$
DECLARE t uuid:='20000000-0000-0000-0000-000000000001'; r jsonb; x jsonb;
BEGIN
 PERFORM set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',true);
 r:=public.convay_meeting_archive_query(t,'read',NULL,NULL,NULL,'{}',0,1);
 IF r->>'total'<>'2' OR r->'rows'->0->>'participant_count'<>'1' OR r::text LIKE '%hidden%'
   OR r::text LIKE '%Foreign%' OR r::text LIKE '%Draft%' OR r->'metrics'->>'awaiting'<>'1'
   THEN RAISE EXCEPTION 'Unsafe archive projection: %',r; END IF;
 x:=public.convay_meeting_archive_query(t,'read',NULL,NULL,NULL,'{}',1,1);
 IF x->>'fingerprint'<>r->>'fingerprint' OR x->'rows'->0->>'id'<>'m2' THEN RAISE EXCEPTION 'Unstable archive page'; END IF;
 x:=public.convay_meeting_archive_query(t,'read','First','2026-12-20','2026-12-20','{"committee":"Board","meeting_year":"2026"}');
 IF x->>'total'<>'1' THEN RAISE EXCEPTION 'Archive filters failed: %',x; END IF;
 IF jsonb_array_length(public.convay_meeting_archive_scopes())<>1 THEN RAISE EXCEPTION 'Incorrect workspace list'; END IF;
 BEGIN PERFORM public.convay_meeting_archive_query('20000000-0000-0000-0000-000000000002'); RAISE EXCEPTION 'Foreign scope allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.convay_meeting_archive_query(NULL); RAISE EXCEPTION 'Legacy scope allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.convay_meeting_archive_query(t,'export'); RAISE EXCEPTION 'View-only export allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.convay_meeting_archive_query(t,'print'); RAISE EXCEPTION 'View-only print allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.convay_meeting_archive_query(t,'read',NULL,NULL,NULL,'{"secret":"x"}'); RAISE EXCEPTION 'Invalid filter allowed'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 INSERT INTO convay_private.fixture_permissions VALUES
  ('10000000-0000-0000-0000-000000000001','rep_export'),('10000000-0000-0000-0000-000000000001','rep_print');
 PERFORM public.convay_meeting_archive_query(t,'export');
 PERFORM public.convay_meeting_archive_query(t,'print');
 DELETE FROM convay_private.tenant_memberships WHERE user_id=auth.uid();
 BEGIN PERFORM public.convay_meeting_archive_query(t); RAISE EXCEPTION 'Revoked scope allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF has_function_privilege('anon','public.convay_meeting_archive_query(uuid,text,text,date,date,jsonb,integer,integer)','execute')
  OR NOT has_function_privilege('authenticated','public.convay_meeting_archive_query(uuid,text,text,date,date,jsonb,integer,integer)','execute')
  THEN RAISE EXCEPTION 'Incorrect function grants'; END IF;
END $test$;
