-- RP-02 synthetic PostgreSQL fixture. Never run against production.
UPDATE convay_private.tenant_memberships SET revoked_at=NULL
 WHERE user_id='10000000-0000-0000-0000-000000000001';
UPDATE public.convay_entity_records SET payload=payload||'{"participant_count":"99"}'::jsonb
 WHERE entity_key='bms.meetings' AND record_id='m1';
INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload) VALUES
 ('bms.attendance','att-1','20000000-0000-0000-0000-000000000001','{"meeting_id":"M1","participant_id":"p1","attendance_status":"Present"}'),
 ('bms.attendance','att-2','20000000-0000-0000-0000-000000000001','{"meeting_id":"M1","participant_id":"p2","attendance_status":"Present"}'),
 ('bms.attendance','att-3','20000000-0000-0000-0000-000000000001','{"meeting_id":"M1","participant_id":"p3","attendance_status":"Temporarily Away"}'),
 ('bms.attendance','att-foreign','20000000-0000-0000-0000-000000000002','{"meeting_id":"M1","participant_id":"p3","attendance_status":"Left"}'),
 ('bms.participants','legacy-p',NULL,'{"meeting_id":"L","participant_id":"legacy-person","user_id":"legacy-user"}'),
 ('bms.attendance','legacy-a',NULL,'{"meeting_id":"L","participant_id":"legacy-user","attendance_status":"Temporarily Away"}');
INSERT INTO convay_private.live_attendance_commands(request_id,actor_id,meeting_id,participant_id,next_status,expected_revision,receipt) VALUES
 ('m1-event','10000000-0000-0000-0000-000000000001','M1','person1','Present',1,'{"attendanceId":"att-1"}'),
 ('legacy-event-1','10000000-0000-0000-0000-000000000003','L','legacy-user','Present',0,'{"attendanceId":"legacy-a"}'),
 ('legacy-event-2','10000000-0000-0000-0000-000000000003','L','legacy-user','Temporarily Away',1,'{"attendanceId":"legacy-a"}'),
 ('legacy-event-3','10000000-0000-0000-0000-000000000003','L','legacy-user','Present',2,'{"attendanceId":"legacy-a"}');

DO $test$
DECLARE r jsonb; before_fingerprint text; t uuid:='20000000-0000-0000-0000-000000000001';
BEGIN
 PERFORM set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',true);
 r:=public.convay_report_query('participation',t,'read','Board A');
 IF r->'rows'->0->>'participant_count'<>'2' OR r->'rows'->0->>'attendance_status'<>'Recorded'
   OR r->'rows'->0->>'current_present_count'<>'1' OR r->'rows'->0->>'current_away_count'<>'1'
   OR r->'rows'->0->>'current_left_count'<>'0' OR r->'rows'->0->>'attendance_history_status'<>'Unverified'
   OR r::text LIKE '%person1%' OR r::text LIKE '%person2%' THEN
   RAISE EXCEPTION 'Scoped, deduplicated attendance projection failed: %',r;
 END IF;
 -- Existing meeting performance projection stays unchanged.
 r:=public.convay_report_query('meeting_performance',t,'read','Board A');
 IF r->'rows'->0->>'participant_count'<>'99' OR r->'rows'->0 ? 'current_present_count' THEN
   RAISE EXCEPTION 'Unrelated report projection changed';
 END IF;
 r:=public.convay_report_query('participation',t,'read','Board B');
 IF r->'rows'->0->>'attendance_status'<>'Unverified' OR r->'rows'->0->>'current_present_count'<>'Unverified'
   OR r->'rows'->0->>'participant_count'<>'Unverified' THEN RAISE EXCEPTION 'Absent evidence claimed as zero'; END IF;
 r:=public.convay_report_query('participation',t,'read','Board A');
 before_fingerprint:=r->>'fingerprint';
 UPDATE public.convay_entity_records SET payload=jsonb_set(payload,'{attendance_status}','"Left"')
   WHERE entity_key='bms.attendance' AND record_id='att-2';
 r:=public.convay_report_query('participation',t,'read','Board A');
 IF r->'rows'->0->>'attendance_status'<>'Unverified' OR r->'rows'->0->>'current_present_count'<>'Unverified'
   OR r->>'fingerprint'=before_fingerprint THEN RAISE EXCEPTION 'Conflicting person state not detected'; END IF;
 UPDATE public.convay_entity_records SET payload=jsonb_set(payload,'{attendance_status}','"Present"')
   WHERE entity_key='bms.attendance' AND record_id='att-2';
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload)
 VALUES('bms.attendance','att-unknown',t,'{"meeting_id":"M1","participant_id":"unmapped","attendance_status":"Present"}');
 r:=public.convay_report_query('participation',t,'read','Board A');
 IF r->'rows'->0->>'attendance_status'<>'Unverified' THEN RAISE EXCEPTION 'Unmatched attendance attributed'; END IF;
 DELETE FROM public.convay_entity_records WHERE entity_key='bms.attendance' AND record_id='att-unknown';
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload)
 VALUES('bms.participants','p-unidentified',t,'{"meeting_id":"M1"}');
 r:=public.convay_report_query('participation',t,'read','Board A');
 IF r->'rows'->0->>'participant_count'<>'Unverified' THEN RAISE EXCEPTION 'Unidentified person counted'; END IF;
 DELETE FROM public.convay_entity_records WHERE entity_key='bms.participants' AND record_id='p-unidentified';
 BEGIN PERFORM public.convay_report_query('participation','20000000-0000-0000-0000-000000000002');
   RAISE EXCEPTION 'Foreign tenant report allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF has_function_privilege('anon','convay_private.report_attendance_projection(uuid,text)','execute')
   OR has_function_privilege('authenticated','convay_private.report_attendance_projection(uuid,text)','execute')
   OR has_function_privilege('service_role','convay_private.report_attendance_projection(uuid,text)','execute') THEN
   RAISE EXCEPTION 'Private attendance projection exposed'; END IF;
 PERFORM set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000003',true);
 r:=public.convay_report_query('participation',NULL,'read','Legacy');
 IF r->'rows'->0->>'current_away_count'<>'1' OR r->'rows'->0->>'attendance_history_status'<>'Recorded'
   OR r->'rows'->0->>'recorded_present_people'<>'1' OR r->'rows'->0->>'recorded_away_people'<>'1' THEN
   RAISE EXCEPTION 'Legacy recorded event deduplication failed: %',r; END IF;
 INSERT INTO convay_private.live_attendance_commands(request_id,actor_id,meeting_id,participant_id,next_status,expected_revision,receipt)
 VALUES('legacy-bad-receipt','10000000-0000-0000-0000-000000000003','L','legacy-user','Present',3,'{"attendanceId":"att-foreign"}');
 r:=public.convay_report_query('participation',NULL,'read','Legacy');
 IF r->'rows'->0->>'attendance_history_status'<>'Unverified' THEN RAISE EXCEPTION 'Foreign attendance receipt attributed'; END IF;
 DELETE FROM convay_private.live_attendance_commands WHERE request_id='legacy-bad-receipt';
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload)
 VALUES('bms.meetings','foreign-duplicate','20000000-0000-0000-0000-000000000002','{"meeting_id":"L"}');
 r:=public.convay_report_query('participation',NULL,'read','Legacy');
 IF r->'rows'->0->>'attendance_history_status'<>'Unverified'
   OR r->'rows'->0->>'recorded_present_people'<>'Unverified'
   OR r->'rows'->0->>'current_away_count'<>'1' THEN RAISE EXCEPTION 'Ambiguous event scope attributed'; END IF;
 PERFORM set_config('request.jwt.claim.sub','',true);
 BEGIN PERFORM public.convay_report_query('participation',NULL); RAISE EXCEPTION 'Anonymous report allowed';
   EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 RAISE NOTICE 'RP-02 scoped attendance projection assertions passed';
END $test$;
