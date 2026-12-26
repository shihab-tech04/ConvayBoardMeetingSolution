-- All identities and records in this file are disposable fixtures.
INSERT INTO public.user_profiles(user_id,display_name,account_role,account_status) VALUES
 ('10000000-0000-0000-0000-000000000001','Viewer','user','active'),
 ('10000000-0000-0000-0000-000000000002','Other','user','active');
INSERT INTO convay_private.tenants VALUES
 ('20000000-0000-0000-0000-000000000001','A','active'),('20000000-0000-0000-0000-000000000002','B','active');
INSERT INTO convay_private.tenant_memberships VALUES
 ('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','active',NULL,'member',1),
 ('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002','active',NULL,'member',1);
INSERT INTO convay_private.fixture_permissions VALUES
 ('10000000-0000-0000-0000-000000000001','arc_view'),('10000000-0000-0000-0000-000000000001','mtg_view'),
 ('10000000-0000-0000-0000-000000000001','res_view'),('10000000-0000-0000-0000-000000000001','dec_view');
INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload) VALUES
 ('bms.resolutions','r1','20000000-0000-0000-0000-000000000001','{"resolution_title":"First","meeting_id":"M1","resolution_type":"Ordinary","approval_status":"Adopted","effective_date":"2026-12-20","secret":"hidden"}'),
 ('bms.resolutions','r2','20000000-0000-0000-0000-000000000001','{"resolution_title":"Second","source_meeting":"M1","meeting_id":"M2","resolution_type":"Special","effective_date":"bad"}'),
 ('bms.resolutions','r3','20000000-0000-0000-0000-000000000002','{"resolution_title":"Foreign","source_meeting":"M3"}'),
 ('bms.decisions','d1','20000000-0000-0000-0000-000000000001','{"decision_title":"Decision","source_meeting":"M1","implementation_status":"Open"}'),
 ('bms.actionitems','a1','20000000-0000-0000-0000-000000000001','{"action_title":"Action","source_meeting":"M1","due_date":"2026-12-20"}'),
 ('bms.attendance','t1','20000000-0000-0000-0000-000000000001','{"participant_name":"Attendee","meeting_id":"M1","signed":"Yes","private":"hidden"}');
DO $test$
DECLARE t uuid:='20000000-0000-0000-0000-000000000001'; r jsonb; x jsonb;
BEGIN
 PERFORM set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',true);
 r:=public.convay_archive_register_query('resolutions',t,'read',NULL,NULL,NULL,'{}',0,1);
 IF r->>'total'<>'2' OR jsonb_array_length(r->'rows')<>1 OR r->'rows'->0->>'source_meeting'<>'M1'
   OR r::text LIKE '%hidden%' OR r::text LIKE '%Foreign%' THEN RAISE EXCEPTION 'Unsafe resolution projection: %',r; END IF;
 x:=public.convay_archive_register_query('resolutions',t,'read',NULL,NULL,NULL,'{}',1,1);
 IF x->>'fingerprint'<>r->>'fingerprint' OR x->'rows'->0->>'source_meeting'<>''
   THEN RAISE EXCEPTION 'Unstable or falsely attributed source'; END IF;
 x:=public.convay_archive_register_query('resolutions',t,'read','First','2026-12-20','2026-12-20','{"resolution_type":"Ordinary"}');
 IF x->>'total'<>'1' THEN RAISE EXCEPTION 'Search and date filtering failed: %',x; END IF;
 x:=public.convay_archive_register_query('decisions',t);
 IF x->>'total'<>'1' OR x->'rows'->0->>'decision_title'<>'Decision' THEN RAISE EXCEPTION 'Decision read failed'; END IF;
 x:=public.convay_archive_register_query('attendance',t);
 IF x->>'total'<>'1' OR x::text LIKE '%hidden%' THEN RAISE EXCEPTION 'Attendance projection failed'; END IF;
 BEGIN PERFORM public.convay_archive_register_query('actions',t); RAISE EXCEPTION 'Missing action permission allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.convay_archive_register_query('resolutions','20000000-0000-0000-0000-000000000002'); RAISE EXCEPTION 'Foreign scope allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.convay_archive_register_query('resolutions',NULL); RAISE EXCEPTION 'Legacy scope allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.convay_archive_register_query('resolutions',t,'export'); RAISE EXCEPTION 'View-only export allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.convay_archive_register_query('resolutions',t,'print'); RAISE EXCEPTION 'View-only print allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.convay_archive_register_query('attendance',t,'read',NULL,'2026-12-20'); RAISE EXCEPTION 'Invalid attendance date allowed'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 BEGIN PERFORM public.convay_archive_register_query('resolutions',t,'read',NULL,NULL,NULL,'{"secret":"hidden"}'); RAISE EXCEPTION 'Invalid filter allowed'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 INSERT INTO convay_private.fixture_permissions VALUES
  ('10000000-0000-0000-0000-000000000001','rep_export'),('10000000-0000-0000-0000-000000000001','rep_print'),
  ('10000000-0000-0000-0000-000000000001','act_view');
 PERFORM public.convay_archive_register_query('actions',t,'export');
 PERFORM public.convay_archive_register_query('attendance',t,'print');
 DELETE FROM convay_private.tenant_memberships WHERE user_id=auth.uid();
 BEGIN PERFORM public.convay_archive_register_query('resolutions',t,'read'); RAISE EXCEPTION 'Revoked scope allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF has_function_privilege('anon','public.convay_archive_register_query(text,uuid,text,text,date,date,jsonb,integer,integer)','execute')
   OR NOT has_function_privilege('authenticated','public.convay_archive_register_query(text,uuid,text,text,date,date,jsonb,integer,integer)','execute') THEN
   RAISE EXCEPTION 'Invalid function ACL'; END IF;
END $test$;
