DO $$
DECLARE t uuid:='00000000-0000-0000-0000-000000000101'; other uuid:='00000000-0000-0000-0000-000000000102';
 rid uuid; run uuid; j jsonb; x jsonb; n integer; request uuid:='00000000-0000-0000-0000-000000000501';
BEGIN
 PERFORM set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
 j:=public.convay_notification_delivery_log(t,'Meeting invitation');
 IF jsonb_array_length(j->'items')<>2 OR j::text LIKE '%Other%' OR j::text LIKE '%provider_message%'
 THEN RAISE EXCEPTION 'Scoped invitation log failed: %',j; END IF;
 IF EXISTS(SELECT 1 FROM convay_private.notification_delivery_rows(t) WHERE source='Meeting invitation' AND attempt IS NOT NULL)
 THEN RAISE EXCEPTION 'Historical invitation attempts must not be invented'; END IF;
 BEGIN PERFORM public.convay_notification_delivery_log(other); RAISE EXCEPTION 'Foreign scope allowed';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.convay_notification_delivery_log(t,'',NULL,NULL,now(),NULL); RAISE EXCEPTION 'Bad cursor allowed';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 j:=public.convay_notification_delivery_log(t,'failed');
 IF jsonb_array_length(j->'items')<1 OR EXISTS(SELECT 1 FROM jsonb_array_elements(j->'items') elem WHERE elem.value->>'status'<>'failed') THEN RAISE EXCEPTION 'Status search failed'; END IF;
 x:=public.convay_notification_delivery_export(t,request,'Meeting invitation');
 IF jsonb_array_length(x->'items')<>2 OR public.convay_notification_delivery_export(t,request,'Meeting invitation')<>x
 THEN RAISE EXCEPTION 'Export replay failed'; END IF;
 IF (SELECT count(*) FROM convay_private.notification_delivery_exports)<>1 THEN RAISE EXCEPTION 'Duplicate export audit'; END IF;
 BEGIN PERFORM public.convay_notification_delivery_export(t,request,'delivered'); RAISE EXCEPTION 'Changed export replay allowed';
 EXCEPTION WHEN serialization_failure THEN NULL; END;
 -- Attempt outcomes remain visible after a later retry succeeds.
 SELECT id INTO STRICT rid FROM convay_private.notification_rule_catalog WHERE tenant_id=t LIMIT 1;
 INSERT INTO convay_private.notification_rule_runs(rule_id,rule_revision,meeting_record_id,meeting_revision,status)
 VALUES(rid,1,'journal-test',1,'processing') RETURNING id INTO run;
 UPDATE convay_private.notification_rule_runs SET status='failed',updated_at='2026-12-20T13:00:00Z' WHERE id=run;
 UPDATE convay_private.notification_rule_runs SET status='processing',attempt=2 WHERE id=run;
 UPDATE convay_private.notification_rule_runs SET status='delivered',recipient_count=1,updated_at='2026-12-20T14:00:00Z' WHERE id=run;
 INSERT INTO convay_private.notification_rule_deliveries VALUES(run,'00000000-0000-0000-0000-000000000002',gen_random_uuid());
 IF (SELECT count(*) FROM convay_private.notification_rule_attempt_events WHERE run_id=run)<>2
 THEN RAISE EXCEPTION 'Attempt history lost'; END IF;
 j:=public.convay_notification_delivery_log(t,'In-app rule');
 IF jsonb_array_length(j->'items')<2 OR j::text NOT LIKE '%Member%'
   OR EXISTS(SELECT 1 FROM convay_private.notification_delivery_rows(t) WHERE retry_run_id=run)
 THEN RAISE EXCEPTION 'Rule history or retry state failed: %',j; END IF;
 -- Keyset pages have no gaps, duplicates or foreign rows.
 INSERT INTO convay_private.meeting_invitation_events(outbox_id,state,occurred_at)
 SELECT '00000000-0000-0000-0000-000000000401','queued','2026-12-19T00:00:00Z'::timestamptz+g*interval '1 second'
 FROM generate_series(1,120) g;
 j:=public.convay_notification_delivery_log(t);
 IF jsonb_array_length(j->'items')<>100 OR j->'next_cursor'='null'::jsonb THEN RAISE EXCEPTION 'Page limit failed'; END IF;
 x:=public.convay_notification_delivery_log(t,NULL,NULL,NULL,(j->'next_cursor'->>'occurred_at')::timestamptz,j->'next_cursor'->>'event_id');
 SELECT count(*) INTO n FROM convay_private.notification_delivery_rows(t);
 IF jsonb_array_length(x->'items')<>n-100 THEN RAISE EXCEPTION 'Next page failed: %',jsonb_array_length(x->'items'); END IF;
 PERFORM set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',true);
 BEGIN PERFORM public.convay_notification_delivery_log(t); RAISE EXCEPTION 'Recipient allowed provider logs';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.convay_notification_delivery_export(t,gen_random_uuid()); RAISE EXCEPTION 'Recipient allowed export';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF has_function_privilege('anon','public.convay_notification_delivery_log(uuid,text,date,date,timestamptz,text)','EXECUTE')
  OR has_table_privilege('authenticated','convay_private.notification_delivery_exports','INSERT')
 THEN RAISE EXCEPTION 'Log privileges exposed'; END IF;
END $$;
